import { describe, expect, it, vi } from "vitest";
import {
  commitDiffToProject,
  materializeDiff,
  resolveAllHunks,
  type AudioClip,
  type MediaAsset,
  type Project,
  type Timeline,
  type TimelineDiff,
  type VideoClip,
} from "@video-editor/shared";
import {
  appendAssetIfMissing,
  appendAssetsIfMissing,
  applyDuelResolutionToProject,
  createBusyOpTracker,
  createPosterBackfillTracker,
  createScopedThinkingCallbacks,
  findLockedTrackForClipMove,
  formatPinnedTargetsContext,
  formatReviewNotesSummary,
  isTrackLocked,
  mergeAssetTranscriptIntoProject,
  mergeFocalPointsIntoProject,
  mergeKeyframeCaptionsIntoProject,
  mergeVisualDailiesIntoProject,
  normalizePendingDiff,
  placeSynthesizedVoiceoverOnProject,
  reduceNativeDragDropState,
  removeAssetFromProject,
  replaceSoundtrackOnA2,
  resolveAssetDestinationTrackKey,
  resolveConnectorImportAction,
  resolveDuelClipReplacement,
  resolvePosterTimeline,
  resolveUserBubbleText,
  shouldApplyAsyncProjectMutation,
  shouldClearActiveRunSnapshot,
  shouldPersistActiveRunSnapshot,
  shouldReleaseBusyOp,
  stripTrailingDuplicateUserMessage,
  swapAssetReferencesInTimeline,
  swapAssetReferencesInProject,
  type NativeDragDropTracker,
} from "./App";
import { decideChatAutoScroll, hasUnseenDuelIds } from "./components/AgentPanel";

function makeAudioClip(overrides: Partial<AudioClip> & { id: string; track: number }): AudioClip {
  return {
    asset_id: `asset-${overrides.id}`,
    timeline_start: 0,
    duration: 5,
    source_in: 0,
    volume: 0.85,
    fade_in: 0.2,
    fade_out: 0.4,
    duck_under_speech: overrides.track === 2,
    ...overrides,
  };
}

function makeTimeline(trackStates?: Timeline["track_states"]): Timeline {
  return {
    id: "tl-1",
    name: "Main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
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

describe("App audio preservation & track-lock helpers", () => {
  it("preserves A1 voiceover and all A3/A4+ detached and SFX clips when replacing A2 soundtrack", () => {
    const a1 = makeAudioClip({ id: "vo-1", track: 1 });
    const oldA2 = makeAudioClip({ id: "bgm-old", track: 2 });
    const a3Sfx = makeAudioClip({ id: "sfx-1", track: 3, timeline_start: 2.5 });
    const a4Detached = makeAudioClip({ id: "det-1", track: 4, timeline_start: 6.0 });
    const newA2 = makeAudioClip({ id: "bgm-new", track: 2 });

    const next = replaceSoundtrackOnA2([a1, oldA2, a3Sfx, a4Detached], newA2);

    expect(next.map((c) => c.id)).toEqual(["vo-1", "sfx-1", "det-1", "bgm-new"]);
    expect(next.find((c) => c.id === "bgm-old")).toBeUndefined();
    expect(next.filter((c) => c.track === 3)).toHaveLength(1);
    expect(next.filter((c) => c.track === 4)).toHaveLength(1);
  });

  it("resolves destination track keys accurately across smart auto-routing", () => {
    expect(resolveAssetDestinationTrackKey("audio", "v1")).toBe("A2");
    expect(resolveAssetDestinationTrackKey("audio", "v2")).toBe("A2");
    expect(resolveAssetDestinationTrackKey("audio", "a2")).toBe("A2");

    expect(resolveAssetDestinationTrackKey("video", "v1")).toBe("V1");
    expect(resolveAssetDestinationTrackKey("video", "v2")).toBe("V2");
    // Visual accidentally dropped on A2 routes to V1
    expect(resolveAssetDestinationTrackKey("video", "a2")).toBe("V1");
    expect(resolveAssetDestinationTrackKey("photo", "a2")).toBe("V1");
    expect(resolveAssetDestinationTrackKey("photo", "v2")).toBe("V2");

    expect(resolveAssetDestinationTrackKey("data", "v1")).toBeNull();
  });

  it("blocks cross-track video clip moves whenever either source or destination track is locked", () => {
    const unlocked = makeTimeline({});
    expect(findLockedTrackForClipMove(unlocked, 2, 1)).toBeNull();
    expect(findLockedTrackForClipMove(unlocked, 1, 2)).toBeNull();

    const v1Locked = makeTimeline({ V1: { locked: true } });
    expect(findLockedTrackForClipMove(v1Locked, 2, 1)).toBe("V1");
    expect(findLockedTrackForClipMove(v1Locked, 1, 2)).toBe("V1");

    const v2Locked = makeTimeline({ V2: { locked: true } });
    expect(findLockedTrackForClipMove(v2Locked, 2, 1)).toBe("V2");
    expect(findLockedTrackForClipMove(v2Locked, 1, 2)).toBe("V2");
  });

  it("checks track lock state accurately across A1, A2, and V3", () => {
    const unlocked = makeTimeline({});
    expect(isTrackLocked(unlocked, "A1")).toBe(false);
    expect(isTrackLocked(unlocked, "A2")).toBe(false);
    expect(isTrackLocked(unlocked, "V3")).toBe(false);
    expect(isTrackLocked(null, "V3")).toBe(false);

    const locked = makeTimeline({
      A1: { locked: true },
      A2: { locked: false },
      V3: { locked: true },
    });
    expect(isTrackLocked(locked, "A1")).toBe(true);
    expect(isTrackLocked(locked, "A2")).toBe(false);
    expect(isTrackLocked(locked, "V3")).toBe(true);
  });

  it("guards async project mutations against project switches and closed projects", () => {
    expect(shouldApplyAsyncProjectMutation({ project_dir: "/proj/a" }, "/proj/a")).toBe(true);
    expect(shouldApplyAsyncProjectMutation({ project_dir: "/proj/b" }, "/proj/a")).toBe(false);
    expect(shouldApplyAsyncProjectMutation(null, "/proj/a")).toBe(false);
    expect(shouldApplyAsyncProjectMutation(undefined, "/proj/a")).toBe(false);
  });

  it("appends uploaded/fetched assets without duplicating existing asset ids", () => {
    const a1 = { id: "asset-1", filename: "vo1.webm" } as MediaAsset;
    const a2 = { id: "asset-2", filename: "bgm.mp3" } as MediaAsset;

    expect(appendAssetIfMissing([a1], a2).map((a) => a.id)).toEqual(["asset-1", "asset-2"]);
    expect(appendAssetIfMissing([a1, a2], a2).map((a) => a.id)).toEqual(["asset-1", "asset-2"]);
  });

  it("appends multiple imported assets without duplicating existing or repeated incoming ids", () => {
    const a1 = { id: "asset-1", filename: "shot1.mp4" } as MediaAsset;
    const a2 = { id: "asset-2", filename: "shot2.mp4" } as MediaAsset;
    const a3 = { id: "asset-3", filename: "shot3.mp4" } as MediaAsset;

    const existing = [a1];
    expect(appendAssetsIfMissing(existing, [a1])).toBe(existing);
    expect(appendAssetsIfMissing(existing, [a2, a1, a3, a2]).map((a) => a.id)).toEqual([
      "asset-1",
      "asset-2",
      "asset-3",
    ]);
  });
});

function makeAsset(overrides: Partial<MediaAsset> & { id: string }): MediaAsset {
  return {
    filename: `${overrides.id}.mp4`,
    path: `/proj/a/${overrides.id}.mp4`,
    proxy_path: `/proj/a/proxies/${overrides.id}.mp4`,
    thumb_path: `/proj/a/thumbs/${overrides.id}.jpg`,
    kind: "video",
    duration_sec: 8,
    width: 1920,
    height: 1080,
    fps: 30,
    has_audio: true,
    keyframes: [
      { time: 1.0, thumb_path: `/proj/a/kf/${overrides.id}_1.jpg` },
      { time: 4.0, thumb_path: `/proj/a/kf/${overrides.id}_2.jpg` },
    ],
    signals: {
      sharpness: 0.9,
      brightness: 0.5,
      contrast: 1.0,
      saturation: 1.0,
      quality_score: 0.9,
      orientation: "landscape",
      scene_group: 0,
      culled: false,
      dominant_hex: "#223344",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      audio_class: "speech",
      tags: [],
    },
    ...overrides,
  };
}

function makeVideoClip(overrides: Partial<VideoClip> & { id: string; asset_id: string; track: number }): VideoClip {
  return {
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
    color: { brightness: 0, contrast: 1, saturation: 1 },
    speed: 1,
    volume: 1,
    label: overrides.id,
    alternatives: [],
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  const mainTl = makeTimeline();
  return {
    version: 1,
    name: "Test Project",
    root_dir: "/proj",
    project_dir: "/proj/a",
    assets: [],
    active_branch: "main",
    branches: { main: mainTl },
    story_plan: null,
    pending_diff: null,
    duel_cards: [],
    ...overrides,
  };
}

describe("Async project mutation merge helpers", () => {
  it("merges visual dailies into live project assets without clobbering concurrent timeline or asset edits", () => {
    const existingVideo = makeAsset({
      id: "v01",
      signals: {
        ...makeAsset({ id: "v01" }).signals,
        transcript: "existing transcript preserved",
      },
    });
    const concurrentlyUploaded = makeAsset({ id: "v02", filename: "new_upload.mp4" });
    const concurrentClip = makeVideoClip({ id: "clip-live", asset_id: "v02", track: 1 });
    const liveProj = makeProject({
      name: "Renamed During Indexing",
      assets: [existingVideo, concurrentlyUploaded],
      branches: {
        main: {
          ...makeTimeline(),
          video_clips: [concurrentClip],
        },
        alt: makeTimeline(),
      },
    });

    const merged = mergeVisualDailiesIntoProject(liveProj, [
      {
        id: "v01",
        caption: "Wide establishing shot of city skyline at golden hour",
        tags: ["skyline", "golden-hour"],
        hookScore: 0.92,
        usability: "hero",
        editorialRole: "establishing",
        shotScale: "wide",
        cameraMotion: "smooth",
      },
    ]);

    expect(merged.name).toBe("Renamed During Indexing");
    expect(merged.branches.main?.video_clips).toEqual([concurrentClip]);
    expect(merged.branches.alt).toBeDefined();
    expect(merged.assets.map((a) => a.id)).toEqual(["v01", "v02"]);
    expect(merged.assets[0]?.signals.visual_indexed).toBe(true);
    expect(merged.assets[0]?.signals.visual_caption).toBe(
      "Wide establishing shot of city skyline at golden hour"
    );
    expect(merged.assets[0]?.signals.transcript).toBe("existing transcript preserved");
    expect(merged.assets[1]?.filename).toBe("new_upload.mp4");
  });

  it("merges legacy keyframe captions without clobbering concurrent edits or unrelated assets", () => {
    const v1 = makeAsset({ id: "v01" });
    const v2 = makeAsset({ id: "v02" });
    const liveClip = makeVideoClip({ id: "c1", asset_id: "v02", track: 1 });
    const liveProj = makeProject({
      assets: [v1, v2],
      branches: { main: { ...makeTimeline(), video_clips: [liveClip] } },
    });

    const merged = mergeKeyframeCaptionsIntoProject(liveProj, [
      {
        assetId: "v01",
        captions: [
          { time: 1.1, caption: "Opening slate" },
          { time: 4.0, caption: "Subject smiles at camera" },
        ],
      },
    ]);

    expect(merged.branches.main?.video_clips).toEqual([liveClip]);
    expect(merged.assets[0]?.keyframes?.map((k) => k.caption)).toEqual([
      "Opening slate",
      "Subject smiles at camera",
    ]);
    expect(merged.assets[1]).toBe(v2);
  });

  it("merges transcript signals into live project while preserving visual dailies and concurrent edits", () => {
    const liveAsset = makeAsset({
      id: "v01",
      signals: {
        ...makeAsset({ id: "v01" }).signals,
        visual_indexed: true,
        visual_caption: "Host speaking to camera",
        usability: "hero",
      },
    });
    const concurrentUpload = makeAsset({ id: "v02" });
    const liveProj = makeProject({
      assets: [liveAsset, concurrentUpload],
      branches: {
        main: {
          ...makeTimeline(),
          video_clips: [makeVideoClip({ id: "c-live", asset_id: "v01", track: 1 })],
        },
      },
    });

    // Simulate backend returning stale disk asset without visual_caption, but with new transcript
    const backendTranscribed = makeAsset({
      id: "v01",
      signals: {
        ...makeAsset({ id: "v01" }).signals,
        speech_segments: [{ start: 0.2, end: 2.4 }],
        transcript: "Welcome back to the studio.",
        transcript_words: [
          { word: "Welcome", start: 0.2, end: 0.6 },
          { word: "back", start: 0.6, end: 0.9 },
        ],
      },
    });

    const merged = mergeAssetTranscriptIntoProject(liveProj, backendTranscribed);
    expect(merged.assets.map((a) => a.id)).toEqual(["v01", "v02"]);
    expect(merged.branches.main?.video_clips).toHaveLength(1);
    expect(merged.assets[0]?.signals.transcript).toBe("Welcome back to the studio.");
    expect(merged.assets[0]?.signals.transcript_words).toHaveLength(2);
    expect(merged.assets[0]?.signals.speech_segments).toEqual([{ start: 0.2, end: 2.4 }]);
    expect(merged.assets[0]?.signals.visual_indexed).toBe(true);
    expect(merged.assets[0]?.signals.visual_caption).toBe("Host speaking to camera");
  });

  it("merges focal points and removes deleted assets without losing concurrent project edits", () => {
    const v1 = makeAsset({ id: "v01" });
    const v2 = makeAsset({ id: "v02" });
    const liveClip = makeVideoClip({ id: "c-keep", asset_id: "v02", track: 1 });
    const liveProj = makeProject({
      assets: [v1, v2],
      branches: { main: { ...makeTimeline(), video_clips: [liveClip] } },
    });

    const withFocal = mergeFocalPointsIntoProject(liveProj, {
      v01: { x: 0.32, y: 0.44 },
    });
    expect(withFocal.assets[0]?.signals.focal_point).toEqual({ x: 0.32, y: 0.44 });
    expect(withFocal.branches.main?.video_clips).toEqual([liveClip]);

    const afterDelete = removeAssetFromProject(withFocal, "v01");
    expect(afterDelete.assets.map((a) => a.id)).toEqual(["v02"]);
    expect(afterDelete.branches.main?.video_clips).toEqual([liveClip]);
  });

  it("places synthesized voiceover on A1 when unlocked and preserves Media Bin only when A1 is locked", () => {
    const voAsset = makeAsset({ id: "vo-new", kind: "audio", filename: "vo.wav", duration_sec: 6.4 });
    const existingA1 = makeAudioClip({ id: "vo-old", track: 1 });
    const existingA2 = makeAudioClip({ id: "bgm-1", track: 2, duck_under_speech: false });
    const existingA3 = makeAudioClip({ id: "sfx-1", track: 3, duck_under_speech: false });
    const concurrentVideo = makeVideoClip({ id: "v-live", asset_id: "v01", track: 1 });

    // Locked A1: save asset to Media Bin without mutating A1 or other clips
    const lockedProj = makeProject({
      assets: [makeAsset({ id: "v01" })],
      branches: {
        main: {
          ...makeTimeline({ A1: { locked: true } }),
          video_clips: [concurrentVideo],
          audio_clips: [existingA1, existingA2, existingA3],
        },
      },
    });
    const lockedRes = placeSynthesizedVoiceoverOnProject(lockedProj, voAsset, 6.4, "au_vo_locked");
    expect(lockedRes.lockedA1).toBe(true);
    expect(lockedRes.placedOnA1).toBe(false);
    expect(lockedRes.project.assets.map((a) => a.id)).toEqual(["v01", "vo-new"]);
    expect(lockedRes.project.branches.main?.audio_clips).toEqual([
      existingA1,
      existingA2,
      existingA3,
    ]);
    expect(lockedRes.project.branches.main?.video_clips).toEqual([concurrentVideo]);

    // Unlocked A1: replace A1 VO, preserve A2/A3 with ducking, preserve concurrent video edits
    const unlockedProj = makeProject({
      assets: [makeAsset({ id: "v01" })],
      branches: {
        main: {
          ...makeTimeline({ A1: { locked: false } }),
          video_clips: [concurrentVideo],
          audio_clips: [existingA1, existingA2, existingA3],
        },
      },
    });
    const unlockedRes = placeSynthesizedVoiceoverOnProject(
      unlockedProj,
      voAsset,
      6.4,
      "au_vo_ok"
    );
    expect(unlockedRes.lockedA1).toBe(false);
    expect(unlockedRes.placedOnA1).toBe(true);
    expect(unlockedRes.project.assets.map((a) => a.id)).toEqual(["v01", "vo-new"]);
    expect(unlockedRes.project.branches.main?.video_clips).toEqual([concurrentVideo]);
    expect(unlockedRes.project.branches.main?.audio_clips.map((c) => c.id)).toEqual([
      "au_vo_ok",
      "bgm-1",
      "sfx-1",
    ]);
    expect(
      unlockedRes.project.branches.main?.audio_clips
        .filter((c) => c.track !== 1)
        .every((c) => c.duck_under_speech)
    ).toBe(true);
  });

  it("swaps sourced asset references while respecting locked video and audio tracks", () => {
    const newAsset = makeAsset({ id: "asset-new", filename: "clean_broll.mp4" });
    const v1Clip = makeVideoClip({ id: "c-v1", asset_id: "asset-old", track: 1 });
    const v2Clip = makeVideoClip({ id: "c-v2", asset_id: "asset-old", track: 2 });
    const a2Clip = makeAudioClip({ id: "c-a2", asset_id: "asset-old", track: 2 });

    // V1 locked, V2 unlocked, A2 locked
    const tl = {
      ...makeTimeline({ V1: { locked: true }, V2: { locked: false }, A2: { locked: true } }),
      video_clips: [v1Clip, v2Clip],
      audio_clips: [a2Clip],
    };
    const res = swapAssetReferencesInTimeline(tl, "asset-old", newAsset, "Clean B-Roll");
    expect(res.swappedCount).toBe(1);
    expect(res.lockedTracks).toEqual(["V1", "A2"]);
    expect(res.timeline.video_clips.find((c) => c.id === "c-v1")?.asset_id).toBe("asset-old");
    expect(res.timeline.video_clips.find((c) => c.id === "c-v2")?.asset_id).toBe("asset-new");
    expect(res.timeline.audio_clips.find((c) => c.id === "c-a2")?.asset_id).toBe("asset-old");
  });

  it("swaps references in base AND pending diff hunks without discarding the pending review", () => {
    const newAsset = makeAsset({ id: "asset-new", filename: "clean_broll.mp4" });
    const baseClip = makeVideoClip({ id: "c-base", asset_id: "asset-old", track: 1 });
    const proposedClip = makeVideoClip({ id: "c-new", asset_id: "asset-old", track: 2 });
    const tl = { ...makeTimeline({}), video_clips: [baseClip], audio_clips: [] };
    const pending = {
      id: "d1",
      prompt: "p",
      base_branch: "main",
      hunks: [
        {
          id: "h1",
          kind: "add_clip",
          summary: "",
          reason: "",
          time_range: { start: 0, end: 4 },
          status: "pending",
          after_clip: proposedClip,
        },
        {
          id: "h2",
          kind: "modify_clip",
          summary: "",
          reason: "",
          time_range: { start: 0, end: 4 },
          status: "accepted",
          target_id: "c-base",
          before_clip: baseClip,
          after_clip: { ...baseClip, speed: 1.5 },
        },
      ],
    } as unknown as TimelineDiff;
    const project = {
      project_dir: "/p",
      active_branch: "main",
      branches: { main: tl },
      assets: [newAsset],
      pending_diff: pending,
    } as unknown as Project;

    const res = swapAssetReferencesInProject(project, "asset-old", newAsset, "Clean");
    expect(res.swappedCount).toBe(3);
    expect(res.project.pending_diff).not.toBeNull();
    expect(res.project.pending_diff?.hunks.map((h) => h.status)).toEqual(["pending", "accepted"]);
    expect(res.project.pending_diff?.hunks[0]?.after_clip?.asset_id).toBe("asset-new");
    expect(res.project.pending_diff?.hunks[1]?.before_clip?.asset_id).toBe("asset-new");
    expect(res.project.pending_diff?.hunks[1]?.after_clip?.speed).toBe(1.5);
    expect(res.project.branches.main?.video_clips[0]?.asset_id).toBe("asset-new");
  });
});

describe("Busy-op ownership tracker & connector import routing", () => {
  it("releases busy state for single ops, ignores superseded ops, and unblocks on project-switch reset", () => {
    const tracker = createBusyOpTracker();
    expect(tracker.isActive()).toBe(false);

    // Single op acquires and cleanly releases busy state (no deadlock)
    const op1 = tracker.begin();
    expect(tracker.isActive()).toBe(true);
    expect(tracker.isCurrent(op1)).toBe(true);
    expect(shouldReleaseBusyOp(tracker.currentSeq(), op1)).toBe(true);
    expect(tracker.end(op1)).toBe(true);
    expect(tracker.isActive()).toBe(false);

    // Overlapping op supersedes earlier op so stale finally cannot clobber newer busy op
    const op2 = tracker.begin();
    const op3 = tracker.begin();
    expect(tracker.isActive()).toBe(true);
    expect(tracker.isCurrent(op2)).toBe(false);
    expect(tracker.isCurrent(op3)).toBe(true);
    expect(tracker.end(op2)).toBe(false);
    expect(tracker.isActive()).toBe(true);
    expect(tracker.end(op3)).toBe(true);
    expect(tracker.isActive()).toBe(false);

    // Project switch reset immediately unblocks new project and invalidates old op's token
    const oldProjectOp = tracker.begin();
    expect(tracker.isActive()).toBe(true);
    tracker.reset();
    expect(tracker.isActive()).toBe(false);
    expect(tracker.end(oldProjectOp)).toBe(false);

    // New project can immediately start its own op without interference from old op's late finally
    const newProjectOp = tracker.begin();
    expect(tracker.isActive()).toBe(true);
    expect(tracker.end(oldProjectOp)).toBe(false);
    expect(tracker.isActive()).toBe(true);
    expect(tracker.end(newProjectOp)).toBe(true);
    expect(tracker.isActive()).toBe(false);
  });

  it("prevents connector imports from hijacking switched or newly opened projects", () => {
    // Started with active project A, still on A, backend returned A -> merge into active
    expect(resolveConnectorImportAction("/proj/a", "/proj/a", "/proj/a")).toBe("merge_active");

    // Started with active project A, switched to B mid-import -> ignore (do not hijack B)
    expect(resolveConnectorImportAction("/proj/b", "/proj/a", "/proj/a")).toBe("ignore");

    // Started with active project A, closed/deleted to Gallery (null) mid-import -> ignore
    expect(resolveConnectorImportAction(null, "/proj/a", "/proj/a")).toBe("ignore");

    // Started with active project A, backend returned unexpected project C -> ignore
    expect(resolveConnectorImportAction("/proj/a", "/proj/a", "/proj/c")).toBe("ignore");

    // Started from Gallery (null), still no active project -> open newly created project
    expect(resolveConnectorImportAction(null, null, "/proj/new")).toBe("open_new");

    // Started from Gallery (null), user opened project B mid-import -> ignore (do not hijack B)
    expect(resolveConnectorImportAction("/proj/b", null, "/proj/new")).toBe("ignore");
  });

  it("drains pending steer prompt on current op release, ignores superseded ops, and clears on reset/cancel", () => {
    type SteerItem = { text: string; projectDir: string | null };
    const tracker = createBusyOpTracker<SteerItem>();

    // Non-executePromptNow busy op (e.g., handleCritiqueCut / handleVisualIndex / stableConfirmResourcePicker)
    const op1 = tracker.begin();
    expect(tracker.hasPending()).toBe(false);
    expect(tracker.isInterruptedForSteer()).toBe(false);

    // User steers while op1 is busy
    tracker.queuePending({ text: "Switch to warmer grade", projectDir: "/proj/a" });
    expect(tracker.hasPending()).toBe(true);
    expect(tracker.isInterruptedForSteer()).toBe(true);

    // Releasing op1 drains the queued steer and resets interruptedForSteer centrally
    const res1 = tracker.endAndDrain(op1);
    expect(res1).toEqual({
      released: true,
      pending: { text: "Switch to warmer grade", projectDir: "/proj/a" },
    });
    expect(tracker.isActive()).toBe(false);
    expect(tracker.hasPending()).toBe(false);
    expect(tracker.isInterruptedForSteer()).toBe(false);

    // Superseded op finishing late must NOT drain a newer op's pending steer or reset interruptedForSteer
    const oldOp = tracker.begin();
    const newOp = tracker.begin();
    tracker.queuePending({ text: "Make intro punchier", projectDir: "/proj/a" });

    expect(tracker.endAndDrain(oldOp)).toEqual({ released: false, pending: null });
    expect(tracker.isActive()).toBe(true);
    expect(tracker.hasPending()).toBe(true);
    expect(tracker.isInterruptedForSteer()).toBe(true);

    expect(tracker.endAndDrain(newOp)).toEqual({
      released: true,
      pending: { text: "Make intro punchier", projectDir: "/proj/a" },
    });
    expect(tracker.isActive()).toBe(false);
    expect(tracker.hasPending()).toBe(false);
    expect(tracker.isInterruptedForSteer()).toBe(false);

    // Project switch reset clears pending steer and invalidates the previous op
    const opBeforeSwitch = tracker.begin();
    tracker.queuePending({ text: "Should not bleed into next project", projectDir: "/proj/a" });
    tracker.reset();
    expect(tracker.isActive()).toBe(false);
    expect(tracker.hasPending()).toBe(false);
    expect(tracker.isInterruptedForSteer()).toBe(false);
    expect(tracker.endAndDrain(opBeforeSwitch)).toEqual({ released: false, pending: null });

    // Explicit cancel clears pending steer without releasing the op prematurely
    const opCancel = tracker.begin();
    tracker.queuePending({ text: "Will be cancelled", projectDir: "/proj/b" });
    tracker.clearPending();
    expect(tracker.hasPending()).toBe(false);
    expect(tracker.isInterruptedForSteer()).toBe(false);
    expect(tracker.endAndDrain(opCancel)).toEqual({ released: true, pending: null });
  });

  it("blocks stale thinking-trace mutations after busy-op reset or superseding op", () => {
    const tracker = createBusyOpTracker();
    const raw = {
      start: vi.fn(),
      step: vi.fn(),
      streamText: vi.fn(),
      reasoning: vi.fn(),
      finalize: vi.fn(() => ({
        durationMs: 120,
        steps: [{ label: "Done", status: "done" as const }],
      })),
    };

    const op1 = tracker.begin();
    const scoped1 = createScopedThinkingCallbacks(() => tracker.isCurrent(op1), raw);

    // While op1 is current, all thinking callbacks forward cleanly
    scoped1.start("Thinking...");
    scoped1.step("Editing timeline...", "2 clips");
    scoped1.streamText("Applying cuts");
    scoped1.reasoning("Trimming dead air");
    expect(scoped1.finalize("2 edits")).toEqual({
      durationMs: 120,
      steps: [{ label: "Done", status: "done" }],
    });
    expect(raw.start).toHaveBeenCalledTimes(1);
    expect(raw.step).toHaveBeenCalledTimes(1);
    expect(raw.streamText).toHaveBeenCalledTimes(1);
    expect(raw.reasoning).toHaveBeenCalledTimes(1);
    expect(raw.finalize).toHaveBeenCalledTimes(1);

    // After project switch (reset), stale op1 callbacks must be completely ignored
    tracker.reset();
    scoped1.start("Stale start");
    scoped1.step("Stale step");
    scoped1.streamText("Stale stream");
    scoped1.reasoning("Stale reasoning");
    expect(scoped1.finalize("Stale finalize")).toBeUndefined();
    expect(raw.start).toHaveBeenCalledTimes(1);
    expect(raw.step).toHaveBeenCalledTimes(1);
    expect(raw.streamText).toHaveBeenCalledTimes(1);
    expect(raw.reasoning).toHaveBeenCalledTimes(1);
    expect(raw.finalize).toHaveBeenCalledTimes(1);

    // Superseded op2 is also blocked once op3 begins
    const op2 = tracker.begin();
    const scoped2 = createScopedThinkingCallbacks(() => tracker.isCurrent(op2), raw);
    const op3 = tracker.begin();
    const scoped3 = createScopedThinkingCallbacks(() => tracker.isCurrent(op3), raw);

    scoped2.step("Late step from op2");
    expect(raw.step).toHaveBeenCalledTimes(1);

    scoped3.step("Current step from op3");
    expect(raw.step).toHaveBeenCalledTimes(2);
    expect(raw.step).toHaveBeenLastCalledWith("Current step from op3", undefined, undefined);
  });

  it("materializes pending_diff in resolvePosterTimeline so review_diffs mode captures edited visuals", () => {
    const addedClip = makeVideoClip({ id: "clip-new", asset_id: "v01", track: 1 });
    const pendingDiff: TimelineDiff = {
      id: "diff-1",
      prompt: "Add opening hero shot",
      base_branch: "main",
      hunks: [
        {
          id: "h-1",
          kind: "add_clip",
          summary: "Add hero clip",
          reason: "Open with establishing shot",
          time_range: { start: 0, end: 4 },
          status: "pending",
          after_clip: addedClip,
        },
      ],
    };

    // review_diffs mode: base branch is empty, pending_diff adds the clip
    const reviewProj = makeProject({
      pending_diff: pendingDiff,
    });
    const reviewPosterTl = resolvePosterTimeline(reviewProj);
    expect(reviewPosterTl?.video_clips.map((c) => c.id)).toEqual(["clip-new"]);

    // auto_apply / committed mode: no pending_diff, returns active branch directly
    const committedProj = makeProject({
      branches: {
        main: { ...makeTimeline(), video_clips: [addedClip] },
      },
      pending_diff: null,
    });
    const committedPosterTl = resolvePosterTimeline(committedProj);
    expect(committedPosterTl?.video_clips.map((c) => c.id)).toEqual(["clip-new"]);
  });

  it("does not permanently poison poster backfill when cancelled mid-load by a gallery refresh", () => {
    const tracker = createPosterBackfillTracker();
    const dir = "/proj/motion-a";

    expect(tracker.shouldAttempt(dir)).toBe(true);
    expect(tracker.begin(dir)).toBe(true);
    // While in-flight, duplicate concurrent starts are blocked
    expect(tracker.isInFlight(dir)).toBe(true);
    expect(tracker.shouldAttempt(dir)).toBe(false);
    expect(tracker.begin(dir)).toBe(false);

    // Cancelled mid-load (e.g., stableOpenGallery's refreshAvailableProjects refreshed availableProjects)
    const shouldRetry = tracker.finish(dir, { completed: false, cancelled: true });
    expect(shouldRetry).toBe(true);
    expect(tracker.isInFlight(dir)).toBe(false);
    expect(tracker.hasAttempted(dir)).toBe(false);
    expect(tracker.shouldAttempt(dir)).toBe(true);

    // Retrying succeeds and marks the project as attempted
    expect(tracker.begin(dir)).toBe(true);
    const shouldRetryAfterDone = tracker.finish(dir, { completed: true, cancelled: false });
    expect(shouldRetryAfterDone).toBe(false);
    expect(tracker.isInFlight(dir)).toBe(false);
    expect(tracker.hasAttempted(dir)).toBe(true);
    expect(tracker.shouldAttempt(dir)).toBe(false);
  });

  it("scopes activeRun snapshot persistence and cleanup to the active busyOp and project", () => {
    const tracker = createBusyOpTracker();

    const op1 = tracker.begin();
    const active1 = { opSeq: op1, projectDir: "/proj/a", prompt: "First run" };

    // Current op on matching project may persist and clear its snapshot
    expect(shouldPersistActiveRunSnapshot(active1, tracker, { project_dir: "/proj/a" })).toBe(true);
    expect(shouldClearActiveRunSnapshot(active1, op1, tracker)).toBe(true);

    // Project switch to /proj/b immediately blocks persistence even before reset
    expect(shouldPersistActiveRunSnapshot(active1, tracker, { project_dir: "/proj/b" })).toBe(false);
    expect(shouldPersistActiveRunSnapshot(active1, tracker, null)).toBe(false);

    // Superseded by op2 in the same project: stale op1 unwinding late must NOT persist or clear op2's snapshot
    const op2 = tracker.begin();
    const active2 = { opSeq: op2, projectDir: "/proj/a", prompt: "Newer steered run" };
    expect(shouldPersistActiveRunSnapshot(active1, tracker, { project_dir: "/proj/a" })).toBe(false);
    expect(shouldClearActiveRunSnapshot(active2, op1, tracker)).toBe(false);
    expect(shouldPersistActiveRunSnapshot(active2, tracker, { project_dir: "/proj/a" })).toBe(true);
    expect(shouldClearActiveRunSnapshot(active2, op2, tracker)).toBe(true);

    // Project-switch reset invalidates op2 so its late finally cannot clear snapshots
    tracker.reset();
    expect(shouldPersistActiveRunSnapshot(active2, tracker, { project_dir: "/proj/a" })).toBe(false);
    expect(shouldClearActiveRunSnapshot(null, op2, tracker)).toBe(false);
    expect(shouldClearActiveRunSnapshot(active2, op2, tracker)).toBe(false);
  });
});

describe("reduceNativeDragDropState", () => {
  const initial: NativeDragDropTracker = { fileCount: 0, overlay: null };

  it("suppresses the upload overlay when macOS WKWebView emits empty-path enter/over events for in-app drags", () => {
    const enterRes = reduceNativeDragDropState(
      initial,
      { type: "enter", paths: [], zone: "timeline" },
      false
    );
    expect(enterRes.next).toEqual({ fileCount: 0, overlay: null });
    expect(enterRes.dropPaths).toBeNull();

    // Subsequent over events with fileCount === 0 must never fabricate count: 1
    const overRes = reduceNativeDragDropState(
      enterRes.next,
      { type: "over", zone: "mediabin" },
      false
    );
    expect(overRes.next).toEqual({ fileCount: 0, overlay: null });
    expect(overRes.dropPaths).toBeNull();

    const dropRes = reduceNativeDragDropState(
      overRes.next,
      { type: "drop", paths: [], zone: "timeline" },
      false
    );
    expect(dropRes.next).toEqual({ fileCount: 0, overlay: null });
    expect(dropRes.dropPaths).toBeNull();
  });

  it("suppresses all native drag-drop events and drops while an internal HTML5 drag is active", () => {
    const activeOverlay: NativeDragDropTracker = {
      fileCount: 2,
      overlay: { zone: "mediabin", count: 2 },
    };

    const enterRes = reduceNativeDragDropState(
      initial,
      { type: "enter", paths: ["/tmp/clip.mp4"], zone: "timeline" },
      true
    );
    expect(enterRes.next).toEqual({ fileCount: 0, overlay: null });
    expect(enterRes.dropPaths).toBeNull();

    const overRes = reduceNativeDragDropState(
      activeOverlay,
      { type: "over", zone: "stage" },
      true
    );
    expect(overRes.next).toEqual({ fileCount: 0, overlay: null });
    expect(overRes.dropPaths).toBeNull();

    const dropRes = reduceNativeDragDropState(
      activeOverlay,
      { type: "drop", paths: ["/tmp/clip.mp4"], zone: "timeline" },
      true
    );
    expect(dropRes.next).toEqual({ fileCount: 0, overlay: null });
    expect(dropRes.dropPaths).toBeNull();
  });

  it("tracks real external OS file drag enter -> over -> leave/drop transitions accurately", () => {
    const entered = reduceNativeDragDropState(
      initial,
      { type: "enter", paths: ["/Users/a/shot1.mp4", "/Users/a/shot2.mp4"], zone: "mediabin" },
      false
    );
    expect(entered.next).toEqual({
      fileCount: 2,
      overlay: { zone: "mediabin", count: 2 },
    });
    expect(entered.dropPaths).toBeNull();

    // Moving over the same zone preserves overlay object identity to avoid redundant re-renders
    const overSame = reduceNativeDragDropState(
      entered.next,
      { type: "over", zone: "mediabin" },
      false
    );
    expect(overSame.next.overlay).toBe(entered.next.overlay);

    // Moving to another zone updates zone while preserving count
    const overTimeline = reduceNativeDragDropState(
      overSame.next,
      { type: "over", zone: "timeline" },
      false
    );
    expect(overTimeline.next).toEqual({
      fileCount: 2,
      overlay: { zone: "timeline", count: 2 },
    });

    // Leaving clears overlay and resets fileCount
    const left = reduceNativeDragDropState(overTimeline.next, { type: "leave" }, false);
    expect(left.next).toEqual({ fileCount: 0, overlay: null });
    expect(left.dropPaths).toBeNull();

    // Dropping real files clears overlay and returns paths + zone
    const dropped = reduceNativeDragDropState(
      overTimeline.next,
      { type: "drop", paths: ["/Users/a/shot1.mp4", "/Users/a/shot2.mp4"], zone: "timeline" },
      false
    );
    expect(dropped.next).toEqual({ fileCount: 0, overlay: null });
    expect(dropped.dropPaths).toEqual(["/Users/a/shot1.mp4", "/Users/a/shot2.mp4"]);
    expect(dropped.dropZone).toBe("timeline");
  });

  it("preserves inline review notes in formatPinnedTargetsContext on normal chat sends", () => {
    expect(formatPinnedTargetsContext([])).toBe("");
    const text = formatPinnedTargetsContext([
      { id: "p1", index: 1, time: 2.5, x: 0.42, y: 0.68, note: "Move title above face" },
      { id: "p2", index: 2, time: 6.0, x: 0.8, y: 0.2, note: "   " },
    ]);
    expect(text).toContain('Pin 1 at t=2.5s');
    expect(text).toContain('— note: "Move title above face"');
    expect(text).toContain('Pin 2 at t=6.0s');
    expect(text).not.toContain('— note: ""');
  });
});

describe("normalizePendingDiff", () => {
  it("converts empty 0-hunk diffs, malformed non-array hunks, and nullish inputs into null so ghost diffs are never persisted", () => {
    expect(normalizePendingDiff(null)).toBeNull();
    expect(normalizePendingDiff(undefined)).toBeNull();
    expect(
      normalizePendingDiff({
        id: "diff-empty",
        prompt: "Localized timeline or forked branch",
        base_branch: "main",
        hunks: [],
      })
    ).toBeNull();
    expect(
      normalizePendingDiff({
        id: "diff-malformed",
        prompt: "Broken payload",
        base_branch: "main",
        hunks: null as unknown as TimelineDiff["hunks"],
      })
    ).toBeNull();
  });

  it("preserves non-empty diffs untouched", () => {
    const clip = makeVideoClip({ id: "c1", asset_id: "a1", track: 1 });
    const diff: TimelineDiff = {
      id: "diff-1",
      prompt: "Add opening clip",
      base_branch: "main",
      hunks: [
        {
          id: "h1",
          kind: "add_clip",
          summary: "Add clip",
          reason: "Open strong",
          time_range: { start: 0, end: 4 },
          status: "pending",
          after_clip: clip,
        },
      ],
    };
    expect(normalizePendingDiff(diff)).toBe(diff);
  });
});

describe("formatReviewNotesSummary, resolveUserBubbleText & stripTrailingDuplicateUserMessage", () => {
  it("formats review notes into a concise human-readable summary without leaking internal metadata", () => {
    expect(formatReviewNotesSummary([])).toBe("");

    const single = formatReviewNotesSummary([
      { time: 12.34, note: "  Tighten hook pacing  " },
    ]);
    expect(single).toBe("Resolve 1 review note:\n1. 00:12.3 — Tighten hook pacing");

    const multi = formatReviewNotesSummary([
      { time: 0, note: "Make opening headline punchier" },
      { time: 59.96, note: "Raise the lower third slightly" },
      { time: Number.NaN, note: "   " },
    ]);
    expect(multi).toBe(
      [
        "Resolve 3 review notes:",
        "1. 00:00.0 — Make opening headline punchier",
        "2. 01:00.0 — Raise the lower third slightly",
        "3. 00:00.0 — Review and refine this spot",
      ].join("\n")
    );
    expect(multi).not.toContain("Requirements:");
  });

  it("prefers trimmed displayText over expanded internal prompts for visible chat bubbles", () => {
    const expanded = "Use localize_timeline(target_lang='ja', mode='apply') ...";
    expect(resolveUserBubbleText(expanded, "/localize ja")).toBe("/localize ja");
    expect(resolveUserBubbleText(expanded, "  /besttakes  ")).toBe("/besttakes");
    expect(resolveUserBubbleText(expanded, "   ")).toBe(expanded);
    expect(resolveUserBubbleText(expanded, undefined)).toBe(expanded);
  });

  it("strips the trailing duplicate user message for displayText, Resolve All Notes, and Retry turns", () => {
    const reviewSummary = formatReviewNotesSummary([
      { time: 0, note: "Make opening headline punchier" },
      { time: 2.5, note: "Raise lower third slightly" },
    ]);
    const fullBatchPrompt =
      "Apply the following 2 pinned review notes on timeline \"Main\" (1920x1080)... Requirements: ...";
    const historyAfterResolveNotes = [
      { role: "user" as const, content: "Build an opener" },
      { role: "assistant" as const, content: "Done." },
      { role: "user" as const, content: reviewSummary },
    ];
    expect(
      stripTrailingDuplicateUserMessage(historyAfterResolveNotes, fullBatchPrompt, reviewSummary)
    ).toEqual([
      { role: "user", content: "Build an opener" },
      { role: "assistant", content: "Done." },
    ]);

    // Slash command with displayText (e.g. /localize ja)
    const slashExpanded = "Run localize_timeline(target_lang='ja', mode='apply')...";
    const historyAfterSlash = [
      { role: "assistant" as const, content: "Ready" },
      { role: "user" as const, content: "/localize ja" },
    ];
    expect(
      stripTrailingDuplicateUserMessage(historyAfterSlash, slashExpanded, "/localize ja")
    ).toEqual([{ role: "assistant", content: "Ready" }]);

    // Retry when trailing user bubble already matches raw prompt (no displayText)
    const historyAfterRetry = [
      { role: "assistant" as const, content: "Ready" },
      { role: "user" as const, content: "Add bold kinetic titles" },
    ];
    expect(
      stripTrailingDuplicateUserMessage(historyAfterRetry, "Add bold kinetic titles")
    ).toEqual([{ role: "assistant", content: "Ready" }]);

    // Does not strip assistant turns or unrelated user messages
    const unrelated = [
      { role: "user" as const, content: "Something else" },
    ];
    expect(stripTrailingDuplicateUserMessage(unrelated, slashExpanded, "/localize ja")).toEqual(
      unrelated
    );
    expect(
      stripTrailingDuplicateUserMessage(
        [{ role: "assistant" as const, content: "/localize ja" }],
        slashExpanded,
        "/localize ja"
      )
    ).toEqual([{ role: "assistant", content: "/localize ja" }]);
  });
});

describe("resolveDuelClipReplacement & applyDuelResolutionToProject", () => {
  it("preserves 3rd+ alternative takes deduplicated while clamping duration with speed and resetting short-tail source_in", () => {
    const clip = makeVideoClip({
      id: "clip-1",
      asset_id: "take-1",
      track: 1,
      timeline_start: 0,
      duration: 5.0,
      source_in: 4.0,
      alternatives: ["take-2", "take-3", "take-4", "take-3"],
    });

    // Chosen take-2 is shorter (2.4s) than source_in (4.0s) and duration (5.0s)
    const replaced = resolveDuelClipReplacement(clip, "take-2", "take-1", {
      duration_sec: 2.4,
    });
    expect(replaced.asset_id).toBe("take-2");
    expect(replaced.alternatives).toEqual(["take-1", "take-3", "take-4"]);
    expect(replaced.source_in).toBe(0);
    expect(replaced.duration).toBe(2.4);

    // When remaining source (assetDur - source_in) / speed < 0.5, reset source_in to 0 so repacking never overflows assetDur
    const tightTailClip = makeVideoClip({
      id: "clip-2",
      asset_id: "take-1",
      track: 1,
      duration: 3.0,
      source_in: 2.9,
      speed: 1,
      alternatives: ["take-2", "take-3"],
    });
    const resetTail = resolveDuelClipReplacement(tightTailClip, "take-2", "take-1", {
      duration_sec: 3.0,
    });
    expect(resetTail.source_in).toBe(0);
    expect(resetTail.duration).toBe(3.0);

    // Respects clip.speed > 1 when computing max playable duration
    const fastClip = makeVideoClip({
      id: "clip-fast",
      asset_id: "take-1",
      track: 1,
      duration: 5.0,
      source_in: 1.0,
      speed: 2.0,
      alternatives: ["take-2"],
    });
    const clampedFast = resolveDuelClipReplacement(fastClip, "take-2", "take-1", {
      duration_sec: 4.0,
    });
    expect(clampedFast.source_in).toBe(1.0);
    expect(clampedFast.duration).toBe(1.5);

    // Invalid speed (0 / NaN) safely falls back to 1
    const zeroSpeed = resolveDuelClipReplacement(
      { ...fastClip, source_in: 0, speed: 0 },
      "take-2",
      "take-1",
      { duration_sec: 2.2 }
    );
    expect(zeroSpeed.duration).toBe(2.2);

    // Photo asset (duration_sec === 0) keeps clip duration and source_in untouched
    const photoSwap = resolveDuelClipReplacement(clip, "photo-1", "take-1", {
      duration_sec: 0,
    });
    expect(photoSwap.source_in).toBe(4.0);
    expect(photoSwap.duration).toBe(5.0);
    expect(photoSwap.alternatives).toEqual(["take-1", "take-2", "take-3", "take-4"]);
  });

  it("blocks duel resolution when Track V1 is locked without mutating project state", () => {
    const tl = makeTimeline({ V1: { locked: true } });
    tl.video_clips = [
      makeVideoClip({
        id: "c1",
        asset_id: "take-a",
        track: 1,
        duration: 4,
        alternatives: ["take-b", "take-c"],
      }),
    ];
    const proj = makeProject({
      assets: [
        makeAsset({ id: "take-a", duration_sec: 6 }),
        makeAsset({ id: "take-b", duration_sec: 3 }),
        makeAsset({ id: "take-c", duration_sec: 5 }),
      ],
      branches: { main: tl },
      duel_cards: [
        {
          id: "duel-1",
          clip_id: "c1",
          title: "Opening Take",
          reason: "Stronger eye contact",
          option_a: { asset_id: "take-a", label: "Take A", note: "Wide" },
          option_b: { asset_id: "take-b", label: "Take B", note: "Close" },
          resolved: null,
        },
      ],
    });

    const res = applyDuelResolutionToProject(proj, "duel-1", "b");
    expect(res.status).toBe("locked_v1");
    expect(res.project).toBe(proj);
    expect(res.project.duel_cards[0]?.resolved).toBeNull();
    expect(res.project.branches.main?.video_clips[0]?.asset_id).toBe("take-a");
  });

  it("clamps shorter chosen take, repacks V1 without gaps, preserves 3rd+ takes, and updates pending_diff", () => {
    const tl = makeTimeline();
    tl.video_clips = [
      makeVideoClip({
        id: "c1",
        asset_id: "take-a",
        track: 1,
        timeline_start: 0,
        duration: 5,
        source_in: 3.5,
        alternatives: ["take-b", "take-c"],
      }),
      makeVideoClip({
        id: "c2",
        asset_id: "shot-2",
        track: 1,
        timeline_start: 5,
        duration: 4,
        source_in: 0,
        alternatives: [],
      }),
    ];
    const pendingDiff: TimelineDiff = {
      id: "diff-duel",
      prompt: "Pending tweak",
      base_branch: "main",
      hunks: [
        {
          id: "h-1",
          kind: "modify_clip",
          summary: "Update c1",
          reason: "Best take",
          time_range: { start: 0, end: 5 },
          status: "pending",
          after_clip: { ...tl.video_clips[0]! },
        },
      ],
    };
    const proj = makeProject({
      assets: [
        makeAsset({ id: "take-a", duration_sec: 8 }),
        makeAsset({ id: "take-b", duration_sec: 2.5 }),
        makeAsset({ id: "take-c", duration_sec: 6 }),
        makeAsset({ id: "shot-2", duration_sec: 10 }),
      ],
      branches: { main: tl },
      pending_diff: pendingDiff,
      duel_cards: [
        {
          id: "duel-1",
          clip_id: "c1",
          title: "Opening Take",
          reason: "Better delivery",
          option_a: { asset_id: "take-a", label: "Take A", note: "Original" },
          option_b: { asset_id: "take-b", label: "Take B", note: "Crisper" },
          resolved: null,
        },
      ],
    });

    const res = applyDuelResolutionToProject(proj, "duel-1", "b");
    expect(res.status).toBe("applied");

    const v1Clips = res.project.branches.main!.video_clips;
    expect(v1Clips[0]).toMatchObject({
      id: "c1",
      asset_id: "take-b",
      timeline_start: 0,
      source_in: 0,
      duration: 2.5,
      alternatives: ["take-a", "take-c"],
    });
    // Repacked V1 shifts c2 left to 2.5 so there is no gap
    expect(v1Clips[1]).toMatchObject({
      id: "c2",
      timeline_start: 2.5,
      duration: 4,
    });
    expect(res.project.pending_diff?.hunks[0]?.after_clip).toMatchObject({
      id: "c1",
      asset_id: "take-b",
      source_in: 0,
      duration: 2.5,
      alternatives: ["take-a", "take-c"],
    });
    expect(res.project.duel_cards[0]?.resolved).toBe("b");
  });

  it("repacks subsequent V1 add_clip hunks in pending_diff when a pending take is shortened so preview and Apply All have zero black gaps", () => {
    const emptyBase = makeTimeline();
    const pendingC1 = makeVideoClip({
      id: "c1",
      asset_id: "take-a",
      track: 1,
      timeline_start: 0,
      duration: 5,
      source_in: 0,
      alternatives: ["take-b", "take-c"],
    });
    const pendingC2 = makeVideoClip({
      id: "c2",
      asset_id: "shot-2",
      track: 1,
      timeline_start: 5,
      duration: 4,
      source_in: 0,
      alternatives: [],
    });
    const rejectedC3 = makeVideoClip({
      id: "c3",
      asset_id: "shot-3",
      track: 1,
      timeline_start: 9,
      duration: 3,
      source_in: 0,
      alternatives: [],
    });
    const pendingDiff: TimelineDiff = {
      id: "diff-add-only",
      prompt: "Assemble rough cut with alternate takes",
      base_branch: "main",
      hunks: [
        {
          id: "h-add-1",
          kind: "add_clip",
          summary: "Add c1",
          reason: "Best take opener",
          time_range: { start: 0, end: 5 },
          status: "pending",
          after_clip: pendingC1,
        },
        {
          id: "h-add-2",
          kind: "add_clip",
          summary: "Add c2",
          reason: "Follow-up shot",
          time_range: { start: 5, end: 9 },
          status: "pending",
          after_clip: pendingC2,
        },
        {
          id: "h-add-3-rejected",
          kind: "add_clip",
          summary: "Rejected c3",
          reason: "Skipped",
          time_range: { start: 9, end: 12 },
          status: "rejected",
          after_clip: rejectedC3,
        },
      ],
    };
    const proj = makeProject({
      assets: [
        makeAsset({ id: "take-a", duration_sec: 8 }),
        makeAsset({ id: "take-b", duration_sec: 2.5 }),
        makeAsset({ id: "take-c", duration_sec: 6 }),
        makeAsset({ id: "shot-2", duration_sec: 10 }),
        makeAsset({ id: "shot-3", duration_sec: 10 }),
      ],
      branches: { main: emptyBase },
      pending_diff: pendingDiff,
      duel_cards: [
        {
          id: "duel-pending",
          clip_id: "c1",
          title: "Opening Take",
          reason: "Sharper delivery",
          option_a: { asset_id: "take-a", label: "Take A", note: "Longer" },
          option_b: { asset_id: "take-b", label: "Take B", note: "Tighter 2.5s" },
          resolved: null,
        },
      ],
    });

    const res = applyDuelResolutionToProject(proj, "duel-pending", "b");
    expect(res.status).toBe("applied");

    // Pending hunks are repacked tightly so preview (materializeDiff) has zero gap
    expect(res.project.pending_diff?.hunks[0]?.after_clip).toMatchObject({
      id: "c1",
      asset_id: "take-b",
      timeline_start: 0,
      duration: 2.5,
      alternatives: ["take-a", "take-c"],
    });
    expect(res.project.pending_diff?.hunks[0]?.time_range).toEqual({ start: 0, end: 2.5 });
    expect(res.project.pending_diff?.hunks[1]?.after_clip).toMatchObject({
      id: "c2",
      timeline_start: 2.5,
      duration: 4,
    });
    expect(res.project.pending_diff?.hunks[1]?.time_range).toEqual({ start: 2.5, end: 6.5 });
    // Rejected hunk stays untouched
    expect(res.project.pending_diff?.hunks[2]?.after_clip?.timeline_start).toBe(9);

    const previewTl = materializeDiff(
      res.project.branches.main!,
      res.project.pending_diff,
      true
    );
    expect(previewTl.video_clips.map((c) => [c.id, c.timeline_start, c.duration])).toEqual([
      ["c1", 0, 2.5],
      ["c2", 2.5, 4],
    ]);

    // Apply All (commitDiffToProject) also preserves zero-gap V1 layout
    const accepted = resolveAllHunks(res.project.pending_diff!, "accepted");
    const committed = commitDiffToProject({ ...res.project, pending_diff: accepted });
    expect(
      committed.branches.main!.video_clips.map((c) => [c.id, c.timeline_start, c.duration])
    ).toEqual([
      ["c1", 0, 2.5],
      ["c2", 2.5, 4],
    ]);
  });
});

describe("AgentPanel duel auto-open & chat auto-scroll decisions", () => {
  it("detects unseen duel IDs across project switches and secondary /besttakes runs even when count stays non-zero", () => {
    // Cross-project switch: count stays 1 -> 1, but duel ID changed
    expect(hasUnseenDuelIds(["duel-proj-b"], new Set(["duel-proj-a"]))).toBe(true);
    // Secondary generation: 1 -> 2
    expect(hasUnseenDuelIds(["duel-1", "duel-2"], new Set(["duel-1"]))).toBe(true);
    // Resolving one duel: subset of already seen IDs
    expect(hasUnseenDuelIds(["duel-2"], new Set(["duel-1", "duel-2"]))).toBe(false);
    // After clearing seen set when openDuels drops to 0, reappearing ID triggers auto-open
    expect(hasUnseenDuelIds(["duel-1"], new Set())).toBe(true);
  });

  it("never yanks scrolled-up users to the bottom when collapsing or resolving DuelCard during streaming", () => {
    const prev = {
      msgLen: 4,
      busy: true,
      diffId: null,
      openDuelIds: new Set(["d1", "d2"]),
      duelsOpen: true,
    };

    // Collapsing duel card during active stream -> must follow near-bottom guard, NOT force scroll
    expect(
      decideChatAutoScroll(prev, {
        msgLen: 4,
        busy: true,
        diffId: null,
        openDuelIds: ["d1", "d2"],
        duelsOpen: false,
        hasStream: true,
      })
    ).toBe("follow_near_bottom");

    // Resolving one duel during active stream -> must follow near-bottom guard, NOT force scroll
    expect(
      decideChatAutoScroll(prev, {
        msgLen: 4,
        busy: true,
        diffId: null,
        openDuelIds: ["d2"],
        duelsOpen: true,
        hasStream: true,
      })
    ).toBe("follow_near_bottom");

    // Collapsing or resolving when NOT streaming -> skip scroll completely
    expect(
      decideChatAutoScroll(prev, {
        msgLen: 4,
        busy: true,
        diffId: null,
        openDuelIds: ["d2"],
        duelsOpen: false,
        hasStream: false,
      })
    ).toBe("skip");

    // New unseen duel ID (e.g. cross-project switch or /besttakes) -> scroll into view
    expect(
      decideChatAutoScroll(prev, {
        msgLen: 4,
        busy: true,
        diffId: null,
        openDuelIds: ["d1", "d2", "d3"],
        duelsOpen: true,
        hasStream: false,
      })
    ).toBe("scroll");

    // Expanding collapsed DuelCard (false -> true) with open duels -> scroll into view
    expect(
      decideChatAutoScroll(
        { ...prev, duelsOpen: false },
        {
          msgLen: 4,
          busy: true,
          diffId: null,
          openDuelIds: ["d1", "d2"],
          duelsOpen: true,
          hasStream: false,
        }
      )
    ).toBe("scroll");
  });
});



