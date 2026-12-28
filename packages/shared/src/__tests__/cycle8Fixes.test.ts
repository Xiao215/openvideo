import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDeterministicCut, generateStoryPlan } from "../agent";
import { buildDirectorToolDefinitions } from "../agentTools/schemas";
import type { DirectorToolContext } from "../agentTools/types";
import { compileMotionTemplateToCode, MOTION_TEMPLATES } from "../motionTemplates";
import type {
  MediaAsset,
  OpenAiConfig,
  OverlayClip,
  Project,
  StoryPlan,
  Timeline,
} from "../types";
import { createMotionEffectsPrimitives } from "../../../../apps/desktop/src/scene3d/motionEffectsToolkit";
import { createNarrativePrimitives } from "../../../../apps/desktop/src/scene3d/narrativeToolkit";
import { runCustomCanvasOverlay } from "../../../../apps/desktop/src/scene3d/customCanvasRunner";

const CSS_COLOR_RE =
  /^(?:#[0-9a-f]{3}|#[0-9a-f]{4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d+(?:\.\d+)?\s*,\s*\d+(?:\.\d+)?\s*,\s*\d+(?:\.\d+)?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|transparent)$/i;

interface StrictCanvasLog {
  roundRects: Array<{ x: number; y: number; w: number; h: number; r: number | number[] }>;
  arcs: Array<{ x: number; y: number; r: number }>;
  colorStops: Array<{ offset: number; color: string }>;
  texts: Array<{ text: string; x: number; y: number }>;
  fills: number;
  strokes: number;
}

/**
 * Strict Canvas2D mock enforcing browser spec exceptions:
 * - `ctx.roundRect()` throws `RangeError` if any corner radius is negative or non-finite.
 * - `ctx.arc()` throws `IndexSizeError`-style `RangeError` if radius is negative or non-finite.
 * - `CanvasGradient.addColorStop()` throws `SyntaxError` if color string is invalid.
 */
function createStrictMockCanvasContext(width = 1920, height = 1080): {
  ctx: CanvasRenderingContext2D;
  log: StrictCanvasLog;
} {
  const log: StrictCanvasLog = {
    roundRects: [],
    arcs: [],
    colorStops: [],
    texts: [],
    fills: 0,
    strokes: 0,
  };

  const makeGradient = () => ({
    addColorStop: (offset: number, color: string) => {
      if (typeof color !== "string" || !CSS_COLOR_RE.test(color.trim())) {
        throw new SyntaxError(`Invalid CSS color stop: ${String(color)}`);
      }
      log.colorStops.push({ offset, color });
    },
  });

  const ctxObj: Record<string, unknown> = {
    canvas: { width, height },
    fillStyle: "#000000",
    strokeStyle: "#000000",
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    font: "600 24px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    setLineDash: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    bezierCurveTo: () => {},
    quadraticCurveTo: () => {},
    rect: () => {},
    ellipse: () => {},
    clip: () => {},
    fill: () => {
      log.fills++;
    },
    stroke: () => {
      log.strokes++;
    },
    fillRect: () => {},
    strokeRect: () => {},
    drawImage: () => {},
    measureText: (text: string) => ({ width: Array.from(String(text)).length * 14 }),
    fillText: (text: string, x: number, y: number) => {
      log.texts.push({ text: String(text), x, y });
    },
    strokeText: () => {},
    createLinearGradient: () => makeGradient(),
    createRadialGradient: () => makeGradient(),
    arc: (x: number, y: number, r: number) => {
      if (!Number.isFinite(r) || r < 0) {
        throw new RangeError(`IndexSizeError: arc radius must be non-negative, got ${r}`);
      }
      log.arcs.push({ x, y, r });
    },
    roundRect: (x: number, y: number, w: number, h: number, radii: number | number[] = 0) => {
      const list = Array.isArray(radii) ? radii : [radii];
      for (const rad of list) {
        if (!Number.isFinite(rad) || rad < 0) {
          throw new RangeError(`RangeError: roundRect radius must be non-negative, got ${rad}`);
        }
      }
      log.roundRects.push({ x, y, w, h, r: radii });
    },
  };

  return { ctx: ctxObj as unknown as CanvasRenderingContext2D, log };
}

function makeDeps(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const s = Math.min(w, h) / 1080;
  const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  return {
    ctx,
    w,
    h,
    s,
    accent: "#6ea8fe",
    clamp,
    lerp: (a: number, b: number, u: number) => a + (b - a) * u,
    easeOut: (x: number) => 1 - Math.pow(1 - clamp(x), 3),
    easeInOut: (x: number) => {
      const c = clamp(x);
      return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
    },
    easeBack: (x: number) => clamp(x),
    stage: (t: number, st: number, dur: number) => clamp((t - st) / Math.max(0.05, dur)),
  };
}

function makeAsset(
  id: string,
  kind: MediaAsset["kind"],
  opts?: { culled?: boolean; sceneGroup?: number; quality?: number }
): MediaAsset {
  const ext =
    kind === "data"
      ? "csv"
      : kind === "audio"
        ? "mp3"
        : kind === "photo"
          ? "jpg"
          : kind === "scene_3d"
            ? "scene3d.json"
            : "mp4";
  return {
    id,
    path: `/tmp/${id}.${ext}`,
    filename: `${id}.${ext}`,
    kind,
    width: kind === "data" || kind === "audio" ? 0 : 1920,
    height: kind === "data" || kind === "audio" ? 0 : 1080,
    duration_sec: kind === "data" || kind === "photo" ? 0 : 12,
    fps: kind === "video" || kind === "scene_3d" ? 30 : 0,
    has_audio: kind === "audio" || kind === "video",
    proxy_path: "",
    thumb_path: "",
    signals: {
      sharpness: 86,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.5,
      quality_score: opts?.quality ?? 88,
      orientation: "landscape",
      scene_group: opts?.sceneGroup ?? 1,
      culled: opts?.culled ?? false,
      dominant_hex: "#223344",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      tags: [],
    },
  };
}

function makeProject(assets: MediaAsset[]): Project {
  const tl: Timeline = {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    markers: [],
  };
  return {
    version: 1,
    name: "Cycle 8 Test Project",
    root_dir: "/tmp",
    project_dir: "/tmp/c8.vproj",
    assets,
    branches: { main: tl },
    active_branch: "main",
    duel_cards: [],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Cycle 8 Track 3 — AI & Motion Graphics Hardening", () => {
  describe("1. photoStack clamps small/normalized cardW/cardH, guards arc radius, and sanitizes item.bg", () => {
    it("omits tiny/normalized cardW (<100), cardH (<120), and spread (<40) in compileMotionTemplateToCode", () => {
      const normalized = compileMotionTemplateToCode("photo_stack", {
        cards: [{ title: "A" }, { title: "B" }],
        cardW: 0.35,
        cardH: 0.45,
        spread: 0.25,
      });
      expect(normalized).not.toContain('"cardW"');
      expect(normalized).not.toContain('"cardH"');
      expect(normalized).not.toContain('"spread"');

      const belowMin = compileMotionTemplateToCode("photo_stack", {
        cards: [{ title: "A" }],
        cardW: 99,
        cardH: 119,
        spread: 39,
      });
      expect(belowMin).not.toContain('"cardW"');
      expect(belowMin).not.toContain('"cardH"');
      expect(belowMin).not.toContain('"spread"');

      const valid = compileMotionTemplateToCode("photo_stack", {
        cards: [{ title: "A" }],
        cardW: 100,
        cardH: 120,
        spread: 40,
      });
      expect(valid).toContain('"cardW":100');
      expect(valid).toContain('"cardH":120');
      expect(valid).toContain('"spread":40');
    });

    it("never throws DOMException/RangeError/SyntaxError on tiny cardW/cardH, tiny canvas, or malformed bg", () => {
      const { ctx, log } = createStrictMockCanvasContext(1920, 1080);
      const fx = createMotionEffectsPrimitives(makeDeps(ctx, 1920, 1080));

      expect(() =>
        fx.photoStack(
          [
            { title: "One", caption: "First", bg: "not-a-color" },
            { title: "Two", caption: "Second", bg: "rgb(bad, 0, 0)" },
          ],
          960,
          540,
          1,
          { cardW: 0.2, cardH: 0.25, spread: 0.1 }
        )
      ).not.toThrow();

      // Card outer rect must be clamped to >= 100*s x >= 120*s (s = 1 at 1920x1080)
      expect(log.roundRects.length).toBe(2);
      for (const rr of log.roundRects) {
        expect(rr.w).toBeGreaterThanOrEqual(100);
        expect(rr.h).toBeGreaterThanOrEqual(120);
      }
      // Every gradient stop 0 is sanitized via withAlpha -> valid rgba(...)
      const stop0s = log.colorStops.filter((st) => st.offset === 0);
      expect(stop0s.length).toBe(2);
      for (const st of stop0s) {
        expect(st.color).toMatch(/^rgba\(\d+, \d+, \d+, 1\)$/);
      }

      // On an ultra-tiny canvas where markR <= 1, ctx.arc must be skipped cleanly
      const tiny = createStrictMockCanvasContext(12, 12);
      const tinyFx = createMotionEffectsPrimitives(makeDeps(tiny.ctx, 12, 12));
      expect(() =>
        tinyFx.photoStack([{ title: "Mini", bg: "###broken" }], 6, 6, 1, {
          cardW: -50,
          cardH: -100,
        })
      ).not.toThrow();
      expect(tiny.log.arcs.length).toBe(0);
    });
  });

  describe("2. rrect, drawRoundedRectPath, flowDiagram, and bentoGrid prevent negative radii and degenerate geometry", () => {
    it("flowDiagram caps arrowGap and keeps boxH >= 24*s (portrait) and boxW >= 40*s (landscape) under extreme node counts", () => {
      const nodes = Array.from({ length: 12 }, (_, i) => ({
        title: `Step ${i + 1}`,
        subtitle: "Detail",
        badge: String(i + 1),
      }));

      // Compact portrait band (ch = 200 for 12 nodes on 1080x1920, s = 1)
      const portrait = createStrictMockCanvasContext(1080, 1920);
      const pFx = createNarrativePrimitives(makeDeps(portrait.ctx, 1080, 1920));
      expect(() =>
        pFx.flowDiagram(nodes, 40, 200, 1000, 180, 1, { theme: "dark" })
      ).not.toThrow();

      // Main card rects (every node emits fill + stroke with h >= 24)
      const portraitCards = portrait.log.roundRects.filter((r) => r.w === 1000 && r.h > 6);
      expect(portraitCards.length).toBeGreaterThan(0);
      for (const card of portraitCards) {
        expect(card.h).toBeGreaterThanOrEqual(24);
      }

      // Compact landscape band (cw = 360 for 12 nodes on 1920x1080, s = 1)
      const landscape = createStrictMockCanvasContext(1920, 1080);
      const lFx = createNarrativePrimitives(makeDeps(landscape.ctx, 1920, 1080));
      expect(() =>
        lFx.flowDiagram(nodes, 40, 200, 360, 220, 1, { theme: "paper" })
      ).not.toThrow();

      const landscapeCards = landscape.log.roundRects.filter((r) => r.h > 44);
      expect(landscapeCards.length).toBeGreaterThan(0);
      for (const card of landscapeCards) {
        expect(card.w).toBeGreaterThanOrEqual(40);
      }
    });

    it("rrect and drawRoundedRectPath return early on w <= 0 or h <= 0 without throwing", () => {
      // Narrative pictogramCard with negative width/height exercises rrect guard
      const nar = createStrictMockCanvasContext(1920, 1080);
      const nFx = createNarrativePrimitives(makeDeps(nar.ctx, 1920, 1080));
      expect(() =>
        nFx.pictogramCard(
          0,
          0,
          -40,
          -20,
          { title: "Compact", valueText: "0" },
          1,
          { theme: "dark" }
        )
      ).not.toThrow();

      // Motion effects mapRoute with zero/negative dimensions exercises drawRoundedRectPath guard
      const mot = createStrictMockCanvasContext(1920, 1080);
      const mFx = createMotionEffectsPrimitives(makeDeps(mot.ctx, 1920, 1080));
      expect(() =>
        mFx.mapRoute(
          [
            { x: 0.2, y: 0.2, label: "A" },
            { x: 0.8, y: 0.8, label: "B" },
          ],
          0,
          0,
          0,
          -50,
          1
        )
      ).not.toThrow();
    });

    it("bento_grid and fx.bentoGrid clamp cols to [1, 6] and cellW >= 20*s, cellH >= 24*s", () => {
      // motionTemplates clamping
      const zeroCols = compileMotionTemplateToCode("bento_grid", {
        cols: 0,
        cards: [{ title: "One" }, { title: "Two" }],
      });
      expect(zeroCols).toContain('"cols":2');

      const negCols = compileMotionTemplateToCode("bento_grid", {
        cols: -4,
        cards: [{ title: "One" }, { title: "Two" }, { title: "Three" }, { title: "Four" }],
      });
      expect(negCols).toContain('"cols":2');

      const hugeCols = compileMotionTemplateToCode("bento_grid", {
        cols: 15,
        cards: [{ title: "One" }, { title: "Two" }],
      });
      expect(hugeCols).toContain('"cols":6');

      // Direct fx.bentoGrid call with degenerate cols and tiny box
      const cards = Array.from({ length: 18 }, (_, i) => ({
        title: `Card ${i + 1}`,
        metric: `${i + 1}x`,
        badge: "PRO",
        highlight: i === 0,
      }));
      const { ctx, log } = createStrictMockCanvasContext(1920, 1080);
      const fx = createMotionEffectsPrimitives(makeDeps(ctx, 1920, 1080));

      expect(() => fx.bentoGrid(10, 10, 40, 60, cards, 1, { cols: 0 })).not.toThrow();
      expect(() => fx.bentoGrid(10, 10, 40, 60, cards, 1, { cols: 99 })).not.toThrow();
      expect(() => fx.bentoGrid(10, 10, 40, 60, cards, 1, { cols: -5 })).not.toThrow();

      // Card shells (r === 20 or clamped <= 20) must have w >= 20 and h >= 24
      expect(log.roundRects.length).toBeGreaterThan(0);
      for (const rr of log.roundRects) {
        expect(rr.w).toBeGreaterThanOrEqual(20);
        expect(rr.h).toBeGreaterThanOrEqual(24);
      }
    });
  });

  describe("3. dataChart renders bars from series + labels in default bar mode and sanitizes gradient color stops", () => {
    it("draws bars and #N fallback labels when series + shorter labels are passed without items", () => {
      const { ctx, log } = createStrictMockCanvasContext(1920, 1080);
      const ov: OverlayClip = {
        id: "ov-chart-series-bar",
        kind: "custom_canvas",
        timeline_start: 0,
        duration: 4,
        text: "Bar Chart",
        x: 0.5,
        y: 0.5,
        font_size: 32,
        color: "#ffffff",
        bg_color: "transparent",
        render_code: `fx.dataChart(100, 100, 1200, 600, {
          title: "Quarterly Output",
          labels: ["Q1", "Q2"],
          series: [{ name: "Units", color: "#38bdf8", values: [15, 32, 48, 24] }],
          progress: 1
        });`,
      };

      const ok = runCustomCanvasOverlay(ctx, ov, 1920, 1080, 3.5);
      expect(ok).toBe(true);

      // 2 card roundRects (fill + stroke) + 4 bar roundRects
      expect(log.roundRects.length).toBe(6);

      const drawnTexts = log.texts.map((t) => t.text);
      expect(drawnTexts).toContain("Q1");
      expect(drawnTexts).toContain("Q2");
      expect(drawnTexts).toContain("#3");
      expect(drawnTexts).toContain("#4");
      expect(drawnTexts).toContain("15");
      expect(drawnTexts).toContain("32");
      expect(drawnTexts).toContain("48");
      expect(drawnTexts).toContain("24");
    });

    it("sanitizes malformed barColor / item.color / series color stops so addColorStop never throws SyntaxError", () => {
      const { ctx, log } = createStrictMockCanvasContext(1920, 1080);
      const ov: OverlayClip = {
        id: "ov-chart-bad-color",
        kind: "custom_canvas",
        timeline_start: 0,
        duration: 4,
        text: "Bad Color Chart",
        x: 0.5,
        y: 0.5,
        font_size: 32,
        color: "#ffffff",
        bg_color: "transparent",
        render_code: `fx.dataChart(100, 100, 1200, 600, {
          barColor: "not-a-valid-color",
          items: [
            { label: "A", value: 40, color: "hsl(broken)" },
            { label: "B", value: 80 }
          ],
          progress: 1
        });`,
      };

      const ok = runCustomCanvasOverlay(ctx, ov, 1920, 1080, 3.5);
      expect(ok).toBe(true);
      expect(log.colorStops.length).toBe(4);
      for (const st of log.colorStops) {
        expect(st.color).toMatch(/^rgba\(\d+, \d+, \d+, (?:0|1|0?\.\d+)\)$/);
      }
    });
  });

  describe("4. generateStoryPlan & buildDeterministicCut enforce visual vs audio asset kinds", () => {
    const cfg: OpenAiConfig = {
      baseUrl: "https://api.example.com/v1",
      apiKey: "test-key",
      model: "test-model",
    };

    it("generateStoryPlan strips non-visual/culled IDs from suggested_asset_ids and non-audio/culled IDs from music_asset_id", async () => {
      const v01 = makeAsset("v01", "video", { sceneGroup: 1 });
      const p01 = makeAsset("p01", "photo", { sceneGroup: 2 });
      const g01 = makeAsset("g01", "scene_3d", { sceneGroup: 3 });
      const vCulled = makeAsset("v_culled", "video", { culled: true, sceneGroup: 4 });
      const d01 = makeAsset("d01", "data", { sceneGroup: 5 });
      const a01 = makeAsset("a01", "audio", { sceneGroup: 6 });
      const aCulled = makeAsset("a_culled", "audio", { culled: true, sceneGroup: 7 });

      const project = makeProject([v01, p01, g01, vCulled, d01, a01, aCulled]);

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: "Clean Plan",
                    logline: "Test asset kind filtering",
                    target_duration_sec: 12,
                    aspect_ratio: "16:9",
                    music_asset_id: "v01", // invalid: video asset!
                    beats: [
                      {
                        id: "b1",
                        title: "Opening",
                        goal: "Hook",
                        target_duration_sec: 6,
                        energy: "high",
                        suggested_asset_ids: ["v01", "a01", "d01", "v_culled", "p01", "g01"],
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        })
      );

      const plan = await generateStoryPlan(cfg, project, "Make an energetic cut");
      expect(plan.beats[0]!.suggested_asset_ids).toEqual(["v01", "p01", "g01"]);
      expect(plan.music_asset_id).toBe("a01");

      // Also verify culled audio ID is rejected and falls back to non-culled a01
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: "Culled Audio Guard",
                    logline: "Rejects culled audio",
                    target_duration_sec: 8,
                    aspect_ratio: "16:9",
                    music_asset_id: "a_culled",
                    beats: [
                      {
                        id: "b1",
                        title: "Act 1",
                        goal: "Show footage",
                        target_duration_sec: 6,
                        energy: "medium",
                        suggested_asset_ids: ["v01"],
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        })
      );
      const plan2 = await generateStoryPlan(cfg, project, "Another cut");
      expect(plan2.music_asset_id).toBe("a01");
    });

    it("buildDeterministicCut ignores non-audio music_asset_id and falls back to real audio or empty track", () => {
      const v01 = makeAsset("v01", "video", { sceneGroup: 1 });
      const d01 = makeAsset("d01", "data", { sceneGroup: 2 });
      const a01 = makeAsset("a01", "audio", { sceneGroup: 3 });
      const a02 = makeAsset("a02", "audio", { sceneGroup: 4 });

      const planWithVideoAsMusic: StoryPlan = {
        title: "Guard Test",
        logline: "Ensure music_asset_id must be audio",
        skill: "custom",
        target_duration_sec: 6,
        aspect_ratio: "16:9",
        music_asset_id: "v01",
        beats: [
          {
            id: "b1",
            title: "Beat 1",
            goal: "Play video",
            target_duration_sec: 4,
            energy: "medium",
            suggested_asset_ids: ["v01", "d01", "a01"],
          },
        ],
      };

      // With audio assets present -> falls back to a01
      const projectWithAudio = makeProject([v01, d01, a01, a02]);
      const cut1 = buildDeterministicCut(projectWithAudio, planWithVideoAsMusic);
      expect(cut1.proposed.video_clips.map((c) => c.asset_id)).toEqual(["v01"]);
      expect(cut1.proposed.audio_clips.length).toBe(1);
      expect(cut1.proposed.audio_clips[0]!.asset_id).toBe("a01");

      // Without audio assets -> never places v01/d01 on audio track
      const projectNoAudio = makeProject([v01, d01]);
      const cut2 = buildDeterministicCut(projectNoAudio, {
        ...planWithVideoAsMusic,
        music_asset_id: "d01",
      });
      expect(cut2.proposed.audio_clips).toEqual([]);

      // Explicit valid audio asset a02 is preserved
      const cut3 = buildDeterministicCut(projectWithAudio, {
        ...planWithVideoAsMusic,
        music_asset_id: "a02",
      });
      expect(cut3.proposed.audio_clips[0]!.asset_id).toBe("a02");
    });
  });

  describe("5. add_or_update_motion_template schema stays synchronized with motionTemplates.ts", () => {
    it("documents theme?, accentColor?, showDots?, and cardW?/cardH?/spread? accurately", () => {
      const project = makeProject([makeAsset("v01", "video")]);
      const ctx: DirectorToolContext = {
        project,
        timeline: project.branches.main!,
        allowDialogue: false,
        sourcedResources: [],
        pendingVisualFrames: [],
        toolLog: [],
      };
      const tools = buildDirectorToolDefinitions(ctx);
      const tplTool = tools.find((t) => t.function.name === "add_or_update_motion_template");
      expect(tplTool).toBeDefined();

      const propsParam = (
        tplTool!.function.parameters as {
          properties: { props: { description: string } };
        }
      ).properties.props;
      const desc = propsParam.description;

      const extractSpec = (templateId: string) => {
        const m = desc.match(new RegExp(`${templateId}=\\{([^;]+)\\}`));
        expect(m, `Missing schema spec for ${templateId}`).not.toBeNull();
        return m![1]!;
      };

      const chapterSpec = extractSpec("chapter_card");
      expect(chapterSpec).toContain("theme?");
      expect(chapterSpec).toContain("accentColor?");
      for (const k of Object.keys(MOTION_TEMPLATES.chapter_card.defaultProps)) {
        expect(chapterSpec).toContain(k);
      }

      const comparisonSpec = extractSpec("comparison_bars");
      expect(comparisonSpec).toContain("theme?");
      expect(comparisonSpec).toContain("accentColor?");
      for (const k of Object.keys(MOTION_TEMPLATES.comparison_bars.defaultProps)) {
        expect(comparisonSpec).toContain(k);
      }

      const flowSpec = extractSpec("process_flow");
      expect(flowSpec).toContain("theme?");
      expect(flowSpec).toContain("accentColor?");
      expect(flowSpec).toContain("showDots?");
      for (const k of Object.keys(MOTION_TEMPLATES.process_flow.defaultProps)) {
        expect(flowSpec).toContain(k);
      }

      const stackSpec = extractSpec("photo_stack");
      expect(stackSpec).toContain("showTape?");
      expect(stackSpec).toContain("cardW?");
      expect(stackSpec).toContain("cardH?");
      expect(stackSpec).toContain("spread?");
    });
  });
});
