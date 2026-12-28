import { useCallback, useState } from "react";
import type { Timeline, VideoClip } from "@video-editor/shared";

export interface CopiedClipAttributes {
  sourceLabel: string;
  color: VideoClip["color"];
  opacity?: number;
  blend_mode?: VideoClip["blend_mode"];
  stabilize?: boolean;
  blur?: number;
  light_leak?: boolean;
  volume: number;
}

export function extractClipAttributes(clip: VideoClip): CopiedClipAttributes {
  return {
    sourceLabel: clip.label || clip.id,
    color: { ...clip.color },
    opacity: clip.opacity,
    blend_mode: clip.blend_mode,
    stabilize: clip.stabilize,
    blur: clip.blur,
    light_leak: clip.light_leak,
    volume: clip.volume,
  };
}

export function applyClipAttributesToTimeline(
  timeline: Timeline,
  attrs: CopiedClipAttributes | null,
  targetClipIds: string[]
): { next: Timeline; count: number; skippedLocked: number } | null {
  if (!attrs || targetClipIds.length === 0) return null;
  const targetSet = new Set(targetClipIds);
  let count = 0;
  let skippedLocked = 0;
  const nextClips = timeline.video_clips.map((c) => {
    if (!targetSet.has(c.id)) return c;
    const trackKey = `V${c.track}`;
    if (timeline.track_states?.[trackKey]?.locked) {
      skippedLocked += 1;
      return c;
    }
    count += 1;
    return {
      ...c,
      color: { ...attrs.color },
      opacity: attrs.opacity,
      blend_mode: attrs.blend_mode,
      stabilize: attrs.stabilize,
      blur: attrs.blur,
      light_leak: attrs.light_leak,
      volume: attrs.volume,
    };
  });
  if (count === 0) return null;
  return {
    next: { ...timeline, video_clips: nextClips },
    count,
    skippedLocked,
  };
}

/**
 * Standard NLE Copy / Paste Clip Attributes (`⌥⌘C` / `⌥⌘V`) hook:
 * Copies color grade (incl. LUT), opacity, blend mode, stabilization, blur/light-leak,
 * and clip gain from one clip and pastes cleanly onto one or many target clips.
 */
export function useClipAttributes() {
  const [copiedAttrs, setCopiedAttrs] = useState<CopiedClipAttributes | null>(null);

  const copyFromClip = useCallback((clip: VideoClip): CopiedClipAttributes => {
    const snapshot = extractClipAttributes(clip);
    setCopiedAttrs(snapshot);
    return snapshot;
  }, []);

  const applyToTimeline = useCallback(
    (timeline: Timeline, targetClipIds: string[]) =>
      applyClipAttributesToTimeline(timeline, copiedAttrs, targetClipIds),
    [copiedAttrs]
  );

  const clearCopiedAttrs = useCallback(() => setCopiedAttrs(null), []);

  return {
    copiedAttrs,
    copyFromClip,
    applyToTimeline,
    clearCopiedAttrs,
  };
}
