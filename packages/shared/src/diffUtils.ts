import type {
  AudioClip,
  DiffHunk,
  DiffHunkStatus,
  MediaAsset,
  OverlayClip,
  Project,
  SpatialPin,
  Timeline,
  TimelineDiff,
  VideoClip,
} from "./types";

export function timelineDuration(tl: Timeline): number {
  const vEnd = tl.video_clips.reduce(
    (max, c) => Math.max(max, c.timeline_start + c.duration),
    0
  );
  const oEnd = tl.overlays.reduce(
    (max, o) => Math.max(max, o.timeline_start + o.duration),
    0
  );
  const aEnd = tl.audio_clips.reduce(
    (max, a) => Math.max(max, a.timeline_start + a.duration),
    0
  );
  return Math.max(vEnd, oEnd, aEnd);
}

function clipsEqual(a: VideoClip, b: VideoClip): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function computeTimelineDiff(
  diffId: string,
  prompt: string,
  base: Timeline,
  proposed: Timeline
): TimelineDiff {
  const hunks: DiffHunk[] = [];
  let seq = 1;

  for (const oldClip of base.video_clips) {
    const nextClip = proposed.video_clips.find((c) => c.id === oldClip.id);
    if (!nextClip) {
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "remove_clip",
        summary: `Remove '${oldClip.label || oldClip.asset_id}'`,
        reason: "Trimmed or replaced in proposed cut",
        time_range: {
          start: oldClip.timeline_start,
          end: oldClip.timeline_start + oldClip.duration,
        },
        status: "pending",
        target_id: oldClip.id,
        before_clip: oldClip,
        after_clip: null,
      });
    } else if (!clipsEqual(oldClip, nextClip)) {
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "modify_clip",
        summary: `Update '${nextClip.label || nextClip.asset_id}' (${oldClip.duration.toFixed(1)}s → ${nextClip.duration.toFixed(1)}s)`,
        reason:
          oldClip.asset_id !== nextClip.asset_id
            ? `Swapped ${oldClip.asset_id} → ${nextClip.asset_id}`
            : "Adjusted pacing, motion, or transition",
        time_range: {
          start: Math.min(oldClip.timeline_start, nextClip.timeline_start),
          end: Math.max(
            oldClip.timeline_start + oldClip.duration,
            nextClip.timeline_start + nextClip.duration
          ),
        },
        status: "pending",
        target_id: oldClip.id,
        before_clip: oldClip,
        after_clip: nextClip,
      });
    }
  }

  for (const newClip of proposed.video_clips) {
    if (!base.video_clips.some((c) => c.id === newClip.id)) {
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "add_clip",
        summary: `Add '${newClip.label || newClip.asset_id}' (${newClip.duration.toFixed(1)}s)`,
        reason: "Inserted by Video Agent",
        time_range: {
          start: newClip.timeline_start,
          end: newClip.timeline_start + newClip.duration,
        },
        status: "pending",
        target_id: newClip.id,
        before_clip: null,
        after_clip: newClip,
      });
    }
  }

  for (const oldOv of base.overlays) {
    if (!proposed.overlays.some((o) => o.id === oldOv.id)) {
      const ovLabel = oldOv.text.trim() ? `"${oldOv.text}"` : oldOv.kind.replace(/_/g, " ");
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "remove_overlay",
        summary: `Remove ${ovLabel}`,
        reason: "Overlay removed",
        time_range: {
          start: oldOv.timeline_start,
          end: oldOv.timeline_start + oldOv.duration,
        },
        status: "pending",
        target_id: oldOv.id,
      });
    }
  }

  for (const newOv of proposed.overlays) {
    const oldOv = base.overlays.find((o) => o.id === newOv.id);
    if (!oldOv || JSON.stringify(oldOv) !== JSON.stringify(newOv)) {
      const ovLabel = newOv.text.trim()
        ? `"${newOv.text}"`
        : newOv.kind.replace(/_/g, " ");
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "add_overlay",
        summary: `${oldOv ? "Update" : "Add"} ${newOv.kind.replace(/_/g, " ")} ${ovLabel}`,
        reason: "Motion graphic / bridge animation",
        time_range: {
          start: newOv.timeline_start,
          end: newOv.timeline_start + newOv.duration,
        },
        status: "pending",
        target_id: newOv.id,
        after_overlay: newOv,
      });
    }
  }

  for (const oldAu of base.audio_clips) {
    if (!proposed.audio_clips.some((a) => a.id === oldAu.id)) {
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "remove_audio",
        summary: `Remove audio '${oldAu.asset_id}'`,
        reason: "Soundtrack removed",
        time_range: {
          start: oldAu.timeline_start,
          end: oldAu.timeline_start + oldAu.duration,
        },
        status: "pending",
        target_id: oldAu.id,
      });
    }
  }

  for (const newAu of proposed.audio_clips) {
    const oldAu = base.audio_clips.find((a) => a.id === newAu.id);
    if (!oldAu || JSON.stringify(oldAu) !== JSON.stringify(newAu)) {
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "modify_audio",
        summary: `${oldAu ? "Update" : "Add"} audio '${newAu.asset_id}' (${Math.round(newAu.volume * 100)}% · fade ${newAu.fade_in.toFixed(1)}s/${newAu.fade_out.toFixed(1)}s)`,
        reason: "Soundtrack / audio mix",
        time_range: {
          start: newAu.timeline_start,
          end: newAu.timeline_start + newAu.duration,
        },
        status: "pending",
        target_id: newAu.id,
        after_audio: newAu,
      });
    }
  }

  // Detect timeline-level style / aspect changes (ColorLook, Letterbox, Vignette, Grain, ChapterBar, 9:16/16:9)
  const styleChanged =
    base.width !== proposed.width ||
    base.height !== proposed.height ||
    (base.color_look ?? "natural") !== (proposed.color_look ?? "natural") ||
    Boolean(base.letterbox) !== Boolean(proposed.letterbox) ||
    Boolean(base.vignette) !== Boolean(proposed.vignette) ||
    Math.abs((base.film_grain ?? 0) - (proposed.film_grain ?? 0)) > 0.02 ||
    Boolean(base.chapter_bar) !== Boolean(proposed.chapter_bar) ||
    Boolean(base.sound_fx) !== Boolean(proposed.sound_fx) ||
    Boolean(base.voice_enhance) !== Boolean(proposed.voice_enhance);

  if (styleChanged) {
    const notes: string[] = [];
    if (base.width !== proposed.width || base.height !== proposed.height) {
      notes.push(`${proposed.width}×${proposed.height}`);
    }
    if ((base.color_look ?? "natural") !== (proposed.color_look ?? "natural")) {
      notes.push(`Look: ${proposed.color_look}`);
    }
    if (Boolean(base.letterbox) !== Boolean(proposed.letterbox)) {
      notes.push(`2.39:1=${proposed.letterbox ? "on" : "off"}`);
    }
    if (Boolean(base.vignette) !== Boolean(proposed.vignette)) {
      notes.push(`vignette=${proposed.vignette ? "on" : "off"}`);
    }
    if (Boolean(base.chapter_bar) !== Boolean(proposed.chapter_bar)) {
      notes.push(`chapter_bar=${proposed.chapter_bar ? "on" : "off"}`);
    }
    if (Boolean(base.sound_fx) !== Boolean(proposed.sound_fx)) {
      notes.push(`SFX=${proposed.sound_fx ? "on" : "off"}`);
    }
    if (Boolean(base.voice_enhance) !== Boolean(proposed.voice_enhance)) {
      notes.push(`voice_EQ=${proposed.voice_enhance ? "on" : "off"}`);
    }
    hunks.push({
      id: `hunk-${String(seq++).padStart(2, "0")}`,
      kind: "modify_style",
      summary: `Style: ${notes.join(", ") || "Finishing update"}`,
      reason: "Timeline look / aspect / finishing update",
      time_range: { start: 0, end: Math.max(1, timelineDuration(proposed)) },
      status: "pending",
      target_id: "timeline-style",
      after_style: {
        width: proposed.width,
        height: proposed.height,
        color_look: proposed.color_look,
        letterbox: proposed.letterbox,
        vignette: proposed.vignette,
        film_grain: proposed.film_grain,
        chapter_bar: proposed.chapter_bar,
        sound_fx: proposed.sound_fx,
        voice_enhance: proposed.voice_enhance,
      },
    });
  }

  return {
    id: diffId,
    prompt,
    base_branch: base.name,
    hunks,
  };
}

export function materializeDiff(
  base: Timeline,
  diff: TimelineDiff | null | undefined,
  includePending: boolean
): Timeline {
  if (!diff) return base;
  const videoClips = [...base.video_clips];
  const overlays = [...base.overlays];
  const audioClips = [...base.audio_clips];
  let styleOverrides: Partial<Timeline> = {};

  for (const hunk of diff.hunks) {
    const apply =
      hunk.status === "accepted" || (includePending && hunk.status === "pending");
    if (!apply) continue;

    switch (hunk.kind) {
      case "modify_style": {
        if (hunk.after_style) {
          styleOverrides = { ...styleOverrides, ...hunk.after_style };
        }
        break;
      }
      case "remove_clip": {
        const idx = videoClips.findIndex((c) => c.id === hunk.target_id);
        if (idx >= 0) videoClips.splice(idx, 1);
        break;
      }
      case "add_clip":
      case "modify_clip": {
        if (hunk.after_clip) {
          const idx = videoClips.findIndex((c) => c.id === hunk.after_clip!.id);
          if (idx >= 0) videoClips[idx] = hunk.after_clip;
          else videoClips.push(hunk.after_clip);
        }
        break;
      }
      case "remove_overlay": {
        const idx = overlays.findIndex((o) => o.id === hunk.target_id);
        if (idx >= 0) overlays.splice(idx, 1);
        break;
      }
      case "add_overlay": {
        if (hunk.after_overlay) {
          const idx = overlays.findIndex((o) => o.id === hunk.after_overlay!.id);
          if (idx >= 0) overlays[idx] = hunk.after_overlay;
          else overlays.push(hunk.after_overlay);
        }
        break;
      }
      case "remove_audio": {
        const idx = audioClips.findIndex((a) => a.id === hunk.target_id);
        if (idx >= 0) audioClips.splice(idx, 1);
        break;
      }
      case "modify_audio": {
        if (hunk.after_audio) {
          const idx = audioClips.findIndex((a) => a.id === hunk.after_audio!.id);
          if (idx >= 0) audioClips[idx] = hunk.after_audio;
          else audioClips.push(hunk.after_audio);
        }
        break;
      }
    }
  }

  videoClips.sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start);
  overlays.sort((a, b) => a.timeline_start - b.timeline_start);
  audioClips.sort((a, b) => a.timeline_start - b.timeline_start);

  return {
    ...base,
    ...styleOverrides,
    video_clips: videoClips,
    overlays,
    audio_clips: audioClips,
  };
}

export function setHunkStatus(
  diff: TimelineDiff,
  hunkId: string,
  status: DiffHunkStatus
): TimelineDiff {
  return {
    ...diff,
    hunks: diff.hunks.map((h) => (h.id === hunkId ? { ...h, status } : h)),
  };
}

export function resolveAllHunks(
  diff: TimelineDiff,
  status: "accepted" | "rejected"
): TimelineDiff {
  return {
    ...diff,
    hunks: diff.hunks.map((h) =>
      h.status === "pending" ? { ...h, status } : h
    ),
  };
}

export function commitDiffToProject(project: Project): Project {
  const base = project.branches[project.active_branch];
  if (!base || !project.pending_diff) return project;
  const committed = materializeDiff(base, project.pending_diff, false);
  const packed = repackV1Timeline(committed);
  return {
    ...project,
    branches: {
      ...project.branches,
      [project.active_branch]: packed,
    },
    pending_diff: null,
  };
}

export function repackV1Timeline(tl: Timeline, preserveOrder = false): Timeline {
  const v1Raw = tl.video_clips.filter((c) => c.track === 1);
  const v1 = preserveOrder
    ? v1Raw
    : [...v1Raw].sort((a, b) => a.timeline_start - b.timeline_start);
  const other = tl.video_clips.filter((c) => c.track !== 1);

  let cursor = 0;
  const packedV1 = v1.map((c) => {
    const start = Math.round(cursor * 100) / 100;
    const dur = Math.max(0.5, Math.round(c.duration * 100) / 100);
    cursor = start + dur;
    return { ...c, timeline_start: start, duration: dur };
  });

  const overlayEnd = tl.overlays.reduce(
    (m, o) => Math.max(m, o.timeline_start + o.duration),
    0
  );
  const totalDur =
    packedV1.length > 0
      ? Math.max(cursor, 0.5)
      : Math.max(overlayEnd, 0.5);
  const adjustedAudio: AudioClip[] = tl.audio_clips.map((a) => ({
    ...a,
    duration: Math.round(Math.min(a.duration || totalDur, totalDur) * 100) / 100,
  }));
  const adjustedOverlays: OverlayClip[] =
    packedV1.length === 0
      ? tl.overlays.map((o) => ({
          ...o,
          timeline_start: Math.max(0, Math.round(o.timeline_start * 100) / 100),
          duration: Math.max(0.4, Math.round(o.duration * 100) / 100),
        }))
      : tl.overlays
          .filter((o) => o.timeline_start < totalDur - 0.15)
          .map((o) => ({
            ...o,
            duration: Math.max(
              0.4,
              Math.round(Math.min(o.duration, Math.max(0.4, totalDur - o.timeline_start)) * 100) / 100
            ),
          }));

  return {
    ...tl,
    video_clips: [...packedV1, ...other],
    audio_clips: adjustedAudio,
    overlays: adjustedOverlays,
  };
}

export function swapClipAlternative(tl: Timeline, clipId: string): Timeline {
  return {
    ...tl,
    video_clips: tl.video_clips.map((clip) => {
      if (clip.id !== clipId || clip.alternatives.length === 0) return clip;
      const [nextAsset, ...rest] = clip.alternatives;
      return {
        ...clip,
        asset_id: nextAsset!,
        alternatives: [...rest, clip.asset_id],
      };
    }),
  };
}

export function createTimelineBranch(
  project: Project,
  branchName: string,
  dims?: { width: number; height: number }
): Project {
  const cleanName = branchName.trim().replace(/\s+/g, "-").toLowerCase();
  if (!cleanName || project.branches[cleanName]) return project;
  const active = project.branches[project.active_branch];
  if (!active) return project;

  const cloned: Timeline = {
    ...JSON.parse(JSON.stringify(active)),
    id: `tl-${cleanName}`,
    name: cleanName,
    width: dims?.width ?? active.width,
    height: dims?.height ?? active.height,
  };
  return {
    ...project,
    branches: {
      ...project.branches,
      [cleanName]: cloned,
    },
    active_branch: cleanName,
    pending_diff: null,
  };
}

export function applySpatialPinZoom(
  tl: Timeline,
  pin: SpatialPin,
  scale = 1.45
): Timeline {
  return {
    ...tl,
    video_clips: tl.video_clips.map((clip) => {
      if (
        pin.time >= clip.timeline_start &&
        pin.time <= clip.timeline_start + clip.duration
      ) {
        return {
          ...clip,
          motion: {
            start_scale: 1.0,
            end_scale: Math.min(1.8, Math.max(1.15, scale)),
            start_x: 0.5,
            start_y: 0.5,
            end_x: Math.min(0.85, Math.max(0.15, pin.x)),
            end_y: Math.min(0.85, Math.max(0.15, pin.y)),
            easing: "ease_in_out",
          },
        };
      }
      return clip;
    }),
  };
}

export function findActiveClipAt(
  tl: Timeline,
  time: number,
  track = 1
): VideoClip | null {
  return (
    tl.video_clips.find(
      (c) =>
        c.track === track &&
        time >= c.timeline_start &&
        time < c.timeline_start + c.duration
    ) ?? null
  );
}

export function findActiveOverlaysAt(tl: Timeline, time: number): OverlayClip[] {
  return tl.overlays.filter(
    (o) => time >= o.timeline_start && time < o.timeline_start + o.duration
  );
}

export function assetById(assets: MediaAsset[], id: string): MediaAsset | undefined {
  return assets.find((a) => a.id === id);
}

/**
 * Gently snaps V1 clip boundaries to the nearest musical beat when an audio track
 * with detected beats is present, keeping clip durations natural (>= 1.0s).
 */
export function snapTimelineToBeats(tl: Timeline, assets: MediaAsset[]): Timeline {
  const primaryAudio = tl.audio_clips[0];
  if (!primaryAudio) return tl;
  const audioAsset = assetById(assets, primaryAudio.asset_id);
  const beats = audioAsset?.signals.beats ?? [];
  if (beats.length < 2) return tl;

  const bpm = Math.max(65, Math.min(160, audioAsset?.signals.bpm ?? 110));
  const snapTol = Math.max(0.28, Math.min(0.45, 32 / bpm));

  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const other = tl.video_clips.filter((c) => c.track !== 1);
  if (v1.length < 2) return tl;

  let cursor = 0;
  const snappedV1 = v1.map((clip, idx) => {
    const start = Math.round(cursor * 100) / 100;
    let dur = Math.max(0.6, clip.duration);
    if (idx + 1 < v1.length) {
      const desiredEnd = start + dur;
      let bestBeat: number | null = null;
      let bestDist = Infinity;
      for (const b of beats) {
        const d = Math.abs(b - desiredEnd);
        if (d <= snapTol && d < bestDist) {
          bestDist = d;
          bestBeat = b;
        }
      }
      if (bestBeat !== null) {
        const cand = bestBeat - start;
        if (cand >= 1.0 && Math.abs(cand - dur) <= snapTol) {
          dur = Math.round(cand * 100) / 100;
        }
      }
    }
    cursor = start + dur;
    return { ...clip, timeline_start: start, duration: dur };
  });

  return repackV1Timeline({ ...tl, video_clips: [...snappedV1, ...other] }, true);
}

/**
 * Splits the active V1 clip at `playheadTime` into two contiguous clips,
 * advancing `source_in` accurately for real video clips.
 */
export function splitClipAtTime(
  tl: Timeline,
  playheadTime: number,
  assets: MediaAsset[]
): Timeline | null {
  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const idx = v1.findIndex(
    (c) =>
      playheadTime > c.timeline_start + 0.45 &&
      playheadTime < c.timeline_start + c.duration - 0.45
  );
  if (idx < 0) return null;

  const target = v1[idx]!;
  const leftDur = Math.round((playheadTime - target.timeline_start) * 100) / 100;
  const rightDur = Math.round((target.duration - leftDur) * 100) / 100;
  const asset = assetById(assets, target.asset_id);
  const isVideo = asset?.kind === "video";
  const rightSourceIn = isVideo
    ? Math.round((target.source_in + leftDur * (target.speed || 1)) * 100) / 100
    : target.source_in;

  const existingIds = new Set(tl.video_clips.map((c) => c.id));
  let seq = tl.video_clips.length + 1;
  let newId = `c${String(seq).padStart(2, "0")}`;
  while (existingIds.has(newId)) {
    seq++;
    newId = `c${String(seq).padStart(2, "0")}`;
  }

  const leftClip: VideoClip = {
    ...target,
    duration: leftDur,
  };
  const rightClip: VideoClip = {
    ...target,
    id: newId,
    timeline_start: Math.round((target.timeline_start + leftDur) * 100) / 100,
    duration: rightDur,
    source_in: rightSourceIn,
    transition_in: "cut",
    transition_sec: 0,
    label: target.label ? `${target.label} (pt 2)` : newId,
  };

  const nextV1 = [...v1.slice(0, idx), leftClip, rightClip, ...v1.slice(idx + 1)];
  const other = tl.video_clips.filter((c) => c.track !== 1);
  return repackV1Timeline({ ...tl, video_clips: [...nextV1, ...other] }, true);
}

/**
 * Duplicates a clip right after itself on its track.
 */
export function duplicateClipInTimeline(tl: Timeline, clipId: string): Timeline {
  const idx = tl.video_clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return tl;
  const orig = tl.video_clips[idx]!;
  const existingIds = new Set(tl.video_clips.map((c) => c.id));
  let seq = tl.video_clips.length + 1;
  let newId = `c${String(seq).padStart(2, "0")}`;
  while (existingIds.has(newId)) {
    seq++;
    newId = `c${String(seq).padStart(2, "0")}`;
  }
  const clone: VideoClip = {
    ...JSON.parse(JSON.stringify(orig)),
    id: newId,
    label: orig.label ? `${orig.label} (copy)` : newId,
    timeline_start: Math.round((orig.timeline_start + orig.duration) * 100) / 100,
  };
  const next = [...tl.video_clips.slice(0, idx + 1), clone, ...tl.video_clips.slice(idx + 1)];
  return orig.track === 1
    ? repackV1Timeline({ ...tl, video_clips: next }, true)
    : { ...tl, video_clips: next };
}

/**
 * Automatically tightens talking-head / screen-demo videos by slicing out dead silences (>0.65s)
 * using detected `speech_segments`, keeping 0.15s natural breath padding, alternating subtle 1.0x <-> 1.12x
 * punch-in jump cuts, and enabling Studio Voice EQ (`voice_enhance: true`).
 */
export function tightenSpeechTimeline(
  tl: Timeline,
  assets: MediaAsset[]
): { timeline: Timeline; removedSec: number; cutsCreated: number } {
  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const other = tl.video_clips.filter((c) => c.track !== 1);

  const nextV1: VideoClip[] = [];
  let removedSec = 0;
  let cutsCreated = 0;
  let seq = 1;
  let punchToggle = false;

  for (const clip of v1) {
    const asset = assetById(assets, clip.asset_id);
    const segs = asset?.signals.speech_segments ?? [];
    if (!asset || asset.kind !== "video" || segs.length === 0 || clip.freeze_frame) {
      nextV1.push(clip);
      continue;
    }
    const speed = clip.speed || 1;
    const winStart = clip.source_in;
    const winEnd = clip.source_in + clip.duration * speed;

    // Intersect speech segments with this clip's source window using generous natural phrase padding
    const rawHits = segs
      .map((s) => ({
        start: Math.max(winStart, s.start - 0.35),
        end: Math.min(winEnd, s.end + 0.45),
      }))
      .filter((s) => s.end - s.start >= 0.45)
      .sort((a, b) => a.start - b.start);

    if (rawHits.length === 0) {
      nextV1.push(clip);
      continue;
    }

    const merged: Array<{ start: number; end: number }> = [];
    for (const h of rawHits) {
      const prev = merged[merged.length - 1];
      if (prev && h.start - prev.end <= 1.35) {
        prev.end = Math.max(prev.end, h.end);
      } else {
        merged.push({ ...h });
      }
    }

    const keptSourceDur = merged.reduce((s, m) => s + (m.end - m.start), 0);
    const saved = Math.max(0, (winEnd - winStart - keptSourceDur) / speed);
    if (merged.length === 1 && saved < 0.4) {
      nextV1.push(clip);
      continue;
    }

    removedSec += saved;
    cutsCreated += Math.max(0, merged.length - 1);
    for (let i = 0; i < merged.length; i++) {
      const seg = merged[i]!;
      const dur = Math.max(1.1, Math.round(((seg.end - seg.start) / speed) * 100) / 100);
      const punch = punchToggle ? 1.12 : 1.0;
      punchToggle = !punchToggle;
      nextV1.push({
        ...clip,
        id: i === 0 ? clip.id : `${clip.id}_s${seq++}`,
        source_in: Math.round(seg.start * 100) / 100,
        duration: dur,
        transition_in: i === 0 ? clip.transition_in : "cut",
        transition_sec: i === 0 ? clip.transition_sec : 0,
        motion:
          i === 0
            ? clip.motion
            : {
                start_scale: punch,
                end_scale: punch,
                start_x: 0.5,
                start_y: 0.48,
                end_x: 0.5,
                end_y: 0.48,
                easing: "ease_in_out",
              },
        label: merged.length > 1 ? `${clip.label || clip.asset_id} #${i + 1}` : clip.label,
      });
    }
  }

  return {
    timeline: repackV1Timeline(
      { ...tl, voice_enhance: true, video_clips: [...nextV1, ...other] },
      true
    ),
    removedSec: Math.round(removedSec * 10) / 10,
    cutsCreated,
  };
}
