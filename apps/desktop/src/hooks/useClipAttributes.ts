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

/**
 * Standard NLE Copy / Paste Clip Attributes (`⌥⌘C` / `⌥⌘V`) hook:
 * Copies color grade (incl. LUT), opacity, blend mode, stabilization, blur/light-leak,
 * and clip gain from one clip and pastes cleanly onto one or many target clips.
 */
export function useClipAttributes() {
  const [copiedAttrs, setCopiedAttrs] = useState<CopiedClipAttributes | null>(null);

  const copyFromClip = useCallback((clip: VideoClip): CopiedClipAttributes => {
    const snapshot: CopiedClipAttributes = {
      sourceLabel: clip.label || clip.id,
      color: { ...clip.color },
      opacity: clip.opacity,
      blend_mode: clip.blend_mode,
      stabilize: clip.stabilize,
      blur: clip.blur,
      light_leak: clip.light_leak,
      volume: clip.volume,
    };
    setCopiedAttrs(snapshot);
    return snapshot;
  }, []);

  const applyToTimeline = useCallback(
    (timeline: Timeline, targetClipIds: string[]): { next: Timeline; count: number } | null => {
      if (!copiedAttrs || targetClipIds.length === 0) return null;
      const targetSet = new Set(targetClipIds);
      let count = 0;
      const nextClips = timeline.video_clips.map((c) => {
        if (!targetSet.has(c.id)) return c;
        count += 1;
        return {
          ...c,
          color: { ...copiedAttrs.color },
          opacity: copiedAttrs.opacity,
          blend_mode: copiedAttrs.blend_mode,
          stabilize: copiedAttrs.stabilize,
          blur: copiedAttrs.blur,
          light_leak: copiedAttrs.light_leak,
          volume: copiedAttrs.volume,
        };
      });
      if (count === 0) return null;
      return {
        next: { ...timeline, video_clips: nextClips },
        count,
      };
    },
    [copiedAttrs]
  );

  return {
    copiedAttrs,
    copyFromClip,
    applyToTimeline,
    clearCopiedAttrs: () => setCopiedAttrs(null),
  };
}
