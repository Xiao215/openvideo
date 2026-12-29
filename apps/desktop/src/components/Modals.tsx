import { useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Download,
  FileCode2,
  FileText,
  Film,
  FolderOpen,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import type { OpenAiConfig, Project, Timeline } from "@video-editor/shared";
import {
  downloadMediaUrl,
  getRevealInFolderLabel,
  isDesktopApp,
  mediaUrl,
  pickFolderDialog,
  revealInFolder,
  type RenderProgressEvent,
} from "../api/studioApi";
import { PublishKitPanel } from "./PublishKitPanel";
import { StudioSelect } from "./StudioSelect";
import { StudioSwitch } from "./StudioSwitch";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";
import { isUntitledProjectName } from "../utils/projectPoster";

export function OpenFolderModal({
  onClose,
  onIndex,
  onCreateBlank,
  busy,
}: {
  onClose: () => void;
  onIndex: (params: {
    rootDir: string;
    name?: string;
    minName?: string;
    maxFiles?: number;
  }) => Promise<void>;
  onCreateBlank?: (name: string) => Promise<void>;
  busy: boolean;
}) {
  const [rootDir, setRootDir] = useState("");
  const [name, setName] = useState("Untitled Cut");
  const [minName, setMinName] = useState("");
  const [maxFiles, setMaxFiles] = useState("30");
  const [err, setErr] = useState("");
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(true, dialogRef);

  const submit = async () => {
    setErr("");
    if (!rootDir.trim()) {
      setErr("Enter a local folder path containing photos, videos, or audio.");
      return;
    }
    try {
      await onIndex({
        rootDir: rootDir.trim(),
        name: name.trim() || undefined,
        minName: minName.trim() || undefined,
        maxFiles: maxFiles ? Number(maxFiles) : undefined,
      });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Open Media Folder"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="artifact-title" style={{ fontSize: 15, marginBottom: 14 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <FolderOpen size={16} color="var(--accent)" /> Open Media Folder
          </span>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>

        <div className="field-row">
          <label className="field-label">Media Folder Path (Videos, HEIC/JPG Photos, Audio)</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              data-autofocus
              style={{ flex: 1 }}
              placeholder="/path/to/your/media-folder"
              value={rootDir}
              onChange={(e) => setRootDir(e.target.value)}
            />
            {isDesktopApp() && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => {
                  try {
                    const chosen = await pickFolderDialog("Choose Media Folder");
                    if (chosen) {
                      setRootDir(chosen);
                      if (name === "Untitled Cut") {
                        const base = chosen.split(/[\\/]/).filter(Boolean).pop();
                        if (base) setName(base);
                      }
                    }
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                <FolderOpen size={13} /> Browse…
              </button>
            )}
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 90px", gap: 8 }}>
          <div className="field-row">
            <label className="field-label">Project Title</label>
            <input
              style={{ width: "100%" }}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field-row">
            <label className="field-label">Start From Filename (opt)</label>
            <input
              style={{ width: "100%" }}
              placeholder="e.g. IMG_0001"
              value={minName}
              onChange={(e) => setMinName(e.target.value)}
            />
          </div>
          <div className="field-row">
            <label className="field-label">Max Files</label>
            <input
              style={{ width: "100%" }}
              type="number"
              value={maxFiles}
              onChange={(e) => setMaxFiles(e.target.value)}
            />
          </div>
        </div>

        {err && (
          <div style={{ color: "var(--red)", fontSize: 12, marginBottom: 10 }}>{err}</div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          {onCreateBlank ? (
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                setErr("");
                try {
                  const blankName = name.trim() || "Untitled Cut";
                  await onCreateBlank(blankName);
                  onClose();
                } catch (e) {
                  setErr(e instanceof Error ? e.message : String(e));
                }
              }}
              title="Create an empty studio project so you can drag & drop files or prompt the AI immediately"
              data-testid="new-blank-project-btn"
            >
              <Plus size={13} /> New Blank Project
            </button>
          ) : (
            <span />
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
              {busy ? "Importing media..." : "Open Folder"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatExportDuration(sec?: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export interface ExportJobState {
  projectDir: string | null;
  fileStem: string;
  crf: number;
  audioMasterLoudnorm: boolean;
  busy: boolean;
  startedAt: number | null;
  liveProgress: RenderProgressEvent | null;
  renderedPath: string;
  xmlPath: string;
  downloaded: boolean;
  err: string;
}

export function defaultExportFileStem(projectName?: string): string {
  return (
    (projectName || "")
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_") || "OpenVideo_Cut"
  );
}

export function ExportModal({
  projectName = "OpenVideo_Cut",
  branchName,
  resolutionLabel = "1920×1080 · 30fps",
  durationSec = 0,
  pendingDiffCount = 0,
  creditsText = "",
  srtText = "",
  defaultCrf = 19,
  defaultExportDir = "",
  project = null,
  timeline = null,
  onCaptureCoverFrame,
  aiConfig,
  aiConnected = false,
  job,
  onUpdateJobConfig,
  onStartRenderMp4,
  onStartExportXml,
  onResetRendered,
  onMarkDownloaded,
  onClose,
}: {
  projectName?: string;
  branchName: string;
  resolutionLabel?: string;
  durationSec?: number;
  pendingDiffCount?: number;
  creditsText?: string;
  srtText?: string;
  defaultCrf?: number;
  defaultExportDir?: string;
  project?: Project | null;
  timeline?: Timeline | null;
  onCaptureCoverFrame?: (timeSec: number) => Promise<string | null>;
  aiConfig?: OpenAiConfig;
  aiConnected?: boolean;
  job: ExportJobState;
  onUpdateJobConfig: (patch: { fileStem?: string; crf?: number; audioMasterLoudnorm?: boolean }) => void;
  onStartRenderMp4: (opts: { acceptPendingFirst?: boolean }) => Promise<void>;
  onStartExportXml: () => Promise<void>;
  onResetRendered: () => void;
  onMarkDownloaded: () => void;
  onClose: () => void;
}) {
  const defaultStem = defaultExportFileStem(projectName);
  const fileStem = job.fileStem || defaultStem;
  const crf = job.crf || defaultCrf;
  const audioMasterLoudnorm = job.audioMasterLoudnorm;
  const { busy, startedAt, liveProgress, renderedPath, xmlPath, downloaded, err } = job;
  const [copiedCredits, setCopiedCredits] = useState(false);
  const [activeTab, setActiveTab] = useState<"mp4" | "publish">("mp4");
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(true, dialogRef);
  const [elapsedSec, setElapsedSec] = useState(() =>
    busy && startedAt ? Math.max(0, (Date.now() - startedAt) / 1000) : 0
  );

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const t0 = startedAt ?? Date.now();
    setElapsedSec(Math.max(0, (Date.now() - t0) / 1000));
    const id = window.setInterval(() => {
      setElapsedSec(Math.max(0, (Date.now() - t0) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [busy, startedAt]);

  const hasRealProgress = Boolean(liveProgress && liveProgress.percent > 0);
  const renderStage = liveProgress?.stage || "Starting export…";
  const renderDetail = liveProgress?.detail || "";
  const renderPct = hasRealProgress ? Math.max(1, Math.min(100, liveProgress!.percent)) : 0;
  const etaLabel =
    typeof liveProgress?.etaSec === "number" && liveProgress.etaSec > 0
      ? liveProgress.etaSec >= 60
        ? `~${Math.floor(liveProgress.etaSec / 60)}m ${liveProgress.etaSec % 60}s left`
        : `~${liveProgress.etaSec}s left`
      : "";

  const stage: "configure" | "exporting" | "ready" = busy
    ? "exporting"
    : renderedPath
    ? "ready"
    : "configure";

  const cleanFileName = `${(fileStem.trim() || defaultStem).replace(/\.mp4$/i, "")}.mp4`;
  const desktopBuild = isDesktopApp();

  const handleDownloadSrt = () => {
    if (!srtText.trim()) return;
    const blob = new Blob([srtText], { type: "application/x-subrip;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = `${(fileStem.trim() || defaultStem).replace(/[^a-zA-Z0-9_-]/g, "_")}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  };

  const renderedFileName = renderedPath.split(/[\\/]/).pop() || cleanFileName;
  const canShowPublishKit = Boolean(project && timeline && stage !== "exporting");
  const showingPublishKit = canShowPublishKit && activeTab === "publish";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`modal-card export-modal-card${showingPublishKit ? " is-publish-tab" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Export Video"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="export-modal-header">
          <div className="export-modal-title-wrap">
            <span className="export-modal-title">
              {showingPublishKit
                ? "Publish Kit"
                : stage === "ready"
                ? "Export Ready"
                : stage === "exporting"
                ? "Exporting Video…"
                : "Export Video"}
            </span>
            <span className="export-spec-pill">
              {resolutionLabel}
              {durationSec > 0 ? ` · ${formatExportDuration(durationSec)}` : ""}
              {branchName !== "main" ? ` · ${branchName}` : ""}
            </span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>

        {/* Compact 2-Tab Switcher (Export MP4 | Publish Kit) */}
        {canShowPublishKit && (
          <div className="export-modal-tabs" role="tablist" aria-label="Export dialog views">
            <button
              type="button"
              role="tab"
              aria-selected={!showingPublishKit}
              className={`export-modal-tab${!showingPublishKit ? " active" : ""}`}
              data-testid="export-tab-mp4"
              onClick={() => setActiveTab("mp4")}
            >
              <Film size={12} />
              <span>Export MP4</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={showingPublishKit}
              className={`export-modal-tab${showingPublishKit ? " active" : ""}`}
              data-testid="export-tab-publish"
              onClick={() => setActiveTab("publish")}
            >
              <Sparkles size={12} />
              <span>Publish Kit</span>
            </button>
          </div>
        )}

        {showingPublishKit && project && timeline ? (
          <>
            <div className="export-publish-body">
              <PublishKitPanel
                project={project}
                timeline={timeline}
                onCaptureFrameAt={onCaptureCoverFrame}
                aiConfig={aiConfig}
                aiConnected={aiConnected}
              />
            </div>
            <div className="export-modal-footer">
              <div />
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="btn" onClick={onClose}>
                  Close
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
        {/* Pending AI edits warning (Configure stage only) */}
        {stage === "configure" && pendingDiffCount > 0 && (
          <div
            style={{
              marginBottom: 12,
              padding: "8px 10px",
              borderRadius: 8,
              background: "var(--amber-bg)",
              border: "1px solid rgba(251, 191, 36, 0.32)",
              fontSize: 11.5,
              color: "var(--amber)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
            data-testid="export-pending-diff-warning"
          >
            <span>
              {pendingDiffCount} pending AI edit{pendingDiffCount === 1 ? "" : "s"} won&apos;t be included unless applied first.
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void onStartRenderMp4({ acceptPendingFirst: true })}
              style={{ flexShrink: 0, color: "#fef3c7", borderColor: "rgba(251, 191, 36, 0.45)" }}
            >
              Apply &amp; Export
            </button>
          </div>
        )}

        {/* STAGE 1: CONFIGURE */}
        {stage === "configure" && (
          <>
            <div className="field-row">
              <label className="field-label" htmlFor="export-file-stem">
                File Name
              </label>
              <div className="export-filename-wrap">
                <input
                  id="export-file-stem"
                  data-autofocus
                  type="text"
                  className="export-filename-input"
                  value={job.fileStem}
                  onChange={(e) => onUpdateJobConfig({ fileStem: e.target.value })}
                  placeholder={defaultStem}
                  data-testid="export-filename-input"
                />
                <span className="export-filename-ext">.mp4</span>
              </div>
              {defaultExportDir && (
                <div className="export-dest-hint" title={defaultExportDir}>
                  Folder: <code>{defaultExportDir}</code>
                </div>
              )}
            </div>

            <div className="field-row">
              <label className="field-label">Quality Preset</label>
              <StudioSelect
                ariaLabel="MP4 Quality Preset"
                value={String(crf)}
                options={[
                  { value: "17", label: "Master Quality · Archival / 4K", meta: "CRF 17 · Largest" },
                  { value: "19", label: "YouTube / Bilibili · Balanced", meta: "CRF 19 · Recommended" },
                  { value: "23", label: "Shorts / Reels · Fast Social", meta: "CRF 23 · Compact" },
                ]}
                onChange={(val) => onUpdateJobConfig({ crf: Number(val) })}
                minMenuWidth={360}
              />
            </div>

            <div className="export-toggle-card">
              <div className="settings-row-info">
                <div className="settings-row-label" style={{ fontSize: 12 }}>
                  Broadcast Loudness Mastering (-14 LUFS)
                </div>
                <div className="settings-row-hint" style={{ fontSize: 11 }}>
                  EBU R128 mastering (-1.5 dBTP) for YouTube, Bilibili &amp; Reels.
                </div>
              </div>
              <StudioSwitch
                checked={audioMasterLoudnorm}
                onChange={() => onUpdateJobConfig({ audioMasterLoudnorm: !audioMasterLoudnorm })}
                ariaLabel="Broadcast Loudness Mastering (-14 LUFS)"
                testId="export-loudnorm-toggle"
              />
            </div>
          </>
        )}

        {/* STAGE 2: EXPORTING (clean focused progress — never shows stale old preview!) */}
        {stage === "exporting" && (
          <div className="export-progress-box export-progress-stage" data-testid="export-progress-box">
            <div className="export-progress-head">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontWeight: 600 }}>
                <Loader2 size={14} className="spin" />
                {renderStage}
              </span>
              <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--text-2)" }}>
                {hasRealProgress ? `${renderPct}% · ` : ""}
                {elapsedSec.toFixed(1)}s{etaLabel ? ` · ${etaLabel}` : ""}
              </span>
            </div>
            <div className="export-progress-track">
              <div
                className="export-progress-fill"
                style={{ width: `${Math.max(4, renderPct)}%` }}
              />
            </div>
            <div className="export-progress-sub">
              <span>{renderDetail || `Output: ${cleanFileName}`}</span>
            </div>
          </div>
        )}

        {/* STAGE 3: EXPORT READY (clear preview + unmistakable primary Download MP4 button!) */}
        {stage === "ready" && (
          <div className="export-ready-wrap" data-testid="export-ready-view">
            <div className="export-ready-banner">
              <div className="export-ready-banner-left">
                <CheckCircle2 size={16} color="var(--green)" style={{ flexShrink: 0 }} />
                <div className="export-ready-file-info">
                  <div className="export-ready-filename" title={renderedFileName}>
                    {renderedFileName}
                  </div>
                  <div className="export-ready-path">
                    {downloaded
                      ? "Downloaded"
                      : desktopBuild
                      ? "Saved to exports folder"
                      : "Ready to download"}
                  </div>
                </div>
              </div>
              {(desktopBuild || downloaded) && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    void revealInFolder(renderedPath, { preferDownloads: !desktopBuild }).catch(
                      () => {}
                    )
                  }
                  data-testid="reveal-exported-file-btn"
                >
                  <FolderOpen size={12} />
                  <span>{getRevealInFolderLabel()}</span>
                </button>
              )}
            </div>

            <video
              controls
              src={mediaUrl(renderedPath)}
              className="export-ready-video"
            />
          </div>
        )}

        {err && <div style={{ color: "var(--red)", fontSize: 12, marginBottom: 10 }}>{err}</div>}

        {xmlPath && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              fontSize: 11.5,
              color: "var(--accent)",
              marginBottom: 10,
            }}
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={xmlPath}
            >
              <Check size={12} style={{ flexShrink: 0 }} />
              Exported XML: {xmlPath.split(/[\\/]/).pop()}
            </span>
            <a
              href={downloadMediaUrl(xmlPath)}
              download={xmlPath.split(/[\\/]/).pop() || "openvideo_export.fcpxml"}
              className="btn btn-sm"
              style={{ textDecoration: "none", flexShrink: 0 }}
            >
              <Download size={12} /> Download XML
            </a>
          </div>
        )}

        {stage !== "exporting" && creditsText && (
          <div
            style={{
              marginBottom: 12,
              padding: "8px 10px",
              borderRadius: 8,
              background: "var(--bg-1)",
              border: "1px solid var(--border)",
            }}
            data-testid="export-credits-box"
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 5,
              }}
            >
              <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text-2)" }}>
                Source Attributions &amp; Credits
              </span>
              <button
                type="button"
                className="btn btn-sm"
                style={{ fontSize: 10.5, padding: "2px 7px" }}
                onClick={() => {
                  void navigator.clipboard?.writeText(creditsText);
                  setCopiedCredits(true);
                  window.setTimeout(() => setCopiedCredits(false), 1600);
                }}
              >
                {copiedCredits ? "Copied" : "Copy Credits"}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                fontSize: 10.5,
                lineHeight: 1.45,
                color: "var(--text-3)",
                whiteSpace: "pre-wrap",
                maxHeight: 74,
                overflowY: "auto",
              }}
            >
              {creditsText}
            </pre>
          </div>
        )}

        {/* Footer — adapts cleanly to Configure / Exporting / Ready */}
        <div className="export-modal-footer">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {stage === "ready" ? (
              <button
                type="button"
                className="btn"
                onClick={onResetRendered}
                data-testid="export-again-btn"
              >
                <RotateCcw size={13} />
                <span>Export Again</span>
              </button>
            ) : (
              <>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void onStartExportXml()}
                  title="Export project timeline XML for Final Cut Pro, Premiere, or Resolve"
                >
                  <FileCode2 size={13} /> Export .fcpxml
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !srtText.trim()}
                  onClick={handleDownloadSrt}
                  title={
                    srtText.trim()
                      ? "Download timed SubRip (.srt) subtitle file for YouTube / Bilibili"
                      : "Add subtitles or captions to enable .srt export"
                  }
                  data-testid="export-srt-btn"
                >
                  <FileText size={13} /> Export .srt
                </button>
              </>
            )}
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" onClick={onClose}>
              {stage === "ready" ? "Done" : stage === "exporting" ? "Hide" : "Cancel"}
            </button>

            {stage === "ready" ? (
              <a
                href={downloadMediaUrl(renderedPath)}
                download={renderedFileName}
                className="btn btn-primary"
                style={{ textDecoration: "none" }}
                onClick={onMarkDownloaded}
                data-testid="download-rendered-mp4-link"
              >
                <Download size={14} />
                <span>{downloaded ? "Download Again" : "Download MP4"}</span>
              </a>
            ) : (
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void onStartRenderMp4({ acceptPendingFirst: false })}
                data-testid="confirm-render-mp4-btn"
              >
                {busy ? <Loader2 size={13} className="spin" /> : <Film size={13} />}
                <span>{busy ? "Exporting…" : "Export MP4"}</span>
              </button>
            )}
          </div>
        </div>
          </>
        )}
      </div>
    </div>
  );
}

const IS_MAC_PLATFORM =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");

function formatShortcutKey(macCombo: string): string {
  if (IS_MAC_PLATFORM) return macCombo;
  return macCombo
    .replace(/⌥⌘/g, "Alt+Ctrl+")
    .replace(/⇧⌘/g, "Shift+Ctrl+")
    .replace(/⌘⇧/g, "Ctrl+Shift+")
    .replace(/⌘/g, "Ctrl+")
    .replace(/⌥/g, "Alt+")
    .replace(/⇧/g, "Shift+")
    .replace(/⌫/g, "Del");
}

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(true, dialogRef);
  const sections: Array<{ title: string; rows: Array<[string, string]> }> = [
    {
      title: "Playback & Navigation",
      rows: [
        ["Space", "Play / Pause live canvas & audio (resets shuttle to 1×)"],
        ["K", "Stop / Pause (reset shuttle)"],
        ["J / L", "Shuttle Reverse (−1×/−2×/−4×) · Forward (1×/2×/4×)"],
        ["← / →  or  , / .", "Step exact 1 frame (hold Shift for ±1.0s)"],
        ["↑ / ↓", "Jump to Previous / Next cut"],
        ["Home / 0  ·  End", "Jump to start (00:00) / end of timeline"],
        ["M", "Mute / Unmute selected clip (or master audio)"],
      ],
    },
    {
      title: "Timeline & Direct Editing",
      rows: [
        ["⌘B / S", "Blade — Split clip cleanly at playhead"],
        ["⌥⌘B", "Detach Audio from selected video clip to A3+"],
        ["⌥⌘C / ⌥⌘V", "Copy / Paste Clip Attributes (color, LUT, opacity, stabilize)"],
        ["⌘D", "Duplicate selected clip or FX graphic"],
        ["[ / ]  ·  Edge Drag", "Trim selected clip left/right edges (±0.2s)"],
        ["⌫  ·  ⇧⌫", "Delete clip (or Force Ripple Delete to close gap)"],
        ["R", "Toggle Ripple Edit mode (close gaps vs. lift in place)"],
        ["⇧Click / ⇧Drag", "Multi-select clips for batch edit (Esc to clear)"],
        ["+ / −  ·  ⌘Wheel", "Zoom timeline in / out (or trackpad pinch)"],
        ["⇧Z", "Zoom to Fit entire timeline"],
        ["N", "Toggle Magnetic Snap (beats, cuts & playhead)"],
        ["T", "Add animated Text / Graphic at playhead"],
        ["Drag A2 Dots / Line", "Drag white dots for Fade In/Out · line for Volume"],
      ],
    },
    {
      title: "Studio & AI Director",
      rows: [
        ["/  in Chat", "Open Slash Actions (/plan, /turbo, /review, /voiceover, /compact…)"],
        ["@  in Chat", "Mention playhead (@now), selected clip, FX overlays, or media"],
        ["⇧Tab  in Chat", "Toggle Plan ↔ Turbo mode instantly"],
        ["↑ / ↓  in Chat", "Recall previous sent prompts"],
        ["⌘K", "Focus the Video Agent chat composer"],
        ["⌘Z / ⌘⇧Z", "Undo / Redo timeline edits"],
        ["⌘S / ⌘E", "Save project / Export Video"],
        ["⌘I / ⇧⌘I", "Import Media / Import from Web"],
        ["⌘1 / ⌘2", "Switch Tracks / Transcript view"],
        ["F", "Toggle Full-Page Video Preview (Esc to exit)"],
        ["⌘,  or  /settings", "Open Studio Settings (models, rules, audio, export)"],
        ["?  or  ⌘/", "Toggle this Keyboard Shortcuts sheet"],
        ["Esc", "Stop generation (in chat) / Close modal or popover"],
      ],
    },
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card"
        style={{
          width: 960,
          maxWidth: "95vw",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
        }}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
        onClick={(e) => e.stopPropagation()}
        data-testid="shortcuts-modal"
      >
        <div className="artifact-title" style={{ fontSize: 15, marginBottom: 10, flexShrink: 0 }}>
          <span>Keyboard Shortcuts</span>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close shortcuts">
            <X size={15} />
          </button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(275px, 1fr))",
            gap: 12,
            overflowY: "auto",
            paddingRight: 2,
            marginBottom: 12,
          }}
        >
          {sections.map((sec) => (
            <div key={sec.title}>
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--text-2)",
                  marginBottom: 5,
                }}
              >
                {sec.title}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {sec.rows.map(([key, desc]) => (
                  <div
                    key={key}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "4px 7px",
                      borderRadius: 6,
                      background: "var(--bg-2)",
                      border: "1px solid var(--border)",
                      fontSize: 11.5,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        fontWeight: 600,
                        color: "var(--text-1)",
                        background: "rgba(255, 255, 255, 0.07)",
                        padding: "2px 6px",
                        borderRadius: 5,
                        border: "1px solid rgba(255, 255, 255, 0.14)",
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                      }}
                    >
                      {formatShortcutKey(key)}
                    </span>
                    <span style={{ color: "var(--text-2)", textAlign: "right", lineHeight: 1.3 }}>
                      {desc}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", flexShrink: 0 }}>
          <button className="btn btn-primary btn-sm" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}

export function UntitledExitModal({
  currentName,
  onRenameAndExit,
  onExitWithoutRenaming,
  onCancel,
}: {
  currentName: string;
  onRenameAndExit: (nextName: string) => Promise<void> | void;
  onExitWithoutRenaming: () => void;
  onCancel: () => void;
}) {
  const [nameDraft, setNameDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(true, dialogRef);

  const trimmed = nameDraft.trim();
  const canRename = trimmed.length > 0 && !isUntitledProjectName(trimmed);
  const displayCurrent = (currentName || "").trim() || "Untitled Cut";

  const handleRenameSubmit = async () => {
    if (!canRename || saving) return;
    setSaving(true);
    try {
      await onRenameAndExit(trimmed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!saving) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card"
        style={{ width: 440, maxWidth: "calc(100vw - 32px)" }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="untitled-exit-title"
        aria-describedby="untitled-exit-desc"
        data-testid="untitled-exit-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="artifact-title" style={{ fontSize: 15, marginBottom: 8 }}>
          <span
            id="untitled-exit-title"
            style={{ display: "flex", alignItems: "center", gap: 8 }}
          >
            <Pencil size={15} color="var(--accent)" /> Name this project before leaving?
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={saving}
            onClick={onCancel}
            aria-label="Close modal"
          >
            <X size={15} />
          </button>
        </div>

        <p
          id="untitled-exit-desc"
          style={{
            margin: "0 0 14px",
            fontSize: 12.5,
            lineHeight: 1.5,
            color: "var(--text-2)",
          }}
        >
          You haven&apos;t renamed <strong style={{ color: "var(--text-1)" }}>{displayCurrent}</strong> yet. Give it a name so it&apos;s easy to find in your Projects library, or exit as-is.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRenameSubmit();
          }}
        >
          <div className="field-row" style={{ marginBottom: 16 }}>
            <label className="field-label" htmlFor="untitled-exit-name-input">
              Project Name
            </label>
            <input
              id="untitled-exit-name-input"
              data-autofocus
              autoFocus
              type="text"
              style={{ width: "100%" }}
              placeholder="e.g. Summer Vlog, Product Demo..."
              value={nameDraft}
              disabled={saving}
              onChange={(e) => setNameDraft(e.target.value)}
              data-testid="untitled-exit-name-input"
            />
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              className="btn btn-ghost"
              style={{ marginRight: "auto" }}
              disabled={saving}
              onClick={onCancel}
              data-testid="untitled-exit-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={onExitWithoutRenaming}
              data-testid="untitled-exit-keep-btn"
            >
              Leave as Untitled
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!canRename || saving}
              data-testid="untitled-exit-rename-btn"
            >
              {saving ? (
                <>
                  <Loader2 size={13} className="spin" /> Saving...
                </>
              ) : (
                "Rename & Exit"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
