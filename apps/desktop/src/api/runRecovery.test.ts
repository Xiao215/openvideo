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

  it("synthesizes the missing follow-up user turn and interrupted notice when reload occurs before the 320ms chat debounce", () => {
    const msgs: AgentMessage[] = [
      { id: "u1", role: "user", content: "build an opener", timestamp: 1000 },
      { id: "a1", role: "assistant", content: "Built the opener.", timestamp: 2000 },
    ];
    const out = reconcileInterruptedMessages(msgs, {
      prompt: "make the title punchier and add swoosh SFX",
      startedAt: 2500,
      steps: [
        { label: "Planning edits...", status: "done", durationMs: 420 },
        { label: "Updating overlay...", status: "running" },
      ],
      reasoning: "Increasing contrast and adding transition audio.",
    });

    expect(out).toHaveLength(4);
    expect(out[0]).toBe(msgs[0]);
    expect(out[1]).toBe(msgs[1]);

    const recoveredUser = out[2]!;
    expect(recoveredUser.role).toBe("user");
    expect(recoveredUser.content).toBe("make the title punchier and add swoosh SFX");
    expect(recoveredUser.timestamp).toBe(2500);

    const notice = out[3]!;
    expect(notice.role).toBe("assistant");
    expect(notice.run_status).toBe("interrupted");
    expect(notice.retry_prompt).toBe("make the title punchier and add swoosh SFX");
    expect(notice.thinking?.steps).toEqual([
      { label: "Planning edits...", status: "done", durationMs: 420 },
      { label: "Updating overlay...", status: "error" },
    ]);
    expect(notice.thinking?.reasoning).toBe("Increasing contrast and adding transition audio.");
  });

  it("ignores a stale activeRun snapshot older than the last assistant reply", () => {
    const msgs: AgentMessage[] = [
      { id: "u1", role: "user", content: "build an opener", timestamp: 1000 },
      { id: "a1", role: "assistant", content: "Built the opener.", timestamp: 2000 },
    ];
    const out = reconcileInterruptedMessages(msgs, {
      prompt: "build an opener",
      startedAt: 1005,
      steps: [{ label: "Thinking...", status: "running" }],
    });
    expect(out).toBe(msgs);
  });

  it("recovers the first user turn and interrupted notice when chat history was empty before reload", () => {
    const out = reconcileInterruptedMessages([], {
      prompt: "create a 15s product launch reel",
      startedAt: 5000,
      steps: [{ label: "Thinking...", status: "running" }],
    });

    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      role: "user",
      content: "create a 15s product launch reel",
      timestamp: 5000,
    });
    expect(out[1]).toMatchObject({
      role: "assistant",
      run_status: "interrupted",
      retry_prompt: "create a 15s product launch reel",
    });
  });
});
