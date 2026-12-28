import { afterEach, describe, expect, it, vi } from "vitest";
import { executeDirectorTool, type DirectorToolContext } from "./agentTools";
import {
  auditEditorialPacingAndOverlays,
  isSubtitleOverlay,
  pickInspectionTimestamps,
} from "./critic";
import {
  commitDiffToProject,
  computeTimelineDiff,
  describeClipChanges,
  materializeDiff,
  setHunkStatus,
  snapTimelineToBeats,
  tightenSpeechTimeline,
} from "./diffUtils";
import { resetNativeToolsSupportCache, runDirectorAgentLoop } from "./directorLoop";
import { planResourceScoutTasks } from "./resourceScout";
import {
  compactSessionMemory,
  createEmptySessionMemory,
  getUncompactedTurns,
  mergeSessionMemoryDeterministic,
} from "./sessionMemory";
import {
  alignScriptToSpeechSegments,
  autoColorMatchTimeline,
  autoMatchBRollCutaways,
  buildTimelineTranscript,
  deleteTranscriptRange,
  findHighlightMoments,
  forkHighlightBranch,
  generateWordCaptions,
  polishPacingWithDropsAndJLCuts,
  removeFillerWordsFromTimeline,
  smartAutoReframeTimeline,
  syncTimelineAndSubtitlesToVoiceover,
} from "./studioFeatures";
import type {
  AgentMessage,
  AudioClip,
  MediaAsset,
  OpenAiConfig,
  OverlayClip,
  Project,
  Timeline,
  VideoClip,
} from "./types";

function makeAsset(overrides: Partial<MediaAsset> & { id: string }): MediaAsset {
  return {
    path: `/media/${overrides.id}.mp4`,
    filename: `${overrides.id}.mp4`,
    kind: "video",
    width: 1920,
    height: 1080,
    duration_sec: 12,
    fps: 30,
    has_audio: true,
    proxy_path: `/proxy/${overrides.id}.mp4`,
    thumb_path: `/thumb/${overrides.id}.jpg`,
    signals: {
      sharpness: 80,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.5,
      quality_score: 85,
      orientation: "landscape",
      scene_group: 1,
      culled: false,
      dominant_hex: "#334455",
      beats: [],
      bpm: null,
      energy_curve: [],
      speech_segments: [],
      tags: [],
      ...(overrides.signals ?? {}),
    },
    ...overrides,
  };
}

function makeClip(overrides: Partial<VideoClip> & { id: string; asset_id: string }): VideoClip {
  return {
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
    label: overrides.id,
    alternatives: [],
    ...overrides,
  };
}

function makeAudio(overrides: Partial<AudioClip> & { id: string; asset_id: string }): AudioClip {
  return {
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

function makeTimeline(overrides?: Partial<Timeline>): Timeline {
  return {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    markers: [],
    ...overrides,
  };
}

function makeProject(tl: Timeline, assets: MediaAsset[]): Project {
  return {
    version: 1,
    name: "Cycle 3 Test",
    root_dir: "/tmp/c3",
    project_dir: "/tmp/c3/.ov",
    assets,
    branches: { [tl.name]: JSON.parse(JSON.stringify(tl)) as Timeline },
    active_branch: tl.name,
    duel_cards: [],
  };
}

function makeCtx(proj: Project, workingTl?: Timeline): DirectorToolContext {
  return {
    project: proj,
    timeline: JSON.parse(JSON.stringify(workingTl ?? proj.branches[proj.active_branch]!)) as Timeline,
    activePin: null,
    allowDialogue: true,
    sourcedResources: [],
    pendingVisualFrames: [],
    toolLog: [],
  };
}

const TEST_CFG: OpenAiConfig = {
  baseUrl: "https://mock.local/v1",
  apiKey: "test-key",
  model: "gpt-text-main",
  visionModel: "gpt-vision-heavy",
};

describe("Cycle 3 Track 1 — Verified Round 2 P0/P1 Regression Suite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetNativeToolsSupportCache();
  });

  // 1. P0 manage_branches crash & state corruption
  it("1. manage_branches normalizes names, rejects duplicates, preserves main on create, and warns on unsaved switch", async () => {
    const a1 = makeAsset({ id: "v01" });
    const mainTl = makeTimeline({ video_clips: [makeClip({ id: "c01", asset_id: "v01", duration: 5 })] });
    const proj = makeProject(mainTl, [a1]);
    const ctx = makeCtx(proj);

    // Mutate in-turn working timeline before creating a branch
    ctx.timeline.video_clips[0]!.duration = 8;

    // Uppercase name normalizes to lowercase without crashing and keeps main intact at 5s!
    const createRes = await executeDirectorTool(ctx, "manage_branches", {
      action: "create",
      branch_name: "Short_Cut",
    });
    expect(createRes.ok).toBe(true);
    expect(ctx.project.active_branch).toBe("short_cut");
    expect(ctx.project.branches.short_cut!.video_clips[0]!.duration).toBe(8);
    expect(ctx.project.branches.main!.video_clips[0]!.duration).toBe(5);

    // Creating duplicate (case-insensitively) returns clear error
    const dupRes = await executeDirectorTool(ctx, "manage_branches", {
      action: "create",
      branch_name: "SHORT_CUT",
    });
    expect(dupRes.ok).toBe(false);
    expect((dupRes.data as { error?: string }).error).toContain("Branch already exists");

    // Mutate short_cut working timeline, then switch case-insensitively to MAIN -> emits unsaved edits warning
    ctx.timeline.video_clips[0]!.label = "Unsaved edit";
    const switchRes = await executeDirectorTool(ctx, "manage_branches", {
      action: "switch",
      branch_name: "MAIN",
    });
    expect(switchRes.ok).toBe(true);
    expect(ctx.project.active_branch).toBe("main");
    expect((switchRes.data as { warning?: string }).warning).toContain("unsaved edit");
    expect(ctx.timeline.video_clips[0]!.duration).toBe(5);

    // Missing branch preserves clean error
    const missingRes = await executeDirectorTool(ctx, "manage_branches", {
      action: "switch",
      branch_name: "nonexistent",
    });
    expect(missingRes.ok).toBe(false);
  });

  // 2. P0 alignScriptToSpeechSegments crash on < 0.04s blips
  it("2. alignScriptToSpeechSegments handles <0.04s blips and NaN segments without crashing", () => {
    const words = alignScriptToSpeechSegments(
      "Hello world test",
      [
        { start: 0.1, end: 0.12 },
        { start: Number.NaN, end: 1.0 },
        { start: 2.0, end: 1.9 },
      ],
      4,
      1.0
    );
    expect(words.length).toBe(3);
    expect(words[0]!.start).toBeGreaterThanOrEqual(1.0);
    expect(words[2]!.end).toBeGreaterThan(words[0]!.start);
  });

  // 3. P0 deleteTranscriptRange & removeFillerWordsFromTimeline duplicate IDs & A/V desync
  it("3. deleteTranscriptRange & removeFillerWordsFromTimeline keep unique IDs, merge adjacent fillers, and sync V1/V2/A1/overlays", () => {
    const v1Asset = makeAsset({
      id: "v01",
      duration_sec: 15,
      signals: {
        ...makeAsset({ id: "v01" }).signals,
        transcript: "Hello um uh world great day um bye",
        transcript_words: [
          { word: "Hello", start: 0.2, end: 0.8, filler: false },
          { word: "um", start: 2.0, end: 2.25, filler: true },
          { word: "uh", start: 2.28, end: 2.5, filler: true },
          { word: "world", start: 3.0, end: 3.6, filler: false },
          { word: "great", start: 5.0, end: 5.5, filler: false },
          { word: "um", start: 7.0, end: 7.3, filler: true },
          { word: "bye", start: 8.5, end: 9.0, filler: false },
        ],
      },
    });
    const broll = makeAsset({ id: "v02", duration_sec: 10 });
    const vo = makeAsset({ id: "a01", kind: "audio", duration_sec: 12 });

    const tl = makeTimeline({
      video_clips: [
        makeClip({ id: "c01", asset_id: "v01", track: 1, timeline_start: 0, duration: 10 }),
        makeClip({ id: "v2_1", asset_id: "v02", track: 2, timeline_start: 6.0, duration: 2.0 }),
      ],
      audio_clips: [
        makeAudio({ id: "vo01", asset_id: "a01", track: 1, timeline_start: 0, duration: 10, volume: 1 }),
      ],
      overlays: [
        {
          id: "ov_straddle",
          kind: "title",
          timeline_start: 2.2,
          duration: 2.0,
          text: "Straddling",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
        },
        {
          id: "ov_after",
          kind: "title",
          timeline_start: 8.0,
          duration: 1.5,
          text: "After",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
        },
      ],
    });

    // Sequential cuts via deleteTranscriptRange produce unique IDs and sync V2 + straddling overlay
    const cut1 = deleteTranscriptRange(tl, [v1Asset, broll, vo], 2.0, 3.0);
    const cut2 = deleteTranscriptRange(cut1, [v1Asset, broll, vo], 5.0, 6.0);
    const vIds = cut2.video_clips.map((c) => c.id);
    const aIds = cut2.audio_clips.map((a) => a.id);
    expect(new Set(vIds).size).toBe(vIds.length);
    expect(new Set(aIds).size).toBe(aIds.length);

    // Check straddling overlay after cut1 [2.0..3.0]: ov_straddle was [2.2..4.2], overlap=0.8 -> starts at 2.0, dur=1.2
    const straddled = cut1.overlays.find((o) => o.id === "ov_straddle")!;
    expect(straddled.timeline_start).toBeCloseTo(2.0, 2);
    expect(straddled.duration).toBeCloseTo(1.2, 2);
    // V2 clip shifted left by 1.0s (from 6.0 -> 5.0)
    const v2Moved = cut1.video_clips.find((c) => c.id === "v2_1")!;
    expect(v2Moved.timeline_start).toBeCloseTo(5.0, 2);
    // Overlay after cut shifted left by 1.0s (from 8.0 -> 7.0)
    const ovAfter = cut1.overlays.find((o) => o.id === "ov_after")!;
    expect(ovAfter.timeline_start).toBeCloseTo(7.0, 2);

    // Adjacent fillers ("um" 2.0..2.25 & "uh" 2.28..2.5) merge cleanly without double cutting
    const fillerRes = removeFillerWordsFromTimeline(tl, [v1Asset, broll, vo]);
    expect(fillerRes.removedCount).toBe(3);
    const fillerVIds = fillerRes.timeline.video_clips.map((c) => c.id);
    expect(new Set(fillerVIds).size).toBe(fillerVIds.length);
  });

  // 4. P0 forkHighlightBranch audio corruption & stale fork
  it("4. forkHighlightBranch forks sourceTimeline without mutating main, trims audio/V2 accurately, and drops <0.1s slivers", async () => {
    const v1 = makeAsset({ id: "v01", duration_sec: 30 });
    const v2 = makeAsset({ id: "v02", duration_sec: 20 });
    const bgm = makeAsset({ id: "a_bgm", kind: "audio", duration_sec: 14 });
    const sfx = makeAsset({ id: "a_sfx", kind: "audio", duration_sec: 3 });

    const committedTl = makeTimeline({
      video_clips: [makeClip({ id: "c01", asset_id: "v01", timeline_start: 0, duration: 20 })],
      audio_clips: [
        makeAudio({ id: "au_early", asset_id: "a_sfx", track: 3, timeline_start: 0, duration: 2, source_in: 0 }),
        makeAudio({ id: "au_mid", asset_id: "a_bgm", track: 2, timeline_start: 8, duration: 10, source_in: 2 }),
      ],
    });
    const proj = makeProject(committedTl, [v1, v2, bgm, sfx]);
    const workingTl: Timeline = {
      ...JSON.parse(JSON.stringify(committedTl)),
      video_clips: [
        ...committedTl.video_clips,
        // V2 video clip starting at 6s, duration 8s -> overlaps [10, 16] with deltaIn = 4s
        makeClip({ id: "v2_cut", asset_id: "v02", track: 2, timeline_start: 6, duration: 8, source_in: 1, speed: 1 }),
        // Tiny V2 sliver overlapping [10, 16] by only 0.06s -> dropped
        makeClip({ id: "v2_sliver", asset_id: "v02", track: 2, timeline_start: 15.94, duration: 2 }),
      ],
    };

    const forked = forkHighlightBranch(
      proj,
      { id: "hl1", title: "Peak", reason: "Peak", score: 90, start_sec: 10, end_sec: 16, duration_sec: 6 },
      false,
      undefined,
      workingTl
    );

    // Main branch remains untouched (still 1 video clip, no v2_cut)
    expect(forked.branches.main!.video_clips.length).toBe(1);
    const hlTl = forked.branches[forked.active_branch]!;

    // Non-overlapping early audio excluded; overlapping au_mid trimmed accurately
    expect(hlTl.audio_clips.find((a) => a.id === "au_early")).toBeUndefined();
    const midAu = hlTl.audio_clips.find((a) => a.id === "au_mid")!;
    expect(midAu.timeline_start).toBe(0);
    expect(midAu.source_in).toBeCloseTo(4, 2); // 2 + (10 - 8)
    expect(midAu.duration).toBeCloseTo(6, 2); // min(6, 14 - 4)

    // V2 video clip advanced source_in by 4s (1 + 4 = 5); sliver dropped
    const v2Clip = hlTl.video_clips.find((c) => c.id === "v2_cut")!;
    expect(v2Clip.timeline_start).toBe(0);
    expect(v2Clip.duration).toBeCloseTo(4, 2);
    expect(v2Clip.source_in).toBeCloseTo(5, 2);
    expect(hlTl.video_clips.find((c) => c.id === "v2_sliver")).toBeUndefined();
  });

  // 5. P1 fx.wordCaption subtitle recognition, overlap prevention & muted-track filtering
  it("5. unifies fx.wordCaption subtitle detection, prevents caption overlaps, and skips muted tracks/clips", () => {
    const wordCapOv: OverlayClip = {
      id: "cap_01",
      kind: "custom_canvas",
      timeline_start: 0,
      duration: 0.6,
      text: "One two three four five six seven",
      subtext: "caption:pop",
      x: 0.5,
      y: 0.85,
      font_size: 40,
      color: "#fff",
      bg_color: "transparent",
      render_code: `fx.wordCaption([{word:"One",relStart:0,relEnd:0.2}], t, dur, { style: "pop", yNorm: 0.87 });`,
    };
    expect(isSubtitleOverlay(wordCapOv)).toBe(true);

    const tl = makeTimeline({
      video_clips: [makeClip({ id: "c01", asset_id: "v01", duration: 10 })],
      overlays: [wordCapOv],
    });
    // Critic reading-speed audit skips fx.wordCaption (and ignores caption:* subtext)
    expect(auditEditorialPacingAndOverlays(tl, []).length).toBe(0);
    // Critic inspection timestamps do not hijack focus onto subtitle-only fx.wordCaption
    const moments = pickInspectionTimestamps(tl);
    expect(moments.every((m) => !m.label.includes("One two"))).toBe(true);

    // syncTimelineAndSubtitlesToVoiceover replaces fx.wordCaption instead of double-stacking
    const synced = syncTimelineAndSubtitlesToVoiceover(
      tl,
      [{ text: "New narration line", start_sec: 0, end_sec: 2.5 }],
      2.5
    );
    expect(synced.overlays.filter(isSubtitleOverlay).length).toBe(1);
    expect(synced.overlays.length).toBe(1);

    // generateWordCaptions clamps adjacent captions to prevent overlap & enforces relEnd >= relStart + 0.08
    const fastAsset = makeAsset({
      id: "v01",
      duration_sec: 10,
      signals: {
        ...makeAsset({ id: "v01" }).signals,
        transcript_words: [
          { word: "First.", start: 0.0, end: 0.1 },
          { word: "Second.", start: 0.12, end: 0.14 },
          { word: "Third.", start: 0.25, end: 0.26 },
          { word: "Fourth.", start: 0.28, end: 0.3 },
        ],
      },
    });
    const capRes = generateWordCaptions(
      makeTimeline({ video_clips: [makeClip({ id: "c01", asset_id: "v01", duration: 5, volume: 1 })] }),
      [fastAsset],
      "clean"
    );
    for (let i = 0; i < capRes.timeline.overlays.length - 1; i++) {
      const a = capRes.timeline.overlays[i]!;
      const b = capRes.timeline.overlays[i + 1]!;
      expect(a.timeline_start + a.duration).toBeLessThanOrEqual(b.timeline_start + 0.001);
    }

    // buildTimelineTranscript skips muted tracks and muted clips
    const mutedTrackTl = makeTimeline({
      track_states: { V1: { muted: true } },
      video_clips: [makeClip({ id: "c01", asset_id: "v01", duration: 5, volume: 1 })],
    });
    expect(buildTimelineTranscript(mutedTrackTl, [fastAsset]).length).toBe(0);

    const mutedClipTl = makeTimeline({
      video_clips: [makeClip({ id: "c01", asset_id: "v01", duration: 5, volume: 0 })],
    });
    expect(buildTimelineTranscript(mutedClipTl, [fastAsset]).length).toBe(0);
  });

  // 6. P1 diffUtils preview-vs-commit parity, granular modify_style & label/alternatives diffing
  it("6. diffUtils diffs label/alternatives, emits granular modify_style hunks, and preserves Lift gaps across preview & commit", () => {
    const c1 = makeClip({ id: "c01", asset_id: "v01", timeline_start: 0, duration: 3, label: "Old", alternatives: ["v02"] });
    const c1Next = { ...c1, label: "New Hero", alternatives: ["v02", "v03"] };
    const desc = describeClipChanges(c1, c1Next);
    expect(desc.some((d) => d.includes("label"))).toBe(true);
    expect(desc.some((d) => d.includes("alternatives"))).toBe(true);

    // Base timeline has an intentional Lift gap between c01 [0..3] and c02 [5..8]
    const base = makeTimeline({
      video_clips: [
        c1,
        makeClip({ id: "c02", asset_id: "v01", timeline_start: 5, duration: 3 }),
      ],
    });
    const proposed: Timeline = {
      ...base,
      width: 1080,
      height: 1920,
      color_look: "teal_orange",
      track_states: { A2: { muted: true } },
      markers: [{ id: "m1", time: 2, label: "Drop", kind: "chapter" }],
    };
    const diff = computeTimelineDiff("d-gran", "Multi-style", base, proposed);
    expect(diff.hunks.map((h) => h.target_id)).toEqual([
      "style:canvas",
      "style:look",
      "style:tracks",
      "style:markers",
    ]);
    // Each hunk's after_style contains ONLY its changed fields
    expect(Object.keys(diff.hunks[0]!.after_style!)).toEqual(["width", "height"]);
    expect(Object.keys(diff.hunks[1]!.after_style!)).toEqual(["color_look"]);

    // Accept only look & markers; preview === commit AND Lift gap [3..5] is preserved!
    let resolved = diff;
    for (const h of resolved.hunks) {
      resolved = setHunkStatus(
        resolved,
        h.id,
        h.target_id === "style:look" || h.target_id === "style:markers" ? "accepted" : "rejected"
      );
    }
    const preview = materializeDiff(base, resolved, false);
    const committedProj = commitDiffToProject({ ...makeProject(base, []), pending_diff: resolved });
    const committed = committedProj.branches.main!;
    expect(preview).toEqual(committed);
    expect(committed.width).toBe(1920);
    expect(committed.color_look).toBe("teal_orange");
    expect(committed.markers.length).toBe(1);
    expect(committed.track_states).toBeUndefined();
    expect(committed.video_clips[1]!.timeline_start).toBe(5); // Lift gap preserved!
  });

  // 7. P1 Read-only Q&A preserves pending_diff & terminateLoop immediately breaks parallel tools
  it("7. directorLoop read-only Q&A preserves existing pending_diff hunk statuses and terminateLoop stops parallel tools", async () => {
    const v01 = makeAsset({ id: "v01" });
    const baseTl = makeTimeline({
      video_clips: [makeClip({ id: "c01", asset_id: "v01", duration: 4 })],
    });
    const editedTl = makeTimeline({
      video_clips: [makeClip({ id: "c01", asset_id: "v01", duration: 6 })],
      color_look: "noir_bw",
    });
    const existingDiff = setHunkStatus(
      computeTimelineDiff("diff-existing", "prior edit", baseTl, editedTl),
      "hunk-01",
      "accepted"
    );
    const proj: Project = {
      ...makeProject(baseTl, [v01]),
      pending_diff: existingDiff,
    };

    // Mock read-only answer turn (no mutating tools)
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Your timeline is 6 seconds long." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const qaRes = await runDirectorAgentLoop(TEST_CFG, proj, "How long is my video?", { start: 0, end: 0 });
    expect(qaRes.mode).toBe("answer");
    expect(qaRes.diff.id).toBe("diff-existing");
    expect(qaRes.diff.hunks[0]!.status).toBe("accepted");

    // Mock parallel tool call: ask_clarification followed by edit_video_clips -> edit_video_clips MUST NOT execute!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "ask_clarification",
                      arguments: JSON.stringify({
                        reply: "Which style?",
                        questions: [{ question: "Style?", options: ["Minimal", "Bold"] }],
                      }),
                    },
                  },
                  {
                    id: "call_2",
                    type: "function",
                    function: {
                      name: "edit_video_clips",
                      arguments: JSON.stringify({
                        ops: [{ op: "remove", id: "c01" }],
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
    const clarifyRes = await runDirectorAgentLoop(
      TEST_CFG,
      makeProject(baseTl, [v01]),
      "Make it cooler",
      { start: 0, end: 0 },
      null,
      { autonomy: "copilot" }
    );
    expect(clarifyRes.mode).toBe("clarify");
    expect(clarifyRes.toolLog.map((t) => t.name)).toEqual(["ask_clarification"]);
    expect(clarifyRes.proposed.video_clips.length).toBe(1);
  });

  // 8. P1 Audio-coordinate alignment & EOF caps
  it("8. aligns audio coordinates for beats/drops/highlights and enforces EOF & J-cut source_in caps", () => {
    const vo = makeAsset({ id: "a_vo", kind: "audio", duration_sec: 10, signals: { ...makeAsset({ id: "a_vo" }).signals, beats: [1.0, 2.0, 3.0] } });
    // BGM has beats in source coordinates at 12.0s, 14.0s, 16.0s; with source_in=10, timeline_start=2 -> timeline beats at 4.0s, 6.0s, 8.0s!
    const bgm = makeAsset({
      id: "a_bgm",
      kind: "audio",
      duration_sec: 20,
      signals: {
        ...makeAsset({ id: "a_bgm" }).signals,
        bpm: 120,
        beats: [12.0, 14.0, 16.0],
        energy_curve: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.85, 0.9, 0.2, 0.2],
      },
    });
    // Video asset is only 3.9s long so beat snap at 4.0s must NOT stretch past EOF!
    const shortVid = makeAsset({ id: "v_short", duration_sec: 3.9 });
    const talkVid = makeAsset({
      id: "v_talk",
      duration_sec: 10,
      has_audio: true,
      signals: { ...makeAsset({ id: "v_talk" }).signals, speech_segments: [{ start: 0, end: 5 }] },
    });

    const tl = makeTimeline({
      video_clips: [
        makeClip({ id: "c01", asset_id: "v_short", timeline_start: 0, duration: 3.8, source_in: 0 }),
        makeClip({ id: "c02", asset_id: "v_talk", timeline_start: 3.8, duration: 3.0, source_in: 0 }),
        makeClip({ id: "c03", asset_id: "v_talk", timeline_start: 6.8, duration: 3.0, source_in: 0.25 }),
      ],
      audio_clips: [
        makeAudio({ id: "vo1", asset_id: "a_vo", track: 1, timeline_start: 0, duration: 10, source_in: 0 }),
        makeAudio({ id: "bgm1", asset_id: "a_bgm", track: 2, timeline_start: 2, duration: 10, source_in: 10 }),
      ],
    });

    // snapTimelineToBeats picks track 2 (BGM), projects beats to timeline coords, and respects v_short EOF (3.9s < 4.0s)
    const snapped = snapTimelineToBeats(tl, [vo, bgm, shortVid, talkVid]);
    expect(snapped.video_clips[0]!.duration).toBeLessThanOrEqual(3.9);

    // polishPacingWithDropsAndJLCuts: c02 has source_in=0 (no J-cut!), c03 has source_in=0.25 -> j_cut_sec=0.25
    const paced = polishPacingWithDropsAndJLCuts(tl, [vo, bgm, shortVid, talkVid]);
    expect(paced.timeline.video_clips.find((c) => c.id === "c02")!.j_cut_sec).toBeUndefined();
    expect(paced.timeline.video_clips.find((c) => c.id === "c03")!.j_cut_sec).toBeCloseTo(0.25, 2);

    // findHighlightMoments projects timeline window into BGM source coordinates
    const hls = findHighlightMoments(tl, [vo, bgm, shortVid, talkVid], 2, 4);
    expect(hls.length).toBeGreaterThan(0);
  });

  // 9. P1 tightenSpeechTimeline
  it("9. tightenSpeechTimeline early-returns untouched when no cuts, caps EOF, uses unique IDs, and remaps overlays/V2/markers", () => {
    const noSpeechAsset = makeAsset({ id: "v_nospeech", duration_sec: 10 });
    const noSpeechTl = makeTimeline({
      voice_enhance: false,
      video_clips: [makeClip({ id: "c01", asset_id: "v_nospeech", duration: 6 })],
    });
    const untouched = tightenSpeechTimeline(noSpeechTl, [noSpeechAsset]);
    expect(untouched.cutsCreated).toBe(0);
    expect(untouched.removedSec).toBe(0);
    expect(untouched.timeline.voice_enhance).toBe(false);

    const speechAsset = makeAsset({
      id: "v_speech",
      duration_sec: 10,
      signals: {
        ...makeAsset({ id: "v_speech" }).signals,
        speech_segments: [
          { start: 0.4, end: 2.0 },
          { start: 7.5, end: 9.8 },
        ],
      },
    });
    const broll = makeAsset({ id: "v_broll", duration_sec: 6 });
    const speechTl = makeTimeline({
      video_clips: [
        makeClip({ id: "c01", asset_id: "v_speech", track: 1, timeline_start: 0, duration: 10 }),
        makeClip({ id: "c01_s1", asset_id: "v_broll", track: 2, timeline_start: 8.0, duration: 1.5 }),
      ],
      overlays: [
        {
          id: "ov_late",
          kind: "title",
          timeline_start: 8.0,
          duration: 1.5,
          text: "Late Title",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
        },
      ],
      markers: [{ id: "mk1", time: 8.5, label: "Chapter 2", kind: "chapter" }],
    });

    const tight = tightenSpeechTimeline(speechTl, [speechAsset, broll]);
    expect(tight.cutsCreated).toBe(1);
    const ids = tight.timeline.video_clips.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length); // No collision with existing c01_s1!
    // Every V1 clip respects asset EOF (source_in + duration * speed <= 10)
    for (const c of tight.timeline.video_clips.filter((x) => x.track === 1)) {
      expect(c.source_in + c.duration * c.speed).toBeLessThanOrEqual(10.01);
    }
    // Late overlay, V2 cutaway, and marker shifted left into tightened timeline!
    expect(tight.timeline.overlays[0]!.timeline_start).toBeLessThan(5.0);
    expect(tight.timeline.video_clips.find((c) => c.track === 2)!.timeline_start).toBeLessThan(5.0);
    expect(tight.timeline.markers[0]!.time).toBeLessThan(5.5);
  });

  // 10. P1 compactSessionMemory fixes
  it("10. compactSessionMemory uses cfg.model, preserves existing arrays on empty LLM lists, enforces char budget, stores timestamp watermark, and dedups before slicing", async () => {
    const existing = {
      ...createEmptySessionMemory(),
      creative_goal: "Brand launch film",
      user_corrections: ["Never use neon pink"],
      visual_style: ["Editorial monochrome"],
      audio_and_pacing: ["120 BPM crisp cuts"],
      key_decisions: ["Locked 16:9 aspect"],
    };

    // Deterministic dedup-before-slice: 8 duplicate style messages shouldn't wipe existing unique style!
    const dupMsgs: AgentMessage[] = Array.from({ length: 8 }, (_, i) => ({
      id: `m-${i}`,
      role: "user",
      content: "Keep dark cinema color aesthetic",
      timestamp: 1000 + i * 100,
    }));
    const det = mergeSessionMemoryDeterministic(existing, dupMsgs);
    expect(det.visual_style).toContain("Editorial monochrome");
    expect(det.compacted_through_timestamp).toBe(1700);
    // Fallback timestamp watermark works when compacted_through_id is missing from messages
    const remaining = getUncompactedTurns(
      [
        { id: "old-pruned", role: "user", content: "Old", timestamp: 1200 },
        { id: "new-turn", role: "user", content: "Fresh", timestamp: 2000 },
      ],
      { ...det, compacted_through_id: "deleted-id" }
    );
    expect(remaining.map((m) => m.id)).toEqual(["new-turn"]);

    // LLM compaction uses cfg.model (NOT cfg.visionModel), caps total chars, and preserves non-empty existing arrays
    let capturedBody: { model?: string; messages?: Array<{ content?: string }> } = {};
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  creative_goal: "",
                  visual_style: [],
                  audio_and_pacing: [],
                  key_decisions: [],
                  user_corrections: [],
                  open_threads: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const hugeMsgs: AgentMessage[] = Array.from({ length: 40 }, (_, i) => ({
      id: `h-${i}`,
      role: "user",
      content: `Turn ${i}: ${"x".repeat(2000)}`,
      timestamp: 3000 + i * 10,
    }));
    const compacted = await compactSessionMemory(TEST_CFG, existing, hugeMsgs);
    expect(capturedBody.model).toBe("gpt-text-main");
    expect((capturedBody.messages?.[0]?.content ?? "").length).toBeLessThan(32_000);
    expect(compacted.user_corrections).toEqual(["Never use neon pink"]);
    expect(compacted.visual_style).toEqual(["Editorial monochrome"]);
    expect(compacted.audio_and_pacing).toEqual(["120 BPM crisp cuts"]);
    expect(compacted.key_decisions).toEqual(["Locked 16:9 aspect"]);
    expect(compacted.compacted_through_timestamp).toBe(3390);
  });

  // 11. P1 smartAutoReframeTimeline, autoColorMatchTimeline, autoMatchBRollCutaways
  it("11. hardens smartAutoReframeTimeline, autoColorMatchTimeline, and autoMatchBRollCutaways", () => {
    const v1 = makeAsset({ id: "v01", duration_sec: 10, width: 1920, height: 1080 });
    const v2 = makeAsset({ id: "v02", duration_sec: 10, width: 1920, height: 1080 });
    const tl = makeTimeline({
      width: 1920,
      height: 1080,
      video_clips: [
        makeClip({
          id: "c01",
          asset_id: "v01",
          track: 1,
          duration: 5,
          keyframes: {
            opacity: [{ time_sec: 0, value: 1 }],
            x: [{ time_sec: 0, value: 0.7 }, { time_sec: 5, value: 0.8 }],
          },
        }),
        makeClip({
          id: "c02",
          asset_id: "v02",
          track: 2,
          duration: 4,
          motion: { start_scale: 0.5, end_scale: 0.5, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "linear" },
        }),
      ],
      overlays: [
        {
          id: "cap_01",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 3,
          text: "Caption",
          x: 0.5,
          y: 0.87,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
          render_code: `fx.wordCaption([], t, dur, { style: "clean", yNorm: 0.87 });`,
        },
      ],
    });

    // Reframe to 9:16 with duplicate-clamping focal track points
    const toVert = smartAutoReframeTimeline(tl, [v1, v2], 1080, 1920, undefined, {
      v01: [
        { t: -0.4, x: 0.3, y: 0.4 },
        { t: -0.1, x: 0.35, y: 0.42 },
        { t: 2.5, x: 0.6, y: 0.45 },
      ],
    });
    const vertKfTimes = toVert.video_clips[0]!.keyframes!.x!.map((k) => k.time_sec);
    expect(new Set(vertKfTimes).size).toBe(vertKfTimes.length); // deduplicated time_sec=0!
    expect(toVert.overlays[0]!.render_code).toContain("yNorm: 0.76");
    expect(toVert.video_clips[1]!.motion.start_scale).toBeCloseTo(0.5, 2); // V2 start_scale < 1 preserved!

    // Re-running same orientation (9:16 -> 9:16) does NOT shrink font_size again
    const fontAfterFirst = toVert.overlays[0]!.font_size;
    const toVertAgain = smartAutoReframeTimeline(toVert, [v1, v2], 1080, 1920);
    expect(toVertAgain.overlays[0]!.font_size).toBe(fontAfterFirst);

    // Reframing back to 16:9 without focalTracks clears stale keyframes.x/y while keeping opacity!
    const backLand = smartAutoReframeTimeline(toVert, [v1, v2], 1920, 1080);
    expect(backLand.video_clips[0]!.keyframes?.x).toBeUndefined();
    expect(backLand.video_clips[0]!.keyframes?.y).toBeUndefined();
    expect(backLand.video_clips[0]!.keyframes?.opacity?.length).toBe(1);
    expect(backLand.overlays[0]!.render_code).toContain("yNorm: 0.87");

    // autoColorMatchTimeline preserves refClip grade, spreads LUT/temperature, and respects 0 brightness
    const refA = makeAsset({ id: "ref", signals: { ...makeAsset({ id: "ref" }).signals, brightness: 0.5, saturation: 0.5, quality_score: 95 } });
    const zeroA = makeAsset({ id: "dark", signals: { ...makeAsset({ id: "dark" }).signals, brightness: 0, saturation: 0, quality_score: 70 } });
    const gradeTl = makeTimeline({
      video_clips: [
        makeClip({
          id: "c_ref",
          asset_id: "ref",
          color: { brightness: 0.1, contrast: 1.15, saturation: 1.05, lut_preset: "kodak_2383", temperature: 0.25 },
        }),
        makeClip({
          id: "c_dark",
          asset_id: "dark",
          color: { brightness: 0, contrast: 1, saturation: 1, lut_preset: "fuji_eternal", temperature: -0.2 },
        }),
      ],
    });
    const matched = autoColorMatchTimeline(gradeTl, [refA, zeroA], "c_ref");
    expect(matched.timeline.video_clips[0]!.color.lut_preset).toBe("kodak_2383");
    expect(matched.timeline.video_clips[0]!.color.brightness).toBe(0.1);
    const darkMatched = matched.timeline.video_clips[1]!;
    expect(darkMatched.color.lut_preset).toBe("fuji_eternal");
    expect(darkMatched.color.temperature).toBe(-0.2);
    expect(darkMatched.color.brightness).toBeGreaterThan(0.1); // 0 brightness wasn't misread as 0.48!

    // autoMatchBRollCutaways: CJK bigram match, skips <0.5s videos, clamps video duration to EOF
    const cjkHero = makeAsset({ id: "v_main", duration_sec: 12, signals: { ...makeAsset({ id: "v_main" }).signals, visual_caption: "主持人口播" } });
    const cjkBroll = makeAsset({ id: "v_tokyo", duration_sec: 1.2, signals: { ...makeAsset({ id: "v_tokyo" }).signals, visual_caption: "东京铁塔夜景航拍" } });
    const tinyClip = makeAsset({ id: "v_tiny", duration_sec: 0.3, signals: { ...makeAsset({ id: "v_tiny" }).signals, visual_caption: "东京铁塔" } });
    const cjkTl = makeTimeline({
      video_clips: [makeClip({ id: "c01", asset_id: "v_main", duration: 10 })],
      overlays: [
        {
          id: "ov1",
          kind: "title",
          timeline_start: 2.0,
          duration: 3.0,
          text: "今天我们去看东京铁塔",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "transparent",
        },
      ],
    });
    const brollRes = autoMatchBRollCutaways(cjkTl, [cjkHero, cjkBroll, tinyClip]);
    expect(brollRes.addedCount).toBe(1);
    const added = brollRes.timeline.video_clips.find((c) => c.track === 2)!;
    expect(added.asset_id).toBe("v_tokyo");
    expect(added.duration).toBeCloseTo(1.2, 2); // Clamped to v_tokyo's 1.2s duration (NOT 1.5s!)
  });

  // 12. P1 Locked-track guards + batch/VO-sync/ResourceScout fixes
  it("12. enforces locked-track guards, fixes edit_audio_and_style/overlays/video Lift gaps, VO sync, and resourceScout", async () => {
    const v1 = makeAsset({ id: "v01", duration_sec: 5 });
    const bgm = makeAsset({ id: "a_bgm", kind: "audio", duration_sec: 6 });

    // Locked-track guards across all 8 studio tools
    const lockedTl = makeTimeline({
      track_states: {
        V1: { locked: true },
        V2: { locked: true },
        A1: { locked: true },
        A2: { locked: true },
        A3: { locked: true },
      },
      video_clips: [
        makeClip({ id: "c01", asset_id: "v01", track: 1, timeline_start: 0, duration: 3 }),
        makeClip({ id: "c02", asset_id: "v01", track: 1, timeline_start: 5, duration: 3 }),
      ],
      audio_clips: [makeAudio({ id: "au1", asset_id: "a_bgm", track: 2, duration: 5 })],
    });
    const lockedCtx = makeCtx(makeProject(lockedTl, [v1, bgm]));
    for (const [tool, args] of [
      ["remove_filler_words", {}],
      ["cut_transcript_or_silences", { mode: "remove_silences" }],
      ["smart_auto_reframe", { aspect_ratio: "9:16" }],
      ["auto_color_match", {}],
      ["auto_match_broll", {}],
      ["polish_pacing", {}],
      ["synthesize_voiceover", { segments: [{ start_sec: 0, text: "Hello" }] }],
      ["synthesize_sfx", { cues: [{ time_sec: 0, kind: "pop" }] }],
    ] as const) {
      const r = await executeDirectorTool(lockedCtx, tool, args as Record<string, unknown>);
      expect(r.ok).toBe(false);
      expect(String((r.data as { error?: string }).error)).toContain("locked");
    }

    // edit_audio_and_style: track=0 or bad track cannot bypass A2 lock; missing marker remove warns; duplicate marker add gets unique ID
    const a2LockedTl = makeTimeline({
      track_states: { A2: { locked: true } },
      audio_clips: [makeAudio({ id: "au_a1", asset_id: "a_bgm", track: 1, duration: 4 })],
    });
    const a2Ctx = makeCtx(makeProject(a2LockedTl, [v1, bgm]));
    const auRes = await executeDirectorTool(a2Ctx, "edit_audio_and_style", {
      audio_ops: [{ op: "update", id: "au_a1", track: 0 }],
      marker_ops: [
        { op: "remove", id: "ghost_mk" },
        { op: "add", id: "mk_dup", time: 1, label: "A" },
        { op: "add", id: "mk_dup", time: 2, label: "B" },
      ],
    });
    expect(auRes.ok).toBe(true);
    expect(a2Ctx.timeline.audio_clips[0]!.track).toBe(1); // targetTrack reused (clamped to 1, NOT mutated to locked A2!)
    expect(a2Ctx.timeline.markers.length).toBe(2);
    expect(new Set(a2Ctx.timeline.markers.map((m) => m.id)).size).toBe(2);
    expect((auRes.data as { warnings?: string[] }).warnings?.some((w) => w.includes("ghost_mk"))).toBe(true);

    // edit_overlays: removing an ID allows re-adding same ID in same batch
    const ovCtx = makeCtx(
      makeProject(
        makeTimeline({
          overlays: [
            {
              id: "hero1",
              kind: "title",
              timeline_start: 0,
              duration: 2,
              text: "Old",
              x: 0.5,
              y: 0.5,
              font_size: 40,
              color: "#fff",
              bg_color: "transparent",
            },
          ],
        }),
        [v1]
      )
    );
    await executeDirectorTool(ovCtx, "edit_overlays", {
      ops: [
        { op: "remove", id: "hero1" },
        { op: "add", id: "hero1", text: "Reborn", timeline_start: 1, duration: 2 },
      ],
    });
    expect(ovCtx.timeline.overlays.length).toBe(1);
    expect(ovCtx.timeline.overlays[0]!.id).toBe("hero1");
    expect(ovCtx.timeline.overlays[0]!.text).toBe("Reborn");

    // edit_video_clips: volume/color metadata edit preserves Lift gap on V1!
    const liftTl = makeTimeline({
      video_clips: [
        makeClip({ id: "c01", asset_id: "v01", track: 1, timeline_start: 0, duration: 2 }),
        makeClip({ id: "c02", asset_id: "v01", track: 1, timeline_start: 5, duration: 2 }),
      ],
    });
    const liftCtx = makeCtx(makeProject(liftTl, [v1]));
    await executeDirectorTool(liftCtx, "edit_video_clips", {
      ops: [{ op: "update", id: "c01", volume: 0 }],
    });
    expect(liftCtx.timeline.video_clips[1]!.timeline_start).toBe(5);

    // syncTimelineAndSubtitlesToVoiceover: lockstep filter of (plannedStarts, cues), V2 warp, video/BGM EOF caps
    const voSyncTl = makeTimeline({
      video_clips: [
        makeClip({ id: "c01", asset_id: "v01", track: 1, timeline_start: 0, duration: 3 }),
        makeClip({ id: "c02", asset_id: "v01", track: 2, timeline_start: 1.5, duration: 1.5 }),
      ],
      audio_clips: [makeAudio({ id: "bgm1", asset_id: "a_bgm", track: 2, timeline_start: 0, duration: 3 })],
    });
    const syncedVo = syncTimelineAndSubtitlesToVoiceover(
      voSyncTl,
      [
        { text: "", start_sec: 0, end_sec: 0 }, // invalid cue at index 0!
        { text: "Real cue 1", start_sec: 0, end_sec: 4 },
        { text: "Real cue 2", start_sec: 4.5, end_sec: 8 },
      ],
      8.0,
      [0, 0.2, 2.0],
      [v1, bgm]
    );
    // V1 and BGM durations are capped to asset EOF (5s for v01, 6s for a_bgm)
    expect(syncedVo.video_clips.find((c) => c.id === "c01")!.duration).toBeLessThanOrEqual(5);
    expect(syncedVo.audio_clips[0]!.duration).toBeLessThanOrEqual(6);
    // V2 clip warped alongside V1!
    expect(syncedVo.video_clips.find((c) => c.id === "c02")!.timeline_start).toBeGreaterThan(1.5);

    // resourceScout: null/"" startSec falls back to timeHint, explicit "landscape" respected on portrait timeline
    const portraitProj = makeProject(makeTimeline({ width: 1080, height: 1920 }), []);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  shouldScout: true,
                  rationale: "Import clip",
                  tasks: [
                    {
                      kind: "url_video",
                      query: "clip",
                      role: "Main clip",
                      targetSlot: "v1_broll",
                      orientation: "landscape",
                      url: "https://example.com/watch?v=123",
                      startSec: null,
                      endSec: "",
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const scoutPlan = await planResourceScoutTasks(
      TEST_CFG,
      "Import 0:15-0:28 from https://example.com/watch?v=123",
      portraitProj
    );
    expect(scoutPlan.shouldScout).toBe(true);
    expect(scoutPlan.tasks[0]!.startSec).toBe(15);
    expect(scoutPlan.tasks[0]!.endSec).toBe(28);
    expect(scoutPlan.tasks[0]!.orientation).toBe("landscape");
  });
});
