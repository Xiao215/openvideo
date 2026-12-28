import {
  Copy,
  Scissors,
  Sparkles,
  Trash2,
  Unlink,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  assetById,
  type AudioClip,
  type MediaAsset,
  type OverlayClip,
  type VideoClip,
} from "@video-editor/shared";

export type TimelineCtxMenuState =
  | { kind: "clip"; clip: VideoClip; x: number; y: number }
  | { kind: "overlay"; ov: OverlayClip; x: number; y: number }
  | { kind: "audio"; audio: AudioClip; x: number; y: number };

export interface TimelineContextMenuProps {
  ctxMenu: TimelineCtxMenuState;
  assets: MediaAsset[];
  v1: VideoClip[];
  guardTrackLock: (trackKey: string) => boolean;
  onClose: () => void;
  onSplitAtPlayhead: () => void;
  onDuplicateClip: (clipId: string) => void;
  onDetachAudio?: (clipId: string) => void;
  onSetClipVolume: (clipId: string, volume: number) => void;
  onDeleteClip: (clipId: string) => void;
  onSelectClip: (clipId: string | null) => void;
  onDuplicateOverlay?: (overlayId: string) => void;
  onDeleteOverlay: (overlayId: string) => void;
  onClearOverlaySelection: () => void;
  onUpdateAudio: (audio: AudioClip) => void;
  onDeleteAudio: (audioId: string) => void;
  onClearAudioSelection: () => void;
}

export function TimelineContextMenu({
  ctxMenu,
  assets,
  v1,
  guardTrackLock,
  onClose,
  onSplitAtPlayhead,
  onDuplicateClip,
  onDetachAudio,
  onSetClipVolume,
  onDeleteClip,
  onSelectClip,
  onDuplicateOverlay,
  onDeleteOverlay,
  onClearOverlaySelection,
  onUpdateAudio,
  onDeleteAudio,
  onClearAudioSelection,
}: TimelineContextMenuProps) {
  return (
    <div
      className="clip-context-menu"
      style={{
        left: Math.min(
          typeof window !== "undefined" ? window.innerWidth - 210 : ctxMenu.x,
          Math.max(8, ctxMenu.x)
        ),
        top: Math.min(
          typeof window !== "undefined" ? window.innerHeight - 190 : ctxMenu.y,
          Math.max(8, ctxMenu.y - 12)
        ),
      }}
      onMouseDown={(e) => e.stopPropagation()}
      data-testid="timeline-context-menu"
    >
      {ctxMenu.kind === "clip" ? (
        <>
          <button
            type="button"
            className="clip-context-item"
            onClick={() => {
              const tKey = `V${ctxMenu.clip.track}`;
              if (guardTrackLock(tKey)) {
                onClose();
                return;
              }
              onSplitAtPlayhead();
              onClose();
            }}
          >
            <Scissors size={12} />
            <span>Split at Playhead</span>
            <kbd>⌘B</kbd>
          </button>
          <button
            type="button"
            className="clip-context-item"
            onClick={() => {
              const tKey = `V${ctxMenu.clip.track}`;
              if (guardTrackLock(tKey)) {
                onClose();
                return;
              }
              onDuplicateClip(ctxMenu.clip.id);
              onClose();
            }}
          >
            <Copy size={12} />
            <span>Duplicate Clip</span>
            <kbd>⌘D</kbd>
          </button>
          {onDetachAudio &&
            assetById(assets, ctxMenu.clip.asset_id)?.kind === "video" &&
            assetById(assets, ctxMenu.clip.asset_id)?.has_audio && (
              <button
                type="button"
                className="clip-context-item"
                onClick={() => {
                  const tKey = `V${ctxMenu.clip.track}`;
                  if (guardTrackLock(tKey)) {
                    onClose();
                    return;
                  }
                  onDetachAudio(ctxMenu.clip.id);
                  onClose();
                }}
              >
                <Unlink size={12} />
                <span>Detach Audio</span>
                <kbd>⌥⌘B</kbd>
              </button>
            )}
          <button
            type="button"
            className="clip-context-item"
            onClick={() => {
              const tKey = `V${ctxMenu.clip.track}`;
              if (guardTrackLock(tKey)) {
                onClose();
                return;
              }
              onSetClipVolume(ctxMenu.clip.id, ctxMenu.clip.volume > 0.05 ? 0 : 0.85);
              onClose();
            }}
          >
            {ctxMenu.clip.volume > 0.05 ? <VolumeX size={12} /> : <Volume2 size={12} />}
            <span>{ctxMenu.clip.volume > 0.05 ? "Mute Clip" : "Unmute Clip"}</span>
            <kbd>M</kbd>
          </button>
          <button
            type="button"
            className="clip-context-item"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent("openvideo:focus-composer", {
                  detail: { mention: `@${ctxMenu.clip.id}` },
                })
              );
              onClose();
            }}
          >
            <Sparkles size={12} />
            <span>Edit in Video Agent</span>
            <kbd>⌘K</kbd>
          </button>
          <div className="add-context-divider" />
          <button
            type="button"
            className="clip-context-item danger"
            onClick={() => {
              const tKey = `V${ctxMenu.clip.track}`;
              if (guardTrackLock(tKey)) {
                onClose();
                return;
              }
              onDeleteClip(ctxMenu.clip.id);
              onSelectClip(null);
              onClose();
            }}
          >
            <Trash2 size={12} />
            <span>Delete Clip</span>
            <kbd>⌫</kbd>
          </button>
        </>
      ) : ctxMenu.kind === "overlay" ? (
        <>
          {onDuplicateOverlay && (
            <button
              type="button"
              className="clip-context-item"
              onClick={() => {
                onDuplicateOverlay(ctxMenu.ov.id);
                onClose();
              }}
            >
              <Copy size={12} />
              <span>Duplicate Graphic</span>
              <kbd>⌘D</kbd>
            </button>
          )}
          <button
            type="button"
            className="clip-context-item"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent("openvideo:focus-composer", {
                  detail: { mention: `@${ctxMenu.ov.id}` },
                })
              );
              onClose();
            }}
          >
            <Sparkles size={12} />
            <span>Edit Graphic in Agent</span>
            <kbd>⌘K</kbd>
          </button>
          <div className="add-context-divider" />
          <button
            type="button"
            className="clip-context-item danger"
            onClick={() => {
              onDeleteOverlay(ctxMenu.ov.id);
              onClearOverlaySelection();
              onClose();
            }}
          >
            <Trash2 size={12} />
            <span>Delete Graphic</span>
            <kbd>⌫</kbd>
          </button>
        </>
      ) : (
        <>
          {ctxMenu.audio.track >= 2 && (
            <button
              type="button"
              className="clip-context-item"
              onClick={() => {
                const aKey = `A${ctxMenu.audio.track}`;
                if (guardTrackLock(aKey)) {
                  onClose();
                  return;
                }
                onUpdateAudio({
                  ...ctxMenu.audio,
                  duck_under_speech: !ctxMenu.audio.duck_under_speech,
                });
                onClose();
              }}
            >
              <Volume2 size={12} />
              <span>
                {ctxMenu.audio.duck_under_speech
                  ? "Don't Lower for Voice"
                  : "Lower Volume for Voice"}
              </span>
            </button>
          )}
          <button
            type="button"
            className="clip-context-item"
            onClick={() => {
              const aKey = `A${ctxMenu.audio.track}`;
              if (guardTrackLock(aKey)) {
                onClose();
                return;
              }
              const v1End = v1.reduce((m, c) => Math.max(m, c.timeline_start + c.duration), 10);
              const targetAsset = assetById(assets, ctxMenu.audio.asset_id);
              const maxA =
                targetAsset && targetAsset.duration_sec > 0
                  ? Math.max(1, targetAsset.duration_sec - ctxMenu.audio.source_in)
                  : v1End;
              onUpdateAudio({
                ...ctxMenu.audio,
                duration: Math.round(Math.min(v1End, maxA) * 10) / 10,
              });
              onClose();
            }}
          >
            <Scissors size={12} />
            <span>Match Video Length</span>
          </button>
          <div className="add-context-divider" />
          <button
            type="button"
            className="clip-context-item danger"
            onClick={() => {
              const aKey = `A${ctxMenu.audio.track}`;
              if (guardTrackLock(aKey)) {
                onClose();
                return;
              }
              onDeleteAudio(ctxMenu.audio.id);
              onClearAudioSelection();
              onClose();
            }}
          >
            <Trash2 size={12} />
            <span>
              {ctxMenu.audio.track === 1
                ? "Remove Voiceover"
                : ctxMenu.audio.track >= 3
                ? "Remove Audio Clip"
                : "Remove Soundtrack"}
            </span>
            <kbd>⌫</kbd>
          </button>
        </>
      )}
    </div>
  );
}
