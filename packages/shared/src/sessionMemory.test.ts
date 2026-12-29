import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compactSessionMemory,
  createEmptySessionMemory,
  formatSessionMemoryForPrompt,
  getActiveConversationHistory,
  getConversationTurns,
  getUncompactedTurns,
  hasSessionMemoryContent,
  mergeSessionMemoryDeterministic,
  renderSessionMemoryMarkdown,
  sanitizeSessionMemory,
  selectMessagesForCompaction,
  SESSION_MEMORY_AUTO_COMPACT_CHAR_BUDGET,
  SESSION_MEMORY_AUTO_COMPACT_MIN_MSGS,
  SESSION_MEMORY_KEEP_RECENT,
} from "./sessionMemory";
import {
  makeAgentMessage,
  makeProject,
  makeTimeline,
  makeVideoClip,
  TEST_OPENAI_CONFIG,
} from "./test/fixtures";

describe("sessionMemory sanitization, watermarks, compaction, and formatting", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sanitizes malformed payloads, deduplicates bullets case-insensitively, and enforces caps", () => {
    expect(hasSessionMemoryContent(null)).toBe(false);
    expect(hasSessionMemoryContent(createEmptySessionMemory())).toBe(false);

    const cleaned = sanitizeSessionMemory({
      updated_at: "not-a-num",
      compacted_through_id: "  m-42  ",
      compacted_through_timestamp: -10,
      compacted_count: 14.9,
      creative_goal: "  Make a   crisp  launch reel  ",
      visual_style: ["- Dark editorial", "dark editorial", "• Warm amber accents", "  "],
      user_corrections: Array.from({ length: 12 }, (_, i) => `Constraint ${i + 1}`),
      open_threads: ["Check ending pacing"],
    });

    expect(cleaned.updated_at).toBe(0);
    expect(cleaned.compacted_through_id).toBe("m-42");
    expect(cleaned.compacted_through_timestamp).toBeNull();
    expect(cleaned.compacted_count).toBe(14);
    expect(cleaned.creative_goal).toBe("Make a crisp launch reel");
    expect(cleaned.visual_style).toEqual(["Dark editorial", "Warm amber accents"]);
    expect(cleaned.user_corrections).toHaveLength(8);
    expect(hasSessionMemoryContent(cleaned)).toBe(true);
    expect(sanitizeSessionMemory(null)).toEqual(createEmptySessionMemory());
  });

  it("filters welcome/compact markers and slices uncompacted turns by ID or timestamp watermark", () => {
    const messages = [
      makeAgentMessage({ id: "welcome", role: "assistant", content: "Hi!", timestamp: 100 }),
      makeAgentMessage({ id: "u1", role: "user", content: "First ask", timestamp: 200 }),
      makeAgentMessage({ id: "a1", role: "assistant", content: "Done 1", timestamp: 300 }),
      makeAgentMessage({ id: "compact-1", role: "assistant", content: "Compacted", timestamp: 350 }),
      makeAgentMessage({ id: "u2", role: "user", content: "Second ask", timestamp: 400 }),
      makeAgentMessage({ id: "a2", role: "assistant", content: "Done 2", timestamp: 500 }),
    ];

    expect(getConversationTurns(messages).map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"]);

    // Exact ID watermark
    const memById = sanitizeSessionMemory({ compacted_through_id: "a1", compacted_through_timestamp: 300 });
    expect(getUncompactedTurns(messages, memById).map((m) => m.id)).toEqual(["u2", "a2"]);

    // Missing ID watermark falls back cleanly to timestamp watermark
    const memByTs = sanitizeSessionMemory({
      compacted_through_id: "pruned-msg",
      compacted_through_timestamp: 300,
    });
    expect(getUncompactedTurns(messages, memByTs).map((m) => m.id)).toEqual(["u2", "a2"]);

    const history = getActiveConversationHistory(messages, memById, 1);
    expect(history).toEqual([{ role: "assistant", content: "Done 2" }]);
  });

  it("triggers auto-compaction on message count threshold or char budget, and respects force mode", () => {
    const shortMsgs = Array.from({ length: SESSION_MEMORY_AUTO_COMPACT_MIN_MSGS - 1 }, (_, i) =>
      makeAgentMessage({
        id: `m${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn ${i}`,
        timestamp: 1000 + i,
      })
    );
    expect(selectMessagesForCompaction(shortMsgs, null)).toEqual([]);

    const atMinMsgs = [
      ...shortMsgs,
      makeAgentMessage({ id: "m_last", role: "assistant", content: "Final", timestamp: 2000 }),
    ];
    const selectedByCount = selectMessagesForCompaction(atMinMsgs, null);
    expect(selectedByCount).toHaveLength(atMinMsgs.length - SESSION_MEMORY_KEEP_RECENT);

    // Character budget trigger with fewer than MIN_MSGS messages
    const hugeMsgs = Array.from({ length: SESSION_MEMORY_KEEP_RECENT + 3 }, (_, i) =>
      makeAgentMessage({
        id: `h${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: "x".repeat(Math.ceil(SESSION_MEMORY_AUTO_COMPACT_CHAR_BUDGET / 10)),
        timestamp: 3000 + i,
      })
    );
    expect(selectMessagesForCompaction(hugeMsgs, null)).toHaveLength(3);

    // Force compaction on short list folds available turns
    const tiny = shortMsgs.slice(0, 4);
    expect(selectMessagesForCompaction(tiny, null, { force: true })).toHaveLength(4);
  });

  it("merges deterministically with bilingual constraints and falls back gracefully on LLM error", async () => {
    const tl = makeTimeline({
      color_look: "warm_golden",
      video_clips: [makeVideoClip({ id: "c1", asset_id: "v01", duration: 6 })],
    });
    const project = makeProject({ name: "Kyoto Cut", branches: { main: tl } });
    const turns = [
      makeAgentMessage({
        id: "u1",
        role: "user",
        content: "Make a 30s travel film with warm cinematic typography and upbeat music",
        timestamp: 1000,
      }),
      makeAgentMessage({
        id: "u2",
        role: "user",
        content: "不要用太小的字幕，avoid dark vignette",
        timestamp: 2000,
      }),
      makeAgentMessage({
        id: "a2",
        role: "assistant",
        content: "Raised subtitle size to 56px and removed vignette.",
        timestamp: 3000,
        visual_review: {
          pass: 1,
          overall_score: 76,
          verdict: "refine",
          summary: "Needs stronger contrast",
          strengths: [],
          subscores: {
            composition: 80,
            typography: 70,
            graphics_craft: 82,
            motion_flow: 75,
            pacing_flow: 75,
            audio_mix: 80,
            prompt_fidelity: 72,
          },
          issues: [
            {
              timestamp_sec: 4.5,
              axis: "typography",
              severity: "high",
              observation: "Lower-third overlaps frame edge",
              fix_directive: "Raise y coordinate inside safe zone",
            },
          ],
          sampled_frames: [],
        },
      }),
    ];

    const det = mergeSessionMemoryDeterministic(createEmptySessionMemory(), turns, project, tl);
    expect(det.compacted_through_id).toBe("a2");
    expect(det.compacted_through_timestamp).toBe(3000);
    expect(det.compacted_count).toBe(3);
    expect(det.user_corrections.some((c) => c.includes("不要用太小的字幕"))).toBe(true);
    expect(det.visual_style.length).toBeGreaterThan(0);
    expect(det.audio_and_pacing.length).toBeGreaterThan(0);
    expect(det.open_threads[0]).toContain("Lower-third overlaps frame edge");

    // LLM failure falls back cleanly to deterministic merger
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      })
    );
    const compacted = await compactSessionMemory(
      TEST_OPENAI_CONFIG,
      createEmptySessionMemory(),
      turns,
      project,
      tl
    );
    expect(compacted.compacted_through_id).toBe("a2");
    expect(compacted.user_corrections.some((c) => c.includes("avoid dark vignette"))).toBe(true);

    // Formatting enforces 2400-char prompt budget and renders readable markdown
    const promptBlock = formatSessionMemoryForPrompt(compacted);
    expect(promptBlock).toContain("SESSION MEMORY (auto-compacted from 3 earlier turns):");
    expect(promptBlock.length).toBeLessThanOrEqual(2400);

    const md = renderSessionMemoryMarkdown(compacted, "Kyoto Cut");
    expect(md).toContain("# Session Memory (Kyoto Cut)");
    expect(md).toContain("## User Corrections & Constraints");
    expect(md).toContain("## Open Threads");
  });
});
