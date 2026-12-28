import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Database,
  Download,
  Eye,
  Film,
  Globe,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mic,
  Music,
  Pause,
  Play,
  Plus,
  Search,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  parseTimeRangeHint,
  type MediaAsset,
  type ResourceCandidate,
} from "@video-editor/shared";
import { mediaUrl, searchOnlineResources } from "../api/studioApi";
import { AudioWaveformCanvas } from "./AudioWaveformCanvas";
import { MediaPreviewModal } from "./MediaPreviewModal";

export interface PendingMediaUpload {
  id: string;
  filename: string;
  kind: "video" | "photo" | "audio" | "data";
  previewUrl?: string;
}

interface MediaBinProps {
  assets: MediaAsset[];
  pendingUploads?: PendingMediaUpload[];
  onAddAssetToTimeline: (asset: MediaAsset) => void;
  onAddSubclipToTimeline?: (asset: MediaAsset, startSec: number, durationSec: number) => void;
  onAddAssetAsPip?: (asset: MediaAsset) => void;
  onDeleteAsset?: (asset: MediaAsset) => void | Promise<void>;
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
  pexelsApiKey?: string;
  pixabayApiKey?: string;
  busyAudio: boolean;
}

function formatSourceLabel(raw?: string | null): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const lower = s.toLowerCase();
  if (lower === "youtube") return "YouTube";
  if (lower === "bilibili") return "Bilibili";
  if (lower === "pexels") return "Pexels";
  if (lower === "pixabay") return "Pixabay";
  if (lower === "wikimedia" || lower === "wikimedia_commons") return "Wikimedia";
  if (lower === "freesound") return "Freesound";
  if (lower === "internet_archive" || lower === "archive") return "Archive";
  if (lower === "openverse") return "Openverse";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function looksLikeMediaUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  return (
    /^https?:\/\//i.test(s) ||
    /(?:youtube\.com|youtu\.be|bilibili\.com|b23\.tv)\//i.test(s)
  );
}

export const MediaBin = memo(function MediaBin({
  assets,
  pendingUploads = [],
  onAddAssetToTimeline,
  onAddSubclipToTimeline,
  onAddAssetAsPip,
  onDeleteAsset,
  onAddAudioUrl,
  onImportOnlineResource,
  onRestoreCulled,
  onUploadFiles,
  pexelsApiKey = "",
  pixabayApiKey = "",
  busyAudio,
}: MediaBinProps) {
  const [query, setQuery] = useState("");
  const [dailiesFilter, setDailiesFilter] = useState<"all" | "hero" | "speech">("all");
  const [tab, setTab] = useState<"video" | "audio">("video");
  const [tabDir, setTabDir] = useState<"none" | "left" | "right">("none");
  const [showCulled, setShowCulled] = useState(false);

  // Unified "+ Add" popover & inline "Import from Web" drawer
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [webImportOpen, setWebImportOpen] = useState(false);
  const [webViewDir, setWebViewDir] = useState<"none" | "left" | "right">("none");

  const selectTab = (next: "video" | "audio") => {
    if (next === tab) return;
    setTabDir(next === "audio" ? "right" : "left");
    setTab(next);
  };
  const [webKind, setWebKind] = useState<"video" | "photo" | "audio_bgm" | "audio_sfx">("video");
  const [webQuery, setWebQuery] = useState("");
  const [urlMode, setUrlMode] = useState<"video" | "audio">("audio");
  const [urlRange, setUrlRange] = useState("");
  const [webResults, setWebResults] = useState<ResourceCandidate[]>([]);
  const [searchingWeb, setSearchingWeb] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [webError, setWebError] = useState<string | null>(null);

  const [osDragActive, setOsDragActive] = useState(false);
  const prevPendingCountRef = useRef(0);
  const [playingPreviewId, setPlayingPreviewId] = useState<string | null>(null);
  const [audioPlayProgress, setAudioPlayProgress] = useState<{ id: string; cur: number; dur: number } | null>(null);
  const [scrubbingAudioId, setScrubbingAudioId] = useState<string | null>(null);
  const [scrubHover, setScrubHover] = useState<{ id: string; frac: number } | null>(null);
  const [previewAsset, setPreviewAsset] = useState<MediaAsset | null>(null);
  const [cardCtxMenu, setCardCtxMenu] = useState<{ asset: MediaAsset; x: number; y: number } | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const pausedAudioPosRef = useRef<Record<string, number>>({});
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const webInputRef = useRef<HTMLInputElement | null>(null);
  const binDragDepthRef = useRef(0);

  const isUrlInput = useMemo(() => looksLikeMediaUrl(webQuery), [webQuery]);

  const stopAudioPreview = (resetPosForId?: string) => {
    const prev = previewAudioRef.current;
    if (prev) {
      if (!resetPosForId && playingPreviewId) {
        pausedAudioPosRef.current[playingPreviewId] = prev.currentTime || 0;
      }
      prev.onended = null;
      prev.onerror = null;
      prev.ontimeupdate = null;
      prev.onloadedmetadata = null;
      prev.pause();
      prev.currentTime = 0;
      previewAudioRef.current = null;
    }
    if (resetPosForId) {
      delete pausedAudioPosRef.current[resetPosForId];
    }
    setPlayingPreviewId(null);
    if (resetPosForId) {
      setAudioPlayProgress(null);
    }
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
    audio.onended = () => {
      if (previewAudioRef.current !== audio) return;
      stopAudioPreview();
    };
    audio.onerror = () => {
      if (previewAudioRef.current !== audio) return;
      stopAudioPreview();
    };
    previewAudioRef.current = audio;
    setPlayingPreviewId(cand.id);
    void audio.play().catch(() => {
      if (previewAudioRef.current !== audio) return;
      stopAudioPreview();
    });
  };

  const toggleLocalAudioPreview = (asset: MediaAsset, seekFrac?: number) => {
    const isSame = playingPreviewId === asset.id && previewAudioRef.current;
    if (isSame && seekFrac !== undefined) {
      const dur = previewAudioRef.current!.duration || asset.duration_sec || 1;
      const target = Math.max(0, Math.min(dur, seekFrac * dur));
      previewAudioRef.current!.currentTime = target;
      pausedAudioPosRef.current[asset.id] = target;
      setAudioPlayProgress({ id: asset.id, cur: target, dur });
      return;
    }
    if (isSame) {
      const cur = previewAudioRef.current!.currentTime || 0;
      const dur = previewAudioRef.current!.duration || asset.duration_sec || 1;
      pausedAudioPosRef.current[asset.id] = cur;
      setAudioPlayProgress({ id: asset.id, cur, dur });
      stopAudioPreview();
      return;
    }
    stopAudioPreview();
    const audio = new Audio(mediaUrl(asset.path));
    audio.volume = 0.8;
    const estDur = asset.duration_sec || 1;
    const resumeSec =
      seekFrac !== undefined
        ? Math.max(0, Math.min(estDur, seekFrac * estDur))
        : Math.max(0, Math.min(estDur, pausedAudioPosRef.current[asset.id] ?? 0));
    const syncProgress = () => {
      if (previewAudioRef.current !== audio) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : estDur;
      pausedAudioPosRef.current[asset.id] = audio.currentTime;
      setAudioPlayProgress({ id: asset.id, cur: audio.currentTime, dur });
    };
    audio.ontimeupdate = syncProgress;
    audio.onloadedmetadata = () => {
      if (previewAudioRef.current !== audio) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : estDur;
      if (resumeSec > 0 && resumeSec < dur - 0.15) {
        audio.currentTime = resumeSec;
      }
      syncProgress();
    };
    audio.onended = () => {
      if (previewAudioRef.current !== audio) return;
      stopAudioPreview(asset.id);
    };
    audio.onerror = () => {
      if (previewAudioRef.current !== audio) return;
      stopAudioPreview(asset.id);
    };
    previewAudioRef.current = audio;
    setPlayingPreviewId(asset.id);
    setAudioPlayProgress({ id: asset.id, cur: resumeSec, dur: estDur });
    void audio.play().catch(() => {
      if (previewAudioRef.current !== audio) return;
      stopAudioPreview(asset.id);
    });
  };

  useEffect(() => {
    if (!cardCtxMenu) return;
    const close = () => setCardCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [cardCtxMenu]);

  useEffect(() => () => stopAudioPreview(), []);

  useEffect(() => {
    const onImportMedia = () => {
      setAddMenuOpen(false);
      if (onUploadFiles) {
        uploadInputRef.current?.click();
      }
    };
    const onOpenWebImport = () => {
      setAddMenuOpen(false);
      setWebError(null);
      setWebViewDir("right");
      setWebImportOpen(true);
      setTimeout(() => webInputRef.current?.focus(), 20);
    };
    window.addEventListener("cutgraph:import-media", onImportMedia);
    window.addEventListener("cutgraph:open-web-import", onOpenWebImport);
    return () => {
      window.removeEventListener("cutgraph:import-media", onImportMedia);
      window.removeEventListener("cutgraph:open-web-import", onOpenWebImport);
    };
  }, [onUploadFiles]);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAddMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [addMenuOpen]);

  const isOsFileDrag = (e: React.DragEvent) => {
    const types = Array.from(e.dataTransfer.types || []);
    return (
      types.includes("Files") &&
      !types.includes("application/x-cutgraph-asset") &&
      !types.includes("application/x-cutgraph-clip")
    );
  };

  const pendingVisual = useMemo(
    () => pendingUploads.filter((p) => p.kind === "video" || p.kind === "photo"),
    [pendingUploads]
  );
  const pendingAudio = useMemo(
    () => pendingUploads.filter((p) => p.kind === "audio"),
    [pendingUploads]
  );
  const pendingData = useMemo(
    () => pendingUploads.filter((p) => p.kind === "data"),
    [pendingUploads]
  );

  useEffect(() => {
    if (pendingUploads.length > prevPendingCountRef.current) {
      setWebImportOpen(false);
      const allAudio = pendingUploads.every((p) => p.kind === "audio");
      setTab(allAudio ? "audio" : "video");
    }
    prevPendingCountRef.current = pendingUploads.length;
  }, [pendingUploads]);

  const counts = useMemo(() => {
    const visual =
      assets.filter((a) => a.kind !== "audio" && !a.signals.culled).length +
      pendingVisual.length +
      pendingData.length;
    const audio = assets.filter((a) => a.kind === "audio").length + pendingAudio.length;
    const culled = assets.filter(
      (a) => a.kind !== "audio" && a.kind !== "data" && a.signals.culled
    ).length;
    return { visual, audio, culled };
  }, [assets, pendingVisual.length, pendingData.length, pendingAudio.length]);

  const matchesFilter = (a: MediaAsset, q: string) => {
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
  };

  const dailiesCounts = useMemo(() => {
    const visualAssets = assets.filter((a) => a.kind !== "audio" && a.kind !== "data" && !a.signals.culled);
    const hero = visualAssets.filter((a) => a.signals.usability === "hero").length;
    const speech = visualAssets.filter(
      (a) => a.signals.audio_class === "speech" || Boolean(a.signals.transcript)
    ).length;
    return { hero, speech };
  }, [assets]);

  const filteredVisual = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => {
      if (a.kind === "audio" || a.kind === "data" || a.signals.culled) return false;
      if (dailiesFilter === "hero" && a.signals.usability !== "hero") return false;
      if (
        dailiesFilter === "speech" &&
        a.signals.audio_class !== "speech" &&
        !a.signals.transcript
      ) {
        return false;
      }
      return matchesFilter(a, q);
    });
  }, [assets, query, dailiesFilter]);

  const filteredData = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => a.kind === "data" && matchesFilter(a, q));
  }, [assets, query]);

  const filteredCulled = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter(
      (a) => a.kind !== "audio" && a.kind !== "data" && a.signals.culled && matchesFilter(a, q)
    );
  }, [assets, query]);

  const filteredAudio = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => a.kind === "audio" && matchesFilter(a, q));
  }, [assets, query]);

  const openWebImport = () => {
    setAddMenuOpen(false);
    setWebError(null);
    setWebKind(tab === "audio" ? "audio_bgm" : "video");
    setUrlMode(tab === "audio" ? "audio" : "video");
    setWebViewDir("right");
    setWebImportOpen(true);
    setTimeout(() => webInputRef.current?.focus(), 20);
  };

  const closeWebImport = () => {
    stopAudioPreview();
    setWebViewDir("left");
    setWebImportOpen(false);
    setWebError(null);
  };

  const handleWebSubmit = async () => {
    const q = webQuery.trim();
    if (!q) return;
    setWebError(null);

    if (looksLikeMediaUrl(q)) {
      if (!onImportOnlineResource) {
        await onAddAudioUrl(q);
        setWebQuery("");
        setWebViewDir("left");
        setWebImportOpen(false);
        setTabDir("none");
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
          setWebQuery("");
          setUrlRange("");
          setWebViewDir("left");
          setWebImportOpen(false);
          setTabDir("none");
          setTab(added.kind === "audio" ? "audio" : "video");
        }
      } catch (err) {
        setWebError(err instanceof Error ? err.message : "Import failed");
      } finally {
        setImportingId(null);
      }
      return;
    }

    setSearchingWeb(true);
    try {
      const res = await searchOnlineResources({
        kind: webKind,
        query: q,
        orientation: "landscape",
        limit: 8,
        pexelsKey: pexelsApiKey || "",
        pixabayKey: pixabayApiKey || "",
      });
      setWebResults(res.candidates);
      if (res.candidates.length === 0) {
        setWebError("No results found — try simpler keywords.");
      }
    } catch (err) {
      setWebError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setSearchingWeb(false);
    }
  };

  const handleImportCandidate = async (cand: ResourceCandidate) => {
    if (!onImportOnlineResource) return;
    stopAudioPreview();
    setImportingId(cand.id);
    setWebError(null);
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
        setWebImportOpen(false);
        setTab(added.kind === "audio" ? "audio" : "video");
      }
    } catch (err) {
      setWebError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImportingId(null);
    }
  };

  const handleUpload = async (files: File[]) => {
    if (!onUploadFiles || files.length === 0) return;
    const allAudio = files.every(
      (f) => f.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(f.name)
    );
    setWebImportOpen(false);
    setTab(allAudio ? "audio" : "video");
    await onUploadFiles(files);
  };

  const renderPendingVisualCard = (p: PendingMediaUpload) => (
    <div
      key={p.id}
      className="media-card pending-upload"
      data-testid={`media-card-pending-${p.id}`}
      title={`Loading ${p.filename}…`}
    >
      <div className="media-thumb-wrap">
        {p.previewUrl ? (
          <img
            src={p.previewUrl}
            alt={p.filename}
            draggable={false}
            className="media-pending-thumb"
          />
        ) : (
          <div className="media-pending-placeholder" />
        )}
        <div className="media-pending-veil">
          <Loader2 size={15} className="spin-live" />
          <span>Loading…</span>
        </div>
        <span className="media-badge">
          {p.kind === "photo" ? "Photo" : "Video"}
        </span>
      </div>
      <div className="media-meta">
        <div className="media-title" title={p.filename}>
          {p.filename}
        </div>
        <div className="media-caption">Adding to project…</div>
      </div>
    </div>
  );

  const renderMediaCard = (a: MediaAsset) => (
    <div
      key={a.id}
      className={`media-card ${a.signals.culled ? "culled" : ""}`}
      draggable={!a.signals.culled}
      title={
        a.signals.culled
          ? a.filename
          : `${a.filename}${
              a.attribution
                ? ` · ${formatSourceLabel(a.attribution.source)}${a.attribution.license ? ` (${a.attribution.license})` : ""}`
                : ""
            } — click to preview · drag to timeline · right-click for actions`
      }
      data-testid={`media-card-${a.id}`}
      onClick={() => {
        if (a.kind === "scene_3d") return;
        stopAudioPreview();
        setPreviewAsset(a);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setCardCtxMenu({ asset: a, x: e.clientX, y: e.clientY });
      }}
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
              3D SCENE
            </span>
          </div>
        ) : null}
        <span className="media-badge">
          {a.kind === "scene_3d" ? `${a.id} · 3D` : `${a.id} · S${a.signals.scene_group}`}
        </span>
        <span className="media-badge-right">
          {Math.round(a.signals.quality_score)}
        </span>
        {!a.signals.culled && (
          <div className="media-dailies-strip">
            {a.signals.usability === "hero" && (
              <span className="media-dailies-chip hero" title={a.signals.usability_reason || "Hero shot"}>
                <Star size={9} fill="currentColor" aria-hidden="true" /> Hero
              </span>
            )}
            {a.signals.usability === "reject" && (
              <span className="media-dailies-chip reject" title={a.signals.usability_reason || "Low usability"}>
                Skip
              </span>
            )}
            {typeof a.signals.camera_stability === "number" && a.signals.camera_stability < 45 && (
              <span className="media-dailies-chip shaky" title={`Measured stability ${Math.round(a.signals.camera_stability)}/100`}>
                Shaky
              </span>
            )}
            {a.signals.audio_class === "speech" && (
              <span className="media-dailies-chip speech" title="Detected speech audio">
                Speech
              </span>
            )}
          </div>
        )}
        {a.signals.culled && (
          <button
            className="media-add-btn"
            onClick={(e) => {
              e.stopPropagation();
              onRestoreCulled(a.id);
            }}
          >
            Restore
          </button>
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
            ? [
                a.duration_sec > 0 ? `${Math.round(a.duration_sec)}s` : null,
                formatSourceLabel(a.attribution.source),
              ]
                .filter(Boolean)
                .join(" · ")
            : a.signals.visual_caption ||
              `${a.duration_sec > 0 ? `${Math.round(a.duration_sec)}s · ` : ""}${a.signals.orientation}`}
        </div>
      </div>
    </div>
  );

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
            <div style={{ fontWeight: 700, fontSize: 13 }}>Drop to add media</div>
            <div style={{ fontSize: 11, color: "var(--text-2)" }}>
              Videos, photos, audio, or data files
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
          {assets.length > 0 && (
            <span style={{ color: "var(--text-3)", fontWeight: 500, fontSize: 10.5 }}>
              {assets.length}
            </span>
          )}
        </div>

        <div ref={addMenuRef} style={{ position: "relative", flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: "3px 8px", fontSize: 11, whiteSpace: "nowrap" }}
            onClick={() => setAddMenuOpen((v) => !v)}
            title="Upload local files or import from URL / stock"
            aria-expanded={addMenuOpen}
            data-testid="mediabin-add-btn"
          >
            <Plus size={12} />
            Add
          </button>

          {addMenuOpen && (
            <div className="mediabin-add-menu" role="menu" data-testid="mediabin-add-menu">
              {onUploadFiles && (
                <button
                  type="button"
                  role="menuitem"
                  className="mediabin-add-item"
                  onClick={() => {
                    setAddMenuOpen(false);
                    uploadInputRef.current?.click();
                  }}
                  data-testid="mediabin-upload-btn"
                >
                  <Upload size={13} color="var(--text-2)" style={{ flexShrink: 0 }} />
                  <div className="mediabin-add-item-text">
                    <span className="mediabin-add-item-title">Upload Files…</span>
                    <span className="mediabin-add-item-sub">Video, photo, audio, CSV</span>
                  </div>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="mediabin-add-item"
                onClick={openWebImport}
                data-testid="mediabin-web-import-btn"
              >
                <Globe size={13} color="var(--text-2)" style={{ flexShrink: 0 }} />
                <div className="mediabin-add-item-text">
                  <span className="mediabin-add-item-title">Import from Web…</span>
                  <span className="mediabin-add-item-sub">YouTube / URL or stock search</span>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>

      {webImportOpen ? (
        <div
          key="web-import"
          className={`mediabin-view-pane${webViewDir !== "none" ? ` ui-tab-panel ui-tab-panel--${webViewDir}` : ""}`}
        >
          <div className="mediabin-subbar">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ padding: "2px 6px", fontSize: 11 }}
              onClick={closeWebImport}
              data-testid="mediabin-web-back"
            >
              <ArrowLeft size={12} /> Back
            </button>
            <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text-2)" }}>
              Import from Web
            </span>
          </div>

          <div className="panel-scroll">
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", gap: 5 }}>
                <input
                  ref={webInputRef}
                  type="text"
                  placeholder="Paste URL or search stock & music..."
                  value={webQuery}
                  onChange={(e) => setWebQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleWebSubmit();
                  }}
                  style={{ flex: 1, fontSize: 11.5 }}
                  data-testid="online-search-input"
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleWebSubmit()}
                  disabled={searchingWeb || importingId !== null || busyAudio || !webQuery.trim()}
                  title={isUrlInput ? "Download from URL" : "Search stock & royalty-free media"}
                  data-testid="online-search-submit"
                >
                  {searchingWeb || importingId === "__url__" ? (
                    <Loader2 size={12} className="spin-live" />
                  ) : isUrlInput ? (
                    <Download size={12} />
                  ) : (
                    <Search size={12} />
                  )}
                </button>
              </div>

              {isUrlInput ? (
                <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                  <div className="pill-group" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      className={`pill-btn ${urlMode === "video" ? "active" : ""}`}
                      style={{ fontSize: 10.5, padding: "3px 8px" }}
                      onClick={() => setUrlMode("video")}
                    >
                      Video
                    </button>
                    <button
                      type="button"
                      className={`pill-btn ${urlMode === "audio" ? "active" : ""}`}
                      style={{ fontSize: 10.5, padding: "3px 8px" }}
                      onClick={() => setUrlMode("audio")}
                    >
                      Audio
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="Clip range e.g. 0:10-0:24"
                    value={urlRange}
                    onChange={(e) => setUrlRange(e.target.value)}
                    style={{ flex: 1, fontSize: 11 }}
                    data-testid="online-url-range"
                  />
                </div>
              ) : (
                <div className="pill-group" style={{ width: "100%" }}>
                  {(
                    [
                      ["video", "Video"],
                      ["photo", "Photo"],
                      ["audio_bgm", "Music"],
                      ["audio_sfx", "SFX"],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      className={`pill-btn ${webKind === k ? "active" : ""}`}
                      style={{ flex: 1, fontSize: 10.5, padding: "4px 2px" }}
                      onClick={() => {
                        setWebKind(k);
                        setWebError(null);
                      }}
                      data-testid={`online-kind-${k}`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}

              {webError && (
                <div style={{ fontSize: 11, color: "var(--amber)", padding: "2px 2px" }}>
                  {webError}
                </div>
              )}

              {!isUrlInput && webResults.length === 0 && !searchingWeb && (
                <div className="empty-state" style={{ padding: "20px 12px" }}>
                  <Globe size={16} color="var(--text-3)" />
                  <div style={{ fontSize: 11.5 }}>
                    Paste a YouTube / Bilibili link, or search royalty-free clips, photos, and music.
                  </div>
                </div>
              )}

              {!isUrlInput && webResults.length > 0 && (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 6 }}
                  data-testid="online-results-list"
                >
                  {webResults.map((cand) => (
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
                                playingPreviewId === cand.id ? "var(--green)" : "var(--border)",
                              color:
                                playingPreviewId === cand.id ? "var(--green)" : "var(--text-2)",
                            }}
                            onClick={() => toggleAudioPreview(cand)}
                            title={playingPreviewId === cand.id ? "Stop preview" : "Preview audio"}
                            aria-label={
                              playingPreviewId === cand.id
                                ? `Stop preview of ${cand.title}`
                                : `Preview ${cand.title}`
                            }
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
                          aria-label={
                            importingId === cand.id
                              ? `Importing ${cand.title}`
                              : `Add ${cand.title} to project`
                          }
                          data-testid={`online-import-${cand.id}`}
                        >
                          {importingId === cand.id ? (
                            <Loader2 size={11} className="spin-live" />
                          ) : (
                            <>
                              <Plus size={11} /> Add
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          key="library"
          className={`mediabin-view-pane${webViewDir !== "none" ? ` ui-tab-panel ui-tab-panel--${webViewDir}` : ""}`}
        >
          <div className="mediabin-controls">
            <div className="pill-group" style={{ width: "100%" }}>
              <button
                type="button"
                className={`pill-btn ${tab === "video" ? "active" : ""}`}
                style={{ flex: 1, fontSize: 11, padding: "4px 4px", whiteSpace: "nowrap" }}
                onClick={() => selectTab("video")}
                data-testid="mediabin-video-tab"
              >
                Video{counts.visual > 0 ? ` ${counts.visual}` : ""}
              </button>
              <button
                type="button"
                className={`pill-btn ${tab === "audio" ? "active" : ""}`}
                style={{ flex: 1, fontSize: 11, padding: "4px 4px", whiteSpace: "nowrap" }}
                onClick={() => selectTab("audio")}
                data-testid="mediabin-audio-tab"
              >
                Audio{counts.audio > 0 ? ` ${counts.audio}` : ""}
              </button>
            </div>

            {assets.length > 0 && (
              <div className="mediabin-filter-wrap">
                <Search size={12} className="mediabin-filter-icon" />
                <input
                  type="text"
                  placeholder="Filter..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="mediabin-filter-input"
                />
                {query && (
                  <button
                    type="button"
                    className="mediabin-filter-clear"
                    onClick={() => setQuery("")}
                    aria-label="Clear filter"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            )}

            {tab === "video" && (dailiesCounts.hero > 0 || dailiesCounts.speech > 0) && (
              <div className="mediabin-dailies-filters" data-testid="mediabin-dailies-filters">
                <button
                  type="button"
                  className={`dailies-filter-pill ${dailiesFilter === "all" ? "active" : ""}`}
                  onClick={() => setDailiesFilter("all")}
                >
                  All
                </button>
                {dailiesCounts.hero > 0 && (
                  <button
                    type="button"
                    className={`dailies-filter-pill hero ${dailiesFilter === "hero" ? "active" : ""}`}
                    onClick={() => setDailiesFilter((f) => (f === "hero" ? "all" : "hero"))}
                  >
                    <Star size={10} fill="currentColor" aria-hidden="true" /> Hero ({dailiesCounts.hero})
                  </button>
                )}
                {dailiesCounts.speech > 0 && (
                  <button
                    type="button"
                    className={`dailies-filter-pill speech ${dailiesFilter === "speech" ? "active" : ""}`}
                    onClick={() => setDailiesFilter((f) => (f === "speech" ? "all" : "speech"))}
                  >
                    Speech ({dailiesCounts.speech})
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="panel-scroll">
            <div
              key={tab}
              className={tabDir !== "none" ? `ui-tab-panel ui-tab-panel--${tabDir}` : undefined}
            >
            {tab === "audio" ? (
              filteredAudio.length === 0 && pendingAudio.length === 0 ? (
                <div className="empty-state" style={{ padding: "24px 14px" }}>
                  <Music size={17} color="var(--text-3)" />
                  <div style={{ fontSize: 12 }}>
                    {counts.audio === 0
                      ? "Drop audio tracks here, or use + Add above."
                      : "No matching audio."}
                  </div>
                </div>
              ) : (
                <div className="media-grid">
                  {pendingAudio.map((p) => (
                    <div
                      key={p.id}
                      className="media-card pending-upload"
                      data-testid={`media-card-pending-${p.id}`}
                      title={`Loading ${p.filename}…`}
                    >
                      <div className="media-thumb-wrap">
                        <div className="media-pending-placeholder" />
                        <div className="media-pending-veil">
                          <Loader2 size={15} className="spin-live" />
                          <span>Loading…</span>
                        </div>
                        <span className="media-badge">Audio</span>
                      </div>
                      <div className="media-meta">
                        <div className="media-title" title={p.filename}>
                          {p.filename}
                        </div>
                        <div className="media-caption">Adding audio…</div>
                      </div>
                    </div>
                  ))}
                  {filteredAudio.map((a) => {
                    const isPlayingThis = playingPreviewId === a.id;
                    const isScrubbingThis = scrubbingAudioId === a.id;
                    const prog = audioPlayProgress?.id === a.id ? audioPlayProgress : null;
                    const pct = prog && prog.dur > 0 ? Math.min(100, (prog.cur / prog.dur) * 100) : 0;
                    const hoverFrac = scrubHover?.id === a.id ? scrubHover.frac : null;
                    const isVoiceover = /^a_vo_|voiceover/i.test(`${a.id} ${a.filename}`);
                    const fmtSec = (s: number) => {
                      const m = Math.floor(s / 60);
                      const rem = Math.floor(s % 60);
                      return m > 0 ? `${m}:${String(rem).padStart(2, "0")}` : `0:${String(rem).padStart(2, "0")}`;
                    };
                    const fracFromPointer = (el: HTMLElement, clientX: number) => {
                      const rect = el.getBoundingClientRect();
                      return Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
                    };
                    return (
                      <div
                        key={a.id}
                        className={`media-card audio-media-card ${isPlayingThis ? "playing" : ""} ${isScrubbingThis ? "scrubbing" : ""}`}
                        draggable={!isScrubbingThis}
                        title={`${a.filename} — click to preview · drag to timeline · right-click for actions`}
                        data-testid={`media-card-${a.id}`}
                        onClick={() => toggleLocalAudioPreview(a)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setCardCtxMenu({ asset: a, x: e.clientX, y: e.clientY });
                        }}
                        onDragStart={(e) => {
                          if (isScrubbingThis) {
                            e.preventDefault();
                            return;
                          }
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
                          window.dispatchEvent(
                            new CustomEvent("cutgraph:bin-drag", { detail: null })
                          );
                        }}
                      >
                        <div className={`media-thumb-wrap audio-card-stage ${isVoiceover ? "voice" : ""}`}>
                          <AudioWaveformCanvas
                            audioUrl={mediaUrl(a.path)}
                            widthPx={156}
                            heightPx={84}
                            sourceIn={0}
                            duration={Math.max(1, a.duration_sec || 30)}
                            volume={0.9}
                            variant={isVoiceover ? "speech" : "music"}
                            fallbackEnergy={a.signals.energy_curve}
                          />

                          {/* Vertical playhead needle + faint hover seek guide across the waveform */}
                          {(isPlayingThis || isScrubbingThis) && (
                            <div
                              className={`audio-card-playhead ${isVoiceover ? "voice" : ""}`}
                              style={{ left: `${pct}%` }}
                            />
                          )}
                          {hoverFrac !== null && (
                            <div
                              className="audio-card-hover-line"
                              style={{ left: `${hoverFrac * 100}%` }}
                            />
                          )}

                          <button
                            type="button"
                            className={`audio-card-play-btn ${isPlayingThis ? "playing" : ""} ${isVoiceover ? "voice" : ""}`}
                            aria-label={isPlayingThis ? `Pause ${a.filename}` : `Preview ${a.filename}`}
                            data-testid={`audio-preview-btn-${a.id}`}
                            draggable={false}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleLocalAudioPreview(a);
                            }}
                          >
                            {isPlayingThis ? (
                              <Pause size={13} fill="currentColor" />
                            ) : (
                              <Play size={13} fill="currentColor" style={{ marginLeft: 1.5 }} />
                            )}
                          </button>
                          <span className="media-badge" style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            {isVoiceover ? <Mic size={9} color="#38bdf8" /> : <Music size={9} color="#34d399" />}
                            {isVoiceover ? "VO" : a.id}
                            {!isVoiceover && a.signals.bgm_has_vocals && (
                              <span className="media-audio-vocal-tag" title="Track contains prominent vocals (keep low under narration)">
                                Vocal
                              </span>
                            )}
                          </span>
                          <span className="media-badge-right" style={{ color: isVoiceover ? "#7dd3fc" : "#6ee7b7" }}>
                            {hoverFrac !== null
                              ? fmtSec(hoverFrac * (prog?.dur || a.duration_sec || 0))
                              : prog
                              ? `${fmtSec(prog.cur)} / ${fmtSec(prog.dur)}`
                              : fmtSec(a.duration_sec)}
                          </span>

                          {/* Dedicated draggable scrub bar (isolated from card drag-to-timeline!) */}
                          <div
                            className={`audio-card-scrubber ${isVoiceover ? "voice" : ""} ${isPlayingThis || isScrubbingThis ? "active" : ""}`}
                            role="slider"
                            tabIndex={0}
                            aria-label={`Scrub ${a.filename}`}
                            aria-valuemin={0}
                            aria-valuemax={Math.round(prog?.dur || a.duration_sec || 0)}
                            aria-valuenow={Math.round(prog?.cur || 0)}
                            aria-valuetext={`${fmtSec(prog?.cur || 0)} of ${fmtSec(prog?.dur || a.duration_sec || 0)}`}
                            title="Click, drag, or use arrow keys to scrub audio"
                            draggable={false}
                            onDragStart={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                            }}
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                              const totalDur = Math.max(0.1, prog?.dur || a.duration_sec || 1);
                              const curPos = prog?.cur || 0;
                              const stepSec = e.shiftKey
                                ? Math.max(5, totalDur * 0.1)
                                : Math.min(2, Math.max(0.5, totalDur * 0.05));
                              if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                                e.preventDefault();
                                e.stopPropagation();
                                toggleLocalAudioPreview(a, Math.max(0, (curPos - stepSec) / totalDur));
                              } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                                e.preventDefault();
                                e.stopPropagation();
                                toggleLocalAudioPreview(a, Math.min(1, (curPos + stepSec) / totalDur));
                              } else if (e.key === "Home") {
                                e.preventDefault();
                                e.stopPropagation();
                                toggleLocalAudioPreview(a, 0);
                              } else if (e.key === "End") {
                                e.preventDefault();
                                e.stopPropagation();
                                toggleLocalAudioPreview(a, 1);
                              } else if (e.key === " " || e.key === "Enter") {
                                e.preventDefault();
                                e.stopPropagation();
                                toggleLocalAudioPreview(a);
                              }
                            }}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              e.currentTarget.setPointerCapture(e.pointerId);
                              setScrubbingAudioId(a.id);
                              const frac = fracFromPointer(e.currentTarget, e.clientX);
                              setScrubHover({ id: a.id, frac });
                              toggleLocalAudioPreview(a, frac);
                            }}
                            onPointerMove={(e) => {
                              const frac = fracFromPointer(e.currentTarget, e.clientX);
                              setScrubHover({ id: a.id, frac });
                              if (scrubbingAudioId === a.id) {
                                e.stopPropagation();
                                toggleLocalAudioPreview(a, frac);
                              }
                            }}
                            onPointerUp={(e) => {
                              if (scrubbingAudioId === a.id) {
                                e.stopPropagation();
                                try {
                                  e.currentTarget.releasePointerCapture(e.pointerId);
                                } catch {
                                  // ignore
                                }
                                setScrubbingAudioId(null);
                              }
                            }}
                            onPointerCancel={() => {
                              if (scrubbingAudioId === a.id) setScrubbingAudioId(null);
                            }}
                            onPointerLeave={() => {
                              if (scrubbingAudioId !== a.id) {
                                setScrubHover((prev) => (prev?.id === a.id ? null : prev));
                              }
                            }}
                          >
                            <div className="audio-card-scrubber-track">
                              <div
                                className="audio-card-scrubber-fill"
                                style={{ width: `${pct}%` }}
                              />
                              <span
                                className="audio-card-scrubber-thumb"
                                style={{ left: `${pct}%` }}
                              />
                            </div>
                          </div>
                        </div>
                        <div className="media-meta audio-card-meta">
                          <div className="audio-card-title-row">
                            <GripVertical
                              size={11}
                              className="audio-card-grip"
                              aria-hidden="true"
                            />
                            <div className="media-title" title={`${a.filename} — drag to timeline`}>
                              {a.filename}
                            </div>
                          </div>
                          <div className="media-caption">
                            {a.signals.bpm ? `${Math.round(a.signals.bpm)} BPM` : fmtSec(a.duration_sec)}
                            {a.signals.audio_mood ? ` · ${a.signals.audio_mood.replace(/_/g, " ")}` : ""}
                            {a.attribution ? ` · ${a.attribution.source}` : ""}
                            <span className="audio-drag-hint"> · Drag to timeline</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : filteredVisual.length === 0 &&
              pendingVisual.length === 0 &&
              filteredData.length === 0 &&
              pendingData.length === 0 &&
              (!showCulled || filteredCulled.length === 0) ? (
              <div className="empty-state" style={{ padding: "24px 14px" }}>
                <Film size={17} color="var(--text-3)" />
                <div style={{ fontSize: 12 }}>
                  {counts.visual === 0
                    ? "Drop videos or photos here, or use + Add above."
                    : "No matching media."}
                </div>
                {counts.visual === 0 && counts.audio > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ marginTop: 6, fontSize: 11 }}
                    onClick={() => selectTab("audio")}
                    data-testid="mediabin-view-audio-shortcut"
                  >
                    <Music size={11} color="var(--green)" />
                    <span>
                      View {counts.audio} audio {counts.audio === 1 ? "track" : "tracks"}
                    </span>
                    <ArrowRight size={11} />
                  </button>
                )}
                {counts.culled > 0 && !showCulled && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ marginTop: 4, fontSize: 11 }}
                    onClick={() => setShowCulled(true)}
                  >
                    Show {counts.culled} culled
                  </button>
                )}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {(filteredVisual.length > 0 || pendingVisual.length > 0) && (
                  <div className="media-grid">
                    {pendingVisual.map(renderPendingVisualCard)}
                    {filteredVisual.map(renderMediaCard)}
                  </div>
                )}

                {(filteredData.length > 0 || pendingData.length > 0) && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {pendingData.map((p) => (
                      <div
                        key={p.id}
                        className="artifact-card pending-upload"
                        data-testid={`media-card-pending-${p.id}`}
                        style={{ marginBottom: 0, display: "flex", alignItems: "center", gap: 6 }}
                      >
                        <Loader2 size={13} className="spin-live" color="var(--text-3)" />
                        <span className="media-title" style={{ flex: 1 }}>
                          {p.filename}
                        </span>
                        <span style={{ fontSize: 10, color: "var(--text-3)" }}>Loading…</span>
                      </div>
                    ))}
                    {filteredData.map((a) => (
                      <div
                        key={a.id}
                        className="artifact-card"
                        draggable
                        title={`${a.filename} — drag into chat to reference · right-click for actions`}
                        data-testid={`media-card-${a.id}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setCardCtxMenu({ asset: a, x: e.clientX, y: e.clientY });
                        }}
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
                          window.dispatchEvent(
                            new CustomEvent("cutgraph:bin-drag", { detail: null })
                          );
                        }}
                        style={{
                          marginBottom: 0,
                          display: "flex",
                          flexDirection: "column",
                          gap: 4,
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
                      </div>
                    ))}
                  </div>
                )}

                {counts.culled > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{
                        alignSelf: "center",
                        fontSize: 11,
                        color: "var(--text-3)",
                      }}
                      onClick={() => setShowCulled((v) => !v)}
                    >
                      {showCulled ? "Hide culled" : `Show ${counts.culled} culled`}
                    </button>
                    {showCulled && filteredCulled.length > 0 && (
                      <div className="media-grid ui-reveal-in">
                        {filteredCulled.map(renderMediaCard)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            </div>
          </div>
        </div>
      )}

      {cardCtxMenu && (
        <div
          className="clip-context-menu"
          style={{
            left: Math.min(
              typeof window !== "undefined" ? window.innerWidth - 210 : cardCtxMenu.x,
              Math.max(8, cardCtxMenu.x)
            ),
            top: Math.min(
              typeof window !== "undefined" ? window.innerHeight - 210 : cardCtxMenu.y,
              Math.max(8, cardCtxMenu.y)
            ),
          }}
          onPointerDown={(e) => e.stopPropagation()}
          data-testid="mediabin-context-menu"
        >
          {cardCtxMenu.asset.kind !== "data" && cardCtxMenu.asset.kind !== "scene_3d" && (
            <button
              type="button"
              className="clip-context-item"
              onClick={() => {
                const target = cardCtxMenu.asset;
                setCardCtxMenu(null);
                if (target.kind === "audio") {
                  toggleLocalAudioPreview(target);
                } else {
                  stopAudioPreview();
                  setPreviewAsset(target);
                }
              }}
            >
              <Eye size={12} />
              <span>{cardCtxMenu.asset.kind === "audio" ? "Play / Pause Preview" : "Preview"}</span>
            </button>
          )}
          {cardCtxMenu.asset.kind !== "data" && !cardCtxMenu.asset.signals.culled && (
            <button
              type="button"
              className="clip-context-item"
              onClick={() => {
                const target = cardCtxMenu.asset;
                setCardCtxMenu(null);
                onAddAssetToTimeline(target);
              }}
            >
              <Plus size={12} />
              <span>
                {cardCtxMenu.asset.kind === "audio" ? "Add to Soundtrack" : "Add to Timeline"}
              </span>
            </button>
          )}
          {onAddAssetAsPip &&
            (cardCtxMenu.asset.kind === "video" || cardCtxMenu.asset.kind === "photo") &&
            !cardCtxMenu.asset.signals.culled && (
              <button
                type="button"
                className="clip-context-item"
                onClick={() => {
                  const target = cardCtxMenu.asset;
                  setCardCtxMenu(null);
                  onAddAssetAsPip(target);
                }}
              >
                <Layers size={12} />
                <span>Add as V2 PiP</span>
              </button>
            )}
          <button
            type="button"
            className="clip-context-item"
            onClick={() => {
              const target = cardCtxMenu.asset;
              setCardCtxMenu(null);
              window.dispatchEvent(
                new CustomEvent("openvideo:focus-composer", {
                  detail: { mention: `@${target.id}` },
                })
              );
            }}
          >
            <Sparkles size={12} />
            <span>Mention @{cardCtxMenu.asset.id} in Agent</span>
          </button>
          {onDeleteAsset && (
            <>
              <div className="add-context-divider" />
              <button
                type="button"
                className="clip-context-item danger"
                onClick={() => {
                  const target = cardCtxMenu.asset;
                  setCardCtxMenu(null);
                  if (playingPreviewId === target.id) stopAudioPreview(target.id);
                  void onDeleteAsset(target);
                }}
              >
                <Trash2 size={12} />
                <span>Remove from Project</span>
              </button>
            </>
          )}
        </div>
      )}

      {previewAsset && (
        <MediaPreviewModal
          asset={previewAsset}
          onClose={() => setPreviewAsset(null)}
          onAddSubclipToTimeline={onAddSubclipToTimeline}
        />
      )}
    </aside>
  );
});
