import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildSpeedRampSpec,
  type AudioClip,
  type MediaAsset,
  type OverlayClip,
  type Timeline,
  type TransitionKind,
  type VideoClip,
} from "@video-editor/shared";
import {
  INSPECTOR_SPEED_OPTIONS,
  INSPECTOR_TRANSITION_OPTIONS,
  InspectorPanel,
  applyInspectorClipUpdate,
  clampAudioFade,
  clearPrivacyTrack,
  computeClipTransitionPatch,
  formatAudioTrackLabel,
  parseFiniteNumber,
  removePrivacyTrackPoint,
  resolveClipSpeedSelectState,
  resolveClipTransitionSelectState,
  upsertPrivacyTrackPoint,
} from "./InspectorPanel";

function makeClip(overrides: Partial<VideoClip> = {}): VideoClip {
  return {
    id: "clip-1",
    asset_id: "asset-v1",
    track: 1,
    timeline_start: 0,
    duration: 4,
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
    color: {
      brightness: 0,
      contrast: 1,
      saturation: 1,
    },
    speed: 1,
    volume: 1,
    label: "Intro Shot",
    alternatives: [],
    opacity: 1,
    ...overrides,
  };
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: "asset-v1",
    filename: "intro.mp4",
    path: "/tmp/intro.mp4",
    proxy_path: "/tmp/intro.mp4",
    thumb_path: "/tmp/intro.jpg",
    kind: "video",
    duration_sec: 10,
    fps: 30,
    width: 1920,
    height: 1080,
    has_audio: true,
    signals: {
      sharpness: 0.9,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.5,
      quality_score: 0.9,
      orientation: "landscape",
      scene_group: 0,
      culled: false,
      dominant_hex: "#223344",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      tags: [],
    },
    ...overrides,
  };
}

function makeTimeline(clips: VideoClip[], trackStates?: Timeline["track_states"]): Timeline {
  return {
    id: "tl-1",
    name: "Main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: clips,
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

function makeOverlay(overrides: Partial<OverlayClip> = {}): OverlayClip {
  return {
    id: "ov-1",
    kind: "title",
    timeline_start: 1,
    duration: 3,
    text: "Hello Studio",
    subtext: "Subtitle",
    x: 0.5,
    y: 0.5,
    font_size: 52,
    color: "#ffffff",
    bg_color: "rgba(10,12,18,0.72)",
    animation: "fade",
    accent_color: "#6ea8fe",
    ...overrides,
  };
}

function makeAudio(overrides: Partial<AudioClip> = {}): AudioClip {
  return {
    id: "au-1",
    asset_id: "asset-a1",
    track: 2,
    timeline_start: 0,
    duration: 12,
    source_in: 0,
    volume: 0.8,
    fade_in: 0.5,
    fade_out: 1.0,
    duck_under_speech: true,
    ...overrides,
  };
}

describe("InspectorPanel transition & speed ramp options", () => {
  it("replaces invalid whip_left with valid whip_pan and covers all TransitionKind values", () => {
    const values = INSPECTOR_TRANSITION_OPTIONS.map((o) => o.value);
    expect(values).toContain("whip_pan");
    expect(values as string[]).not.toContain("whip_left");

    const allKinds: TransitionKind[] = [
      "cut",
      "crossfade",
      "dip_black",
      "slide_left",
      "slide_right",
      "slide_up",
      "slide_down",
      "wipe_right",
      "zoom_in",
      "flash_white",
      "circle_open",
      "radial",
      "pixelize",
      "blur_dissolve",
      "whip_pan",
    ];
    for (const kind of allKinds) {
      expect(values).toContain(kind);
    }
  });

  it("sets transition_sec cleanly when switching transitions", () => {
    expect(computeClipTransitionPatch({ transition_sec: 0 }, "whip_pan")).toEqual({
      transition_in: "whip_pan",
      transition_sec: 0.4,
    });
    expect(computeClipTransitionPatch({ transition_sec: 0.75 }, "crossfade")).toEqual({
      transition_in: "crossfade",
      transition_sec: 0.75,
    });
    expect(computeClipTransitionPatch({ transition_sec: 0.75 }, "cut")).toEqual({
      transition_in: "cut",
      transition_sec: 0,
    });
  });

  it("replaces invalid ramp:whip_in with valid ramp:fast_in and ramp:fast_out", () => {
    const values = INSPECTOR_SPEED_OPTIONS.map((o) => o.value);
    expect(values).not.toContain("ramp:whip_in");
    expect(values).toContain("ramp:fast_in");
    expect(values).toContain("ramp:fast_out");

    for (const opt of INSPECTOR_SPEED_OPTIONS) {
      if (opt.kind === "ramp") {
        const spec = buildSpeedRampSpec(opt.preset, 4);
        expect(spec).not.toBeNull();
        expect(spec?.preset).toBe(opt.preset);
      }
    }
  });

  it("includes unified constant speeds (0.5x..4.0x incl. 1.25x, 1.4x, 1.5x) and appends dynamic fallback for custom speeds/ramps", () => {
    const constantValues = INSPECTOR_SPEED_OPTIONS.filter((o) => o.kind === "constant").map(
      (o) => o.value
    );
    expect(constantValues).toEqual(["0.5", "0.75", "1", "1.25", "1.4", "1.5", "2", "4"]);

    // Preset speed matches directly without appending duplicates
    const preset14 = resolveClipSpeedSelectState({ speed: 1.4, speed_ramp: null });
    expect(preset14.value).toBe("1.4");
    expect(preset14.options).toBe(INSPECTOR_SPEED_OPTIONS);

    // Non-preset constant speed appends dynamic fallback option so StudioSelect never falls back to 0.5x
    const customConst = resolveClipSpeedSelectState({ speed: 1.75, speed_ramp: null });
    expect(customConst.value).toBe("1.75");
    expect(customConst.options.length).toBe(INSPECTOR_SPEED_OPTIONS.length + 1);
    expect(customConst.options.find((o) => o.value === "1.75")).toEqual({
      value: "1.75",
      label: "1.75×",
      kind: "constant",
      speed: 1.75,
    });

    // Custom speed ramp appends "Ramp: Custom" fallback option
    const customRamp = resolveClipSpeedSelectState({
      speed: 1,
      speed_ramp: {
        preset: "custom",
        points: [
          { time_sec: 0, value: 2.0, easing: "linear" },
          { time_sec: 2, value: 0.5, easing: "linear" },
        ],
      },
    });
    expect(customRamp.value).toBe("ramp:custom");
    expect(customRamp.options.find((o) => o.value === "ramp:custom")?.label).toBe("Ramp: Custom");

    // Ramp with points but missing preset also resolves to Ramp: Custom
    const unlabeledRamp = resolveClipSpeedSelectState({
      speed: 1,
      speed_ramp: {
        points: [{ time_sec: 0, value: 1.8, easing: "linear" }],
      },
    });
    expect(unlabeledRamp.value).toBe("ramp:custom");
    expect(unlabeledRamp.options.find((o) => o.value === "ramp:custom")?.label).toBe(
      "Ramp: Custom"
    );
  });

  it("resolves all 15 transitions cleanly and appends fallback for unknown transitions", () => {
    const known = resolveClipTransitionSelectState("whip_pan");
    expect(known.value).toBe("whip_pan");
    expect(known.options).toBe(INSPECTOR_TRANSITION_OPTIONS);

    const unknown = resolveClipTransitionSelectState("legacy_morph");
    expect(unknown.value).toBe("legacy_morph");
    expect(unknown.options.length).toBe(INSPECTOR_TRANSITION_OPTIONS.length + 1);
    expect(unknown.options.find((o) => o.value === "legacy_morph")).toEqual({
      value: "legacy_morph",
      label: "Legacy Morph",
    });
  });

  it("renders custom speed & custom ramp labels in InspectorPanel without falling back to 0.5x Slow", () => {
    const htmlCustomSpeed = renderToStaticMarkup(
      createElement(InspectorPanel, {
        selectedOverlay: null,
        selectedClip: makeClip({ speed: 1.75, speed_ramp: null }),
        selectedAudio: null,
        assets: [makeAsset()],
        onUpdateOverlay: vi.fn(),
        onDeleteOverlay: vi.fn(),
        onUpdateClip: vi.fn(),
        onDeleteClip: vi.fn(),
        onUpdateAudio: vi.fn(),
        onDeleteAudio: vi.fn(),
        onAskAgent: vi.fn(),
        onClearSelection: vi.fn(),
      })
    );
    expect(htmlCustomSpeed).toContain("1.75×");
    expect(htmlCustomSpeed).not.toContain("0.5× Slow");

    const htmlCustomRamp = renderToStaticMarkup(
      createElement(InspectorPanel, {
        selectedOverlay: null,
        selectedClip: makeClip({
          speed: 1,
          speed_ramp: {
            preset: "custom",
            points: [{ time_sec: 0, value: 2.2, easing: "linear" }],
          },
        }),
        selectedAudio: null,
        assets: [makeAsset()],
        onUpdateOverlay: vi.fn(),
        onDeleteOverlay: vi.fn(),
        onUpdateClip: vi.fn(),
        onDeleteClip: vi.fn(),
        onUpdateAudio: vi.fn(),
        onDeleteAudio: vi.fn(),
        onAskAgent: vi.fn(),
        onClearSelection: vi.fn(),
      })
    );
    expect(htmlCustomRamp).toContain("Ramp: Custom");
    expect(htmlCustomRamp).not.toContain("0.5× Slow");
  });
});

describe("applyInspectorClipUpdate (V1 duration clamping, speed ramp rebuild, repack, track lock)", () => {
  it("clamps V1 video duration to available source duration and repacks subsequent V1 clips without overlap or gap", () => {
    const asset = makeAsset({ id: "a1", kind: "video", duration_sec: 8 });
    const c1 = makeClip({ id: "c1", asset_id: "a1", track: 1, timeline_start: 0, duration: 3, source_in: 2, speed: 1 });
    const c2 = makeClip({ id: "c2", asset_id: "a1", track: 1, timeline_start: 3, duration: 4, source_in: 0, speed: 1 });
    const v2 = makeClip({ id: "v2", asset_id: "a1", track: 2, timeline_start: 1.5, duration: 2, source_in: 0, speed: 1 });
    const tl = makeTimeline([c1, c2, v2]);

    // Available source duration for c1 is (8 - 2) / 1 = 6s; requesting 12s clamps to 6s
    const updated = applyInspectorClipUpdate(tl, { ...c1, duration: 12 }, [asset]);
    const nextC1 = updated.video_clips.find((c) => c.id === "c1")!;
    const nextC2 = updated.video_clips.find((c) => c.id === "c2")!;
    const nextV2 = updated.video_clips.find((c) => c.id === "v2")!;

    expect(nextC1.timeline_start).toBe(0);
    expect(nextC1.duration).toBe(6);
    expect(nextC2.timeline_start).toBe(6);
    expect(nextC2.duration).toBe(4);
    expect(nextV2.timeline_start).toBe(1.5);
  });

  it("accounts for playback speed when clamping video duration", () => {
    const asset = makeAsset({ id: "a1", kind: "video", duration_sec: 10 });
    const c1 = makeClip({ id: "c1", asset_id: "a1", track: 1, timeline_start: 0, duration: 2, source_in: 2, speed: 2 });
    const tl = makeTimeline([c1]);

    // Available = (10 - 2) / 2 = 4s
    const updated = applyInspectorClipUpdate(tl, { ...c1, duration: 9 }, [asset]);
    expect(updated.video_clips[0]!.duration).toBe(4);
  });

  it("rebuilds active non-custom speed_ramp presets on duration change and preserves custom ramps", () => {
    const asset = makeAsset({ id: "a1", kind: "photo", duration_sec: 0 });
    const rampClip = makeClip({
      id: "c1",
      asset_id: "a1",
      track: 1,
      duration: 3,
      speed_ramp: buildSpeedRampSpec("beat_drop", 3),
    });
    const customRamp = {
      preset: "custom" as const,
      points: [
        { time_sec: 0, value: 1.5, easing: "linear" as const },
        { time_sec: 3, value: 0.7, easing: "linear" as const },
      ],
    };
    const customClip = makeClip({
      id: "c2",
      asset_id: "a1",
      track: 1,
      timeline_start: 3,
      duration: 3,
      speed_ramp: customRamp,
    });

    const tl = makeTimeline([rampClip, customClip]);
    const updated1 = applyInspectorClipUpdate(tl, { ...rampClip, duration: 6 }, [asset]);
    const nextC1 = updated1.video_clips.find((c) => c.id === "c1")!;
    expect(nextC1.speed_ramp?.preset).toBe("beat_drop");
    expect(nextC1.speed_ramp?.points[nextC1.speed_ramp.points.length - 1]!.time_sec).toBe(6);

    const updated2 = applyInspectorClipUpdate(tl, { ...customClip, duration: 5 }, [asset]);
    const nextC2 = updated2.video_clips.find((c) => c.id === "c2")!;
    expect(nextC2.speed_ramp).toEqual(customRamp);
  });

  it("refuses edits when the clip track is locked", () => {
    const asset = makeAsset();
    const c1 = makeClip({ id: "c1", track: 1, duration: 3 });
    const tl = makeTimeline([c1], { V1: { locked: true } });

    const result = applyInspectorClipUpdate(tl, { ...c1, duration: 5, opacity: 0.4 }, [asset]);
    expect(result).toBe(tl);
  });
});

describe("InspectorPanel clamping, track labeling, lock UI & accessibility", () => {
  it("formats audio track labels properly including A4+ tracks", () => {
    expect(formatAudioTrackLabel(1)).toBe("A1 Voice");
    expect(formatAudioTrackLabel(2)).toBe("A2 Music");
    expect(formatAudioTrackLabel(3)).toBe("A3 SFX");
    expect(formatAudioTrackLabel(4)).toBe("A4 Audio");
    expect(formatAudioTrackLabel(6)).toBe("A6 Audio");
  });

  it("guards numeric parsing with Number.isFinite and clamps audio fades to [0, min(8, duration)]", () => {
    expect(parseFiniteNumber("")).toBeNull();
    expect(parseFiniteNumber("   ")).toBeNull();
    expect(parseFiniteNumber("abc")).toBeNull();
    expect(parseFiniteNumber("Infinity")).toBeNull();
    expect(parseFiniteNumber("2.5")).toBe(2.5);
    expect(parseFiniteNumber("0")).toBe(0);

    expect(clampAudioFade(5, 2.5)).toBe(2.5);
    expect(clampAudioFade(12, 20)).toBe(8);
    expect(clampAudioFade(-3, 10)).toBe(0);
    expect(clampAudioFade(Number.NaN, 10)).toBe(0);
  });

  it("renders locked badge/banner and disables mutating controls when track is locked", () => {
    const html = renderToStaticMarkup(
      createElement(InspectorPanel, {
        selectedOverlay: null,
        selectedClip: makeClip({ track: 1 }),
        selectedAudio: null,
        assets: [makeAsset()],
        isLocked: true,
        lockedTrackKey: "V1",
        onUpdateOverlay: vi.fn(),
        onDeleteOverlay: vi.fn(),
        onUpdateClip: vi.fn(),
        onDeleteClip: vi.fn(),
        onDetachAudio: vi.fn(),
        onUpdateAudio: vi.fn(),
        onDeleteAudio: vi.fn(),
        onAskAgent: vi.fn(),
        onClearSelection: vi.fn(),
      })
    );

    expect(html).toContain('data-testid="inspector-locked-pill"');
    expect(html).toContain('data-testid="inspector-locked-banner"');
    expect(html).toContain("Track V1 is locked");
    expect(html).toContain('aria-label="Delete clip" disabled=""');
    expect(html).toContain('aria-label="Clip duration in seconds"');
    expect(html).toContain('aria-label="Clip opacity"');
  });

  it("renders accessible labels, aria-pressed, aria-expanded, and A4+ audio labels", () => {
    const ovHtml = renderToStaticMarkup(
      createElement(InspectorPanel, {
        selectedOverlay: makeOverlay(),
        selectedClip: null,
        selectedAudio: null,
        assets: [],
        onUpdateOverlay: vi.fn(),
        onDeleteOverlay: vi.fn(),
        onUpdateClip: vi.fn(),
        onDeleteClip: vi.fn(),
        onUpdateAudio: vi.fn(),
        onDeleteAudio: vi.fn(),
        onAskAgent: vi.fn(),
        onClearSelection: vi.fn(),
      })
    );

    expect(ovHtml).toContain('aria-pressed="true"');
    expect(ovHtml).toContain('aria-pressed="false"');
    expect(ovHtml).toContain('aria-expanded="false"');
    expect(ovHtml).toMatch(/<label class="inspector-label" for="[^"]+-ov-x">X \(%\)<\/label>/);
    expect(ovHtml).toMatch(/<input id="[^"]+-ov-x"/);

    const auHtml = renderToStaticMarkup(
      createElement(InspectorPanel, {
        selectedOverlay: null,
        selectedClip: null,
        selectedAudio: makeAudio({ track: 4, duration: 2.2 }),
        assets: [],
        onUpdateOverlay: vi.fn(),
        onDeleteOverlay: vi.fn(),
        onUpdateClip: vi.fn(),
        onDeleteClip: vi.fn(),
        onUpdateAudio: vi.fn(),
        onDeleteAudio: vi.fn(),
        onAskAgent: vi.fn(),
        onClearSelection: vi.fn(),
      })
    );

    expect(auHtml).toContain("A4 Audio");
    expect(auHtml).not.toContain("A2 Music");
    expect(auHtml).toContain('max="2.2"');
    expect(auHtml).toMatch(/<label class="inspector-label" for="[^"]+-audio-fade-in">Fade In \(s\)<\/label>/);
  });

  it("renders dedicated privacy_blur redaction & motion-track controls and manages track keyframes cleanly", () => {
    const basePriv = makeOverlay({
      id: "ov-priv-1",
      kind: "privacy_blur",
      timeline_start: 2,
      duration: 5,
      text: "License Plate",
      x: 0.35,
      y: 0.62,
      box_width: 0.24,
      box_height: 0.14,
      privacy_style: "gaussian",
      blur_strength: 0.75,
    });

    // Helper: append, sort, update near-duplicate within 0.05s, clamp bounds, and clear
    const pinned1 = upsertPrivacyTrackPoint(basePriv, 4.5); // local 2.5s
    expect(pinned1.motion_track).toEqual([
      { time_sec: 2.5, x: 0.35, y: 0.62, box_width: 0.24, box_height: 0.14 },
    ]);

    const pinned2 = upsertPrivacyTrackPoint(pinned1, 1.0, { x: 0.2, y: 0.5 }); // before start -> clamps to 0
    expect(pinned2.motion_track?.map((p) => p.time_sec)).toEqual([0, 2.5]);

    const updatedSame = upsertPrivacyTrackPoint(pinned2, 4.52, { x: 0.6, y: 0.7 }); // replaces 2.5s
    expect(updatedSame.motion_track).toHaveLength(2);
    expect(updatedSame.motion_track?.[1]?.x).toBe(0.6);

    const cleared = clearPrivacyTrack(updatedSame);
    expect(cleared.motion_track).toBeUndefined();

    // Render static privacy_blur (no Clear Track button yet)
    const staticHtml = renderToStaticMarkup(
      createElement(InspectorPanel, {
        selectedOverlay: basePriv,
        selectedClip: null,
        selectedAudio: null,
        assets: [],
        currentTime: 3.5,
        onUpdateOverlay: vi.fn(),
        onDeleteOverlay: vi.fn(),
        onUpdateClip: vi.fn(),
        onDeleteClip: vi.fn(),
        onUpdateAudio: vi.fn(),
        onDeleteAudio: vi.fn(),
        onAskAgent: vi.fn(),
        onClearSelection: vi.fn(),
      })
    );
    expect(staticHtml).toContain("Privacy Blur");
    expect(staticHtml).toContain('data-testid="inspector-privacy-section"');
    expect(staticHtml).toContain('data-testid="inspector-privacy-style-pixelate"');
    expect(staticHtml).toContain('data-testid="inspector-privacy-style-gaussian"');
    expect(staticHtml).toContain('data-testid="inspector-privacy-style-solid"');
    expect(staticHtml).toContain('data-testid="inspector-privacy-strength-slider"');
    expect(staticHtml).toContain('data-testid="inspector-privacy-width-slider"');
    expect(staticHtml).toContain('data-testid="inspector-privacy-height-slider"');
    expect(staticHtml).toContain('data-testid="inspector-privacy-pin-btn"');
    expect(staticHtml).toContain("Pin Position at Playhead");
    expect(staticHtml).toContain("Static");
    expect(staticHtml).not.toContain('data-testid="inspector-privacy-clear-track-btn"');

    // Render tracked privacy_blur (shows keyframe count, chips, and evaluated position/size at playhead)
    const trackedHtml = renderToStaticMarkup(
      createElement(InspectorPanel, {
        selectedOverlay: updatedSame,
        selectedClip: null,
        selectedAudio: null,
        assets: [],
        currentTime: 4.5,
        onUpdateOverlay: vi.fn(),
        onDeleteOverlay: vi.fn(),
        onUpdateClip: vi.fn(),
        onDeleteClip: vi.fn(),
        onUpdateAudio: vi.fn(),
        onDeleteAudio: vi.fn(),
        onAskAgent: vi.fn(),
        onClearSelection: vi.fn(),
      })
    );
    expect(trackedHtml).toContain("2 keyframes");
    expect(trackedHtml).toContain('data-testid="inspector-privacy-clear-track-btn"');
    expect(trackedHtml).toContain('data-testid="privacy-track-kf-chip"');
    expect(trackedHtml).toContain("0.0s");
    expect(trackedHtml).toContain("2.5s");
    expect(trackedHtml).toContain("Clear Track");
    // At currentTime=4.5 (local 2.5s), evaluated x is ~0.60 (60%) instead of stale static 0.35 (35%)
    expect(trackedHtml).toContain('value="60"');

    // removePrivacyTrackPoint removes only the targeted keyframe and returns undefined when last removed
    const afterRemoveFirst = removePrivacyTrackPoint(updatedSame.motion_track, 0);
    expect(afterRemoveFirst).toHaveLength(1);
    expect(afterRemoveFirst?.[0]?.time_sec).toBe(2.52);
    expect(removePrivacyTrackPoint(afterRemoveFirst, 0)).toBeUndefined();
  });

  it("preserves interpolated motion_track fields on partial resize/move overrides and no-override pins", () => {
    const tracked = makeOverlay({
      id: "ov-priv-track",
      kind: "privacy_blur",
      timeline_start: 1,
      duration: 4,
      // Intentionally distant static fallback fields to catch any static overwrite bug
      x: 0.1,
      y: 0.1,
      box_width: 0.1,
      box_height: 0.1,
      motion_track: [
        { time_sec: 0, x: 0.2, y: 0.4, box_width: 0.2, box_height: 0.12 },
        { time_sec: 2, x: 0.8, y: 0.6, box_width: 0.4, box_height: 0.28 },
      ],
    });

    // At timeline time 2.0s (local 1.0s), interpolated box is x=0.5, y=0.5, box_width=0.3, box_height=0.2
    // 1. Resize-only override MUST keep interpolated (x=0.5, y=0.5) and NOT jump to static (0.1, 0.1)
    const resized = upsertPrivacyTrackPoint(tracked, 2.0, {
      box_width: 0.52,
      box_height: 0.34,
    });
    expect(resized.motion_track?.[1]).toEqual({
      time_sec: 1,
      x: 0.5,
      y: 0.5,
      box_width: 0.52,
      box_height: 0.34,
    });

    // 2. Move-only override MUST keep interpolated (box_width=0.3, box_height=0.2) and NOT reset to static (0.1, 0.1)
    const moved = upsertPrivacyTrackPoint(tracked, 2.0, { x: 0.72, y: 0.25 });
    expect(moved.motion_track?.[1]).toEqual({
      time_sec: 1,
      x: 0.72,
      y: 0.25,
      box_width: 0.3,
      box_height: 0.2,
    });

    // 3. No-override pin MUST snapshot the exact interpolated position & dimensions at playhead
    const pinnedMid = upsertPrivacyTrackPoint(tracked, 2.0);
    expect(pinnedMid.motion_track?.[1]).toEqual({
      time_sec: 1,
      x: 0.5,
      y: 0.5,
      box_width: 0.3,
      box_height: 0.2,
    });

    // 4. Clearing track at playhead MUST bake the evaluated box into static x/y/box_width/box_height (zero jump-back)
    const clearedAtMid = clearPrivacyTrack(tracked, 2.0);
    expect(clearedAtMid.motion_track).toBeUndefined();
    expect(clearedAtMid.x).toBe(0.5);
    expect(clearedAtMid.y).toBe(0.5);
    expect(clearedAtMid.box_width).toBe(0.3);
    expect(clearedAtMid.box_height).toBe(0.2);
  });
});
