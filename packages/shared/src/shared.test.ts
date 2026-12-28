import { afterEach, describe, expect, it, vi } from "vitest";
import {
  alignScriptToSpeechSegments,
  applySpatialPinZoom,
  auditAudioMix,
  auditCustomCanvasCode,
  autoColorMatchTimeline,
  autoMatchBRollCutaways,
  buildCreditsTextBlock,
  buildDirectorToolDefinitions,
  buildSceneCaptionAlignmentSummary,
  critiqueRenderedFrames,
  syncTimelineAndSubtitlesToVoiceover,
  buildDeterministicCut,
  buildDeterministicStoryPlan,
  buildRefinementInstruction,
  buildTimelineTranscript,
  buildTravelGlobeConfigFromCsv,
  chatCompletionText,
  commitDiffToProject,
  computeTimelineDiff,
  createEmptySessionMemory,
  createTimelineBranch,
  deleteTranscriptRange,
  detachAudioFromClip,
  detectMusicDrops,
  duplicateClipInTimeline,
  extractFirstJsonObject,
  filterChatModels,
  findHighlightMoments,
  forkHighlightBranch,
  formatAssetAttribution,
  formatSessionMemoryForPrompt,
  generateSourceCreditOverlays,
  generateWordCaptions,
  getActiveConversationHistory,
  materializeDiff,
  mergeSessionMemoryDeterministic,
  needsResourceScout,
  normalizeBaseUrl,
  parseRelaxedJson,
  parseTimeRangeHint,
  pickInspectionTimestamps,
  polishPacingWithDropsAndJLCuts,
  recommendSkill,
  removeFillerWordsFromTimeline,
  repackV1Timeline,
  resolveActiveModelName,
  resolveAllHunks,
  resolveAudioTrackLanes,
  selectMessagesForCompaction,
  subscribeObservedModel,
  setHunkStatus,
  shouldUseStoryPlanFlow,
  smartAutoReframeTimeline,
  snapTimelineToBeats,
  splitClipAtTime,
  stripThinkTags,
  summarizeMediaForPrompt,
  swapClipAlternative,
  tightenSpeechTimeline,
  timelineDuration,
  wantsResourcePicker,
  type MediaAsset,
  type Project,
  type Timeline,
} from "./index";
import { capToolResultContent } from "./directorLoop";

function makeAsset(id: string, scene: number, quality: number): MediaAsset {
  return {
    id,
    path: `/tmp/${id}.jpg`,
    filename: `${id}.HEIC`,
    kind: "photo",
    width: 1920,
    height: 1080,
    duration_sec: 3,
    fps: 30,
    has_audio: false,
    proxy_path: `/tmp/proxies/${id}.jpg`,
    thumb_path: `/tmp/thumbs/${id}.jpg`,
    signals: {
      sharpness: quality,
      brightness: 0.5,
      contrast: 0.4,
      saturation: 0.4,
      quality_score: quality,
      orientation: "landscape",
      scene_group: scene,
      culled: false,
      dominant_hex: "#445566",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      tags: [],
    },
  };
}

function makeProject(): Project {
  return {
    version: 1,
    name: "Sample Project",
    root_dir: "/tmp",
    project_dir: "/tmp/.vproj",
    assets: [
      makeAsset("p01", 1, 88),
      makeAsset("p02", 1, 84),
      makeAsset("p03", 2, 92),
      makeAsset("p04", 3, 79),
      makeAsset("p05", 4, 90),
      {
        id: "a01",
        path: "/tmp/lofi.mp3",
        filename: "lofi.mp3",
        kind: "audio",
        width: 0,
        height: 0,
        duration_sec: 90,
        fps: 0,
        has_audio: true,
        proxy_path: "/tmp/lofi.mp3",
        thumb_path: "",
        signals: {
          sharpness: 0,
          brightness: 0,
          contrast: 0,
          saturation: 0,
          quality_score: 0,
          orientation: "landscape",
          scene_group: 0,
          culled: false,
          dominant_hex: "#000000",
          beats: [0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0],
          bpm: 120,
          energy_curve: [0.3, 0.5, 0.8, 0.9, 0.6],
          speech_segments: [],
          tags: [],
        },
      },
    ],
    branches: {
      main: {
        id: "tl-main",
        name: "main",
        width: 1920,
        height: 1080,
        fps: 30,
        video_clips: [],
        audio_clips: [],
        overlays: [],
        markers: [],
      },
    },
    active_branch: "main",
    duel_cards: [],
  };
}

describe("openaiClient helpers", () => {
  it("normalizes OpenAI-compatible base URLs cleanly", () => {
    expect(normalizeBaseUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787/v1");
    expect(normalizeBaseUrl("http://127.0.0.1:8787/v1/")).toBe("http://127.0.0.1:8787/v1");
    expect(normalizeBaseUrl("https://api.openai.com/v1/chat/completions")).toBe(
      "https://api.openai.com/v1"
    );
    expect(normalizeBaseUrl("https://api.openai.com/v1/models")).toBe(
      "https://api.openai.com/v1"
    );
    expect(normalizeBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai/")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai"
    );
    expect(normalizeBaseUrl("https://open.bigmodel.cn/api/paas/v4")).toBe(
      "https://open.bigmodel.cn/api/paas/v4"
    );
  });

  it("filters obvious non-chat models while keeping chat models and local aliases", () => {
    expect(
      filterChatModels([
        "gpt-4o",
        "text-embedding-3-large",
        "whisper-1",
        "tts-1-hd",
        "dall-e-3",
        "omni-moderation-latest",
        "gpt-4o-mini",
        "gpt-4o",
      ])
    ).toEqual(["gpt-4o", "gpt-4o-mini"]);

    expect(filterChatModels(["sonnet", "haiku"])).toEqual(["sonnet", "haiku"]);
    // Fallback when every entry would otherwise be filtered out
    expect(filterChatModels(["custom-embed-chat"])).toEqual(["custom-embed-chat"]);
  });

  it("extracts JSON from fenced markdown blocks", () => {
    const raw = 'Sure! Here is your plan:\n```json\n{"ok": true, "beats": [1, 2]}\n```';
    expect(JSON.parse(extractFirstJsonObject(raw)!)).toEqual({ ok: true, beats: [1, 2] });
  });

  it("resolves active model preferring API response > /v1/models match > config", () => {
    expect(
      resolveActiveModelName({
        configuredModel: "gpt-4o",
        availableModels: ["gpt-4o", "gpt-4o-mini"],
        observedModel: "gpt-4o-2024-08-06",
      })
    ).toEqual({ name: "gpt-4o-2024-08-06", source: "api_response" });

    expect(
      resolveActiveModelName({
        configuredModel: "qwen2.5:14b",
        availableModels: ["Qwen2.5:14b"],
        observedModel: null,
      })
    ).toEqual({ name: "Qwen2.5:14b", source: "models_list" });

    expect(
      resolveActiveModelName({
        configuredModel: "sonnet",
        availableModels: ["claude-sonnet-4-5"],
        observedModel: null,
      })
    ).toEqual({ name: "sonnet", source: "config" });

    expect(
      resolveActiveModelName({
        configuredModel: "",
        availableModels: ["llama3.3:latest"],
        observedModel: null,
      })
    ).toEqual({ name: "llama3.3:latest", source: "models_list" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("emits observed model from /v1/chat/completions response and flags overrides", async () => {
    const events: Array<{ requestedModel: string; resolvedModel: string; isOverride: boolean }> = [];
    const unsub = subscribeObservedModel((evt) => {
      events.push({
        requestedModel: evt.requestedModel,
        resolvedModel: evt.resolvedModel,
        isOverride: evt.isOverride,
      });
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      const resolved =
        body.model === "haiku" ? "claude-haiku-4-5-20251001" : "claude-sonnet-4-5-20250929";
      return new Response(
        JSON.stringify({
          model: resolved,
          choices: [{ message: { content: "ok" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    try {
      const cfg = { baseUrl: "http://127.0.0.1:8787/v1", apiKey: "", model: "sonnet" };
      await chatCompletionText(cfg, [{ role: "user", content: "hi" }]);
      await chatCompletionText(cfg, [{ role: "user", content: "caption" }], {
        modelOverride: "haiku",
      });
      expect(events).toEqual([
        {
          requestedModel: "sonnet",
          resolvedModel: "claude-sonnet-4-5-20250929",
          isOverride: false,
        },
        {
          requestedModel: "haiku",
          resolvedModel: "claude-haiku-4-5-20251001",
          isOverride: true,
        },
      ]);
    } finally {
      unsub();
    }
  });
});

describe("deterministic story plan, diff, branching & spatial pins", () => {
  it("builds a diverse beat-synced cut with duel cards and selective diff commit", () => {
    let proj = makeProject();
    const plan = buildDeterministicStoryPlan(proj, "Chill travel montage");
    expect(plan.beats.length).toBeGreaterThanOrEqual(2);

    const { proposed, diff, duelCards } = buildDeterministicCut(proj, plan);
    expect(proposed.video_clips.length).toBe(4);
    expect(duelCards.length).toBe(1); // p01 vs p02 in scene_group 1!
    expect(diff.hunks.length).toBeGreaterThanOrEqual(5);

    // Reject the last clip addition, accept everything else
    let updatedDiff = diff;
    for (const h of updatedDiff.hunks) {
      updatedDiff = setHunkStatus(
        updatedDiff,
        h.id,
        h.target_id === "c04" ? "rejected" : "accepted"
      );
    }
    const preview = materializeDiff(proj.branches.main!, updatedDiff, false);
    expect(preview.video_clips.length).toBe(3);

    proj = commitDiffToProject({ ...proj, pending_diff: updatedDiff });
    expect(proj.branches.main!.video_clips.length).toBe(3);
    expect(proj.pending_diff).toBeNull();

    // Swap alternative on the clip holding p01 (which shares scene_group 1 with p02)
    const p01Clip = proj.branches.main!.video_clips.find((c) => c.asset_id === "p01")!;
    expect(p01Clip).toBeDefined();
    const swapped = swapClipAlternative(proj.branches.main!, p01Clip.id);
    const updatedP01Clip = swapped.video_clips.find((c) => c.id === p01Clip.id)!;
    expect(updatedP01Clip.asset_id).toBe("p02");
    expect(updatedP01Clip.alternatives).toContain("p01");

    // Branch to 9:16 vertical short without losing main
    proj = createTimelineBranch(proj, "shorts-9x16", { width: 1080, height: 1920 });
    expect(proj.active_branch).toBe("shorts-9x16");
    expect(proj.branches["shorts-9x16"]!.width).toBe(1080);
    expect(proj.branches.main!.width).toBe(1920);

    // Spatial pin zoom targets the clip at t=0.5s
    const zoomed = applySpatialPinZoom(proj.branches["shorts-9x16"]!, {
      x: 0.72,
      y: 0.35,
      time: 0.5,
    });
    expect(zoomed.video_clips[0]!.motion.end_scale).toBeCloseTo(1.45, 2);
    expect(zoomed.video_clips[0]!.motion.end_x).toBeCloseTo(0.72, 2);

    // Diff detects the motion change as 1 single modify hunk
    const pinDiff = computeTimelineDiff(
      "d-pin",
      "Zoom into pin",
      proj.branches["shorts-9x16"]!,
      zoomed
    );
    expect(pinDiff.hunks.length).toBe(1);
    expect(pinDiff.hunks[0]!.kind).toBe("modify_clip");
  });

  it("repacks gaps cleanly and recommends skills accurately", () => {
    const proj = makeProject();
    expect(recommendSkill(proj.assets)).toBe("travel_montage");

    const talkingHeadAssets: MediaAsset[] = [
      {
        ...makeAsset("v01", 1, 85),
        kind: "video",
        duration_sec: 48,
        has_audio: true,
        signals: {
          ...makeAsset("v01", 1, 85).signals,
          speech_segments: [{ start: 1, end: 22 }],
        },
      },
    ];
    expect(recommendSkill(talkingHeadAssets)).toBe("talking_head");

    const gapped = {
      ...proj.branches.main!,
      video_clips: [
        {
          id: "c1",
          asset_id: "p01",
          track: 1,
          timeline_start: 1.5,
          duration: 2.0,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.1, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
          transition_in: "cut" as const,
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: "One",
          alternatives: [],
        },
        {
          id: "c2",
          asset_id: "p03",
          track: 1,
          timeline_start: 6.0,
          duration: 3.0,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.1, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
          transition_in: "cut" as const,
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: "Two",
          alternatives: [],
        },
      ],
    };
    const packed = repackV1Timeline(gapped);
    expect(packed.video_clips[0]!.timeline_start).toBe(0);
    expect(packed.video_clips[1]!.timeline_start).toBe(2);
  });

  it("computes and materializes modify_style diff hunks for look and aspect changes", () => {
    const proj = makeProject();
    const base = proj.branches.main!;
    const proposed = {
      ...base,
      width: 1080,
      height: 1920,
      color_look: "noir_bw" as const,
      letterbox: true,
      vignette: true,
      film_grain: 0.3,
      chapter_bar: true,
    };
    const diff = computeTimelineDiff("d-style", "Noir vertical reel", base, proposed);
    expect(diff.hunks.length).toBe(2);
    expect(diff.hunks.map((h) => h.target_id)).toEqual(["style:canvas", "style:look"]);
    expect(diff.hunks.every((h) => h.kind === "modify_style")).toBe(true);

    const applied = materializeDiff(base, diff, true);
    expect(applied.width).toBe(1080);
    expect(applied.height).toBe(1920);
    expect(applied.color_look).toBe("noir_bw");
    expect(applied.letterbox).toBe(true);
    expect(applied.vignette).toBe(true);
    expect(applied.film_grain).toBeCloseTo(0.3, 2);
    expect(applied.chapter_bar).toBe(true);

    // Reject only the canvas hunk while accepting look -> width stays 1920, noir_bw applies independently!
    let partial = setHunkStatus(diff, diff.hunks[0]!.id, "rejected");
    partial = setHunkStatus(partial, diff.hunks[1]!.id, "accepted");
    const partialApplied = materializeDiff(base, partial, false);
    expect(partialApplied.width).toBe(1920);
    expect(partialApplied.color_look).toBe("noir_bw");

    const allRejected = resolveAllHunks(diff, "rejected");
    const rejected = materializeDiff(base, allRejected, false);
    expect(rejected.width).toBe(1920);
    expect(rejected.color_look).toBeUndefined();
  });

  it("splits clips cleanly at playhead and snaps cuts to music beats", () => {
    const proj = makeProject();
    const videoAsset: MediaAsset = {
      ...makeAsset("v01", 9, 90),
      kind: "video",
      duration_sec: 12,
      has_audio: true,
    };
    const assets = [...proj.assets, videoAsset];
    const tl = {
      ...proj.branches.main!,
      video_clips: [
        {
          id: "c01",
          asset_id: "v01",
          track: 1,
          timeline_start: 0,
          duration: 4.15,
          source_in: 2.0,
          motion: { start_scale: 1, end_scale: 1, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
          transition_in: "cut" as const,
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1.5,
          volume: 1,
          label: "Intro",
          alternatives: [],
        },
        {
          id: "c02",
          asset_id: "p01",
          track: 1,
          timeline_start: 4.15,
          duration: 2.0,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.08, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
          transition_in: "cut" as const,
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: "Second",
          alternatives: [],
        },
      ],
      audio_clips: [
        {
          id: "au01",
          asset_id: "a01",
          track: 2,
          timeline_start: 0,
          duration: 10,
          source_in: 0,
          volume: 0.85,
          fade_in: 0.5,
          fade_out: 1.0,
          duck_under_speech: true,
        },
      ],
    };

    // Beat snap should snap c01 end (4.15) to nearest beat 4.0!
    const snapped = snapTimelineToBeats(tl, assets);
    expect(snapped.video_clips[0]!.duration).toBe(4.0);
    expect(snapped.video_clips[1]!.timeline_start).toBe(4.0);

    // Split c01 at t=2.0s: right half source_in should advance by 2.0 * 1.5 = 3.0 -> 5.0!
    const split = splitClipAtTime(snapped, 2.0, assets);
    expect(split).not.toBeNull();
    expect(split!.video_clips.length).toBe(3);
    expect(split!.video_clips[0]!.duration).toBe(2.0);
    expect(split!.video_clips[1]!.duration).toBe(2.0);
    expect(split!.video_clips[1]!.source_in).toBeCloseTo(5.0, 2);

    // Duplicate clip should insert a contiguous copy right after c01
    const duped = duplicateClipInTimeline(split!, "c01");
    expect(duped.video_clips.length).toBe(4);
    expect(duped.video_clips[1]!.label).toContain("(copy)");

    // Tighten speech should slice out dead silence (>0.65s) and enable Studio Voice EQ!
    const speechAsset: MediaAsset = {
      ...videoAsset,
      id: "v_talk",
      duration_sec: 14,
      signals: {
        ...videoAsset.signals,
        speech_segments: [
          { start: 0.5, end: 3.0 },
          { start: 6.0, end: 9.5 },
        ],
      },
    };
    const talkTl = {
      ...proj.branches.main!,
      video_clips: [
        {
          ...tl.video_clips[0]!,
          id: "talk1",
          asset_id: "v_talk",
          source_in: 0,
          duration: 12,
          speed: 1,
        },
      ],
    };
    const tightened = tightenSpeechTimeline(talkTl, [...assets, speechAsset]);
    expect(tightened.timeline.voice_enhance).toBe(true);
    expect(tightened.timeline.video_clips.length).toBe(2);
    expect(tightened.removedSec).toBeGreaterThanOrEqual(4.0);
  });

  it("picks smart inspection timestamps for custom_canvas & builds semantic-gradient refinement prompts", () => {
    const proj = makeProject();
    const tl = {
      ...proj.branches.main!,
      video_clips: [
        {
          id: "c01",
          asset_id: "p01",
          track: 1,
          timeline_start: 0,
          duration: 10,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.05, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
          transition_in: "cut" as const,
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: "Sky",
          alternatives: [],
        },
      ],
      overlays: [
        {
          id: "ov_whale",
          kind: "custom_canvas" as const,
          text: "Flying Whale",
          timeline_start: 1.0,
          duration: 5.0,
          x: 0.5,
          y: 0.5,
          font_size: 42,
          color: "#ffffff",
          bg_color: "transparent",
          render_code: "ctx.fillRect(0,0,10,10);",
        },
      ],
    };

    const moments = pickInspectionTimestamps(tl, proj, null);
    expect(moments.length).toBe(4);
    expect(moments[0]!.timeSec).toBeGreaterThanOrEqual(1.0);
    expect(moments[3]!.timeSec).toBeLessThanOrEqual(6.0);
    expect(moments[0]!.timeSec).toBeLessThan(moments[2]!.timeSec);

    const refinePrompt = buildRefinementInstruction("Add a glowing whale flying across the sky", {
      pass: 1,
      overall_score: 71,
      verdict: "refine",
      subscores: {
        typography: 90,
        composition: 75,
        graphics_craft: 62,
        motion_flow: 70,
        prompt_fidelity: 74,
      },
      summary: "Whale silhouette looks flat.",
      strengths: ["Clean sky backdrop"],
      issues: [
        {
          severity: "high",
          timestamp_sec: 3.1,
          axis: "graphics_craft",
          observation: "Whale body lacks layered shading and rim highlight",
          fix_directive: "Add multi-stop radial gradient belly glow and trailing mist particles",
        },
      ],
      sampled_frames: [],
    });
    expect(refinePrompt).toContain("Pass 1 scored 71/100");
    expect(refinePrompt).toContain("Add multi-stop radial gradient belly glow");
    expect(refinePrompt).toContain("PRESERVE THESE STRENGTHS");
  });

  it("parses travel itinerary CSV into a deterministic 3D Travel Globe scene config", () => {
    const csv = [
      "Date,From,To,Country,Mode,Service,Status",
      "2026-01-12,New York,Tokyo,Japan,Flight,NH 109,Verified",
      "2026-01-18,Tokyo,Kyoto,Japan,Train,Nozomi,Verified",
      "2026-02-02,Kyoto,Osaka,Japan,Bus,Local,Unconfirmed",
    ].join("\n");
    const cfg = buildTravelGlobeConfigFromCsv(csv, { year: "2026" });
    expect(cfg.personName).toBe("Traveler");
    expect(cfg.year).toBe("2026");
    expect(cfg.legs.length).toBe(2);
    expect(cfg.legs[0]!.mode).toBe("Flight");
    expect(cfg.legs[1]!.mode).toBe("Train");
    expect(cfg.summary.flights).toBe(1);
    expect(cfg.summary.trains).toBe(1);
    expect(cfg.summary.totalDistanceKm).toBeGreaterThan(10000);
  });

  it("computes and materializes remove_audio and modify_audio diff hunks cleanly", () => {
    const proj = makeProject();
    const base = {
      ...proj.branches.main!,
      audio_clips: [
        {
          id: "au01",
          asset_id: "a01",
          track: 2,
          timeline_start: 0,
          duration: 12,
          source_in: 0,
          volume: 0.75,
          fade_in: 1.0,
          fade_out: 2.0,
          duck_under_speech: true,
        },
      ],
    };
    const noMusic = { ...base, audio_clips: [] };
    const rmDiff = computeTimelineDiff("d-rm-audio", "Remove background music", base, noMusic);
    expect(rmDiff.hunks.length).toBe(1);
    expect(rmDiff.hunks[0]!.kind).toBe("remove_audio");

    const appliedRm = materializeDiff(base, rmDiff, true);
    expect(appliedRm.audio_clips.length).toBe(0);

    const rejectedRm = materializeDiff(base, setHunkStatus(rmDiff, rmDiff.hunks[0]!.id, "rejected"), false);
    expect(rejectedRm.audio_clips.length).toBe(1);
  });

  it("preserves full duration and all scenes on pure-animation (zero-footage) timelines", () => {
    const proj = makeProject();
    const pureAnim = {
      ...proj.branches.main!,
      video_clips: [],
      audio_clips: [],
      overlays: [0, 5, 10, 15].map((start, i) => ({
        id: `act${i + 1}`,
        kind: "custom_canvas" as const,
        timeline_start: start,
        duration: 5,
        text: `Scene ${i + 1}`,
        x: 0.5,
        y: 0.5,
        font_size: 44,
        color: "#ffffff",
        bg_color: "transparent",
        animation: "fade" as const,
        render_code: "fx.paperBg('charcoal');",
      })),
    };
    const packed = repackV1Timeline(pureAnim);
    expect(packed.overlays.length).toBe(4);
    expect(packed.overlays[3]!.timeline_start).toBe(15);
    expect(packed.overlays[3]!.duration).toBe(5);
    expect(timelineDuration(packed)).toBe(20);
  });

  it("audits custom_canvas shadow state leaks (double-ghosted text) and prioritizes hero overlays over brief stingers", () => {
    const proj = makeProject();
    const leakyTimeline = {
      ...proj.branches.main!,
      overlays: [
        {
          id: "ov_amb",
          kind: "custom_canvas" as const,
          timeline_start: 0,
          duration: 30,
          text: "Warm Atmosphere",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
          render_code: "fx.vfx('light_leak', t, { intensity: 0.4 });",
        },
        {
          id: "ov_burn1",
          kind: "custom_canvas" as const,
          timeline_start: 2.4,
          duration: 0.7,
          text: "Film Burn",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
          render_code: "fx.stinger('film_burn', p);",
        },
        {
          id: "ov_map",
          kind: "custom_canvas" as const,
          timeline_start: 7.0,
          duration: 3.3,
          text: "Map Route",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
          render_code:
            "ctx.save(); ctx.shadowColor='rgba(0,0,0,0.55)'; ctx.shadowBlur=36; ctx.shadowOffsetY=10; ctx.fillRect(0,0,100,100); ctx.shadowColor='#f5b642'; ctx.shadowBlur=14; ctx.stroke(); ctx.shadowBlur=0; ctx.fillText('Central Station', 10, 20); ctx.restore();",
        },
        {
          id: "ov_burn2",
          kind: "custom_canvas" as const,
          timeline_start: 10.0,
          duration: 0.7,
          text: "Film Burn",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
          render_code: "fx.stinger('film_burn', p);",
        },
      ],
    };

    const issues = auditCustomCanvasCode(leakyTimeline);
    expect(issues.some((i) => i.severity === "critical" && i.axis === "typography" && i.observation.includes("ov_map"))).toBe(true);

    // Hero overlay ("Map Route") MUST be sampled by pickInspectionTimestamps even with ambient + multiple stingers
    const moments = pickInspectionTimestamps(leakyTimeline, proj);
    expect(moments.some((m) => m.label.includes("Map Route"))).toBe(true);

    // Clean fx.mapRoute implementation should produce 0 static issues
    const cleanTimeline = {
      ...leakyTimeline,
      overlays: leakyTimeline.overlays.map((o) =>
        o.id === "ov_map"
          ? {
              ...o,
              render_code:
                "fx.mapRoute([{x:0.15,y:0.7,label:'North Gate'},{x:0.5,y:0.5,label:'Central Plaza'},{x:0.85,y:0.2,label:'Skyline Overlook'}], w*0.56, h*0.08, w*0.38, h*0.46, p, { title: 'THE ROUTE' });",
            }
          : o
      ),
    };
    expect(auditCustomCanvasCode(cleanTimeline)).toHaveLength(0);
  });

  it("summarizes real clip diff attributes accurately and suppresses no-op phantom diffs", () => {
    const proj = makeProject();
    const plan = buildDeterministicStoryPlan(proj, "Test diff summaries");
    const base = buildDeterministicCut(proj, plan).proposed;
    const c1 = base.video_clips[0]!;

    // Same duration (2.2s) but light_leak + color changed -> must NOT say "(2.2s → 2.2s)"!
    const fxEdited = {
      ...base,
      video_clips: [
        {
          ...c1,
          light_leak: true,
          color: { brightness: 0.06, contrast: 1.08, saturation: 1.1 },
        },
        ...base.video_clips.slice(1),
      ],
    };
    const fxDiff = computeTimelineDiff("d-fx", "Add warm light leak", base, fxEdited);
    expect(fxDiff.hunks.length).toBe(1);
    expect(fxDiff.hunks[0]!.summary).toContain("+light leak");
    expect(fxDiff.hunks[0]!.summary).toContain("color grade");
    expect(fxDiff.hunks[0]!.summary).not.toContain("→ 3.0s");

    // Phantom diff with default false/undefined fields only -> 0 hunks!
    const phantomEdited = {
      ...base,
      video_clips: [
        {
          ...c1,
          reverse: false,
          flip_h: false,
          blur: 0,
          camera_shake: 0,
          rgb_glitch: 0,
          light_leak: false,
          zoom_punch: false,
          layout: "full" as const,
        },
        ...base.video_clips.slice(1),
      ],
    };
    const phantomDiff = computeTimelineDiff("d-noop", "No real change", base, phantomEdited);
    expect(phantomDiff.hunks.length).toBe(0);
  });

  it("supports text-based transcript editing, filler removal & word-level auto-captions", () => {
    const proj = makeProject();
    const words = alignScriptToSpeechSegments(
      "Welcome um to coastal city sunset views",
      [{ start: 0, end: 6 }],
      6
    );
    expect(words.length).toBe(7);
    expect(words.find((w) => w.word === "um")?.filler).toBe(true);

    proj.assets[0]!.kind = "video";
    proj.assets[0]!.duration_sec = 6;
    proj.assets[0]!.has_audio = true;
    proj.assets[0]!.signals.transcript = "Welcome um to coastal city sunset views";
    proj.assets[0]!.signals.transcript_words = words;

    const baseTl = buildDeterministicCut(proj, buildDeterministicStoryPlan(proj, "Test")).proposed;
    baseTl.video_clips[0]!.asset_id = "p01";
    baseTl.video_clips[0]!.source_in = 0;
    baseTl.video_clips[0]!.duration = 6;
    baseTl.video_clips[0]!.volume = 1;

    const segs = buildTimelineTranscript(baseTl, proj.assets);
    expect(segs.length).toBeGreaterThan(0);
    expect(segs[0]!.words.length).toBe(7);

    // Generate word-synced animated captions via versioned fx.wordCaption primitive
    const capRes = generateWordCaptions(baseTl, proj.assets, "pop");
    expect(capRes.count).toBeGreaterThan(0);
    expect(capRes.timeline.overlays.some((o) => o.id.startsWith("cap_") && o.render_code?.includes("fx.wordCaption"))).toBe(true);

    // One-click filler removal slices out "um" cleanly
    const fillerRes = removeFillerWordsFromTimeline(baseTl, proj.assets);
    expect(fillerRes.removedCount).toBeGreaterThanOrEqual(1);
    expect(fillerRes.removedSec).toBeGreaterThan(0.1);

    // Direct Descript-style transcript range deletion shrinks V1 cleanly
    const cutTl = deleteTranscriptRange(baseTl, proj.assets, 1.0, 2.2);
    expect(cutTl.video_clips.reduce((s, c) => s + c.duration, 0)).toBeLessThan(
      baseTl.video_clips.reduce((s, c) => s + c.duration, 0) - 0.8
    );
  });

  it("supports Smart Auto-Reframe, Auto Color Match, Semantic B-Roll, Highlight Finder & Drop/J-Cut pacing", () => {
    const proj = makeProject();
    proj.assets[0]!.signals.brightness = 0.28;
    proj.assets[0]!.signals.visual_caption = "Warm sunset over coastal cliffside";
    proj.assets[1]!.signals.brightness = 0.65;
    proj.assets[1]!.signals.visual_caption = "Boats moored along sunlit pier";
    proj.assets[2]!.signals.brightness = 0.5;
    proj.assets[2]!.signals.visual_caption = "City skyline lights at night";
    const audioAsset = proj.assets.find((a) => a.kind === "audio")!;
    audioAsset.duration_sec = 18;
    audioAsset.signals.energy_curve = [0.2, 0.22, 0.24, 0.21, 0.25, 0.78, 0.82, 0.4, 0.35, 0.3, 0.28, 0.85];

    const tl = buildDeterministicCut(proj, buildDeterministicStoryPlan(proj, "Coastal trip")).proposed;
    proj.branches.main = tl;

    // 1. Smart Auto-Reframe centers subject focal point & adapts 9:16 safe zones
    const reframed = smartAutoReframeTimeline(tl, proj.assets, 1080, 1920, {
      p01: { x: 0.72, y: 0.34 },
    });
    expect(reframed.width).toBe(1080);
    expect(reframed.height).toBe(1920);
    const p01Clip = reframed.video_clips.find((c) => c.asset_id === "p01")!;
    expect(p01Clip.motion.start_x).toBeGreaterThan(0.65);

    // 2. Auto Color Match adjusts dark/bright clips toward balanced hero
    const matched = autoColorMatchTimeline(tl, proj.assets);
    expect(matched.matchedCount).toBeGreaterThan(0);

    // 3. Semantic B-Roll auto-matcher layers non-overlapping V2 cutaways
    const broll = autoMatchBRollCutaways(tl, proj.assets, { layout: "full", maxCutaways: 3 });
    expect(broll.addedCount).toBeGreaterThan(0);
    expect(broll.timeline.video_clips.some((c) => c.track === 2)).toBe(true);

    // 4. Long-to-Short Highlight Finder + 9:16 Fork
    const highlights = findHighlightMoments(tl, proj.assets, 2, 6);
    expect(highlights.length).toBeGreaterThan(0);
    const forked = forkHighlightBranch(proj, highlights[0]!, true);
    expect(forked.branches[forked.active_branch]!.height).toBe(1920);

    // 5. Musical drop detection & pacing polish
    const drops = detectMusicDrops(audioAsset);
    expect(drops.length).toBeGreaterThan(0);
    const paced = polishPacingWithDropsAndJLCuts(tl, proj.assets);
    expect(paced.timeline.markers.some((m) => m.kind === "drop")).toBe(true);

    // 6. Aesthetic critic catches cartoon thick strokeText & frozen hand-rolled captions
    const uglyTl = {
      ...tl,
      overlays: [
        {
          id: "cap_01",
          kind: "custom_canvas" as const,
          timeline_start: 1,
          duration: 2,
          text: "Hello",
          subtext: "caption:pop",
          x: 0.5,
          y: 0.85,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
          render_code: "ctx.lineWidth = 6; ctx.strokeText('Hello', 100, 100);",
        },
      ],
    };
    const aestheticIssues = auditCustomCanvasCode(uglyTl);
    expect(aestheticIssues.some((i) => i.observation.includes("strokeText"))).toBe(true);
    expect(aestheticIssues.some((i) => i.observation.includes("fx.wordCaption"))).toBe(true);

    // 7. Reasoning tag extraction & duplicate Visual Review timestamp deduplication
    const stripped = stripThinkTags("<think>Pick sunset hook first.</think>\n{\"mode\":\"edit\"}");
    expect(stripped.reasoning).toContain("Pick sunset hook first.");
    expect(stripped.clean).toBe("{\"mode\":\"edit\"}");

    const overlapTl = {
      ...tl,
      overlays: [
        { id: "ov1", kind: "custom_canvas" as const, timeline_start: 8, duration: 2.8, text: "Map Route", x: 0.5, y: 0.5, font_size: 40, color: "#fff", bg_color: "transparent", render_code: "fx.mapRoute({});" },
        { id: "ov2", kind: "custom_canvas" as const, timeline_start: 8, duration: 2.8, text: "Lower Scrim", x: 0.5, y: 0.5, font_size: 40, color: "#fff", bg_color: "transparent", render_code: "fx.editorialText([],0,0,t);" },
      ],
    };
    const distinctMoments = pickInspectionTimestamps(overlapTl, proj);
    for (let i = 1; i < distinctMoments.length; i++) {
      expect(Math.abs(distinctMoments[i]!.timeSec - distinctMoments[i - 1]!.timeSec)).toBeGreaterThanOrEqual(0.89);
    }
  });

  it("extracts and repairs relaxed JSON with backticks/newlines inside render_code", () => {
    const fencedWithBackticks =
      '```json\n{"mode":"edit","overlays":[{"id":"ov1","render_code":"// ```note```\nfx.chapterCard(\\"02\\",\\"Title\\",\\"CH\\",t,dur);",}],}\n```';
    const extracted = extractFirstJsonObject(fencedWithBackticks);
    expect(extracted).toBeTruthy();
    const parsed = parseRelaxedJson<{ mode: string; overlays: Array<{ id: string; render_code: string }> }>(
      extracted!
    );
    expect(parsed.mode).toBe("edit");
    expect(parsed.overlays[0]?.id).toBe("ov1");
    expect(parsed.overlays[0]?.render_code).toContain("fx.chapterCard");
  });

  it("exposes rich temporal tape metadata (lighting, safe_zone, focal, keyframes, music_drops) & smart routing", () => {
    const videoAsset: MediaAsset = {
      id: "v01",
      path: "/v01.mp4",
      filename: "broll_city.mp4",
      kind: "video",
      width: 1920,
      height: 1080,
      duration_sec: 18,
      fps: 30,
      has_audio: true,
      proxy_path: "/p/v01.mp4",
      thumb_path: "/t/v01.jpg",
      keyframes: [
        { time: 2.0, thumb_path: "/t/v01_kf0.jpg", caption: "Wide dark skyline establishing shot" },
        { time: 8.5, thumb_path: "/t/v01_kf1.jpg", caption: "Close-up typing on glowing terminal" },
      ],
      signals: {
        sharpness: 78,
        brightness: 0.16,
        contrast: 0.22,
        saturation: 0.35,
        quality_score: 88,
        orientation: "landscape",
        scene_group: 1,
        culled: false,
        dominant_hex: "#141824",
        beats: [],
        energy_curve: [],
        speech_segments: [{ start: 1.2, end: 4.8 }],
        transcript: "Markets shifted dramatically in the fourth quarter.",
        focal_point: { x: 0.52, y: 0.44 },
        visual_caption: "Moody twilight skyline with slow aerial push-in",
        tags: ["city", "night", "moody"],
        safe_zone: "top",
      },
    };
    const musicAsset: MediaAsset = {
      id: "a01",
      path: "/a01.mp3",
      filename: "pulse.mp3",
      kind: "audio",
      width: 0,
      height: 0,
      duration_sec: 20,
      fps: 0,
      has_audio: true,
      proxy_path: "/a01.mp3",
      thumb_path: "",
      signals: {
        sharpness: 50,
        brightness: 0.5,
        contrast: 0.5,
        saturation: 0.4,
        quality_score: 50,
        orientation: "landscape",
        scene_group: 0,
        culled: false,
        dominant_hex: "#20242c",
        beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 6.0, 8.0, 10.0, 12.0],
        bpm: 120,
        energy_curve: [0.2, 0.22, 0.24, 0.23, 0.25, 0.85, 0.9, 0.88, 0.4, 0.35, 0.88, 0.92],
        speech_segments: [],
        tags: [],
      },
    };
    const summaryJson = JSON.parse(summarizeMediaForPrompt([videoAsset, musicAsset])) as {
      visual_assets: Array<{
        id: string;
        lighting: string;
        safe_zone?: string;
        focal?: number[];
        keyframes?: Array<{ t: number; desc: string }>;
        speech_sec?: number[][];
        transcript?: string;
      }>;
      audio_assets: Array<{ id: string; music_drops_sec?: number[] }>;
    };
    const v = summaryJson.visual_assets[0]!;
    expect(v.lighting).toBe("dark");
    expect(v.safe_zone).toBe("top");
    expect(v.focal).toEqual([0.52, 0.44]);
    expect(v.keyframes?.length).toBe(2);
    expect(v.keyframes?.[1]?.t).toBe(8.5);
    expect(v.speech_sec).toEqual([[1.2, 4.8]]);
    expect(v.transcript).toContain("Markets shifted");
    expect(summaryJson.audio_assets[0]?.music_drops_sec?.length).toBeGreaterThan(0);

    const emptyProj: Project = {
      version: 1,
      name: "Fresh",
      root_dir: "/tmp",
      project_dir: "/tmp/f.vproj",
      assets: [videoAsset, musicAsset],
      branches: {
        main: {
          id: "main",
          name: "main",
          width: 1920,
          height: 1080,
          fps: 30,
          video_clips: [],
          audio_clips: [],
          overlays: [],
          markers: [],
        },
      },
      active_branch: "main",
      duel_cards: [],
    };
    expect(shouldUseStoryPlanFlow("Make a quick highlight recap", emptyProj, "custom")).toBe(true);
    expect(
      shouldUseStoryPlanFlow(
        "做一个暗黑财经纪录片：含斜切分屏、柱状图对比和四步流程图",
        emptyProj,
        "custom"
      )
    ).toBe(false);
  });

  it("detects online resource sourcing intent and parses URL clip time ranges", () => {
    expect(needsResourceScout("Make the title slightly larger")).toBe(false);
    expect(needsResourceScout("Add a subtle film grain and warm color look")).toBe(false);
    expect(needsResourceScout("帮我换一首暗黑悬疑的纪录片背景音乐")).toBe(true);
    expect(needsResourceScout("Find Tokyo rainy night street B-roll footage")).toBe(true);
    expect(needsResourceScout("把 https://youtu.be/abc123 的 0:12-0:26 截进来当素材")).toBe(true);
    expect(wantsResourcePicker("帮我找一首暗黑BGM", "copilot")).toBe(true);
    expect(wantsResourcePicker("帮我找一首暗黑BGM", "autopilot")).toBe(false);
    expect(wantsResourcePicker("帮我找几首暗黑BGM备选让我选", "autopilot")).toBe(true);
    expect(wantsResourcePicker("Show me a few Tokyo B-roll options", "autopilot")).toBe(true);
    expect(parseTimeRangeHint("clip 0:12-0:26 from this video")).toEqual({
      startSec: 12,
      endSec: 26,
    });
    expect(parseTimeRangeHint("截取 1:05到1:20 的片段")).toEqual({
      startSec: 65,
      endSec: 80,
    });

    // Attribution formatting, on-screen corner credit overlays & copyable description credits
    const sourcedPhoto: MediaAsset = {
      id: "p09",
      path: "/p09.jpg",
      filename: "wall_street.jpg",
      kind: "photo",
      width: 1600,
      height: 1066,
      duration_sec: 3,
      fps: 30,
      has_audio: false,
      proxy_path: "/p09.jpg",
      thumb_path: "/p09_t.jpg",
      attribution: {
        source: "Wikimedia Commons",
        title: "New York Stock Exchange",
        creator: "Jane Doe",
        license: "CC-BY 4.0",
        url: "https://commons.wikimedia.org/wiki/File:NYSE.jpg",
      },
      signals: {
        sharpness: 85,
        brightness: 0.4,
        contrast: 0.5,
        saturation: 0.4,
        quality_score: 90,
        orientation: "landscape",
        scene_group: 9,
        culled: false,
        dominant_hex: "#20242c",
        beats: [],
        energy_curve: [],
        speech_segments: [],
        tags: ["sourced", "wikimedia"],
      },
    };
    expect(formatAssetAttribution(sourcedPhoto, "zh")).toContain("素材来源：Jane Doe · Wikimedia Commons · CC-BY 4.0");
    const miniTl: Timeline = {
      id: "tl",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [
        {
          id: "c1",
          asset_id: "p09",
          track: 1,
          timeline_start: 0,
          duration: 4,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.05, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
          transition_in: "cut",
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: "NYSE",
          alternatives: [],
        },
      ],
      audio_clips: [],
      overlays: [],
      markers: [],
    };
    const credited = generateSourceCreditOverlays(miniTl, [sourcedPhoto], "zh");
    expect(credited.addedCount).toBe(1);
    expect(credited.timeline.overlays[0]?.render_code).toContain("fx.sourceCredit");
    const descBlock = buildCreditsTextBlock(miniTl, [sourcedPhoto]);
    expect(descBlock).toContain("New York Stock Exchange");
    expect(descBlock).toContain("CC-BY 4.0");
  });

  it("syncs subtitle overlays and timeline length tightly to measured voiceover cues", () => {
    const tl: Timeline = {
      id: "tl-vo",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [
        {
          id: "c1",
          asset_id: "p01",
          track: 1,
          timeline_start: 0,
          duration: 5,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.08, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
          transition_in: "cut",
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: "Intro",
          alternatives: [],
        },
      ],
      audio_clips: [
        {
          id: "bgm",
          asset_id: "a01",
          track: 2,
          timeline_start: 0,
          duration: 5,
          source_in: 0,
          volume: 0.5,
          fade_in: 1,
          fade_out: 1.5,
          duck_under_speech: true,
        },
      ],
      overlays: [
        {
          id: "o_title",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 4,
          text: "Title",
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#fff",
          bg_color: "transparent",
          render_code: "fx.chapterCard('01','Title','',t,dur);",
        },
        {
          id: "s1",
          kind: "custom_canvas",
          timeline_start: 0.2,
          duration: 2.0,
          text: "Guessed 1",
          x: 0.5,
          y: 0.9,
          font_size: 36,
          color: "#fff",
          bg_color: "transparent",
          render_code: "fx.subtitleBar('Guessed 1',null,{style:'clean'});",
        },
      ],
      markers: [],
    };
    const synced = syncTimelineAndSubtitlesToVoiceover(
      tl,
      [
        { text: "木卫三，太阳系最大的卫星。", start_sec: 0.15, end_sec: 3.45 },
        { text: "直径超过水星。", start_sec: 3.65, end_sec: 6.4 },
      ],
      6.4
    );
    const subs = synced.overlays.filter((o) => o.render_code?.includes("fx.subtitleBar"));
    expect(subs.length).toBe(2);
    expect(subs[0]?.timeline_start).toBeCloseTo(0.15, 2);
    expect(subs[0]?.duration).toBeCloseTo(3.3, 2);
    expect(subs[0]?.render_code).toContain("style:'clean'");
    expect(subs[1]?.timeline_start).toBeCloseTo(3.65, 2);
    expect(subs[1]?.duration).toBeCloseTo(2.75, 2);
    expect(synced.video_clips[0]!.duration).toBeGreaterThanOrEqual(6.7);
    expect(synced.audio_clips[0]!.duration).toBeGreaterThanOrEqual(6.7);
  });

  it("extracts inline fx.subtitleBar from composite map overlays and extends closing map to voiceover end", () => {
    const tl: Timeline = {
      id: "tl-map",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      color_look: "warm_golden",
      video_clips: [
        {
          id: "v1",
          asset_id: "p01",
          track: 1,
          timeline_start: 0,
          duration: 8,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.08, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
          transition_in: "cut",
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: "Map",
          alternatives: [],
        },
      ],
      audio_clips: [
        {
          id: "au_vo_1",
          asset_id: "a_vo",
          track: 1,
          timeline_start: 0,
          duration: 9.6,
          source_in: 0,
          volume: 1,
          fade_in: 0.05,
          fade_out: 0.15,
          duck_under_speech: false,
        },
      ],
      overlays: [
        {
          id: "o_credit",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 8.0,
          text: "Credit",
          x: 0.5,
          y: 0.05,
          font_size: 20,
          color: "#fff",
          bg_color: "transparent",
          render_code: "fx.sourceCredit('Wikimedia');",
        },
        {
          id: "o_map",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 7.5,
          text: "Fuyuan Map",
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#fff",
          bg_color: "transparent",
          render_code:
            "fx.tacticalMap({markers:[]},0,0,w,h,p,{style:'parchment'}); var s=t<4?'A':'B'; fx.subtitleBar(s,null,{style:'capsule'});",
        },
      ],
      markers: [],
    };
    const synced = syncTimelineAndSubtitlesToVoiceover(
      tl,
      [
        { text: "一江之隔，是常住约62万人的伯力。", start_sec: 0.3, end_sec: 4.5 },
        { text: "而抚远，常住人口只有9.7万。", start_sec: 4.7, end_sec: 9.6 },
      ],
      9.6
    );
    const mapOv = synced.overlays.find((o) => o.id === "o_map")!;
    const creditOv = synced.overlays.find((o) => o.id === "o_credit")!;
    expect(mapOv.render_code).not.toContain("fx.subtitleBar");
    expect(mapOv.duration).toBeGreaterThanOrEqual(9.9);
    expect(creditOv.duration).toBeGreaterThanOrEqual(9.9);
    const subs = synced.overlays.filter((o) => o.render_code?.includes("fx.subtitleBar"));
    expect(subs.length).toBe(2);
    expect(subs[0]!.render_code).toContain("style:'capsule'");
    expect(subs[1]!.timeline_start).toBeCloseTo(4.7, 2);
    expect(subs[1]!.duration).toBeCloseTo(4.9, 2);
  });

  it("piecewise time-warps scene overlays & V1 cuts to real TTS cues so pages never jump early", () => {
    const mkClip = (id: string, asset_id: string, start: number, dur: number) => ({
      id,
      asset_id,
      track: 1,
      timeline_start: start,
      duration: dur,
      source_in: 0,
      motion: { start_scale: 1, end_scale: 1.08, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
      transition_in: "cut" as const,
      transition_sec: 0,
      color: { brightness: 0, contrast: 1, saturation: 1 },
      speed: 1,
      volume: 0,
      label: id,
      alternatives: [],
    });
    const mkOv = (id: string, text: string, start: number, dur: number, render_code: string) => ({
      id,
      kind: "custom_canvas" as const,
      timeline_start: start,
      duration: dur,
      text,
      x: 0.5,
      y: 0.5,
      font_size: 46,
      color: "#fff",
      bg_color: "transparent",
      render_code,
    });

    // Director planned 4 x 8s scenes (0..32s), with 2 planned VO cues per scene
    const tl: Timeline = {
      id: "tl-debt",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      color_look: "cool_cinema",
      video_clips: [
        mkClip("c1", "v01", 0, 8),
        mkClip("c2", "v02", 8, 8),
        mkClip("c3", "v01", 16, 8),
        mkClip("c4", "v02", 24, 8),
      ],
      audio_clips: [],
      overlays: [
        mkOv("o1", "Yield Chart", 0, 8, "fx.dataChart(0,0,w,h,{kind:'line',items:[],progress:p});"),
        mkOv("o2", "Debt/GDP Bars", 8, 8, "fx.comparisonBars([],0,0,w,h,p);"),
        mkOv("o3", "Three Paths", 16, 8, "fx.bentoGrid(0,0,w,h,[],p);"),
        mkOv("o4", "Flow & Quote", 24, 8, "fx.flowDiagram([],0,0,w,h,p);"),
        mkOv("s1", "Cue 1", 0.3, 3.5, "fx.subtitleBar('Cue 1',null,{style:'clean'});"),
      ],
      markers: [],
    };
    const plannedStarts = [0.3, 4.0, 8.2, 12.0, 16.2, 20.0, 24.2, 28.0];
    const measuredCues = [
      { text: "Yields surge to 20yr high", start_sec: 0.3, end_sec: 6.4 },
      { text: "Borrowing costs climb", start_sec: 6.6, end_sec: 10.4 },
      { text: "Japan 255%, Italy 137%", start_sec: 10.6, end_sec: 16.9 },
      { text: "US 124%, France 112%, UK 101%", start_sec: 17.1, end_sec: 23.2 },
      { text: "Path 1: Austerity", start_sec: 23.4, end_sec: 28.8 },
      { text: "Path 2 & 3: Growth or inflation", start_sec: 29.0, end_sec: 36.0 },
      { text: "Stimulus loop", start_sec: 36.2, end_sec: 41.0 },
      { text: "Growth is the only way out", start_sec: 41.2, end_sec: 44.5 },
    ];

    const synced = syncTimelineAndSubtitlesToVoiceover(tl, measuredCues, 44.5, plannedStarts);
    const o1 = synced.overlays.find((o) => o.id === "o1")!;
    const o2 = synced.overlays.find((o) => o.id === "o2")!;
    const o3 = synced.overlays.find((o) => o.id === "o3")!;
    const o4 = synced.overlays.find((o) => o.id === "o4")!;

    // At t=18.4s (when Cue 4 "US 124%..." is speaking), o2 (Debt/GDP) MUST still be active and o3 MUST NOT have started!
    expect(o2.timeline_start).toBeGreaterThanOrEqual(10.3);
    expect(o2.timeline_start).toBeLessThanOrEqual(10.7);
    expect(o2.timeline_start + o2.duration).toBeGreaterThanOrEqual(23.1);
    expect(o3.timeline_start).toBeGreaterThanOrEqual(23.1);
    expect(o3.timeline_start).toBeLessThanOrEqual(23.5);
    expect(o4.timeline_start).toBeGreaterThanOrEqual(35.9);
    expect(o4.timeline_start + o4.duration).toBeGreaterThanOrEqual(44.8);
    expect(o1.timeline_start + o1.duration).toBeGreaterThanOrEqual(10.3);

    // Visual Critic inspection timestamps MUST sample all 4 hero scenes, NEVER subtitle bars!
    const moments = pickInspectionTimestamps(synced);
    expect(moments.length).toBe(4);
    expect(moments[0]!.label).toContain("Yield Chart");
    expect(moments[1]!.label).toContain("Debt/GDP Bars");
    expect(moments[2]!.label).toContain("Three Paths");
    expect(moments[3]!.label).toContain("Flow & Quote");

    // Static sync audit finds 0 mid-sentence jumps on the synced timeline!
    expect(auditCustomCanvasCode(synced)).toEqual([]);

    // Alignment map pairs every hero scene with its exact overlapping captions!
    const mapStr = buildSceneCaptionAlignmentSummary(synced);
    expect(mapStr).toContain('Scene o2 "Debt/GDP Bars"');
    expect(mapStr).toContain("US 124%, France 112%, UK 101%");
    expect(mapStr).not.toContain("TIMELINE TAIL DRIFT");

    // Unsynced timeline (scenes ending at 32s while spoken captions run to 44.5s) MUST trigger critical drift audit!
    const unsynced: Timeline = {
      ...tl,
      overlays: [
        ...tl.overlays.filter((o) => !o.id.startsWith("s")),
        ...measuredCues.map((c, idx) =>
          mkOv(`sub_${idx}`, c.text, c.start_sec, c.end_sec - c.start_sec, `fx.subtitleBar(${JSON.stringify(c.text)}, null, { style: "clean" });`)
        ),
      ],
    };
    const driftIssues = auditCustomCanvasCode(unsynced);
    expect(driftIssues.some((iss) => iss.severity === "critical" && /drift|ahead of voiceover/i.test(iss.observation))).toBe(true);
    expect(buildSceneCaptionAlignmentSummary(unsynced)).toContain("TIMELINE TAIL DRIFT");
  });

  it("detaches audio from a video clip onto A1 while muting the source video clip (⌥⌘B)", () => {
    const proj = makeProject();
    const vidWithAudio: MediaAsset = {
      ...makeAsset("v01", 1, 90),
      kind: "video",
      duration_sec: 12,
      has_audio: true,
    };
    const silentVid: MediaAsset = {
      ...makeAsset("v02", 2, 88),
      kind: "video",
      duration_sec: 8,
      has_audio: false,
    };
    const assets = [...proj.assets, vidWithAudio, silentVid];
    const tl: Timeline = {
      ...proj.branches.main!,
      video_clips: [
        {
          id: "c01",
          asset_id: "v01",
          track: 1,
          timeline_start: 1.5,
          duration: 4.5,
          source_in: 2.0,
          motion: { start_scale: 1, end_scale: 1, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
          transition_in: "cut",
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0.85,
          label: "Interview",
          alternatives: [],
        },
        {
          id: "c02",
          asset_id: "v02",
          track: 1,
          timeline_start: 6.0,
          duration: 3.0,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
          transition_in: "cut",
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 1,
          label: "Silent B-roll",
          alternatives: [],
        },
      ],
      audio_clips: [],
    };

    // Silent video refuses detach cleanly
    expect(detachAudioFromClip(tl, "c02", assets)).toBeNull();

    const detached = detachAudioFromClip(tl, "c01", assets);
    expect(detached).not.toBeNull();
    expect(detached!.timeline.video_clips.find((c) => c.id === "c01")!.volume).toBe(0);
    // Detached clip audio always lands on A3 (never A1 VO, even when A1 is empty!)
    expect(detached!.audioClip.track).toBe(3);
    expect(detached!.audioClip.asset_id).toBe("v01");
    expect(detached!.audioClip.timeline_start).toBe(1.5);
    expect(detached!.audioClip.duration).toBe(4.5);
    expect(detached!.audioClip.source_in).toBe(2.0);
    expect(detached!.audioClip.volume).toBe(0.85);
    expect(detached!.timeline.audio_clips.length).toBe(1);

    // When A3 is already occupied during [1.5..6.0], detaching spills cleanly to A4 (track 4) with zero overlap!
    const tlWithA3 = {
      ...tl,
      audio_clips: [
        {
          id: "au_prev_det",
          asset_id: "v01",
          track: 3,
          timeline_start: 0,
          duration: 10,
          source_in: 0,
          volume: 1,
          fade_in: 0.05,
          fade_out: 0.05,
          duck_under_speech: false,
        },
      ],
    };
    const detachedNoOverlap = detachAudioFromClip(tlWithA3, "c01", assets);
    expect(detachedNoOverlap).not.toBeNull();
    expect(detachedNoOverlap!.audioClip.track).toBe(4);

    // Legacy projects with detached video audio saved on track 1 (whether overlapping VO or after VO ends)
    // must ALWAYS separate detached clip audio into A3 so A1 VO stays voiceover-only!
    const voAsset: MediaAsset = {
      ...makeAsset("a_vo", 1, 90),
      kind: "audio",
      duration_sec: 27,
      has_audio: true,
    };
    const legacyResolved = resolveAudioTrackLanes(
      [
        {
          id: "au_vo",
          asset_id: "a_vo",
          track: 1,
          timeline_start: 0,
          duration: 27,
          source_in: 0,
          volume: 1,
          fade_in: 0.05,
          fade_out: 0.05,
          duck_under_speech: false,
        },
        {
          id: "au_det_legacy_overlap",
          asset_id: "v01",
          track: 1,
          timeline_start: 6.5,
          duration: 6,
          source_in: 1,
          volume: 0.85,
          fade_in: 0.05,
          fade_out: 0.05,
          duck_under_speech: false,
        },
        {
          id: "au_det_legacy_after_vo",
          asset_id: "v01",
          track: 1,
          timeline_start: 30,
          duration: 6.5,
          source_in: 0,
          volume: 0.85,
          fade_in: 0.05,
          fade_out: 0.05,
          duck_under_speech: false,
        },
      ],
      [...assets, voAsset]
    );
    expect(legacyResolved.a1.map((c) => c.id)).toEqual(["au_vo"]);
    expect(legacyResolved.extra.length).toBe(1);
    expect(legacyResolved.extra[0]!.track).toBe(3);
    expect(legacyResolved.extra[0]!.clips.map((c) => c.id)).toEqual([
      "au_det_legacy_overlap",
      "au_det_legacy_after_vo",
    ]);
  });

  it("auto-compacts older conversation turns into bounded SessionMemory while keeping recent turns verbatim", () => {
    const empty = createEmptySessionMemory();
    // 12 short messages stay comfortably below the 32-message / 60k-char threshold (no premature compaction!)
    const shortSession = Array.from({ length: 12 }, (_, idx) => ({
      id: `s-${idx + 1}`,
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Short turn ${idx + 1}.`,
      timestamp: 500 + idx,
    }));
    expect(selectMessagesForCompaction(shortSession, empty)).toEqual([]);

    // 34 uncompacted messages exceeds threshold (32), folding oldest 24 while keeping latest 10 verbatim
    const msgs = Array.from({ length: 34 }, (_, idx) => ({
      id: `m-${idx + 1}`,
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content:
        idx === 0
          ? "Create a 35s Norway road trip documentary with cool slate grade."
          : idx === 2
          ? "Never use tiny step badges and keep subtitles synced with voiceover."
          : `Turn ${idx + 1} editorial update and polish details.`,
      timestamp: 1000 + idx,
    }));

    const toFold = selectMessagesForCompaction(msgs, empty);
    expect(toFold.length).toBe(24);
    expect(toFold[0]!.id).toBe("m-1");
    expect(toFold[toFold.length - 1]!.id).toBe("m-24");

    const merged = mergeSessionMemoryDeterministic(empty, toFold);
    expect(merged.compacted_through_id).toBe("m-24");
    expect(merged.compacted_count).toBe(24);
    expect(merged.creative_goal).toContain("Norway road trip");
    expect(merged.user_corrections.some((c) => /tiny step badges/i.test(c))).toBe(true);

    // After advancing watermark to m-24, only 10 uncompacted turns remain -> no redundant compaction!
    expect(selectMessagesForCompaction(msgs, merged)).toEqual([]);
    const activeWindow = getActiveConversationHistory(msgs, merged);
    expect(activeWindow.length).toBe(10);
    expect(activeWindow[0]!.content).toContain("Turn 25");

    // Prompt block concisely injects constraints & goal
    const promptBlock = formatSessionMemoryForPrompt(merged);
    expect(promptBlock).toContain("User Corrections & Constraints");
    expect(promptBlock).toContain("Norway road trip");
  });

  it("audits audio mix clashes when unmuted sourced B-roll or unducked BGM overlaps soundtrack/voiceover", () => {
    const proj = makeProject();
    const sourcedVid: MediaAsset = {
      ...makeAsset("v_yt", 1, 90),
      kind: "video",
      duration_sec: 12,
      has_audio: true,
      attribution: { source: "youtube", title: "City B-Roll", creator: "Tester", license: "YT", url: "https://example.com" },
    };
    const voAsset: MediaAsset = {
      ...makeAsset("a_vo", 1, 90),
      kind: "audio",
      duration_sec: 12,
      has_audio: true,
    };
    const bgmAsset: MediaAsset = {
      ...makeAsset("a_bgm", 1, 90),
      kind: "audio",
      duration_sec: 30,
      has_audio: true,
    };
    const assets = [...proj.assets, sourcedVid, voAsset, bgmAsset];
    const tl: Timeline = {
      ...proj.branches.main!,
      video_clips: [
        {
          id: "c_broll",
          asset_id: "v_yt",
          track: 1,
          timeline_start: 0,
          duration: 8,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.05, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
          transition_in: "cut",
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0.85,
          label: "YouTube B-Roll",
          alternatives: [],
        },
      ],
      audio_clips: [
        {
          id: "au_vo",
          asset_id: "a_vo",
          track: 1,
          timeline_start: 0,
          duration: 8,
          source_in: 0,
          volume: 1,
          fade_in: 0.05,
          fade_out: 0.05,
          duck_under_speech: false,
        },
        {
          id: "au_bgm",
          asset_id: "a_bgm",
          track: 2,
          timeline_start: 0,
          duration: 12,
          source_in: 0,
          volume: 0.85,
          fade_in: 0.5,
          fade_out: 1.0,
          duck_under_speech: false,
        },
      ],
    };

    const issues = auditAudioMix(tl, assets);
    expect(issues.length).toBe(2);
    expect(issues.some((i) => /unmuted sourced B-roll/i.test(i.observation))).toBe(true);
    expect(issues.some((i) => /duck_under_speech disabled/i.test(i.observation))).toBe(true);

    // Muting sourced B-roll + enabling ducking resolves all audio mix alerts cleanly
    const fixedTl: Timeline = {
      ...tl,
      video_clips: [{ ...tl.video_clips[0]!, volume: 0 }],
      audio_clips: [tl.audio_clips[0]!, { ...tl.audio_clips[1]!, duck_under_speech: true }],
    };
    expect(auditAudioMix(fixedTl, assets)).toEqual([]);
  });

  it("repackV1Timeline preserves A1 voiceover & later overlays, and auditCustomCanvasCode catches invalid JS syntax", () => {
    const proj = makeProject();
    const tl: Timeline = {
      ...proj.branches.main!,
      video_clips: [
        {
          id: "c1",
          asset_id: "p01",
          track: 1,
          timeline_start: 1.5,
          duration: 3.0,
          source_in: 0,
          motion: { start_scale: 1, end_scale: 1.04, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
          transition_in: "cut",
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0.85,
          label: "Short V1",
          alternatives: [],
        },
      ],
      audio_clips: [
        {
          id: "au_vo",
          asset_id: "a01",
          track: 1,
          timeline_start: 0,
          duration: 18.5,
          source_in: 0,
          volume: 1,
          fade_in: 0.05,
          fade_out: 0.1,
          duck_under_speech: false,
        },
      ],
      overlays: [
        {
          id: "ov_late",
          kind: "title",
          timeline_start: 10,
          duration: 4,
          text: "Outro Card",
          subtext: null,
          x: 0.5,
          y: 0.5,
          font_size: 56,
          color: "#ffffff",
          bg_color: "transparent",
          animation: "fade",
        },
        {
          id: "ov_broken",
          kind: "custom_canvas",
          timeline_start: 0.5,
          duration: 2.5,
          text: "Broken JS",
          subtext: null,
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#ffffff",
          bg_color: "transparent",
          animation: "fade",
          render_code: "ctx.fillRect(0, 0, w, ; // broken syntax",
        },
      ],
    };

    const repacked = repackV1Timeline(tl, true);
    expect(repacked.video_clips[0]!.timeline_start).toBe(0);
    // Voiceover duration & later overlays MUST NOT be truncated or deleted
    expect(repacked.audio_clips[0]!.duration).toBe(18.5);
    expect(repacked.overlays.some((o) => o.id === "ov_late")).toBe(true);

    // Invalid JS syntax in custom_canvas must be caught as critical!
    const canvasAudit = auditCustomCanvasCode(repacked);
    expect(canvasAudit.some((i) => i.severity === "critical" && /invalid JavaScript syntax/i.test(i.observation))).toBe(true);
  });

  it("preserves trailing commas inside quoted strings in parseRelaxedJson and skips prose braces in extractFirstJsonObject", () => {
    const withJsTrailing = `{
      "render_code": "const arr = [1, 2, ]; const obj = { a: 1, }; ctx.fillRect(0, 0, w, h);",
      "duration": 3.5,
    }`;
    const parsed = parseRelaxedJson<{ render_code: string; duration: number }>(withJsTrailing);
    expect(parsed.render_code).toBe(
      "const arr = [1, 2, ]; const obj = { a: 1, }; ctx.fillRect(0, 0, w, h);"
    );
    expect(parsed.duration).toBe(3.5);

    const proseWithBraces = `Plan {v1} note {draft}: {"thought": "ready", "final_reply": "Done"}`;
    const extracted = extractFirstJsonObject(proseWithBraces);
    expect(extracted).toBe('{"thought": "ready", "final_reply": "Done"}');

    const fencedInProse = `Draft {v1}\n\`\`\`json\n{"thought": "from fence", "ok": true}\n\`\`\`\nTrailing {x}`;
    expect(extractFirstJsonObject(fencedInProse)).toBe('{"thought": "from fence", "ok": true}');

    // Tool result payload capping preserves short payloads and truncates oversized payloads with clear marker
    expect(capToolResultContent('{"ok":true}')).toBe('{"ok":true}');
    const oversized = "x".repeat(20_000);
    const capped = capToolResultContent(oversized);
    expect(capped.length).toBeLessThanOrEqual(14_000);
    expect(capped).toContain("TRUNCATED");
  });

  it("retries transient HTTP 429/503 with Retry-After support and formats 401/404/network errors cleanly", async () => {
    let attempts = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attempts++;
      if (attempts === 1) {
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "0" } });
      }
      if (attempts === 2) {
        return new Response("service unavailable", { status: 503, headers: { "Retry-After": "0" } });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "Recovered OK" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    try {
      const okText = await chatCompletionText(
        { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "m1" },
        [{ role: "user", content: "hi" }]
      );
      expect(okText).toBe("Recovered OK");
      expect(attempts).toBe(3);

      fetchSpy.mockResolvedValueOnce(
        new Response('{"error":{"message":"bad key"}}', { status: 401 })
      );
      await expect(
        chatCompletionText(
          { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "bad", model: "m1" },
          [{ role: "user", content: "hi" }]
        )
      ).rejects.toThrow(/API 401: Unauthorized.*API key.*bad key/);

      fetchSpy.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      await expect(
        chatCompletionText(
          { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "m1" },
          [{ role: "user", content: "hi" }]
        )
      ).rejects.toThrow(/Network error contacting.*Failed to fetch/);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("recognizes motion-physics/app-UI helpers in Critic, gates stinger titles on duration < 1.8s, prefers visionModel, and validates strict tool schemas", async () => {
    const proj = makeProject();
    const tl: Timeline = {
      ...proj.branches.main!,
      video_clips: [],
      overlays: [
        {
          id: "m1",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 3.2,
          text: "Flash Memory Architecture",
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#fff",
          bg_color: "transparent",
          render_code: "fx.appMockup(100, 100, w - 200, h - 200, { title: 'App' });",
        },
        {
          id: "m2",
          kind: "custom_canvas",
          timeline_start: 3.5,
          duration: 3.5,
          text: "Bounce Physics Study",
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#fff",
          bg_color: "transparent",
          render_code: "const b = fx.bouncePhysics(t, { height: 280 }); fx.kineticType('BOUNCE', w/2, h/2, t, {});",
        },
        {
          id: "st1",
          kind: "custom_canvas",
          timeline_start: 7.0,
          duration: 0.9,
          text: "Flash Transition",
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#fff",
          bg_color: "transparent",
          render_code: "ctx.fillRect(0, 0, w, h);",
        },
      ],
    };

    const picks = pickInspectionTimestamps(tl, proj);
    expect(picks.some((m) => m.label.includes("Flash Memory"))).toBe(true);
    expect(picks.some((m) => m.label.includes("Bounce Physics"))).toBe(true);

    // Verify critic prefers cfg.visionModel over cfg.model
    let requestedModel = "";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      requestedModel = String(body.model || "");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  subscores: { typography: 92, composition: 90, graphics_craft: 91, motion_flow: 90, prompt_fidelity: 92 },
                  overall_score: 91,
                  verdict: "ship",
                  summary: "Clean render.",
                  strengths: ["Crisp"],
                  issues: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    try {
      await critiqueRenderedFrames(
        { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "text-model", visionModel: "vision-model-pro" },
        proj,
        tl,
        [{ timestamp_sec: 1.5, label: "Panel 1", data_url: "data:image/jpeg;base64,AAA" }]
      );
      expect(requestedModel).toBe("vision-model-pro");
    } finally {
      fetchSpy.mockRestore();
    }

    // Verify tool schemas: edit_overlays has import_subtitles & edit_video_clips motion has explicit types
    const toolDefs = buildDirectorToolDefinitions({
      project: proj,
      timeline: tl,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    });
    const ovSchema = toolDefs.find((t) => t.function.name === "edit_overlays")!.function.parameters as any;
    expect(ovSchema.properties.ops.items.properties.op.enum).toContain("import_subtitles");
    expect(ovSchema.properties.ops.items.properties.asset_id).toBeDefined();
    expect(ovSchema.properties.ops.items.properties.cues).toBeDefined();
    expect(ovSchema.properties.ops.items.properties.replace_existing).toBeDefined();

    const vidSchema = toolDefs.find((t) => t.function.name === "edit_video_clips")!.function.parameters as any;
    expect(Array.isArray(vidSchema.properties.ops.items.properties.motion.anyOf)).toBe(true);
  });
});
