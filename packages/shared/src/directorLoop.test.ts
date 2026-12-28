import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyVisualDailiesToAsset,
  detectRepeatedTakeGroups,
  isPlaceholderVisualCaption,
  needsVisualDailiesIndex,
  parseSubtitleCues,
  summarizeMediaForPrompt,
} from "./agent";
import {
  auditAudioMix,
  auditEditorialPacingAndOverlays,
  buildEditorialFlowSummary,
  buildSceneCaptionAlignmentSummary,
  pickInspectionTimestamps,
} from "./critic";
import {
  buildCompactTimelineOverview,
  buildDirectorToolDefinitions,
  executeDirectorTool,
  type DirectorToolContext,
} from "./agentTools";
import { computeTimelineDiff, materializeDiff } from "./diffUtils";
import {
  normalizeDirectorToolName,
  resetNativeToolsSupportCache,
  runDirectorAgentLoop,
} from "./directorLoop";
import { sanitizeToolDefinitionsForCompat } from "./openaiClient";
import type { MediaAsset, OpenAiConfig, Project, Timeline } from "./types";

function makeTestProject(): Project {
  const assets: MediaAsset[] = [
    {
      id: "v01",
      path: "/tmp/talk.mp4",
      filename: "talk.mp4",
      kind: "video",
      width: 1920,
      height: 1080,
      duration_sec: 12,
      fps: 30,
      has_audio: true,
      proxy_path: "/tmp/talk_proxy.mp4",
      thumb_path: "/tmp/talk.jpg",
      keyframes: [
        { time: 1.0, thumb_path: "/tmp/kf1.jpg", caption: "Speaker smiling at desk" },
        { time: 6.0, thumb_path: "/tmp/kf2.jpg", caption: "Speaker pointing at laptop" },
      ],
      signals: {
        sharpness: 82,
        brightness: 0.42,
        contrast: 0.55,
        saturation: 0.48,
        quality_score: 86,
        orientation: "landscape",
        scene_group: 1,
        culled: false,
        dominant_hex: "#2d3b4e",
        beats: [],
        energy_curve: [0.3, 0.7, 0.8, 0.5],
        speech_segments: [
          { start: 0.2, end: 5.0 },
          { start: 6.8, end: 11.2 },
        ],
        transcript: "Welcome um to Tokyo where trains run on time",
        transcript_words: [
          { word: "Welcome", start: 0.2, end: 0.8, filler: false },
          { word: "um", start: 0.9, end: 1.2, filler: true },
          { word: "to", start: 1.3, end: 1.5, filler: false },
          { word: "Tokyo", start: 1.6, end: 2.3, filler: false },
          { word: "where", start: 2.4, end: 2.8, filler: false },
          { word: "trains", start: 2.9, end: 3.6, filler: false },
          { word: "run", start: 3.7, end: 4.1, filler: false },
          { word: "on", start: 4.2, end: 4.5, filler: false },
          { word: "time", start: 4.6, end: 5.0, filler: false },
        ],
        focal_point: { x: 0.35, y: 0.42 },
        visual_caption: "Presenter talking about Tokyo bullet trains",
        tags: ["tokyo", "presenter", "trains"],
        lighting: "balanced",
        safe_zone: "bottom",
      },
    },
    {
      id: "p02",
      path: "/tmp/tokyo_train.jpg",
      filename: "tokyo_train.jpg",
      kind: "photo",
      width: 1920,
      height: 1080,
      duration_sec: 4,
      fps: 30,
      has_audio: false,
      proxy_path: "/tmp/tokyo_train.jpg",
      thumb_path: "/tmp/tokyo_train_t.jpg",
      signals: {
        sharpness: 91,
        brightness: 0.65,
        contrast: 0.62,
        saturation: 0.64,
        quality_score: 92,
        orientation: "landscape",
        scene_group: 2,
        culled: false,
        dominant_hex: "#4a6fa5",
        beats: [],
        energy_curve: [],
        speech_segments: [],
        focal_point: { x: 0.6, y: 0.5 },
        visual_caption: "Shinkansen bullet train arriving in Tokyo station",
        tags: ["tokyo", "trains", "station", "shinkansen"],
        lighting: "bright",
        safe_zone: "top",
      },
    },
    {
      id: "a01",
      path: "/tmp/bgm.mp3",
      filename: "bgm.mp3",
      kind: "audio",
      width: 0,
      height: 0,
      duration_sec: 45,
      fps: 0,
      has_audio: true,
      proxy_path: "/tmp/bgm.mp3",
      thumb_path: "",
      signals: {
        sharpness: 0,
        brightness: 0,
        contrast: 0,
        saturation: 0,
        quality_score: 90,
        orientation: "landscape",
        scene_group: 99,
        culled: false,
        dominant_hex: "#000000",
        beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0],
        bpm: 120,
        energy_curve: [0.2, 0.25, 0.3, 0.85, 0.9, 0.8, 0.4, 0.3],
        speech_segments: [],
        tags: ["upbeat"],
      },
    },
  ];

  const tl: Timeline = {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    color_look: "natural",
    letterbox: false,
    vignette: false,
    film_grain: 0,
    chapter_bar: false,
    sound_fx: false,
    voice_enhance: false,
    video_clips: [
      {
        id: "c01",
        asset_id: "v01",
        track: 1,
        timeline_start: 0,
        duration: 6.0,
        source_in: 0,
        motion: { start_scale: 1, end_scale: 1.04, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 1,
        label: "Intro talk",
        alternatives: [],
      },
      {
        id: "c02",
        asset_id: "p02",
        track: 1,
        timeline_start: 6.0,
        duration: 4.0,
        source_in: 0,
        motion: { start_scale: 1, end_scale: 1.08, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 0,
        label: "Train shot",
        alternatives: [],
      },
    ],
    audio_clips: [
      {
        id: "au01",
        asset_id: "a01",
        track: 2,
        timeline_start: 0,
        duration: 10.0,
        source_in: 0,
        volume: 0.8,
        fade_in: 0.5,
        fade_out: 1.2,
        duck_under_speech: true,
      },
    ],
    overlays: [],
    markers: [],
  };

  return {
    version: 1,
    name: "Tokyo Test",
    root_dir: "/tmp",
    project_dir: "/tmp/tokyo.vproj",
    assets,
    branches: { main: tl },
    active_branch: "main",
    duel_cards: [],
  };
}

function makeCtx(proj: Project, overrides?: Partial<DirectorToolContext>): DirectorToolContext {
  return {
    project: proj,
    timeline: JSON.parse(JSON.stringify(proj.branches[proj.active_branch]!)),
    allowDialogue: true,
    sourcedResources: [],
    pendingVisualFrames: [],
    toolLog: [],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetNativeToolsSupportCache();
});

describe("Phase 1 — Director Tool Registry & Patch Engine", () => {
  it("exposes all studio tools + dynamic MCP tools cleanly", () => {
    const proj = makeTestProject();
    const ctx = makeCtx(proj, {
      hosts: {
        mcpConnectors: [
          {
            id: "notion-1",
            name: "Notion",
            kind: "mcp",
            description: "Notion workspace",
            enabled: true,
            mcpUrl: "http://127.0.0.1:8080/mcp",
            authToken: "",
            status: "connected",
            tools: [{ name: "search_notes", description: "Search project briefs" }],
          },
        ],
        callMcpTool: async () => ({ items: [] }),
        captureFrames: async () => [],
      },
    });
    const defs = buildDirectorToolDefinitions(ctx);
    const names = new Set(defs.map((d) => d.function.name));

    for (const expected of [
      "get_timeline_overview",
      "inspect_asset_details",
      "inspect_item_details",
      "run_timeline_linter",
      "inspect_preview_frames",
      "remove_filler_words",
      "cut_transcript_or_silences",
      "generate_word_captions",
      "smart_auto_reframe",
      "auto_color_match",
      "auto_match_broll",
      "find_and_fork_highlights",
      "polish_pacing",
      "edit_video_clips",
      "edit_overlays",
      "edit_audio_and_style",
      "ask_clarification",
      "propose_direction",
      "mcp__notion-1__search_notes",
    ]) {
      expect(names.has(expected), `Missing tool ${expected}`).toBe(true);
    }
  });

  it("executes all deterministic Studio Tools cleanly via executeDirectorTool", async () => {
    const proj = makeTestProject();
    const ctx = makeCtx(proj);

    // 1. Remove filler words ("um")
    const rFill = await executeDirectorTool(ctx, "remove_filler_words", {});
    expect(rFill.ok).toBe(true);
    expect(Number(rFill.data.removed_count)).toBe(1);

    // 2. Generate Pop captions
    const rCap = await executeDirectorTool(ctx, "generate_word_captions", { style: "pop" });
    expect(rCap.ok).toBe(true);
    expect(Number(rCap.data.caption_count)).toBeGreaterThan(0);

    // 3. Auto color match
    const rColor = await executeDirectorTool(ctx, "auto_color_match", {});
    expect(rColor.ok).toBe(true);
    expect(Number(rColor.data.matched_count)).toBeGreaterThan(0);

    // 4. Smart Auto-Reframe to 9:16
    const rReframe = await executeDirectorTool(ctx, "smart_auto_reframe", { aspect_ratio: "9:16" });
    expect(rReframe.ok).toBe(true);
    expect(ctx.timeline.width).toBe(1080);
    expect(ctx.timeline.height).toBe(1920);

    // 5. Polish pacing
    const rPace = await executeDirectorTool(ctx, "polish_pacing", { snap_to_beats: true });
    expect(rPace.ok).toBe(true);

    // 6. Run linter
    const rLint = await executeDirectorTool(ctx, "run_timeline_linter", { autofix: true });
    expect(rLint.ok).toBe(true);
    expect((rLint.data.report as { score: number }).score).toBeGreaterThan(50);
  });

  it("performs surgical clip edits without clobbering untouched clips, and flags Canvas2D bugs immediately", async () => {
    const proj = makeTestProject();
    const ctx = makeCtx(proj);

    // Surgical update of c02 only
    const rClip = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [
        { op: "update", id: "c02", transition_in: "crossfade", transition_sec: 0.4, j_cut_sec: 0.3 },
      ],
    });
    expect(rClip.ok).toBe(true);
    expect(ctx.timeline.video_clips.find((c) => c.id === "c01")?.label).toBe("Intro talk");
    const c02 = ctx.timeline.video_clips.find((c) => c.id === "c02")!;
    expect(c02.transition_in).toBe("crossfade");
    expect(c02.j_cut_sec).toBe(0.3);

    // Add a custom_canvas overlay with a classic shadow leak -> immediately warned!
    const rOv = await executeDirectorTool(ctx, "edit_overlays", {
      ops: [
        {
          op: "add",
          id: "ov_bad",
          kind: "custom_canvas",
          timeline_start: 1.0,
          duration: 3.0,
          text: "Buggy Title",
          render_code:
            "ctx.shadowColor='rgba(0,0,0,0.8)'; ctx.shadowOffsetY=6; ctx.shadowBlur=0; ctx.fillText('Hi', 100, 100);",
        },
      ],
    });
    expect(rOv.ok).toBe(true);
    expect(Array.isArray(rOv.data.warnings)).toBe(true);
    expect((rOv.data.warnings as string[]).some((w) => w.includes("shadow"))).toBe(true);
  });

  it("dispatches connected MCP tools cleanly", async () => {
    const proj = makeTestProject();
    const mcpSpy = vi.fn(async () => ({ brief: "Focus on Shinkansen speed" }));
    const ctx = makeCtx(proj, {
      hosts: {
        mcpConnectors: [
          {
            id: "gdrive",
            name: "Google Drive",
            kind: "gdrive",
            description: "Drive",
            enabled: true,
            mcpUrl: "http://127.0.0.1:8080/mcp",
            authToken: "tok",
            status: "connected",
            tools: [{ name: "read_brief", description: "Read doc" }],
          },
        ],
        callMcpTool: mcpSpy,
      },
    });
    const res = await executeDirectorTool(ctx, "mcp__gdrive__read_brief", {
      args: { doc_id: "abc" },
    });
    expect(res.ok).toBe(true);
    expect(mcpSpy).toHaveBeenCalledTimes(1);
    expect((res.data.result as { brief: string }).brief).toContain("Shinkansen");
  });
});

describe("Phase 1 — Multi-Step Tool-Calling Director Loop & BYO-AI Fallback", () => {
  const cfg: OpenAiConfig = {
    baseUrl: "http://127.0.0.1:9999/v1",
    apiKey: "test-key",
    model: "test-director",
  };

  it("chains native tool calls across multiple turns and emits a unified TimelineDiff", async () => {
    const proj = makeTestProject();
    let turn = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      turn++;
      if (turn === 1) {
        return new Response(
          JSON.stringify({
            model: "test-director",
            choices: [
              {
                message: {
                  content: null,
                  reasoning_content: "User wants fillers removed, Pop captions, and 9:16 vertical.",
                  tool_calls: [
                    { id: "tc_1", type: "function", function: { name: "remove_filler_words", arguments: "{}" } },
                    {
                      id: "tc_2",
                      type: "function",
                      function: { name: "generate_word_captions", arguments: '{"style":"pop"}' },
                    },
                    {
                      id: "tc_3",
                      type: "function",
                      function: { name: "smart_auto_reframe", arguments: '{"aspect_ratio":"9:16"}' },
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
          model: "test-director",
          choices: [
            {
              message: {
                content: "Removed filler words, added Pop captions, and reframed to 9:16!",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const stepLabels: string[] = [];
    const res = await runDirectorAgentLoop(
      cfg,
      proj,
      "Remove my ums, add Pop captions, and convert to 9:16 Shorts",
      { start: 0, end: 10 },
      null,
      {
        autonomy: "autopilot",
        onToolStep: (lbl) => stepLabels.push(lbl),
      }
    );

    expect(res.mode).toBe("edit");
    expect(res.toolLog.map((t) => t.name)).toEqual([
      "remove_filler_words",
      "generate_word_captions",
      "smart_auto_reframe",
    ]);
    expect(res.proposed.width).toBe(1080);
    expect(res.proposed.height).toBe(1920);
    expect(res.proposed.overlays.length).toBeGreaterThan(0);
    expect(res.diff.hunks.length).toBeGreaterThan(0);
    expect(stepLabels.length).toBeGreaterThanOrEqual(3);
  });

  it("automatically falls back to Structured-JSON Tool Loop when a provider rejects native `tools`", async () => {
    const proj = makeTestProject();
    let callIdx = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callIdx++;
      if (callIdx === 1) {
        return new Response("Error: tools parameter is not supported by this model", { status: 400 });
      }
      if (callIdx === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: "Using JSON tool fallback to match color and add vignette.",
                    tool_calls: [
                      { name: "auto_color_match", arguments: {} },
                      {
                        name: "edit_audio_and_style",
                        arguments: { style: { color_look: "warm_golden", vignette: true } },
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  final_reply: "Matched clip colors and enabled Warm Golden + Vignette.",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const res = await runDirectorAgentLoop(
      cfg,
      proj,
      "Match clip colors and give it a warm golden look with vignette",
      { start: 0, end: 10 },
      null,
      { autonomy: "autopilot" }
    );

    expect(res.mode).toBe("edit");
    expect(res.usedFallbackMode).toBe("json_tools");
    expect(res.proposed.color_look).toBe("warm_golden");
    expect(res.proposed.vignette).toBe(true);
    expect(res.diff.hunks.length).toBeGreaterThan(0);
  });

  it("stops immediately when Co-Pilot calls ask_clarification with zero mutations", async () => {
    const proj = makeTestProject();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "tc_clarify",
                    type: "function",
                    function: {
                      name: "ask_clarification",
                      arguments: JSON.stringify({
                        reply: "Which animation style would you like?",
                        questions: [
                          {
                            question: "Pick a visual layer:",
                            options: ["Transition stingers", "Kinetic titles", "Data charts"],
                            recommended_index: 0,
                            recommended_reason: "Matches your fast travel cuts",
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res = await runDirectorAgentLoop(cfg, proj, "add animation", { start: 0, end: 10 }, null, {
      autonomy: "copilot",
    });

    expect(res.mode).toBe("clarify");
    expect(res.clarify?.length).toBe(1);
    expect(res.diff.hunks.length).toBe(0);
  });

  it("returns mode='answer' natively for read-only questions without nudging or mutating the timeline", async () => {
    const proj = makeTestProject();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  "Pin 1 (0.0s) points at the speaker's desk microphone, and Pin 2 (6.0s) points at the Shinkansen nose.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res = await runDirectorAgentLoop(
      cfg,
      proj,
      "what does each of the pin point at?",
      { start: 0, end: 10 },
      null,
      { autonomy: "autopilot" }
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.mode).toBe("answer");
    expect(res.diff.hunks.length).toBe(0);
    expect(res.reply).toContain("Pin 1");
    expect(res.reply).toContain("Pin 2");
  });

  it("supports on-demand index_project_media + read-only inspection returning mode='answer'", async () => {
    const proj = makeTestProject();
    let callNum = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callNum += 1;
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "tc_idx",
                      type: "function",
                      function: {
                        name: "index_project_media",
                        arguments: JSON.stringify({ include_keyframes: true }),
                      },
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
          choices: [
            {
              message: {
                content: "Your Media Bin contains a Tokyo presenter clip and a Shinkansen station photo.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const indexSpy = vi.fn(async () => ({
      project: proj,
      captionedCount: 1,
      keyframedVideosCount: 1,
      summary: "Indexed 1 shot and 1 video.",
    }));

    const res = await runDirectorAgentLoop(
      cfg,
      proj,
      "what footage do I have in my project?",
      { start: 0, end: 10 },
      null,
      {
        autonomy: "autopilot",
        hosts: { indexProjectMedia: indexSpy },
      }
    );

    expect(indexSpy).toHaveBeenCalledTimes(1);
    expect(res.mode).toBe("answer");
    expect(res.diff.hunks.length).toBe(0);
    expect(res.toolLog.map((t) => t.name)).toEqual(["index_project_media"]);
  });

  it("preserves long assistant recommendations at the tail of recent history so follow-ups like 'sure go ahead' work", async () => {
    const proj = makeTestProject();
    const longAssistantReply =
      `${"Detailed inventory of Berlin clips and search results. ".repeat(24)}` +
      "Options: 1. Build a 2-3 minute polished cut now. 2. Keep collecting. 3. Supply footage. " +
      "I recommend option 1 now, and option 3 later if you want the full length. Which would you like?";
    expect(longAssistantReply.length).toBeGreaterThan(1200);

    let capturedMessages: Array<{ role: string; content: unknown }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: unknown }>;
      };
      if (Array.isArray(body.messages)) capturedMessages = body.messages;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "Building Option 1 (the 2-3 minute polished cut) now.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    await runDirectorAgentLoop(cfg, proj, "sure go ahead", { start: 0, end: 10 }, null, {
      autonomy: "autopilot",
      history: [{ role: "assistant", content: longAssistantReply }],
    });

    const histMsg = capturedMessages.find((m) => m.role === "assistant");
    expect(typeof histMsg?.content).toBe("string");
    expect(String(histMsg?.content)).toContain("I recommend option 1 now");
    expect(String(histMsg?.content)).toContain("Which would you like?");
  });

  it("diffs & materializes AI-added markers and track_states, exposes muted tracks in overview, and preserves audio volume_keyframes", async () => {
    const proj = makeTestProject();
    const baseTl = proj.branches.main!;
    baseTl.audio_clips = [
      {
        id: "au01",
        asset_id: "a01",
        track: 2,
        timeline_start: 0,
        duration: 10,
        source_in: 0,
        volume: 0.4,
        fade_in: 0.5,
        fade_out: 0.5,
        duck_under_speech: true,
        volume_keyframes: [
          { time_sec: 0, value: 0.2, easing: "linear" },
          { time_sec: 1, value: 0.8, easing: "ease_in_out" },
        ],
      },
    ];

    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(baseTl)) as Timeline,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    const res = await executeDirectorTool(ctx, "edit_audio_and_style", {
      audio_ops: [{ op: "update", id: "au01", fade_out: 2.0 }],
      marker_ops: [{ op: "add", time: 4.0, label: "Act 2 Drop", kind: "chapter" }],
      track_states: { a2: { muted: true } },
    });
    expect(res.ok).toBe(true);

    // Volume keyframes preserved on audio update
    expect(ctx.timeline.audio_clips[0]?.fade_out).toBe(2.0);
    expect(ctx.timeline.audio_clips[0]?.volume_keyframes?.length).toBe(2);

    // Overview exposes muted track_states & volume_keyframes count for diagnostics
    const overview = buildCompactTimelineOverview(ctx.timeline, proj.assets) as Record<string, unknown>;
    expect(overview.track_states).toEqual({ A2: { muted: true, locked: false } });

    // computeTimelineDiff + materializeDiff preserve markers AND track_states cleanly as granular style hunks
    const diff = computeTimelineDiff("diff-mk", "add marker & mute A2", baseTl, ctx.timeline);
    const tracksHunk = diff.hunks.find((h) => h.kind === "modify_style" && h.target_id === "style:tracks");
    const markersHunk = diff.hunks.find((h) => h.kind === "modify_style" && h.target_id === "style:markers");
    expect(tracksHunk).toBeDefined();
    expect(markersHunk).toBeDefined();
    expect(markersHunk?.after_style?.markers?.length).toBe(1);
    expect(tracksHunk?.after_style?.track_states?.A2?.muted).toBe(true);

    const materialized = materializeDiff(baseTl, diff, true);
    expect(materialized.markers[0]?.label).toBe("Act 2 Drop");
    expect(materialized.track_states?.A2?.muted).toBe(true);
  });

  it("in-memory run_timeline_linter detects abrupt audio, muted tracks, safe-zone edges, and autofixes cleanly", async () => {
    const proj = makeTestProject();
    const tl = proj.branches.main!;
    tl.width = 1080;
    tl.height = 1920;
    tl.track_states = { A2: { muted: true, locked: false } };
    tl.audio_clips = [
      {
        id: "au01",
        asset_id: "a01",
        track: 2,
        timeline_start: 0,
        duration: 8,
        source_in: 0,
        volume: 0.5,
        fade_in: 0.2,
        fade_out: 0,
        duck_under_speech: true,
      },
    ];
    tl.overlays = [
      {
        id: "ov01",
        kind: "title",
        timeline_start: 0,
        duration: 3,
        text: "Edge Title",
        x: 0.5,
        y: 0.92,
        font_size: 48,
        color: "#ffffff",
        bg_color: "transparent",
        animation: "fade",
      },
    ];

    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(tl)) as Timeline,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    const diag = await executeDirectorTool(ctx, "run_timeline_linter", { autofix: false });
    const codes = ((diag.data.report as { issues: Array<{ code: string }> }).issues ?? []).map((i) => i.code);
    expect(codes).toContain("ABRUPT_AUDIO_END");
    expect(codes).toContain("SAFE_ZONE_MARGIN");
    expect(codes).toContain("MUTED_TRACK_WITH_CLIPS");

    const fixed = await executeDirectorTool(ctx, "run_timeline_linter", { autofix: true });
    const fixedCodes = ((fixed.data.report as { issues: Array<{ code: string }> }).issues ?? []).map((i) => i.code);
    expect(fixedCodes).not.toContain("ABRUPT_AUDIO_END");
    expect(fixedCodes).not.toContain("SAFE_ZONE_MARGIN");
    expect(ctx.timeline.audio_clips[0]?.fade_out).toBeGreaterThanOrEqual(0.3);
    expect(ctx.timeline.overlays[0]?.y).toBeLessThanOrEqual(0.84);
  });

  it("strips additionalProperties from tool schemas and gracefully retries text-only when a BYO model rejects image_url frames", async () => {
    const proj = makeTestProject();
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: proj.branches.main!,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };
    const sanitized = sanitizeToolDefinitionsForCompat(buildDirectorToolDefinitions(ctx));
    expect(JSON.stringify(sanitized)).not.toContain("additionalProperties");

    let callNum = 0;
    const seenPayloads: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      callNum += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      seenPayloads.push(body);
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "tc_vis",
                      type: "function",
                      function: {
                        name: "inspect_preview_frames",
                        arguments: JSON.stringify({ timestamps: [1.5] }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (callNum === 2) {
        return new Response("image_url is not supported by this text-only model", {
          status: 400,
        });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "Checked timeline metadata cleanly in text-only mode.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const res = await runDirectorAgentLoop(
      cfg,
      proj,
      "Check how the intro frame looks",
      { start: 0, end: 10 },
      null,
      {
        autonomy: "autopilot",
        hosts: {
          captureFrames: async () => [
            { timestamp_sec: 1.5, label: "Check #1", data_url: "data:image/jpeg;base64,AAA" },
          ],
        },
      }
    );

    expect(callNum).toBe(3);
    expect(res.mode).toBe("answer");
    expect(res.reply).toContain("text-only mode");
    // On retry (call 3), all messages must have plain string content (no image_url objects)
    expect(seenPayloads[2]!.messages.every((m) => !Array.isArray(m.content))).toBe(true);
  });

  it("strips proxy-injected mcp__caller__ prefixes for built-in tools without touching real external MCP tools", () => {
    const builtIn = new Set(["edit_video_clips", "run_timeline_linter", "edit_audio_and_style"]);
    const external = new Set(["mcp__notion__search_pages"]);

    expect(normalizeDirectorToolName("mcp__caller__edit_video_clips", builtIn, external)).toBe(
      "edit_video_clips"
    );
    expect(normalizeDirectorToolName("functions.run_timeline_linter", builtIn, external)).toBe(
      "run_timeline_linter"
    );
    expect(normalizeDirectorToolName("mcp__notion__search_pages", builtIn, external)).toBe(
      "mcp__notion__search_pages"
    );
    expect(normalizeDirectorToolName("edit_audio_and_style", builtIn, external)).toBe(
      "edit_audio_and_style"
    );
  });

  it("defaults sourced non-speech B-roll clips to muted (volume=0) when added via edit_video_clips", async () => {
    const proj = makeTestProject();
    proj.assets.push({
      ...proj.assets[0]!,
      id: "v_broll",
      filename: "Berlin_Drone.mp4",
      attribution: {
        source: "youtube",
        title: "Berlin Drone",
        creator: "DroneGuy",
        license: "YouTube",
        url: "https://example.com",
      },
      signals: {
        ...proj.assets[0]!.signals,
        speech_segments: [],
        transcript: null,
        transcript_words: [],
        tags: ["sourced", "youtube", "broll"],
      },
    });
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    const res = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [{ op: "add", id: "c_broll", asset_id: "v_broll", duration: 4 }],
    });
    expect(res.ok).toBe(true);
    const added = ctx.timeline.video_clips.find((c) => c.id === "c_broll");
    expect(added).toBeDefined();
    expect(added!.volume).toBe(0);
  });

  it("preserves MOGRT template_id/template_props on edit_overlays timing updates and flags SOURCE_EOF_OVERRUN + recomputed Rust lint score", async () => {
    const proj = makeTestProject();
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    // 1. Add a MOGRT overlay, then shift its timing via edit_overlays -> template metadata must survive!
    const addTpl = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      id: "ov_tpl",
      template_id: "chapter_card",
      timeline_start: 0,
      duration: 3,
      props: { title: "Chapter One", subtitle: "Berlin", badge: "01" },
    });
    expect(addTpl.ok).toBe(true);

    const upd = await executeDirectorTool(ctx, "edit_overlays", {
      ops: [{ op: "update", id: "ov_tpl", timeline_start: 1.5, duration: 4.0 }],
    });
    expect(upd.ok).toBe(true);
    const updatedOv = ctx.timeline.overlays.find((o) => o.id === "ov_tpl");
    expect(updatedOv?.timeline_start).toBe(1.5);
    expect(updatedOv?.template_id).toBe("chapter_card");
    expect(updatedOv?.template_props).toBeTruthy();

    // 2. Push clip past v01's 12s duration -> linter must report SOURCE_EOF_OVERRUN and lower Rust host score!
    ctx.timeline.video_clips[0] = { ...ctx.timeline.video_clips[0]!, source_in: 6, duration: 10, speed: 1 };
    ctx.hosts = {
      runLinter: async (tl) => ({
        timeline: tl,
        report: { passed: true, score: 100, issues: [] },
      }),
    };
    const lintRes = await executeDirectorTool(ctx, "run_timeline_linter", { autofix: false });
    const report = (lintRes.data as { report: { score: number; issues: Array<{ code: string }> } }).report;
    expect(report.issues.some((i) => i.code === "SOURCE_EOF_OVERRUN")).toBe(true);
    expect(report.score).toBeLessThan(100);

    // 3. Locking V1 prevents edit_video_clips from mutating or deleting V1 clips
    ctx.timeline.track_states = { V1: { locked: true } };
    const origClipId = ctx.timeline.video_clips[0]!.id;
    const lockedRes = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [{ op: "remove", id: origClipId }],
    });
    expect(ctx.timeline.video_clips.some((c) => c.id === origClipId)).toBe(true);
    expect(JSON.stringify(lockedRes.data)).toContain("Track V1 is locked");
  });

  it("supports batch_update, op aliases, V2 split, full track lock guards, and honest data.ok on edit_video_clips", async () => {
    const proj = makeTestProject();
    proj.assets.push({
      ...proj.assets[0]!,
      id: "v_broll",
      filename: "Stock_City.mp4",
      attribution: {
        source: "pexels",
        title: "Stock City",
        creator: "StockCam",
        license: "Pexels",
        url: "https://example.com",
      },
      signals: { ...proj.assets[0]!.signals, speech_segments: [], transcript: null, transcript_words: [] },
    });
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    // Add a sourced B-roll clip with audible volume, plus a V2 PiP clip
    await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [
        { op: "add", id: "c_broll", asset_id: "v_broll", duration: 4, volume: 0.7 },
        { op: "add", id: "c_v2", asset_id: "v01", track: 2, timeline_start: 1, duration: 4 },
      ],
    });

    // batch_update with filter="sourced_broll" mutes only sourced B-roll
    const batchRes = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [{ op: "batch_update", filter: "sourced_broll", volume: 0 }],
    });
    expect(batchRes.ok).toBe(true);
    expect(ctx.timeline.video_clips.find((c) => c.id === "c_broll")?.volume).toBe(0);

    // Split V2 clip directly by id
    const splitV2 = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [{ op: "split", id: "c_v2", split_time: 3 }],
    });
    expect(splitV2.ok).toBe(true);
    expect(ctx.timeline.video_clips.filter((c) => c.track === 2).length).toBe(2);

    // Locked V1 blocks split, duplicate, detach_audio, and reorder
    ctx.timeline.track_states = { V1: { locked: true } };
    const origV1Count = ctx.timeline.video_clips.filter((c) => c.track === 1).length;
    const lockedOps = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [
        { op: "split", split_time: 2 },
        { op: "duplicate", id: ctx.timeline.video_clips[0]!.id },
        { op: "detach_audio", id: ctx.timeline.video_clips[0]!.id },
        { op: "reorder", order: ["c_broll", ctx.timeline.video_clips[0]!.id] },
      ],
    });
    expect(ctx.timeline.video_clips.filter((c) => c.track === 1).length).toBe(origV1Count);
    expect((lockedOps.data as { ok: boolean }).ok).toBe(false);

    // Unlock and verify op alias "delete" + unknown op reporting
    ctx.timeline.track_states = {};
    const aliasAndBad = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [
        { op: "delete", id: "c_broll" },
        { op: "frobnicate", id: "c_v2" },
      ],
    });
    expect(ctx.timeline.video_clips.some((c) => c.id === "c_broll")).toBe(false);
    expect((aliasAndBad.data as { warnings?: string[] }).warnings?.some((w) => w.includes("frobnicate"))).toBe(true);
  });

  it("hardens edit_audio_and_style (missing update id, split/duplicate, stringified coercion, marker update) and manage_branches", async () => {
    const proj = makeTestProject();
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };
    ctx.timeline.audio_clips = [
      {
        id: "au01",
        asset_id: "a01",
        track: 2,
        timeline_start: 0,
        duration: 10,
        source_in: 0,
        volume: 0.5,
        fade_in: 0.5,
        fade_out: 0.5,
        duck_under_speech: true,
      },
    ];

    // Update with non-existent ID must warn and NOT duplicate
    const badUpd = await executeDirectorTool(ctx, "edit_audio_and_style", {
      audio_ops: [{ op: "update", id: "missing_audio", volume: 0.2 }],
    });
    expect(ctx.timeline.audio_clips.length).toBe(1);
    expect((badUpd.data as { warnings?: string[] }).warnings?.some((w) => w.includes("missing_audio"))).toBe(true);

    // Split + duplicate audio, coerce stringified style values, add & update marker
    const res = await executeDirectorTool(ctx, "edit_audio_and_style", {
      audio_ops: [
        { op: "split", id: "au01", split_time: 4 },
        { op: "duplicate", id: "au01", timeline_start: 10 },
      ],
      style: { letterbox: "true", film_grain: "0.25", sound_fx: "false" },
      marker_ops: [
        { op: "add", id: "m1", time: 2, label: "Intro", kind: "chapter" },
        { op: "update", id: "m1", label: "Cold Open", time: 2.5 },
      ],
    });
    expect(res.ok).toBe(true);
    expect(ctx.timeline.audio_clips.length).toBe(3);
    expect(ctx.timeline.letterbox).toBe(true);
    expect(ctx.timeline.film_grain).toBe(0.25);
    expect(ctx.timeline.sound_fx).toBe(false);
    expect(ctx.timeline.markers[0]?.label).toBe("Cold Open");
    expect(ctx.timeline.markers[0]?.time).toBe(2.5);

    // manage_branches: create, list, switch
    const created = await executeDirectorTool(ctx, "manage_branches", {
      action: "create",
      branch_name: "alt_cut",
    });
    expect(created.ok).toBe(true);
    expect(ctx.project.active_branch).toBe("alt_cut");
    expect(ctx.project.branches.alt_cut).toBeDefined();

    const listed = await executeDirectorTool(ctx, "manage_branches", { action: "list" });
    expect((listed.data as { branches: Array<{ name: string }> }).branches.map((b) => b.name)).toContain("alt_cut");

    const switched = await executeDirectorTool(ctx, "manage_branches", {
      action: "switch",
      branch_name: "main",
    });
    expect(switched.ok).toBe(true);
    expect(ctx.project.active_branch).toBe("main");
  });

  it("recognizes legacy placeholder captions as unindexed, logs film dailies, detects repeated takes, and exposes Source Monitor & transcribe_assets tools", async () => {
    const proj = makeTestProject();
    // Simulate a legacy uploaded video with fake placeholder caption + two repeated spoken takes
    proj.assets[0] = {
      ...proj.assets[0]!,
      captured_at: "2026-12-27T10:15:00Z",
      signals: {
        ...proj.assets[0]!.signals,
        visual_caption: "Uploaded video (talk.mp4, 12.0s, 1920x1080)",
        visual_indexed: false,
        audio_class: "speech",
        transcript: "Welcome back to our Berlin architectural walkthrough starting at Brandenburg Gate today.",
      },
    };
    proj.assets.push({
      ...proj.assets[0]!,
      id: "v02",
      filename: "talk_take2.mp4",
      captured_at: "2026-12-27T10:17:00Z",
      signals: {
        ...proj.assets[0]!.signals,
        visual_caption: "Sourced video (14.0s, 1920x1080 · youtube)",
        visual_indexed: false,
        audio_class: "speech",
        transcript: "Welcome back to our Berlin architectural walkthrough starting right at Brandenburg Gate.",
      },
    });

    expect(isPlaceholderVisualCaption(proj.assets[0]!.signals.visual_caption)).toBe(true);
    expect(needsVisualDailiesIndex(proj.assets[0]!)).toBe(true);
    expect(needsVisualDailiesIndex(proj.assets[proj.assets.length - 1]!)).toBe(true);

    // Zero-LLM repeated take grouping
    const takes = detectRepeatedTakeGroups(proj.assets);
    expect(takes.get("v01")).toBeTruthy();
    expect(takes.get("v02")).toBe(takes.get("v01"));

    // Apply Film Dailies to v01 and verify Two-Tier summarizeMediaForPrompt output
    proj.assets[0] = applyVisualDailiesToAsset(proj.assets[0]!, {
      id: "v01",
      caption: "Golden-hour host speaking in front of Brandenburg Gate with clear sky above.",
      tags: ["berlin", "host", "golden_hour"],
      hookScore: 9,
      lighting: "balanced",
      safeZone: "top",
      focalPoint: { x: 0.5, y: 0.55 },
      usability: "hero",
      usabilityReason: "Sharp steady talking-head opener",
      editorialRole: "a_roll",
      shotScale: "medium",
      cameraMotion: "static",
      recommendedSubclips: [{ start: 1.5, end: 8.5, score: 9, label: "Clean intro delivery" }],
    });
    expect(needsVisualDailiesIndex(proj.assets[0]!)).toBe(false);

    const summary = JSON.parse(summarizeMediaForPrompt(proj.assets)) as {
      unindexed_visual_count?: number;
      visual_assets: Array<Record<string, unknown>>;
    };
    expect(summary.unindexed_visual_count).toBeGreaterThanOrEqual(1);
    const v01Sum = summary.visual_assets.find((a) => a.id === "v01")!;
    expect(v01Sum.verdict).toBe("hero");
    expect(v01Sum.role).toBe("a_roll");
    expect(v01Sum.scale).toBe("medium");
    expect(v01Sum.hook).toBe(9);
    expect(v01Sum.take_group).toBe("take_1");
    expect(v01Sum.captured_at).toBe("2026-12-27T10:15:00");
    expect(v01Sum.best_windows).toEqual([[1.5, 8.5, "Clean intro delivery"]]);
    // v02 still unindexed -> placeholder caption must NOT leak into prompt!
    const v02Sum = summary.visual_assets.find((a) => a.id === "v02")!;
    expect(v02Sum.unindexed).toBe(true);
    expect(v02Sum.caption).toBeUndefined();

    // Verify Source Monitor (inspect_asset_frames) and transcribe_assets tools execute cleanly
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
      hosts: {
        inspectAssetFrames: async ({ assetId, startSec, endSec }) => ({
          dataUrl: "data:image/jpeg;base64,SHEET_BYTES",
          timestamps: [startSec ?? 0, endSec ?? 6],
          label: `Source Monitor: ${assetId}`,
        }),
        transcribeAssets: async () => ({
          project: proj,
          transcribedCount: 2,
          summary: "Transcribed 2 clip(s) and grouped 2 repeated takes.",
        }),
      },
    };
    const toolNames = buildDirectorToolDefinitions(ctx).map((t) => t.function.name);
    expect(toolNames).toContain("inspect_asset_frames");
    expect(toolNames).toContain("transcribe_assets");

    const smRes = await executeDirectorTool(ctx, "inspect_asset_frames", {
      asset_id: "v01",
      start_sec: 1.5,
      end_sec: 8.5,
      count: 4,
    });
    expect(smRes.ok).toBe(true);
    expect(smRes.frames?.length).toBe(1);
    expect(smRes.frames?.[0]?.label).toContain("Source Monitor:");

    const trRes = await executeDirectorTool(ctx, "transcribe_assets", {});
    expect(trRes.ok).toBe(true);
    expect((trRes.data as { transcribed_count: number }).transcribed_count).toBe(2);
  });

  it("supports batch MOGRT ops, dynamic tool filtering, SRT parsing/import, read_data_asset, and holistic Critic audits", async () => {
    const proj = makeTestProject();
    // 1. Dynamic tool filtering: when a project has 0 speech/transcripts and 0 visual clips, niche tools are omitted
    const emptyProj: Project = {
      ...proj,
      assets: [proj.assets.find((a) => a.kind === "audio")!],
    };
    const emptyCtx: DirectorToolContext = {
      project: emptyProj,
      timeline: {
        ...(JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline),
        video_clips: [],
      },
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };
    const emptyToolNames = buildDirectorToolDefinitions(emptyCtx).map((t) => t.function.name);
    expect(emptyToolNames).not.toContain("remove_filler_words");
    expect(emptyToolNames).not.toContain("auto_color_match");
    expect(emptyToolNames).not.toContain("auto_match_broll");
    expect(emptyToolNames).not.toContain("polish_pacing");
    expect(emptyToolNames).not.toContain("apply_speed_ramp");
    expect(emptyToolNames).not.toContain("add_adjustment_layer");

    // 2. Batch add_or_update_motion_template ops creates multiple MOGRTs in ONE call
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };
    const batchTpl = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      ops: [
        { template_id: "chapter_card", timeline_start: 0, duration: 3, props: { title: "Act I" } },
        { template_id: "chapter_card", timeline_start: 4, duration: 3, props: { title: "Act II" } },
      ],
    });
    expect(batchTpl.ok).toBe(true);
    expect(ctx.timeline.overlays.filter((o) => o.template_id === "chapter_card").length).toBe(2);

    // 3. SRT parsing + edit_overlays op="import_subtitles"
    const srtSample = `1\n00:00:00,500 --> 00:00:02,800\nWelcome to Berlin.\n\n2\n00:00:03,000 --> 00:00:05,500\nLet us explore Brandenburg Gate.`;
    const parsedCues = parseSubtitleCues(srtSample);
    expect(parsedCues.length).toBe(2);
    expect(parsedCues[0]!.start).toBe(0.5);
    expect(parsedCues[1]!.text).toContain("Brandenburg Gate");

    ctx.project.assets.push({
      id: "d01",
      path: "/tmp/captions.srt",
      filename: "captions.srt",
      kind: "data",
      width: 0,
      height: 0,
      duration_sec: 0,
      fps: 0,
      has_audio: false,
      proxy_path: "",
      thumb_path: "",
      data_preview: srtSample,
      signals: { ...proj.assets[0]!.signals, tags: ["data", "srt"] },
    });
    const impSub = await executeDirectorTool(ctx, "edit_overlays", {
      ops: [{ op: "import_subtitles", asset_id: "d01" }],
    });
    expect(impSub.ok).toBe(true);
    expect(ctx.timeline.overlays.filter((o) => o.kind === "subtitle").length).toBe(2);

    // 4. Holistic Critic checks: Editorial Flow Ledger, V1<->Caption map, reading-speed, dual-speech, abrupt splice, vocal BGM, dynamic 9-frame inspection
    const reviewTl: Timeline = {
      ...proj.branches.main!,
      video_clips: Array.from({ length: 10 }, (_, idx) => ({
        ...proj.branches.main!.video_clips[0]!,
        id: `c${idx + 1}`,
        timeline_start: idx * 9,
        duration: 9,
        volume: idx === 0 ? 0.9 : 0,
        transition_in: idx % 2 === 0 ? "pixelize" : "radial",
      })),
      audio_clips: [
        {
          id: "vo1",
          asset_id: "a_vo",
          track: 1,
          timeline_start: 0,
          duration: 12,
          source_in: 0,
          volume: 1.0,
          fade_in: 0.1,
          fade_out: 0.2,
          duck_under_speech: false,
        },
        {
          id: "bgm1",
          asset_id: "a01",
          track: 2,
          timeline_start: 0,
          duration: 30,
          source_in: 0,
          volume: 0.65,
          fade_in: 0.5,
          fade_out: 0,
          duck_under_speech: true,
        },
        {
          id: "bgm2",
          asset_id: "a01",
          track: 2,
          timeline_start: 30,
          duration: 30,
          source_in: 0,
          volume: 0.65,
          fade_in: 0,
          fade_out: 1.0,
          duck_under_speech: true,
        },
      ],
      overlays: [
        {
          id: "ov_fast",
          kind: "title",
          timeline_start: 0.5,
          duration: 1.2,
          text: "This title has way too many words to possibly read in one second",
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#fff",
          bg_color: "transparent",
          animation: "fade",
        },
        {
          id: "sub1",
          kind: "subtitle",
          timeline_start: 1.0,
          duration: 3.0,
          text: "Exploring Brandenburg Gate at sunset",
          x: 0.5,
          y: 0.86,
          font_size: 36,
          color: "#fff",
          bg_color: "transparent",
          animation: "fade",
        },
      ],
    };
    const reviewAssets: MediaAsset[] = [
      {
        ...proj.assets[0]!,
        signals: {
          ...proj.assets[0]!.signals,
          visual_caption: "Aerial view of Brandenburg Gate",
          camera_stability: 32,
          audio_class: "speech",
        },
      },
      {
        ...proj.assets.find((a) => a.kind === "audio")!,
        signals: {
          ...proj.assets.find((a) => a.kind === "audio")!.signals,
          bgm_has_vocals: true,
          audio_mood: "vocal_track",
        },
      },
      {
        ...proj.assets.find((a) => a.kind === "audio")!,
        id: "a_vo",
        filename: "voiceover.mp3",
      },
    ];

    expect(pickInspectionTimestamps(reviewTl, { ...proj, assets: reviewAssets }).length).toBe(9);
    const flowLedger = buildEditorialFlowSummary(reviewTl, reviewAssets);
    expect(flowLedger).toContain("V1 Rhythm: 10 clips");
    expect(flowLedger).toContain("SHAKY(32)");

    const v1CapMap = buildSceneCaptionAlignmentSummary(reviewTl, reviewAssets);
    expect(v1CapMap).toContain("Aerial view of Brandenburg Gate");
    expect(v1CapMap).toContain("Exploring Brandenburg Gate at sunset");

    const audioIssues = auditAudioMix(reviewTl, reviewAssets);
    expect(audioIssues.some((i) => i.observation.includes("Dual speech collision"))).toBe(true);
    expect(audioIssues.some((i) => i.observation.includes("Vocal-heavy BGM"))).toBe(true);
    expect(audioIssues.some((i) => i.observation.includes("Abrupt music splice"))).toBe(true);

    const pacingIssues = auditEditorialPacingAndOverlays(reviewTl, reviewAssets);
    expect(pacingIssues.some((i) => i.observation.includes("too fast to read"))).toBe(true);
    expect(pacingIssues.some((i) => i.observation.includes("flashy transitions"))).toBe(true);
    expect(pacingIssues.some((i) => i.observation.includes("low measured camera stability"))).toBe(true);
  });

  it("streams SSE tool calls + incremental text deltas and accumulates token usage telemetry", async () => {
    const proj = makeTestProject();
    let callCount = 0;

    const makeSseResponse = (chunks: unknown[]) => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const c of chunks) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return makeSseResponse([
          {
            model: "test-stream-model",
            choices: [
              {
                delta: {
                  reasoning_content: "Checking timeline overview first.",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_stream_1",
                      type: "function",
                      function: { name: "get_timeline_", arguments: "{" },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { name: "overview", arguments: "}" },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
          {
            choices: [],
            usage: { prompt_tokens: 420, completion_tokens: 35, total_tokens: 455 },
          },
        ]);
      }
      return makeSseResponse([
        {
          model: "test-stream-model",
          choices: [{ delta: { content: "<think>Summarize cleanly</think>Your timeline has " } }],
        },
        {
          choices: [{ delta: { content: "2 clips and clean pacing." }, finish_reason: "stop" }],
        },
        {
          choices: [],
          usage: { prompt_tokens: 510, completion_tokens: 18, total_tokens: 528 },
        },
      ]);
    });

    const deltas: string[] = [];
    const res = await runDirectorAgentLoop(
      { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "test-stream-model" },
      proj,
      "How many clips are on my timeline?",
      { start: 0, end: 12 },
      null,
      {
        autonomy: "autopilot",
        forceExecute: true,
        onTextDelta: (textSoFar) => deltas.push(textSoFar),
      }
    );

    expect(res.mode).toBe("answer");
    expect(res.reply).toBe("Your timeline has 2 clips and clean pacing.");
    expect(res.thought).toContain("Checking timeline overview first.");
    expect(res.thought).toContain("Summarize cleanly");
    expect(deltas.some((d) => d.includes("Your timeline has "))).toBe(true);
    expect(deltas.some((d) => d.includes("<think>"))).toBe(false);
    expect(res.usage).toEqual({
      prompt_tokens: 930,
      completion_tokens: 53,
      total_tokens: 983,
    });
  });

  it("requests a tool-free wrap-up summary when maxSteps is reached during tool execution", async () => {
    resetNativeToolsSupportCache();
    const proj = makeTestProject();
    let callIdx = 0;
    let sawToolChoiceNone = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      callIdx += 1;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.tool_choice === "none") {
        sawToolChoiceNone = true;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "Muted B-roll clip volume and added an opening lower-third title.",
                },
              },
            ],
            usage: { prompt_tokens: 300, completion_tokens: 20, total_tokens: 320 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // First two steps (maxSteps: 2) both return tool calls so the loop hits maxSteps
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_cap_1",
                      type: "function",
                      function: {
                        name: "edit_video_clips",
                        arguments: JSON.stringify({
                          ops: [{ op: "update", id: "c01", volume: 0 }],
                        }),
                      },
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
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "call_cap_2",
                    type: "function",
                    function: {
                      name: "run_timeline_linter",
                      arguments: "{}",
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const res = await runDirectorAgentLoop(
      { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "test-cap-model" },
      proj,
      "Mute clip 1",
      { start: 0, end: 12 },
      null,
      { autonomy: "autopilot", forceExecute: true, maxSteps: 2 }
    );

    expect(sawToolChoiceNone).toBe(true);
    expect(res.mode).toBe("edit");
    expect(res.reply).toBe("Muted B-roll clip volume and added an opening lower-third title.");
    expect(res.replyIsFallback).toBe(false);
    expect(res.diff.hunks.length).toBeGreaterThan(0);
  });

  it("falls back to descriptive tool-log summary when maxSteps wrap-up fails", async () => {
    resetNativeToolsSupportCache();
    const proj = makeTestProject();
    let callIdx = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      callIdx += 1;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.tool_choice === "none") {
        return new Response("tool_choice none unsupported", { status: 400 });
      }
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_fb_1",
                      type: "function",
                      function: {
                        name: "edit_video_clips",
                        arguments: JSON.stringify({ ops: [{ op: "update", id: "c01", volume: 0 }] }),
                      },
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
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "call_fb_2",
                    type: "function",
                    function: { name: "run_timeline_linter", arguments: "{}" },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const res = await runDirectorAgentLoop(
      { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "test-cap-fb-model" },
      proj,
      "Mute clip 1",
      { start: 0, end: 12 },
      null,
      { autonomy: "autopilot", forceExecute: true, maxSteps: 2 }
    );

    expect(res.mode).toBe("edit");
    expect(res.replyIsFallback).toBe(true);
    expect(res.reply).toContain("Edited 1 clip");
    expect(res.diff.hunks.length).toBeGreaterThan(0);
  });

  it("handles parallel SSE tool calls with duplicate index:0 / omitted index and throws on mid-stream chunk.error", async () => {
    resetNativeToolsSupportCache();
    const proj = makeTestProject();
    const makeSse = (chunks: unknown[]) => {
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(ctrl) {
          for (const c of chunks) ctrl.enqueue(enc.encode(`data: ${JSON.stringify(c)}\n\n`));
          ctrl.enqueue(enc.encode("data: [DONE]\n\n"));
          ctrl.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    };

    let turn = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      turn++;
      if (turn === 1) {
        // Provider emits BOTH parallel tool calls with index: 0 (Gemini OpenAI-compat / Ollama quirk),
        // plus a third tool call with omitted index and no id after complete JSON args
        return makeSse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_dup_1",
                      type: "function",
                      function: { name: "get_timeline_overview", arguments: "{}" },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_dup_2",
                      type: "function",
                      function: {
                        name: "edit_overlays",
                        arguments: JSON.stringify({
                          ops: [{ op: "add", kind: "title", text: "Parallel OK", timeline_start: 0, duration: 2 }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      function: { name: "run_timeline_linter", arguments: "{}" },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
        ]);
      }
      return makeSse([
        { choices: [{ delta: { content: "All 3 parallel tools ran cleanly." }, finish_reason: "stop" }] },
      ]);
    });

    const res = await runDirectorAgentLoop(
      { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "gemini-compat" },
      proj,
      "Add a title and lint",
      { start: 0, end: 12 },
      null,
      { autonomy: "autopilot", forceExecute: true, onTextDelta: () => {} }
    );
    expect(res.toolLog.map((t) => t.name)).toEqual([
      "get_timeline_overview",
      "edit_overlays",
      "run_timeline_linter",
    ]);
    expect(res.proposed.overlays.some((o) => o.text === "Parallel OK")).toBe(true);

    // Mid-stream chunk.error must surface a clear provider error instead of silent empty response
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeSse([{ error: { message: "Upstream model overloaded", code: 503 } }])
    );
    await expect(
      runDirectorAgentLoop(
        { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "gemini-compat" },
        proj,
        "Check timeline",
        { start: 0, end: 12 },
        null,
        { autonomy: "autopilot", forceExecute: true, onTextDelta: () => {} }
      )
    ).rejects.toThrow(/Provider stream error \(503\): Upstream model overloaded/);
  });

  it("dynamically unlocks newly eligible tools mid-loop, reports malformed JSON tool args, falls back on step-0 empty response, and retries wrap-up without tool_choice", async () => {
    resetNativeToolsSupportCache();
    // 1. Dynamic tool unlocking: start with 0 speech assets and 0 clips -> synthesize_voiceover unlocks generate_word_captions!
    const baseProj = makeTestProject();
    const silentProj: Project = {
      ...baseProj,
      assets: baseProj.assets.filter((a) => a.kind === "audio"),
      branches: {
        main: {
          ...baseProj.branches.main!,
          video_clips: [],
          overlays: [],
        },
      },
    };
    const seenToolNamesPerStep: string[][] = [];
    const seenToolMessages: Array<{ role: string; content: string }> = [];
    let callNum = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      callNum++;
      const body = JSON.parse(String(init?.body ?? "{}"));
      const tNames: string[] = Array.isArray(body.tools)
        ? body.tools.map((t: { function?: { name?: string } }) => t.function?.name || "")
        : [];
      seenToolNamesPerStep.push(tNames);
      if (Array.isArray(body.messages)) {
        for (const m of body.messages) {
          if (m.role === "tool") seenToolMessages.push({ role: m.role, content: String(m.content) });
        }
      }
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_bad_args",
                      type: "function",
                      function: { name: "edit_overlays", arguments: '{"ops": [{"op": "add", "text": "trun' },
                    },
                    {
                      id: "call_vo",
                      type: "function",
                      function: {
                        name: "synthesize_voiceover",
                        arguments: JSON.stringify({
                          segments: [{ start_sec: 0, text: "Hello world from voiceover" }],
                        }),
                      },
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
          choices: [{ message: { role: "assistant", content: "Voiceover synthesized and captions unlocked." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const unlockRes = await runDirectorAgentLoop(
      { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "unlock-model" },
      silentProj,
      "Add voiceover and captions",
      { start: 0, end: 10 },
      null,
      {
        autonomy: "autopilot",
        forceExecute: true,
        hosts: {
          synthesizeVoiceover: async () => {
            const voAsset: MediaAsset = {
              ...baseProj.assets.find((a) => a.kind === "audio")!,
              id: "a_vo_new",
              filename: "vo.mp3",
              duration_sec: 4,
              signals: {
                ...baseProj.assets.find((a) => a.kind === "audio")!.signals,
                audio_class: "speech",
                transcript: "Hello world from voiceover",
                transcript_words: [
                  { word: "Hello", start: 0, end: 0.8, filler: false },
                  { word: "world", start: 0.8, end: 1.6, filler: false },
                ],
                speech_segments: [{ start: 0, end: 3.5 }],
              },
            };
            return {
              asset: voAsset,
              project: { ...silentProj, assets: [...silentProj.assets, voAsset] },
              cues: [{ text: "Hello world from voiceover", start_sec: 0, end_sec: 3.5 }],
              total_duration_sec: 3.5,
            };
          },
        },
      }
    );

    expect(seenToolNamesPerStep[0]).not.toContain("generate_word_captions");
    expect(seenToolNamesPerStep[1]).toContain("generate_word_captions");
    expect(
      seenToolMessages.some((m) => /Malformed or truncated JSON tool arguments/i.test(m.content))
    ).toBe(true);
    expect(unlockRes.reply).toContain("Voiceover synthesized");

    // 2. Step-0 empty response in native mode falls back seamlessly to JSON-tool mode
    resetNativeToolsSupportCache();
    let emptyStepCall = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      emptyStepCall++;
      if (emptyStepCall === 1) {
        return new Response(
          JSON.stringify({ choices: [{ message: { role: "assistant", content: "" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({ thought: "fallback ok", final_reply: "Recovered via JSON mode." }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    const emptyFbRes = await runDirectorAgentLoop(
      { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "empty-proxy-model" },
      baseProj,
      "Summarize my timeline",
      { start: 0, end: 12 },
      null,
      { autonomy: "autopilot", forceExecute: true }
    );
    expect(emptyFbRes.usedFallbackMode).toBe("json_tools");
    expect(emptyFbRes.reply).toBe("Recovered via JSON mode.");

    // 3. maxSteps wrap-up retries without tool_choice/tools on HTTP 400 and returns clean prose
    resetNativeToolsSupportCache();
    let wrapStep = 0;
    let sawToolFreeRetry = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      wrapStep++;
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.tool_choice === "none") {
        return new Response('{"error":{"message":"tool_choice none not supported"}}', { status: 400 });
      }
      if (wrapStep >= 3 && !body.tools && !body.tool_choice) {
        sawToolFreeRetry = true;
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "Clean wrap-up after retry." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: `w_${wrapStep}`,
                    type: "function",
                    function: {
                      name: "edit_video_clips",
                      arguments: JSON.stringify({ ops: [{ op: "update", id: "c01", volume: 0 }] }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    const wrapRetryRes = await runDirectorAgentLoop(
      { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "k", model: "anthropic-proxy" },
      baseProj,
      "Mute clip 1",
      { start: 0, end: 12 },
      null,
      { autonomy: "autopilot", forceExecute: true, maxSteps: 2 }
    );
    expect(sawToolFreeRetry).toBe(true);
    expect(wrapRetryRes.reply).toBe("Clean wrap-up after retry.");
    expect(wrapRetryRes.replyIsFallback).toBe(false);
  });

  it("enforces locked-track guards on source & destination tracks and protects edit_overlays from NaN clamping", async () => {
    const proj = makeTestProject();
    const tl: Timeline = {
      ...(JSON.parse(JSON.stringify(proj.branches.main!)) as Timeline),
      track_states: {
        V1: { muted: false, locked: false },
        V2: { muted: false, locked: true },
        V3: { muted: false, locked: true },
        A1: { muted: false, locked: true },
        A2: { muted: false, locked: false },
        A3: { muted: false, locked: true },
      },
    };
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: tl,
      activePin: null,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    // Moving V1 clip onto locked destination track V2 must be blocked!
    const moveVid = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [{ op: "update", id: "c01", track: 2 }],
    });
    expect(moveVid.ok).toBe(false);
    expect(ctx.timeline.video_clips.find((c) => c.id === "c01")!.track).toBe(1);

    // Detaching audio from unlocked V1 onto locked destination track A3 must be blocked!
    const det = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [{ op: "detach_audio", id: "c01" }],
    });
    expect(det.ok).toBe(false);
    expect(ctx.timeline.audio_clips.filter((a) => a.track === 3)).toHaveLength(0);

    // Moving unlocked A2 clip onto locked destination track A1 must be blocked!
    const moveAu = await executeDirectorTool(ctx, "edit_audio_and_style", {
      audio_ops: [{ op: "update", id: "au01", track: 1 }],
    });
    expect(moveAu.ok).toBe(false);
    expect(ctx.timeline.audio_clips.find((a) => a.id === "au01")!.track).toBe(2);

    // Adding an adjustment layer on locked track V3 must be blocked!
    const adj = await executeDirectorTool(ctx, "add_adjustment_layer", {
      timeline_start: 0,
      duration: 4,
      track: 3,
    });
    expect(adj.ok).toBe(false);

    // Lock V1 and verify set_keyframes and apply_speed_ramp are blocked!
    ctx.timeline.track_states = { ...ctx.timeline.track_states, V1: { muted: false, locked: true } };
    const kf = await executeDirectorTool(ctx, "set_keyframes", {
      clip_id: "c01",
      scale: [{ time_sec: 0, value: 1.1 }],
    });
    expect(kf.ok).toBe(false);
    const ramp = await executeDirectorTool(ctx, "apply_speed_ramp", {
      clip_id: "c01",
      preset: "beat_drop",
    });
    expect(ramp.ok).toBe(false);

    // edit_overlays with NaN/non-numeric x/y/font_size must fall back to defaults (0.5, 0.8, 46), NOT clamp NaN to 0.08/20!
    const ovRes = await executeDirectorTool(ctx, "edit_overlays", {
      ops: [
        {
          op: "add",
          kind: "title",
          text: "Safe Defaults",
          x: "center",
          y: "",
          font_size: "large",
        },
      ],
    });
    expect(ovRes.ok).toBe(true);
    const addedOv = ctx.timeline.overlays.find((o) => o.text === "Safe Defaults")!;
    expect(addedOv.x).toBe(0.5);
    expect(addedOv.y).toBe(0.8);
    expect(addedOv.font_size).toBe(46);

    // edit_overlays accepts valid render_code > 20_000 chars up to 32_000 chars without truncating mid-statement
    const longCode = `ctx.fillStyle = accent;\n${"// ".padEnd(50, "x") + "\n"}`.repeat(340) + "ctx.fillRect(0, 0, w, 10);";
    expect(longCode.length).toBeGreaterThan(20_000);
    expect(longCode.length).toBeLessThan(32_000);
    const longOvRes = await executeDirectorTool(ctx, "edit_overlays", {
      ops: [{ op: "add", kind: "custom_canvas", text: "Long Valid", render_code: longCode }],
    });
    expect(longOvRes.ok).toBe(true);
    const longOv = ctx.timeline.overlays.find((o) => o.text === "Long Valid")!;
    expect(longOv.render_code).toBe(longCode.trim());
  });
});
