import { describe, expect, it } from "vitest";
import { reconcileInterruptedMessages } from "./studioApi";
import type { AgentMessage } from "@video-editor/shared";

describe("Interrupted generation recovery (reconcileInterruptedMessages)", () => {
  it("appends an interrupted assistant notice with retry_prompt and preserves steps when an active run was cut off", () => {
    const msgs: AgentMessage[] = [
      {
        id: "u1",
        role: "user",
        content: "make a highlight video",
        timestamp: 1000,
      },
    ];
    const out = reconcileInterruptedMessages(msgs, {
      prompt: "make a highlight video",
      startedAt: 1005,
      steps: [
        { label: "Scouting media...", status: "done", durationMs: 2400 },
        { label: "Editing timeline...", status: "running" },
      ],
      reasoning: "Imported 3 clips before reload.",
    });

    expect(out).toHaveLength(2);
    const notice = out[1]!;
    expect(notice.role).toBe("assistant");
    expect(notice.run_status).toBe("interrupted");
    expect(notice.retry_prompt).toBe("make a highlight video");
    expect(notice.content).toBe("");
    expect(notice.thinking?.steps).toEqual([
      { label: "Scouting media...", status: "done", durationMs: 2400 },
      { label: "Editing timeline...", status: "error" },
    ]);
    expect(notice.thinking?.reasoning).toBe("Imported 3 clips before reload.");
  });

  it("reconciles a dangling user message even without a localStorage snapshot (e.g. existing project reloaded)", () => {
    const msgs: AgentMessage[] = [
      {
        id: "u1",
        role: "user",
        content: "edit this footage into a 30s recap",
        timestamp: 2000,
      },
    ];
    const out = reconcileInterruptedMessages(msgs, null);
    expect(out).toHaveLength(2);
    expect(out[1]!.run_status).toBe("interrupted");
    expect(out[1]!.retry_prompt).toBe("edit this footage into a 30s recap");
    expect(out[1]!.thinking).toBeUndefined();
  });

  it("is a no-op when the conversation already ends with an assistant turn", () => {
    const msgs: AgentMessage[] = [
      { id: "u1", role: "user", content: "hi", timestamp: 1000 },
      { id: "a1", role: "assistant", content: "Done!", timestamp: 2000 },
    ];
    const out = reconcileInterruptedMessages(msgs, null);
    expect(out).toBe(msgs);
  });
});
