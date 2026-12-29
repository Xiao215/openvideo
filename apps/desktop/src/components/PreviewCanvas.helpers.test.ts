import { describe, expect, it } from "vitest";
import type { AudioClip, Timeline } from "@video-editor/shared";
import {
  computePreviewCanvasSize,
  computeVideoClipAudioState,
  isFxTrackLocked,
  isPipClipTrackLocked,
  resolveAudioElementCrossOrigin,
  selectAudioClipForLane,
  selectVisibleOverlaysAt,
} from "./PreviewCanvas";
import { computeClipEnvelopeGain, computeSpeechDuckFactor } from "./previewAudioMath";
import { makeAsset, makeOverlay, makeTimeline, makeVideoClip } from "../test/fixtures";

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

describe("PreviewCanvas audio helpers", () => {
  it("computes audible video playback state cleanly and guards NaN/undefined volumes", () => {
    expect(
      computeVideoClipAudioState({
        clipVolume: 0.8,
        trackMuted: false,
        globalMuted: false,
        masterVol: 0.85,
        isPlaying: true,
        isScrubbing: false,
      })
    ).toEqual({
      shouldPlay: true,
      muted: false,
      volume: 0.68,
    });

    // Undefined volume defaults safely to 1.0 instead of NaN
    expect(
      computeVideoClipAudioState({
        clipVolume: undefined,
        trackMuted: false,
        globalMuted: false,
        masterVol: 0.85,
        isPlaying: true,
        isScrubbing: false,
      })
    ).toEqual({
      shouldPlay: true,
      muted: false,
      volume: 0.85,
    });

    // Scrubbing, reverse shuttle, freeze-frame, track mute, or clip volume <= 0.05 mutes cleanly
    expect(
      computeVideoClipAudioState({
        clipVolume: 0.9,
        trackMuted: false,
        globalMuted: false,
        masterVol: 0.85,
        isPlaying: true,
        isScrubbing: true,
      })
    ).toMatchObject({ shouldPlay: false, muted: true });

    expect(
      computeVideoClipAudioState({
        clipVolume: 0.9,
        trackMuted: false,
        globalMuted: false,
        masterVol: 0.85,
        isPlaying: true,
        isScrubbing: false,
        playbackRate: -2,
      })
    ).toMatchObject({ shouldPlay: false, muted: true });

    expect(
      computeVideoClipAudioState({
        clipVolume: 0,
        trackMuted: false,
        globalMuted: false,
        masterVol: 0.85,
        isPlaying: true,
        isScrubbing: false,
      })
    ).toMatchObject({ shouldPlay: true, muted: true, volume: 0 });
  });

  it("omits crossOrigin on Tauri asset-protocol audio URLs and keeps anonymous for HTTP media", () => {
    expect(resolveAudioElementCrossOrigin("asset://localhost/%2FUsers%2Fdemo%2Fbgm.mp3")).toBeUndefined();
    expect(resolveAudioElementCrossOrigin("http://asset.localhost/C%3A%5Cbgm.mp3")).toBeUndefined();
    expect(resolveAudioElementCrossOrigin("/api/media?path=%2Ftmp%2Fbgm.mp3")).toBe("anonymous");
  });

  it("computes audio clip fade-in/fade-out envelopes, volume keyframes, and smooth speech ducking", () => {
    const bgm: AudioClip = {
      ...makeAudioClip("bgm", 1.0, 10.0, 2),
      volume: 0.8,
      fade_in: 2.0,
      fade_out: 2.0,
      duck_under_speech: true,
    };

    // Outside clip window -> 0
    expect(computeClipEnvelopeGain(bgm, 0.5, 1.0)).toBe(0);
    expect(computeClipEnvelopeGain(bgm, 12.0, 1.0)).toBe(0);
    // Mid fade-in (rel=1.0 of 2.0s fade_in -> 50%)
    expect(computeClipEnvelopeGain(bgm, 2.0, 1.0)).toBeCloseTo(0.4, 3);
    // Plateau
    expect(computeClipEnvelopeGain(bgm, 5.0, 1.0)).toBeCloseTo(0.8, 3);
    // Mid fade-out (rem=1.0 of 2.0s fade_out -> 50%)
    expect(computeClipEnvelopeGain(bgm, 10.0, 1.0)).toBeCloseTo(0.4, 3);

    // Volume keyframes override static volume
    const keyframedBgm: AudioClip = {
      ...bgm,
      fade_in: 0,
      fade_out: 0,
      volume_keyframes: [
        { time_sec: 0, value: 0.2, easing: "linear" },
        { time_sec: 4, value: 1.0, easing: "linear" },
      ],
    };
    expect(computeClipEnvelopeGain(keyframedBgm, 3.0, 0.5)).toBeCloseTo(0.3, 3);

    // Speech ducking ramps smoothly into duckMultiplier during A1 voiceover or unmuted V1 audio
    const vo = makeAudioClip("vo", 4.0, 3.0, 1);
    const voAsset = makeAsset({ id: "asset_vo", kind: "audio" });
    const v1Asset = makeAsset({ id: "v01", kind: "video", has_audio: true });
    const tl = makeTimeline({
      video_clips: [makeVideoClip({ id: "c1", asset_id: "v01", track: 1, timeline_start: 8.0, duration: 2.0, volume: 0.9 })],
    });

    // Far from speech -> 1.0
    expect(
      computeSpeechDuckFactor({
        primaryAudio: bgm,
        t: 2.0,
        timeline: tl,
        assets: [voAsset, v1Asset],
        voiceAudio: vo,
        voiceAudioAsset: voAsset,
        isA1Muted: false,
        isV1Muted: false,
        duckMultiplier: 0.26,
      })
    ).toBe(1.0);

    // Inside A1 voiceover -> full duckMultiplier
    expect(
      computeSpeechDuckFactor({
        primaryAudio: bgm,
        t: 5.0,
        timeline: tl,
        assets: [voAsset, v1Asset],
        voiceAudio: vo,
        voiceAudioAsset: voAsset,
        isA1Muted: false,
        isV1Muted: false,
        duckMultiplier: 0.26,
      })
    ).toBeCloseTo(0.26, 3);

    // Halfway into 0.32s attack ramp (t = 4.0 - 0.16 = 3.84) -> smooth midpoint ~0.63
    const rampMid = computeSpeechDuckFactor({
      primaryAudio: bgm,
      t: 3.84,
      timeline: tl,
      assets: [voAsset, v1Asset],
      voiceAudio: vo,
      voiceAudioAsset: voAsset,
      isA1Muted: false,
      isV1Muted: false,
      duckMultiplier: 0.26,
    });
    expect(rampMid).toBeGreaterThan(0.5);
    expect(rampMid).toBeLessThan(0.8);

    // Muted A1 disables A1 ducking, while unmuted V1 video audio still ducks at t=9.0
    expect(
      computeSpeechDuckFactor({
        primaryAudio: bgm,
        t: 5.0,
        timeline: tl,
        assets: [voAsset, v1Asset],
        voiceAudio: vo,
        voiceAudioAsset: voAsset,
        isA1Muted: true,
        isV1Muted: false,
        duckMultiplier: 0.26,
      })
    ).toBe(1.0);
    expect(
      computeSpeechDuckFactor({
        primaryAudio: bgm,
        t: 9.0,
        timeline: tl,
        assets: [voAsset, v1Asset],
        voiceAudio: vo,
        voiceAudioAsset: voAsset,
        isA1Muted: true,
        isV1Muted: false,
        duckMultiplier: 0.26,
      })
    ).toBeCloseTo(0.26, 3);
  });

  it("keeps privacy_blur overlays visible when FX track is muted while hiding decorative overlays", () => {
    const titleOv = makeOverlay({ id: "ov_title", kind: "title", timeline_start: 0, duration: 5 });
    const privOv = makeOverlay({ id: "ov_priv", kind: "privacy_blur", timeline_start: 0, duration: 5 });
    const unmutedTl = makeTimeline({ overlays: [titleOv, privOv] });
    const mutedFxTl = makeTimeline({
      overlays: [titleOv, privOv],
      track_states: { FX: { muted: true } },
    });

    expect(selectVisibleOverlaysAt(unmutedTl, 2.0).map((o) => o.id)).toEqual([
      "ov_title",
      "ov_priv",
    ]);
    expect(selectVisibleOverlaysAt(mutedFxTl, 2.0).map((o) => o.id)).toEqual(["ov_priv"]);

    expect(isFxTrackLocked(unmutedTl)).toBe(false);
    expect(isFxTrackLocked(makeTimeline({ track_states: { FX: { locked: true } } }))).toBe(true);
    expect(isFxTrackLocked(null)).toBe(false);
  });
});

