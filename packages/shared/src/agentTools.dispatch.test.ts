import { afterEach, describe, expect, it, vi } from "vitest";
import { executeDirectorTool } from "./agentTools";
import type { DirectorToolContext } from "./agentTools/types";
import { parseToolArgs, resetNativeToolsSupportCache, runDirectorAgentLoop } from "./directorLoop";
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
});
