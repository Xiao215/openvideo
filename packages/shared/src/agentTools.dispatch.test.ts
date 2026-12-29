import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDirectorToolDefinitions, executeDirectorTool } from "./agentTools";
import type { DirectorToolContext } from "./agentTools/types";
import { parseToolArgs, resetNativeToolsSupportCache, runDirectorAgentLoop } from "./directorLoop";
import type { ReferenceVideoFingerprint, StyleBlueprint } from "./types";
import {
  makeAsset,
  makeAudioClip,
  makeOverlay,
  makeProject,
  makeTimeline,
  makeVideoClip,
  TEST_OPENAI_CONFIG,
} from "./test/fixtures";

function makeCtx(overrides: Partial<DirectorToolContext> = {}): DirectorToolContext {
  const v01 = makeAsset({
    id: "v01",
    kind: "video",
    filename: "interview.mp4",
    duration_sec: 16,
    signals: {
      visual_caption: "Host speaking at studio desk",
      audio_class: "speech",
      speech_segments: [{ start: 0.5, end: 14.5 }],
      transcript: "Hello everyone welcome to the Tokyo studio tour today",
      transcript_words: [
        { word: "Hello", start: 0.5, end: 0.9 },
        { word: "Tokyo", start: 4.0, end: 4.5 },
        { word: "studio", start: 4.6, end: 5.1 },
      ],
      tags: ["studio", "host"],
    },
  });
  const p01 = makeAsset({
    id: "p01",
    kind: "photo",
    filename: "tokyo_skyline.jpg",
    signals: {
      visual_caption: "Tokyo skyline at dusk with neon towers",
      tags: ["tokyo", "city", "broll"],
    },
  });
  const d01 = makeAsset({
    id: "d01",
    kind: "data",
    filename: "notes.srt",
    duration_sec: 0,
    data_preview: "1\n00:00:00,500 --> 00:00:02,500\nTokyo opening line\n\n2\n00:00:03,000 --> 00:00:05,000\nStudio walkthrough",
    signals: { tags: ["data", "srt"] },
  });
  const bgm = makeAsset({
    id: "a01",
    kind: "audio",
    filename: "score.mp3",
    duration_sec: 30,
  });
  const tl = makeTimeline({
    video_clips: [
      makeVideoClip({ id: "c01", asset_id: "v01", timeline_start: 0, duration: 10, source_in: 0 }),
    ],
    audio_clips: [
      makeAudioClip({ id: "au01", asset_id: "a01", track: 2, timeline_start: 0, duration: 10 }),
    ],
    overlays: [
      makeOverlay({ id: "ov01", kind: "title", timeline_start: 0.5, duration: 2.5, text: "Intro" }),
    ],
  });
  const project = makeProject({
    assets: [v01, p01, d01, bgm],
    branches: { main: tl },
  });
  return {
    project,
    timeline: structuredClone(tl),
    activePin: null,
    allowDialogue: true,
    sourcedResources: [],
    pendingVisualFrames: [],
    toolLog: [],
    ...overrides,
  };
}

describe("executeDirectorTool Round-2 dispatch & guard coverage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("handles read/inspection tools, unknown tools, and top-level error catching cleanly", async () => {
    const ctx = makeCtx();

    const overview = await executeDirectorTool(ctx, "get_timeline_overview", {});
    expect(overview.ok).toBe(true);
    expect(JSON.stringify(overview.data)).toContain("c01");

    const search = await executeDirectorTool(ctx, "search_project_media", { query: "Tokyo skyline" });
    expect(search.ok).toBe(true);
    expect((search.data.matches as Array<{ id: string }>).map((m) => m.id)).toContain("p01");

    const assetDet = await executeDirectorTool(ctx, "inspect_asset_details", { asset_ids: ["v01", "nope"] });
    expect(assetDet.ok).toBe(true);
    const details = assetDet.data.assets as Array<{ id: string; error?: string }>;
    expect(details[0]?.id).toBe("v01");
    expect(details[1]?.error).toBeTruthy();

    const itemDet = await executeDirectorTool(ctx, "inspect_item_details", { ids: ["ov01", "ghost"] });
    expect(itemDet.ok).toBe(true);
    const items = itemDet.data.items as Array<{ id?: string; error?: string }>;
    expect(items.some((it) => it.id === "ov01")).toBe(true);
    expect(items.some((it) => Boolean(it.error))).toBe(true);

    const unknownTool = await executeDirectorTool(ctx, "nonexistent_tool", {});
    expect(unknownTool.ok).toBe(false);
    expect(String(unknownTool.data.error)).toContain("Unknown tool");

    // Top-level catch wraps unexpected host exceptions into structured { ok: false }
    ctx.hosts = {
      browseLocalFolder: async () => {
        throw new Error("permission denied");
      },
    };
    const caught = await executeDirectorTool(ctx, "browse_local_folder", { dir_path: "/secret" });
    expect(caught.ok).toBe(false);
    expect(String(caught.data.error)).toContain("permission denied");
  });

  it("handles read_data_asset pagination/zero-match bounds, browse_local_folder, import_local_media, and index_project_media", async () => {
    const ctx = makeCtx();

    // Local fallback: matching query + subtitle parsing
    const found = await executeDirectorTool(ctx, "read_data_asset", {
      asset_id: "d01",
      query: "Tokyo",
      parse_subtitles: true,
    });
    expect(found.ok).toBe(true);
    expect(found.data.totalLines).toBe(1);
    expect(found.data.startLine).toBe(1);
    expect(found.data.endLine).toBe(1);
    expect((found.data.cues as unknown[]).length).toBe(2);

    // Local fallback: zero matches MUST NOT return inverted startLine: 1, endLine: 0
    const zeroMatch = await executeDirectorTool(ctx, "read_data_asset", {
      asset_id: "d01",
      query: "no_such_phrase_xyz",
    });
    expect(zeroMatch.ok).toBe(true);
    expect(zeroMatch.data.totalLines).toBe(0);
    expect(zeroMatch.data.startLine).toBe(0);
    expect(zeroMatch.data.endLine).toBe(0);

    // Missing host hooks fail gracefully
    expect((await executeDirectorTool(ctx, "browse_local_folder", { dir_path: "/tmp" })).ok).toBe(false);
    expect((await executeDirectorTool(ctx, "import_local_media", { paths: ["/tmp/a.mp4"] })).ok).toBe(false);
    expect((await executeDirectorTool(ctx, "index_project_media", {})).ok).toBe(false);

    // Connected import_local_media & index_project_media update ctx.project
    const newAsset = makeAsset({ id: "p99", kind: "photo", filename: "added.png" });
    ctx.hosts = {
      importLocalMedia: async () => ({
        ok: true,
        project: { ...ctx.project, assets: [...ctx.project.assets, newAsset] },
        assets: [newAsset],
      }),
      indexProjectMedia: async () => ({
        project: ctx.project,
        captionedCount: 1,
        keyframedVideosCount: 1,
        summary: "Indexed 1 visual asset",
      }),
    };
    const imp = await executeDirectorTool(ctx, "import_local_media", { paths: ["/tmp/added.png"] });
    expect(imp.ok).toBe(true);
    expect(ctx.project.assets.some((a) => a.id === "p99")).toBe(true);

    const idx = await executeDirectorTool(ctx, "index_project_media", { asset_ids: ["v01"] });
    expect(idx.ok).toBe(true);
  });

  it("validates cut_transcript_or_silences, auto_match_broll, find_and_fork_highlights, scout_online_media, VO & SFX finite guards", async () => {
    const ctx = makeCtx();

    // Negative start_sec MUST be rejected
    const negCut = await executeDirectorTool(ctx, "cut_transcript_or_silences", {
      mode: "delete_range",
      start_sec: -2,
      end_sec: 1,
    });
    expect(negCut.ok).toBe(false);

    // Valid transcript cut ripples timeline shorter
    const okCut = await executeDirectorTool(ctx, "cut_transcript_or_silences", {
      mode: "delete_range",
      start_sec: 2,
      end_sec: 4,
    });
    expect(okCut.ok).toBe(true);
    const v1Dur = ctx.timeline.video_clips
      .filter((c) => c.track === 1)
      .reduce((acc, c) => acc + c.duration, 0);
    expect(v1Dur).toBeLessThan(10);
    expect(ctx.timeline.video_clips.filter((c) => c.track === 1).length).toBe(2);

    // auto_match_broll & find_and_fork_highlights
    const broll = await executeDirectorTool(ctx, "auto_match_broll", {});
    expect(typeof broll.ok).toBe("boolean");

    const hi = await executeDirectorTool(ctx, "find_and_fork_highlights", {
      action: "find",
      max_count: 2,
    });
    expect(typeof hi.ok).toBe("boolean");

    // scout_online_media missing host -> graceful error; empty tasks -> error
    expect((await executeDirectorTool(ctx, "scout_online_media", { tasks: [{ kind: "video", query: "city", role: "broll" }] })).ok).toBe(false);

    let capturedVoReq: unknown = null;
    let capturedSfxReq: unknown = null;
    const voAsset = makeAsset({ id: "a_vo", kind: "audio", filename: "vo.wav", duration_sec: 4 });
    const sfxAsset = makeAsset({ id: "a_sfx", kind: "audio", filename: "sfx.wav", duration_sec: 2 });
    ctx.hosts = {
      scoutMedia: async () => ({
        project: ctx.project,
        imported: [],
        notes: ["done"],
      }),
      synthesizeVoiceover: async (req) => {
        capturedVoReq = req;
        return {
          project: { ...ctx.project, assets: [...ctx.project.assets, voAsset] },
          asset: voAsset,
          cues: [{ text: "Welcome", start_sec: 0, end_sec: 3.5 }],
          total_duration_sec: 4.0,
        };
      },
      synthesizeSfx: async (req) => {
        capturedSfxReq = req;
        return {
          project: { ...ctx.project, assets: [...ctx.project.assets, sfxAsset] },
          asset: sfxAsset,
          duration_sec: 2.0,
          cue_count: req.cues.length,
        };
      },
    };

    expect((await executeDirectorTool(ctx, "scout_online_media", { tasks: [] })).ok).toBe(false);

    // NaN speed / NaN SFX numeric props MUST be stripped to undefined instead of poisoning host calls
    const voRes = await executeDirectorTool(ctx, "synthesize_voiceover", {
      voice: "auto",
      speed: Number.NaN,
      segments: [{ start_sec: 0, text: "Welcome" }],
    });
    expect(voRes.ok).toBe(true);
    expect((capturedVoReq as { speed?: number }).speed).toBeUndefined();

    const sfxRes = await executeDirectorTool(ctx, "synthesize_sfx", {
      name: "ui_pops",
      duration_sec: Number.POSITIVE_INFINITY,
      room_reverb: Number.NaN,
      cues: [{ time_sec: Number.NaN, kind: "pop", pitch: Number.NaN, gain: Number.POSITIVE_INFINITY }],
    });
    expect(sfxRes.ok).toBe(true);
    expect((capturedSfxReq as { duration_sec?: number }).duration_sec).toBeUndefined();
    expect((capturedSfxReq as { room_reverb?: number }).room_reverb).toBeUndefined();
    expect((capturedSfxReq as { cues: Array<{ time_sec: number; pitch?: number; gain?: number }> }).cues[0]).toMatchObject({
      time_sec: 0,
      pitch: undefined,
      gain: undefined,
    });
  });

  it("rejects empty ask_clarification / propose_direction without terminating loop, and keeps manage_branches list read-only in directorLoop", async () => {
    const ctx = makeCtx();

    // Empty / invalid questions MUST fail and NOT terminateLoop
    const badClarify = await executeDirectorTool(ctx, "ask_clarification", {
      questions: [{ question: "Only 1 opt?", options: ["Yes"] }],
    });
    expect(badClarify.ok).toBe(false);
    expect(badClarify.terminateLoop).toBeUndefined();
    expect(ctx.clarify).toBeUndefined();

    // Valid clarification terminates loop cleanly
    const goodClarify = await executeDirectorTool(ctx, "ask_clarification", {
      questions: [{ question: "Pacing?", options: ["Fast", "Calm"] }],
    });
    expect(goodClarify.ok).toBe(true);
    expect(goodClarify.terminateLoop).toBe(true);
    expect(ctx.clarify?.length).toBe(1);

    // Empty execution_prompt in propose_direction MUST fail and NOT terminateLoop
    const badProp = await executeDirectorTool(ctx, "propose_direction", {
      title: "Plan",
      execution_prompt: "   ",
    });
    expect(badProp.ok).toBe(false);
    expect(badProp.terminateLoop).toBeUndefined();

    const goodProp = await executeDirectorTool(ctx, "propose_direction", {
      title: "Editorial Plan",
      execution_prompt: "Build a crisp 15s montage with chapter cards.",
    });
    expect(goodProp.ok).toBe(true);
    expect(goodProp.terminateLoop).toBe(true);

    // Unknown branch action returns ok: false
    const badBranch = await executeDirectorTool(ctx, "manage_branches", { action: "delete" });
    expect(badBranch.ok).toBe(false);
  });

  it("covers parseToolArgs edge cases, read-only manage_branches list mode, and AbortSignal cancellation in directorLoop", async () => {
    expect(parseToolArgs("")).toEqual({ ok: true, args: {} });
    expect(parseToolArgs("[]").ok).toBe(false);
    expect(parseToolArgs("null").ok).toBe(false);
    expect(parseToolArgs("42").ok).toBe(false);
    expect(parseToolArgs('{"a": 1, }')).toEqual({ ok: true, args: { a: 1 } });
    expect(parseToolArgs("not json at all").ok).toBe(false);

    resetNativeToolsSupportCache();
    const ctx = makeCtx();
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        call += 1;
        if (call === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "",
                    tool_calls: [
                      {
                        id: "tc_br",
                        type: "function",
                        function: { name: "manage_branches", arguments: '{"action":"list"}' },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "You currently have 1 branch: main." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const res = await runDirectorAgentLoop(
      TEST_OPENAI_CONFIG,
      ctx.project,
      "What branches exist?",
      { start: 0, end: 10 },
      null,
      { autonomy: "autopilot" }
    );
    expect(res.mode).toBe("answer");
    expect(res.reply).toContain("main");

    // Pre-aborted signal immediately aborts without issuing network calls
    const ac = new AbortController();
    ac.abort();
    await expect(
      runDirectorAgentLoop(TEST_OPENAI_CONFIG, ctx.project, "Edit", { start: 0, end: 10 }, null, {
        signal: ac.signal,
      })
    ).rejects.toThrow(/abort/i);
  });

  it("supports privacy_blur creation and updates in edit_overlays while preserving privacy_style, blur_strength, and motion_track", async () => {
    const ctx = makeCtx();
    const added = await executeDirectorTool(ctx, "edit_overlays", {
      ops: [
        {
          op: "add",
          id: "ov_blur_1",
          kind: "privacy_blur",
          timeline_start: 1.0,
          duration: 3.5,
          text: "Email header",
          x: 0.04,
          y: 0.96,
          box_width: 0.22,
          box_height: 0.06,
          privacy_style: "gaussian",
          blur_strength: 0.85,
          motion_track: [
            { time_sec: 0, x: 0.04, y: 0.96 },
            { time_sec: 2.0, x: 0.25, y: 0.92, box_width: 0.24, box_height: 0.07 },
          ],
        },
      ],
    });
    expect(added.ok).toBe(true);
    const created = ctx.timeline.overlays.find((o) => o.id === "ov_blur_1");
    expect(created).toBeDefined();
    expect(created!.kind).toBe("privacy_blur");
    expect(created!.x).toBe(0.04);
    expect(created!.y).toBe(0.96);
    expect(created!.box_height).toBe(0.06);
    expect(created!.privacy_style).toBe("gaussian");
    expect(created!.blur_strength).toBe(0.85);
    expect(created!.motion_track).toHaveLength(2);

    // Updating timing preserves privacy_style, blur_strength, and motion_track
    const updated = await executeDirectorTool(ctx, "edit_overlays", {
      ops: [{ op: "update", id: "ov_blur_1", timeline_start: 2.0 }],
    });
    expect(updated.ok).toBe(true);
    const afterUpdate = ctx.timeline.overlays.find((o) => o.id === "ov_blur_1");
    expect(afterUpdate!.timeline_start).toBe(2.0);
    expect(afterUpdate!.privacy_style).toBe("gaussian");
    expect(afterUpdate!.blur_strength).toBe(0.85);
    expect(afterUpdate!.motion_track).toHaveLength(2);
  });

  it("executes assemble_best_takes across multi-take groups, attaches DuelCards, persists take_group, and guards missing/single takes", async () => {
    // 1. Single take only -> clear error instructing to transcribe or use edit_clips
    const singleCtx = makeCtx();
    const singleRes = await executeDirectorTool(singleCtx, "assemble_best_takes", {});
    expect(singleRes.ok).toBe(false);
    expect(String(singleRes.data.error)).toMatch(/single takes|transcribe/i);

    // 2. Multi-take happy path
    const take1 = makeAsset({
      id: "t1",
      kind: "video",
      filename: "intro_take1.mp4",
      duration_sec: 7,
      signals: {
        quality_score: 52,
        sharpness: 50,
        brightness: 0.2,
        transcript: "Um welcome uh back everyone today we review the compact desk microphone setup",
        transcript_words: [
          { word: "Um", start: 0.1, end: 0.4, filler: true },
          { word: "welcome", start: 0.5, end: 0.9 },
          { word: "uh", start: 2.8, end: 3.1, filler: true },
          { word: "back", start: 3.2, end: 3.6 },
          { word: "everyone", start: 3.7, end: 4.1 },
          { word: "today", start: 4.2, end: 4.6 },
          { word: "we", start: 4.7, end: 4.9 },
          { word: "review", start: 5.0, end: 5.4 },
          { word: "microphone", start: 5.5, end: 6.1 },
        ],
      },
    });
    const take2 = makeAsset({
      id: "t2",
      kind: "video",
      filename: "intro_take2.mp4",
      duration_sec: 5,
      signals: {
        quality_score: 92,
        sharpness: 90,
        brightness: 0.5,
        transcript: "Welcome back everyone today we review the compact desk microphone setup",
        transcript_words: [
          { word: "Welcome", start: 0.1, end: 0.5 },
          { word: "back", start: 0.55, end: 0.85 },
          { word: "everyone", start: 0.9, end: 1.3 },
          { word: "today", start: 1.35, end: 1.7 },
          { word: "we", start: 1.75, end: 1.95 },
          { word: "review", start: 2.0, end: 2.4 },
          { word: "the", start: 2.45, end: 2.65 },
          { word: "compact", start: 2.7, end: 3.1 },
          { word: "desk", start: 3.15, end: 3.45 },
          { word: "microphone", start: 3.5, end: 4.0 },
          { word: "setup", start: 4.05, end: 4.4 },
        ],
      },
    });
    const tl = makeTimeline({ video_clips: [], audio_clips: [], overlays: [] });
    const ctx = makeCtx({
      project: makeProject({ assets: [take1, take2], branches: { main: tl } }),
      timeline: structuredClone(tl),
    });

    const toolNames = buildDirectorToolDefinitions(ctx).map((t) => t.function.name);
    expect(toolNames).toContain("assemble_best_takes");

    const res = await executeDirectorTool(ctx, "assemble_best_takes", {
      asset_ids: ["t1", "t2"],
      include_duel_cards: true,
    });
    expect(res.ok).toBe(true);
    expect(res.data.selected_asset_ids).toEqual(["t2"]);
    expect(res.data.duel_card_count).toBe(1);
    expect(ctx.timeline.video_clips[0]?.asset_id).toBe("t2");
    expect(ctx.timeline.video_clips[0]?.alternatives).toEqual(["t1"]);
    expect(ctx.project.duel_cards).toHaveLength(1);
    expect(ctx.project.assets.find((a) => a.id === "t1")?.signals.take_group).toBeTruthy();
    expect(ctx.project.assets.find((a) => a.id === "t2")?.signals.take_group).toBeTruthy();

    // Locked V1 rejects assembly cleanly
    ctx.timeline.track_states = { V1: { locked: true } };
    const lockedRes = await executeDirectorTool(ctx, "assemble_best_takes", {});
    expect(lockedRes.ok).toBe(false);
    expect(String(lockedRes.data.error)).toContain("locked");
  });

  it("executes localize_timeline extract (read-only) and apply (branch fork, overlay patches, TTS synthesis, captions)", async () => {
    const ctx = makeCtx();
    const extracted = await executeDirectorTool(ctx, "localize_timeline", { mode: "extract" });
    expect(extracted.ok).toBe(true);
    expect(extracted.readOnly).toBe(true);
    expect((extracted.data.overlays as unknown[]).length).toBe(1);
    expect((extracted.data.speech_segments as unknown[]).length).toBe(1);

    // Invalid args
    expect((await executeDirectorTool(ctx, "localize_timeline", { mode: "bogus" })).ok).toBe(false);
    expect((await executeDirectorTool(ctx, "localize_timeline", { mode: "apply" })).ok).toBe(false);

    // Apply with voiceover synthesis host & speed clamping
    const synthCalls: Array<{ speed?: number; text: string }> = [];
    const dubAsset = makeAsset({
      id: "a_dub_ja",
      kind: "audio",
      filename: "dub_ja.wav",
      duration_sec: 4.2,
      signals: {
        audio_class: "speech",
        transcript: "こんにちは皆さん",
        transcript_words: [
          { word: "こんにちは", start: 0.1, end: 1.8 },
          { word: "皆さん", start: 1.9, end: 3.6 },
        ],
      },
    });
    ctx.hosts = {
      synthesizeVoiceover: async (req) => {
        synthCalls.push({ speed: req.speed, text: req.segments[0]?.text ?? "" });
        return {
          project: { ...ctx.project, assets: [...ctx.project.assets, dubAsset] },
          asset: dubAsset,
          cues: [{ text: "こんにちは皆さん", start_sec: 0, end_sec: 4.2, duration_sec: 4.2 }],
          total_duration_sec: 4.2,
        };
      },
    };

    const applied = await executeDirectorTool(ctx, "localize_timeline", {
      mode: "apply",
      language: "ja",
      overlay_translations: [{ overlay_id: "ov01", text: "イントロ" }],
      voiceover_segments: [
        { timeline_start: 0, target_duration_sec: 4, text: "こんにちは皆さん", speed: 2.5 },
      ],
      generate_captions: true,
      caption_style: "clean",
    });

    expect(applied.ok).toBe(true);
    expect(applied.readOnly).toBeUndefined();
    expect(applied.data.branch_name).toBe("dub-ja");
    expect(applied.data.updated_overlays).toBe(1);
    expect(applied.data.updated_audio_clips).toBe(1);
    expect(Number(applied.data.generated_captions)).toBeGreaterThan(0);
    // Speed clamped to 1.35 max
    expect(synthCalls[0]?.speed).toBe(1.35);
    // Branch forked cleanly without mutating main
    expect(ctx.branchForked).toBe("dub-ja");
    expect(ctx.project.active_branch).toBe("dub-ja");
    expect(ctx.project.branches.main?.overlays[0]?.text).toBe("Intro");
    expect(ctx.timeline.overlays.find((o) => o.id === "ov01")?.text).toBe("イントロ");
  });

  it("executes analyze_reference_video (analyze with contact sheet, save_recipe, list_recipes) and handles missing hooks", async () => {
    const ctx = makeCtx();
    // Missing host hooks fail gracefully
    expect((await executeDirectorTool(ctx, "analyze_reference_video", { action: "list_recipes" })).ok).toBe(false);
    expect((await executeDirectorTool(ctx, "analyze_reference_video", { action: "analyze", file_path: "/ref.mp4" })).ok).toBe(false);
    expect((await executeDirectorTool(ctx, "analyze_reference_video", { action: "analyze" })).ok).toBe(false);

    const sampleFp: ReferenceVideoFingerprint = {
      source_path: "/refs/ref_cut.mp4",
      filename: "ref_cut.mp4",
      width: 1920,
      height: 1080,
      aspect_ratio: "16:9",
      duration_sec: 30,
      fps: 30,
      shot_count: 10,
      cut_timestamps: [2.5, 5.2, 8.1],
      avg_shot_sec: 3.0,
      median_shot_sec: 2.8,
      min_shot_sec: 1.5,
      max_shot_sec: 4.5,
      cuts_per_minute: 20,
      opening_5s_cuts: 1,
      avg_brightness: 0.48,
      avg_contrast: 0.6,
      avg_saturation: 0.5,
      warmth_bias: 0.1,
      dark_frame_ratio: 0.1,
      bright_frame_ratio: 0.1,
      dominant_palette: ["#1e293b", "#f8fafc"],
      has_audio: true,
      bpm: 120,
      audio_class: "speech",
      speech_ratio: 0.7,
      pause_count: 4,
      avg_pause_sec: 0.4,
      energy_dynamic_range: 0.5,
      contact_sheet_path: "/refs/sheet.jpg",
      sampled_timestamps: [1, 10, 20],
    };
    const savedRecipes: StyleBlueprint[] = [];
    const seenMaxFrames: Array<number | undefined> = [];
    ctx.hosts = {
      analyzeReferenceVideo: async (opts) => {
        seenMaxFrames.push(opts.maxFrames);
        return {
          fingerprint: sampleFp,
          contactSheetDataUrl: "data:image/jpeg;base64,REF_SHEET",
        };
      },
      saveStyleRecipe: async (bp) => {
        savedRecipes.push(bp);
        return bp;
      },
      listStyleRecipes: async () => savedRecipes,
    };

    const toolNames = buildDirectorToolDefinitions(ctx).map((t) => t.function.name);
    expect(toolNames).toContain("analyze_reference_video");

    // save_recipe before analyze errors cleanly
    const earlySave = await executeDirectorTool(ctx, "analyze_reference_video", {
      action: "save_recipe",
      recipe_name: "Too Early",
    });
    expect(earlySave.ok).toBe(false);

    // analyze (read-only) attaches contact sheet frame, clamps max_frames to 3..12, and caches fingerprint
    const analyzed = await executeDirectorTool(ctx, "analyze_reference_video", {
      action: "analyze",
      file_path: "/refs/ref_cut.mp4",
      max_frames: 20,
    });
    expect(analyzed.ok).toBe(true);
    expect(analyzed.readOnly).toBe(true);
    expect(seenMaxFrames[0]).toBe(12);
    expect(String(analyzed.data.summary_markdown)).toContain("ref_cut.mp4");
    expect(analyzed.frames).toHaveLength(1);
    expect(analyzed.frames?.[0]?.data_url).toBe("data:image/jpeg;base64,REF_SHEET");
    expect(ctx.pendingVisualFrames).toHaveLength(1);
    expect(ctx.lastReferenceFingerprint?.filename).toBe("ref_cut.mp4");

    // save_recipe uses cached fingerprint
    const saved = await executeDirectorTool(ctx, "analyze_reference_video", {
      action: "save_recipe",
      recipe_name: "Crisp 3s Cadence",
      editorial_notes: { pacing_summary: "3-second cuts with crisp audio breathing room" },
      tags: ["explainer"],
    });
    expect(saved.ok).toBe(true);
    expect(saved.readOnly).toBeUndefined();
    expect(savedRecipes).toHaveLength(1);

    // list_recipes (read-only) returns saved blueprint
    const listed = await executeDirectorTool(ctx, "analyze_reference_video", {
      action: "list_recipes",
    });
    expect(listed.ok).toBe(true);
    expect(listed.readOnly).toBe(true);
    expect(listed.data.count).toBe(1);
    expect(JSON.stringify(listed.data.recipes)).toContain("Crisp 3s Cadence");
  });

  it("executes detect_and_redact_privacy sample (asset & timeline) and apply modes cleanly", async () => {
    const ctx = makeCtx();
    // Missing hooks & bad args
    expect((await executeDirectorTool(ctx, "detect_and_redact_privacy", { mode: "sample" })).ok).toBe(false);
    expect((await executeDirectorTool(ctx, "detect_and_redact_privacy", { mode: "apply", regions: [] })).ok).toBe(false);
    expect(
      (
        await executeDirectorTool(ctx, "detect_and_redact_privacy", {
          mode: "apply",
          regions: [{ label: "Bad", start_sec: 0, end_sec: 2, x: -5, y: 0.5, box_width: 0.2, box_height: 0.1 }],
        })
      ).ok
    ).toBe(false);

    ctx.hosts = {
      inspectAssetFrames: async ({ assetId }) => ({
        dataUrl: `data:image/jpeg;base64,ASSET_${assetId}`,
        timestamps: [1, 3, 5],
        label: `Source ${assetId}`,
      }),
      captureFrames: async (_tl, timestamps) =>
        timestamps.map((t) => ({
          timestamp_sec: t,
          label: `TL ${t}s`,
          data_url: `data:image/jpeg;base64,TL_${t}`,
        })),
    };

    const sampleAsset = await executeDirectorTool(ctx, "detect_and_redact_privacy", {
      mode: "sample",
      asset_id: "v01",
      count: 3,
    });
    expect(sampleAsset.ok).toBe(true);
    expect(sampleAsset.readOnly).toBe(true);
    expect(sampleAsset.frames?.[0]?.data_url).toBe("data:image/jpeg;base64,ASSET_v01");

    const sampleTimeline = await executeDirectorTool(ctx, "detect_and_redact_privacy", {
      mode: "sample",
      start_sec: 0,
      end_sec: 8,
      count: 2,
    });
    expect(sampleTimeline.ok).toBe(true);
    expect(sampleTimeline.readOnly).toBe(true);
    expect(sampleTimeline.frames).toHaveLength(2);

    const applied = await executeDirectorTool(ctx, "detect_and_redact_privacy", {
      mode: "apply",
      regions: [
        {
          label: "API Key",
          start_sec: 1,
          end_sec: 5,
          x: 0.5,
          y: 0.65,
          box_width: 0.3,
          box_height: 0.08,
          style: "pixelate",
          strength: 0.8,
          track: [
            { time_sec: 0, x: 0.5, y: 0.65 },
            { time_sec: 4, x: 0.55, y: 0.62 },
          ],
        },
      ],
    });
    expect(applied.ok).toBe(true);
    expect(applied.readOnly).toBeUndefined();
    expect(applied.data.created_count).toBe(1);
    const blurOvs = ctx.timeline.overlays.filter((o) => o.kind === "privacy_blur");
    expect(blurOvs).toHaveLength(1);
    expect(blurOvs[0]!.blur_strength).toBe(0.8);
    expect(blurOvs[0]!.motion_track).toHaveLength(2);

    // replace_existing: true replaces prior privacy_blur overlays while preserving title overlays
    const replaced = await executeDirectorTool(ctx, "detect_and_redact_privacy", {
      mode: "apply",
      replace_existing: true,
      regions: [
        {
          label: "License Plate",
          start_sec: 2,
          end_sec: 4,
          x: 0.3,
          y: 0.7,
          box_width: 0.18,
          box_height: 0.09,
          style: "solid",
        },
      ],
    });
    expect(replaced.ok).toBe(true);
    const afterReplace = ctx.timeline.overlays.filter((o) => o.kind === "privacy_blur");
    expect(afterReplace).toHaveLength(1);
    expect(afterReplace[0]!.text).toBe("License Plate");
    expect(afterReplace[0]!.privacy_style).toBe("solid");
    expect(ctx.timeline.overlays.some((o) => o.id === "ov01")).toBe(true);
  });

  it("treats localize_timeline(extract) as read-only in runDirectorAgentLoop (returns mode='answer')", async () => {
    resetNativeToolsSupportCache();
    const ctx = makeCtx();
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        call += 1;
        if (call === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "",
                    tool_calls: [
                      {
                        id: "tc_loc_ext",
                        type: "function",
                        function: { name: "localize_timeline", arguments: '{"mode":"extract"}' },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Found 1 title overlay and 1 spoken clip ready to translate." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const res = await runDirectorAgentLoop(
      TEST_OPENAI_CONFIG,
      ctx.project,
      "What text needs to be translated?",
      { start: 0, end: 10 },
      null,
      { autonomy: "autopilot" }
    );
    expect(res.mode).toBe("answer");
    expect(res.reply).toContain("1 title overlay");
  });

  it("adaptively re-synthesizes localized voiceover once when first pass exceeds target_duration_sec * 1.12 and preserves full clip duration", async () => {
    const ctx = makeCtx();
    const calls: Array<{ speed?: number }> = [];
    const pass1Asset = makeAsset({
      id: "a_dub_pass1",
      kind: "audio",
      filename: "dub_pass1.wav",
      duration_sec: 6.0,
    });
    const pass2Asset = makeAsset({
      id: "a_dub_pass2",
      kind: "audio",
      filename: "dub_pass2.wav",
      duration_sec: 4.85,
    });

    ctx.hosts = {
      synthesizeVoiceover: async (req) => {
        calls.push({ speed: req.speed });
        if (calls.length === 1) {
          return {
            project: { ...ctx.project, assets: [...ctx.project.assets, pass1Asset] },
            asset: pass1Asset,
            cues: [{ text: "Long localized sentence", start_sec: 0, end_sec: 6.0, duration_sec: 6.0 }],
            total_duration_sec: 6.0,
          };
        }
        return {
          project: { ...ctx.project, assets: [...ctx.project.assets, pass1Asset, pass2Asset] },
          asset: pass2Asset,
          cues: [{ text: "Long localized sentence", start_sec: 0, end_sec: 4.85, duration_sec: 4.85 }],
          total_duration_sec: 4.85,
        };
      },
    };

    const res = await executeDirectorTool(ctx, "localize_timeline", {
      mode: "apply",
      language: "es",
      voiceover_segments: [
        { timeline_start: 0, target_duration_sec: 4.8, text: "Long localized sentence" },
      ],
      generate_captions: false,
    });

    expect(res.ok).toBe(true);
    // First pass used default speed (undefined => 1.0x), returned 6.0s > 4.8 * 1.12 (5.376s)
    // Second adaptive pass requested speed = clamp(1.0 * 6.0 / 4.8, 0.75, 1.35) = 1.25
    expect(calls).toHaveLength(2);
    expect(calls[0]?.speed).toBeUndefined();
    expect(calls[1]?.speed).toBe(1.25);

    // Placed A1 clip uses the re-synthesized asset and keeps its full 4.85s duration without truncation
    const a1 = ctx.timeline.audio_clips.filter((a) => a.track === 1);
    expect(a1).toHaveLength(1);
    expect(a1[0]!.asset_id).toBe("a_dub_pass2");
    expect(a1[0]!.duration).toBe(4.85);
  });

  it("returns ok=false from scout_online_media when host reports a total transport/service error", async () => {
    const ctx = makeCtx();
    ctx.hosts = {
      scoutMedia: async () => ({
        project: ctx.project,
        imported: [],
        notes: ['Scout failed for "Genshin Liyue": yt-dlp is not installed.'],
        error: "yt-dlp is not installed.",
      }),
    };
    const res = await executeDirectorTool(ctx, "scout_online_media", {
      tasks: [{ kind: "video", query: "Genshin Liyue", role: "Establishing" }],
    });
    expect(res.ok).toBe(false);
    expect(res.label).toBe("Online media scouting failed");
    expect(res.summary).toContain("yt-dlp is not installed");
  });
});
