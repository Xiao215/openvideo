import type { OpenAiConfig } from "./types";

const DEFAULT_TIMEOUT_MS = 150_000;

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ChatContentPart[];
}

export function normalizeBaseUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (clean.endsWith("/v1")) return clean;
  if (clean.endsWith("/chat/completions")) {
    return clean.slice(0, -"/chat/completions".length);
  }
  return `${clean}/v1`;
}

export function extractFirstJsonObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]! : text;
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

function shouldUseLocalDevProxy(): boolean {
  return (
    typeof window !== "undefined" &&
    !("__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)) &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1")
  );
}

export async function listOpenAiModels(cfg: OpenAiConfig): Promise<string[]> {
  if (!cfg.baseUrl.trim()) return [];
  const url = `${normalizeBaseUrl(cfg.baseUrl)}/models`;
  const controller = new AbortController();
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
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    return (data.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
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
  const url = `${normalizeBaseUrl(cfg.baseUrl)}/chat/completions`;
  const payload = {
    model: opts?.modelOverride || cfg.model || "sonnet",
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
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
        };
      }>;
    };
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
  const text = await chatCompletionText(cfg, messages, opts);
  const slice = extractFirstJsonObject(text);
  if (!slice) {
    throw new Error(`Model response did not contain valid JSON: ${text.slice(0, 200)}`);
  }
  return JSON.parse(slice) as T;
}
