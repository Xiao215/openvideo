import { describe, expect, it } from "vitest";
import type { AudioClip, Timeline } from "@video-editor/shared";
import {
  computePreviewCanvasSize,
  isPipClipTrackLocked,
  selectAudioClipForLane,
} from "./PreviewCanvas";

function makeAudioClip(id: string, start: number, duration: number, track = 3): AudioClip {
  return {
    id,
    asset_id: `asset_${id}`,
    track,
    timeline_start: start,
    duration,
    source_in: 0,
    volume: 1,
    fade_in: 0,
    fade_out: 0,
    duck_under_speech: false,
  };
}

describe("computePreviewCanvasSize", () => {
  it("computes exact proportional even dimensions for 16:9, 9:16, 1:1, 4:5, and ultrawide", () => {
    expect(computePreviewCanvasSize(1920, 1080)).toEqual({ width: 960, height: 540 });
    expect(computePreviewCanvasSize(1080, 1920)).toEqual({ width: 540, height: 960 });
    expect(computePreviewCanvasSize(1080, 1080)).toEqual({ width: 720, height: 720 });

    const fourFive = computePreviewCanvasSize(1080, 1350);
    expect(fourFive.width % 2).toBe(0);
    expect(fourFive.height % 2).toBe(0);
    expect(Math.abs(fourFive.width / fourFive.height - 0.8)).toBeLessThan(0.01);

    const ultrawide = computePreviewCanvasSize(2560, 1080);
    expect(ultrawide.width).toBe(960);
    expect(ultrawide.height % 2).toBe(0);
    expect(Math.abs(ultrawide.width / ultrawide.height - 2560 / 1080)).toBeLessThan(0.02);
  });

  it("falls back to 960x540 when timeline dimensions are missing or invalid", () => {
    expect(computePreviewCanvasSize(undefined, undefined)).toEqual({ width: 960, height: 540 });
    expect(computePreviewCanvasSize(0, -10)).toEqual({ width: 960, height: 540 });
  });
});

describe("selectAudioClipForLane", () => {
  it("detects short (<0.25s) SFX cues without 250ms quantization loss", () => {
    const clips = [
      makeAudioClip("sfx1", 0.5, 0.12),
      makeAudioClip("sfx2", 2.08, 0.14),
      makeAudioClip("sfx3", 5.0, 0.2),
    ];

    expect(selectAudioClipForLane(clips, 2.12)?.id).toBe("sfx2");
    expect(selectAudioClipForLane(clips, 0.55)?.id).toBe("sfx1");
  });

  it("prefers the next upcoming clip in gaps and stays on the final clip past the end instead of snapping back to clips[0]", () => {
    const clips = [
      makeAudioClip("c1", 1.0, 1.0),
      makeAudioClip("c2", 4.0, 1.0),
      makeAudioClip("c3", 8.0, 1.0),
    ];

    expect(selectAudioClipForLane(clips, 0.2)?.id).toBe("c1");
    expect(selectAudioClipForLane(clips, 2.5)?.id).toBe("c2");
    expect(selectAudioClipForLane(clips, 6.0)?.id).toBe("c3");
    expect(selectAudioClipForLane(clips, 12.0)?.id).toBe("c3");
    expect(selectAudioClipForLane([], 1.0)).toBeNull();
  });
});

describe("isPipClipTrackLocked", () => {
  it("returns true only when the PiP clip track key is locked in track_states", () => {
    const timeline = {
      id: "tl-1",
      name: "Main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [
        { id: "v2-clip", track: 2 },
        { id: "v3-clip", track: 3 },
      ],
      audio_clips: [],
      overlays: [],
      track_states: {
        V2: { locked: true },
        V3: { locked: false },
      },
    } as unknown as Timeline;

    expect(isPipClipTrackLocked(timeline, "v2-clip")).toBe(true);
    expect(isPipClipTrackLocked(timeline, "v3-clip")).toBe(false);
    expect(isPipClipTrackLocked(timeline, "missing")).toBe(false);
    expect(isPipClipTrackLocked(null, "v2-clip")).toBe(false);
  });
});
