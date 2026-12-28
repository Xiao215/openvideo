import { Trash2 } from "lucide-react";
import type { Timeline, VideoClip } from "@video-editor/shared";

export interface BatchClipBarProps {
  selectedClips: VideoClip[];
  timeline: Timeline | null;
  onUpdateClip: (clip: VideoClip) => void;
  onDeleteClip: (clipId: string) => void;
  onBatchUpdateClips?: (clipIds: string[], patch: Partial<VideoClip>) => void;
  onBatchDeleteClips?: (clipIds: string[]) => void;
  copiedAttrLabel?: string | null;
  onCopyClipAttributes?: (clip: VideoClip) => void;
  onPasteClipAttributes?: (clipIds: string[]) => void;
  onClearSelection: () => void;
}

export function BatchClipBar({
  selectedClips,
  timeline,
  onUpdateClip,
  onDeleteClip,
  onBatchUpdateClips,
  onBatchDeleteClips,
  copiedAttrLabel,
  onCopyClipAttributes,
  onPasteClipAttributes,
  onClearSelection,
}: BatchClipBarProps) {
  if (selectedClips.length < 2) return null;

  const unlockedClips = selectedClips.filter(
    (c) => !timeline?.track_states?.[`V${c.track}`]?.locked
  );
  const unlockedIds = unlockedClips.map((c) => c.id);

  const applyPatch = (patch: Partial<VideoClip>, toastMsg: string) => {
    if (unlockedIds.length === 0) return;
    if (onBatchUpdateClips) {
      onBatchUpdateClips(unlockedIds, patch);
    } else {
      for (const c of unlockedClips) {
        onUpdateClip({ ...c, ...patch });
      }
    }
    window.dispatchEvent(new CustomEvent("cutgraph:toast", { detail: toastMsg }));
  };

  return (
    <div className="inspector-bar batch-inspector-bar" data-testid="batch-clip-inspector-bar">
      <span style={{ fontWeight: 600, color: "var(--accent)" }}>
        {selectedClips.length} clips selected
      </span>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => applyPatch({ volume: 0 }, `Muted ${unlockedIds.length} clips`)}
      >
        Mute All
      </button>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => applyPatch({ volume: 1 }, `Unmuted ${unlockedIds.length} clips`)}
      >
        Unmute All
      </button>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          const allStabilized = unlockedClips.every((c) => Boolean(c.stabilize));
          applyPatch(
            { stabilize: !allStabilized },
            `${!allStabilized ? "Enabled" : "Disabled"} stabilization on ${unlockedIds.length} clips`
          );
        }}
      >
        Stabilize
      </button>
      {onCopyClipAttributes && selectedClips[0] && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => onCopyClipAttributes(selectedClips[0]!)}
          title="Copy color, LUT, opacity & stabilization from first selected clip (⌥⌘C)"
        >
          Copy Look
        </button>
      )}
      {onPasteClipAttributes && copiedAttrLabel && unlockedIds.length > 0 && (
        <button
          type="button"
          className="btn btn-sm"
          style={{ borderColor: "var(--accent)", color: "var(--accent)" }}
          onClick={() => onPasteClipAttributes(unlockedIds)}
          title={`Paste attributes from ${copiedAttrLabel} onto ${unlockedIds.length} clips (⌥⌘V)`}
          data-testid="batch-paste-look-btn"
        >
          Paste Look
        </button>
      )}
      <button
        type="button"
        className="btn btn-red btn-sm"
        onClick={() => {
          if (unlockedIds.length === 0) return;
          if (onBatchDeleteClips) {
            onBatchDeleteClips(unlockedIds);
          } else {
            for (const id of unlockedIds) onDeleteClip(id);
          }
          onClearSelection();
        }}
      >
        <Trash2 size={11} /> Delete ({selectedClips.length})
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={onClearSelection}
      >
        Clear
      </button>
    </div>
  );
}
