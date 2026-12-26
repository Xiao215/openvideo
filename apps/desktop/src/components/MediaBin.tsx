import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Database,
  Download,
  Film,
  Globe,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  Play,
  Plus,
  Search,
  Sparkles,
  Square,
  Upload,
} from "lucide-react";
import {
  parseTimeRangeHint,
  type MediaAsset,
  type ResourceCandidate,
} from "@video-editor/shared";
import { mediaUrl, searchOnlineResources } from "../api/studioApi";

interface MediaBinProps {
  assets: MediaAsset[];
  onAddAssetToTimeline: (asset: MediaAsset) => void;
  onAddAssetAsPip?: (asset: MediaAsset) => void;
  onAddAudioUrl: (url: string) => Promise<void>;
  onImportOnlineResource?: (params: {
    url: string;
    kind?: "auto" | "audio" | "video" | "photo";
    title?: string;
    source?: string;
    creator?: string;
    license?: string;
    pageUrl?: string;
    startSec?: number;
    endSec?: number;
  }) => Promise<MediaAsset | null>;
  onRestoreCulled: (assetId: string) => void;
  onUploadFiles?: (files: File[]) => Promise<void>;
  busyAudio: boolean;
}

export const MediaBin = memo(function MediaBin({
  assets,
  onAddAssetToTimeline,
  onAddAssetAsPip,
  onAddAudioUrl,
  onImportOnlineResource,
  onRestoreCulled,
  onUploadFiles,
  busyAudio,
}: MediaBinProps) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"kept" | "data" | "audio" | "online" | "culled">("kept");
  const [onlineKind, setOnlineKind] = useState<"audio_bgm" | "video" | "photo" | "audio_sfx" | "url">("audio_bgm");
  const [onlineQuery, setOnlineQuery] = useState("");
  const [urlMode, setUrlMode] = useState<"video" | "audio">("audio");
  const [urlRange, setUrlRange] = useState("");
  const [onlineResults, setOnlineResults] = useState<ResourceCandidate[]>([]);
  const [searchingOnline, setSearchingOnline] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [osDragActive, setOsDragActive] = useState(false);
  const [playingPreviewId, setPlayingPreviewId] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const binDragDepthRef = useRef(0);

  const stopAudioPreview = () => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.currentTime = 0;
      previewAudioRef.current = null;
    }
    setPlayingPreviewId(null);
  };

  const toggleAudioPreview = (cand: ResourceCandidate) => {
    if (!cand.previewUrl) return;
    if (playingPreviewId === cand.id) {
      stopAudioPreview();
      return;
    }
    stopAudioPreview();
    const audio = new Audio(cand.previewUrl);
    audio.volume = 0.7;
    audio.onended = () => setPlayingPreviewId(null);
    audio.onerror = () => setPlayingPreviewId(null);
    previewAudioRef.current = audio;
    setPlayingPreviewId(cand.id);
    void audio.play().catch(() => setPlayingPreviewId(null));
  };

  useEffect(() => () => stopAudioPreview(), []);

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

  const handleOnlineSearch = async () => {
    const q = onlineQuery.trim();
    if (!q) return;
    setOnlineError(null);
    if (onlineKind === "url") {
      if (!onImportOnlineResource) {
        await onAddAudioUrl(q);
        setOnlineQuery("");
        setTab("audio");
        return;
      }
      setImportingId("__url__");
      try {
        const range = parseTimeRangeHint(urlRange.trim());
        const added = await onImportOnlineResource({
          url: q,
          kind: urlMode,
          source: /bilibili|b23\.tv/i.test(q) ? "bilibili" : "youtube",
          startSec: range.startSec,
          endSec: range.endSec,
        });
        if (added) {
          setOnlineQuery("");
          setUrlRange("");
          setTab(added.kind === "audio" ? "audio" : "kept");
        }
      } finally {
        setImportingId(null);
      }
      return;
    }

    setSearchingOnline(true);
    try {
      const pexelsKey = (() => {
        try {
          return localStorage.getItem("openvideo.pexelsKey") || "";
        } catch {
          return "";
        }
      })();
      const pixabayKey = (() => {
        try {
          return localStorage.getItem("openvideo.pixabayKey") || "";
        } catch {
          return "";
        }
      })();
      const res = await searchOnlineResources({
        kind: onlineKind,
        query: q,
        orientation: "landscape",
        limit: 8,
        pexelsKey,
        pixabayKey,
      });
      setOnlineResults(res.candidates);
      if (res.candidates.length === 0) {
        setOnlineError("No matching results — try simpler English keywords.");
      }
    } catch (err) {
      setOnlineError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setSearchingOnline(false);
    }
  };

  const handleImportCandidate = async (cand: ResourceCandidate) => {
    if (!onImportOnlineResource) return;
    stopAudioPreview();
    setImportingId(cand.id);
    setOnlineError(null);
    try {
      const added = await onImportOnlineResource({
        url: cand.downloadUrl,
        kind: cand.kind,
        title: cand.title,
        source: cand.source,
        creator: cand.creator,
        license: cand.license,
        pageUrl: cand.pageUrl,
        startSec: cand.clipStartSec,
        endSec: cand.clipEndSec,
      });
      if (added) {
        setTab(added.kind === "audio" ? "audio" : "kept");
      }
    } finally {
      setImportingId(null);
    }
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
            className={`pill-btn ${tab === "online" ? "active" : ""}`}
            style={{ flex: 1, fontSize: 10, padding: "4px 2px", whiteSpace: "nowrap" }}
            onClick={() => setTab("online")}
            data-testid="mediabin-online-tab"
            title="Search royalty-free BGM, stock video, photos, SFX or import YouTube/Bilibili URLs"
          >
            Online
          </button>
          {counts.culled > 0 && (
            <button
              className={`pill-btn ${tab === "culled" ? "active" : ""}`}
              style={{ flex: 1, fontSize: 10, padding: "4px 2px", whiteSpace: "nowrap" }}
              onClick={() => setTab("culled")}
            >
              Culled {counts.culled}
            </button>
          )}
        </div>
      </div>

      <div className="panel-scroll">
        {tab === "online" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "2px 0" }}>
            <div className="pill-group" style={{ width: "100%" }}>
              {(
                [
                  ["audio_bgm", "BGM"],
                  ["video", "Video"],
                  ["photo", "Photo"],
                  ["audio_sfx", "SFX"],
                  ["url", "URL"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  className={`pill-btn ${onlineKind === k ? "active" : ""}`}
                  style={{ flex: 1, fontSize: 10, padding: "4px 2px" }}
                  onClick={() => {
                    setOnlineKind(k);
                    setOnlineError(null);
                  }}
                  data-testid={`online-kind-${k}`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div style={{ display: "flex", gap: 5 }}>
              <input
                type="text"
                placeholder={
                  onlineKind === "url"
                    ? "YouTube / Bilibili / direct URL..."
                    : onlineKind === "audio_bgm"
                    ? "dark documentary ambient..."
                    : onlineKind === "audio_sfx"
                    ? "rain ambience, typing, whoosh..."
                    : onlineKind === "photo"
                    ? "Wall Street, Tokyo skyline..."
                    : "Tokyo rain night street B-roll..."
                }
                value={onlineQuery}
                onChange={(e) => setOnlineQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleOnlineSearch();
                }}
                style={{ flex: 1, fontSize: 11.5 }}
                data-testid="online-search-input"
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleOnlineSearch()}
                disabled={searchingOnline || importingId !== null || busyAudio || !onlineQuery.trim()}
                data-testid="online-search-submit"
              >
                {searchingOnline || importingId === "__url__" ? (
                  <Loader2 size={12} className="spin-live" />
                ) : onlineKind === "url" ? (
                  <Download size={12} />
                ) : (
                  <Search size={12} />
                )}
              </button>
            </div>

            {onlineKind === "url" && (
              <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                <div className="pill-group" style={{ flexShrink: 0 }}>
                  <button
                    type="button"
                    className={`pill-btn ${urlMode === "audio" ? "active" : ""}`}
                    style={{ fontSize: 10, padding: "3px 7px" }}
                    onClick={() => setUrlMode("audio")}
                  >
                    Audio
                  </button>
                  <button
                    type="button"
                    className={`pill-btn ${urlMode === "video" ? "active" : ""}`}
                    style={{ fontSize: 10, padding: "3px 7px" }}
                    onClick={() => setUrlMode("video")}
                  >
                    Video
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="Optional clip e.g. 0:10-0:24"
                  value={urlRange}
                  onChange={(e) => setUrlRange(e.target.value)}
                  style={{ flex: 1, fontSize: 11 }}
                  data-testid="online-url-range"
                />
              </div>
            )}

            {onlineError && (
              <div style={{ fontSize: 11, color: "var(--amber)", padding: "2px 2px" }}>
                {onlineError}
              </div>
            )}

            {onlineKind !== "url" && onlineResults.length === 0 && !searchingOnline && (
              <div className="empty-state" style={{ padding: 14 }}>
                <Link2 size={16} color="var(--text-3)" />
                <div style={{ fontSize: 11.5 }}>
                  Search Openverse, Wikimedia, NASA & stock clips — or ask the Video Agent directly in chat.
                </div>
              </div>
            )}

            {onlineKind !== "url" && onlineResults.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }} data-testid="online-results-list">
                {onlineResults.map((cand) => (
                  <div
                    key={cand.id}
                    className="artifact-card"
                    style={{
                      marginBottom: 0,
                      display: "flex",
                      flexDirection: "column",
                      gap: 5,
                    }}
                  >
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      {cand.kind === "audio" && cand.previewUrl ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{
                            width: 34,
                            height: 32,
                            padding: 0,
                            justifyContent: "center",
                            flexShrink: 0,
                            borderColor:
                              playingPreviewId === cand.id
                                ? "var(--green)"
                                : "var(--border)",
                            color:
                              playingPreviewId === cand.id
                                ? "var(--green)"
                                : "var(--text-2)",
                          }}
                          onClick={() => toggleAudioPreview(cand)}
                          title={playingPreviewId === cand.id ? "Stop preview" : "Preview audio"}
                          data-testid={`online-preview-${cand.id}`}
                        >
                          {playingPreviewId === cand.id ? (
                            <Square size={11} fill="currentColor" />
                          ) : (
                            <Play size={12} fill="currentColor" />
                          )}
                        </button>
                      ) : cand.thumbnailUrl ? (
                        <img
                          src={cand.thumbnailUrl}
                          alt={cand.title}
                          style={{
                            width: 48,
                            height: 32,
                            objectFit: "cover",
                            borderRadius: 4,
                            flexShrink: 0,
                            background: "var(--bg-1)",
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            width: 36,
                            height: 32,
                            borderRadius: 4,
                            background: "var(--bg-1)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {cand.kind === "audio" ? (
                            <Music size={14} color="var(--green)" />
                          ) : cand.kind === "photo" ? (
                            <ImageIcon size={14} color="var(--accent)" />
                          ) : (
                            <Film size={14} color="var(--accent)" />
                          )}
                        </div>
                      )}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="media-title" title={cand.title}>
                          {cand.title}
                        </div>
                        <div style={{ fontSize: 10, color: "var(--text-3)" }}>
                          {cand.source}
                          {cand.durationSec ? ` · ${Math.round(cand.durationSec)}s` : ""}
                          {cand.width && cand.height ? ` · ${cand.width}×${cand.height}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flexShrink: 0, fontSize: 10.5, padding: "3px 7px" }}
                        disabled={importingId !== null || busyAudio}
                        onClick={() => void handleImportCandidate(cand)}
                        data-testid={`online-import-${cand.id}`}
                      >
                        {importingId === cand.id ? (
                          <Loader2 size={11} className="spin-live" />
                        ) : (
                          <>
                            <Plus size={11} /> Import
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : filtered.length === 0 ? (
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
                {a.attribution && (
                  <div
                    style={{
                      fontSize: 10,
                      color: "var(--text-3)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={`${a.attribution.creator ? `${a.attribution.creator} · ` : ""}${a.attribution.source}${a.attribution.license ? ` (${a.attribution.license})` : ""}`}
                  >
                    Source: {a.attribution.source}
                    {a.attribution.license ? ` · ${a.attribution.license}` : ""}
                  </div>
                )}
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
                      : a.attribution
                      ? `${a.attribution.source}${a.attribution.license ? ` · ${a.attribution.license}` : ""}`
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
    </aside>
  );
});
