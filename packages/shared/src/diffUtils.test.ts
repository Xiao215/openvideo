import { describe, expect, it } from "vitest";
import {
  assetById,
  commitDiffToProject,
  computeTimelineDiff,
  createTimelineBranch,
  deleteClipsFromTimeline,
  describeClipChanges,
  duplicateClipInTimeline,
  findActiveClipAt,
  findActiveOverlayClipsAt,
  findActiveOverlaysAt,
  materializeDiff,
  repackV1Timeline,
  resolveAllHunks,
  resolveAudioTrackLanes,
  setHunkStatus,
  splitClipAtTime,
  swapClipAlternative,
  timelineDuration,
} from "./diffUtils";
import {
  makeAsset,
  makeAudioClip,
  makeOverlay,
  makeProject,
  makeTimeline,
  makeVideoClip,
} from "./test/fixtures";

describe("diffUtils roundtrip invariants, clip mutations, and audio lane packing", () => {
  it("computes and materializes full multi-track diffs (video, overlay, audio, style, markers) accurately", () => {
    const base = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 4 }),
        makeVideoClip({ id: "c2", asset_id: "v02", timeline_start: 4, duration: 4 }),
      ],
      overlays: [makeOverlay({ id: "ov1", timeline_start: 0, duration: 2, text: "Old Title" })],
      audio_clips: [makeAudioClip({ id: "au1", asset_id: "bgm1", track: 2, duration: 8 })],
      color_look: "natural",
    });

    const proposed = makeTimeline({
      width: 1080,
      height: 1920,
      color_look: "warm_golden",
      vignette: true,
      film_grain: 0.25,
      markers: [{ id: "m1", time: 3.0, label: "Beat drop", kind: "beat" }],
      track_states: { A2: { muted: true } },
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 3, speed: 1.5 }),
        makeVideoClip({ id: "c3", asset_id: "v03", timeline_start: 3, duration: 5 }),
      ],
      overlays: [makeOverlay({ id: "ov1", timeline_start: 0, duration: 2, text: "New Title" })],
      audio_clips: [
        makeAudioClip({ id: "au1", asset_id: "bgm1", track: 2, duration: 8, volume: 0.4 }),
        makeAudioClip({ id: "au2", asset_id: "vo1", track: 1, duration: 6, volume: 1.0 }),
      ],
    });

    const diff = computeTimelineDiff("diff-1", "Vertical re-edit", base, proposed);
    expect(diff.hunks.some((h) => h.kind === "modify_clip" && h.target_id === "c1")).toBe(true);
    expect(diff.hunks.some((h) => h.kind === "remove_clip" && h.target_id === "c2")).toBe(true);
    expect(diff.hunks.some((h) => h.kind === "add_clip" && h.target_id === "c3")).toBe(true);
    expect(diff.hunks.some((h) => h.kind === "add_overlay" && h.target_id === "ov1")).toBe(true);
    expect(diff.hunks.some((h) => h.kind === "modify_audio" && h.target_id === "au2")).toBe(true);
    expect(diff.hunks.some((h) => h.kind === "modify_style" && h.target_id === "style:canvas")).toBe(true);
    expect(diff.hunks.some((h) => h.kind === "modify_style" && h.target_id === "style:look")).toBe(true);
    expect(diff.hunks.some((h) => h.kind === "modify_style" && h.target_id === "style:markers")).toBe(true);

    // Rejecting all hunks reproduces base cleanly
    const allRejected = resolveAllHunks(diff, "rejected");
    const matRejected = materializeDiff(base, allRejected, true);
    expect(matRejected.video_clips.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(matRejected.width).toBe(1920);
    expect(matRejected.overlays[0]?.text).toBe("Old Title");

    // Accepting all hunks and committing reproduces proposed cleanly
    const allAccepted = resolveAllHunks(diff, "accepted");
    const proj = makeProject({
      branches: { main: base },
      pending_diff: allAccepted,
    });
    const committed = commitDiffToProject(proj);
    expect(committed.pending_diff).toBeNull();
    const nextTl = committed.branches.main!;
    expect(nextTl.width).toBe(1080);
    expect(nextTl.height).toBe(1920);
    expect(nextTl.video_clips.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(nextTl.overlays[0]?.text).toBe("New Title");
    expect(nextTl.audio_clips.map((a) => a.id)).toEqual(["au1", "au2"]);
    expect(nextTl.markers).toHaveLength(1);

    // Selective accept of one hunk leaves others untouched when includePending=false
    const canvasHunk = diff.hunks.find((h) => h.target_id === "style:canvas")!;
    const onlyCanvas = setHunkStatus(diff, canvasHunk.id, "accepted");
    const partial = materializeDiff(base, onlyCanvas, false);
    expect(partial.width).toBe(1080);
    expect(partial.video_clips.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("splits clips accurately at playhead with speed-aware source_in and rejects near-edge splits", () => {
    const assets = [
      makeAsset({ id: "v01", kind: "video", duration_sec: 20 }),
      makeAsset({ id: "p01", kind: "photo" }),
    ];
    const tl = makeTimeline({
      video_clips: [
        makeVideoClip({
          id: "c1",
          asset_id: "v01",
          timeline_start: 0,
          duration: 6,
          source_in: 2,
          speed: 2,
        }),
        makeVideoClip({
          id: "c2",
          asset_id: "p01",
          timeline_start: 6,
          duration: 4,
          source_in: 0,
        }),
      ],
    });

    // Too close to edge -> null
    expect(splitClipAtTime(tl, 0.2, assets)).toBeNull();
    expect(splitClipAtTime(tl, 5.8, assets)).toBeNull();

    // Valid video split advances source_in by leftDur * speed
    const splitVideo = splitClipAtTime(tl, 2.5, assets)!;
    expect(splitVideo.video_clips).toHaveLength(3);
    const left = splitVideo.video_clips[0]!;
    const right = splitVideo.video_clips[1]!;
    expect(left.duration).toBe(2.5);
    expect(right.timeline_start).toBe(2.5);
    expect(right.duration).toBe(3.5);
    expect(right.source_in).toBe(7); // 2 + 2.5 * 2

    // Photo split keeps source_in at 0
    const splitPhoto = splitClipAtTime(tl, 8.0, assets)!;
    const rightPhoto = splitPhoto.video_clips[splitPhoto.video_clips.length - 1]!;
    expect(rightPhoto.source_in).toBe(0);
  });

  it("supports clip deletion (lift vs ripple), duplication, alternative swapping, branch isolation, and active lookups", () => {
    const tl = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 3, alternatives: ["v09", "v10"] }),
        makeVideoClip({ id: "c2", asset_id: "v02", timeline_start: 3, duration: 4 }),
        makeVideoClip({ id: "c3", asset_id: "v03", timeline_start: 7, duration: 3 }),
        makeVideoClip({ id: "v2_1", asset_id: "v04", track: 2, timeline_start: 2, duration: 3 }),
      ],
      overlays: [makeOverlay({ id: "ov1", timeline_start: 1, duration: 4 })],
      track_states: { V2: { muted: false } },
    });

    expect(timelineDuration(tl)).toBe(10);
    expect(findActiveClipAt(tl, 4.5, 1)?.id).toBe("c2");
    expect(findActiveOverlayClipsAt(tl, 3.0).map((c) => c.id)).toEqual(["v2_1"]);
    expect(findActiveOverlaysAt(tl, 2.0).map((o) => o.id)).toEqual(["ov1"]);
    expect(assetById([makeAsset({ id: "v01" })], "v01")?.id).toBe("v01");

    // Lift delete preserves gap; Ripple delete closes gap without touching V2
    const lifted = deleteClipsFromTimeline(tl, ["c2"], false);
    expect(lifted.video_clips.find((c) => c.id === "c3")?.timeline_start).toBe(7);
    const rippled = deleteClipsFromTimeline(tl, ["c2"], true);
    expect(rippled.video_clips.find((c) => c.id === "c3")?.timeline_start).toBe(3);
    expect(rippled.video_clips.find((c) => c.id === "v2_1")?.timeline_start).toBe(2);

    // Duplicate & swap alternative
    const dup = duplicateClipInTimeline(tl, "c1");
    expect(dup.video_clips.filter((c) => c.track === 1)).toHaveLength(4);
    const swapped = swapClipAlternative(tl, "c1");
    expect(swapped.video_clips[0]?.asset_id).toBe("v09");
    expect(swapped.video_clips[0]?.alternatives).toEqual(["v10", "v01"]);

    // Repack V1 closes gaps without truncating other tracks
    const repacked = repackV1Timeline(lifted);
    expect(repacked.video_clips.find((c) => c.id === "c3")?.timeline_start).toBe(3);

    // Branch creation isolates deep copy and ignores case-insensitive duplicates
    const proj = makeProject({ branches: { main: tl } });
    const branched = createTimelineBranch(proj, "Vertical 9x16", { width: 1080, height: 1920 });
    expect(branched.active_branch).toBe("vertical-9x16");
    expect(branched.branches["vertical-9x16"]?.width).toBe(1080);
    expect(createTimelineBranch(branched, "VERTICAL-9X16")).toBe(branched);

    // describeClipChanges detects granular property updates
    const changes = describeClipChanges(
      makeVideoClip({ id: "x", asset_id: "v01", opacity: 1, rotation_deg: 0 }),
      makeVideoClip({ id: "x", asset_id: "v01", opacity: 0.5, rotation_deg: 15, reverse: true })
    );
    expect(changes).toContain("opacity 50%");
    expect(changes).toContain("rotate 15°");
    expect(changes).toContain("reverse");
  });

  it("packs overlapping detached/SFX audio clips onto non-overlapping A3+ lanes", () => {
    const assets = [
      makeAsset({ id: "a1", kind: "audio" }),
      makeAsset({ id: "a2", kind: "audio" }),
      makeAsset({ id: "a3", kind: "audio" }),
      makeAsset({ id: "a4", kind: "audio" }),
      makeAsset({ id: "a5", kind: "audio" }),
    ];
    const lanes = resolveAudioTrackLanes(
      [
        makeAudioClip({ id: "vo1", asset_id: "a1", track: 1, timeline_start: 0, duration: 5 }),
        makeAudioClip({ id: "bgm1", asset_id: "a2", track: 2, timeline_start: 0, duration: 10 }),
        makeAudioClip({ id: "sfx1", asset_id: "a3", track: 3, timeline_start: 1, duration: 3 }),
        makeAudioClip({ id: "sfx2", asset_id: "a4", track: 3, timeline_start: 2, duration: 3 }),
        makeAudioClip({ id: "sfx3", asset_id: "a5", track: 3, timeline_start: 4.5, duration: 2 }),
      ],
      assets
    );

    expect(lanes.a1.map((c) => c.id)).toEqual(["vo1"]);
    expect(lanes.a2.map((c) => c.id)).toEqual(["bgm1"]);
    expect(lanes.extra.length).toBeGreaterThanOrEqual(2);
    expect(lanes.extra[0]!.clips.map((c) => c.id)).toEqual(["sfx1", "sfx3"]);
    expect(lanes.extra[1]!.clips.map((c) => c.id)).toEqual(["sfx2"]);
  });
});
