import type { OpenAiConfig, TokenUsage } from "./types";

const DEFAULT_TIMEOUT_MS = 150_000;

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } }
  | { type: "video_url"; video_url: { url: string } };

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
  usage?: TokenUsage;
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

function findBalancedObjectEnd(source: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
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
      if (depth === 0) return i;
    }
  }
  return -1;
}

function scanCandidateJsonObject(source: string): { valid: string | null; firstBalanced: string | null } {
  let firstBalanced: string | null = null;
  let cursor = 0;
  let attempts = 0;
  while (cursor < source.length && attempts < 24) {
    const start = source.indexOf("{", cursor);
    if (start < 0) break;
    attempts++;
    const end = findBalancedObjectEnd(source, start);
    if (end < 0) {
      cursor = start + 1;
      continue;
    }
    const slice = source.slice(start, end + 1);
    if (firstBalanced === null) firstBalanced = slice;
    try {
      const parsed = parseRelaxedJson<unknown>(slice);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { valid: slice, firstBalanced };
      }
    } catch {
      // Not valid JSON (e.g. prose `{v1}`); keep scanning subsequent `{...}` spans
    }
    cursor = start + 1;
  }
  return { valid: null, firstBalanced };
}

export function extractFirstJsonObject(text: string): string | null {
  const trimmed = text.trim();
  // 1. If the entire response is wrapped in an outer markdown fence, strip it without breaking on backticks inside JSON strings
  if (trimmed.startsWith("```") && trimmed.endsWith("```")) {
    const unwrapped = trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```\s*$/, "");
    const outerScan = scanCandidateJsonObject(unwrapped);
    if (outerScan.valid) return outerScan.valid;
    if (outerScan.firstBalanced) return outerScan.firstBalanced;
  }

  // 2. Prefer fenced ```json ... ``` (or ``` ... ```) blocks embedded inside prose
  const fencedJsonRe = /```json\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fencedJsonRe.exec(text)) !== null) {
    const res = scanCandidateJsonObject(m[1] || "");
    if (res.valid) return res.valid;
  }
  const fencedAnyRe = /```[a-zA-Z0-9_-]*\s*([\s\S]*?)```/g;
  while ((m = fencedAnyRe.exec(text)) !== null) {
    const res = scanCandidateJsonObject(m[1] || "");
    if (res.valid) return res.valid;
  }

  // 3. Scan candidate `{...}` spans in raw text, skipping non-JSON prose braces like `Plan {v1}: {"thought": ...}`
  const rawScan = scanCandidateJsonObject(text);
  return rawScan.valid ?? rawScan.firstBalanced;
}

/**
 * Repair common LLM JSON formatting slips (literal newlines/tabs inside strings, trailing commas)
 * without altering valid JSON strings.
 */
export function parseRelaxedJson<T>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    // Sanitize unescaped control characters inside quoted strings & strip trailing commas ONLY outside strings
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
        if (ch === '"') {
          inStr = true;
          out += ch;
        } else if (ch === ",") {
          let j = i + 1;
          while (j < raw.length && /\s/.test(raw[j]!)) j++;
          if (raw[j] === "}" || raw[j] === "]") {
            continue;
          }
          out += ch;
        } else {
          out += ch;
        }
      }
    }
    return JSON.parse(out) as T;
  }
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);
const MAX_TRANSIENT_RETRIES = 2;

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(15_000, Math.round(secs * 1000));
  }
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    return Math.min(15_000, Math.max(0, ts - Date.now()));
  }
  return null;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function extractProviderErrorDetail(errText: string): string {
  const trimmed = errText.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: string | { message?: string; code?: string | number; type?: string };
      message?: string;
      detail?: string;
    };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim().slice(0, 260);
    }
    if (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string") {
      return parsed.error.message.trim().slice(0, 260);
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim().slice(0, 260);
    }
    if (typeof parsed.detail === "string" && parsed.detail.trim()) {
      return parsed.detail.trim().slice(0, 260);
    }
  } catch {
    // Plain text error body
  }
  return trimmed.slice(0, 260);
}

function formatApiHttpError(status: number, errText: string, model: string): Error {
  const detail = extractProviderErrorDetail(errText);
  const suffix = detail ? ` (${detail})` : "";
  if (status === 401) {
    return new Error(
      `API 401: Unauthorized — invalid or missing API key. Check your API key in Settings.${suffix}`
    );
  }
  if (status === 403) {
    return new Error(
      `API 403: Forbidden — access denied for model "${model}" or endpoint. Check API permissions/billing in Settings.${suffix}`
    );
  }
  if (status === 404) {
    return new Error(
      `API 404: Not Found — model "${model}" or endpoint URL was not found. Check Base URL and model name in Settings.${suffix}`
    );
  }
  if (status === 429) {
    return new Error(
      `API 429: Rate limited or quota exceeded — wait briefly or check provider quota/billing.${suffix}`
    );
  }
  if (status === 502 || status === 503 || status === 504) {
    return new Error(
      `API ${status}: Upstream AI provider temporarily unavailable. Retry in a moment.${suffix}`
    );
  }
  return new Error(`API ${status}: ${detail || "Request failed"}`);
}

async function fetchWithTransientRetry(
  doFetch: () => Promise<Response>,
  opts: {
    signal: AbortSignal;
    externalSignal?: AbortSignal;
    baseUrl: string;
    timeoutMs: number;
  }
): Promise<Response> {
  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    if (opts.signal.aborted) {
      if (opts.externalSignal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      throw new Error(
        `Request timed out after ${Math.round(opts.timeoutMs / 1000)}s contacting ${opts.baseUrl}.`
      );
    }
    let res: Response;
    try {
      res = await doFetch();
    } catch (err) {
      if (opts.externalSignal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (opts.signal.aborted) {
        throw new Error(
          `Request timed out after ${Math.round(opts.timeoutMs / 1000)}s contacting ${opts.baseUrl}.`
        );
      }
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Network error contacting ${opts.baseUrl}: ${msg}. Check your connection, Base URL, or local server status.`
      );
    }

    if (!RETRYABLE_HTTP_STATUSES.has(res.status) || attempt === MAX_TRANSIENT_RETRIES) {
      return res;
    }

    const retryAfterMs = parseRetryAfterMs(res.headers?.get("retry-after") ?? null);
    const delayMs = retryAfterMs ?? 300 * Math.pow(2, attempt);
    // Drain/cancel body to free socket before retry
    try {
      await res.body?.cancel();
    } catch {
      // ignore cancel errors
    }
    await sleepWithSignal(delayMs, opts.signal);
  }
  throw new Error(`Network error contacting ${opts.baseUrl}: retries exhausted.`);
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
          body: JSON.stringify({ url, method: "GET", apiKey: cfg.apiKey.trim(), probe: true }),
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
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchWithTransientRetry(
      () =>
        shouldUseLocalDevProxy()
          ? fetch("/api/ai/proxy", {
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
          : fetch(url, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${cfg.apiKey.trim() || "local-bridge"}`,
              },
              signal: controller.signal,
              body: JSON.stringify(payload),
            }),
      {
        signal: controller.signal,
        externalSignal: opts?.signal,
        baseUrl: normalizeBaseUrl(cfg.baseUrl),
        timeoutMs,
      }
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw formatApiHttpError(res.status, errText, model);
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
      } else if (part.type === "image_url" || part.type === "video_url") {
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

function normalizeTokenUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
  const completion = Number(u.completion_tokens ?? u.output_tokens ?? 0);
  const total = Number(u.total_tokens ?? (prompt + completion));
  if (!Number.isFinite(total) || total <= 0) return undefined;
  return {
    prompt_tokens: Number.isFinite(prompt) && prompt >= 0 ? Math.round(prompt) : 0,
    completion_tokens: Number.isFinite(completion) && completion >= 0 ? Math.round(completion) : 0,
    total_tokens: Math.round(total),
  };
}

/**
 * Strip complete or in-progress `<think>...</think>` / `<thinking>...</thinking>` blocks
 * from streamed content so live UI streaming only emits clean user-facing prose while
 * routing thoughts to `onReasoning`.
 */
function splitStreamingThinkContent(raw: string): { visible: string; thinkSoFar: string } {
  let visible = "";
  const thinks: string[] = [];
  let cursor = 0;
  const openRe = /<think(?:ing)?>/gi;
  while (cursor < raw.length) {
    openRe.lastIndex = cursor;
    const m = openRe.exec(raw);
    if (!m) {
      visible += raw.slice(cursor);
      break;
    }
    const openIdx = m.index;
    const openTag = m[0];
    const closeTag = openTag.toLowerCase() === "<thinking>" ? "</thinking>" : "</think>";
    visible += raw.slice(cursor, openIdx);
    const contentStart = openIdx + openTag.length;
    const closeIdx = raw.toLowerCase().indexOf(closeTag, contentStart);
    if (closeIdx === -1) {
      thinks.push(raw.slice(contentStart));
      break;
    }
    thinks.push(raw.slice(contentStart, closeIdx));
    cursor = closeIdx + closeTag.length;
  }
  return {
    visible: visible.replace(/^\s+/, ""),
    thinkSoFar: thinks.join("\n\n").trim(),
  };
}

async function parseSseChatCompletionStream(
  res: Response,
  opts?: {
    onTextDelta?: (textSoFar: string) => void;
    onReasoning?: (reasoning: string) => void;
  }
): Promise<{
  rawContent: string;
  providerReasoning: string;
  toolCalls: ToolCall[];
  finishReason?: string;
  reportedModel: string;
  usage?: TokenUsage;
}> {
  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error("Streaming response had no readable body.");
  }
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let rawContent = "";
  let providerReasoning = "";
  let finishReason: string | undefined;
  let reportedModel = "";
  let usage: TokenUsage | undefined;
  let lastVisibleEmitted = "";
  let lastReasoningLen = 0;

  const toolSlots: Array<{ id: string; hasExplicitId: boolean; name: string; arguments: string }> = [];
  const activeSlotByRawIndex = new Map<number, number>();
  const slotById = new Map<string, number>();
  let lastActiveSlot = -1;

  const isCompleteJson = (s: string): boolean => {
    const t = s.trim();
    if (!t) return false;
    try {
      JSON.parse(t);
      return true;
    } catch {
      return false;
    }
  };

  const processDataLine = (payloadStr: string) => {
    const trimmed = payloadStr.trim();
    if (!trimmed || trimmed === "[DONE]") return;
    let chunk: {
      error?: string | { message?: string; code?: string | number; type?: string };
      model?: string;
      usage?: unknown;
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    try {
      chunk = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (chunk.error) {
      const errObj = typeof chunk.error === "object" && chunk.error !== null ? chunk.error : null;
      const errMsg =
        typeof chunk.error === "string"
          ? chunk.error
          : errObj?.message || JSON.stringify(chunk.error).slice(0, 260);
      const errCode = errObj?.code ?? errObj?.type;
      throw new Error(
        `Provider stream error${errCode ? ` (${errCode})` : ""}: ${errMsg}`
      );
    }
    if (typeof chunk.model === "string" && chunk.model.trim()) {
      reportedModel = chunk.model.trim();
    }
    if (chunk.usage) {
      const parsedUsage = normalizeTokenUsage(chunk.usage);
      if (parsedUsage) usage = parsedUsage;
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (typeof choice.finish_reason === "string" && choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
    const delta = choice.delta;
    if (!delta) return;

    const rDelta =
      typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string"
        ? delta.reasoning
        : "";
    if (rDelta) {
      providerReasoning += rDelta;
      if (providerReasoning.length - lastReasoningLen >= 160 || rDelta.includes("\n")) {
        lastReasoningLen = providerReasoning.length;
        opts?.onReasoning?.(providerReasoning.trim());
      }
    }

    if (typeof delta.content === "string" && delta.content.length > 0) {
      rawContent += delta.content;
      const { visible, thinkSoFar } = splitStreamingThinkContent(rawContent);
      if (
        thinkSoFar &&
        !providerReasoning &&
        opts?.onReasoning &&
        (thinkSoFar.length - lastReasoningLen >= 160 || delta.content.includes("\n"))
      ) {
        lastReasoningLen = thinkSoFar.length;
        opts.onReasoning(thinkSoFar);
      }
      // Only emit live assistant text when no tool_calls have started streaming
      if (toolSlots.length === 0 && opts?.onTextDelta) {
        if (visible !== lastVisibleEmitted) {
          lastVisibleEmitted = visible;
          opts.onTextDelta(visible);
        }
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const incomingId = typeof tc.id === "string" && tc.id.trim() ? tc.id.trim() : "";
        const incomingName = typeof tc.function?.name === "string" ? tc.function.name : "";
        const incomingArgs = typeof tc.function?.arguments === "string" ? tc.function.arguments : "";
        const hasRawIdx = typeof tc.index === "number" && Number.isFinite(tc.index);

        let slotIdx: number;
        if (incomingId && slotById.has(incomingId)) {
          slotIdx = slotById.get(incomingId)!;
        } else {
          const candIdx = hasRawIdx
            ? activeSlotByRawIndex.get(tc.index!)
            : lastActiveSlot >= 0
            ? lastActiveSlot
            : undefined;
          const cur = candIdx !== undefined ? toolSlots[candIdx] : undefined;
          const needsNewSlot =
            !cur ||
            (incomingId.length > 0 && cur.hasExplicitId && incomingId !== cur.id) ||
            (incomingId.length > 0 && !cur.hasExplicitId && (cur.name.length > 0 || cur.arguments.length > 0)) ||
            (incomingName.length > 0 &&
              cur.name.length > 0 &&
              cur.arguments.trim().length > 0 &&
              (isCompleteJson(cur.arguments) || incomingArgs.trim().startsWith("{")));

          if (needsNewSlot) {
            slotIdx = toolSlots.length;
            toolSlots.push({
              id: incomingId || `call_${Date.now()}_${slotIdx}`,
              hasExplicitId: Boolean(incomingId),
              name: "",
              arguments: "",
            });
          } else {
            slotIdx = candIdx!;
          }
        }

        const slot = toolSlots[slotIdx]!;
        if (hasRawIdx) {
          activeSlotByRawIndex.set(tc.index!, slotIdx);
        }
        lastActiveSlot = slotIdx;
        if (incomingId) {
          slot.id = incomingId;
          slot.hasExplicitId = true;
          slotById.set(incomingId, slotIdx);
        }
        if (incomingName) {
          if (!slot.name) {
            slot.name = incomingName;
          } else if (incomingName === slot.name) {
            // Some OpenAI-compatible gateways repeat the full function name on every chunk
          } else if (incomingName.startsWith(slot.name)) {
            slot.name = incomingName;
          } else {
            slot.name += incomingName;
          }
        }
        if (incomingArgs) slot.arguments += incomingArgs;
      }
      if (toolSlots.length > 0 && lastVisibleEmitted && opts?.onTextDelta) {
        // Clear streamed preamble once tool calls start so UI doesn't flash partial tool prose
        lastVisibleEmitted = "";
        opts.onTextDelta("");
      }
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx: number;
      while ((nlIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nlIdx).replace(/\r$/, "");
        buffer = buffer.slice(nlIdx + 1);
        if (line.startsWith("data:")) {
          processDataLine(line.slice(5));
        }
      }
    }
    const rem = (buffer + decoder.decode()).trim();
    if (rem.startsWith("data:")) {
      processDataLine(rem.slice(5));
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors on completed/errored stream
    }
  }

  const toolCalls: ToolCall[] = toolSlots
    .filter((tc) => tc.name.trim().length > 0)
    .map((tc) => ({
      id: tc.id,
      type: "function" as const,
      function: {
        name: tc.name.trim(),
        arguments: tc.arguments || "{}",
      },
    }));

  return {
    rawContent,
    providerReasoning,
    toolCalls,
    finishReason,
    reportedModel,
    usage,
  };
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
    onTextDelta?: (textSoFar: string) => void;
    stream?: boolean;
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
  const wantStream = Boolean(opts?.stream || opts?.onTextDelta);
  const buildPayload = (includeStreamOptions: boolean): Record<string, unknown> => {
    const p: Record<string, unknown> = {
      model,
      messages,
      max_tokens: opts?.maxTokens ?? 4096,
    };
    if (tools.length > 0) {
      p.tools = sanitizeToolDefinitionsForCompat(tools);
      p.tool_choice = opts?.toolChoice ?? "auto";
    }
    if (wantStream) {
      p.stream = true;
      if (includeStreamOptions) {
        p.stream_options = { include_usage: true };
      }
    }
    return p;
  };

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (opts?.signal) {
    if (opts.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    opts.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const normalizedBase = normalizeBaseUrl(cfg.baseUrl);

  const sendRequest = async (payloadObj: Record<string, unknown>): Promise<Response> =>
    fetchWithTransientRetry(
      () =>
        shouldUseLocalDevProxy()
          ? fetch("/api/ai/proxy", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({
                url,
                method: "POST",
                apiKey: cfg.apiKey.trim(),
                payload: payloadObj,
              }),
            })
          : fetch(url, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${cfg.apiKey.trim() || "local-bridge"}`,
              },
              signal: controller.signal,
              body: JSON.stringify(payloadObj),
            }),
      {
        signal: controller.signal,
        externalSignal: opts?.signal,
        baseUrl: normalizedBase,
        timeoutMs,
      }
    );

  try {
    let payload = buildPayload(true);
    let res = await sendRequest(payload);

    // Some OpenAI-compatible gateways (incl. FastAPI/vLLM/Pydantic 422) reject `stream_options`; transparently retry with `stream: true` only
    if (!res.ok && wantStream && (res.status === 400 || res.status === 422)) {
      const errText = await res.text().catch(() => "");
      if (/stream_options|include_usage|unknown.*field|extra.*forbidden/i.test(errText)) {
        payload = buildPayload(false);
        res = await sendRequest(payload);
      } else {
        throw formatApiHttpError(res.status, errText, model);
      }
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw formatApiHttpError(res.status, errText, model);
    }

    const resContentType = (res.headers?.get("content-type") || "").toLowerCase();
    if (wantStream && resContentType.includes("text/event-stream") && res.body) {
      const streamed = await parseSseChatCompletionStream(res, {
        onTextDelta: opts?.onTextDelta,
        onReasoning: opts?.onReasoning,
      });
      const reportedModel =
        streamed.reportedModel ||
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
      const { clean, reasoning: tagReasoning } = stripThinkTags(streamed.rawContent);
      const combinedReasoning = [streamed.providerReasoning.trim(), tagReasoning]
        .filter(Boolean)
        .join("\n\n")
        .trim();
      if (combinedReasoning) {
        opts?.onReasoning?.(combinedReasoning);
      }
      if (!clean && !streamed.rawContent && streamed.toolCalls.length === 0) {
        throw new Error("Model returned an empty response.");
      }
      return {
        content: clean || streamed.rawContent,
        reasoning: combinedReasoning,
        toolCalls: streamed.toolCalls,
        finishReason: streamed.finishReason,
        usage: streamed.usage,
      };
    }

    const body = (await res.json()) as {
      model?: string;
      usage?: unknown;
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
      usage: normalizeTokenUsage(body.usage),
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
