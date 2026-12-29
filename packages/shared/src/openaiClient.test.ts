import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatCompletionJson,
  chatCompletionWithTools,
  extractFirstJsonObject,
  filterChatModels,
  isToolsUnsupportedError,
  isVisionUnsupportedError,
  listOpenAiModels,
  normalizeBaseUrl,
  parseRelaxedJson,
  stripImagesFromMessages,
  stripThinkTags,
} from "./openaiClient";
import { TEST_OPENAI_CONFIG } from "./test/fixtures";

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("openaiClient protocol resilience, SSE streaming, and JSON recovery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("normalizes base URLs, strips <think> tags, and extracts relaxed JSON", () => {
    expect(normalizeBaseUrl("https://api.example.com/v1/")).toBe("https://api.example.com/v1");
    expect(stripThinkTags("<think>hidden</think>Visible")).toEqual({
      clean: "Visible",
      reasoning: "hidden",
    });
    expect(stripThinkTags("<thinking>step 1</thinking>Final")).toEqual({
      clean: "Final",
      reasoning: "step 1",
    });
    expect(extractFirstJsonObject('prefix {"a": 1, "b": "hi"} suffix')).toBe('{"a": 1, "b": "hi"}');
    const extracted = extractFirstJsonObject('```json\n{"ok": true, "items": [1, 2,],}\n```')!;
    expect(parseRelaxedJson(extracted)).toEqual({
      ok: true,
      items: [1, 2],
    });
  });

  it("detects unsupported tools/vision errors and strips images from multimodal messages", () => {
    expect(isToolsUnsupportedError(new Error("API 400: model does not support tools"))).toBe(true);
    expect(isToolsUnsupportedError(new Error("API 500: internal server error"))).toBe(false);
    expect(
      isVisionUnsupportedError(new Error("API 400: image_url is not supported by this model"))
    ).toBe(true);
    expect(isVisionUnsupportedError(new Error("API 401: unauthorized"))).toBe(false);

    const stripped = stripImagesFromMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "Review this frame" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,abc" } },
        ],
      },
    ]);
    expect(typeof stripped[0]!.content).toBe("string");
    expect(stripped[0]!.content).toContain("Review this frame");
    expect(stripped[0]!.content).not.toContain("data:image/jpeg");
  });

  it("parses SSE toolCalls without doubling repeated gateway function names and strips streamed <think>", async () => {
    const deltas: string[] = [];
    const reasonings: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"Planning cut..."}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"<think>secret"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":" thought</think>Hello"}}]}\n\n',
          // Gateway repeats full function name on every chunk
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"edit_video_clips","arguments":"{\\"ops\\":["}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"edit_video_clips","arguments":"]}"}}]}}]}\n\n',
          'data: {"usage":{"input_tokens":120,"output_tokens":45}}\n\n',
          "data: [DONE]\n\n",
        ])
      )
    );

    const res = await chatCompletionWithTools(
      TEST_OPENAI_CONFIG,
      [{ role: "user", content: "Edit" }],
      [
        {
          type: "function",
          function: {
            name: "edit_video_clips",
            description: "Edit clips",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      {
        onTextDelta: (txt) => deltas.push(txt),
        onReasoning: (txt) => reasonings.push(txt),
      }
    );

    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0]!.function.name).toBe("edit_video_clips");
    expect(res.toolCalls[0]!.function.arguments).toBe('{"ops":[]}');
    expect(reasonings.join("")).toContain("Planning cut...");
    // Streamed preamble should be cleared once tool_calls begin
    expect(deltas[deltas.length - 1]).toBe("");
    expect(res.usage).toEqual({
      prompt_tokens: 120,
      completion_tokens: 45,
      total_tokens: 165,
    });
  });

  it("retries without stream_options when a gateway rejects stream_options with 400", async () => {
    const calls: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        calls.push(body);
        if (body.stream_options) {
          return new Response(
            JSON.stringify({ error: { message: "Unknown parameter: stream_options" } }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        }
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"Recovered cleanly"}}]}\n\n',
          "data: [DONE]\n\n",
        ]);
      })
    );

    const res = await chatCompletionWithTools(
      TEST_OPENAI_CONFIG,
      [{ role: "user", content: "Hi" }],
      [],
      { onTextDelta: () => {} }
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]!.stream_options).toBeDefined();
    expect(calls[1]!.stream_options).toBeUndefined();
    expect(res.content).toBe("Recovered cleanly");
  });

  it("retries once on malformed JSON in chatCompletionJson and filters chat models cleanly", async () => {
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        const u = String(url);
        if (u.endsWith("/models")) {
          return new Response(
            JSON.stringify({
              data: [
                { id: "gpt-4.1" },
                { id: "text-embedding-3-large" },
                { id: "whisper-1" },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        attempt++;
        const content = attempt === 1 ? "not valid json at all" : '{"score": 92}';
        return new Response(
          JSON.stringify({ choices: [{ message: { content } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const parsed = await chatCompletionJson<{ score: number }>(TEST_OPENAI_CONFIG, [
      { role: "user", content: "Score it" },
    ]);
    expect(attempt).toBe(2);
    expect(parsed.score).toBe(92);

    const rawModels = await listOpenAiModels(TEST_OPENAI_CONFIG);
    expect(rawModels).toContain("gpt-4.1");
    expect(filterChatModels(rawModels)).toEqual(["gpt-4.1"]);
  });
});
