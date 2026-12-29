import { describe, expect, it, vi } from "vitest";
import type { AudioClip, MediaAsset, Project, Timeline, TimelineDiff, VideoClip } from "@video-editor/shared";
import {
  appendAssetIfMissing,
  appendAssetsIfMissing,
  createBusyOpTracker,
  createPosterBackfillTracker,
  createScopedThinkingCallbacks,
  findLockedTrackForClipMove,
  formatPinnedTargetsContext,
  isTrackLocked,
  mergeAssetTranscriptIntoProject,
  mergeFocalPointsIntoProject,
  mergeKeyframeCaptionsIntoProject,
  mergeVisualDailiesIntoProject,
  placeSynthesizedVoiceoverOnProject,
  reduceNativeDragDropState,
  removeAssetFromProject,
  replaceSoundtrackOnA2,
  resolveAssetDestinationTrackKey,
  resolveConnectorImportAction,
  resolvePosterTimeline,
  shouldApplyAsyncProjectMutation,
  shouldClearActiveRunSnapshot,
  shouldPersistActiveRunSnapshot,
  shouldReleaseBusyOp,
  swapAssetReferencesInTimeline,
  swapAssetReferencesInProject,
  type NativeDragDropTracker,
} from "./App";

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

