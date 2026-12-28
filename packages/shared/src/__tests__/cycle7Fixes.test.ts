import { describe, expect, it } from "vitest";
import {
  buildDeterministicCut,
  buildDeterministicStoryPlan,
  sanitizeDuelCards,
  sanitizeProposedTimeline,
} from "../agent";
import {
  computeTimelineDiff,
  describeClipChanges,
  materializeDiff,
  resolveAllHunks,
} from "../diffUtils";
import type {
  DuelCard,
  MediaAsset,
  OverlayClip,
  Project,
  Timeline,
  VideoClip,
} from "../types";
import { renderOverlayOnCanvas } from "../../../../apps/desktop/src/scene3d/renderOverlayOnCanvas";

function makeAsset(
  id: string,
  kind: MediaAsset["kind"],
  sceneGroup = 1,
  qualityScore = 88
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
    duration_sec: kind === "data" || kind === "photo" ? 0 : 10,
    fps: kind === "video" || kind === "scene_3d" ? 30 : 0,
    has_audio: kind === "audio" || kind === "video",
    proxy_path: "",
    thumb_path: "",
    signals: {
      sharpness: 85,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.5,
      quality_score: qualityScore,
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
      end_scale: 1.08,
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
    label: "Hero Shot",
    alternatives: [],
    ...overrides,
  };
}

function makeBaseTimeline(videoClips: VideoClip[] = []): Timeline {
  return {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: videoClips,
    audio_clips: [],
    overlays: [],
    markers: [],
  };
}

interface MockCanvasLog {
  saves: number;
  restores: number;
  clips: Array<string | undefined>;
  fills: Array<{
    fillStyle: unknown;
    clippedEvenOdd: boolean;
    shadowBlur: number;
    shadowColor: string;
  }>;
}

function createMockCanvasContext(
  width = 1280,
  height = 720,
  opts?: { throwOnShadowFill?: boolean }
): { ctx: CanvasRenderingContext2D; log: MockCanvasLog } {
  const log: MockCanvasLog = {
    saves: 0,
    restores: 0,
    clips: [],
    fills: [],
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
    font: "600 28px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    lineWidth: 1,
    clippedEvenOdd: false,
  };
  const stack: StateFrame[] = [];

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
    rect: () => {},
    roundRect: () => {},
    clip: (fillRule?: string) => {
      log.clips.push(fillRule);
      if (fillRule === "evenodd") state.clippedEvenOdd = true;
    },
    fill: () => {
      if (opts?.throwOnShadowFill && state.shadowBlur > 0) {
        throw new Error("simulated shadow fill error");
      }
      log.fills.push({
        fillStyle: state.fillStyle,
        clippedEvenOdd: state.clippedEvenOdd,
        shadowBlur: state.shadowBlur,
        shadowColor: state.shadowColor,
      });
    },
    stroke: () => {},
    fillRect: () => {},
    translate: () => {},
    scale: () => {},
    measureText: (text: string) => ({ width: Array.from(text).length * 16 }),
    fillText: () => {},
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };

  return { ctx: ctxObj as unknown as CanvasRenderingContext2D, log };
}

describe("Cycle 7 AI & Motion Graphics Bug Fixes", () => {
  describe("1. agent.ts preserves scene_3d assets while excluding audio and data everywhere", () => {
    const videoAsset = makeAsset("v01", "video", 1, 90);
    const photoAsset = makeAsset("p01", "photo", 2, 86);
    const globeAsset = makeAsset("g01", "scene_3d", 3, 94);
    const globeAltAsset = makeAsset("g02", "scene_3d", 3, 82);
    const dataAsset = makeAsset("d01", "data", 3, 99);
    const audioAsset = makeAsset("a01", "audio", 4, 99);

    const assets = [videoAsset, photoAsset, globeAsset, globeAltAsset, dataAsset, audioAsset];

    it("preserves scene_3d and excludes data/audio in buildDeterministicStoryPlan and buildDeterministicCut", () => {
      const baseTl = makeBaseTimeline();
      const project: Project = {
        version: 1,
        name: "Travel Globe Cut",
        root_dir: "/tmp",
        project_dir: "/tmp/travel.vproj",
        assets,
        branches: { main: baseTl },
        active_branch: "main",
        duel_cards: [],
      };

      const plan = buildDeterministicStoryPlan(project, "build globe travel montage");
      const plannedIds = plan.beats.flatMap((b) => b.suggested_asset_ids);
      expect(plannedIds).toContain("g01");
      expect(plannedIds).toContain("v01");
      expect(plannedIds).toContain("p01");
      expect(plannedIds).not.toContain("d01");
      expect(plannedIds).not.toContain("a01");

      // Even if a plan explicitly injects data & audio alongside scene_3d,
      // buildDeterministicCut keeps scene_3d (and its scene_3d sibling alternative)
      // while skipping data & audio everywhere.
      const mixedPlan = {
        ...plan,
        beats: [
          {
            id: "b1",
            title: "Globe & Footage",
            goal: "Mix 3D globe with real shots",
            target_duration_sec: 9,
            energy: "medium" as const,
            suggested_asset_ids: ["g01", "d01", "a01", "v01", "p01"],
          },
        ],
      };

      const { proposed, duelCards } = buildDeterministicCut(project, mixedPlan);
      expect(proposed.video_clips.map((c) => c.asset_id)).toEqual(["g01", "v01", "p01"]);

      const globeClip = proposed.video_clips.find((c) => c.asset_id === "g01");
      expect(globeClip).toBeDefined();
      expect(globeClip!.alternatives).toEqual(["g02"]);
      expect(globeClip!.alternatives).not.toContain("d01");

      // Duel card generated for scene group 3 pairs g01 vs g02 (never d01)
      expect(duelCards.length).toBe(1);
      expect(duelCards[0]!.option_a.asset_id).toBe("g01");
      expect(duelCards[0]!.option_b.asset_id).toBe("g02");
    });

    it("preserves scene_3d and excludes data/audio in sanitizeProposedTimeline", () => {
      const baseTl = makeBaseTimeline();
      const sanitized = sanitizeProposedTimeline(baseTl, assets, null, {
        video_clips: [
          {
            id: "c01",
            asset_id: "g01",
            duration: 5,
            timeline_start: 0,
            alternatives: ["g02", "d01", "a01"],
          },
          { id: "c02", asset_id: "d01", duration: 3, timeline_start: 5 },
          { id: "c03", asset_id: "a01", duration: 3, timeline_start: 8 },
          {
            id: "c04",
            asset_id: "v01",
            duration: 3,
            timeline_start: 5,
            alternatives: ["g01", "d01"],
          },
        ],
      });

      expect(sanitized.video_clips.map((c) => c.asset_id)).toEqual(["g01", "v01"]);
      expect(sanitized.video_clips[0]!.alternatives).toEqual(["g02"]);
      expect(sanitized.video_clips[1]!.alternatives).toEqual(["g01"]);
    });

    it("preserves scene_3d and excludes data/audio in sanitizeDuelCards", () => {
      const timeline = makeBaseTimeline([
        makeBaseClip({ id: "c01", asset_id: "g01" }),
        makeBaseClip({ id: "c02", asset_id: "v01", timeline_start: 4 }),
      ]);

      const cards: DuelCard[] = [
        {
          id: "duel-scene3d",
          title: "Globe vs Alternate Globe",
          reason: "Compare two 3D globe angles",
          clip_id: "c01",
          option_a: { asset_id: "g01", label: "Globe A", note: "Primary" },
          option_b: { asset_id: "g02", label: "Globe B", note: "Alt" },
          resolved: null,
        },
        {
          id: "duel-scene3d-vs-video",
          title: "Globe vs Video",
          reason: "Compare 3D globe and live shot",
          clip_id: "c01",
          option_a: { asset_id: "g01", label: "Globe", note: "3D" },
          option_b: { asset_id: "v01", label: "Video", note: "Live" },
          resolved: null,
        },
        {
          id: "duel-with-data",
          title: "Invalid CSV option",
          reason: "Should be dropped because d01 is data",
          clip_id: "c02",
          option_a: { asset_id: "v01", label: "Video", note: "Live" },
          option_b: { asset_id: "d01", label: "CSV", note: "Data" },
          resolved: null,
        },
        {
          id: "duel-with-audio",
          title: "Invalid Audio option",
          reason: "Should be dropped because a01 is audio",
          clip_id: "c02",
          option_a: { asset_id: "v01", label: "Video", note: "Live" },
          option_b: { asset_id: "a01", label: "Music", note: "Audio" },
          resolved: null,
        },
      ];

      const cleaned = sanitizeDuelCards(cards, timeline, assets);
      expect(cleaned.map((c) => c.id)).toEqual(["duel-scene3d", "duel-scene3d-vs-video"]);
    });
  });

  describe("2. diffUtils.ts detects easing-only motion edits", () => {
    it("produces a non-empty computeTimelineDiff hunk for ease_in_out -> expo_out and applies cleanly", () => {
      const oldClip = makeBaseClip({
        motion: {
          start_scale: 1,
          end_scale: 1.1,
          start_x: 0.5,
          start_y: 0.5,
          end_x: 0.5,
          end_y: 0.5,
          easing: "ease_in_out",
        },
      });
      const nextClip = makeBaseClip({
        motion: {
          ...oldClip.motion,
          easing: "expo_out",
        },
      });

      const changes = describeClipChanges(oldClip, nextClip);
      expect(changes.length).toBe(1);
      expect(changes[0]).toContain("easing");
      expect(changes[0]).toContain("expo out");

      // Also verify combined scale + easing change reports both
      const bothChangedClip = makeBaseClip({
        motion: {
          ...oldClip.motion,
          end_scale: 1.25,
          easing: "back_out",
        },
      });
      const combinedChanges = describeClipChanges(oldClip, bothChangedClip);
      expect(combinedChanges.length).toBe(1);
      expect(combinedChanges[0]).toContain("1.00×→1.25×");
      expect(combinedChanges[0]).toContain("back out");

      const baseTl = makeBaseTimeline([oldClip]);
      const proposedTl = makeBaseTimeline([nextClip]);
      const diff = computeTimelineDiff("diff-easing", "snappier easing", baseTl, proposedTl);

      expect(diff.hunks.length).toBe(1);
      expect(diff.hunks[0]!.kind).toBe("modify_clip");
      expect(diff.hunks[0]!.summary).toContain("easing");
      expect(diff.hunks[0]!.summary).toContain("expo out");

      const accepted = resolveAllHunks(diff, "accepted");
      const applied = materializeDiff(baseTl, accepted, false);
      expect(applied.video_clips[0]!.motion.easing).toBe("expo_out");
      expect(applied.video_clips[0]!.motion.end_scale).toBe(1.1);
    });
  });

  describe("3. renderOverlayOnCanvas drawElevatedCard prevents 2× alpha compounding on translucent bg", () => {
    const translucentBg = "rgba(10, 12, 18, 0.52)";

    const cardKinds: Array<{ kind: OverlayClip["kind"]; text: string }> = [
      { kind: "subtitle", text: "Clean translucent subtitle pill" },
      { kind: "lower_third", text: "Speaker Name" },
      { kind: "callout", text: "Key Detail" },
      { kind: "route_progress", text: "Tokyo -> Kyoto -> Osaka" },
      { kind: "stat_counter", text: "4200 km" },
    ];

    for (const { kind, text } of cardKinds) {
      it(`clips ambient + contact shadows with evenodd and paints interior bg once for ${kind}`, () => {
        const { ctx, log } = createMockCanvasContext(1280, 720);
        const ov: OverlayClip = {
          id: `ov-${kind}`,
          kind,
          timeline_start: 0,
          duration: 4,
          text,
          subtext: kind === "lower_third" ? "Director" : null,
          x: 0.5,
          y: 0.8,
          font_size: 28,
          color: "#ffffff",
          bg_color: translucentBg,
          accent_color: "#6c8cff",
        };

        renderOverlayOnCanvas(ctx, ov, 1280, 720, 1.5, 1.5);

        expect(log.saves).toBe(log.restores);
        const bgFills = log.fills.filter((f) => f.fillStyle === translucentBg);
        const expectedBg = kind === "route_progress" ? "rgba(12, 15, 24, 0.86)" : translucentBg;
        const targetFills = log.fills.filter((f) => f.fillStyle === expectedBg);
        const evenOddShadowFills = targetFills.filter((f) => f.clippedEvenOdd && f.shadowBlur > 0);
        const unclippedInteriorFills = targetFills.filter(
          (f) => !f.clippedEvenOdd && f.shadowBlur === 0
        );

        expect(evenOddShadowFills.length).toBe(2);
        expect(unclippedInteriorFills.length).toBe(1);
        expect(log.clips.filter((c) => c === "evenodd").length).toBe(2);
        if (kind !== "route_progress") {
          expect(bgFills.length).toBe(3);
        }
      });
    }

    it("restores canvas state cleanly via try...finally if a shadow pass throws", () => {
      const { ctx, log } = createMockCanvasContext(1280, 720, { throwOnShadowFill: true });
      const ov: OverlayClip = {
        id: "ov-throw",
        kind: "subtitle",
        timeline_start: 0,
        duration: 4,
        text: "Error resilience",
        x: 0.5,
        y: 0.85,
        font_size: 28,
        color: "#ffffff",
        bg_color: translucentBg,
      };

      expect(() => renderOverlayOnCanvas(ctx, ov, 1280, 720, 1.0, 1.0)).toThrow(
        "simulated shadow fill error"
      );
      // Note: renderOverlayOnCanvas itself has an outer ctx.save() before drawElevatedCard,
      // while drawElevatedCard's own inner save() is guaranteed restored by try...finally.
      expect(log.saves - log.restores).toBe(1);
    });
  });
});
