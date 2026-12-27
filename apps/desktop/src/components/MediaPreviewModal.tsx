import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Film, Image as ImageIcon, X } from "lucide-react";
import type { MediaAsset } from "@video-editor/shared";
import { mediaUrl } from "../api/studioApi";

interface MediaPreviewModalProps {
  asset: MediaAsset;
  title?: string;
  subtitle?: string;
  onClose: () => void;
  testId?: string;
}

export function MediaPreviewModal({
  asset,
  title,
  subtitle,
  onClose,
  testId = "media-preview-modal",
}: MediaPreviewModalProps) {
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

  const footerText =
    subtitle ||
    (asset.attribution
      ? `Source: ${asset.attribution.creator ? `${asset.attribution.creator} · ` : ""}${asset.attribution.source}${asset.attribution.license ? ` (${asset.attribution.license})` : ""}`
      : asset.signals.visual_caption || "");

  return createPortal(
    <div
      className="media-preview-backdrop"
      data-testid={testId}
      onClick={onClose}
    >
      <div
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

        {footerText && <div className="media-preview-footer">{footerText}</div>}
      </div>
    </div>,
    document.body
  );
}
