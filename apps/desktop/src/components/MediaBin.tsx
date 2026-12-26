import { memo, useMemo, useRef, useState } from "react";
import { Database, Globe, Music, Plus, Search, Sparkles, Upload } from "lucide-react";
import type { MediaAsset } from "@video-editor/shared";
import { mediaUrl } from "../api/studioApi";

interface MediaBinProps {
  assets: MediaAsset[];
  onAddAssetToTimeline: (asset: MediaAsset) => void;
  onAddAssetAsPip?: (asset: MediaAsset) => void;
  onAddAudioUrl: (url: string) => Promise<void>;
  onRestoreCulled: (assetId: string) => void;
  onUploadFiles?: (files: File[]) => Promise<void>;
  busyAudio: boolean;
}

export const MediaBin = memo(function MediaBin({
  assets,
  onAddAssetToTimeline,
  onAddAssetAsPip,
  onAddAudioUrl,
  onRestoreCulled,
  onUploadFiles,
  busyAudio,
}: MediaBinProps) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"kept" | "data" | "audio" | "culled">("kept");
  const [audioUrl, setAudioUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [osDragActive, setOsDragActive] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const binDragDepthRef = useRef(0);

  const isOsFileDrag = (e: React.DragEvent) => {
    const types = Array.from(e.dataTransfer.types || []);
    return (
      types.includes("Files") &&
      !types.includes("application/x-cutgraph-asset") &&
      !types.includes("application/x-cutgraph-clip")
    );
  };

  const counts = useMemo(() => {
    const kept = assets.filter(
      (a) => a.kind !== "audio" && a.kind !== "data" && !a.signals.culled
    ).length;
    const data = assets.filter((a) => a.kind === "data").length;
    const audio = assets.filter((a) => a.kind === "audio").length;
    const culled = assets.filter(
      (a) => a.kind !== "audio" && a.kind !== "data" && a.signals.culled
    ).length;
    return { kept, data, audio, culled };
  }, [assets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => {
      if (tab === "kept" && (a.kind === "audio" || a.kind === "data" || a.signals.culled)) return false;
      if (tab === "data" && a.kind !== "data") return false;
      if (tab === "audio" && a.kind !== "audio") return false;
      if (tab === "culled" && (a.kind === "audio" || a.kind === "data" || !a.signals.culled)) return false;
      if (!q) return true;
      const hay = [
        a.id,
        a.filename,
        a.signals.visual_caption ?? "",
        a.signals.tags.join(" "),
        `scene ${a.signals.scene_group}`,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [assets, tab, query]);

  const handleFetchAudio = async () => {
    const trimmed = audioUrl.trim();
    if (!trimmed) return;
    await onAddAudioUrl(trimmed);
    setAudioUrl("");
    setTab("audio");
  };

  const handleUpload = async (files: File[]) => {
    if (!onUploadFiles || files.length === 0) return;
    setUploading(true);
    try {
      await onUploadFiles(files);
      const allAudio = files.every(
        (f) => f.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(f.name)
      );
      const allData = files.every((f) => /\.(csv|json|md|txt|pdf|srt|vtt)$/i.test(f.name));
      if (allAudio) setTab("audio");
      else if (allData) setTab("data");
      else setTab("kept");
    } finally {
      setUploading(false);
    }
  };

  return (
    <aside
      className={`panel mediabin-drop-root ${osDragActive ? "drag-active" : ""}`}
      aria-label="Media Bin"
      onDragEnter={(e) => {
        if (!onUploadFiles || !isOsFileDrag(e)) return;
        e.preventDefault();
        binDragDepthRef.current += 1;
        setOsDragActive(true);
      }}
      onDragOver={(e) => {
        if (!onUploadFiles || !isOsFileDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!isOsFileDrag(e)) return;
        binDragDepthRef.current = Math.max(0, binDragDepthRef.current - 1);
        if (binDragDepthRef.current === 0) setOsDragActive(false);
      }}
      onDrop={(e) => {
        if (!onUploadFiles || !isOsFileDrag(e)) return;
        e.preventDefault();
        binDragDepthRef.current = 0;
        setOsDragActive(false);
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) void handleUpload(files);
      }}
    >
      {osDragActive && (
        <div className="agent-drop-overlay" data-testid="mediabin-drop-overlay">
          <div className="agent-drop-card">
            <Upload size={20} color="var(--accent)" />
            <div style={{ fontWeight: 700, fontSize: 13 }}>Drop to import into Media Bin</div>
            <div style={{ fontSize: 11, color: "var(--text-2)" }}>
              Videos, photos, audio tracks, or CSV datasets
            </div>
          </div>
        </div>
      )}
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.csv,.md,.txt,.json,.pdf,.srt,.vtt"
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = "";
          if (files.length > 0) void handleUpload(files);
        }}
      />
      <div className="panel-header" style={{ gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, whiteSpace: "nowrap" }}>
          <span>Media</span>
          <span style={{ color: "var(--text-3)", fontWeight: 500, fontSize: 10.5 }}>
            {assets.length}
          </span>
        </div>
        {onUploadFiles && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: "3px 7px", fontSize: 11, whiteSpace: "nowrap", flexShrink: 0 }}
            onClick={() => uploadInputRef.current?.click()}
            disabled={uploading}
            title="Upload photos, videos, audio, CSVs, or docs directly"
            data-testid="mediabin-upload-btn"
          >
            <Upload size={11} />
            {uploading ? "..." : "Upload"}
          </button>
        )}
      </div>

      <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--border)" }}>
        <div style={{ position: "relative", marginBottom: 8 }}>
          <Search
            size={13}
            style={{
              position: "absolute",
              left: 9,
              top: 8,
              color: "var(--text-3)",
            }}
          />
          <input
            type="text"
            placeholder="Search scenes, tags, filenames..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: "100%", paddingLeft: 28 }}
          />
        </div>

        <div className="pill-group" style={{ width: "100%" }}>
          <button
            className={`pill-btn ${tab === "kept" ? "active" : ""}`}
            style={{ flex: 1, fontSize: 10, padding: "4px 2px", whiteSpace: "nowrap" }}
            onClick={() => setTab("kept")}
          >
            Media {counts.kept}
          </button>
          {counts.data > 0 && (
            <button
              className={`pill-btn ${tab === "data" ? "active" : ""}`}
              style={{ flex: 1, fontSize: 10, padding: "4px 2px", whiteSpace: "nowrap" }}
              onClick={() => setTab("data")}
            >
              Data {counts.data}
            </button>
          )}
          <button
            className={`pill-btn ${tab === "audio" ? "active" : ""}`}
            style={{ flex: 1, fontSize: 10, padding: "4px 2px", whiteSpace: "nowrap" }}
            onClick={() => setTab("audio")}
          >
            Audio {counts.audio}
          </button>
          <button
            className={`pill-btn ${tab === "culled" ? "active" : ""}`}
            style={{ flex: 1, fontSize: 10, padding: "4px 2px", whiteSpace: "nowrap" }}
            onClick={() => setTab("culled")}
          >
            Culled {counts.culled}
          </button>
        </div>
      </div>

      <div className="panel-scroll">
        {filtered.length === 0 ? (
          <div className="empty-state" style={{ padding: 18 }}>
            <Sparkles size={18} color="var(--text-3)" />
            <div style={{ fontSize: 12 }}>
              {tab === "audio"
                ? "Paste a YouTube audio URL below to fetch & beat-index a soundtrack."
                : assets.length === 0
                ? "Drop photos, videos, audio, or CSVs here — or click Upload above."
                : "No matching assets in this view."}
            </div>
          </div>
        ) : tab === "data" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {filtered.map((a) => (
              <div
                key={a.id}
                className="artifact-card"
                draggable
                title={`${a.filename} — drag into Video Agent chat to reference this dataset`}
                data-testid={`media-card-${a.id}`}
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    "application/x-cutgraph-asset",
                    JSON.stringify({ id: a.id, kind: a.kind, filename: a.filename })
                  );
                  e.dataTransfer.setData("text/plain", a.id);
                  e.dataTransfer.effectAllowed = "copy";
                  window.dispatchEvent(
                    new CustomEvent("cutgraph:bin-drag", { detail: { kind: a.kind } })
                  );
                }}
                onDragEnd={() => {
                  window.dispatchEvent(new CustomEvent("cutgraph:bin-drag", { detail: null }));
                }}
                style={{
                  marginBottom: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: 5,
                  cursor: "grab",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Database size={13} color="var(--accent)" />
                  <span className="media-title" style={{ flex: 1 }}>
                    {a.filename}
                  </span>
                  <span style={{ fontSize: 10, color: "var(--green)", fontWeight: 600 }}>
                    {a.id}
                  </span>
                </div>
                {a.signals.visual_caption && (
                  <div style={{ fontSize: 11, color: "var(--text-2)", lineHeight: 1.35 }}>
                    {a.signals.visual_caption}
                  </div>
                )}
                {a.data_preview && (
                  <pre
                    style={{
                      margin: 0,
                      padding: "5px 6px",
                      borderRadius: 5,
                      background: "var(--bg-1)",
                      border: "1px solid var(--border)",
                      fontSize: 9.5,
                      color: "var(--text-3)",
                      maxHeight: 68,
                      overflow: "hidden",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {a.data_preview.split("\n").slice(0, 4).join("\n")}
                  </pre>
                )}
              </div>
            ))}
          </div>
        ) : tab === "audio" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {filtered.map((a) => (
              <div
                key={a.id}
                className="artifact-card"
                draggable
                title="Drag onto A2 ♪ track, into chat, or click Use as Soundtrack"
                data-testid={`media-card-${a.id}`}
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    "application/x-cutgraph-asset",
                    JSON.stringify({ id: a.id, kind: a.kind, filename: a.filename })
                  );
                  e.dataTransfer.setData("text/plain", a.id);
                  e.dataTransfer.effectAllowed = "copy";
                  window.dispatchEvent(
                    new CustomEvent("cutgraph:bin-drag", { detail: { kind: a.kind } })
                  );
                }}
                onDragEnd={() => {
                  window.dispatchEvent(new CustomEvent("cutgraph:bin-drag", { detail: null }));
                }}
                style={{
                  marginBottom: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: 5,
                  cursor: "grab",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Music size={14} color="var(--accent)" />
                  <span className="media-title" style={{ flex: 1 }}>
                    {a.filename}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: "var(--text-2)" }}>
                  {a.duration_sec.toFixed(0)}s
                  {a.signals.bpm ? ` · ${Math.round(a.signals.bpm)} BPM` : ""}
                  {a.signals.beats.length > 0
                    ? ` · ${a.signals.beats.length} beats`
                    : ""}
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() => onAddAssetToTimeline(a)}
                >
                  <Plus size={12} /> Use as Soundtrack
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="media-grid">
            {filtered.map((a) => (
              <div
                key={a.id}
                className={`media-card ${a.signals.culled ? "culled" : ""}`}
                draggable={!a.signals.culled}
                title={
                  a.signals.culled
                    ? a.filename
                    : `${a.filename} — drag onto V1/V2 timeline or click + Cut`
                }
                data-testid={`media-card-${a.id}`}
                onDragStart={(e) => {
                  if (a.signals.culled) return;
                  e.dataTransfer.setData(
                    "application/x-cutgraph-asset",
                    JSON.stringify({ id: a.id, kind: a.kind, filename: a.filename })
                  );
                  e.dataTransfer.setData("text/plain", a.id);
                  e.dataTransfer.effectAllowed = "copy";
                  window.dispatchEvent(
                    new CustomEvent("cutgraph:bin-drag", { detail: { kind: a.kind } })
                  );
                }}
                onDragEnd={() => {
                  window.dispatchEvent(new CustomEvent("cutgraph:bin-drag", { detail: null }));
                }}
                style={{ cursor: a.signals.culled ? undefined : "grab" }}
              >
                <div className="media-thumb-wrap">
                  {a.thumb_path ? (
                    <img
                      src={mediaUrl(a.thumb_path)}
                      alt={a.filename}
                      loading="lazy"
                      draggable={false}
                    />
                  ) : a.kind === "scene_3d" ? (
                    <div
                      style={{
                        width: "100%",
                        height: "100%",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 4,
                        background:
                          "radial-gradient(circle at 50% 42%, rgba(56,189,248,0.28), rgba(6,10,20,0.95) 72%)",
                      }}
                    >
                      <Globe size={22} color="#38bdf8" />
                      <span style={{ fontSize: 10, color: "#bae6fd", fontWeight: 700 }}>
                        3D WEBGL SCENE
                      </span>
                    </div>
                  ) : null}
                  <span className="media-badge">
                    {a.kind === "scene_3d" ? `${a.id} · 3D` : `${a.id} · S${a.signals.scene_group}`}
                  </span>
                  <span className="media-badge-right">
                    {Math.round(a.signals.quality_score)}
                  </span>
                  {a.signals.culled ? (
                    <button
                      className="media-add-btn"
                      onClick={() => onRestoreCulled(a.id)}
                    >
                      Restore
                    </button>
                  ) : (
                    <div
                      className="media-add-btn"
                      style={{ display: "flex", gap: 4, padding: 0, background: "transparent" }}
                    >
                      {onAddAssetAsPip && (
                        <button
                          style={{
                            background: "rgba(245, 182, 66, 0.92)",
                            color: "#0b0e14",
                            fontSize: 10,
                            fontWeight: 700,
                            padding: "3px 6px",
                            borderRadius: 5,
                          }}
                          onClick={() => onAddAssetAsPip(a)}
                          title="Layer as V2 Picture-in-Picture B-Roll at playhead"
                        >
                          + PiP
                        </button>
                      )}
                      <button
                        style={{
                          background: "#f4f4f6",
                          color: "#09090b",
                          fontSize: 10.5,
                          fontWeight: 600,
                          padding: "3px 7px",
                          borderRadius: 5,
                        }}
                        onClick={() => onAddAssetToTimeline(a)}
                      >
                        + Cut
                      </button>
                    </div>
                  )}
                </div>
                <div className="media-meta">
                  <div className="media-title" title={a.filename}>
                    {a.filename}
                  </div>
                  <div className="media-caption">
                    {a.signals.culled
                      ? a.signals.cull_reason || "Culled"
                      : a.signals.visual_caption ||
                        `${a.signals.orientation} · sharp ${Math.round(
                          a.signals.sharpness
                        )}`}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div
        style={{
          padding: "8px 10px",
          borderTop: "1px solid var(--border)",
          display: "flex",
          gap: 6,
        }}
      >
        <input
          type="text"
          placeholder="YouTube audio URL..."
          value={audioUrl}
          onChange={(e) => setAudioUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleFetchAudio();
          }}
          style={{ flex: 1, fontSize: 11.5 }}
          disabled={busyAudio}
        />
        <button
          className="btn btn-sm"
          onClick={() => void handleFetchAudio()}
          disabled={busyAudio || !audioUrl.trim()}
          title="Download & beat-index audio via yt-dlp"
        >
          <Music size={12} />
          {busyAudio ? "..." : "Fetch"}
        </button>
      </div>
    </aside>
  );
});
