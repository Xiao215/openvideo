import { describe, expect, it, vi } from "vitest";
import type { Project } from "@video-editor/shared";
import {
  DEFAULT_UNDO_COALESCE_WINDOW_MS,
  createSerializedProjectSaver,
  shouldCoalesceUndoPush,
} from "./useProjectHistory";

function makeProject(projectDir: string, name: string): Project {
  return {
    version: 1,
    name,
    project_dir: projectDir,
    created_at: 0,
    updated_at: 0,
    active_branch: "main",
    branches: {},
    assets: [],
    pending_diff: null,
    duel_cards: [],
    story_plan: null,
    lint_report: null,
  } as unknown as Project;
}

describe("shouldCoalesceUndoPush", () => {
  it("coalesces rapid continuous edits with the same key inside the window", () => {
    const cursor = { key: "clip:c1:opacity", at: 1000 };
    expect(
      shouldCoalesceUndoPush(cursor, { coalesceKey: "clip:c1:opacity" }, 1, 1000 + 120)
    ).toBe(true);
    expect(
      shouldCoalesceUndoPush(
        cursor,
        { coalesceKey: "clip:c1:opacity" },
        1,
        1000 + DEFAULT_UNDO_COALESCE_WINDOW_MS
      )
    ).toBe(true);
  });

  it("starts a new undo step when the window expires, the key changes, stack is empty, or edit is discrete", () => {
    const cursor = { key: "clip:c1:opacity", at: 1000 };
    expect(
      shouldCoalesceUndoPush(
        cursor,
        { coalesceKey: "clip:c1:opacity" },
        1,
        1000 + DEFAULT_UNDO_COALESCE_WINDOW_MS + 1
      )
    ).toBe(false);
    expect(
      shouldCoalesceUndoPush(cursor, { coalesceKey: "clip:c1:volume" }, 1, 1050)
    ).toBe(false);
    expect(
      shouldCoalesceUndoPush(cursor, { coalesceKey: "clip:c1:opacity" }, 0, 1050)
    ).toBe(false);
    expect(shouldCoalesceUndoPush(cursor, undefined, 1, 1050)).toBe(false);
    expect(shouldCoalesceUndoPush(null, { coalesceKey: "clip:c1:opacity" }, 1, 1050)).toBe(
      false
    );
  });
});

describe("createSerializedProjectSaver", () => {
  it("coalesces rapid debounced edits into one latest-wins disk save with zero concurrent writes", async () => {
    vi.useFakeTimers();
    try {
      let active = 0;
      let maxConcurrent = 0;
      const savedNames: string[] = [];

      const saver = createSerializedProjectSaver(async (proj) => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        savedNames.push(proj.name);
        await new Promise((r) => setTimeout(r, 20));
        active -= 1;
      });

      const promises: Array<Promise<boolean>> = [];
      for (let i = 1; i <= 40; i++) {
        promises.push(saver.enqueue(makeProject("/proj/a", `rev-${i}`), { debounceMs: 250 }));
      }

      // Nothing written before debounce completes
      expect(savedNames).toEqual([]);

      await vi.advanceTimersByTimeAsync(250);
      await vi.advanceTimersByTimeAsync(30);
      const results = await Promise.all(promises);

      expect(results.every(Boolean)).toBe(true);
      expect(maxConcurrent).toBe(1);
      expect(savedNames).toEqual(["rev-40"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never overlaps saves when a discrete save arrives while an earlier save is in flight", async () => {
    let active = 0;
    let maxConcurrent = 0;
    const savedNames: string[] = [];
    const gates: Array<() => void> = [];

    const saver = createSerializedProjectSaver(async (proj) => {
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
      savedNames.push(proj.name);
      await new Promise<void>((resolve) => {
        gates.push(resolve);
      });
      active -= 1;
    });

    const p1 = saver.enqueue(makeProject("/proj/a", "first"), { debounceMs: 0 });
    const p2 = saver.enqueue(makeProject("/proj/a", "second"), { debounceMs: 0 });
    const p3 = saver.enqueue(makeProject("/proj/a", "third"), { debounceMs: 0 });

    // Only the first save should be running right now; second & third collapse to latest-wins "third"
    expect(savedNames).toEqual(["first"]);
    expect(active).toBe(1);

    gates.shift()!();
    await p1;

    expect(savedNames).toEqual(["first", "third"]);
    expect(maxConcurrent).toBe(1);

    gates.shift()!();
    expect(await Promise.all([p2, p3])).toEqual([true, true]);
    expect(maxConcurrent).toBe(1);
  });

  it("flushes debounced writes cleanly before project switch and discards deleted project writes", async () => {
    vi.useFakeTimers();
    try {
      const saved: Array<{ dir: string; name: string }> = [];
      const saver = createSerializedProjectSaver(async (proj) => {
        saved.push({ dir: proj.project_dir, name: proj.name });
      });

      const pA = saver.enqueue(makeProject("/proj/a", "edit-a"), { debounceMs: 300 });
      await saver.flush();
      expect(await pA).toBe(true);
      expect(saved).toEqual([{ dir: "/proj/a", name: "edit-a" }]);

      // Queue a debounced edit on /proj/b then discard it before delete
      const pB = saver.enqueue(makeProject("/proj/b", "edit-b"), { debounceMs: 300 });
      saver.discardForProject("/proj/b");
      expect(await pB).toBe(false);

      await vi.advanceTimersByTimeAsync(500);
      expect(saved).toEqual([{ dir: "/proj/a", name: "edit-a" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports errors via onError and keeps draining subsequent saves", async () => {
    const errors: unknown[] = [];
    const savedNames: string[] = [];
    let attempt = 0;

    const saver = createSerializedProjectSaver(
      async (proj) => {
        attempt += 1;
        if (attempt === 1) {
          throw new Error("disk full");
        }
        savedNames.push(proj.name);
      },
      (err) => errors.push(err)
    );

    const ok1 = await saver.enqueue(makeProject("/proj/a", "bad"), { debounceMs: 0 });
    const ok2 = await saver.enqueue(makeProject("/proj/a", "good"), { debounceMs: 0 });

    expect(ok1).toBe(false);
    expect(ok2).toBe(true);
    expect(errors).toHaveLength(1);
    expect(savedNames).toEqual(["good"]);
  });
});
