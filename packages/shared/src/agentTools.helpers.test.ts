import { describe, expect, it } from "vitest";
import {
  autoFixTimelineLocal,
  buildClipFromInput,
  clamp,
  coerceBool,
  coerceFiniteNum,
  isTrackLocked,
  nextUniqueId,
  normalizeCrudOp,
  resolveMotionInput,
  round2,
  runLocalFallbackLinter,
  sanitizeBlendMode,
  sanitizeBlurStrength,
  sanitizeEasing,
  sanitizeKeyframeList,
  sanitizeLayout,
  sanitizeLutPreset,
  sanitizeMaskShape,
  sanitizeOverlayKind,
  sanitizePrivacyStyle,
  sanitizePrivacyTrackList,
  sanitizeTransition,
} from "./agentTools/helpers";
import { makeAsset, makeAudioClip, makeOverlay, makeTimeline, makeVideoClip } from "./test/fixtures";

describe("agentTools/helpers coercion & enum sanitizers", () => {
  it("guards NaN/Infinity in clamp, coerceFiniteNum, and coerceBool accurately", () => {
    expect(clamp(NaN, 0.5, 10)).toBe(0.5);
    expect(clamp(Infinity, 0.5, 10)).toBe(0.5);
    expect(clamp(-3, 0.5, 10)).toBe(0.5);
    expect(clamp(99, 0.5, 10)).toBe(10);
    expect(round2(1.236)).toBe(1.24);

    expect(coerceFiniteNum(0)).toBe(0);
    expect(coerceFiniteNum("0")).toBe(0);
    expect(coerceFiniteNum("  3.5 ")).toBe(3.5);
    expect(coerceFiniteNum("")).toBeUndefined();
    expect(coerceFiniteNum("   ")).toBeUndefined();
    expect(coerceFiniteNum(null)).toBeUndefined();
    expect(coerceFiniteNum(undefined)).toBeUndefined();
    expect(coerceFiniteNum(NaN)).toBeUndefined();
    expect(coerceFiniteNum(Infinity)).toBeUndefined();
    expect(coerceFiniteNum("not-a-number")).toBeUndefined();

    expect(coerceBool(true)).toBe(true);
    expect(coerceBool(false)).toBe(false);
    expect(coerceBool("true")).toBe(true);
    expect(coerceBool("1")).toBe(true);
    expect(coerceBool("yes")).toBe(true);
    expect(coerceBool("false")).toBe(false);
    expect(coerceBool("0")).toBe(false);
    expect(coerceBool("no")).toBe(false);
    expect(coerceBool("maybe")).toBeUndefined();
    expect(coerceBool(undefined)).toBeUndefined();
  });

  it("sanitizes enums, CRUD ops, keyframes, and motion presets cleanly", () => {
    expect(sanitizeEasing("expo_out")).toBe("expo_out");
    expect(sanitizeEasing("invalid", "linear")).toBe("linear");

    expect(sanitizeTransition("whip_pan")).toBe("whip_pan");
    expect(sanitizeTransition("unknown")).toBe("cut");

    expect(sanitizeLayout("split_left")).toBe("split_left");
    expect(sanitizeLayout("bogus")).toBe("full");

    expect(sanitizeBlendMode("screen")).toBe("screen");
    expect(sanitizeBlendMode("bogus")).toBe("normal");

    expect(sanitizeMaskShape("rounded_rect")).toBe("rounded_rect");
    expect(sanitizeMaskShape("star")).toBe("none");

    expect(sanitizeLutPreset("kodak_2383")).toBe("kodak_2383");
    expect(sanitizeLutPreset("invalid_lut")).toBe("none");

    expect(normalizeCrudOp("create")).toBe("add");
    expect(normalizeCrudOp("modify")).toBe("update");
    expect(normalizeCrudOp("delete")).toBe("remove");
    expect(normalizeCrudOp("upsert")).toBe("upsert");

    const kfs = sanitizeKeyframeList(
      [
        { time_sec: 2.5, value: 2.0, easing: "expo_out" },
        { time_sec: -1, value: -5, easing: "bad_easing" },
        { time_sec: NaN, value: 1 },
        { t: 1.0, v: 0.5 },
      ],
      0,
      1
    );
    expect(kfs).toEqual([
      { time_sec: 0, value: 0, easing: "ease_in_out" },
      { time_sec: 1, value: 0.5, easing: "ease_in_out" },
      { time_sec: 2.5, value: 1, easing: "expo_out" },
    ]);

    expect(resolveMotionInput("zoom-in").end_scale).toBe(1.1);
    expect(resolveMotionInput(undefined, undefined, true).start_scale).toBe(0.34);
    expect(nextUniqueId(new Set(["c01", "c02", "c03"]), "c")).toBe("c04");
  });

  it("preserves explicit 0 values, rejects NaN silent-muting, and parses string 'false' in buildClipFromInput", () => {
    const v01 = makeAsset({ id: "v01", kind: "video" });
    const validVisual = new Set(["v01"]);

    // duration: 0 clamps to minimum 0.5s (not silently replaced by 3.0s)
    // mask.radius: 0 stays 0 (not silently replaced by 28)
    // volume: "loud" (NaN) falls back to default 0.85 (not silently muted to 0)
    // opacity: "solid" (NaN) falls back to default 1.0 (not silently turned invisible)
    // boolean string "false" stays false (not coerced to true via Boolean("false"))
    const clip = buildClipFromInput(
      {
        asset_id: "v01",
        duration: 0,
        volume: "loud",
        opacity: "solid",
        reverse: "false",
        flip_h: "false",
        freeze_frame: "false",
        light_leak: "false",
        zoom_punch: "false",
        stabilize: "false",
        smooth_slowmo: "false",
        mask: { shape: "rounded_rect", radius: 0, feather: 0 },
        chroma_key: { enabled: "false", similarity: "bad" },
      },
      "c01",
      validVisual,
      undefined,
      [v01],
      false
    );

    expect(clip).not.toBeNull();
    expect(clip!.duration).toBe(0.5);
    expect(clip!.volume).toBe(0.85);
    expect(clip!.opacity).toBe(1.0);
    expect(clip!.mask?.radius).toBe(0);
    expect(clip!.mask?.feather).toBe(0);
    expect(clip!.reverse).toBe(false);
    expect(clip!.flip_h).toBe(false);
    expect(clip!.freeze_frame).toBe(false);
    expect(clip!.light_leak).toBe(false);
    expect(clip!.zoom_punch).toBe(false);
    expect(clip!.stabilize).toBe(false);
    expect(clip!.smooth_slowmo).toBe(false);
    expect(clip!.chroma_key?.enabled).toBe(false);
    expect(clip!.chroma_key?.similarity).toBe(0.22);

    // Explicit volume: 0 and opacity: 0 MUST still be honored
    const silentClip = buildClipFromInput(
      { asset_id: "v01", volume: 0, opacity: 0 },
      "c02",
      validVisual,
      undefined,
      [v01],
      false
    );
    expect(silentClip!.volume).toBe(0);
    expect(silentClip!.opacity).toBe(0);

    // Missing asset_id returns null for standard clip, but succeeds for adjustment layer
    expect(buildClipFromInput({ asset_id: "missing" }, "c03", validVisual)).toBeNull();
    const adj = buildClipFromInput({ is_adjustment_layer: true, duration: 4 }, "adj1", validVisual);
    expect(adj?.is_adjustment_layer).toBe(true);
    expect(adj?.track).toBe(3);
  });

  it("checks track lock state cleanly", () => {
    const tl = makeTimeline({ track_states: { V1: { locked: true }, A2: { locked: false } } });
    expect(isTrackLocked(tl, "V", 1)).toBe(true);
    expect(isTrackLocked(tl, "V", 2)).toBe(false);
    expect(isTrackLocked(tl, "A", 2)).toBe(false);
  });
});

describe("runLocalFallbackLinter & autoFixTimelineLocal", () => {
  it("reports V2+ missing/culled assets, exempts adjustment layers, and audits empty timelines & audio", () => {
    const emptyReport = runLocalFallbackLinter(makeTimeline(), []);
    expect(emptyReport.issues.some((i) => i.code === "EMPTY_TIMELINE")).toBe(true);
    expect(emptyReport.passed).toBe(false);

    const assets = [
      makeAsset({ id: "v01", duration_sec: 10 }),
      makeAsset({ id: "v_culled", signals: { culled: true } }),
      makeAsset({ id: "bgm", kind: "audio", duration_sec: 5 }),
    ];
    const tl = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", track: 1, timeline_start: 0, duration: 4 }),
        makeVideoClip({ id: "c_v2_missing", asset_id: "ghost", track: 2, timeline_start: 1, duration: 2 }),
        makeVideoClip({ id: "c_v2_culled", asset_id: "v_culled", track: 2, timeline_start: 2, duration: 1.5 }),
        makeVideoClip({
          id: "c_adj",
          asset_id: "__adjustment__",
          track: 3,
          timeline_start: 0,
          duration: 4,
          is_adjustment_layer: true,
        }),
      ],
      audio_clips: [
        makeAudioClip({ id: "au_missing", asset_id: "no_such_audio", track: 2, timeline_start: 0, duration: 4 }),
        makeAudioClip({ id: "au_overrun", asset_id: "bgm", track: 2, timeline_start: 0, duration: 8 }),
      ],
    });

    const report = runLocalFallbackLinter(tl, assets);
    expect(
      report.issues.some((i) => i.code === "MISSING_ASSET" && i.clip_id === "c_v2_missing")
    ).toBe(true);
    expect(
      report.issues.some((i) => i.code === "CULLED_ASSET_USED" && i.clip_id === "c_v2_culled")
    ).toBe(true);
    expect(report.issues.some((i) => i.clip_id === "c_adj")).toBe(false);
    expect(
      report.issues.some((i) => i.code === "MISSING_AUDIO_ASSET" && i.clip_id === "au_missing")
    ).toBe(true);
    expect(
      report.issues.some((i) => i.code === "SOURCE_EOF_OVERRUN" && i.clip_id === "au_overrun")
    ).toBe(true);
  });

  it("auto-heals V1 gaps, short clips, out-of-bounds overlays, and abrupt BGM fades idempotently", () => {
    const assets = [
      makeAsset({ id: "p01", kind: "photo" }),
      makeAsset({ id: "p02", kind: "photo" }),
      makeAsset({ id: "bgm", kind: "audio", duration_sec: 30 }),
    ];
    const broken = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "p01", timeline_start: 0, duration: 0.3 }),
        makeVideoClip({ id: "c2", asset_id: "p02", timeline_start: 3.0, duration: 3.0 }),
      ],
      overlays: [makeOverlay({ id: "ov1", timeline_start: 2.0, duration: 20.0 })],
      audio_clips: [
        makeAudioClip({ id: "au1", asset_id: "bgm", track: 2, timeline_start: 0, duration: 10, fade_out: 0 }),
      ],
    });

    const fixedOnce = autoFixTimelineLocal(broken, assets);
    const fixedTwice = autoFixTimelineLocal(fixedOnce, assets);

    expect(fixedOnce.video_clips[0]!.duration).toBeGreaterThanOrEqual(0.6);
    expect(fixedOnce.video_clips[1]!.timeline_start).toBeCloseTo(
      fixedOnce.video_clips[0]!.timeline_start + fixedOnce.video_clips[0]!.duration,
      2
    );
    expect(fixedOnce.audio_clips[0]!.fade_out).toBeGreaterThanOrEqual(0.5);
    expect(fixedTwice).toEqual(fixedOnce);
  });
});

describe("Round-2 coverage: overlay sanitizers, recommendSkill, filler words & white balance", () => {
  it("normalizes overlay kinds (including custom/canvas aliases) and animations", async () => {
    const { sanitizeOverlayKind, sanitizeOverlayAnimation } = await import("./agentTools/helpers");
    expect(sanitizeOverlayKind("custom")).toBe("custom_canvas");
    expect(sanitizeOverlayKind("canvas")).toBe("custom_canvas");
    expect(sanitizeOverlayKind("lower_third")).toBe("lower_third");
    expect(sanitizeOverlayKind("unknown_kind")).toBe("title");

    expect(sanitizeOverlayAnimation("pop")).toBe("pop");
    expect(sanitizeOverlayAnimation("typewriter")).toBe("typewriter");
    expect(sanitizeOverlayAnimation("bogus")).toBe("fade");
  });

  it("recommends matching skills across photo-heavy, talking-head, culled, and general bins", async () => {
    const { recommendSkill } = await import("./skills");
    // Photo-heavy bin (>= 4 photos and >= 2x videos) -> travel_montage
    const photoBin = Array.from({ length: 5 }, (_, i) =>
      makeAsset({ id: `p${i}`, kind: "photo" })
    );
    expect(recommendSkill(photoBin)).toBe("travel_montage");

    // Speech-bearing long video (<= 4 videos) -> talking_head
    const talkBin = [
      makeAsset({
        id: "v1",
        kind: "video",
        duration_sec: 35,
        signals: { speech_segments: [{ start: 0, end: 25 }] },
      }),
    ];
    expect(recommendSkill(talkBin)).toBe("talking_head");

    // All-culled bin falls back cleanly to custom
    const culledBin = [makeAsset({ id: "v_bad", signals: { culled: true } })];
    expect(recommendSkill(culledBin)).toBe("custom");
  });

  it("detects filler words and extracts white balance from measured signals or dominant_hex fallback", async () => {
    const { isFillerWord, extractAssetWhiteBalance } = await import("./studioFeatures");
    expect(isFillerWord("um")).toBe(true);
    expect(isFillerWord("Uh...")).toBe(true);
    expect(isFillerWord("architecture")).toBe(false);

    const warmAsset = makeAsset({
      id: "w1",
      signals: { dominant_hex: "#ffaa66", brightness: 0.55, contrast: 1.0, saturation: 1.1 },
    });
    const wbWarm = extractAssetWhiteBalance(warmAsset);
    expect(Number.isFinite(wbWarm.warmth)).toBe(true);
    expect(Number.isFinite(wbWarm.tint)).toBe(true);
    expect(wbWarm.warmth).toBeGreaterThan(0);

    const badHexAsset = makeAsset({ id: "w2", signals: { dominant_hex: "not-hex" } });
    const wbFallback = extractAssetWhiteBalance(badHexAsset);
    expect(wbFallback).toEqual({ warmth: 0, tint: 0 });
  });

  it("sanitizes privacy_blur overlay kind, blur styles, normalized blur_strength, and motion tracks", () => {
    expect(sanitizeOverlayKind("privacy_blur")).toBe("privacy_blur");
    expect(sanitizeOverlayKind("privacy")).toBe("privacy_blur");
    expect(sanitizeOverlayKind("redact")).toBe("privacy_blur");

    expect(sanitizePrivacyStyle("gaussian")).toBe("gaussian");
    expect(sanitizePrivacyStyle("solid")).toBe("solid");
    expect(sanitizePrivacyStyle("mosaic")).toBe("pixelate");
    expect(sanitizePrivacyStyle("unknown")).toBe("pixelate");

    expect(sanitizeBlurStrength(0.8)).toBe(0.8);
    expect(sanitizeBlurStrength(85)).toBe(0.85);
    expect(sanitizeBlurStrength(0.01)).toBe(0.1);
    expect(sanitizeBlurStrength(NaN)).toBe(0.65);

    const track = sanitizePrivacyTrackList(
      [
        { time_sec: 5, x: 1.4, y: -0.2, box_width: 0.3, box_height: 0.15 },
        { time_sec: 0.5, x: 0.25, y: 0.6 },
        { time_sec: Number.NaN, x: 0.5, y: 0.5 },
      ],
      3.0
    );
    expect(track).toEqual([
      { time_sec: 0.5, x: 0.25, y: 0.6 },
      { time_sec: 3, x: 1, y: 0, box_width: 0.3, box_height: 0.15 },
    ]);
  });
});
