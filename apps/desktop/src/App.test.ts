import { describe, expect, it } from "vitest";
import type { AudioClip, MediaAsset, Timeline } from "@video-editor/shared";
import {
  appendAssetIfMissing,
  findLockedTrackForClipMove,
  isTrackLocked,
  replaceSoundtrackOnA2,
  resolveAssetDestinationTrackKey,
  shouldApplyAsyncProjectMutation,
} from "./App";

function makeAudioClip(overrides: Partial<AudioClip> & { id: string; track: number }): AudioClip {
  return {
    asset_id: `asset-${overrides.id}`,
    timeline_start: 0,
    duration: 5,
    source_in: 0,
    volume: 0.85,
    fade_in: 0.2,
    fade_out: 0.4,
    duck_under_speech: overrides.track === 2,
    ...overrides,
  };
}

function makeTimeline(trackStates?: Timeline["track_states"]): Timeline {
  return {
    id: "tl-1",
    name: "Main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    markers: [],
    color_look: "natural",
    letterbox: false,
    vignette: false,
    film_grain: 0,
    chapter_bar: false,
    sound_fx: false,
    voice_enhance: false,
    track_states: trackStates,
  };
}

describe("App audio preservation & track-lock helpers", () => {
  it("preserves A1 voiceover and all A3/A4+ detached and SFX clips when replacing A2 soundtrack", () => {
    const a1 = makeAudioClip({ id: "vo-1", track: 1 });
    const oldA2 = makeAudioClip({ id: "bgm-old", track: 2 });
    const a3Sfx = makeAudioClip({ id: "sfx-1", track: 3, timeline_start: 2.5 });
    const a4Detached = makeAudioClip({ id: "det-1", track: 4, timeline_start: 6.0 });
    const newA2 = makeAudioClip({ id: "bgm-new", track: 2 });

    const next = replaceSoundtrackOnA2([a1, oldA2, a3Sfx, a4Detached], newA2);

    expect(next.map((c) => c.id)).toEqual(["vo-1", "sfx-1", "det-1", "bgm-new"]);
    expect(next.find((c) => c.id === "bgm-old")).toBeUndefined();
    expect(next.filter((c) => c.track === 3)).toHaveLength(1);
    expect(next.filter((c) => c.track === 4)).toHaveLength(1);
  });

  it("resolves destination track keys accurately across smart auto-routing", () => {
    expect(resolveAssetDestinationTrackKey("audio", "v1")).toBe("A2");
    expect(resolveAssetDestinationTrackKey("audio", "v2")).toBe("A2");
    expect(resolveAssetDestinationTrackKey("audio", "a2")).toBe("A2");

    expect(resolveAssetDestinationTrackKey("video", "v1")).toBe("V1");
    expect(resolveAssetDestinationTrackKey("video", "v2")).toBe("V2");
    // Visual accidentally dropped on A2 routes to V1
    expect(resolveAssetDestinationTrackKey("video", "a2")).toBe("V1");
    expect(resolveAssetDestinationTrackKey("photo", "a2")).toBe("V1");
    expect(resolveAssetDestinationTrackKey("photo", "v2")).toBe("V2");

    expect(resolveAssetDestinationTrackKey("data", "v1")).toBeNull();
  });

  it("blocks cross-track video clip moves whenever either source or destination track is locked", () => {
    const unlocked = makeTimeline({});
    expect(findLockedTrackForClipMove(unlocked, 2, 1)).toBeNull();
    expect(findLockedTrackForClipMove(unlocked, 1, 2)).toBeNull();

    const v1Locked = makeTimeline({ V1: { locked: true } });
    expect(findLockedTrackForClipMove(v1Locked, 2, 1)).toBe("V1");
    expect(findLockedTrackForClipMove(v1Locked, 1, 2)).toBe("V1");

    const v2Locked = makeTimeline({ V2: { locked: true } });
    expect(findLockedTrackForClipMove(v2Locked, 2, 1)).toBe("V2");
    expect(findLockedTrackForClipMove(v2Locked, 1, 2)).toBe("V2");
  });

  it("checks track lock state accurately across A1, A2, and V3", () => {
    const unlocked = makeTimeline({});
    expect(isTrackLocked(unlocked, "A1")).toBe(false);
    expect(isTrackLocked(unlocked, "A2")).toBe(false);
    expect(isTrackLocked(unlocked, "V3")).toBe(false);
    expect(isTrackLocked(null, "V3")).toBe(false);

    const locked = makeTimeline({
      A1: { locked: true },
      A2: { locked: false },
      V3: { locked: true },
    });
    expect(isTrackLocked(locked, "A1")).toBe(true);
    expect(isTrackLocked(locked, "A2")).toBe(false);
    expect(isTrackLocked(locked, "V3")).toBe(true);
  });

  it("guards async project mutations against project switches and closed projects", () => {
    expect(shouldApplyAsyncProjectMutation({ project_dir: "/proj/a" }, "/proj/a")).toBe(true);
    expect(shouldApplyAsyncProjectMutation({ project_dir: "/proj/b" }, "/proj/a")).toBe(false);
    expect(shouldApplyAsyncProjectMutation(null, "/proj/a")).toBe(false);
    expect(shouldApplyAsyncProjectMutation(undefined, "/proj/a")).toBe(false);
  });

  it("appends uploaded/fetched assets without duplicating existing asset ids", () => {
    const a1 = { id: "asset-1", filename: "vo1.webm" } as MediaAsset;
    const a2 = { id: "asset-2", filename: "bgm.mp3" } as MediaAsset;

    expect(appendAssetIfMissing([a1], a2).map((a) => a.id)).toEqual(["asset-1", "asset-2"]);
    expect(appendAssetIfMissing([a1, a2], a2).map((a) => a.id)).toEqual(["asset-1", "asset-2"]);
  });
});
