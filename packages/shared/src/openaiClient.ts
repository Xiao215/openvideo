import type { OpenAiConfig } from "./types";

const DEFAULT_TIMEOUT_MS = 150_000;

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export interface ToolFunctionSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolDefinition {
  type: "function";
  function: ToolFunctionSpec;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export type ChatMessage =
  | {
      role: "system" | "user";
      content: string | ChatContentPart[];
    }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: ToolCall[];
    }
  | {
      role: "tool";
      tool_call_id: string;
      name?: string;
      content: string;
    };

export interface ToolCompletionResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finishReason?: string;
}

export interface ObservedModelEvent {
  requestedModel: string;
  resolvedModel: string;
  baseUrl: string;
  isOverride: boolean;
}

export type ActiveModelSource = "api_response" | "models_list" | "config";

export interface ActiveModelInfo {
  name: string;
  source: ActiveModelSource;
}

type ObservedModelListener = (event: ObservedModelEvent) => void;
const observedModelListeners = new Set<ObservedModelListener>();

export function subscribeObservedModel(listener: ObservedModelListener): () => void {
  observedModelListeners.add(listener);
  return () => {
    observedModelListeners.delete(listener);
  };
}

function notifyObservedModel(event: ObservedModelEvent): void {
  for (const listener of observedModelListeners) {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  }
}

export function resolveActiveModelName(params: {
  configuredModel: string;
  availableModels?: string[];
  observedModel?: string | null;
}): ActiveModelInfo {
  const observed = (params.observedModel ?? "").trim();
  if (observed) {
    return { name: observed, source: "api_response" };
  }
  const configured = (params.configuredModel ?? "").trim();
  const list = params.availableModels ?? [];
  if (configured) {
    const exact = list.find((m) => m.toLowerCase() === configured.toLowerCase());
    if (exact) {
      return { name: exact, source: "models_list" };
    }
    return { name: configured, source: "config" };
  }
  if (list.length > 0 && list[0]) {
    return { name: list[0], source: "models_list" };
  }
  return { name: "", source: "config" };
}

export function normalizeBaseUrl(baseUrl: string): string {
  let clean = baseUrl.trim().replace(/\/+$/, "");
  if (!clean) return "";
  if (clean.endsWith("/chat/completions")) {
    clean = clean.slice(0, -"/chat/completions".length);
  } else if (clean.endsWith("/models")) {
    clean = clean.slice(0, -"/models".length);
  }
  clean = clean.replace(/\/+$/, "");
  if (/\/(?:v\d+(?:alpha|beta)?(?:\/openai)?|openai)$/i.test(clean)) {
    return clean;
  }
  return `${clean}/v1`;
}

const NON_CHAT_MODEL_RE =
  /(?:^|[/:_-])(?:text-embedding|embedding|embed|whisper|tts|dall-e|gpt-image|imagen|moderation|omni-moderation|babbage|davinci|curie|ada|transcribe|realtime|sora|rerank)(?:$|[/:_.-])/i;

/**
 * Filter obvious non-chat utility models (embeddings, TTS, Whisper, image-gen, etc.)
 * from a provider's `/v1/models` list. Falls back to the full deduplicated list if
 * filtering would remove every model.
 */
export function filterChatModels(models: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const raw of models) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    deduped.push(id);
  }
  const filtered = deduped.filter((id) => !NON_CHAT_MODEL_RE.test(id));
  return filtered.length > 0 ? filtered : deduped;
}

export function extractFirstJsonObject(text: string): string | null {
  // Strip outer markdown fence if present at start/end, without breaking on backticks inside JSON strings
  const trimmed = text.trim();
  const candidate = trimmed.startsWith("```")
    ? trimmed
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```\s*$/, "")
    : text;
  const start = candidate.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return candidate.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Repair common LLM JSON formatting slips (literal newlines/tabs inside strings, trailing commas)
 * without altering valid JSON strings.
 */
export function parseRelaxedJson<T>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    // Sanitize unescaped control characters inside quoted strings & strip trailing commas before } or ]
    let out = "";
    let inStr = false;
    let esc = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i]!;
      if (inStr) {
        if (esc) {
          out += ch;
          esc = false;
        } else if (ch === "\\") {
          out += ch;
          esc = true;
        } else if (ch === '"') {
          out += ch;
          inStr = false;
        } else if (ch === "\n") {
          out += "\\n";
        } else if (ch === "\r") {
          out += "\\r";
        } else if (ch === "\t") {
          out += "\\t";
        } else {
          const code = ch.charCodeAt(0);
          out += code < 0x20 ? " " : ch;
        }
      } else {
        if (ch === '"') inStr = true;
        out += ch;
      }
    }
    const noTrailing = out.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(noTrailing) as T;
  }
}

function shouldUseLocalDevProxy(): boolean {
  return (
    typeof window !== "undefined" &&
    !("__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)) &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1")
  );
}

export async function listOpenAiModels(
  cfg: OpenAiConfig,
  externalSignal?: AbortSignal
): Promise<string[]> {
  if (!cfg.baseUrl.trim()) return [];
  const url = `${normalizeBaseUrl(cfg.baseUrl)}/models`;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) return [];
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = shouldUseLocalDevProxy()
      ? await fetch("/api/ai/proxy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ url, method: "GET", apiKey: cfg.apiKey.trim() }),
        })
      : await fetch(url, {
          headers: cfg.apiKey.trim()
            ? { Authorization: `Bearer ${cfg.apiKey.trim()}` }
            : {},
          signal: controller.signal,
        });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const rawList = Array.isArray(data.data)
      ? data.data.map((m) => m.id)
      : Array.isArray(data.models)
      ? data.models.map((m) => m.id ?? m.name)
      : [];
    return rawList.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
  }
}

export function stripThinkTags(text: string): { clean: string; reasoning: string } {
  const parts: string[] = [];
  const clean = text
    .replace(/<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/gi, (_, inner: string) => {
      const t = String(inner || "").trim();
      if (t) parts.push(t);
      return "";
    })
    .trim();
  return { clean, reasoning: parts.join("\n\n") };
}

export async function chatCompletionText(
  cfg: OpenAiConfig,
  messages: ChatMessage[],
  opts?: {
    modelOverride?: string;
    maxTokens?: number;
    signal?: AbortSignal;
    onReasoning?: (reasoning: string) => void;
  }
): Promise<string> {
  if (!cfg.baseUrl.trim()) {
    throw new Error("OpenAI-compatible API Base URL is not configured.");
  }
  const model = (opts?.modelOverride || cfg.model || "").trim();
  if (!model) {
    throw new Error("AI model is not configured. Pick a model in Settings.");
  }
  const url = `${normalizeBaseUrl(cfg.baseUrl)}/chat/completions`;
  const payload = {
    model,
    messages,
    max_tokens: opts?.maxTokens ?? 3200,
  };

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (opts?.signal) {
    if (opts.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    opts.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(
    () => controller.abort(),
    cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );

  try {
    const res = shouldUseLocalDevProxy()
      ? await fetch("/api/ai/proxy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            url,
            method: "POST",
            apiKey: cfg.apiKey.trim(),
            payload,
          }),
        })
      : await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey.trim() || "local-bridge"}`,
          },
          signal: controller.signal,
          body: JSON.stringify(payload),
        });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`API ${res.status}: ${errText.slice(0, 260)}`);
    }

    const body = (await res.json()) as {
      model?: string;
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
        };
      }>;
    };
    const reportedModel =
      (typeof body.model === "string" && body.model.trim()) ||
      res.headers?.get("openai-model")?.trim() ||
      res.headers?.get("x-model")?.trim() ||
      "";
    if (reportedModel) {
      notifyObservedModel({
        requestedModel: payload.model,
        resolvedModel: reportedModel,
        baseUrl: normalizeBaseUrl(cfg.baseUrl),
        isOverride: Boolean(opts?.modelOverride && opts.modelOverride !== cfg.model),
      });
    }
    const msg = body.choices?.[0]?.message;
    const rawContent = msg?.content;
    if (!rawContent) {
      throw new Error("Model returned an empty response.");
    }
    const { clean, reasoning: tagReasoning } = stripThinkTags(rawContent);
    const providerReasoning = (msg?.reasoning_content || msg?.reasoning || "").trim();
    const combinedReasoning = [providerReasoning, tagReasoning].filter(Boolean).join("\n\n").trim();
    if (combinedReasoning) {
      opts?.onReasoning?.(combinedReasoning);
    }
    return clean || rawContent;
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onExternalAbort);
  }
}

export function isToolsUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return (
    /API (?:400|404|422|501):/i.test(msg) &&
    /tool|function|unsupported|not support|invalid.*param|unknown.*field|schema/i.test(msg)
  );
}

/**
 * Detect provider errors when a text-only BYO-AI model (e.g., DeepSeek-R1, Llama 3.3, Qwen)
 * rejects multimodal `image_url` content parts so callers can retry cleanly as text-only.
 */
export function isVisionUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return (
    /API (?:400|404|422|501):/i.test(msg) &&
    /image_url|vision|multimodal|does not support image|cannot read image|content.*must be.*string|invalid.*image/i.test(
      msg
    )
  );
}

/**
 * Flatten any multimodal `ChatContentPart[]` messages into plain text strings
 * (preserving all text, tool_calls, and tool responses) for text-only BYO-AI models.
 */
export function stripImagesFromMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const textParts: string[] = [];
    let omittedImages = 0;
    for (const part of m.content) {
      if (part.type === "text" && part.text) {
        textParts.push(part.text);
      } else if (part.type === "image_url") {
        omittedImages += 1;
      }
    }
    if (omittedImages > 0) {
      textParts.push(
        `[${omittedImages} visual frame${omittedImages === 1 ? "" : "s"} omitted — active model is text-only; rely on timeline overview, clip metadata, and linter output]`
      );
    }
    return {
      ...m,
      content: textParts.join("\n"),
    };
  });
}

function sanitizeSchemaForProviderCompat(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeSchemaForProviderCompat(item));
  }
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    // Gemini OpenAI-compat, Vertex, and several Ollama/vLLM backends reject `additionalProperties` / `$schema`
    if (k === "additionalProperties" || k === "$schema") continue;
    out[k] = sanitizeSchemaForProviderCompat(v);
  }
  return out;
}

export function sanitizeToolDefinitionsForCompat(tools: ToolDefinition[]): ToolDefinition[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.function.name,
      description: t.function.description,
      parameters: sanitizeSchemaForProviderCompat(t.function.parameters) as Record<string, unknown>,
    },
  }));
}

export async function chatCompletionWithTools(
  cfg: OpenAiConfig,
  messages: ChatMessage[],
  tools: ToolDefinition[],
  opts?: {
    modelOverride?: string;
    maxTokens?: number;
    toolChoice?: "auto" | "none" | "required";
    signal?: AbortSignal;
    onReasoning?: (reasoning: string) => void;
  }
): Promise<ToolCompletionResult> {
  if (!cfg.baseUrl.trim()) {
    throw new Error("OpenAI-compatible API Base URL is not configured.");
  }
  const model = (opts?.modelOverride || cfg.model || "").trim();
  if (!model) {
    throw new Error("AI model is not configured. Pick a model in Settings.");
  }
  const url = `${normalizeBaseUrl(cfg.baseUrl)}/chat/completions`;
  const payload: Record<string, unknown> = {
    model,
    messages,
    max_tokens: opts?.maxTokens ?? 4096,
  };
  if (tools.length > 0) {
    payload.tools = sanitizeToolDefinitionsForCompat(tools);
    payload.tool_choice = opts?.toolChoice ?? "auto";
  }

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (opts?.signal) {
    if (opts.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    opts.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(
    () => controller.abort(),
    cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );

  try {
    const res = shouldUseLocalDevProxy()
      ? await fetch("/api/ai/proxy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            url,
            method: "POST",
            apiKey: cfg.apiKey.trim(),
            payload,
          }),
        })
      : await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey.trim() || "local-bridge"}`,
          },
          signal: controller.signal,
          body: JSON.stringify(payload),
        });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`API ${res.status}: ${errText.slice(0, 320)}`);
    }

    const body = (await res.json()) as {
      model?: string;
      choices?: Array<{
        finish_reason?: string;
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    const reportedModel =
      (typeof body.model === "string" && body.model.trim()) ||
      res.headers?.get("openai-model")?.trim() ||
      res.headers?.get("x-model")?.trim() ||
      "";
    if (reportedModel) {
      notifyObservedModel({
        requestedModel: String(payload.model),
        resolvedModel: reportedModel,
        baseUrl: normalizeBaseUrl(cfg.baseUrl),
        isOverride: Boolean(opts?.modelOverride && opts.modelOverride !== cfg.model),
      });
    }

    const choice = body.choices?.[0];
    const msg = choice?.message;
    const rawContent = typeof msg?.content === "string" ? msg.content : "";
    const { clean, reasoning: tagReasoning } = stripThinkTags(rawContent);
    const providerReasoning = (msg?.reasoning_content || msg?.reasoning || "").trim();
    const combinedReasoning = [providerReasoning, tagReasoning].filter(Boolean).join("\n\n").trim();
    if (combinedReasoning) {
      opts?.onReasoning?.(combinedReasoning);
    }

    const toolCalls: ToolCall[] = Array.isArray(msg?.tool_calls)
      ? msg!.tool_calls
          .filter((tc) => tc && tc.function && typeof tc.function.name === "string" && tc.function.name.trim())
          .map((tc, idx) => ({
            id: typeof tc.id === "string" && tc.id.trim() ? tc.id : `call_${Date.now()}_${idx}`,
            type: "function" as const,
            function: {
              name: tc.function!.name!.trim(),
              arguments:
                typeof tc.function!.arguments === "string"
                  ? tc.function!.arguments
                  : JSON.stringify(tc.function!.arguments ?? {}),
            },
          }))
      : [];

    if (!clean && !rawContent && toolCalls.length === 0) {
      throw new Error("Model returned an empty response.");
    }

    return {
      content: clean || rawContent,
      reasoning: combinedReasoning,
      toolCalls,
      finishReason: choice?.finish_reason,
    };
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onExternalAbort);
  }
}

export async function chatCompletionJson<T>(
  cfg: OpenAiConfig,
  messages: ChatMessage[],
  opts?: {
    modelOverride?: string;
    maxTokens?: number;
    signal?: AbortSignal;
    onReasoning?: (reasoning: string) => void;
  }
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptMessages: ChatMessage[] =
      attempt === 0
        ? messages
        : [
            ...messages,
            {
              role: "user",
              content:
                "IMPORTANT: Your previous response was truncated or had invalid JSON syntax. Return ONE compact, complete, strictly valid JSON object ONLY (no markdown fences). Keep custom_canvas render_code concise by calling built-in fx.* helpers instead of long raw Canvas2D loops.",
            },
          ];
    try {
      const text = await chatCompletionText(cfg, attemptMessages, opts);
      const slice = extractFirstJsonObject(text);
      if (!slice) {
        throw new Error(`Model response did not contain valid JSON: ${text.slice(0, 200)}`);
      }
      return parseRelaxedJson<T>(slice);
    } catch (err) {
      lastErr = err;
      if (opts?.signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable =
        /valid JSON|Unexpected end|JSON|SyntaxError|empty response/i.test(msg);
      if (!retryable || attempt === 1) throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
