import { describe, expect, it } from "vitest";
import { executeDirectorTool, type DirectorToolContext } from "./agentTools";
import { computeTimelineDiff, findActiveOverlayClipsAt, materializeDiff } from "./diffUtils";
import {
  applyEasing,
  buildSpeedRampSpec,
  colorGradeToCssFilter,
  colorGradeToTintOverlay,
  evaluateKeyframeTrack,
  evaluateSpeedRampSourceOffset,
  hasNonDefaultColorGrade,
  removeKeyframeNear,
  upsertKeyframePoint,
} from "./keyframes";
import { autoColorMatchTimeline, computeSafeCaptionYNorm } from "./studioFeatures";
import type { OverlayClip, Project, Timeline } from "./types";

function makeBaseProject(): Project {
  const tl: Timeline = {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [
      {
        id: "c01",
        asset_id: "v01",
        track: 1,
        timeline_start: 0,
        duration: 8,
        source_in: 0,
        motion: { start_scale: 1, end_scale: 1.05, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 1,
        label: "Demo",
        alternatives: [],
      },
    ],
    audio_clips: [
      {
        id: "au01",
        asset_id: "a01",
        track: 2,
        timeline_start: 0,
        duration: 8,
        source_in: 0,
        volume: 0.6,
        fade_in: 0.4,
        fade_out: 1.0,
        duck_under_speech: true,
      },
    ],
    overlays: [],
    markers: [],
  };
  return {
    version: 1,
    name: "Phase2 Test",
    root_dir: "/tmp",
    project_dir: "/tmp/p2.vproj",
    assets: [
      {
        id: "v01",
        path: "/tmp/demo.mp4",
        filename: "demo.mp4",
        kind: "video",
        width: 1920,
        height: 1080,
        duration_sec: 12,
        fps: 30,
        has_audio: true,
        proxy_path: "/tmp/demo.mp4",
        thumb_path: "/tmp/demo.jpg",
        signals: {
          sharpness: 80,
          brightness: 0.5,
          contrast: 0.5,
          saturation: 0.5,
          quality_score: 85,
          orientation: "landscape",
          scene_group: 1,
          culled: false,
          dominant_hex: "#222222",
          beats: [],
          energy_curve: [],
          speech_segments: [],
          tags: [],
        },
      },
      {
        id: "v02",
        path: "/tmp/cam.mp4",
        filename: "cam.mp4",
        kind: "video",
        width: 1920,
        height: 1080,
        duration_sec: 10,
        fps: 30,
        has_audio: false,
        proxy_path: "/tmp/cam.mp4",
        thumb_path: "/tmp/cam.jpg",
        signals: {
          sharpness: 85,
          brightness: 0.5,
          contrast: 0.5,
          saturation: 0.5,
          quality_score: 88,
          orientation: "landscape",
          scene_group: 2,
          culled: false,
          dominant_hex: "#00b140",
          beats: [],
          energy_curve: [],
          speech_segments: [],
          tags: [],
        },
      },
    ],
    branches: { main: tl },
    active_branch: "main",
    duel_cards: [],
  };
}

describe("Phase 2 — Keyframes, LUTs, Compositing & Multi-Track", () => {
  it("evaluates multi-point keyframes accurately across linear and eased segments", () => {
    const kfs = [
      { time_sec: 0, value: 1.0, easing: "linear" as const },
      { time_sec: 2, value: 1.5, easing: "linear" as const },
      { time_sec: 4, value: 1.0, easing: "ease_in_out" as const },
    ];
    expect(evaluateKeyframeTrack(kfs, -1, 0)).toBeCloseTo(1.0);
    expect(evaluateKeyframeTrack(kfs, 1, 0)).toBeCloseTo(1.25);
    expect(evaluateKeyframeTrack(kfs, 2, 0)).toBeCloseTo(1.5);
    expect(evaluateKeyframeTrack(kfs, 3, 0)).toBeCloseTo(1.25);
    expect(evaluateKeyframeTrack(kfs, 6, 0)).toBeCloseTo(1.0);

    const upserted = upsertKeyframePoint(kfs, 2.02, 1.8);
    expect(upserted.length).toBe(3);
    expect(upserted[1]!.value).toBeCloseTo(1.8);
    expect(removeKeyframeNear(upserted, 2.0).length).toBe(2);
  });

  it("generates CSS preview filters for LUT presets and color temperature/tint/exposure", () => {
    const css = colorGradeToCssFilter(
      { temperature: 0.4, exposure: 0.25, contrast: 1.1 },
      "kodak_2383"
    );
    expect(css).toContain("sepia(");
    expect(css).toContain("brightness(");
    expect(css).toContain("contrast(");
  });

  it("supports Phase 2 AI tools: set_keyframes, add_adjustment_layer, chroma_key, circle mask, V3+ stack & diff roundtrip", async () => {
    const proj = makeBaseProject();
    const baseTl = proj.branches.main!;
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(baseTl)),
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    // 1. Choreograph multi-stop camera zoom on c01
    const rKf = await executeDirectorTool(ctx, "set_keyframes", {
      clip_id: "c01",
      scale: [
        { time_sec: 0, value: 1.0 },
        { time_sec: 2.0, value: 1.55, easing: "ease_in_out" },
        { time_sec: 5.0, value: 1.0, easing: "ease_out" },
      ],
      x: [
        { time_sec: 0, value: 0.5 },
        { time_sec: 2.0, value: 0.72 },
      ],
    });
    expect(rKf.ok).toBe(true);
    expect(ctx.timeline.video_clips[0]!.keyframes?.scale?.length).toBe(3);

    // 2. Add circular green-screen webcam PiP on V2
    const rPip = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [
        {
          op: "add",
          id: "c_cam",
          asset_id: "v02",
          track: 2,
          timeline_start: 1.0,
          duration: 5.0,
          layout: "pip",
          opacity: 0.95,
          mask: { shape: "circle" },
          chroma_key: { enabled: true, color_hex: "#00b140", similarity: 0.24, blend: 0.08 },
        },
      ],
    });
    expect(rPip.ok).toBe(true);

    // 3. Add Adjustment Layer on V3 with Kodak 2383 LUT
    const rAdj = await executeDirectorTool(ctx, "add_adjustment_layer", {
      timeline_start: 2.0,
      duration: 4.0,
      track: 3,
      label: "Flashback Grade",
      color: { lut_preset: "kodak_2383", temperature: 0.3 },
    });
    expect(rAdj.ok).toBe(true);

    // 4. Keyframe music swell on au01
    const rAu = await executeDirectorTool(ctx, "set_keyframes", {
      audio_id: "au01",
      volume_keyframes: [
        { time_sec: 0, value: 0.3 },
        { time_sec: 4, value: 0.9 },
      ],
    });
    expect(rAu.ok).toBe(true);

    // 5. Verify ascending multi-track stack at t=3.0s (V2 cam -> V3 adjustment layer)
    const activeUpper = findActiveOverlayClipsAt(ctx.timeline, 3.0);
    expect(activeUpper.map((c) => c.track)).toEqual([2, 3]);
    expect(activeUpper[1]!.is_adjustment_layer).toBe(true);

    // 6. Verify TimelineDiff round-trip preserves every Phase 2 property cleanly!
    const diff = computeTimelineDiff("d-p2", "Phase 2 test", baseTl, ctx.timeline);
    expect(diff.hunks.length).toBeGreaterThanOrEqual(4);
    const materialized = materializeDiff(baseTl, diff, true);
    expect(materialized.video_clips.find((c) => c.id === "c_cam")?.chroma_key?.enabled).toBe(true);
    expect(materialized.video_clips.find((c) => c.id === "c_cam")?.mask?.shape).toBe("circle");
    expect(materialized.video_clips.find((c) => c.id === "c01")?.keyframes?.scale?.length).toBe(3);
    expect(materialized.video_clips.some((c) => c.is_adjustment_layer && c.track === 3)).toBe(true);
    expect(materialized.audio_clips[0]!.volume_keyframes?.length).toBe(2);
  });

  it("evaluates pro easing curves (ease_in, expo_out, back_out, hold) accurately", () => {
    expect(applyEasing(0.5, "ease_in")).toBeCloseTo(0.125, 4);
    expect(applyEasing(0.25, "expo_out")).toBeGreaterThan(0.8);
    expect(applyEasing(1.0, "expo_out")).toBe(1);
    expect(applyEasing(0.65, "back_out")).toBeGreaterThan(1.02);
    expect(applyEasing(1.0, "back_out")).toBeCloseTo(1.0, 4);
    expect(applyEasing(0.95, "hold")).toBe(0);
    expect(applyEasing(1.0, "hold")).toBe(1);
  });

  it("computes soft-light white-balance tint overlay & matches white balance in autoColorMatchTimeline", () => {
    const warmWash = colorGradeToTintOverlay({ temperature: 0.5 }, "none");
    const coolWash = colorGradeToTintOverlay({ temperature: -0.5 }, "none");
    expect(warmWash).toMatch(/^rgba\(/);
    expect(coolWash).toMatch(/^rgba\(/);
    expect(warmWash).not.toBe(coolWash);

    const proj = makeBaseProject();
    proj.assets[0]!.signals.dominant_hex = "#d8a274";
    proj.assets[1]!.signals.dominant_hex = "#6a98c8";
    const tl = proj.branches.main!;
    tl.video_clips.push({
      ...tl.video_clips[0]!,
      id: "c02",
      asset_id: "v02",
      timeline_start: 8,
    });
    const matched = autoColorMatchTimeline(tl, proj.assets, "c01");
    expect(matched.matchedCount).toBe(1);
    const c02 = matched.timeline.video_clips.find((c) => c.id === "c02")!;
    expect(c02.color.temperature ?? 0).toBeGreaterThan(0.1);
  });

  it("nudges caption safe-zone yNorm automatically when a lower-third occupies the bottom band", () => {
    const lowerThird: OverlayClip = {
      id: "ov_lt",
      kind: "lower_third",
      timeline_start: 1.0,
      duration: 4.0,
      text: "Speaker Name",
      x: 0.1,
      y: 0.85,
      font_size: 32,
      color: "#fff",
      bg_color: "rgba(0,0,0,0.7)",
    };
    expect(computeSafeCaptionYNorm(6.0, 8.0, [lowerThird], false)).toBeCloseTo(0.87, 2);
    expect(computeSafeCaptionYNorm(1.5, 3.0, [lowerThird], false)).toBeCloseTo(0.72, 2);
  });

  it("guards NaN/Infinity in keyframe evaluation, upsert, and speed-ramp integration and covers all presets", () => {
    const valid = [
      { time_sec: 2, value: 1.5, easing: "linear" as const },
      { time_sec: 0, value: 1.0, easing: "linear" as const },
    ];
    expect(evaluateKeyframeTrack(valid, NaN, 0.75)).toBe(0.75);
    expect(evaluateKeyframeTrack(valid, Infinity, 0.75)).toBe(0.75);
    expect(
      evaluateKeyframeTrack([{ time_sec: NaN, value: NaN }, ...valid], 1.0, 0)
    ).toBeCloseTo(1.25, 3);

    // Non-finite upsert must not poison the keyframe array
    expect(upsertKeyframePoint(valid, NaN, 2.0)).toHaveLength(2);
    expect(upsertKeyframePoint(valid, 1.0, Infinity)).toHaveLength(2);

    // Speed ramp presets & integration monotonicity
    for (const preset of ["hero_slowmo", "beat_drop", "fast_in", "fast_out"] as const) {
      const spec = buildSpeedRampSpec(preset, 4.0);
      expect(spec).not.toBeNull();
      expect(spec!.points.length).toBeGreaterThanOrEqual(3);
      const o1 = evaluateSpeedRampSourceOffset(spec, 1.0);
      const o2 = evaluateSpeedRampSourceOffset(spec, 3.0);
      expect(Number.isFinite(o1)).toBe(true);
      expect(o2).toBeGreaterThan(o1);
    }
    expect(buildSpeedRampSpec("none", 4.0)).toBeNull();
    expect(evaluateSpeedRampSourceOffset(null, NaN, 1.5)).toBe(0);
    expect(evaluateSpeedRampSourceOffset(null, 2.0, 0)).toBe(0);

    // hasNonDefaultColorGrade covers neutral vs any active grading parameter including lut_path
    expect(hasNonDefaultColorGrade(null)).toBe(false);
    expect(hasNonDefaultColorGrade({ brightness: 0, contrast: 1, saturation: 1, lut_preset: "none" })).toBe(false);
    expect(hasNonDefaultColorGrade({ lut_path: "/luts/custom.cube" })).toBe(true);
    expect(hasNonDefaultColorGrade({ shadows: 0.2 })).toBe(true);
  });
});

