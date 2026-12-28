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

function approxEq(a: number | undefined, b: number | undefined, eps = 0.02): boolean {
  return Math.abs((a ?? 0) - (b ?? 0)) <= eps;
}

export function describeClipChanges(oldClip: VideoClip, nextClip: VideoClip): string[] {
  const changes: string[] = [];
  if (oldClip.asset_id !== nextClip.asset_id) {
    changes.push(`swap ${oldClip.asset_id}→${nextClip.asset_id}`);
  }
  if (!approxEq(oldClip.duration, nextClip.duration, 0.04)) {
    changes.push(`${oldClip.duration.toFixed(1)}s → ${nextClip.duration.toFixed(1)}s`);
  }
  if (!approxEq(oldClip.source_in, nextClip.source_in, 0.04)) {
    changes.push(`trim in ${nextClip.source_in.toFixed(1)}s`);
  }
  if (oldClip.transition_in !== nextClip.transition_in || !approxEq(oldClip.transition_sec, nextClip.transition_sec, 0.04)) {
    changes.push(
      nextClip.transition_in === "cut"
        ? "hard cut"
        : `transition: ${nextClip.transition_in.replace(/_/g, " ")}`
    );
  }
  const oldEasing = oldClip.motion?.easing ?? "ease_in_out";
  const nextEasing = nextClip.motion?.easing ?? "ease_in_out";
  const motionTransformChanged =
    !approxEq(oldClip.motion?.start_scale, nextClip.motion?.start_scale, 0.015) ||
    !approxEq(oldClip.motion?.end_scale, nextClip.motion?.end_scale, 0.015) ||
    !approxEq(oldClip.motion?.start_x, nextClip.motion?.start_x, 0.015) ||
    !approxEq(oldClip.motion?.start_y, nextClip.motion?.start_y, 0.015) ||
    !approxEq(oldClip.motion?.end_x, nextClip.motion?.end_x, 0.015) ||
    !approxEq(oldClip.motion?.end_y, nextClip.motion?.end_y, 0.015);
  const motionEasingChanged = oldEasing !== nextEasing;
  if (motionTransformChanged || motionEasingChanged) {
    const startScale = nextClip.motion?.start_scale ?? 1;
    const endScale = nextClip.motion?.end_scale ?? 1;
    const easingLabel = nextEasing.replace(/_/g, " ");
    if (motionTransformChanged && motionEasingChanged) {
      changes.push(
        `motion ${startScale.toFixed(2)}×→${endScale.toFixed(2)}× (easing: ${easingLabel})`
      );
    } else if (motionEasingChanged) {
      changes.push(`motion easing: ${easingLabel}`);
    } else {
      changes.push(`motion ${startScale.toFixed(2)}×→${endScale.toFixed(2)}×`);
    }
  }
  if (
    !approxEq(oldClip.color?.brightness, nextClip.color?.brightness, 0.015) ||
    !approxEq(oldClip.color?.contrast, nextClip.color?.contrast, 0.015) ||
    !approxEq(oldClip.color?.saturation, nextClip.color?.saturation, 0.015) ||
    !approxEq(oldClip.color?.temperature, nextClip.color?.temperature, 0.015) ||
    !approxEq(oldClip.color?.tint, nextClip.color?.tint, 0.015) ||
    !approxEq(oldClip.color?.exposure, nextClip.color?.exposure, 0.015) ||
    !approxEq(oldClip.color?.highlights, nextClip.color?.highlights, 0.015) ||
    !approxEq(oldClip.color?.shadows, nextClip.color?.shadows, 0.015) ||
    (oldClip.color?.lut_preset ?? "none") !== (nextClip.color?.lut_preset ?? "none") ||
    (oldClip.color?.lut_path ?? "") !== (nextClip.color?.lut_path ?? "")
  ) {
    changes.push("color grade");
  }
  if (!approxEq(oldClip.speed, nextClip.speed, 0.02)) {
    changes.push(`speed ${nextClip.speed.toFixed(2)}×`);
  }
  if (!approxEq(oldClip.volume, nextClip.volume, 0.02)) {
    changes.push(`vol ${Math.round(nextClip.volume * 100)}%`);
  }
  if (Boolean(oldClip.light_leak) !== Boolean(nextClip.light_leak)) {
    changes.push(nextClip.light_leak ? "+light leak" : "-light leak");
  }
  if (Boolean(oldClip.zoom_punch) !== Boolean(nextClip.zoom_punch)) {
    changes.push(nextClip.zoom_punch ? "+zoom punch" : "-zoom punch");
  }
  if (!approxEq(oldClip.camera_shake, nextClip.camera_shake, 0.02)) {
    changes.push((nextClip.camera_shake ?? 0) > 0 ? "+camera shake" : "-camera shake");
  }
  if (!approxEq(oldClip.rgb_glitch, nextClip.rgb_glitch, 0.02)) {
    changes.push((nextClip.rgb_glitch ?? 0) > 0 ? "+RGB glitch" : "-RGB glitch");
  }
  if (!approxEq(oldClip.blur, nextClip.blur, 0.02)) {
    changes.push((nextClip.blur ?? 0) > 0 ? "+blur" : "-blur");
  }
  if (Boolean(oldClip.reverse) !== Boolean(nextClip.reverse)) {
    changes.push(nextClip.reverse ? "reverse" : "forward");
  }
  if (Boolean(oldClip.flip_h) !== Boolean(nextClip.flip_h)) {
    changes.push("mirror flip");
  }
  if (Boolean(oldClip.freeze_frame) !== Boolean(nextClip.freeze_frame)) {
    changes.push("freeze frame");
  }
  if ((oldClip.layout || "full") !== (nextClip.layout || "full") || oldClip.track !== nextClip.track) {
    changes.push(`layout: ${nextClip.layout || "full"}`);
  }
  if (!approxEq(oldClip.j_cut_sec, nextClip.j_cut_sec, 0.02)) {
    changes.push((nextClip.j_cut_sec ?? 0) > 0.02 ? `J-cut ${nextClip.j_cut_sec!.toFixed(2)}s` : "no J-cut");
  }
  if (!approxEq(oldClip.opacity ?? 1, nextClip.opacity ?? 1, 0.02)) {
    changes.push(`opacity ${Math.round((nextClip.opacity ?? 1) * 100)}%`);
  }
  if (!approxEq(oldClip.rotation_deg ?? 0, nextClip.rotation_deg ?? 0, 0.5)) {
    changes.push(`rotate ${Math.round(nextClip.rotation_deg ?? 0)}°`);
  }
  if ((oldClip.blend_mode ?? "normal") !== (nextClip.blend_mode ?? "normal")) {
    changes.push(`blend: ${nextClip.blend_mode ?? "normal"}`);
  }
  if (JSON.stringify(oldClip.crop ?? null) !== JSON.stringify(nextClip.crop ?? null)) {
    changes.push("crop");
  }
  if (JSON.stringify(oldClip.mask ?? null) !== JSON.stringify(nextClip.mask ?? null)) {
    changes.push(`mask: ${nextClip.mask?.shape ?? "none"}`);
  }
  if (JSON.stringify(oldClip.chroma_key ?? null) !== JSON.stringify(nextClip.chroma_key ?? null)) {
    changes.push(nextClip.chroma_key?.enabled ? "+chroma key" : "-chroma key");
  }
  if (JSON.stringify(oldClip.keyframes ?? null) !== JSON.stringify(nextClip.keyframes ?? null)) {
    changes.push("keyframes");
  }
  if (Boolean(oldClip.is_adjustment_layer) !== Boolean(nextClip.is_adjustment_layer)) {
    changes.push(nextClip.is_adjustment_layer ? "adjustment layer" : "standard clip");
  }
  if (JSON.stringify(oldClip.speed_ramp ?? null) !== JSON.stringify(nextClip.speed_ramp ?? null)) {
    changes.push(nextClip.speed_ramp ? `speed ramp (${nextClip.speed_ramp.preset ?? "custom"})` : "flat speed");
  }
  if (Boolean(oldClip.stabilize) !== Boolean(nextClip.stabilize)) {
    changes.push(nextClip.stabilize ? "+stabilize" : "-stabilize");
  }
  if (Boolean(oldClip.smooth_slowmo) !== Boolean(nextClip.smooth_slowmo)) {
    changes.push(nextClip.smooth_slowmo ? "+smooth slow-mo" : "-smooth slow-mo");
  }
  if ((oldClip.label || "") !== (nextClip.label || "")) {
    changes.push(`label: "${nextClip.label || ""}"`);
  }
  if (JSON.stringify(oldClip.alternatives ?? []) !== JSON.stringify(nextClip.alternatives ?? [])) {
    changes.push(`alternatives (${(nextClip.alternatives ?? []).length})`);
  }
  if (changes.length === 0 && !approxEq(oldClip.timeline_start, nextClip.timeline_start, 0.04)) {
    changes.push(`shift to ${nextClip.timeline_start.toFixed(1)}s`);
  }
  return changes;
}

function clipsEqual(a: VideoClip, b: VideoClip): boolean {
  return describeClipChanges(a, b).length === 0;
}

function overlaysEqual(a: OverlayClip, b: OverlayClip): boolean {
  return (
    a.kind === b.kind &&
    approxEq(a.timeline_start, b.timeline_start, 0.03) &&
    approxEq(a.duration, b.duration, 0.03) &&
    (a.text || "") === (b.text || "") &&
    (a.subtext || "") === (b.subtext || "") &&
    approxEq(a.x, b.x, 0.005) &&
    approxEq(a.y, b.y, 0.005) &&
    (a.font_size ?? 46) === (b.font_size ?? 46) &&
    (a.color || "#FFFFFF") === (b.color || "#FFFFFF") &&
    (a.bg_color || "") === (b.bg_color || "") &&
    (a.animation || "fade") === (b.animation || "fade") &&
    (a.accent_color || "") === (b.accent_color || "") &&
    approxEq(a.box_width ?? 0, b.box_width ?? 0, 0.005) &&
    approxEq(a.box_height ?? 0, b.box_height ?? 0, 0.005) &&
    (a.render_code || "") === (b.render_code || "") &&
    (a.template_id || "") === (b.template_id || "") &&
    JSON.stringify(a.template_props ?? null) === JSON.stringify(b.template_props ?? null)
  );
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
      const changes = describeClipChanges(oldClip, nextClip);
      const changeSummary = changes.slice(0, 3).join(", ");
      hunks.push({
        id: `hunk-${String(seq++).padStart(2, "0")}`,
        kind: "modify_clip",
        summary: `Update '${nextClip.label || nextClip.asset_id}' (${changeSummary})`,
        reason:
          oldClip.asset_id !== nextClip.asset_id
            ? `Swapped ${oldClip.asset_id} → ${nextClip.asset_id}`
            : `Updated ${changes.join(", ")}`,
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
    if (!oldOv || !overlaysEqual(oldOv, newOv)) {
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

  // Detect granular timeline-level canvas, look, track-state, and marker changes
  const fullRange = { start: 0, end: Math.max(1, timelineDuration(proposed)) };

  const widthChanged = base.width !== proposed.width;
  const heightChanged = base.height !== proposed.height;
  if (widthChanged || heightChanged) {
    const canvasStyle: NonNullable<DiffHunk["after_style"]> = {};
    if (widthChanged) canvasStyle.width = proposed.width;
    if (heightChanged) canvasStyle.height = proposed.height;
    hunks.push({
      id: `hunk-${String(seq++).padStart(2, "0")}`,
      kind: "modify_style",
      summary: `Canvas: ${proposed.width}×${proposed.height}`,
      reason: "Timeline aspect ratio / resolution update",
      time_range: fullRange,
      status: "pending",
      target_id: "style:canvas",
      after_style: canvasStyle,
    });
  }

  const lookStyle: NonNullable<DiffHunk["after_style"]> = {};
  const lookNotes: string[] = [];
  if ((base.color_look ?? "natural") !== (proposed.color_look ?? "natural")) {
    lookStyle.color_look = proposed.color_look;
    lookNotes.push(`Look: ${proposed.color_look ?? "natural"}`);
  }
  if ((base.lut_preset ?? "none") !== (proposed.lut_preset ?? "none")) {
    lookStyle.lut_preset = proposed.lut_preset;
    lookNotes.push(`LUT: ${proposed.lut_preset ?? "none"}`);
  }
  if ((base.lut_path ?? "") !== (proposed.lut_path ?? "")) {
    lookStyle.lut_path = proposed.lut_path ?? null;
    lookNotes.push(proposed.lut_path ? "Custom .cube LUT" : "Clear .cube LUT");
  }
  if (Boolean(base.letterbox) !== Boolean(proposed.letterbox)) {
    lookStyle.letterbox = Boolean(proposed.letterbox);
    lookNotes.push(`2.39:1=${proposed.letterbox ? "on" : "off"}`);
  }
  if (Boolean(base.vignette) !== Boolean(proposed.vignette)) {
    lookStyle.vignette = Boolean(proposed.vignette);
    lookNotes.push(`vignette=${proposed.vignette ? "on" : "off"}`);
  }
  if (Math.abs((base.film_grain ?? 0) - (proposed.film_grain ?? 0)) > 0.02) {
    lookStyle.film_grain = proposed.film_grain ?? 0;
    lookNotes.push(`grain=${(proposed.film_grain ?? 0).toFixed(2)}`);
  }
  if (Boolean(base.chapter_bar) !== Boolean(proposed.chapter_bar)) {
    lookStyle.chapter_bar = Boolean(proposed.chapter_bar);
    lookNotes.push(`chapter_bar=${proposed.chapter_bar ? "on" : "off"}`);
  }
  if (Boolean(base.sound_fx) !== Boolean(proposed.sound_fx)) {
    lookStyle.sound_fx = Boolean(proposed.sound_fx);
    lookNotes.push(`SFX=${proposed.sound_fx ? "on" : "off"}`);
  }
  if (Boolean(base.voice_enhance) !== Boolean(proposed.voice_enhance)) {
    lookStyle.voice_enhance = Boolean(proposed.voice_enhance);
    lookNotes.push(`voice_EQ=${proposed.voice_enhance ? "on" : "off"}`);
  }
  if (Object.keys(lookStyle).length > 0) {
    hunks.push({
      id: `hunk-${String(seq++).padStart(2, "0")}`,
      kind: "modify_style",
      summary: `Style: ${lookNotes.join(", ") || "Finishing update"}`,
      reason: "Timeline look / finishing update",
      time_range: fullRange,
      status: "pending",
      target_id: "style:look",
      after_style: lookStyle,
    });
  }

  const trackStatesChanged =
    JSON.stringify(base.track_states ?? {}) !== JSON.stringify(proposed.track_states ?? {});
  if (trackStatesChanged) {
    hunks.push({
      id: `hunk-${String(seq++).padStart(2, "0")}`,
      kind: "modify_style",
      summary: "Tracks: mute/lock state update",
      reason: "Timeline track state update",
      time_range: fullRange,
      status: "pending",
      target_id: "style:tracks",
      after_style: { track_states: proposed.track_states ?? {} },
    });
  }

  const markersChanged =
    JSON.stringify(base.markers ?? []) !== JSON.stringify(proposed.markers ?? []);
  if (markersChanged) {
    hunks.push({
      id: `hunk-${String(seq++).padStart(2, "0")}`,
      kind: "modify_style",
      summary: `Markers: ${(proposed.markers ?? []).length} marker${(proposed.markers ?? []).length === 1 ? "" : "s"}`,
      reason: "Timeline markers update",
      time_range: fullRange,
      status: "pending",
      target_id: "style:markers",
      after_style: { markers: proposed.markers ?? [] },
    });
  }

  return {
    id: diffId,
    prompt,
    base_branch: base.name,
    hunks,
  };
}

function resolveV1CollisionsPreservingGaps(videoClips: VideoClip[]): VideoClip[] {
  const v1 = videoClips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const other = videoClips
    .filter((c) => c.track !== 1)
    .sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start);

  let prevEnd = 0;
  const resolvedV1 = v1.map((c) => {
    const rawStart = Math.round(Math.max(0, c.timeline_start) * 100) / 100;
    const dur = Math.max(0.5, Math.round(c.duration * 100) / 100);
    const start = rawStart < prevEnd - 0.01 ? Math.round(prevEnd * 100) / 100 : rawStart;
    prevEnd = start + dur;
    if (start === c.timeline_start && dur === c.duration) return c;
    return { ...c, timeline_start: start, duration: dur };
  });

  return [...resolvedV1, ...other];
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

  const resolvedVideoClips = resolveV1CollisionsPreservingGaps(videoClips);
  overlays.sort((a, b) => a.timeline_start - b.timeline_start);
  audioClips.sort((a, b) => a.timeline_start - b.timeline_start);

  return {
    ...base,
    ...styleOverrides,
    video_clips: resolvedVideoClips,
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
  return {
    ...project,
    branches: {
      ...project.branches,
      [project.active_branch]: committed,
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

  // Never destructively truncate A1 voiceover, multi-clip BGM, or delete later overlays/subtitles
  // when V1 is temporarily shortened or repacked!
  return {
    ...tl,
    video_clips: [...packedV1, ...other],
  };
}

export function swapClipAlternative(tl: Timeline, clipId: string): Timeline {
  return {
    ...tl,
    video_clips: tl.video_clips.map((clip) => {
      if (clip.id !== clipId || !Array.isArray(clip.alternatives) || clip.alternatives.length === 0) return clip;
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
  dims?: { width: number; height: number },
  sourceTimeline?: Timeline
): Project {
  const cleanName = branchName.trim().replace(/\s+/g, "-").toLowerCase();
  const alreadyExists = Object.keys(project.branches).some(
    (k) => k.toLowerCase() === cleanName
  );
  if (!cleanName || alreadyExists) return project;
  const active = sourceTimeline ?? project.branches[project.active_branch];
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

/**
 * Returns ALL active upper-track video clips (V2, V3, ...) at `time`, sorted in ascending
 * track order so multi-track stacks and adjustment layers composite cleanly.
 */
export function findActiveOverlayClipsAt(tl: Timeline, time: number): VideoClip[] {
  return tl.video_clips
    .filter(
      (c) =>
        c.track >= 2 &&
        !tl.track_states?.[`V${c.track}`]?.muted &&
        time >= c.timeline_start &&
        time < c.timeline_start + c.duration
    )
    .sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start);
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
  const primaryAudio = tl.audio_clips.find((a) => a.track === 2) ?? tl.audio_clips[0];
  if (!primaryAudio) return tl;
  const audioAsset = assetById(assets, primaryAudio.asset_id);
  const rawBeats = audioAsset?.signals.beats ?? [];
  if (rawBeats.length < 2) return tl;

  const audioStart = primaryAudio.timeline_start;
  const audioEnd = primaryAudio.timeline_start + primaryAudio.duration;
  const beats = rawBeats
    .map((b) => audioStart + (b - primaryAudio.source_in))
    .filter((t) => t >= audioStart - 0.05 && t <= audioEnd + 0.05);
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
        const clipAsset = assetById(assets, clip.asset_id);
        const speed = Math.max(0.25, clip.speed || 1);
        const maxDur =
          clipAsset?.kind === "video" && clipAsset.duration_sec > 0.5 && !clip.freeze_frame
            ? Math.max(0.6, (clipAsset.duration_sec - clip.source_in) / speed)
            : Infinity;
        if (cand >= 1.0 && cand <= maxDur + 0.01 && Math.abs(cand - dur) <= snapTol) {
          dur = Math.round(Math.min(cand, maxDur) * 100) / 100;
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

  const existingIds = new Set(tl.video_clips.map((c) => c.id));
  const allocClipId = (baseId: string): string => {
    let suffix = 1;
    let cand = `${baseId}_s${suffix}`;
    while (existingIds.has(cand)) {
      suffix += 1;
      cand = `${baseId}_s${suffix}`;
    }
    existingIds.add(cand);
    return cand;
  };

  const nextV1: VideoClip[] = [];
  const keptMaps: Array<{ oldStart: number; oldEnd: number; newStart: number; newEnd: number }> = [];
  let removedSec = 0;
  let cutsCreated = 0;
  let punchToggle = false;
  let newCursor = 0;

  for (const clip of v1) {
    const asset = assetById(assets, clip.asset_id);
    const segs = asset?.signals.speech_segments ?? [];
    if (!asset || asset.kind !== "video" || segs.length === 0 || clip.freeze_frame) {
      const keptDur = Math.max(0.5, Math.round(clip.duration * 100) / 100);
      keptMaps.push({
        oldStart: clip.timeline_start,
        oldEnd: clip.timeline_start + clip.duration,
        newStart: newCursor,
        newEnd: newCursor + keptDur,
      });
      newCursor = Math.round((newCursor + keptDur) * 100) / 100;
      nextV1.push(clip);
      continue;
    }
    const speed = Math.max(0.25, clip.speed || 1);
    const winStart = clip.source_in;
    const rawWinEnd = clip.source_in + clip.duration * speed;
    const winEnd = asset.duration_sec > 0 ? Math.min(rawWinEnd, asset.duration_sec) : rawWinEnd;

    // Intersect speech segments with this clip's source window using generous natural phrase padding
    const rawHits = segs
      .map((s) => ({
        start: Math.max(winStart, s.start - 0.35),
        end: Math.min(winEnd, s.end + 0.45),
      }))
      .filter((s) => s.end - s.start >= 0.45)
      .sort((a, b) => a.start - b.start);

    if (rawHits.length === 0) {
      const keptDur = Math.max(0.5, Math.round(clip.duration * 100) / 100);
      keptMaps.push({
        oldStart: clip.timeline_start,
        oldEnd: clip.timeline_start + clip.duration,
        newStart: newCursor,
        newEnd: newCursor + keptDur,
      });
      newCursor = Math.round((newCursor + keptDur) * 100) / 100;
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

    const plannedDurs = merged.map((seg) => {
      const rawDur = (seg.end - seg.start) / speed;
      const maxAvail = Math.max(0.5, (winEnd - seg.start) / speed);
      return Math.round(Math.min(maxAvail, Math.max(1.1, rawDur)) * 100) / 100;
    });
    const keptTimelineDur = plannedDurs.reduce((s, d) => s + Math.max(0.5, d), 0);
    const saved = Math.max(0, clip.duration - keptTimelineDur);
    if (merged.length === 1 && saved < 0.4) {
      const keptDur = Math.max(0.5, Math.round(clip.duration * 100) / 100);
      keptMaps.push({
        oldStart: clip.timeline_start,
        oldEnd: clip.timeline_start + clip.duration,
        newStart: newCursor,
        newEnd: newCursor + keptDur,
      });
      newCursor = Math.round((newCursor + keptDur) * 100) / 100;
      nextV1.push(clip);
      continue;
    }

    removedSec += saved;
    cutsCreated += Math.max(0, merged.length - 1);
    for (let i = 0; i < merged.length; i++) {
      const seg = merged[i]!;
      const dur = plannedDurs[i]!;
      const packedDur = Math.max(0.5, dur);
      const oldSegStart = clip.timeline_start + (seg.start - clip.source_in) / speed;
      const oldSegEnd = Math.min(clip.timeline_start + clip.duration, oldSegStart + packedDur);
      keptMaps.push({
        oldStart: oldSegStart,
        oldEnd: Math.max(oldSegStart, oldSegEnd),
        newStart: newCursor,
        newEnd: newCursor + packedDur,
      });
      newCursor = Math.round((newCursor + packedDur) * 100) / 100;

      const punch = punchToggle ? 1.12 : 1.0;
      punchToggle = !punchToggle;
      nextV1.push({
        ...clip,
        id: i === 0 ? clip.id : allocClipId(clip.id),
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

  if (cutsCreated === 0 && removedSec <= 0.01) {
    return { timeline: tl, removedSec: 0, cutsCreated: 0 };
  }

  // Piecewise monotonic old->new V1 timeline mapper to keep overlays, V2 clips, detached audio & markers in sync
  const mapOldTimeToNew = (t: number): number => {
    if (keptMaps.length === 0) return t;
    if (t <= keptMaps[0]!.oldStart) return Math.round(keptMaps[0]!.newStart * 100) / 100;
    for (const m of keptMaps) {
      if (t >= m.oldStart && t <= m.oldEnd) {
        const span = m.oldEnd - m.oldStart;
        const frac = span > 0.001 ? (t - m.oldStart) / span : 0;
        return Math.round((m.newStart + frac * (m.newEnd - m.newStart)) * 100) / 100;
      }
      if (t < m.oldStart) {
        return Math.round(m.newStart * 100) / 100;
      }
    }
    const last = keptMaps[keptMaps.length - 1]!;
    return Math.round((last.newEnd + (t - last.oldEnd)) * 100) / 100;
  };

  const remappedOther: VideoClip[] = [];
  for (const c of other) {
    const newStart = mapOldTimeToNew(c.timeline_start);
    const newEnd = mapOldTimeToNew(c.timeline_start + c.duration);
    const newDur = Math.round((newEnd - newStart) * 100) / 100;
    if (newDur < 0.15) continue;
    const asset = assetById(assets, c.asset_id);
    const trimmedHead = Math.max(0, c.duration - newDur);
    // Advance source_in if clip started inside a cut silence gap
    const startedInCut = !keptMaps.some((m) => c.timeline_start >= m.oldStart - 0.02 && c.timeline_start <= m.oldEnd + 0.02);
    const nextSourceIn =
      startedInCut && asset?.kind === "video"
        ? Math.round((c.source_in + trimmedHead * (c.speed || 1)) * 100) / 100
        : c.source_in;
    remappedOther.push({
      ...c,
      timeline_start: newStart,
      duration: Math.max(0.5, newDur),
      source_in: nextSourceIn,
    });
  }

  const remappedOverlays: OverlayClip[] = [];
  for (const ov of tl.overlays) {
    const newStart = mapOldTimeToNew(ov.timeline_start);
    const newEnd = mapOldTimeToNew(ov.timeline_start + ov.duration);
    const newDur = Math.round((newEnd - newStart) * 100) / 100;
    if (newDur < 0.15) continue;
    remappedOverlays.push({
      ...ov,
      timeline_start: newStart,
      duration: Math.max(0.35, newDur),
    });
  }

  const remappedAudio: AudioClip[] = [];
  for (const au of tl.audio_clips) {
    const aAsset = assetById(assets, au.asset_id);
    const isDetachedOrSpeech = au.track >= 3 || aAsset?.kind === "video";
    if (!isDetachedOrSpeech) {
      remappedAudio.push(au);
      continue;
    }
    const newStart = mapOldTimeToNew(au.timeline_start);
    const newEnd = mapOldTimeToNew(au.timeline_start + au.duration);
    const newDur = Math.round((newEnd - newStart) * 100) / 100;
    if (newDur < 0.15) continue;
    remappedAudio.push({
      ...au,
      timeline_start: newStart,
      duration: newDur,
    });
  }

  const remappedMarkers = (tl.markers ?? []).map((mk) => ({
    ...mk,
    time: mapOldTimeToNew(mk.time),
  }));

  return {
    timeline: repackV1Timeline(
      {
        ...tl,
        voice_enhance: true,
        video_clips: [...nextV1, ...remappedOther],
        overlays: remappedOverlays,
        audio_clips: remappedAudio,
        markers: remappedMarkers,
      },
      true
    ),
    removedSec: Math.round(removedSec * 10) / 10,
    cutsCreated,
  };
}

/**
 * Detach embedded audio from a video clip onto the independent A1 track (iMovie / FCPX ⌥⌘B):
 * mutes the original VideoClip (volume = 0) and creates a synced AudioClip referencing the same source range.
 */
export function detachAudioFromClip(
  tl: Timeline,
  clipId: string,
  assets: MediaAsset[]
): { timeline: Timeline; audioClip: AudioClip } | null {
  const clip = tl.video_clips.find((c) => c.id === clipId);
  if (!clip) return null;
  const asset = assetById(assets, clip.asset_id);
  if (!asset || asset.kind !== "video" || !asset.has_audio) return null;

  const existingIds = new Set(tl.audio_clips.map((a) => a.id));
  let seq = 1;
  let audioId = `au-det-${clip.id}`;
  while (existingIds.has(audioId)) {
    seq += 1;
    audioId = `au-det-${clip.id}-${seq}`;
  }

  const startSec = Math.round(clip.timeline_start * 100) / 100;
  const durSec = Math.round(clip.duration * 100) / 100;
  const endSec = startSec + durSec;

  // Always route detached clip audio to the first non-overlapping A3+ lane so A1 VO stays
  // strictly dedicated to Voiceover/Narration (no accidental Voice EQ or BGM ducking!) and A2 stays Music.
  const overlapsTrack = (trackNum: number): boolean =>
    tl.audio_clips.some((a) => {
      if (a.track !== trackNum) return false;
      const aStart = a.timeline_start;
      const aEnd = a.timeline_start + a.duration;
      return aStart < endSec - 0.02 && aEnd > startSec + 0.02;
    });

  let targetTrack = 3;
  while (overlapsTrack(targetTrack)) {
    targetTrack += 1;
  }

  const audioClip: AudioClip = {
    id: audioId,
    asset_id: clip.asset_id,
    track: targetTrack,
    timeline_start: startSec,
    duration: durSec,
    source_in: Math.round(clip.source_in * 100) / 100,
    volume: clip.volume > 0.01 ? clip.volume : 1.0,
    fade_in: 0.05,
    fade_out: 0.05,
    duck_under_speech: false,
  };

  const nextVideoClips = tl.video_clips.map((c) =>
    c.id === clip.id ? { ...c, volume: 0 } : c
  );

  return {
    timeline: {
      ...tl,
      video_clips: nextVideoClips,
      audio_clips: [...tl.audio_clips, audioClip],
    },
    audioClip,
  };
}

export interface ResolvedAudioLanes {
  a1: AudioClip[];
  a2: AudioClip[];
  extra: Array<{ track: number; clips: AudioClip[] }>;
}

/**
 * Partition timeline audio clips into guaranteed non-overlapping visual/playback lanes:
 * - A1: voiceover/speech clips first; any overlapping clip (including legacy detached audio saved on track 1) spills to A3+.
 * - A2: primary soundtrack/BGM clips; any overlapping clip spills to A3+.
 * - A3+: explicit extra audio tracks and overflow clips, each packed so no two clips ever visually collide.
 */
export function resolveAudioTrackLanes(
  audioClips: AudioClip[],
  assets: MediaAsset[]
): ResolvedAudioLanes {
  const overlaps = (list: AudioClip[], start: number, end: number): boolean =>
    list.some((existing) => {
      const aStart = existing.timeline_start;
      const aEnd = existing.timeline_start + existing.duration;
      return aStart < end - 0.02 && aEnd > start + 0.02;
    });

  const isDetachedVideo = (clip: AudioClip): boolean => {
    const a = assetById(assets, clip.asset_id);
    return a?.kind === "video";
  };

  const a1: AudioClip[] = [];
  const a2: AudioClip[] = [];
  const extraByTrack = new Map<number, AudioClip[]>();

  const placeInExtra = (clip: AudioClip, preferredTrack: number) => {
    let t = Math.max(3, preferredTrack);
    const start = clip.timeline_start;
    const end = clip.timeline_start + clip.duration;
    while (overlaps(extraByTrack.get(t) ?? [], start, end)) {
      t += 1;
    }
    const list = extraByTrack.get(t) ?? [];
    list.push(clip);
    extraByTrack.set(t, list);
  };

  const track2 = audioClips
    .filter((a) => a.track === 2)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  for (const clip of track2) {
    if (!overlaps(a2, clip.timeline_start, clip.timeline_start + clip.duration)) {
      a2.push(clip);
    } else {
      placeInExtra(clip, 3);
    }
  }

  const track1 = audioClips
    .filter((a) => a.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  for (const clip of track1) {
    // Detached video audio never belongs on the A1 VO bus — always display on A3+ even for legacy saves
    if (isDetachedVideo(clip)) {
      placeInExtra(clip, 3);
    } else if (!overlaps(a1, clip.timeline_start, clip.timeline_start + clip.duration)) {
      a1.push(clip);
    } else {
      placeInExtra(clip, 3);
    }
  }

  const track3Plus = audioClips
    .filter((a) => a.track >= 3)
    .sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start);
  for (const clip of track3Plus) {
    placeInExtra(clip, clip.track);
  }

  a1.sort((a, b) => a.timeline_start - b.timeline_start);
  a2.sort((a, b) => a.timeline_start - b.timeline_start);
  const extra = Array.from(extraByTrack.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([track, clips]) => ({
      track,
      clips: clips.sort((a, b) => a.timeline_start - b.timeline_start),
    }));

  return { a1, a2, extra };
}

/**
 * Migrate legacy detached video AudioClips (previously saved on track 1) onto their
 * resolved A3+ track number so PreviewCanvas, TimelinePanel mute controls, and Rust
 * `render.rs` always agree on track routing & mute keys.
 */
export function normalizeProjectDetachedAudioTracks(project: Project): Project {
  let changed = false;
  const nextBranches: Record<string, Timeline> = {};
  for (const [bName, tl] of Object.entries(project.branches || {})) {
    if (!tl || !Array.isArray(tl.audio_clips) || tl.audio_clips.length === 0) {
      nextBranches[bName] = tl;
      continue;
    }
    const lanes = resolveAudioTrackLanes(tl.audio_clips, project.assets || []);
    const assignedTrackById = new Map<string, number>();
    for (const lane of lanes.extra) {
      for (const c of lane.clips) {
        assignedTrackById.set(c.id, lane.track);
      }
    }
    let tlChanged = false;
    const nextAudio = tl.audio_clips.map((c) => {
      const targetTrack = assignedTrackById.get(c.id);
      if (targetTrack !== undefined && targetTrack !== c.track) {
        tlChanged = true;
        return { ...c, track: targetTrack };
      }
      return c;
    });
    if (tlChanged) {
      changed = true;
      nextBranches[bName] = { ...tl, audio_clips: nextAudio };
    } else {
      nextBranches[bName] = tl;
    }
  }
  return changed ? { ...project, branches: nextBranches } : project;
}

/**
 * Delete one or more clips from a timeline.
 * - `ripple = true` (magnetic/ripple delete): removes clips and shifts downstream V1 clips
 *   left to close any V1 gap cleanly while leaving V2+ tracks untouched.
 * - `ripple = false` (lift delete): removes clips in place, preserving downstream timestamps
 *   for synced voiceover, music, and graphics.
 */
export function deleteClipsFromTimeline(
  tl: Timeline,
  clipIds: string[],
  ripple = true
): Timeline {
  if (clipIds.length === 0) return tl;
  const idSet = new Set(clipIds);
  const removedV1 = tl.video_clips
    .filter((c) => c.track === 1 && idSet.has(c.id))
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const remaining = tl.video_clips.filter((c) => !idSet.has(c.id));
  if (!ripple || removedV1.length === 0) {
    return { ...tl, video_clips: remaining };
  }

  // Ripple only surviving V1 clips downstream of each deleted V1 clip by that deleted clip's
  // duration, preserving upstream timing AND any pre-existing intentional Lift gaps!
  const remainingV1 = remaining
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start)
    .map((clip) => {
      let shift = 0;
      for (const del of removedV1) {
        if (clip.timeline_start >= del.timeline_start + del.duration - 0.02) {
          shift += Math.max(0, del.duration);
        }
      }
      if (shift <= 0) return clip;
      return {
        ...clip,
        timeline_start: Math.max(0, Math.round((clip.timeline_start - shift) * 1000) / 1000),
      };
    });
  const otherTracks = remaining.filter((c) => c.track !== 1);
  return {
    ...tl,
    video_clips: [...remainingV1, ...otherTracks],
  };
}
