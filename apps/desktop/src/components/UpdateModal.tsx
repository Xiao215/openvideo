import { useRef } from "react";
import {
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RotateCw,
  X,
} from "lucide-react";
import type { AppUpdateState } from "../utils/appUpdater";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

interface UpdateModalProps {
  updateState: AppUpdateState;
  hasActiveProject: boolean;
  onDownload: () => Promise<void> | void;
  onRestartToUpdate: () => Promise<void> | void;
  onOpenReleasePage: () => Promise<void> | void;
  onDismiss: () => void;
  onClose: () => void;
}

export function UpdateModal({
  updateState,
  hasActiveProject,
  onDownload,
  onRestartToUpdate,
  onOpenReleasePage,
  onDismiss,
  onClose,
}: UpdateModalProps) {
  const { phase, update, downloadProgress, downloadedBytes, totalBytes, error } = updateState;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(update), dialogRef);
  if (!update) return null;

  const isDownloading = phase === "downloading";
  const isInstalling = phase === "installing";
  const isReady = phase === "ready_to_restart";
  const canAutoRestart = update.canRestartToUpdate;

  const publishedLabel = update.publishedAt
    ? new Date(update.publishedAt).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : null;

  return (
    <div className="modal-backdrop" onClick={isInstalling ? undefined : onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card update-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="OpenVideo Update"
        onClick={(e) => e.stopPropagation()}
        data-testid="update-modal"
      >
        <div className="artifact-title" style={{ fontSize: 15, marginBottom: 12 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ArrowUpCircle size={17} color={isReady ? "var(--green)" : "var(--accent)"} />
            <span>
              {isReady
                ? "Update Ready to Install"
                : isDownloading
                ? "Downloading Update"
                : "Update Available"}
            </span>
          </span>
          <button
            className="btn btn-ghost btn-sm"
            disabled={isInstalling}
            onClick={onClose}
            aria-label="Close update dialog"
          >
            <X size={15} />
          </button>
        </div>

        <div className="update-version-banner">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="update-version-chip current">
              v{update.currentVersion}
              {updateState.currentCommit && updateState.currentCommit !== "dev"
                ? ` (${updateState.currentCommit})`
                : ""}
            </span>
            <span style={{ color: "var(--text-3)", fontSize: 12 }}>→</span>
            <span className={`update-version-chip next ${isReady ? "ready" : ""}`}>
              v{update.version}
              {update.commit ? ` (${update.commit})` : ""}
            </span>
            {update.channel === "beta" && (
              <span className="settings-update-badge downloading">Beta</span>
            )}
            {publishedLabel && (
              <span style={{ fontSize: 11, color: "var(--text-3)", marginLeft: "auto" }}>
                Released {publishedLabel}
              </span>
            )}
          </div>

          {isReady && (
            <div className="update-status-line ready">
              <CheckCircle2 size={13} />
              <span>
                Downloaded and verified.
                {hasActiveProject
                  ? " Your active project will be saved automatically before restarting."
                  : " Restart OpenVideo to apply the update."}
              </span>
            </div>
          )}

          {isDownloading && (
            <div className="update-progress-wrap">
              <div className="update-progress-track">
                <div
                  className={`update-progress-fill ${downloadProgress === null ? "indeterminate" : ""}`}
                  style={
                    downloadProgress !== null
                      ? { width: `${Math.max(4, Math.min(100, downloadProgress))}%` }
                      : undefined
                  }
                />
              </div>
              <div className="update-progress-meta">
                <span>
                  {downloadProgress !== null ? `${downloadProgress}%` : "Downloading…"}
                </span>
                {totalBytes ? (
                  <span>
                    {formatBytes(downloadedBytes)} / {formatBytes(totalBytes)}
                  </span>
                ) : downloadedBytes > 0 ? (
                  <span>{formatBytes(downloadedBytes)}</span>
                ) : null}
              </div>
            </div>
          )}

          {isInstalling && (
            <div className="update-status-line installing">
              <Loader2 size={13} className="spin" />
              <span>Saving project, installing v{update.version}, and restarting OpenVideo…</span>
            </div>
          )}

          {phase === "available" && !canAutoRestart && (
            <div className="update-status-line info">
              <span>
                In-app restart updates require a signed desktop release build. Download the latest
                installer directly from GitHub Releases.
              </span>
            </div>
          )}
        </div>

        <div className="update-notes-box">
          <div className="update-notes-label">Release Notes</div>
          <div className="update-notes-content">
            {update.releaseNotes || `OpenVideo v${update.version} is now available.`}
          </div>
        </div>

        {error && <div className="settings-error-banner" style={{ marginBottom: 12 }}>{error}</div>}

        <div className="update-modal-footer">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={isInstalling}
              onClick={() => {
                onDismiss();
                onClose();
              }}
              data-testid="update-later-btn"
            >
              Later
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={isInstalling}
              onClick={() => void onOpenReleasePage()}
            >
              <ExternalLink size={12} />
              GitHub Release
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {isReady ? (
              <button
                type="button"
                className="btn btn-primary update-restart-cta"
                disabled={isInstalling}
                onClick={() => void onRestartToUpdate()}
                data-testid="update-restart-confirm-btn"
              >
                <RotateCw size={13} />
                Restart to Update
              </button>
            ) : isInstalling ? (
              <button type="button" className="btn btn-primary" disabled>
                <Loader2 size={13} className="spin" />
                Restarting…
              </button>
            ) : isDownloading ? (
              <button type="button" className="btn btn-primary" disabled>
                <Loader2 size={13} className="spin" />
                Downloading…
              </button>
            ) : canAutoRestart ? (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void onDownload()}
                  data-testid="update-download-btn"
                >
                  <Download size={13} />
                  Download in Background
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void onRestartToUpdate()}
                  data-testid="update-download-and-restart-btn"
                >
                  <RotateCw size={13} />
                  Update &amp; Restart
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void onOpenReleasePage()}
                data-testid="update-open-installer-btn"
              >
                <Download size={13} />
                Download v{update.version}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
