import {
  findActiveOverlaysAt,
  timelineDuration,
  type AgentMessage,
  type Project,
  type Timeline,
} from "@video-editor/shared";
import { overlayZRank, renderOverlayOnCanvas } from "../scene3d/renderOverlayOnCanvas";

/**
 * Returns true when a project name is blank or still uses the default untitled placeholder.
 */
export function isUntitledProjectName(name?: string | null): boolean {
  const trimmed = (name || "").trim().toLowerCase();
  return !trimmed || trimmed === "untitled cut" || trimmed === "untitled";
}

/**
 * Returns true when a project is an untouched blank draft (no assets, no clips,
 * no overlays, no audio, no markers, no story plan/diff, no chat messages, and
 * still using the default "Untitled Cut" name).
 */
export function isProjectCompletelyEmpty(
  project: Project | null | undefined,
  messages?: readonly AgentMessage[]
): boolean {
  if (!project) return false;
  if (!isUntitledProjectName(project.name)) return false;
  if ((project.assets?.length ?? 0) > 0) return false;
  if (project.story_plan) return false;
  if (project.pending_diff && (project.pending_diff.hunks?.length ?? 0) > 0) return false;
  if (messages && messages.length > 0) return false;
  const branches = Object.values(project.branches || {});
  for (const tl of branches) {
    if (!tl) continue;
    if ((tl.video_clips?.length ?? 0) > 0) return false;
    if ((tl.audio_clips?.length ?? 0) > 0) return false;
    if ((tl.overlays?.length ?? 0) > 0) return false;
    if ((tl.markers?.length ?? 0) > 0) return false;
  }
  return true;
}

function isCanvasMostlyBlack(canvas: HTMLCanvasElement): boolean {
  try {
    const probe = document.createElement("canvas");
    probe.width = 24;
    probe.height = 14;
    const pctx = probe.getContext("2d");
    if (!pctx) return false;
    pctx.drawImage(canvas, 0, 0, probe.width, probe.height);
    const data = pctx.getImageData(0, 0, probe.width, probe.height).data;
    let maxLum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum > maxLum) maxLum = lum;
    }
    return maxLum < 18;
  } catch {
    return false;
  }
}

/**
 * Renders an offscreen JPEG poster (max 480px edge, exact timeline aspect ratio)
 * for an overlay/motion-graphics timeline without mounting PreviewCanvas.
 */
export function renderTimelinePosterDataUrl(timeline: Timeline): string | null {
  if (typeof document === "undefined") return null;
  if (!timeline || (timeline.overlays?.length ?? 0) === 0) return null;

  const tlW = Math.max(16, Number(timeline.width) || 1920);
  const tlH = Math.max(16, Number(timeline.height) || 1080);
  const maxEdge = 480;
  const scale = Math.min(1, maxEdge / Math.max(tlW, tlH));
  const outW = Math.max(2, Math.round(tlW * scale));
  const outH = Math.max(2, Math.round(tlH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const dur = Math.max(0.1, timelineDuration(timeline));
  const sortedOverlays = [...timeline.overlays].sort(
    (a, b) => (a.timeline_start ?? 0) - (b.timeline_start ?? 0)
  );
  const candidates: number[] = [];
  if (sortedOverlays.length > 0) {
    const ov0 = sortedOverlays[0]!;
    candidates.push(
      Math.max(0, ov0.timeline_start + Math.min(1.3, Math.max(0.3, ov0.duration * 0.45)))
    );
  }
  candidates.push(Math.min(Math.max(1.6, dur * 0.22), Math.max(0.1, dur - 0.25)));
  candidates.push(Math.min(Math.max(0.6, dur * 0.48), Math.max(0.1, dur - 0.2)));
  candidates.push(Math.min(Math.max(0.3, dur * 0.72), Math.max(0.1, dur - 0.15)));

  for (const t of candidates) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#080a0f";
    ctx.fillRect(0, 0, outW, outH);
    const active = findActiveOverlaysAt(timeline, t).sort(
      (a, b) => overlayZRank(a) - overlayZRank(b)
    );
    for (const ov of active) {
      const elapsed = Math.max(0, t - (ov.timeline_start || 0));
      try {
        renderOverlayOnCanvas(ctx, ov, outW, outH, elapsed, t);
      } catch {
        // skip single overlay error during offscreen thumbnail capture
      }
    }
    ctx.restore();

    try {
      if (!isCanvasMostlyBlack(canvas)) {
        return canvas.toDataURL("image/jpeg", 0.82);
      }
    } catch {
      // try next timestamp
    }
  }
  return null;
}
