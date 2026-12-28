import { useEffect, useState } from "react";
import { Download, FileCode2, FileText, FolderOpen, Plus, X } from "lucide-react";
import { isDesktopApp, mediaUrl, pickFolderDialog, type RenderProgressEvent } from "../api/studioApi";
import { StudioSelect } from "./StudioSelect";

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
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="artifact-title" style={{ fontSize: 15, marginBottom: 14 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <FolderOpen size={16} color="var(--accent)" /> Open Media Folder
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>

        <div className="field-row">
          <label className="field-label">Media Folder Path (Videos, HEIC/JPG Photos, Audio)</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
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
            <button className="btn" onClick={onClose}>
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

export function ExportModal({
  branchName,
  pendingDiffCount = 0,
  creditsText = "",
  srtText = "",
  defaultCrf = 19,
  defaultExportDir = "",
  onAcceptAllDiff,
  onRenderMp4,
  onExportXml,
  onClose,
}: {
  branchName: string;
  pendingDiffCount?: number;
  creditsText?: string;
  srtText?: string;
  defaultCrf?: number;
  defaultExportDir?: string;
  onAcceptAllDiff?: () => Promise<void>;
  onRenderMp4: (
    crf: number,
    onProgress?: (ev: RenderProgressEvent) => void,
    opts?: { audioMasterLoudnorm?: boolean }
  ) => Promise<string>;
  onExportXml: () => Promise<string>;
  onClose: () => void;
}) {
  const [crf, setCrf] = useState(defaultCrf);
  const [audioMasterLoudnorm, setAudioMasterLoudnorm] = useState(true);
  const [copiedCredits, setCopiedCredits] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveProgress, setLiveProgress] = useState<RenderProgressEvent | null>(null);
  const [renderedPath, setRenderedPath] = useState("");
  const [xmlPath, setXmlPath] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const t0 = Date.now();
    const id = window.setInterval(() => {
      setElapsedSec((Date.now() - t0) / 1000);
    }, 250);
    return () => window.clearInterval(id);
  }, [busy]);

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

  const handleRender = async (acceptPendingFirst = false) => {
    setBusy(true);
    setLiveProgress({ status: "running", percent: 1, stage: "Preparing project & timeline…", detail: "" });
    setErr("");
    try {
      if (acceptPendingFirst && onAcceptAllDiff) {
        setLiveProgress({ status: "running", percent: 2, stage: "Applying pending edits…", detail: "" });
        await onAcceptAllDiff();
      }
      const out = await onRenderMp4(crf, (ev) => setLiveProgress(ev), { audioMasterLoudnorm });
      setRenderedPath(out);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setLiveProgress(null);
    }
  };

  const handleXml = async () => {
    setBusy(true);
    setErr("");
    try {
      const out = await onExportXml();
      setXmlPath(out);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="artifact-title" style={{ fontSize: 15, marginBottom: 12 }}>
          <span>Export Branch · {branchName}</span>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>

        {pendingDiffCount > 0 && (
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
            {onAcceptAllDiff && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleRender(true)}
                style={{ flexShrink: 0, color: "#fef3c7", borderColor: "rgba(251, 191, 36, 0.45)" }}
              >
                Apply &amp; Render
              </button>
            )}
          </div>
        )}

        <div className="field-row">
          <label className="field-label">MP4 Quality Preset</label>
          <StudioSelect
            ariaLabel="MP4 Quality Preset"
            value={String(crf)}
            options={[
              { value: "17", label: "Master Quality · Archival / 4K", meta: "CRF 17 · Largest" },
              { value: "19", label: "YouTube / Bilibili · Balanced", meta: "CRF 19 · Recommended" },
              { value: "23", label: "Shorts / Reels · Fast Social", meta: "CRF 23 · Compact" },
            ]}
            onChange={(val) => setCrf(Number(val))}
            minMenuWidth={360}
          />
          {defaultExportDir && (
            <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 5 }}>
              Destination: <code>{defaultExportDir}</code>
            </div>
          )}
        </div>

        <div
          className="settings-row"
          style={{
            marginBottom: 12,
            padding: "8px 10px",
            borderRadius: 8,
            background: "rgba(255, 255, 255, 0.025)",
            border: "1px solid var(--border)",
          }}
        >
          <div className="settings-row-info">
            <div className="settings-row-label" style={{ fontSize: 12 }}>
              Broadcast Loudness Mastering (-14 LUFS)
            </div>
            <div className="settings-row-hint" style={{ fontSize: 11 }}>
              EBU R128 mastering (-1.5 dBTP) for YouTube, Bilibili &amp; Reels.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={audioMasterLoudnorm}
            className={`studio-switch ${audioMasterLoudnorm ? "on" : ""}`}
            onClick={() => setAudioMasterLoudnorm((v) => !v)}
            data-testid="export-loudnorm-toggle"
          >
            <span className="studio-switch-thumb" />
          </button>
        </div>

        {busy && (
          <div className="export-progress-box" data-testid="export-progress-box">
            <div className="export-progress-head">
              <span>{renderStage}</span>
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
            {renderDetail && (
              <div
                style={{
                  marginTop: 5,
                  fontSize: 11,
                  color: "var(--text-3)",
                  fontVariantNumeric: "tabular-nums",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={renderDetail}
              >
                {renderDetail}
              </div>
            )}
          </div>
        )}

        {err && <div style={{ color: "var(--red)", fontSize: 12, marginBottom: 10 }}>{err}</div>}

        {renderedPath && (
          <div style={{ marginBottom: 12 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginBottom: 6,
              }}
            >
              <span
                style={{
                  fontSize: 11.5,
                  color: "var(--green)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={renderedPath}
              >
                ✓ Rendered MP4: {renderedPath.split("/").pop()}
              </span>
              <a
                href={`${mediaUrl(renderedPath)}&download=1`}
                download={renderedPath.split("/").pop() || "openvideo_export.mp4"}
                className="btn btn-sm"
                style={{ textDecoration: "none", flexShrink: 0 }}
                data-testid="download-rendered-mp4-link"
              >
                <Download size={12} /> Download MP4
              </a>
            </div>
            <video
              controls
              src={mediaUrl(renderedPath)}
              style={{ width: "100%", borderRadius: 8, maxHeight: 240, background: "#000" }}
            />
          </div>
        )}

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
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={xmlPath}>
              ✓ Exported XML: {xmlPath.split("/").pop()}
            </span>
            <a
              href={`${mediaUrl(xmlPath)}&download=1`}
              download={xmlPath.split("/").pop() || "openvideo_export.fcpxml"}
              className="btn btn-sm"
              style={{ textDecoration: "none", flexShrink: 0 }}
            >
              <Download size={12} /> Download
            </a>
          </div>
        )}

        {creditsText && (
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
                Source Attributions &amp; Credits (for Video Description)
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
                maxHeight: 90,
                overflowY: "auto",
              }}
            >
              {creditsText}
            </pre>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              className="btn"
              disabled={busy}
              onClick={() => void handleXml()}
              title="Export project timeline XML for Final Cut Pro, Premiere, or Resolve"
            >
              <FileCode2 size={13} /> Export .fcpxml
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !srtText.trim()}
              onClick={() => {
                if (!srtText.trim()) return;
                const blob = new Blob([srtText], { type: "application/x-subrip;charset=utf-8" });
                const blobUrl = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = blobUrl;
                a.download = `openvideo_${branchName.replace(/[^a-zA-Z0-9_-]/g, "_")}.srt`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
              }}
              title={
                srtText.trim()
                  ? "Download timed SubRip (.srt) subtitle file for YouTube / Bilibili"
                  : "Add subtitles or captions to enable .srt export"
              }
              data-testid="export-srt-btn"
            >
              <FileText size={13} /> Export .srt
            </button>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" onClick={onClose}>
              Close
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void handleRender(false)}
              data-testid="confirm-render-mp4-btn"
            >
              <Download size={13} />
              {busy ? "Rendering MP4..." : "Render MP4"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  const sections: Array<{ title: string; rows: Array<[string, string]> }> = [
    {
      title: "Playback & Navigation",
      rows: [
        ["Space / K", "Play / Pause live canvas & audio (resets shuttle to 1×)"],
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
                      {key}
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
