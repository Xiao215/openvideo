/**
 * Static security sandbox validator for AI-authored `custom_canvas` render_code.
 * Enforced consistently in:
 *  1. `edit_overlays` tool ingestion (`agentTools.ts`)
 *  2. Deterministic Critic linter (`critic.ts`)
 *  3. Live Preview & Export renderer (`customCanvasRunner.ts`)
 *
 * Ensures LLM-generated motion graphics can use pure Canvas2D + `fx.*` + `Math.*`
 * while strictly blocking host/DOM/network/Tauri/prototype-escape vectors.
 */

export interface SandboxValidationResult {
  ok: boolean;
  reason?: string;
}

export const SANDBOX_SHADOWED_GLOBALS = [
  "window",
  "document",
  "globalThis",
  "self",
  "top",
  "parent",
  "frames",
  "location",
  "navigator",
  "history",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Worker",
  "SharedWorker",
  "ServiceWorker",
  "BroadcastChannel",
  "postMessage",
  "open",
  "close",
  "eval",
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
 * Replace string literals and comments with whitespace while preserving code structure
 * so identifier checks never false-positive on user text like `{ title: "Window View" }`.
 */
function stripCommentsAndStrings(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i]!;
    const next = code[i + 1];
    // Line comment
    if (ch === "/" && next === "/") {
      while (i < n && code[i] !== "\n") i++;
      out += " ";
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    // Single / double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < n && code[i] !== quote) {
        if (code[i] === "\\") i++;
        i++;
      }
      i++;
      out += '""';
      continue;
    }
    // Template literal (preserve `${...}` expressions so hidden calls inside interpolations are still checked!)
    if (ch === "`") {
      i++;
      out += '"';
      while (i < n && code[i] !== "`") {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === "$" && code[i + 1] === "{") {
          out += '" + (';
          i += 2;
          let depth = 1;
          let expr = "";
          while (i < n && depth > 0) {
            if (code[i] === "{") depth++;
            else if (code[i] === "}") {
              depth--;
              if (depth === 0) break;
            }
            expr += code[i];
            i++;
          }
          i++; // skip closing }
          out += stripCommentsAndStrings(expr) + ') + "';
          continue;
        }
        i++;
      }
      i++;
      out += '"';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

const FORBIDDEN_IDENT_RE =
  /\b(window|document|globalThis|localStorage|sessionStorage|indexedDB|caches|cookieStore|fetch|XMLHttpRequest|WebSocket|EventSource|Worker|SharedWorker|ServiceWorker|BroadcastChannel|MessageChannel|postMessage|navigator|eval|Function|AsyncFunction|GeneratorFunction|WebAssembly|Reflect|Proxy|__TAURI__|__TAURI_INTERNALS__|__TAURI_IPC__|process|require|Deno|Bun|setTimeout|setInterval|requestAnimationFrame|queueMicrotask)\b/;

const FORBIDDEN_PROTO_IDENT_RE =
  /\b(constructor|__proto__|prototype|__defineGetter__|__defineSetter__|__lookupGetter__|__lookupSetter__)\b/;

const FORBIDDEN_BRACKET_ESCAPE_RE =
  /\[\s*['"`](?:constructor|__proto__|prototype|__TAURI__|__TAURI_INTERNALS__|eval|Function|globalThis|window|document|fetch|localStorage|process|require)['"`]\s*\]/;

const FORBIDDEN_DYNAMIC_IMPORT_RE = /\bimport\s*(?:\(|\.)/;
const FORBIDDEN_INFINITE_LOOP_RE = /\bwhile\s*\(\s*(?:true|1)\s*\)|\bfor\s*\(\s*;\s*;\s*\)/;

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

  // Raw check for bracket-string prototype/global escapes (e.g. ""["constructor"]["constructor"](...))
  const bracketHit = trimmed.match(FORBIDDEN_BRACKET_ESCAPE_RE);
  if (bracketHit) {
    return {
      ok: false,
      reason: `Blocked unsafe dynamic property access (${bracketHit[0]}) in custom_canvas sandbox`,
    };
  }

  const stripped = stripCommentsAndStrings(trimmed);

  const identHit = stripped.match(FORBIDDEN_IDENT_RE);
  if (identHit) {
    return {
      ok: false,
      reason: `Blocked forbidden host/global identifier '${identHit[1]}' in custom_canvas sandbox`,
    };
  }

  const protoHit = stripped.match(FORBIDDEN_PROTO_IDENT_RE);
  if (protoHit) {
    return {
      ok: false,
      reason: `Blocked unsafe prototype/constructor access '${protoHit[1]}' in custom_canvas sandbox`,
    };
  }

  if (FORBIDDEN_DYNAMIC_IMPORT_RE.test(stripped)) {
    return {
      ok: false,
      reason: "Blocked dynamic import() / import.meta in custom_canvas sandbox",
    };
  }

  if (FORBIDDEN_INFINITE_LOOP_RE.test(stripped)) {
    return {
      ok: false,
      reason: "Blocked unbounded loop (while(true) / for(;;)) in custom_canvas sandbox",
    };
  }

  return { ok: true };
}
