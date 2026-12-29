import { parse, type Node as AcornNode } from "acorn";

/**
 * AST-backed security sandbox validator & computed-key instrumenter for AI-authored
 * `custom_canvas` render_code.
 *
 * Enforced consistently in:
 *  1. `edit_overlays` tool ingestion (`agentTools.ts`)
 *  2. Deterministic Critic linter (`critic.ts`)
 *  3. Live Preview & Export renderer (`customCanvasRunner.ts`)
 *
 * Security model (defense in depth):
 *  - Real ECMAScript AST parsing via `acorn` (immune to regex-literal desync and Unicode escapes)
 *  - Blocks all host/DOM/network/Tauri/reflection globals & prototype/DOM-walk property names
 *  - Rejects `with`, `import()`, `import.meta`, `new.target`, `async`/generator functions,
 *    computed destructuring keys (`const { [k]: x } = ...`), and unbounded loops
 *  - Instruments every computed property expression (`obj[expr]` -> `obj[__ovk(expr)]` and
 *    `{ [expr]: v }` -> `{ [__ovk(expr)]: v }`) so dynamic string concatenation,
 *    `String.fromCharCode`, and stateful `toString()` objects can never resolve forbidden keys
 */

export interface SandboxValidationResult {
  ok: boolean;
  reason?: string;
}

export const SANDBOX_KEY_GUARD_PARAM = "__ovk" as const;
export const SANDBOX_LOOP_GUARD_VAR = "__ovl" as const;
export const SANDBOX_BUDGET_FN_VAR = "__ovb" as const;
export const SANDBOX_MAX_LOOP_ITERATIONS = 60_000;

export const SANDBOX_SHADOWED_GLOBALS = [
  "window",
  "document",
  "globalThis",
  "navigator",
  "clientInformation",
  "navigation",
  "opener",
  "scheduler",
  "customElements",
  "Notification",
  "FontFace",
  "RTCPeerConnection",
  "RTCDataChannel",
  "WebTransport",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "cookieStore",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Worker",
  "SharedWorker",
  "ServiceWorker",
  "BroadcastChannel",
  "MessageChannel",
  "postMessage",
  "webkit",
  "chrome",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "AudioContext",
  "OfflineAudioContext",
  "speechSynthesis",
  "print",
  "stop",
  "focus",
  "blur",
  "external",
  "trustedTypes",
  "Function",
  "Reflect",
  "Proxy",
  "WebAssembly",
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "queueMicrotask",
  "__TAURI__",
  "__TAURI_INTERNALS__",
  "__TAURI_IPC__",
  "process",
  "require",
] as const;

/**
 * Window globals that are also common local variable names in Canvas2D layouts
 * (e.g., `const top = 48;`). Allowed ONLY when locally declared; blocked as free globals.
 */
const CONTEXTUAL_WINDOW_GLOBALS = new Set<string>([
  "self",
  "top",
  "parent",
  "frames",
  "location",
  "history",
  "open",
  "close",
]);

const FORBIDDEN_HOST_IDENTIFIERS = new Set<string>([
  ...SANDBOX_SHADOWED_GLOBALS,
  SANDBOX_KEY_GUARD_PARAM,
  SANDBOX_LOOP_GUARD_VAR,
  SANDBOX_BUDGET_FN_VAR,
  "eval",
  "AsyncFunction",
  "GeneratorFunction",
  "AsyncGeneratorFunction",
  "Deno",
  "Bun",
  "alert",
  "confirm",
  "prompt",
  "importScripts",
  "HTMLElement",
  "HTMLCanvasElement",
  "Element",
  "Node",
  "Document",
  "Window",
  "DOMParser",
  "Image",
  "Audio",
  "FileReader",
  "Blob",
  "URL",
  "SharedArrayBuffer",
  "Atomics",
  "arguments",
]);

export const FORBIDDEN_SANDBOX_PROPERTY_NAMES = new Set<string>([
  "constructor",
  "__proto__",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "ownerDocument",
  "defaultView",
  "parentNode",
  "parentElement",
  "getRootNode",
  "contentWindow",
  "contentDocument",
  "caller",
  "callee",
  "arguments",
  "getPrototypeOf",
  "setPrototypeOf",
  "defineProperty",
  "defineProperties",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "__TAURI__",
  "__TAURI_INTERNALS__",
  "__TAURI_IPC__",
  "webkit",
  "messageHandlers",
  "ipc",
  "postMessage",
  "window",
  "document",
  "globalThis",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "fetch",
  "eval",
  "Function",
  "Reflect",
  "Proxy",
  "process",
  "require",
]);

/**
 * Runtime guard called for every computed property access (`obj[__ovk(expr)]`).
 * Coerces to a primitive string/number once (preventing TOCTOU `{ toString() }` escapes)
 * and throws if the key targets a forbidden prototype, DOM-walk, or host property.
 */
export function assertSafeSandboxKey(key: unknown): string | number {
  if (typeof key === "number") return key;
  if (typeof key === "symbol") {
    throw new Error("Blocked Symbol property access in custom_canvas sandbox");
  }
  const str = String(key);
  if (FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(str)) {
    throw new Error(`Blocked unsafe dynamic property access '${str}' in custom_canvas sandbox`);
  }
  return str;
}

const WRAP_PREFIX = '(function(){\n"use strict";\n';
const WRAP_SUFFIX = "\n})";

type AnyAstNode = AcornNode & Record<string, any>;

interface CodeEdit {
  pos: number;
  order: number; // 0 = closing ")", 1 = opening "__ovk("
  text: string;
}

function isTruthyConstantTest(node: AnyAstNode | null | undefined): boolean {
  if (!node) return true; // `for (;;)` has null test
  if (node.type === "Literal") {
    return node.value === true || node.value === 1;
  }
  return false;
}

function isNonReferenceIdentifier(parent: AnyAstNode | null, key: string | null): boolean {
  if (!parent || !key) return false;
  if (parent.type === "Property" && key === "key" && !parent.computed) return true;
  if (parent.type === "MemberExpression" && key === "property" && !parent.computed) return true;
  if (parent.type === "MethodDefinition" && key === "key" && !parent.computed) return true;
  if (parent.type === "PropertyDefinition" && key === "key" && !parent.computed) return true;
  if (parent.type === "LabeledStatement" && key === "label") return true;
  if (parent.type === "BreakStatement" && key === "label") return true;
  if (parent.type === "ContinueStatement" && key === "label") return true;
  return false;
}

function validateAndCollectEdits(trimmed: string):
  | { ok: true; edits: CodeEdit[]; hasLoop: boolean }
  | { ok: false; reason: string } {
  const wrapped = `${WRAP_PREFIX}${trimmed}${WRAP_SUFFIX}`;
  let ast: AnyAstNode;
  try {
    ast = parse(wrapped, {
      ecmaVersion: "latest",
      sourceType: "script",
    }) as AnyAstNode;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Syntax error in custom_canvas render_code: ${msg}` };
  }

  const edits: CodeEdit[] = [];
  let hasLoop = false;
  let failureReason: string | null = null;
  const offset = WRAP_PREFIX.length;

  const instrumentFunctionBody = (body: AnyAstNode | null | undefined, isExpressionBody: boolean) => {
    if (!body || typeof body !== "object") return;
    hasLoop = true;
    const guardStmt = `if(++${SANDBOX_LOOP_GUARD_VAR}>${SANDBOX_MAX_LOOP_ITERATIONS})throw new Error("Execution budget exceeded");`;
    if (!isExpressionBody && body.type === "BlockStatement") {
      const insertPos = body.start - offset + 1;
      if (insertPos >= 0 && insertPos <= trimmed.length) {
        edits.push({ pos: insertPos, order: 1, text: guardStmt });
      }
    } else {
      // Keep concise expression-body arrows as pure expressions via comma operator so
      // parenthesized object returns `(v, i) => ({ x: i, y: v })` always stay valid JS!
      const bStart = body.start - offset;
      const bEnd = body.end - offset;
      if (bStart >= 0 && bEnd <= trimmed.length && bStart <= bEnd) {
        edits.push({ pos: bStart, order: 1, text: `(${SANDBOX_BUDGET_FN_VAR}(),(` });
        edits.push({ pos: bEnd, order: 0, text: "))" });
      }
    }
  };

  const instrumentLoopBody = (body: AnyAstNode | null | undefined) => {
    if (!body || typeof body !== "object") return;
    hasLoop = true;
    const guardStmt = `if(++${SANDBOX_LOOP_GUARD_VAR}>${SANDBOX_MAX_LOOP_ITERATIONS})throw new Error("Loop iteration limit exceeded");`;
    if (body.type === "BlockStatement") {
      const insertPos = body.start - offset + 1;
      if (insertPos >= 0 && insertPos <= trimmed.length) {
        edits.push({ pos: insertPos, order: 1, text: guardStmt });
      }
    } else {
      const bStart = body.start - offset;
      const bEnd = body.end - offset;
      if (bStart >= 0 && bEnd <= trimmed.length && bStart <= bEnd) {
        edits.push({ pos: bStart, order: 1, text: `{${guardStmt}` });
        edits.push({ pos: bEnd, order: 0, text: "}" });
      }
    }
  };

  // Walk the inner FunctionExpression body only (ast.body[0].expression.body)
  const wrapperBody = ast.body?.[0]?.expression?.body as AnyAstNode | undefined;
  if (!wrapperBody) {
    return { ok: false, reason: "Failed to parse custom_canvas body" };
  }

  // Collect locally bound identifier names per scope so benign `const top = 48;` works
  // while unbound `top.fetch(...)` or `self.eval(...)` is rejected.
  const collectPatternNames = (pat: AnyAstNode | null | undefined, out: Set<string>) => {
    if (!pat || typeof pat !== "object") return;
    if (pat.type === "Identifier" && typeof pat.name === "string") {
      out.add(pat.name);
    } else if (pat.type === "RestElement") {
      collectPatternNames(pat.argument, out);
    } else if (pat.type === "AssignmentPattern") {
      collectPatternNames(pat.left, out);
    } else if (pat.type === "ArrayPattern") {
      for (const el of pat.elements || []) collectPatternNames(el, out);
    } else if (pat.type === "ObjectPattern") {
      for (const prop of pat.properties || []) {
        if (prop.type === "Property") collectPatternNames(prop.value, out);
        else if (prop.type === "RestElement") collectPatternNames(prop.argument, out);
      }
    }
  };

  const collectBlockBindings = (stmts: AnyAstNode[]): Set<string> => {
    const names = new Set<string>();
    for (const st of stmts) {
      if (!st || typeof st !== "object") continue;
      if (st.type === "VariableDeclaration") {
        for (const decl of st.declarations || []) collectPatternNames(decl.id, names);
      } else if (st.type === "FunctionDeclaration" && st.id?.name) {
        names.add(st.id.name);
      } else if (st.type === "ClassDeclaration" && st.id?.name) {
        names.add(st.id.name);
      }
    }
    return names;
  };

  const isBindingIdentifier = (_node: AnyAstNode, parent: AnyAstNode | null, parentKey: string | null): boolean => {
    if (!parent || !parentKey) return false;
    if (parent.type === "VariableDeclarator" && parentKey === "id") return true;
    if ((parent.type === "FunctionDeclaration" || parent.type === "FunctionExpression" || parent.type === "ArrowFunctionExpression") && parentKey === "params") return true;
    if ((parent.type === "FunctionDeclaration" || parent.type === "ClassDeclaration") && parentKey === "id") return true;
    if (parent.type === "CatchClause" && parentKey === "param") return true;
    return false;
  };

  const visit = (
    node: AnyAstNode | null | undefined,
    parent: AnyAstNode | null,
    parentKey: string | null,
    localBindings: Set<string>
  ) => {
    if (!node || typeof node !== "object" || failureReason) return;
    if (typeof node.type !== "string") return;

    let scopeBindings = localBindings;
    if ((node.type === "BlockStatement" || node.type === "StaticBlock") && Array.isArray(node.body)) {
      const added = collectBlockBindings(node.body);
      if (added.size > 0) scopeBindings = new Set([...localBindings, ...added]);
    } else if (node.type === "SwitchStatement" && Array.isArray(node.cases)) {
      const stmts = node.cases.flatMap((c: AnyAstNode) =>
        Array.isArray(c?.consequent) ? c.consequent : []
      );
      const added = collectBlockBindings(stmts);
      if (added.size > 0) scopeBindings = new Set([...localBindings, ...added]);
    } else if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      const added = new Set<string>();
      for (const p of node.params || []) collectPatternNames(p, added);
      if (node.id?.name) added.add(node.id.name);
      if (added.size > 0) scopeBindings = new Set([...localBindings, ...added]);
    } else if (node.type === "ForStatement" && node.init?.type === "VariableDeclaration") {
      const added = new Set<string>();
      for (const decl of node.init.declarations || []) collectPatternNames(decl.id, added);
      if (added.size > 0) scopeBindings = new Set([...localBindings, ...added]);
    } else if (
      (node.type === "ForInStatement" || node.type === "ForOfStatement") &&
      node.left?.type === "VariableDeclaration"
    ) {
      const added = new Set<string>();
      for (const decl of node.left.declarations || []) collectPatternNames(decl.id, added);
      if (added.size > 0) scopeBindings = new Set([...localBindings, ...added]);
    } else if (node.type === "CatchClause" && node.param) {
      const added = new Set<string>();
      collectPatternNames(node.param, added);
      if (added.size > 0) scopeBindings = new Set([...localBindings, ...added]);
    }

    switch (node.type) {
      case "ImportExpression":
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
      case "ExportAllDeclaration":
        failureReason = "Blocked import/export statement in custom_canvas sandbox";
        return;

      case "MetaProperty":
        failureReason = "Blocked meta-property (import.meta / new.target) in custom_canvas sandbox";
        return;

      case "WithStatement":
        failureReason = "Blocked with() statement in custom_canvas sandbox";
        return;

      case "DebuggerStatement":
        failureReason = "Blocked debugger statement in custom_canvas sandbox";
        return;

      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.async || node.generator) {
          failureReason = "Blocked async/generator function in custom_canvas sandbox";
          return;
        }
        instrumentFunctionBody(node.body, Boolean(node.expression));
        break;

      case "WhileStatement":
      case "DoWhileStatement":
        if (isTruthyConstantTest(node.test)) {
          failureReason = "Blocked unbounded while(true) loop in custom_canvas sandbox";
          return;
        }
        instrumentLoopBody(node.body);
        break;

      case "ForStatement":
        if (isTruthyConstantTest(node.test)) {
          failureReason = "Blocked unbounded for(;;) loop in custom_canvas sandbox";
          return;
        }
        instrumentLoopBody(node.body);
        break;

      case "ForInStatement":
      case "ForOfStatement":
        instrumentLoopBody(node.body);
        break;

      case "Identifier": {
        const rawSlice = wrapped.slice(node.start, node.end);
        if (rawSlice.includes("\\u")) {
          failureReason = "Blocked Unicode escape sequence in identifier in custom_canvas sandbox";
          return;
        }
        const name: string = node.name;
        if (
          name === SANDBOX_KEY_GUARD_PARAM ||
          name === SANDBOX_LOOP_GUARD_VAR ||
          name === SANDBOX_BUDGET_FN_VAR
        ) {
          failureReason = `Blocked reserved sandbox identifier '${name}'`;
          return;
        }
        // Check dangerous property names everywhere (both dot-access & destructuring)
        if (FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(name)) {
          if (
            (parent?.type === "MemberExpression" && parentKey === "property" && !parent.computed) ||
            (parent?.type === "Property" && parentKey === "key") ||
            !isNonReferenceIdentifier(parent, parentKey)
          ) {
            failureReason = `Blocked unsafe prototype/host property '${name}' in custom_canvas sandbox`;
            return;
          }
        }
        // Check forbidden host/global identifier references & declarations
        if (!isNonReferenceIdentifier(parent, parentKey)) {
          if (FORBIDDEN_HOST_IDENTIFIERS.has(name)) {
            failureReason = `Blocked forbidden host/global identifier '${name}' in custom_canvas sandbox`;
            return;
          }
          if (
            CONTEXTUAL_WINDOW_GLOBALS.has(name) &&
            !isBindingIdentifier(node, parent, parentKey) &&
            !scopeBindings.has(name)
          ) {
            failureReason = `Blocked unbound window global '${name}' in custom_canvas sandbox`;
            return;
          }
        }
        break;
      }

      case "MemberExpression": {
        if (!node.computed) {
          if (node.property?.type === "Identifier" && FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(node.property.name)) {
            failureReason = `Blocked unsafe property access '.${node.property.name}' in custom_canvas sandbox`;
            return;
          }
        } else {
          // Computed member access: check static string literals immediately AND instrument runtime guard
          if (
            node.property?.type === "Literal" &&
            typeof node.property.value === "string" &&
            FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(node.property.value)
          ) {
            failureReason = `Blocked unsafe dynamic property access ['${node.property.value}'] in custom_canvas sandbox`;
            return;
          }
          const propStart = node.property.start - offset;
          const propEnd = node.property.end - offset;
          if (propStart >= 0 && propEnd <= trimmed.length && propStart < propEnd) {
            const isSeq = node.property?.type === "SequenceExpression";
            edits.push({ pos: propStart, order: 1, text: `${SANDBOX_KEY_GUARD_PARAM}(${isSeq ? "(" : ""}` });
            edits.push({ pos: propEnd, order: 0, text: `${isSeq ? ")" : ""})` });
          }
        }
        break;
      }

      case "ObjectPattern": {
        for (const prop of node.properties || []) {
          if (prop.type === "Property") {
            if (prop.computed) {
              failureReason = "Blocked computed destructuring key in custom_canvas sandbox";
              return;
            }
            const keyName =
              prop.key?.type === "Identifier"
                ? prop.key.name
                : prop.key?.type === "Literal"
                ? String(prop.key.value)
                : "";
            if (FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(keyName)) {
              failureReason = `Blocked unsafe destructuring of '${keyName}' in custom_canvas sandbox`;
              return;
            }
          }
        }
        break;
      }

      case "Property": {
        if (parent?.type === "ObjectExpression") {
          if (!node.computed) {
            const keyName =
              node.key?.type === "Identifier"
                ? node.key.name
                : node.key?.type === "Literal"
                ? String(node.key.value)
                : "";
            if (keyName === "__proto__" || keyName === "constructor" || keyName === "prototype") {
              failureReason = `Blocked unsafe object property '${keyName}' in custom_canvas sandbox`;
              return;
            }
          } else {
            const keyStart = node.key.start - offset;
            const keyEnd = node.key.end - offset;
            if (keyStart >= 0 && keyEnd <= trimmed.length && keyStart < keyEnd) {
              const isSeq = node.key?.type === "SequenceExpression";
              edits.push({ pos: keyStart, order: 1, text: `${SANDBOX_KEY_GUARD_PARAM}(${isSeq ? "(" : ""}` });
              edits.push({ pos: keyEnd, order: 0, text: `${isSeq ? ")" : ""})` });
            }
          }
        }
        break;
      }

      case "MethodDefinition":
      case "PropertyDefinition": {
        if (!node.computed) {
          const keyName =
            node.key?.type === "Identifier"
              ? node.key.name
              : node.key?.type === "Literal"
              ? String(node.key.value)
              : "";
          if (
            keyName &&
            FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(keyName) &&
            !(node.type === "MethodDefinition" && node.kind === "constructor" && !node.static)
          ) {
            failureReason = `Blocked unsafe class member '${keyName}' in custom_canvas sandbox`;
            return;
          }
        } else {
          if (
            node.key?.type === "Literal" &&
            typeof node.key.value === "string" &&
            FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(node.key.value)
          ) {
            failureReason = `Blocked unsafe dynamic class member ['${node.key.value}'] in custom_canvas sandbox`;
            return;
          }
          const keyStart = node.key.start - offset;
          const keyEnd = node.key.end - offset;
          if (keyStart >= 0 && keyEnd <= trimmed.length && keyStart < keyEnd) {
            edits.push({ pos: keyStart, order: 1, text: `${SANDBOX_KEY_GUARD_PARAM}(` });
            edits.push({ pos: keyEnd, order: 0, text: ")" });
          }
        }
        break;
      }
    }

    for (const k of Object.keys(node)) {
      if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "raw") continue;
      const child = node[k];
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item && typeof item === "object" && typeof item.type === "string") {
            visit(item, node, k, scopeBindings);
            if (failureReason) return;
          }
        }
      } else if (child && typeof child === "object" && typeof child.type === "string") {
        visit(child, node, k, scopeBindings);
        if (failureReason) return;
      }
    }
  };

  // Visit statements inside the wrapper function body (skipping the synthetic `"use strict";` directive at index 0)
  const stmts: AnyAstNode[] = Array.isArray(wrapperBody.body) ? wrapperBody.body.slice(1) : [];
  const topScope = collectBlockBindings(stmts);
  for (const stmt of stmts) {
    visit(stmt, wrapperBody, "body", topScope);
    if (failureReason) break;
  }

  if (failureReason) {
    return { ok: false, reason: failureReason };
  }
  return { ok: true, edits, hasLoop };
}

/**
 * Validate AI-authored `custom_canvas` render_code with Acorn AST static analysis.
 */
export function validateCustomCanvasSandbox(code: string): SandboxValidationResult {
  if (typeof code !== "string") {
    return { ok: false, reason: "render_code must be a string" };
  }
  const trimmed = code.trim();
  if (!trimmed) {
    return { ok: false, reason: "render_code is empty" };
  }
  if (trimmed.length > 32_000) {
    return { ok: false, reason: "render_code exceeds maximum allowed size (32 KB)" };
  }
  const res = validateAndCollectEdits(trimmed);
  return res.ok ? { ok: true } : { ok: false, reason: res.reason };
}

/**
 * Validate AND instrument `custom_canvas` render_code so every computed property access
 * passes through `assertSafeSandboxKey` (`__ovk`) at runtime.
 */
export function instrumentCustomCanvasCode(
  code: string
): { ok: true; code: string } | { ok: false; reason: string } {
  if (typeof code !== "string") {
    return { ok: false, reason: "render_code must be a string" };
  }
  const trimmed = code.trim();
  if (!trimmed) {
    return { ok: false, reason: "render_code is empty" };
  }
  if (trimmed.length > 32_000) {
    return { ok: false, reason: "render_code exceeds maximum allowed size (32 KB)" };
  }
  const res = validateAndCollectEdits(trimmed);
  if (!res.ok) return res;
  const loopDecl = res.hasLoop
    ? `let ${SANDBOX_LOOP_GUARD_VAR}=0;const ${SANDBOX_BUDGET_FN_VAR}=()=>{if(++${SANDBOX_LOOP_GUARD_VAR}>${SANDBOX_MAX_LOOP_ITERATIONS})throw new Error("Execution budget exceeded");};\n`
    : "";
  if (res.edits.length === 0) {
    return { ok: true, code: `${loopDecl}${trimmed}` };
  }
  // Apply edits from end to start so byte offsets remain exact
  const sorted = res.edits
    .slice()
    .sort((a, b) => (b.pos !== a.pos ? b.pos - a.pos : a.order - b.order));
  let out = trimmed;
  for (const e of sorted) {
    out = out.slice(0, e.pos) + e.text + out.slice(e.pos);
  }
  return { ok: true, code: `${loopDecl}${out}` };
}
