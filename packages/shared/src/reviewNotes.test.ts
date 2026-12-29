import { describe, expect, it } from "vitest";
import {
  addReviewNote,
  buildBatchReviewPrompt,
  createReviewNote,
  describeCanvasRegion,
  removeReviewNote,
  resolveAllReviewNotes,
  setReviewNoteResolved,
  updateReviewNote,
} from "./reviewNotes";
import type { Timeline } from "./types";

function makeTimeline(): Timeline {
  return {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [
      {
        id: "c01",
        asset_id: "a01",
        track: 1,
        timeline_start: 0,
        duration: 5,
        source_in: 0,
        motion: {
          start_scale: 1,
          end_scale: 1,
          start_x: 0.5,
          start_y: 0.5,
          end_x: 0.5,
          end_y: 0.5,
          easing: "linear",
        },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 1,
        label: "Opening wide",
        alternatives: [],
      },
      {
        id: "c02",
        asset_id: "a02",
        track: 1,
        timeline_start: 5,
        duration: 6,
        source_in: 0,
        motion: {
          start_scale: 1,
          end_scale: 1,
          start_x: 0.5,
          start_y: 0.5,
          end_x: 0.5,
          end_y: 0.5,
          easing: "linear",
        },
        transition_in: "crossfade",
        transition_sec: 0.4,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 1,
        label: "Product close-up",
        alternatives: [],
      },
      {
        id: "v2_01",
        asset_id: "a03",
        track: 2,
        timeline_start: 6,
        duration: 3,
        source_in: 0,
        motion: {
          start_scale: 1,
          end_scale: 1,
          start_x: 0.5,
          start_y: 0.5,
          end_x: 0.5,
          end_y: 0.5,
          easing: "linear",
        },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 0,
        label: "B-roll inset",
        alternatives: [],
      },
    ],
    audio_clips: [
      {
        id: "au01",
        asset_id: "bgm01",
        track: 2,
        timeline_start: 0,
        duration: 11,
        source_in: 0,
        volume: 0.4,
        fade_in: 0.2,
        fade_out: 0.5,
        duck_under_speech: true,
      },
    ],
    overlays: [
      {
        id: "ov01",
        kind: "title",
        timeline_start: 0.5,
        duration: 3.5,
        text: "Welcome to Demo",
        x: 0.5,
        y: 0.2,
        font_size: 48,
        color: "#ffffff",
        bg_color: "rgba(0,0,0,0.4)",
      },
      {
        id: "ov02",
        kind: "callout",
        timeline_start: 6.5,
        duration: 2.5,
        text: "Key metric",
        x: 0.78,
        y: 0.72,
        font_size: 28,
        color: "#ffffff",
        bg_color: "#111111",
      },
    ],
    markers: [],
  };
}

describe("reviewNotes", () => {
  it("creates, updates, resolves, and removes notes immutably with clamping", () => {
    const n1 = createReviewNote({
      time: -2,
      x: 1.4,
      y: Number.NaN,
      box_width: 0.002,
      box_height: 2,
      note: "  Make title larger  ",
      created_at: 1000,
    });
    expect(n1.id).toBe("rn01");
    expect(n1.time).toBe(0);
    expect(n1.x).toBe(1);
    expect(n1.y).toBe(0.5);
    expect(n1.box_width).toBe(0.01);
    expect(n1.box_height).toBe(1);
    expect(n1.note).toBe("Make title larger");
    expect(n1.resolved).toBe(false);

    let list = addReviewNote([], { time: 7.2, x: 0.8, y: 0.75, note: "Fix callout", created_at: 2000 });
    list = addReviewNote(list, { time: 1.5, x: 0.5, y: 0.2, note: "Brighten opener", created_at: 2100 });
    // Sorted chronologically
    expect(list.map((n) => n.time)).toEqual([1.5, 7.2]);
    expect(list.map((n) => n.id)).toEqual(["rn02", "rn01"]);

    const updated = updateReviewNote(list, "rn01", { note: "Move callout left", x: 0.65 });
    expect(updated.find((n) => n.id === "rn01")?.note).toBe("Move callout left");
    expect(updated.find((n) => n.id === "rn01")?.x).toBe(0.65);
    // Input remains immutable
    expect(list.find((n) => n.id === "rn01")?.note).toBe("Fix callout");

    const resolvedOne = setReviewNoteResolved(updated, "rn02", true);
    expect(resolvedOne.find((n) => n.id === "rn02")?.resolved).toBe(true);
    expect(resolvedOne.find((n) => n.id === "rn01")?.resolved).toBe(false);

    const resolvedAll = resolveAllReviewNotes(resolvedOne, true);
    expect(resolvedAll.every((n) => n.resolved)).toBe(true);

    const removed = removeReviewNote(resolvedAll, "rn01");
    expect(removed).toHaveLength(1);
    expect(removed[0]!.id).toBe("rn02");
  });

  it("describes normalized canvas regions deterministically", () => {
    expect(describeCanvasRegion(0.15, 0.12)).toBe("top-left (x=0.15, y=0.12)");
    expect(describeCanvasRegion(0.5, 0.5)).toBe("center (x=0.50, y=0.50)");
    expect(describeCanvasRegion(0.85, 0.82, 0.25, 0.14)).toBe(
      "bottom-right (x=0.85, y=0.82, box=0.25x0.14)"
    );
  });

  it("builds a timeline-grounded batch Director prompt and excludes resolved notes by default", () => {
    const tl = makeTimeline();
    let notes = addReviewNote([], {
      time: 7.0,
      x: 0.8,
      y: 0.75,
      box_width: 0.22,
      box_height: 0.12,
      note: "Shift callout slightly up to clear lower edge",
      created_at: 100,
    });
    notes = addReviewNote(notes, {
      time: 2.0,
      x: 0.5,
      y: 0.18,
      note: "Increase contrast on opening headline",
      created_at: 200,
    });
    notes = addReviewNote(notes, {
      time: 4.0,
      x: 0.2,
      y: 0.5,
      note: "Already handled",
      resolved: true,
      created_at: 300,
    });

    const prompt = buildBatchReviewPrompt(notes, tl, {
      userDirective: "Preserve existing pacing.",
    });

    expect(prompt).toContain("2 pinned review notes");
    expect(prompt).toContain("Preserve existing pacing.");
    // Chronological order: 2.0s before 7.0s
    const idxFirst = prompt.indexOf("@ 00:02.0");
    const idxSecond = prompt.indexOf("@ 00:07.0");
    expect(idxFirst).toBeGreaterThan(-1);
    expect(idxSecond).toBeGreaterThan(idxFirst);

    // Grounded to V1/V2/overlay/audio IDs
    expect(prompt).toContain("V1 clip c01");
    expect(prompt).toContain("overlay ov01");
    expect(prompt).toContain("V1 clip c02");
    expect(prompt).toContain("V2 clip v2_01");
    expect(prompt).toContain("overlay ov02");
    expect(prompt).toContain("A2 audio au01");
    // Resolved note excluded by default
    expect(prompt).not.toContain("Already handled");

    // Including resolved works when requested
    const withResolved = buildBatchReviewPrompt(notes, tl, { includeResolved: true });
    expect(withResolved).toContain("Already handled");
    expect(withResolved).toContain("[resolved]");

    // Empty when all notes are resolved
    expect(buildBatchReviewPrompt(resolveAllReviewNotes(notes, true), tl)).toBe("");
  });
});
