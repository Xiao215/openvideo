import type { AgentMessage, MediaAsset, Timeline } from "@video-editor/shared";

export interface FollowUpSuggestion {
  text: string;
  hintLabel?: string;
}

export interface ComputeFollowUpInput {
  messages: AgentMessage[];
  timeline: Timeline | null;
  assets: MediaAsset[];
  busy: boolean;
  dismissedForMsgId?: string | null;
}

function isSubtitleLike(ov: Timeline["overlays"][number]): boolean {
  if (ov.kind === "subtitle") return true;
  if (ov.kind === "custom_canvas" && /fx\.(?:wordCaption|subtitleBar)\s*\(/.test(ov.render_code ?? "")) {
    return true;
  }
  return false;
}

/**
 * Claude Code–style high-signal composer follow-up suggestion.
 * Intentionally conservative: returns `null` on normal Q&A, idle sessions, or already-clean turns
 * so the composer never feels spammy or pushy.
 */
export function computeFollowUpSuggestion(input: ComputeFollowUpInput): FollowUpSuggestion | null {
  const { messages, timeline, assets, busy, dismissedForMsgId } = input;
  if (busy || !timeline || messages.length === 0) return null;

  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return null;
  if (dismissedForMsgId && last.id === dismissedForMsgId) return null;

  // Never compete with active interactive cards (clarify questions, direction proposals, resource picker)
  if (
    (last.clarify && last.clarify.length > 0) ||
    last.proposal ||
    last.resource_picker
  ) {
    return null;
  }

  const v1Clips = timeline.video_clips.filter((c) => c.track === 1 && !c.is_adjustment_layer);
  const nonSubOverlays = timeline.overlays.filter((o) => !isSubtitleLike(o));
  const hasVisualContent = v1Clips.length > 0 || nonSubOverlays.length > 0;

  // 1. Visual review ran and surfaced actionable issues -> suggest fixing them
  if (
    last.visual_review &&
    last.visual_review.verdict !== "ship" &&
    last.visual_review.issues.length > 0
  ) {
    return {
      text: "Fix the visual review issues",
      hintLabel: "Fix issues",
    };
  }

  // 2. Assistant just made a visual edit where auto-review did NOT run -> suggest /review
  if (last.edited_visual && !last.visual_review && hasVisualContent) {
    return {
      text: "/review",
      hintLabel: "Visual review",
    };
  }

  // 3. Fresh / major visual edit already reviewed: only suggest obvious missing finishing layer
  if (last.edited_visual && last.visual_review && hasVisualContent) {
    const assetMap = new Map(assets.map((a) => [a.id, a]));
    const hasSpeechInTimeline = v1Clips.some((c) => {
      const a = assetMap.get(c.asset_id);
      return Boolean(
        (a?.signals.speech_segments && a.signals.speech_segments.length > 0) ||
          (a?.signals.transcript && a.signals.transcript.trim().length > 0)
      );
    });
    const hasSubtitles = timeline.overlays.some((o) => isSubtitleLike(o));
    if (hasSpeechInTimeline && !hasSubtitles) {
      return {
        text: "/captions",
        hintLabel: "Auto-captions",
      };
    }

    const totalVisualItems = v1Clips.length + nonSubOverlays.length;
    const hasAnyAudio =
      timeline.audio_clips.length > 0 ||
      v1Clips.some((c) => {
        const a = assetMap.get(c.asset_id);
        return Boolean(a?.has_audio && c.volume > 0.05);
      });
    if (totalVisualItems >= 2 && !hasAnyAudio) {
      return {
        text: "Add background music that matches the pacing",
        hintLabel: "Soundtrack",
      };
    }
  }

  return null;
}
