import { describe, expect, it } from "vitest";
import {
  buildDeterministicCut,
  buildDeterministicStoryPlan,
  sanitizeProposedTimeline,
} from "./agent";
import { isMajorVisualEdit } from "./critic";
import { computeTimelineDiff, describeClipChanges } from "./diffUtils";
import { compileMotionTemplateToCode } from "./motionTemplates";
import { buildTravelGlobeConfigFromCsv } from "./travelData";
import type { MediaAsset, OverlayClip, Project, Timeline, VideoClip } from "./types";
import { runCustomCanvasOverlay } from "../../../apps/desktop/src/scene3d/customCanvasRunner";
import { createMotionEffectsPrimitives } from "../../../apps/desktop/src/scene3d/motionEffectsToolkit";
import {
  createMotionPhysicsPrimitives,
  withAlpha,
} from "../../../apps/desktop/src/scene3d/motionPhysicsToolkit";
import { createNarrativePrimitives } from "../../../apps/desktop/src/scene3d/narrativeToolkit";
import { overlayZRank } from "../../../apps/desktop/src/scene3d/renderOverlayOnCanvas";

/**
 * Strict CSS color validator mimicking browser CanvasGradient.addColorStop parsing.
 * Throws a DOMException-like Error on malformed concatenated strings like "#abc3d",
 * "rgb(1, 2, 3)00", or "coral55".
 */
function assertValidCssColor(color: string): void {
  const s = color.trim();
  const validHex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s);
  const validRgb =
    /^rgba?\(\s*\d+(\.\d+)?%?\s*[,\s]\s*\d+(\.\d+)?%?\s*[,\s]\s*\d+(\.\d+)?%?(\s*[,/]\s*(\d+(\.\d+)?%?|\.\d+))?\s*\)$/i.test(
      s
    );
  const validNamed = /^(transparent|white|black|red|green|blue|coral|rebeccapurple|gold|orange)$/i.test(
    s
  );
  if (!validHex && !validRgb && !validNamed) {
    throw new Error(
      `DOMException: Failed to execute 'addColorStop' on 'CanvasGradient': The value provided ('${color}') could not be parsed as a color.`
    );
  }
}

interface MockCanvasLog {
  saves: number;
  restores: number;
  clips: Array<string | undefined>;
  fills: Array<{ fillStyle: unknown; clippedEvenOdd: boolean; shadowBlur: number }>;
  fillTexts: Array<{ text: string; x: number; y: number; shadowBlur: number; shadowColor: string; textAlign: string }>;
  translates: Array<[number, number]>;
  gradientStops: string[];
}

function createMockCanvasContext(width = 1920, height = 1080): {
  ctx: CanvasRenderingContext2D;
  log: MockCanvasLog;
} {
  const log: MockCanvasLog = {
    saves: 0,
    restores: 0,
    clips: [],
    fills: [],
    fillTexts: [],
    translates: [],
    gradientStops: [],
  };

  interface StateFrame {
    fillStyle: unknown;
    strokeStyle: unknown;
    shadowColor: string;
    shadowBlur: number;
    shadowOffsetX: number;
    shadowOffsetY: number;
    globalAlpha: number;
    font: string;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
    lineWidth: number;
    clippedEvenOdd: boolean;
  }

  const state: StateFrame = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    font: "500 32px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    lineWidth: 1,
    clippedEvenOdd: false,
  };
  const stack: StateFrame[] = [];

  const makeGradient = () => ({
    addColorStop: (_offset: number, color: string) => {
      assertValidCssColor(color);
      log.gradientStops.push(color);
    },
  });

  const ctxObj: Record<string, unknown> = {
    canvas: { width, height },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = v;
    },
    get shadowColor() {
      return state.shadowColor;
    },
    set shadowColor(v: string) {
      state.shadowColor = v;
    },
    get shadowBlur() {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      state.shadowBlur = v;
    },
    get shadowOffsetX() {
      return state.shadowOffsetX;
    },
    set shadowOffsetX(v: number) {
      state.shadowOffsetX = v;
    },
    get shadowOffsetY() {
      return state.shadowOffsetY;
    },
    set shadowOffsetY(v: number) {
      state.shadowOffsetY = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
    },
    get font() {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    get textAlign() {
      return state.textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      state.textAlign = v;
    },
    get textBaseline() {
      return state.textBaseline;
    },
    set textBaseline(v: CanvasTextBaseline) {
      state.textBaseline = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    lineCap: "butt",
    lineJoin: "miter",
    globalCompositeOperation: "source-over",
    save: () => {
      log.saves++;
      stack.push({ ...state });
    },
    restore: () => {
      log.restores++;
      const prev = stack.pop();
      if (prev) Object.assign(state, prev);
    },
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    arcTo: () => {},
    ellipse: () => {},
    bezierCurveTo: () => {},
    quadraticCurveTo: () => {},
    rect: () => {},
    roundRect: () => {},
    setLineDash: () => {},
    clip: (fillRule?: string) => {
      log.clips.push(fillRule);
      if (fillRule === "evenodd") state.clippedEvenOdd = true;
    },
    fill: () => {
      log.fills.push({
        fillStyle: state.fillStyle,
        clippedEvenOdd: state.clippedEvenOdd,
        shadowBlur: state.shadowBlur,
      });
    },
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    translate: (tx: number, ty: number) => {
      log.translates.push([tx, ty]);
    },
    rotate: () => {},
    scale: () => {},
    drawImage: () => {},
    createLinearGradient: () => makeGradient(),
    createRadialGradient: () => makeGradient(),
    measureText: (text: string) => {
      const m = state.font.match(/(\d+(?:\.\d+)?)px/);
      const px = m ? parseFloat(m[1]!) : 32;
      return { width: Array.from(text).length * px * 0.6 };
    },
    fillText: (text: string, x: number, y: number) => {
      log.fillTexts.push({
        text,
        x,
        y,
        shadowBlur: state.shadowBlur,
        shadowColor: state.shadowColor,
        textAlign: state.textAlign,
      });
    },
    strokeText: () => {},
  };

  return { ctx: ctxObj as unknown as CanvasRenderingContext2D, log };
}

function makeBaseClip(overrides: Partial<VideoClip> = {}): VideoClip {
  return {
    id: "c01",
    asset_id: "v01",
    track: 1,
    timeline_start: 0,
    duration: 4,
    source_in: 0,
    motion: {
      start_scale: 1,
      end_scale: 1.05,
      start_x: 0.5,
      start_y: 0.5,
      end_x: 0.5,
      end_y: 0.5,
      easing: "ease_in_out",
    },
    transition_in: "cut",
    transition_sec: 0,
    color: { brightness: 0, contrast: 1, saturation: 1 },
    speed: 1,
    volume: 1,
    label: "Clip 1",
    alternatives: [],
    ...overrides,
  };
}

function makeAsset(id: string, kind: MediaAsset["kind"], sceneGroup = 1): MediaAsset {
  return {
    id,
    path: `/tmp/${id}.${kind === "data" ? "csv" : kind === "audio" ? "mp3" : kind === "photo" ? "jpg" : "mp4"}`,
    filename: `${id}.${kind === "data" ? "csv" : kind === "audio" ? "mp3" : kind === "photo" ? "jpg" : "mp4"}`,
    kind,
    width: kind === "data" || kind === "audio" ? 0 : 1920,
    height: kind === "data" || kind === "audio" ? 0 : 1080,
    duration_sec: kind === "data" || kind === "photo" ? 0 : 10,
    fps: kind === "video" ? 30 : 0,
    has_audio: kind === "audio" || kind === "video",
    proxy_path: "",
    thumb_path: "",
    signals: {
      sharpness: 80,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.5,
      quality_score: 85,
      orientation: "landscape",
      scene_group: sceneGroup,
      culled: false,
      dominant_hex: "#223344",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      tags: [],
    },
  };
}

describe("Cycle 6 AI & Motion/Scene3D Bug Fixes", () => {
  it("1. photo_stack MOGRT emits logical spread != 1 and fx.photoStack scales cardW/cardH/spread by s", () => {
    const code = compileMotionTemplateToCode("photo_stack", {
      showTape: true,
      cards: [
        { assetId: "p1", title: "One" },
        { assetId: "p2", title: "Two" },
      ],
    });
    expect(code).not.toContain('"spread":1,');
    expect(code).not.toContain('"spread":1}');
    expect(code).toContain('"spread":210');

    // Verify scaling at 1920x1080 (s = 1.5)
    const { ctx, log } = createMockCanvasContext(1920, 1080);
    const s = 1920 / 1280;
    const fx = createMotionEffectsPrimitives({
      ctx,
      w: 1920,
      h: 1080,
      s,
      accent: "#6ea8fe",
      clamp: (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v)),
      lerp: (a, b, u) => a + (b - a) * u,
      easeOut: (x) => 1 - Math.pow(1 - x, 3),
      easeInOut: (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2),
      easeBack: (x) => x,
      stage: (t, st, dur) => Math.max(0, Math.min(1, (t - st) / dur)),
    });

    fx.photoStack(
      [
        { title: "Card A", angleDeg: 0 },
        { title: "Card B", angleDeg: 0 },
      ],
      960,
      540,
      1.0,
      { cardW: 340, cardH: 410, spread: 210, showTape: false }
    );

    expect(log.translates.length).toBe(2);
    const dx = Math.abs(log.translates[1]![0] - log.translates[0]![0]);
    // At progress=1 with easeBack(1)=1, rel = -0.5 and +0.5 -> distance = spread * s = 210 * 1.5 = 315px
    expect(dx).toBeCloseTo(210 * s, 1);
  });

  it("2. withAlpha handles all CSS color formats and all 7 gradient fx.* helpers accept non-6-digit colors without DOMException", () => {
    expect(withAlpha("#abc", 0.5)).toBe("rgba(170, 187, 204, 0.5)");
    expect(withAlpha("#112233", 0.25)).toBe("rgba(17, 34, 51, 0.25)");
    expect(withAlpha("#11223380", 0)).toBe("rgba(17, 34, 51, 0)");
    expect(withAlpha("rgb(10, 20, 30)", 0.4)).toBe("rgba(10, 20, 30, 0.4)");
    expect(withAlpha("rgba(10, 20, 30, 0.9)", 0.2)).toBe("rgba(10, 20, 30, 0.2)");
    expect(withAlpha("rgb(100% 50% 0% / 0.8)", 0.5)).toBe("rgba(255, 128, 0, 0.5)");
    expect(withAlpha("transparent", 0.7)).toBe("rgba(0, 0, 0, 0)");
    expect(withAlpha("coral", 0.3, "#ff0000")).toBe("rgba(255, 0, 0, 0.3)");
    expect(withAlpha("not-a-color", 0.5)).toBe("rgba(110, 168, 254, 0.5)");

    const trickyColors = ["#abc", "#11223388", "rgb(40, 180, 250)", "rgba(40, 180, 250, 0.8)", "coral"];
    const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
    const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);
    const easeInOut = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
    const easeBack = (x: number) => x;
    const stage = (t: number, st: number, dur: number) => clamp((t - st) / dur);

    for (const color of trickyColors) {
      const { ctx, log } = createMockCanvasContext(1280, 720);

      // fx.dataChart (via runCustomCanvasOverlay)
      const chartOverlay: OverlayClip = {
        id: "ov_chart",
        kind: "custom_canvas",
        timeline_start: 0,
        duration: 4,
        text: "Chart",
        x: 0.5,
        y: 0.5,
        font_size: 32,
        color: "#ffffff",
        bg_color: "transparent",
        accent_color: color,
        render_code: `fx.dataChart(100, 100, 800, 400, { labels: ["A","B","C"], values: [10, 25, 40] }, 1.0, { color: ${JSON.stringify(color)} });`,
      };
      expect(() => runCustomCanvasOverlay(ctx, chartOverlay, 1280, 720, 2.0)).not.toThrow();

      // motionEffectsToolkit: vfx("particles"), browserWindow, bentoGrid
      const fxEff = createMotionEffectsPrimitives({
        ctx,
        w: 1280,
        h: 720,
        s: 1,
        accent: color,
        clamp,
        lerp,
        easeOut,
        easeInOut,
        easeBack,
        stage,
      });
      expect(() => fxEff.vfx("particles", 1.0, { mode: "bokeh", color, count: 12 })).not.toThrow();
      expect(() => fxEff.browserWindow(100, 80, 700, 450, { accentColor: color, title: "App" })).not.toThrow();
      expect(() =>
        fxEff.bentoGrid(
          80,
          80,
          900,
          480,
          [{ badge: "NEW", metric: "99%", title: "Speed", accent: color, highlight: true }],
          1.0
        )
      ).not.toThrow();

      // narrativeToolkit: scaleCompare, badgePop, chapterCard, comparisonBars
      const fxNar = createNarrativePrimitives({
        ctx,
        w: 1280,
        h: 720,
        s: 1,
        accent: color,
        clamp,
        lerp,
        easeOut,
        easeInOut,
        easeBack,
      });
      expect(() =>
        fxNar.scaleCompare(
          [{ label: "A", value: 100, highlight: true, color }],
          80,
          80,
          900,
          400,
          1.0
        )
      ).not.toThrow();
      expect(() => fxNar.badgePop("TOP", "SUB", 640, 360, 0.5, { color, kind: "medallion" })).not.toThrow();
      expect(() => fxNar.chapterCard("01", "Title", "ACT ONE", 1.5, 4.0, { accentColor: color })).not.toThrow();
      expect(() =>
        fxNar.comparisonBars(
          [{ label: "Now", value: 80, highlight: true, color }],
          80,
          80,
          900,
          400,
          0.5,
          { accentColor: color }
        )
      ).not.toThrow();

      expect(log.gradientStops.length).toBeGreaterThan(0);
    }
  });

  it("3. isMajorVisualEdit ignores subtitle remove_overlay hunks while flagging non-subtitle removals", () => {
    const subNative: OverlayClip = {
      id: "sub_01",
      kind: "subtitle",
      timeline_start: 0,
      duration: 2,
      text: "Hello world",
      x: 0.5,
      y: 0.9,
      font_size: 32,
      color: "#ffffff",
      bg_color: "rgba(0,0,0,0.6)",
    };
    const subCustom: OverlayClip = {
      id: "sub_02",
      kind: "custom_canvas",
      timeline_start: 2,
      duration: 2,
      text: "Second cue",
      x: 0.5,
      y: 0.9,
      font_size: 32,
      color: "#ffffff",
      bg_color: "transparent",
      render_code: `fx.wordCaption([{text:"Second",start:0,end:1}], t, dur);`,
    };
    const heroCard: OverlayClip = {
      id: "hero_01",
      kind: "custom_canvas",
      timeline_start: 0,
      duration: 4,
      text: "Hero",
      x: 0.5,
      y: 0.5,
      font_size: 48,
      color: "#ffffff",
      bg_color: "transparent",
      render_code: `fx.chapterCard("01", "Intro", "ACT", t, dur);`,
    };
    const base: Timeline = {
      id: "tl-1",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [makeBaseClip()],
      audio_clips: [],
      overlays: [subNative, subCustom, heroCard],
      markers: [],
    };

    // Removing subtitle overlays + adding replacement subtitles -> NOT a major visual edit
    const proposedSubReplace: Timeline = {
      ...base,
      overlays: [
        heroCard,
        { ...subNative, id: "sub_03", text: "Updated cue 1" },
        { ...subCustom, id: "sub_04", text: "Updated cue 2" },
      ],
    };
    const subDiff = computeTimelineDiff("d1", "retime subtitles", base, proposedSubReplace);
    expect(subDiff.hunks.some((h) => h.kind === "remove_overlay")).toBe(true);
    expect(isMajorVisualEdit(base, subDiff)).toBe(false);

    // Removing the hero overlay + modifying the V1 clip -> IS a major visual edit
    const proposedMajor: Timeline = {
      ...base,
      video_clips: [makeBaseClip({ duration: 6 })],
      overlays: [subNative, subCustom],
    };
    const majorDiff = computeTimelineDiff("d2", "remove hero and extend", base, proposedMajor);
    expect(isMajorVisualEdit(base, majorDiff)).toBe(true);
  });

  it("4. fx.surface() balances ctx.save/restore on throw and paints translucent bg only once via evenodd shadow clip", () => {
    const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
    const easeInOut = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);

    // 4a. Balanced save/restore even if drawContent throws
    const { ctx: throwCtx, log: throwLog } = createMockCanvasContext(1280, 720);
    const fxThrow = createMotionPhysicsPrimitives({
      ctx: throwCtx,
      w: 1280,
      h: 720,
      s: 1,
      clamp,
      lerp,
      easeInOut,
    });
    expect(() =>
      fxThrow.surface(100, 100, 400, 260, { bg: "rgba(20, 24, 34, 0.5)", elevation: 2 }, () => {
        throw new Error("boom");
      })
    ).toThrow("boom");
    expect(throwLog.saves).toBe(throwLog.restores);

    // 4b. Translucent fill with elevation > 0: shadow fills clipped with evenodd, unclipped interior fill painted ONCE
    const { ctx, log } = createMockCanvasContext(1280, 720);
    const fx = createMotionPhysicsPrimitives({
      ctx,
      w: 1280,
      h: 720,
      s: 1,
      clamp,
      lerp,
      easeInOut,
    });
    const translucentBg = "rgba(18, 22, 34, 0.45)";
    fx.surface(120, 80, 420, 280, { bg: translucentBg, elevation: 2 });

    expect(log.saves).toBe(log.restores);
    const evenOddShadowFills = log.fills.filter((f) => f.clippedEvenOdd);
    const unclippedInteriorFills = log.fills.filter((f) => !f.clippedEvenOdd && f.fillStyle === translucentBg);
    expect(evenOddShadowFills.length).toBe(2);
    expect(unclippedInteriorFills.length).toBe(1);
    expect(log.clips.filter((c) => c === "evenodd").length).toBe(2);
  });

  it("5. fx.textBox() aligns 'end' to x + maxWidth and fx.kineticType() scales baseTracking to fit maxWidth", () => {
    const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
    const easeInOut = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);

    // 5a. textBox align: "end"
    const { ctx: tbCtx, log: tbLog } = createMockCanvasContext(1280, 720);
    const fxTb = createMotionPhysicsPrimitives({
      ctx: tbCtx,
      w: 1280,
      h: 720,
      s: 1,
      clamp,
      lerp,
      easeInOut,
    });
    fxTb.textBox("Right Aligned", 100, 120, 500, { align: "end", fontSize: 32 });
    expect(tbLog.fillTexts.length).toBe(1);
    expect(tbLog.fillTexts[0]!.x).toBe(600);
    expect(tbLog.fillTexts[0]!.textAlign).toBe("end");

    // 5b. kineticType scales baseTracking by fitScale when overflowing maxWidth
    const { ctx: ktCtx, log: ktLog } = createMockCanvasContext(1280, 720);
    const fxKt = createMotionPhysicsPrimitives({
      ctx: ktCtx,
      w: 1280,
      h: 720,
      s: 1,
      clamp,
      lerp,
      easeInOut,
    });
    const maxWidth = 300;
    fxKt.kineticType("TRACKEDTITLE", 640, 360, 2.0, {
      fontSize: 100,
      tracking: 40,
      maxWidth,
      effect: "wave",
      align: "center",
    });
    expect(ktLog.fillTexts.length).toBe("TRACKEDTITLE".length);
    const xs = ktLog.fillTexts.map((f) => f.x);
    const span = Math.max(...xs) - Math.min(...xs);
    expect(span).toBeLessThanOrEqual(maxWidth);
  });

  it("6. fx.wordPop() isolates active-pill shadow so active word fillText has zero shadowBlur leak", () => {
    const { ctx, log } = createMockCanvasContext(1280, 720);
    const fx = createMotionEffectsPrimitives({
      ctx,
      w: 1280,
      h: 720,
      s: 1,
      accent: "#38bdf8",
      clamp: (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v)),
      lerp: (a, b, u) => a + (b - a) * u,
      easeOut: (x) => 1 - Math.pow(1 - x, 3),
      easeInOut: (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2),
      easeBack: (x) => x,
      stage: (t, st, dur) => Math.max(0, Math.min(1, (t - st) / dur)),
    });

    fx.wordPop(["HELLO", "WORLD"], 640, 360, 0.1, { accentColor: "rgb(56, 189, 248)" });
    expect(log.fillTexts.length).toBe(2);
    // Active word ("HELLO") must have shadowBlur === 0 when fillText runs
    expect(log.fillTexts[0]!.text).toBe("HELLO");
    expect(log.fillTexts[0]!.shadowBlur).toBe(0);
    expect(log.saves).toBe(log.restores);
  });

  it("7. diffUtils.describeClipChanges detects smooth_slowmo toggles", () => {
    const cOff = makeBaseClip({ smooth_slowmo: false });
    const cOn = makeBaseClip({ smooth_slowmo: true });

    expect(describeClipChanges(cOff, cOn)).toContain("+smooth slow-mo");
    expect(describeClipChanges(cOn, cOff)).toContain("-smooth slow-mo");

    const baseTl: Timeline = {
      id: "tl-s",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [cOff],
      audio_clips: [],
      overlays: [],
      markers: [],
    };
    const nextTl: Timeline = { ...baseTl, video_clips: [cOn] };
    const diff = computeTimelineDiff("d-slowmo", "enable smooth slow-mo", baseTl, nextTl);
    expect(diff.hunks.length).toBe(1);
    expect(diff.hunks[0]!.kind).toBe("modify_clip");
    expect(diff.hunks[0]!.summary).toContain("+smooth slow-mo");
  });

  it("8. agent.ts excludes kind === 'data' assets from StoryPlan, DeterministicCut, and sanitizeProposedTimeline", () => {
    const videoAsset = makeAsset("v01", "video", 1);
    const photoAsset = makeAsset("p01", "photo", 2);
    const dataAsset = makeAsset("d01", "data", 3);
    const audioAsset = makeAsset("a01", "audio", 4);

    const baseTl: Timeline = {
      id: "tl-a",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [],
      audio_clips: [],
      overlays: [],
      markers: [],
    };
    const project: Project = {
      version: 1,
      name: "Data Exclude Test",
      root_dir: "/tmp",
      project_dir: "/tmp/test.vproj",
      assets: [videoAsset, photoAsset, dataAsset, audioAsset],
      branches: { main: baseTl },
      active_branch: "main",
      duel_cards: [],
    };

    const plan = buildDeterministicStoryPlan(project, "make highlight");
    const plannedIds = plan.beats.flatMap((b) => b.suggested_asset_ids);
    expect(plannedIds).toContain("v01");
    expect(plannedIds).toContain("p01");
    expect(plannedIds).not.toContain("d01");

    // Even if a plan manually injects a data asset ID, buildDeterministicCut skips it
    const poisonedPlan = {
      ...plan,
      beats: [
        {
          id: "b1",
          title: "Beat",
          goal: "Test",
          target_duration_sec: 6,
          energy: "medium" as const,
          suggested_asset_ids: ["v01", "d01", "p01"],
        },
      ],
    };
    const { proposed } = buildDeterministicCut(project, poisonedPlan);
    expect(proposed.video_clips.map((c) => c.asset_id)).toEqual(["v01", "p01"]);

    // sanitizeProposedTimeline also filters out data assets from video_clips & alternatives
    const sanitized = sanitizeProposedTimeline(baseTl, project.assets, null, {
      video_clips: [
        { id: "c1", asset_id: "d01", duration: 3, timeline_start: 0 },
        { id: "c2", asset_id: "v01", duration: 3, timeline_start: 0, alternatives: ["d01", "p01"] },
      ],
    });
    expect(sanitized.video_clips.map((c) => c.asset_id)).toEqual(["v01"]);
    expect(sanitized.video_clips[0]!.alternatives).toEqual(["p01"]);
  });

  it("9. travelData omits empty country for unknown cities and overlayZRank ranks fx.ambientField at 0", () => {
    const csv = [
      "Journey #,Date,Status,Mode,From,To,Service,Distance (km)",
      "1,2026-03-01,Verified,Flight,Atlantis,Tokyo,AC1,5000",
      "2,2026-03-05,Verified,Train,Tokyo,El Dorado,Rail,400",
    ].join("\n");
    const cfg = buildTravelGlobeConfigFromCsv(csv);
    expect(cfg.summary.countries).toEqual(["JP"]);
    expect(cfg.summary.countries).not.toContain("");
    expect(cfg.subtitle).toContain("1 countries & territories");

    expect(
      overlayZRank({
        kind: "custom_canvas",
        render_code: `fx.ambientField(t, { style: "mesh" });`,
      })
    ).toBe(0);
    expect(
      overlayZRank({
        kind: "custom_canvas",
        render_code: `fx.chapterCard("01", "Title", "Sub", t, dur);`,
      })
    ).toBe(1);
  });
});
