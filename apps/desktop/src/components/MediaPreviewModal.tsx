import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Film, Image as ImageIcon, Plus, Sparkles, Star, X } from "lucide-react";
import type { MediaAsset } from "@video-editor/shared";
import { mediaUrl } from "../api/studioApi";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

interface MediaPreviewModalProps {
  asset: MediaAsset;
  title?: string;
  subtitle?: string;
  onClose: () => void;
  onAddSubclipToTimeline?: (asset: MediaAsset, startSec: number, durationSec: number) => void;
  testId?: string;
}

function fmtMomentSec(s: number): string {
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}` : `${rem.toFixed(1)}s`;
}

export function MediaPreviewModal({
  asset,
  title,
  subtitle,
  onClose,
  onAddSubclipToTimeline,
  testId = "media-preview-modal",
}: MediaPreviewModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [activeMomentIdx, setActiveMomentIdx] = useState<number | null>(null);
  useModalFocusTrap(true, dialogRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const displayTitle = title || asset.filename;
  const aspectRatio =
    asset.width > 0 && asset.height > 0
      ? Math.max(0.5, Math.min(2.4, asset.width / asset.height))
      : 16 / 9;

  const sig = asset.signals;
  const subclips = sig.recommended_subclips ?? [];
  const hasDailies = Boolean(
    sig.usability ||
      sig.editorial_role ||
      sig.shot_scale ||
      sig.camera_motion ||
      typeof sig.camera_stability === "number" ||
      subclips.length > 0
  );

  const seekToMoment = (idx: number, startSec: number) => {
    setActiveMomentIdx(idx);
    const v = videoRef.current;
    if (v) {
      v.currentTime = Math.max(0, startSec);
      void v.play().catch(() => {});
    }
  };

  const footerText =
    subtitle ||
    (asset.attribution
      ? `Source: ${[asset.attribution.creator, asset.attribution.source, asset.attribution.license]
          .filter(Boolean)
          .join(" · ")}`
      : sig.visual_caption || "");

  return createPortal(
    <div
      className="media-preview-backdrop"
      data-testid={testId}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="media-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${displayTitle}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="media-preview-header">
          <div className="media-preview-title-wrap">
            {asset.kind === "video" ? (
              <Film size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
            ) : (
              <ImageIcon size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
            )}
            <span className="media-preview-name" title={displayTitle}>
              {displayTitle}
            </span>
            <span className="media-preview-meta">
              {asset.width > 0 && asset.height > 0 ? `${asset.width}×${asset.height}` : ""}
              {asset.kind === "video" && asset.duration_sec > 0
                ? `${asset.width > 0 ? " · " : ""}${asset.duration_sec.toFixed(1)}s`
                : ""}
            </span>
          </div>
          <button
            type="button"
            data-autofocus
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Close preview"
            data-testid="media-preview-close-btn"
          >
            <X size={14} />
          </button>
        </div>

        <div
          className="media-preview-body"
          style={{ aspectRatio: String(aspectRatio) }}
        >
          {asset.kind === "video" ? (
            <video
              ref={videoRef}
              key={asset.id}
              src={mediaUrl(asset.proxy_path || asset.path)}
              poster={asset.thumb_path ? mediaUrl(asset.thumb_path) : undefined}
              controls
              autoPlay
              playsInline
              preload="auto"
              className="media-preview-video"
            />
          ) : (
            <img
              src={mediaUrl(asset.proxy_path || asset.path)}
              alt={displayTitle}
              className="media-preview-img"
            />
          )}
        </div>

        {hasDailies && (
          <div className="media-preview-dailies" data-testid="media-preview-dailies">
            <div className="media-preview-dailies-tags">
              {sig.usability === "hero" && (
                <span className="dailies-pill hero">
                  <Star size={10} fill="currentColor" aria-hidden="true" /> Hero
                </span>
              )}
              {sig.usability === "reject" && (
                <span className="dailies-pill reject">Skip</span>
              )}
              {sig.editorial_role && (
                <span className="dailies-pill">{sig.editorial_role.replace(/_/g, " ")}</span>
              )}
              {sig.shot_scale && (
                <span className="dailies-pill">{sig.shot_scale.replace(/_/g, " ")}</span>
              )}
              {sig.camera_motion && (
                <span className="dailies-pill">{sig.camera_motion.replace(/_/g, " ")}</span>
              )}
              {typeof sig.camera_stability === "number" && (
                <span
                  className={`dailies-pill ${sig.camera_stability < 45 ? "warn" : ""}`}
                  title="Measured optical camera stability (0-100)"
                >
                  Stability {Math.round(sig.camera_stability)}
                </span>
              )}
              {sig.audio_class && sig.audio_class !== "silent" && (
                <span className="dailies-pill">{sig.audio_class}</span>
              )}
              {sig.usability_reason && (
                <span className="media-preview-dailies-reason" title={sig.usability_reason}>
                  {sig.usability_reason}
                </span>
              )}
            </div>

            {subclips.length > 0 && asset.kind === "video" && (
              <div className="media-preview-moments" data-testid="media-preview-best-moments">
                <span className="media-preview-moments-label">
                  <Sparkles size={11} /> Best Moments
                </span>
                <div className="media-preview-moments-list">
                  {subclips.slice(0, 4).map((sc, idx) => {
                    const dur = Math.max(0.8, sc.end - sc.start);
                    const isActive = activeMomentIdx === idx;
                    return (
                      <div
                        key={`${sc.start}-${sc.end}-${idx}`}
                        className={`media-preview-moment-chip ${isActive ? "active" : ""}`}
                      >
                        <button
                          type="button"
                          className="media-preview-moment-seek"
                          onClick={() => seekToMoment(idx, sc.start)}
                          title={sc.reason || `Jump to ${fmtMomentSec(sc.start)}`}
                        >
                          <span className="moment-time">
                            {fmtMomentSec(sc.start)}–{fmtMomentSec(sc.end)}
                          </span>
                          {sc.reason && <span className="moment-reason">{sc.reason}</span>}
                        </button>
                        {onAddSubclipToTimeline && (
                          <button
                            type="button"
                            className="media-preview-moment-add"
                            title="Add this window to V1 timeline"
                            onClick={() => {
                              onAddSubclipToTimeline(asset, sc.start, dur);
                              onClose();
                            }}
                          >
                            <Plus size={10} /> Add
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {footerText && <div className="media-preview-footer">{footerText}</div>}
      </div>
    </div>,
    document.body
  );
}
