import {
  findActiveClipAt,
  findActiveOverlayClipsAt,
  findActiveOverlaysAt,
} from "./diffUtils";
import type { AudioClip, OverlayClip, ReviewNote, Timeline, VideoClip } from "./types";

export interface CreateReviewNoteInput {
  id?: string;
  time: number;
  x: number;
  y: number;
  box_width?: number;
  box_height?: number;
  note: string;
  resolved?: boolean;
  created_at?: number;
}

export interface UpdateReviewNotePatch {
  time?: number;
  x?: number;
  y?: number;
  box_width?: number;
  box_height?: number;
  note?: string;
  resolved?: boolean;
}

export interface BuildBatchReviewPromptOptions {
  /** Include resolved notes as context (default false — only unresolved notes are sent). */
  includeResolved?: boolean;
  /** Optional extra user instruction appended before the note list. */
  userDirective?: string;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function sanitizeOptionalBoxDim(v: number | undefined): number | undefined {
  if (v === undefined || !Number.isFinite(v) || v <= 0) return undefined;
  return round3(clamp(v, 0.01, 1));
}

function allocateNoteId(existing: ReviewNote[]): string {
  const used = new Set(existing.map((n) => n.id));
  let seq = existing.length + 1;
  let candidate = `rn${String(seq).padStart(2, "0")}`;
  while (used.has(candidate)) {
    seq += 1;
    candidate = `rn${String(seq).padStart(2, "0")}`;
  }
  return candidate;
}

function sortReviewNotes(notes: ReviewNote[]): ReviewNote[] {
  return [...notes].sort(
    (a, b) =>
      a.time - b.time ||
      a.created_at - b.created_at ||
      a.id.localeCompare(b.id)
  );
}

/**
 * Creates a sanitized, finite-guarded `ReviewNote` pinned to a timeline timestamp and normalized canvas point/box.
 */
export function createReviewNote(
  input: CreateReviewNoteInput,
  existing: ReviewNote[] = []
): ReviewNote {
  const id =
    typeof input.id === "string" && input.id.trim().length > 0
      ? input.id.trim()
      : allocateNoteId(existing);
  const time = round3(Math.max(0, Number.isFinite(input.time) ? input.time : 0));
  const x = round3(clamp(Number.isFinite(input.x) ? input.x : 0.5, 0, 1));
  const y = round3(clamp(Number.isFinite(input.y) ? input.y : 0.5, 0, 1));
  const box_width = sanitizeOptionalBoxDim(input.box_width);
  const box_height = sanitizeOptionalBoxDim(input.box_height);
  const created_at =
    typeof input.created_at === "number" && Number.isFinite(input.created_at)
      ? Math.round(input.created_at)
      : Date.now();

  return {
    id,
    time,
    x,
    y,
    ...(box_width !== undefined ? { box_width } : {}),
    ...(box_height !== undefined ? { box_height } : {}),
    note: typeof input.note === "string" ? input.note.trim() : "",
    resolved: Boolean(input.resolved),
    created_at,
  };
}

/**
 * Returns a new sorted list with the created review note added (does not mutate input).
 */
export function addReviewNote(
  notes: ReviewNote[],
  input: CreateReviewNoteInput
): ReviewNote[] {
  const created = createReviewNote(input, notes);
  return sortReviewNotes([...notes, created]);
}

/**
 * Returns a new sorted list with the matching review note updated (does not mutate input).
 */
export function updateReviewNote(
  notes: ReviewNote[],
  id: string,
  patch: UpdateReviewNotePatch
): ReviewNote[] {
  let changed = false;
  const next = notes.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    const updated: ReviewNote = {
      ...item,
      ...(patch.time !== undefined && Number.isFinite(patch.time)
        ? { time: round3(Math.max(0, patch.time)) }
        : {}),
      ...(patch.x !== undefined && Number.isFinite(patch.x)
        ? { x: round3(clamp(patch.x, 0, 1)) }
        : {}),
      ...(patch.y !== undefined && Number.isFinite(patch.y)
        ? { y: round3(clamp(patch.y, 0, 1)) }
        : {}),
      ...(patch.note !== undefined ? { note: patch.note.trim() } : {}),
      ...(patch.resolved !== undefined ? { resolved: Boolean(patch.resolved) } : {}),
    };
    if (patch.box_width !== undefined) {
      const bw = sanitizeOptionalBoxDim(patch.box_width);
      if (bw !== undefined) updated.box_width = bw;
      else delete updated.box_width;
    }
    if (patch.box_height !== undefined) {
      const bh = sanitizeOptionalBoxDim(patch.box_height);
      if (bh !== undefined) updated.box_height = bh;
      else delete updated.box_height;
    }
    return updated;
  });
  return changed ? sortReviewNotes(next) : [...notes];
}

/**
 * Returns a new list with the specified review note removed.
 */
export function removeReviewNote(notes: ReviewNote[], id: string): ReviewNote[] {
  return notes.filter((n) => n.id !== id);
}

/**
 * Marks a single review note as resolved (or reopened when `resolved = false`).
 */
export function setReviewNoteResolved(
  notes: ReviewNote[],
  id: string,
  resolved = true
): ReviewNote[] {
  return updateReviewNote(notes, id, { resolved });
}

/**
 * Marks all review notes resolved (or unresolved).
 */
export function resolveAllReviewNotes(
  notes: ReviewNote[],
  resolved = true
): ReviewNote[] {
  return notes.map((n) => ({ ...n, resolved }));
}

/**
 * Formats a normalized canvas coordinate (and optional bounding box) into a concise human-readable region descriptor.
 */
export function describeCanvasRegion(
  x: number,
  y: number,
  boxWidth?: number,
  boxHeight?: number
): string {
  const cx = clamp(Number.isFinite(x) ? x : 0.5, 0, 1);
  const cy = clamp(Number.isFinite(y) ? y : 0.5, 0, 1);

  const vZone = cy < 0.33 ? "top" : cy > 0.67 ? "bottom" : "middle";
  const hZone = cx < 0.33 ? "left" : cx > 0.67 ? "right" : "center";
  const zone = vZone === "middle" && hZone === "center" ? "center" : `${vZone}-${hZone}`;

  const bw = sanitizeOptionalBoxDim(boxWidth);
  const bh = sanitizeOptionalBoxDim(boxHeight);
  const boxPart =
    bw !== undefined && bh !== undefined
      ? `, box=${round2(bw).toFixed(2)}x${round2(bh).toFixed(2)}`
      : "";

  return `${zone} (x=${round2(cx).toFixed(2)}, y=${round2(cy).toFixed(2)}${boxPart})`;
}

function formatReviewTime(timeSec: number): string {
  const safe = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${secs < 10 ? "0" : ""}${secs.toFixed(1)}`;
}

function findOverlappingElementsAt(
  timeline: Timeline,
  time: number
): {
  v1Clip: VideoClip | null;
  upperClips: VideoClip[];
  overlays: OverlayClip[];
  audioClips: AudioClip[];
} {
  const t = Math.max(0, Number.isFinite(time) ? time : 0);
  const eps = 0.05;

  let v1Clip = findActiveClipAt(timeline, t, 1);
  if (!v1Clip) {
    v1Clip =
      timeline.video_clips.find(
        (c) =>
          c.track === 1 &&
          t >= c.timeline_start - eps &&
          t <= c.timeline_start + c.duration + eps
      ) ?? null;
  }

  let upperClips = findActiveOverlayClipsAt(timeline, t);
  if (upperClips.length === 0) {
    upperClips = timeline.video_clips
      .filter(
        (c) =>
          c.track >= 2 &&
          !timeline.track_states?.[`V${c.track}`]?.muted &&
          t >= c.timeline_start &&
          t <= c.timeline_start + c.duration + eps
      )
      .sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start);
  }

  let overlays = findActiveOverlaysAt(timeline, t);
  if (overlays.length === 0) {
    overlays = timeline.overlays.filter(
      (o) => t >= o.timeline_start && t <= o.timeline_start + o.duration + eps
    );
  }

  const audioClips = timeline.audio_clips
    .filter(
      (a) =>
        t >= a.timeline_start &&
        t <= a.timeline_start + a.duration + eps
    )
    .sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start);

  return { v1Clip, upperClips, overlays, audioClips };
}

/**
 * Formats a batch of timeline-pinned `ReviewNote` items into a concise, deterministic,
 * timeline-grounded Director prompt so the Director can resolve them in one coherent `TimelineDiff`.
 */
export function buildBatchReviewPrompt(
  notes: ReviewNote[],
  timeline: Timeline,
  opts?: BuildBatchReviewPromptOptions
): string {
  const includeResolved = Boolean(opts?.includeResolved);
  const activeNotes = sortReviewNotes(
    notes.filter((n) => {
      if (!n || typeof n.note !== "string" || n.note.trim().length === 0) return false;
      if (!includeResolved && n.resolved) return false;
      return true;
    })
  );

  if (activeNotes.length === 0) return "";

  const lines: string[] = [];
  lines.push(
    `Apply the following ${activeNotes.length} pinned review ${activeNotes.length === 1 ? "note" : "notes"} on timeline "${timeline.name}" (${timeline.width}x${timeline.height}) in a single coherent batch TimelineDiff:`
  );

  if (opts?.userDirective && opts.userDirective.trim().length > 0) {
    lines.push(`Additional user context: ${opts.userDirective.trim()}`);
  }

  activeNotes.forEach((note, idx) => {
    const { v1Clip, upperClips, overlays, audioClips } = findOverlappingElementsAt(
      timeline,
      note.time
    );

    const targets: string[] = [];
    if (v1Clip) {
      const labelPart = v1Clip.label ? ` "${v1Clip.label}"` : "";
      targets.push(`V1 clip ${v1Clip.id}${labelPart} [${round2(v1Clip.timeline_start)}s-${round2(v1Clip.timeline_start + v1Clip.duration)}s]`);
    }
    for (const uc of upperClips) {
      const labelPart = uc.label ? ` "${uc.label}"` : "";
      targets.push(`V${uc.track} clip ${uc.id}${labelPart}`);
    }
    for (const ov of overlays) {
      const snippet = ov.text ? ` "${ov.text.slice(0, 36)}"` : "";
      targets.push(`overlay ${ov.id} (${ov.kind}${snippet})`);
    }
    for (const ac of audioClips) {
      targets.push(`A${ac.track} audio ${ac.id}`);
    }

    const groundedTargets = targets.length > 0 ? targets.join("; ") : "no active clips/overlays at timestamp";
    const statusTag = note.resolved ? " [resolved]" : "";
    lines.push(
      `${idx + 1}. [${note.id}${statusTag}] @ ${formatReviewTime(note.time)} (${round2(note.time)}s) | region: ${describeCanvasRegion(note.x, note.y, note.box_width, note.box_height)} | active: ${groundedTargets}\n   Note: ${note.note.trim()}`
    );
  });

  lines.push(
    "Requirements: address every listed note precisely at its referenced timestamp/region/IDs, keep unrelated clips and overlays untouched, and produce one clean batch diff."
  );

  return lines.join("\n");
}
