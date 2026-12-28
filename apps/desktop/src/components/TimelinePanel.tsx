import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart2,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FlipHorizontal,
  Layers,
  Loader2,
  Lock,
  Magnet,
  MapPin,
  Mic,
  Minus,
  MoreHorizontal,
  Music,
  Palette,
  Plus,
  RefreshCw,
  Rewind,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Snowflake,
  Sparkles,
  Square,
  Type,
  Unlink,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import {
  assetById,
  buildSpeedRampSpec,
  compileMotionTemplateToCode,
  evaluateKeyframeTrack,
  hasNonDefaultColorGrade,
  isMotionTemplateId,
  LUT_PRESETS,
  MOTION_TEMPLATES,
  resolveAudioTrackLanes,
  timelineDuration,
  upsertKeyframePoint,
  type AudioClip,
  type BlendMode,
  type CaptionStyle,
  type ClipLayout,
  type ColorLook,
  type DiffHunk,
  type LintReport,
  type LutPreset,
  type MaskShape,
  type MediaAsset,
  type MotionTemplateId,
  type OverlayAnimation,
  type OverlayClip,
  type OverlayKind,
  type SpeedRampPreset,
  type Timeline,
  type TimelineDiff,
  type TransitionKind,
  type VideoClip,
} from "@video-editor/shared";
import { mediaUrl } from "../api/studioApi";
import { AudioInspectorBar } from "./timeline/AudioInspectorBar";
import { BatchClipBar } from "./timeline/BatchClipBar";
import { TimelineContextMenu } from "./timeline/TimelineContextMenu";
import { AudioWaveformCanvas } from "./AudioWaveformCanvas";
import { FxLivePreviewCanvas } from "./FxLivePreviewCanvas";
import { classifyFxOverlay, type FxCategory } from "./fxOverlayMeta";
import { StudioSelect } from "./StudioSelect";
import { StudioSwitch } from "./StudioSwitch";
import { TranscriptView } from "./TranscriptView";

function fxCategoryIcon(category: FxCategory) {
  switch (category) {
    case "stinger":
      return <Zap size={10} style={{ flexShrink: 0 }} />;
    case "vfx":
      return <Sparkles size={10} style={{ flexShrink: 0 }} />;
    case "title":
      return <Type size={10} style={{ flexShrink: 0 }} />;
    case "map":
      return <MapPin size={10} style={{ flexShrink: 0 }} />;
    case "data":
      return <BarChart2 size={10} style={{ flexShrink: 0 }} />;
    default:
      return <Layers size={10} style={{ flexShrink: 0 }} />;
  }
}

interface TimelinePanelProps {
  timeline: Timeline | null;
  assets: MediaAsset[];
  pendingDiff: TimelineDiff | null;
  agentBusy?: boolean;
  lintReport: LintReport | null;
  currentTime: number;
  selectedClipId: string | null;
  onSelectClip: (id: string | null) => void;
  onSeek: (t: number) => void;
  onScrubbingChange?: (scrubbing: boolean) => void;
  onSwapAlt: (clipId: string) => void;
  onAdjustClipDuration: (clipId: string, delta: number) => void;
  onTrimClipStart?: (clipId: string, deltaStartSec: number) => void;
  onSetClipTransition: (clipId: string, kind: TransitionKind) => void;
  onSetClipSpeed: (clipId: string, speed: number) => void;
  onSetClipVolume: (clipId: string, volume: number) => void;
  onSetClipMotion: (clipId: string, preset: "zoom_in" | "zoom_out" | "pan_right" | "pan_left" | "static") => void;
  onNudgeClipBrightness: (clipId: string, delta: number) => void;
  onUpdateClip: (clip: VideoClip) => void;
  onSetScene3dStyle?: (assetId: string, style: "wrapped" | "editorial" | "modern" | "journal") => void;
  onDuplicateClip: (clipId: string) => void;
  onReorderV1Clip: (draggedId: string, targetId: string, side: "before" | "after") => void;
  onMoveClipTrack?: (clipId: string, targetTrack: 1 | 2, atTime: number) => void;
  onUpdateAudio: (audio: AudioClip) => void;
  onDeleteAudio: (audioId: string) => void;
  onDeleteClip: (clipId: string, forceRipple?: boolean) => void;
  onBatchUpdateClips?: (clipIds: string[], patch: Partial<VideoClip>) => void;
  onBatchDeleteClips?: (clipIds: string[], forceRipple?: boolean) => void;
  rippleEnabled?: boolean;
  onToggleRipple?: () => void;
  copiedAttrLabel?: string | null;
  onCopyClipAttributes?: (clip: VideoClip) => void;
  onPasteClipAttributes?: (clipIds: string[]) => void;
  onSplitAtPlayhead: () => void;
  onDetachAudio?: (clipId: string) => void;
  onMoveClip: (clipId: string, dir: -1 | 1) => void;
  onAddGraphic: (atTime: number) => void;
  onAddMotionTemplate?: (templateId: MotionTemplateId, atTime: number) => void;
  onRecordVoiceover?: (blob: Blob, startSec: number, durationSec: number) => Promise<void>;
  onDuplicateOverlay?: (overlayId: string) => void;
  onUpdateOverlay: (ov: OverlayClip) => void;
  onDeleteOverlay: (overlayId: string) => void;
  onColorLookChange: (look: ColorLook) => void;
  onLutPresetChange?: (lut: LutPreset) => void;
  onAddAdjustmentLayer?: (atTime: number) => void;
  onToggleTrackMute?: (trackKey: string) => void;
  onToggleTrackLock?: (trackKey: string) => void;
  onToggleLetterbox: () => void;
  onToggleVignette: () => void;
  onToggleGrain: () => void;
  onToggleChapterBar: () => void;
  onToggleSoundFx: () => void;
  onToggleVoiceEnhance: () => void;
  onTightenSpeech: () => void;
  onColorMatchClips?: () => void;
  onAddSourceCredits?: () => void;
  onSmartReframe?: () => void;
  onFindHighlights?: () => void;
  onDeleteTranscriptRange?: (startSec: number, endSec: number) => void;
  onRemoveFillers?: () => void;
  onGenerateCaptions?: (style: CaptionStyle) => void;
  onAutoMatchBRoll?: () => void;
  onTranscribeSpeech?: (scriptText?: string) => Promise<void>;
  onSynthesizeScript?: (scriptText: string) => Promise<void>;
  onResolveHunk: (hunkId: string, status: "accepted" | "rejected") => void;
  onAcceptAllDiff: () => void;
  onRejectAllDiff: () => void;
  onAutoFixLint: () => void;
  onSelectOverlayId?: (overlayId: string | null) => void;
  busyAgent: boolean;
  onResizeHeight?: (deltaY: number, maxHeight?: number) => void;
  onClampMaxHeight?: (maxHeight: number) => void;
  onDropAssetOnTrack?: (assetId: string, track: "v1" | "v2" | "a2", atTime?: number) => void;
  onDropOsFilesOnTrack?: (
    files: File[],
    track: "v1" | "v2" | "a2",
    atTime: number
  ) => Promise<void>;
  defaultSnapEnabled?: boolean;
  defaultCaptionStyle?: CaptionStyle;
}

export function TimelinePanel({
  timeline,
  assets,
  pendingDiff,
  agentBusy = false,
  lintReport,
  currentTime,
  selectedClipId,
  onSelectClip,
  onSeek,
  onScrubbingChange,
  onSwapAlt,
  onAdjustClipDuration,
  onTrimClipStart,
  onSetClipTransition,
  onSetClipSpeed,
  onSetClipVolume,
  onSetClipMotion,
  onNudgeClipBrightness,
  onUpdateClip,
  onSetScene3dStyle,
  onDuplicateClip,
  onReorderV1Clip,
  onMoveClipTrack,
  onUpdateAudio,
  onDeleteAudio,
  onDeleteClip,
  onBatchUpdateClips,
  onBatchDeleteClips,
  rippleEnabled = true,
  onToggleRipple,
  copiedAttrLabel,
  onCopyClipAttributes,
  onPasteClipAttributes,
  onSplitAtPlayhead,
  onDetachAudio,
  onAddGraphic,
  onRecordVoiceover,
  onDuplicateOverlay,
  onUpdateOverlay,
  onDeleteOverlay,
  onColorLookChange,
  onLutPresetChange,
  onAddAdjustmentLayer,
  onToggleTrackMute,
  onToggleTrackLock,
  onToggleLetterbox,
  onToggleVignette,
  onToggleGrain,
  onToggleChapterBar,
  onToggleSoundFx,
  onToggleVoiceEnhance,
  onTightenSpeech,
  onColorMatchClips,
  onDeleteTranscriptRange,
  onRemoveFillers,
  onGenerateCaptions,
  onAutoMatchBRoll,
  onTranscribeSpeech,
  onSynthesizeScript,
  onResolveHunk,
  onAcceptAllDiff,
  onRejectAllDiff,
  onAutoFixLint,
  onSelectOverlayId,
  busyAgent,
  onResizeHeight,
  onClampMaxHeight,
  onDropAssetOnTrack,
  onDropOsFilesOnTrack,
  defaultSnapEnabled = true,
  defaultCaptionStyle = "clean",
}: TimelinePanelProps) {
  const [viewMode, setViewMode] = useState<"tracks" | "transcript">("tracks");
  const [viewAnim, setViewAnim] = useState<"none" | "lift">("none");
  const viewModeRef = useRef<"tracks" | "transcript">("tracks");
  viewModeRef.current = viewMode;
  const switchViewMode = useCallback((next: "tracks" | "transcript") => {
    if (viewModeRef.current === next) return;
    setViewAnim("lift");
    setViewMode(next);
  }, []);
  const MIN_PX_PER_SEC = 4;
  const MAX_PX_PER_SEC = 160;
  const [pxPerSec, setPxPerSec] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("cutgraph.pxPerSec"));
      return Number.isFinite(saved) && saved >= MIN_PX_PER_SEC && saved <= MAX_PX_PER_SEC
        ? saved
        : 34;
    } catch {
      return 34;
    }
  });
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const playheadRef = useRef<HTMLDivElement | null>(null);

  // Zero-render 60fps GPU playhead gliding during active playback (0 layout reflows!)
  useEffect(() => {
    const onLivePlayhead = (e: Event) => {
      const el = playheadRef.current;
      const t = (e as CustomEvent<number>).detail;
      if (el && typeof t === "number" && Number.isFinite(t)) {
        el.style.transform = `translate3d(${72 + t * pxPerSecRef.current}px, 0, 0)`;
      }
    };
    window.addEventListener("openvideo:playhead", onLivePlayhead);
    return () => window.removeEventListener("openvideo:playhead", onLivePlayhead);
  }, []);
  const pxToZoomSlider = (px: number): number => {
    const clamped = Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, px));
    return Math.round(
      (Math.log(clamped / MIN_PX_PER_SEC) / Math.log(MAX_PX_PER_SEC / MIN_PX_PER_SEC)) * 100
    );
  };
  const zoomSliderToPx = (val: number): number => {
    const norm = Math.max(0, Math.min(1, val / 100));
    return Math.round(
      MIN_PX_PER_SEC * Math.pow(MAX_PX_PER_SEC / MIN_PX_PER_SEC, norm) * 10
    ) / 10;
  };
  const applyTimelineZoom = useCallback(
    (nextRaw: number, anchorClientX?: number) => {
      const nextPx = Math.max(
        MIN_PX_PER_SEC,
        Math.min(MAX_PX_PER_SEC, Math.round(nextRaw * 10) / 10)
      );
      const body = timelineBodyRef.current;
      setPxPerSec((prevPx) => {
        if (Math.abs(nextPx - prevPx) < 0.05) return prevPx;
        if (body) {
          const LABEL_W = 62;
          const rect = body.getBoundingClientRect();
          const viewportOffset =
            anchorClientX !== undefined
              ? Math.max(0, anchorClientX - rect.left - LABEL_W)
              : Math.max(0, currentTime * prevPx - body.scrollLeft);
          const anchorSec = Math.max(0, (body.scrollLeft + viewportOffset) / prevPx);
          requestAnimationFrame(() => {
            if (!timelineBodyRef.current) return;
            timelineBodyRef.current.scrollLeft = Math.max(0, anchorSec * nextPx - viewportOffset);
          });
        }
        return nextPx;
      });
    },
    [currentTime]
  );
  useEffect(() => {
    try {
      localStorage.setItem("cutgraph.pxPerSec", String(pxPerSec));
    } catch {
      // ignore storage errors
    }
  }, [pxPerSec]);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  useEffect(() => {
    onSelectOverlayId?.(selectedOverlayId);
  }, [selectedOverlayId, onSelectOverlayId]);
  const [multiSelectedClipIds, setMultiSelectedClipIds] = useState<string[]>([]);
  const [marqueeRange, setMarqueeRange] = useState<{ startSec: number; endSec: number } | null>(null);
  const marqueeRef = useRef<{ anchorSec: number; curSec: number } | null>(null);
  const multiSelectedSet = useMemo(() => new Set(multiSelectedClipIds), [multiSelectedClipIds]);

  // Keep multi-selection pruned to live timeline clips
  useEffect(() => {
    if (multiSelectedClipIds.length === 0) return;
    const liveIds = new Set((timeline?.video_clips ?? []).map((c) => c.id));
    const next = multiSelectedClipIds.filter((id) => liveIds.has(id));
    if (next.length !== multiSelectedClipIds.length) {
      setMultiSelectedClipIds(next);
    }
  }, [timeline?.video_clips, multiSelectedClipIds]);

  const handleSelectVideoClip = useCallback(
    (clip: VideoClip, e?: React.MouseEvent) => {
      setSelectedOverlayId(null);
      setAudioSelected(false);
      if (e && e.shiftKey && selectedClipId && timeline) {
        const trackClips = timeline.video_clips
          .filter((c) => c.track === clip.track)
          .sort((a, b) => a.timeline_start - b.timeline_start);
        const aIdx = trackClips.findIndex((c) => c.id === selectedClipId);
        const bIdx = trackClips.findIndex((c) => c.id === clip.id);
        if (aIdx >= 0 && bIdx >= 0) {
          const lo = Math.min(aIdx, bIdx);
          const hi = Math.max(aIdx, bIdx);
          const rangeIds = trackClips.slice(lo, hi + 1).map((c) => c.id);
          setMultiSelectedClipIds(rangeIds);
          onSelectClip(clip.id);
          return;
        }
      }
      if (e && (e.metaKey || e.ctrlKey)) {
        const base =
          multiSelectedClipIds.length > 0
            ? [...multiSelectedClipIds]
            : selectedClipId
            ? [selectedClipId]
            : [];
        const exists = base.includes(clip.id);
        const next = exists ? base.filter((id) => id !== clip.id) : [...base, clip.id];
        setMultiSelectedClipIds(next);
        onSelectClip(next[next.length - 1] ?? null);
        return;
      }
      setMultiSelectedClipIds([]);
      onSelectClip(clip.id);
      onSeek(clip.timeline_start + 0.05);
    },
    [selectedClipId, timeline, multiSelectedClipIds, onSelectClip, onSeek]
  );

  const selectedMultiClips = useMemo(() => {
    if (multiSelectedClipIds.length < 2 || !timeline) return [];
    const idSet = new Set(multiSelectedClipIds);
    return timeline.video_clips.filter((c) => idSet.has(c.id));
  }, [multiSelectedClipIds, timeline]);
  const [audioSelected, setAudioSelected] = useState(false);
  const [selectedAudioId, setSelectedAudioId] = useState<string | null>(null);
  const [draggedClipId, setDraggedClipId] = useState<string | null>(null);
  const [reorderHover, setReorderHover] = useState<{
    clipId: string;
    side: "before" | "after";
  } | null>(null);
  const [draggingOsFiles, setDraggingOsFiles] = useState(false);
  const timelineOsDragDepthRef = useRef(0);
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [clipMoreOpen, setClipMoreOpen] = useState(false);
  const [clipColorOpen, setClipColorOpen] = useState(false);
  const [clipKfOpen, setClipKfOpen] = useState(false);
  const [tplPropsOpen, setTplPropsOpen] = useState(false);
  const clipColorRef = useRef<HTMLDivElement | null>(null);
  const clipKfRef = useRef<HTMLDivElement | null>(null);
  const tplPropsRef = useRef<HTMLDivElement | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  useEffect(() => {
    onScrubbingChange?.(isScrubbing);
  }, [isScrubbing, onScrubbingChange]);
  useEffect(() => {
    return () => onScrubbingChange?.(false);
  }, [onScrubbingChange]);
  const hoverTimeRef = useRef<number | null>(null);
  const skimmerLineRef = useRef<HTMLDivElement | null>(null);
  const skimmerPillRef = useRef<HTMLSpanElement | null>(null);
  const skimmerCtxRef = useRef({
    currentTime: 0,
    pxPerSec: 24,
    laneWidth: 0,
    totalDur: 0,
    suppressed: false,
  });
  const timelineBodyRef = useRef<HTMLDivElement | null>(null);
  const timelineZoneRef = useRef<HTMLElement | null>(null);

  const computeMaxTimelineHeight = useCallback((): number => {
    const viewportCap =
      typeof window !== "undefined"
        ? Math.max(220, Math.min(480, Math.floor(window.innerHeight * 0.52)))
        : 440;
    if (viewModeRef.current === "transcript") return viewportCap;
    const zone = timelineZoneRef.current;
    if (!zone) return Math.min(340, viewportCap);
    const toolbarH = zone.querySelector<HTMLElement>(".timeline-toolbar")?.offsetHeight ?? 36;
    const inspectorH = zone.querySelector<HTMLElement>(".inspector-bar")?.offsetHeight ?? 0;
    const body = timelineBodyRef.current;
    if (!body) return Math.min(340, viewportCap);
    const rulerH = body.querySelector<HTMLElement>(".timeline-ruler-row")?.offsetHeight ?? 26;
    let tracksH = 0;
    body.querySelectorAll<HTMLElement>(".track-row").forEach((el) => {
      tracksH += el.offsetHeight;
    });
    // Exact fit for toolbar + inspector + ruler + visible tracks + modest 16px bottom cushion
    const natural = toolbarH + inspectorH + rulerH + tracksH + 16;
    return Math.max(200, Math.min(viewportCap, natural));
  }, []);

  useEffect(() => {
    if (!onClampMaxHeight) return;
    const clampNow = () => onClampMaxHeight(computeMaxTimelineHeight());
    const raf = requestAnimationFrame(clampNow);
    const body = timelineBodyRef.current;
    if (!body || typeof ResizeObserver === "undefined") {
      return () => cancelAnimationFrame(raf);
    }
    const ro = new ResizeObserver(clampNow);
    ro.observe(body);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [
    onClampMaxHeight,
    computeMaxTimelineHeight,
    viewMode,
    audioSelected,
    selectedClipId,
    selectedOverlayId,
    timeline?.video_clips.length,
    timeline?.overlays.length,
    timeline?.audio_clips.length,
  ]);
  const [viewportLaneWidth, setViewportLaneWidth] = useState<number>(1200);
  useEffect(() => {
    const el = timelineBodyRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(600, Math.floor(el.clientWidth - 72));
      setViewportLaneWidth((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("cutgraph.snapEnabled");
      return saved === null ? defaultSnapEnabled : saved !== "0";
    } catch {
      return defaultSnapEnabled;
    }
  });
  const prevDefaultSnapRef = useRef(defaultSnapEnabled);
  useEffect(() => {
    if (prevDefaultSnapRef.current !== defaultSnapEnabled) {
      prevDefaultSnapRef.current = defaultSnapEnabled;
      setSnapEnabled(defaultSnapEnabled);
    }
  }, [defaultSnapEnabled]);
  useEffect(() => {
    try {
      localStorage.setItem("cutgraph.snapEnabled", snapEnabled ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  }, [snapEnabled]);
  const [snapGuideTime, setSnapGuideTime] = useState<number | null>(null);
  const [ctxMenu, setCtxMenu] = useState<
    | { kind: "clip"; clip: VideoClip; x: number; y: number }
    | { kind: "overlay"; ov: OverlayClip; x: number; y: number }
    | { kind: "audio"; audio: AudioClip; x: number; y: number }
    | null
  >(null);
  const [draggingBinKind, setDraggingBinKind] = useState<string | null>(null);
  const [fxCollapsed, setFxCollapsed] = useState(true);
  const [hoveredFx, setHoveredFx] = useState<{
    ov: OverlayClip;
    x: number;
    y: number;
  } | null>(null);
  const [liveV2, setLiveV2] = useState<{
    id: string;
    start: number;
    duration: number;
    dropToV1?: boolean;
  } | null>(null);
  const v1LaneRef = useRef<HTMLDivElement | null>(null);
  const [liveAudioDur, setLiveAudioDur] = useState<{ id: string; dur: number } | null>(null);
  const [recordingVo, setRecordingVo] = useState(false);
  const [voElapsed, setVoElapsed] = useState(0);
  const voRecorderRef = useRef<MediaRecorder | null>(null);
  const voStreamRef = useRef<MediaStream | null>(null);
  const voChunksRef = useRef<Blob[]>([]);
  const voStartMetaRef = useRef<{ atSec: number; startedMs: number }>({ atSec: 0, startedMs: 0 });
  const v2DragRef = useRef<{ clip: VideoClip; mode: "move" | "resize"; startX: number } | null>(null);
  const v2DidDragRef = useRef(false);
  const overlayDidDragRef = useRef(false);
  const a2ResizeDragRef = useRef<{ id: string; startX: number; baseDur: number; maxDur: number } | null>(null);
  const clipMoreRef = useRef<HTMLDivElement | null>(null);
  const graphicTextInputRef = useRef<HTMLInputElement | null>(null);
  const resizeDragYRef = useRef<number | null>(null);
  const [binDropTarget, setBinDropTarget] = useState<{
    track: "v1" | "v2" | "a2";
    xPx: number;
    atTime: number;
  } | null>(null);
  const [liveAudioEdit, setLiveAudioEdit] = useState<{
    id: string;
    mode: "fade_in" | "fade_out" | "volume";
    fade_in: number;
    fade_out: number;
    volume: number;
  } | null>(null);
  const liveAudioRef = useRef<{
    id: string;
    mode: "fade_in" | "fade_out" | "volume";
    fade_in: number;
    fade_out: number;
    volume: number;
  } | null>(null);
  liveAudioRef.current = liveAudioEdit;
  const [liveTrim, setLiveTrim] = useState<{
    clipId: string;
    side: "left" | "right";
    deltaSec: number;
  } | null>(null);
  const [liveOverlay, setLiveOverlay] = useState<{
    id: string;
    start: number;
    duration: number;
  } | null>(null);
  const styleRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const a2PointerRef = useRef<{ id: string; startX: number; moved: boolean } | null>(null);
  const a2ControlDragRef = useRef<{
    id: string;
    mode: "fade_in" | "fade_out" | "volume";
    startX: number;
    startY: number;
    baseFadeIn: number;
    baseFadeOut: number;
    baseVol: number;
    clipWidthPx: number;
    clipDuration: number;
  } | null>(null);
  const trimDragRef = useRef<{
    clipId: string;
    side: "left" | "right";
    startX: number;
    baseDur: number;
    baseSourceIn: number;
  } | null>(null);
  const overlayDragRef = useRef<{
    ov: OverlayClip;
    mode: "move" | "resize";
    startX: number;
  } | null>(null);

  useEffect(() => {
    if (!styleMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-studio-select-portal]")) return;
      if (styleRef.current && !styleRef.current.contains(target)) {
        setStyleMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setStyleMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [styleMenuOpen]);

  useEffect(() => {
    if (!clipMoreOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-studio-select-portal]")) return;
      if (clipMoreRef.current && !clipMoreRef.current.contains(target)) {
        setClipMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setClipMoreOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [clipMoreOpen]);

  useEffect(() => {
    if (!clipColorOpen && !clipKfOpen && !tplPropsOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-studio-select-portal]")) return;
      if (clipColorOpen && clipColorRef.current && !clipColorRef.current.contains(target)) {
        setClipColorOpen(false);
      }
      if (clipKfOpen && clipKfRef.current && !clipKfRef.current.contains(target)) {
        setClipKfOpen(false);
      }
      if (tplPropsOpen && tplPropsRef.current && !tplPropsRef.current.contains(target)) {
        setTplPropsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "Escape") {
        setClipColorOpen(false);
        setClipKfOpen(false);
        setTplPropsOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [clipColorOpen, clipKfOpen, tplPropsOpen]);

  // Clicking or double-clicking a graphic on the video preview opens (and optionally focuses) its Graphic Inspector!
  useEffect(() => {
    const onSelectOv = (e: Event) => {
      const ovId = (e as CustomEvent<string>).detail;
      if (typeof ovId === "string" && ovId) {
        onSelectClip(null);
        setAudioSelected(false);
        setSelectedOverlayId(ovId);
      }
    };
    const onEditOv = (e: Event) => {
      const ovId = (e as CustomEvent<string>).detail;
      if (typeof ovId === "string" && ovId) {
        onSelectClip(null);
        setAudioSelected(false);
        setSelectedOverlayId(ovId);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const inp = graphicTextInputRef.current;
            if (inp) {
              inp.focus();
              inp.select();
            }
          });
        });
      }
    };
    const onOpenTranscriptScript = () => {
      switchViewMode("transcript");
    };
    window.addEventListener("cutgraph:select-overlay", onSelectOv);
    window.addEventListener("cutgraph:edit-overlay", onEditOv);
    window.addEventListener("cutgraph:open-transcript-script", onOpenTranscriptScript);
    return () => {
      window.removeEventListener("cutgraph:select-overlay", onSelectOv);
      window.removeEventListener("cutgraph:edit-overlay", onEditOv);
      window.removeEventListener("cutgraph:open-transcript-script", onOpenTranscriptScript);
    };
  }, [onSelectClip, switchViewMode]);

  useEffect(() => {
    const onBinDrag = (e: Event) => {
      const detail = (e as CustomEvent<{ kind?: string } | null>).detail;
      setDraggingBinKind(detail?.kind ?? null);
      if (!detail) setBinDropTarget(null);
    };
    const onWindowDragEnd = () => {
      setDraggingBinKind(null);
      setDraggingOsFiles(false);
      timelineOsDragDepthRef.current = 0;
      setBinDropTarget(null);
      setDraggedClipId(null);
      setReorderHover(null);
    };
    window.addEventListener("cutgraph:bin-drag", onBinDrag);
    window.addEventListener("dragend", onWindowDragEnd);
    return () => {
      window.removeEventListener("cutgraph:bin-drag", onBinDrag);
      window.removeEventListener("dragend", onWindowDragEnd);
    };
  }, []);

  useEffect(() => {
    if (!recordingVo) {
      setVoElapsed(0);
      return;
    }
    const id = window.setInterval(() => {
      setVoElapsed((Date.now() - voStartMetaRef.current.startedMs) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [recordingVo]);

  // Ensure active mic MediaRecorder & MediaStream tracks are released on unmount
  useEffect(() => {
    return () => {
      const rec = voRecorderRef.current;
      voRecorderRef.current = null;
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
        try {
          if (rec.state !== "inactive") rec.stop();
        } catch {
          // ignore
        }
      }
      const stream = voStreamRef.current;
      voStreamRef.current = null;
      if (stream) {
        stream.getTracks().forEach((tr) => tr.stop());
      }
    };
  }, []);

  const handleToggleVoiceover = async () => {
    if (recordingVo) {
      voRecorderRef.current?.stop();
      setRecordingVo(false);
      return;
    }
    if (!onRecordVoiceover) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", { detail: "Mic recording unavailable in this browser" })
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      voChunksRef.current = [];
      voStartMetaRef.current = { atSec: currentTime, startedMs: Date.now() };
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) voChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        if (voStreamRef.current === stream) voStreamRef.current = null;
        if (voRecorderRef.current === recorder) voRecorderRef.current = null;
        const durSec = Math.max(0.5, (Date.now() - voStartMetaRef.current.startedMs) / 1000);
        const blob = new Blob(voChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (blob.size > 0) {
          void onRecordVoiceover(blob, voStartMetaRef.current.atSec, durSec);
        }
      };
      voRecorderRef.current = recorder;
      recorder.start(250);
      setRecordingVo(true);
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", { detail: "Recording voiceover — click Stop when done" })
      );
    } catch {
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", { detail: "Microphone permission denied" })
      );
    }
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 2 || (e.button === 0 && e.ctrlKey)) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".clip-context-menu")) return;
      setCtxMenu(null);
    };
    const close = () => setCtxMenu(null);
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("scroll", close, true);
    };
  }, [ctxMenu]);

  // Capture-phase Delete/Backspace handler for multi-select clips, selected FX overlay, or selected audio
  // Runs deterministically before App.tsx's bubble-phase single-clip delete to prevent double-delete races!
  useEffect(() => {
    const onDeleteKeyCapture = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      if (e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (isInput) return;

      if (multiSelectedClipIds.length >= 2 && timeline) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const unlockedIds = multiSelectedClipIds.filter((id) => {
          const c = timeline.video_clips.find((v) => v.id === id);
          return c && !timeline.track_states?.[`V${c.track}`]?.locked;
        });
        const lockedSkipped = multiSelectedClipIds.length - unlockedIds.length;
        if (unlockedIds.length === 0) {
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", {
              detail: "All selected clips are on locked tracks — unlock track header to delete",
            })
          );
          return;
        }
        const forceRipple = e.shiftKey ? true : undefined;
        if (onBatchDeleteClips) {
          onBatchDeleteClips(unlockedIds, forceRipple);
        } else {
          for (const id of unlockedIds) onDeleteClip(id, forceRipple);
        }
        setMultiSelectedClipIds([]);
        onSelectClip(null);
        const skippedNote = lockedSkipped > 0 ? ` (${lockedSkipped} locked skipped)` : "";
        window.dispatchEvent(
          new CustomEvent("cutgraph:toast", {
            detail: `${e.shiftKey || rippleEnabled ? "Ripple-deleted" : "Removed"} ${unlockedIds.length} selected clip${unlockedIds.length === 1 ? "" : "s"}${skippedNote}`,
          })
        );
        return;
      }

      if (selectedOverlayId) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onDeleteOverlay(selectedOverlayId);
        setSelectedOverlayId(null);
        window.dispatchEvent(new CustomEvent("cutgraph:toast", { detail: "Deleted graphic" }));
        return;
      }

      if (audioSelected) {
        const targetClip =
          (selectedAudioId
            ? timeline?.audio_clips.find((a) => a.id === selectedAudioId)
            : undefined) ??
          timeline?.audio_clips.find((a) => a.track === 2) ??
          timeline?.audio_clips[0];
        if (targetClip) {
          const aKey = `A${targetClip.track}`;
          if (timeline?.track_states?.[aKey]?.locked) {
            e.preventDefault();
            e.stopImmediatePropagation();
            window.dispatchEvent(
              new CustomEvent("cutgraph:toast", {
                detail: `Track ${aKey} is locked — right-click ${aKey} header to unlock`,
              })
            );
            return;
          }
          e.preventDefault();
          e.stopImmediatePropagation();
          onDeleteAudio(targetClip.id);
          setAudioSelected(false);
          setSelectedAudioId(null);
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", {
              detail:
                targetClip.track === 1
                  ? "Removed voiceover clip"
                  : targetClip.track >= 3
                  ? "Removed audio clip"
                  : "Removed soundtrack clip",
            })
          );
        }
      }
    };
    window.addEventListener("keydown", onDeleteKeyCapture, true);
    return () => window.removeEventListener("keydown", onDeleteKeyCapture, true);
  }, [
    timeline,
    multiSelectedClipIds,
    selectedOverlayId,
    audioSelected,
    selectedAudioId,
    rippleEnabled,
    onBatchDeleteClips,
    onDeleteClip,
    onDeleteOverlay,
    onDeleteAudio,
    onSelectClip,
  ]);

  // Pro NLE Timeline Keybindings: +/- Zoom, Shift+Z Fit Timeline, Duplicate FX, Esc deselect
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (isInput) return;

      const key = e.key.toLowerCase();
      if (e.key === "Escape") {
        setSelectedOverlayId(null);
        setAudioSelected(false);
        setStyleMenuOpen(false);
        setClipMoreOpen(false);
        setCtxMenu(null);
        if (multiSelectedClipIds.length > 0) {
          setMultiSelectedClipIds([]);
        }
        return;
      }
      if (key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const next = !snapEnabled;
        setSnapEnabled(next);
        window.dispatchEvent(
          new CustomEvent("cutgraph:toast", {
            detail: next ? "Magnetic Snap: On (N)" : "Magnetic Snap: Off (N)",
          })
        );
        return;
      }
      if (key === "r" && !e.metaKey && !e.ctrlKey && !e.altKey && onToggleRipple) {
        e.preventDefault();
        onToggleRipple();
        return;
      }
      if (e.shiftKey && key === "z" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        const actualDur = timeline ? timelineDuration(timeline) : 0;
        const dur = actualDur > 0 ? Math.max(actualDur, 8) : 30;
        setPxPerSec(
          Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, Math.round((viewportLaneWidth / dur) * 10) / 10))
        );
        window.dispatchEvent(new CustomEvent("cutgraph:toast", { detail: "Zoom to Fit (⇧Z)" }));
        return;
      }
      if ((e.key === "=" || e.key === "+") && !e.altKey) {
        e.preventDefault();
        applyTimelineZoom(pxPerSec * 1.25);
        return;
      }
      if ((e.key === "-" || e.key === "_") && !e.altKey) {
        e.preventDefault();
        applyTimelineZoom(pxPerSec / 1.25);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === "d" && selectedOverlayId && onDuplicateOverlay) {
        e.preventDefault();
        onDuplicateOverlay(selectedOverlayId);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [timeline, viewportLaneWidth, selectedOverlayId, snapEnabled, onToggleRipple, multiSelectedClipIds, onDuplicateOverlay, pxPerSec, applyTimelineZoom]);

  const contentDur = useMemo(
    () => (timeline ? timelineDuration(timeline) : 0),
    [timeline]
  );

  useEffect(() => {
    const onSetTimelineView = (e: Event) => {
      const next = (e as CustomEvent<string>).detail;
      if (next === "tracks" || next === "transcript") {
        switchViewMode(next);
      }
    };
    const onTimelineZoom = (e: Event) => {
      const detail = (e as CustomEvent<{ delta?: number; fit?: boolean }>).detail;
      if (!detail) return;
      if (detail.fit) {
        const dur = contentDur > 0 ? Math.max(contentDur, 8) : 30;
        setPxPerSec(
          Math.max(
            MIN_PX_PER_SEC,
            Math.min(MAX_PX_PER_SEC, Math.round((viewportLaneWidth / dur) * 10) / 10)
          )
        );
      } else if (typeof detail.delta === "number") {
        setPxPerSec((z) =>
          Math.max(
            MIN_PX_PER_SEC,
            Math.min(MAX_PX_PER_SEC, Math.round((z + detail.delta!) * 10) / 10)
          )
        );
      }
    };
    const onToggleSnap = () => {
      setSnapEnabled((prev) => {
        const next = !prev;
        window.dispatchEvent(
          new CustomEvent("cutgraph:toast", {
            detail: next ? "Magnetic Snap ON" : "Magnetic Snap OFF",
          })
        );
        return next;
      });
    };
    window.addEventListener("cutgraph:set-timeline-view", onSetTimelineView);
    window.addEventListener("cutgraph:timeline-zoom", onTimelineZoom);
    window.addEventListener("cutgraph:toggle-snap", onToggleSnap);
    return () => {
      window.removeEventListener("cutgraph:set-timeline-view", onSetTimelineView);
      window.removeEventListener("cutgraph:timeline-zoom", onTimelineZoom);
      window.removeEventListener("cutgraph:toggle-snap", onToggleSnap);
    };
  }, [switchViewMode, contentDur, viewportLaneWidth]);
  const laneWidth = Math.max(
    viewportLaneWidth,
    contentDur > 0 ? Math.ceil(contentDur * pxPerSec) + 120 : viewportLaneWidth
  );
  const rulerDur = Math.max(contentDur, laneWidth / pxPerSec);
  const totalDur = rulerDur;

  const skimmerSuppressed =
    isScrubbing ||
    Boolean(liveAudioEdit) ||
    Boolean(liveTrim) ||
    Boolean(liveOverlay) ||
    Boolean(liveV2) ||
    liveAudioDur !== null;

  skimmerCtxRef.current = {
    currentTime,
    pxPerSec,
    laneWidth,
    totalDur,
    suppressed: skimmerSuppressed,
  };

  const updateSkimmerDom = useCallback((nextTime: number | null) => {
    hoverTimeRef.current = nextTime;
    const lineEl = skimmerLineRef.current;
    const pillEl = skimmerPillRef.current;
    if (!lineEl || !pillEl) return;
    const ctx = skimmerCtxRef.current;
    if (
      nextTime === null ||
      ctx.suppressed ||
      Math.abs((nextTime - ctx.currentTime) * ctx.pxPerSec) < 10
    ) {
      lineEl.style.display = "none";
      return;
    }
    const hoverX = nextTime * ctx.pxPerSec;
    const playheadX = ctx.currentTime * ctx.pxPerSec;
    const wouldHitPlayhead = hoverX < playheadX + 10 && hoverX + 66 > playheadX - 10;
    const nearRightEdge = hoverX > ctx.laneWidth - 72;
    const flipLeft = (wouldHitPlayhead || nearRightEdge) && hoverX > 66;
    lineEl.style.display = "block";
    lineEl.style.transform = `translate3d(${72 + hoverX}px, 0, 0)`;
    pillEl.classList.toggle("flip-left", flipLeft);
    pillEl.textContent = `${String(Math.floor(nextTime / 60)).padStart(2, "0")}:${(nextTime % 60)
      .toFixed(1)
      .padStart(4, "0")}`;
  }, []);

  useEffect(() => {
    if (skimmerSuppressed) {
      updateSkimmerDom(null);
    } else if (hoverTimeRef.current !== null) {
      updateSkimmerDom(hoverTimeRef.current);
    }
  }, [skimmerSuppressed, pxPerSec, currentTime, updateSkimmerDom]);

  const v1 = useMemo(
    () =>
      (timeline?.video_clips ?? [])
        .filter((c) => c.track === 1)
        .sort((a, b) => a.timeline_start - b.timeline_start),
    [timeline]
  );
  const v2 = useMemo(
    () =>
      (timeline?.video_clips ?? [])
        .filter((c) => c.track === 2)
        .sort((a, b) => a.timeline_start - b.timeline_start),
    [timeline]
  );
  const extraVideoTracks = useMemo(() => {
    const byTrack = new Map<number, VideoClip[]>();
    for (const c of timeline?.video_clips ?? []) {
      if (c.track >= 3) {
        const list = byTrack.get(c.track) ?? [];
        list.push(c);
        byTrack.set(c.track, list);
      }
    }
    return Array.from(byTrack.entries())
      .sort((a, b) => b[0] - a[0])
      .map(([track, clips]) => ({
        track,
        clips: clips.sort((a, b) => a.timeline_start - b.timeline_start),
      }));
  }, [timeline]);

  const selectedClip = useMemo(
    () => (timeline?.video_clips ?? []).find((c) => c.id === selectedClipId) ?? null,
    [timeline, selectedClipId]
  );
  const selectedOverlay = useMemo(
    () => (timeline?.overlays ?? []).find((o) => o.id === selectedOverlayId) ?? null,
    [timeline, selectedOverlayId]
  );

  const pendingHunks = useMemo(
    () => pendingDiff?.hunks.filter((h) => h.status === "pending") ?? [],
    [pendingDiff]
  );

  const hunkByTargetId = useMemo(() => {
    const map = new Map<string, DiffHunk>();
    for (const h of pendingHunks) {
      if (h.target_id) map.set(h.target_id, h);
    }
    return map;
  }, [pendingHunks]);

  const hunkForClip = (clipId: string): DiffHunk | undefined => hunkByTargetId.get(clipId);

  const removedHunks = useMemo(
    () =>
      pendingHunks.filter((h) => h.kind === "remove_clip" && Boolean(h.before_clip)),
    [pendingHunks]
  );

  const resolvedAudioLanes = useMemo(
    () => resolveAudioTrackLanes(timeline?.audio_clips ?? [], assets),
    [timeline?.audio_clips, assets]
  );
  const a1AudioClips = resolvedAudioLanes.a1;
  const extraAudioTracks = resolvedAudioLanes.extra;
  const [liveA1Move, setLiveA1Move] = useState<{ id: string; start: number } | null>(null);
  const a1DragRef = useRef<{ clip: AudioClip; startX: number; baseStart: number } | null>(null);
  const a2AudioClips = useMemo(
    () =>
      resolvedAudioLanes.a2.length > 0
        ? resolvedAudioLanes.a2
        : a1AudioClips.length > 0 || extraAudioTracks.length > 0
        ? []
        : timeline?.audio_clips.slice(0, 1) ?? [],
    [resolvedAudioLanes.a2, a1AudioClips.length, extraAudioTracks.length, timeline?.audio_clips]
  );
  const isTrackLocked = (trackKey: string): boolean =>
    Boolean(timeline?.track_states?.[trackKey]?.locked);

  const guardTrackLock = (trackKey: string): boolean => {
    if (!isTrackLocked(trackKey)) return false;
    window.dispatchEvent(
      new CustomEvent("cutgraph:toast", {
        detail: `Track ${trackKey} is locked — right-click ${trackKey} header to unlock`,
      })
    );
    return true;
  };

  const handleTrackHeaderClick = (trackKey: string, e: React.MouseEvent) => {
    if (e.shiftKey && onToggleTrackLock) {
      onToggleTrackLock(trackKey);
      return;
    }
    onToggleTrackMute?.(trackKey);
  };

  const handleTrackHeaderContextMenu = (trackKey: string, e: React.MouseEvent) => {
    if (!onToggleTrackLock) return;
    e.preventDefault();
    e.stopPropagation();
    onToggleTrackLock(trackKey);
  };

  const trackHeaderTooltip = (label: string, muted: boolean, locked: boolean): string => {
    const parts: string[] = [];
    if (onToggleTrackMute) parts.push(`Click to ${muted ? "unmute" : "mute"} ${label}`);
    if (onToggleTrackLock) parts.push(`Right-click to ${locked ? "unlock" : "lock"}`);
    return parts.length > 0 ? parts.join(" · ") : label;
  };

  const primaryAudio = useMemo(
    () =>
      (selectedAudioId
        ? (timeline?.audio_clips ?? []).find((a) => a.id === selectedAudioId)
        : undefined) ??
      a2AudioClips[0] ??
      timeline?.audio_clips[0],
    [timeline?.audio_clips, a2AudioClips, selectedAudioId]
  );
  const audioAsset = useMemo(
    () => (primaryAudio ? assetById(assets, primaryAudio.asset_id) : undefined),
    [assets, primaryAudio]
  );

  const snapTime = (rawSec: number, ignoreTime?: number): { time: number; snapped: boolean } => {
    if (!snapEnabled) return { time: Math.round(rawSec * 10) / 10, snapped: false };
    const candidates: number[] = [0, currentTime];
    for (const c of v1) {
      candidates.push(c.timeline_start, c.timeline_start + c.duration);
    }
    const beats = audioAsset?.signals.beats ?? [];
    for (const b of beats) {
      if (b >= 0 && b <= totalDur + 1) candidates.push(b);
    }
    let best = rawSec;
    let bestDist = 0.18;
    let snapped = false;
    for (const pt of candidates) {
      if (ignoreTime !== undefined && Math.abs(pt - ignoreTime) < 0.02) continue;
      const d = Math.abs(pt - rawSec);
      if (d < bestDist) {
        bestDist = d;
        best = pt;
        snapped = true;
      }
    }
    return {
      time: Math.round(best * 100) / 100,
      snapped,
    };
  };

  const seekFromClientX = (el: HTMLDivElement, clientX: number) => {
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left);
    onSeek(Math.min(totalDur, x / pxPerSec));
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    scrubbingRef.current = true;
    setIsScrubbing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.currentTarget, e.clientX);
  };

  const handleRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    seekFromClientX(e.currentTarget, e.clientX);
  };

  const handleRulerPointerUp = () => {
    scrubbingRef.current = false;
    setIsScrubbing(false);
  };

  // Click or drag ANY empty area on FX / V2 / V1 / A2 track lanes to scrub the red playhead!
  // Hold Shift + Drag on an empty lane area for marquee multi-clip range selection!
  const handleEmptyLanePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.target !== e.currentTarget) return;
    if (e.shiftKey && timeline) {
      const rect = e.currentTarget.getBoundingClientRect();
      const xPx = Math.max(0, e.clientX - rect.left);
      const t = Math.max(0, xPx / pxPerSec);
      marqueeRef.current = { anchorSec: t, curSec: t };
      setMarqueeRange({ startSec: t, endSec: t });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    scrubbingRef.current = true;
    setIsScrubbing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.currentTarget, e.clientX);
  };

  const handleEmptyLanePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (marqueeRef.current && timeline) {
      const rect = e.currentTarget.getBoundingClientRect();
      const xPx = Math.max(0, e.clientX - rect.left);
      const t = Math.max(0, xPx / pxPerSec);
      marqueeRef.current.curSec = t;
      const lo = Math.min(marqueeRef.current.anchorSec, t);
      const hi = Math.max(marqueeRef.current.anchorSec, t);
      setMarqueeRange({ startSec: lo, endSec: hi });
      const hits = timeline.video_clips
        .filter((c) => c.timeline_start + c.duration > lo && c.timeline_start < hi)
        .map((c) => c.id);
      setMultiSelectedClipIds(hits);
      if (hits.length > 0) onSelectClip(hits[hits.length - 1]!);
      return;
    }
    if (!scrubbingRef.current) return;
    seekFromClientX(e.currentTarget, e.clientX);
  };

  const handleEmptyLanePointerUp = () => {
    if (marqueeRef.current) {
      marqueeRef.current = null;
      setMarqueeRange(null);
      return;
    }
    scrubbingRef.current = false;
    setIsScrubbing(false);
  };

  const isBinAssetDrag = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types || []).includes("application/x-cutgraph-asset");

  const isClipReorderDrag = (e: React.DragEvent) =>
    Boolean(draggedClipId) ||
    Array.from(e.dataTransfer.types || []).includes("application/x-cutgraph-clip");

  const isOsFileDrag = (e: React.DragEvent) => {
    const types = Array.from(e.dataTransfer.types || []);
    return (
      types.includes("Files") &&
      !types.includes("application/x-cutgraph-asset") &&
      !types.includes("application/x-cutgraph-clip")
    );
  };

  const extractBinAssetId = (e: React.DragEvent): string | null => {
    const raw = e.dataTransfer.getData("application/x-cutgraph-asset");
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { id?: string };
        if (parsed.id) return parsed.id;
      } catch {
        // ignore parse errors
      }
    }
    const plain = e.dataTransfer.getData("text/plain");
    return plain && assets.some((a) => a.id === plain) ? plain : null;
  };

  const handleTrackBinDragOver = (
    track: "v1" | "v2" | "a2",
    e: React.DragEvent<HTMLDivElement>
  ) => {
    // Support dragging a V1 clip within V1 OR up onto V2!
    if ((track === "v1" || track === "v2") && isClipReorderDrag(e)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (track === "v2" && onMoveClipTrack) {
        const rect = e.currentTarget.getBoundingClientRect();
        const xPx = Math.max(0, Math.min(laneWidth, e.clientX - rect.left));
        const atTime = Math.max(0, Math.round((xPx / pxPerSec) * 10) / 10);
        setBinDropTarget({ track: "v2", xPx, atTime });
      }
      return;
    }
    const isBin = Boolean(onDropAssetOnTrack) && isBinAssetDrag(e);
    const isOs = Boolean(onDropOsFilesOnTrack) && isOsFileDrag(e);
    if (!isBin && !isOs) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    const rect = e.currentTarget.getBoundingClientRect();
    const xPx = Math.max(0, Math.min(laneWidth, e.clientX - rect.left));
    const atTime = Math.max(0, Math.round((xPx / pxPerSec) * 10) / 10);
    setBinDropTarget({ track, xPx, atTime });
  };

  const handleTrackBinDrop = (
    track: "v1" | "v2" | "a2",
    e: React.DragEvent<HTMLDivElement>
  ) => {
    setBinDropTarget(null);
    setDraggingOsFiles(false);
    timelineOsDragDepthRef.current = 0;

    // V1 clip dragged up onto V2 track -> promote to V2 Picture-in-Picture / overlay!
    if (track === "v2" && onMoveClipTrack && isClipReorderDrag(e)) {
      const clipId = draggedClipId || e.dataTransfer.getData("application/x-cutgraph-clip");
      if (clipId) {
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        const xPx = Math.max(0, Math.min(laneWidth, e.clientX - rect.left));
        const atTime = Math.max(0, Math.round((xPx / pxPerSec) * 10) / 10);
        onMoveClipTrack(clipId, 2, atTime);
      }
      setDraggedClipId(null);
      setReorderHover(null);
      return;
    }

    // Dropped a V1 clip on empty V1 lane space -> move clip to start or end based on position
    if (track === "v1" && draggedClipId && v1.length > 1) {
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      const dropTime = Math.max(0, (e.clientX - rect.left) / pxPerSec);
      const beforeTarget = v1.find((c) => c.timeline_start + c.duration * 0.5 > dropTime);
      const target = beforeTarget ?? v1[v1.length - 1];
      const side: "before" | "after" = beforeTarget ? "before" : "after";
      if (target && target.id !== draggedClipId) {
        onReorderV1Clip(draggedClipId, target.id, side);
      }
      setDraggedClipId(null);
      setReorderHover(null);
      return;
    }

    if (onDropAssetOnTrack && isBinAssetDrag(e)) {
      const assetId = extractBinAssetId(e);
      if (!assetId) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      const xPx = Math.max(0, Math.min(laneWidth, e.clientX - rect.left));
      const atTime = Math.max(0, Math.round((xPx / pxPerSec) * 10) / 10);
      onDropAssetOnTrack(assetId, track, atTime);
      return;
    }

    if (onDropOsFilesOnTrack && isOsFileDrag(e)) {
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      const xPx = Math.max(0, Math.min(laneWidth, e.clientX - rect.left));
      const atTime = Math.max(0, Math.round((xPx / pxPerSec) * 10) / 10);
      void onDropOsFilesOnTrack(files, track, atTime);
    }
  };

  // Assign overlapping FX overlays into non-overlapping visual sub-layers (memoized — zero 60fps playback work!)
  const { fxPlaced, fxRowCount } = useMemo(() => {
    const placed: Array<{ ov: OverlayClip; row: number; widthPx: number }> = [];
    const rowEndPx: number[] = [];
    for (const ov of [...(timeline?.overlays ?? [])].sort(
      (a, b) => a.timeline_start - b.timeline_start || b.duration - a.duration
    )) {
      const leftPx = ov.timeline_start * pxPerSec;
      const widthPx = Math.max(28, ov.duration * pxPerSec - 2);
      let row = rowEndPx.findIndex((endPx) => endPx <= leftPx + 0.5);
      if (row < 0) {
        row = rowEndPx.length;
        rowEndPx.push(leftPx + widthPx + 3);
      } else {
        rowEndPx[row] = leftPx + widthPx + 3;
      }
      placed.push({ ov, row, widthPx });
    }
    return { fxPlaced: placed, fxRowCount: Math.max(1, rowEndPx.length) };
  }, [timeline?.overlays, pxPerSec]);
  const fxRowPitch = fxRowCount >= 4 ? 23 : 27;
  const fxPillH = fxRowCount >= 4 ? 19 : 23;
  const isFxCollapsed = fxCollapsed && fxRowCount >= 2;
  const fxLaneHeight = isFxCollapsed ? 28 : fxRowCount * fxRowPitch + 4;
  const rulerMajorStep =
    pxPerSec >= 80
      ? 1
      : pxPerSec >= 36
      ? 2
      : pxPerSec >= 18
      ? 5
      : pxPerSec >= 9
      ? 10
      : pxPerSec >= 5.5
      ? 15
      : 30;
  const trackGridStyle = useMemo(
    () => ({
      backgroundImage: `repeating-linear-gradient(to right, rgba(255, 255, 255, 0.032) 0 1px, transparent 1px ${
        rulerMajorStep * pxPerSec
      }px)`,
    }),
    [rulerMajorStep, pxPerSec]
  );
  const fmtPlayheadCode = (s: number) => {
    const safe = Math.max(0, s);
    const m = Math.floor(safe / 60);
    const rem = safe - m * 60;
    return `${String(m).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
  };

  const activeStyleCount =
    (timeline?.color_look && timeline.color_look !== "natural" ? 1 : 0) +
    (timeline?.lut_preset && timeline.lut_preset !== "none" ? 1 : 0) +
    (timeline?.letterbox ? 1 : 0) +
    (timeline?.vignette ? 1 : 0) +
    ((timeline?.film_grain ?? 0) > 0.05 ? 1 : 0) +
    (timeline?.chapter_bar ? 1 : 0) +
    (timeline?.sound_fx ? 1 : 0) +
    (timeline?.voice_enhance ? 1 : 0);

  const hasSpeechVideo = v1.some((c) => {
    const a = assetById(assets, c.asset_id);
    return a?.kind === "video" && (a.signals.speech_segments?.length ?? 0) > 0;
  });

  return (
    <section
      ref={timelineZoneRef}
      className="timeline-zone"
      aria-label="Interactive Timeline"
      onDragEnter={(e) => {
        if (onDropOsFilesOnTrack && isOsFileDrag(e)) {
          timelineOsDragDepthRef.current += 1;
          setDraggingOsFiles(true);
        }
      }}
      onDragLeave={(e) => {
        if (isOsFileDrag(e)) {
          timelineOsDragDepthRef.current = Math.max(0, timelineOsDragDepthRef.current - 1);
          if (timelineOsDragDepthRef.current === 0) setDraggingOsFiles(false);
        }
      }}
      onDrop={() => {
        timelineOsDragDepthRef.current = 0;
        setDraggingOsFiles(false);
      }}
    >
      {onResizeHeight && (
        <div
          className="timeline-resize-handle"
          title="Drag up or down to resize timeline (double-click to fit tracks)"
          data-testid="timeline-resize-handle"
          onDoubleClick={() => {
            const fit = computeMaxTimelineHeight();
            onResizeHeight(fit, fit);
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            resizeDragYRef.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (resizeDragYRef.current === null) return;
            const dy = resizeDragYRef.current - e.clientY;
            resizeDragYRef.current = e.clientY;
            if (Math.abs(dy) > 0) onResizeHeight(dy, computeMaxTimelineHeight());
          }}
          onPointerUp={() => {
            resizeDragYRef.current = null;
          }}
        />
      )}
      {/* Clean, Uncluttered Timeline Toolbar */}
      <div className="timeline-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div className="pill-group">
            <button
              className={`pill-btn ${viewMode === "tracks" ? "active" : ""}`}
              onClick={() => switchViewMode("tracks")}
              data-testid="timeline-tab-tracks"
            >
              <SlidersHorizontal size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
              Tracks
            </button>
            <button
              className={`pill-btn ${viewMode === "transcript" ? "active" : ""}`}
              onClick={() => switchViewMode("transcript")}
              data-testid="timeline-tab-transcript"
            >
              <FileText size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
              Transcript
            </button>
          </div>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onAddGraphic(currentTime)}
            disabled={!timeline}
            title="Add Text layer at playhead (T)"
            data-testid="add-graphic-menu-btn"
          >
            <Plus size={12} />
            Text
          </button>

          {onRecordVoiceover && (
            <button
              type="button"
              className={`btn btn-sm ${recordingVo ? "btn-red vo-recording-btn" : ""}`}
              disabled={!timeline}
              onClick={() => void handleToggleVoiceover()}
              title={
                recordingVo
                  ? "Stop voiceover recording and attach to timeline"
                  : "Record live microphone voiceover onto the audio track"
              }
              aria-label={recordingVo ? "Stop voiceover recording" : "Record live voiceover"}
              data-testid="record-vo-btn"
            >
              {recordingVo ? (
                <>
                  <Square size={9} fill="currentColor" />
                  <span>{voElapsed.toFixed(1)}s</span>
                </>
              ) : (
                <>
                  <Mic size={11} />
                  <span>VO</span>
                </>
              )}
            </button>
          )}

          {viewMode === "tracks" && (
            <button
              type="button"
              className={`btn btn-sm ${snapEnabled ? "snap-active" : ""}`}
              onClick={() => setSnapEnabled((v) => !v)}
              title="Toggle Magnetic Snap to beats, cuts & playhead (N)"
              data-testid="timeline-snap-btn"
              aria-pressed={snapEnabled}
            >
              <Magnet size={11} />
              Snap
            </button>
          )}
          {viewMode === "tracks" && onToggleRipple && (
            <button
              type="button"
              className={`btn btn-sm ${rippleEnabled ? "snap-active" : ""}`}
              onClick={onToggleRipple}
              title={
                rippleEnabled
                  ? "Ripple Edit: ON (R) — deleting V1 clips closes gaps automatically"
                  : "Ripple Edit: OFF (R) — Lift delete keeps gaps & downstream timing intact"
              }
              data-testid="timeline-ripple-btn"
              aria-pressed={rippleEnabled}
            >
              Ripple
            </button>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {pendingHunks.length > 0 &&
            (agentBusy ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  background: "rgba(110, 168, 254, 0.08)",
                  border: "1px solid rgba(110, 168, 254, 0.28)",
                  borderRadius: 7,
                  padding: "3px 8px",
                }}
                title="AI Director is still refining this cut — Accept & Discard appear once finished"
                data-testid="diff-drafting-pill"
              >
                <Loader2 size={11} className="spin" color="#93c5fd" />
                <span style={{ fontSize: 11.5, color: "#bfdbfe", fontWeight: 500 }}>
                  Drafting {pendingHunks.length} {pendingHunks.length === 1 ? "edit" : "edits"}…
                </span>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  background: "rgba(48, 209, 136, 0.08)",
                  border: "1px solid rgba(48, 209, 136, 0.35)",
                  borderRadius: 7,
                  padding: "2px 7px",
                }}
                data-testid="diff-banner"
              >
                <span style={{ fontSize: 11.5, color: "var(--green)", fontWeight: 600 }}>
                  {pendingHunks.length} {pendingHunks.length === 1 ? "edit" : "edits"}
                </span>
                <button
                  className="btn btn-green btn-sm"
                  onClick={onAcceptAllDiff}
                  data-testid="accept-all-diff-btn"
                >
                  <Check size={11} /> Accept
                </button>
                <button
                  className="btn btn-red btn-sm"
                  onClick={onRejectAllDiff}
                  aria-label="Discard proposed edits"
                  title="Discard proposed edits"
                >
                  <X size={11} />
                </button>
              </div>
            ))}

          {timeline && (v1.length > 0 || (timeline.overlays?.length ?? 0) > 0) && (
            <>
              {/* Single Clean Style Popover replacing 5 cluttered finishing buttons */}
              <div ref={styleRef} style={{ position: "relative" }}>
                <button
                  className={`btn btn-sm ${styleMenuOpen ? "toolbar-btn-active" : ""}`}
                  onClick={() => {
                    setStyleMenuOpen((v) => !v);
                  }}
                  data-testid="style-popover-btn"
                >
                  <Palette size={12} />
                  Style{activeStyleCount > 0 ? ` (${activeStyleCount})` : ""}
                </button>
                {styleMenuOpen && (
                  <div className="style-popover" data-testid="style-popover">
                    <div className="popover-section-title">Film Finishing</div>
                    <div className="toggle-row">
                      <span>Color Look</span>
                      <StudioSelect
                        ariaLabel="Color look"
                        align="right"
                        minMenuWidth={150}
                        value={timeline.color_look ?? "natural"}
                        options={[
                          { value: "natural", label: "Natural" },
                          { value: "warm_golden", label: "Warm Golden" },
                          { value: "cool_cinema", label: "Cool Cinema" },
                          { value: "teal_orange", label: "Teal & Orange" },
                          { value: "noir_bw", label: "Noir B&W" },
                        ]}
                        onChange={(v) => onColorLookChange(v as ColorLook)}
                      />
                    </div>
                    {onLutPresetChange && (
                      <div className="toggle-row" style={{ marginTop: 4 }}>
                        <span>Film LUT</span>
                        <StudioSelect
                          ariaLabel="Global Film LUT"
                          align="right"
                          minMenuWidth={150}
                          value={timeline.lut_preset ?? "none"}
                          options={Object.values(LUT_PRESETS).map((l) => ({
                            value: l.id,
                            label: l.label,
                          }))}
                          onChange={(v) => onLutPresetChange(v as LutPreset)}
                        />
                      </div>
                    )}
                    <div className="popover-divider" />
                    <div className="toggle-row">
                      <span>2.39:1 Cinema Bars</span>
                      <StudioSwitch
                        checked={Boolean(timeline.letterbox)}
                        onChange={onToggleLetterbox}
                        ariaLabel="2.39:1 Cinema Bars"
                        testId="toggle-letterbox-switch"
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Edge Vignette</span>
                      <StudioSwitch
                        checked={Boolean(timeline.vignette)}
                        onChange={onToggleVignette}
                        ariaLabel="Edge Vignette"
                        testId="toggle-vignette-switch"
                      />
                    </div>
                    <div className="toggle-row">
                      <span>35mm Film Grain</span>
                      <StudioSwitch
                        checked={(timeline.film_grain ?? 0) > 0.05}
                        onChange={onToggleGrain}
                        ariaLabel="35mm Film Grain"
                        testId="toggle-grain-switch"
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Chapter Progress Bar</span>
                      <StudioSwitch
                        checked={Boolean(timeline.chapter_bar)}
                        onChange={onToggleChapterBar}
                        ariaLabel="Chapter Progress Bar"
                        testId="toggle-chapter-bar-switch"
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Auto Sound FX</span>
                      <StudioSwitch
                        checked={Boolean(timeline.sound_fx)}
                        onChange={onToggleSoundFx}
                        ariaLabel="Auto Sound FX"
                        testId="toggle-sfx-btn"
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Studio Voice EQ</span>
                      <StudioSwitch
                        checked={Boolean(timeline.voice_enhance)}
                        onChange={onToggleVoiceEnhance}
                        ariaLabel="Studio Voice EQ"
                        testId="toggle-voice-eq-btn"
                      />
                    </div>
                    {onAddAdjustmentLayer && (
                      <>
                        <div className="popover-divider" />
                        <button
                          type="button"
                          className="popover-action-btn"
                          onClick={() => {
                            onAddAdjustmentLayer(currentTime);
                            setStyleMenuOpen(false);
                          }}
                          title="Add an Adjustment Layer over the playhead to grade multiple clips at once"
                          data-testid="add-adjustment-layer-btn"
                        >
                          <Layers size={12} />
                          <span>+ Adjustment Layer</span>
                        </button>
                      </>
                    )}
                    {onColorMatchClips && v1.length >= 2 && (
                      <>
                        <div className="popover-divider" />
                        <button
                          type="button"
                          className="popover-action-btn"
                          onClick={() => {
                            onColorMatchClips();
                            setStyleMenuOpen(false);
                          }}
                          title="Match exposure, contrast & saturation across clips"
                          data-testid="color-match-btn"
                        >
                          <Palette size={12} />
                          <span>Color Match Clips</span>
                        </button>
                      </>
                    )}
                    {hasSpeechVideo && (
                      <>
                        <div className="popover-divider" />
                        <button
                          type="button"
                          className="popover-action-btn"
                          onClick={() => {
                            onTightenSpeech();
                            setStyleMenuOpen(false);
                          }}
                          data-testid="tighten-speech-btn"
                        >
                          <Scissors size={12} />
                          <span>Remove Silences (Auto-Cut)</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              <button
                className="btn btn-sm"
                onClick={onAutoFixLint}
                disabled={pendingHunks.length > 0}
                title={
                  pendingHunks.length > 0
                    ? "Apply or discard pending changes before running Auto-Polish"
                    : "Snap cuts to beats & musical drops, add J-cuts & check pacing (⌘Z to undo)"
                }
                data-testid="autofix-btn"
              >
                <ShieldCheck
                  size={13}
                  color={
                    !lintReport
                      ? "var(--text-2)"
                      : lintReport.score >= 85
                      ? "var(--green)"
                      : "var(--amber)"
                  }
                />
                {lintReport ? `Polish ${lintReport.score}` : "Auto-Polish"}
              </button>
            </>
          )}

          {viewMode === "tracks" && (
            <div
              className="timeline-zoom-bar"
              title="Zoom timeline (drag slider, ⌥/⌘ + Scroll, +/- keys, or double-click to Fit)"
            >
              <button
                type="button"
                className="timeline-zoom-icon-btn"
                onClick={() => applyTimelineZoom(pxPerSec / 1.3)}
                aria-label="Zoom out timeline"
                title="Zoom out (−)"
              >
                <Minus size={12} />
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={pxToZoomSlider(pxPerSec)}
                onChange={(e) => applyTimelineZoom(zoomSliderToPx(Number(e.target.value)))}
                onDoubleClick={() => {
                  const dur = contentDur > 0 ? Math.max(contentDur, 8) : 30;
                  setPxPerSec(
                    Math.max(
                      MIN_PX_PER_SEC,
                      Math.min(MAX_PX_PER_SEC, Math.round((viewportLaneWidth / dur) * 10) / 10)
                    )
                  );
                }}
                className="timeline-zoom-slider"
                aria-label="Timeline zoom level"
                data-testid="timeline-zoom-slider"
              />
              <button
                type="button"
                className="timeline-zoom-icon-btn"
                onClick={() => applyTimelineZoom(pxPerSec * 1.3)}
                aria-label="Zoom in timeline"
                title="Zoom in (+)"
              >
                <Plus size={12} />
              </button>
              <button
                type="button"
                className="timeline-zoom-fit-btn"
                onClick={() => {
                  const dur = contentDur > 0 ? Math.max(contentDur, 8) : 30;
                  setPxPerSec(
                    Math.max(
                      MIN_PX_PER_SEC,
                      Math.min(MAX_PX_PER_SEC, Math.round((viewportLaneWidth / dur) * 10) / 10)
                    )
                  );
                }}
                title="Fit timeline to window (⇧Z)"
                aria-label="Fit timeline to window"
                data-testid="timeline-zoom-fit-btn"
              >
                Fit
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Multi-Clip Batch Inspector Bar — shown when 2+ clips are Shift/Cmd-selected */}
      <BatchClipBar
        selectedClips={selectedMultiClips}
        timeline={timeline}
        onUpdateClip={onUpdateClip}
        onDeleteClip={onDeleteClip}
        onBatchUpdateClips={onBatchUpdateClips}
        onBatchDeleteClips={onBatchDeleteClips}
        copiedAttrLabel={copiedAttrLabel}
        onCopyClipAttributes={onCopyClipAttributes}
        onPasteClipAttributes={onPasteClipAttributes}
        onClearSelection={() => {
          setMultiSelectedClipIds([]);
          onSelectClip(null);
        }}
      />

      {/* Contextual Inspector Strip — ONLY shown when a single Clip or Graphic is clicked! */}
      {selectedClip && selectedMultiClips.length < 2 && (
        <div className="inspector-bar" data-testid="clip-inspector-bar">
          <span style={{ fontWeight: 600, color: "var(--accent)" }}>
            Clip: {selectedClip.label || selectedClip.asset_id} ({selectedClip.duration.toFixed(1)}s)
          </span>
          {(() => {
            const selAsset = assetById(assets, selectedClip.asset_id);
            if (
              selAsset?.kind === "scene_3d" &&
              selAsset.scene_config &&
              (selAsset.scene_config as Record<string, unknown>).template === "travel_globe_3d" &&
              onSetScene3dStyle
            ) {
              const curStyle = String(
                (selAsset.scene_config as Record<string, unknown>).style || "wrapped"
              );
              return (
                <StudioSelect
                  ariaLabel="3D Globe Style"
                  prefix="3D Style:"
                  direction="up"
                  minMenuWidth={154}
                  value={curStyle}
                  options={[
                    { value: "wrapped", label: "Wrapped (Rec)" },
                    { value: "journal", label: "Travel Journal" },
                    { value: "editorial", label: "Editorial Serif" },
                    { value: "modern", label: "Modern Sans" },
                  ]}
                  onChange={(v) =>
                    onSetScene3dStyle(
                      selAsset.id,
                      v as "wrapped" | "editorial" | "modern" | "journal"
                    )
                  }
                />
              );
            }
            return null;
          })()}
          <StudioSelect
            ariaLabel="Clip transition"
            prefix="In:"
            direction="up"
            value={selectedClip.transition_in}
            options={[
              { value: "cut", label: "Cut" },
              { value: "crossfade", label: "Crossfade" },
              { value: "flash_white", label: "Flash White" },
              { value: "dip_black", label: "Dip Black" },
              { value: "slide_left", label: "Slide Left" },
              { value: "slide_up", label: "Slide Up" },
              { value: "wipe_right", label: "Wipe Right" },
              { value: "zoom_in", label: "Zoom In" },
              { value: "circle_open", label: "Circle Open" },
              { value: "radial", label: "Radial Sweep" },
              { value: "pixelize", label: "Pixelize" },
            ]}
            onChange={(v) => onSetClipTransition(selectedClip.id, v as TransitionKind)}
          />
          <StudioSelect
            ariaLabel="Clip speed or speed ramp"
            prefix="Speed:"
            direction="up"
            minMenuWidth={155}
            value={
              selectedClip.speed_ramp?.preset && selectedClip.speed_ramp.preset !== "none"
                ? `ramp:${selectedClip.speed_ramp.preset}`
                : String(selectedClip.speed || 1)
            }
            options={[
              { value: "0.5", label: "0.5×" },
              { value: "0.75", label: "0.75×" },
              { value: "1", label: "1×" },
              { value: "1.4", label: "1.4×" },
              { value: "2", label: "2×" },
              { value: "4", label: "4×" },
              { value: "ramp:beat_drop", label: "Ramp · Beat Drop" },
              { value: "ramp:hero_slowmo", label: "Ramp · Hero Slow-Mo" },
              { value: "ramp:fast_in", label: "Ramp · Fast In" },
              { value: "ramp:fast_out", label: "Ramp · Fast Out" },
            ]}
            onChange={(v) => {
              if (v.startsWith("ramp:")) {
                const preset = v.slice(5) as SpeedRampPreset;
                onUpdateClip({
                  ...selectedClip,
                  speed: 1,
                  speed_ramp: buildSpeedRampSpec(preset, selectedClip.duration),
                });
              } else {
                onUpdateClip({
                  ...selectedClip,
                  speed: Number(v),
                  speed_ramp: null,
                });
                onSetClipSpeed(selectedClip.id, Number(v));
              }
            }}
          />
          {selectedClip.track === 2 && (
            <StudioSelect
              ariaLabel="V2 layout"
              prefix="Layout:"
              direction="up"
              minMenuWidth={138}
              value={selectedClip.layout ?? "pip"}
              options={[
                { value: "pip", label: "PiP Corner" },
                { value: "split_left", label: "Split Left 50%" },
                { value: "split_right", label: "Split Right 50%" },
                { value: "split_top", label: "Split Top 50%" },
                { value: "split_bottom", label: "Split Bottom 50%" },
                { value: "full", label: "Full Cutaway" },
              ]}
              onChange={(v) =>
                onUpdateClip({ ...selectedClip, layout: v as ClipLayout })
              }
            />
          )}
          {selectedClip.alternatives.length > 0 && (
            <button
              className="btn btn-sm"
              onClick={() => onSwapAlt(selectedClip.id)}
              title="Swap with runner-up alternative shot"
            >
              <RefreshCw size={11} /> Swap Alt
            </button>
          )}
          <StudioSelect
            ariaLabel="Clip motion"
            prefix="Motion:"
            direction="up"
            minMenuWidth={128}
            value={
              Math.abs(selectedClip.motion.end_scale - selectedClip.motion.start_scale) < 0.01 &&
              Math.abs(selectedClip.motion.end_x - selectedClip.motion.start_x) < 0.01
                ? "static"
                : selectedClip.motion.end_x > selectedClip.motion.start_x + 0.05
                ? "pan_right"
                : selectedClip.motion.end_x < selectedClip.motion.start_x - 0.05
                ? "pan_left"
                : selectedClip.motion.end_scale < selectedClip.motion.start_scale
                ? "zoom_out"
                : "zoom_in"
            }
            options={[
              { value: "zoom_in", label: "Zoom In" },
              { value: "zoom_out", label: "Zoom Out" },
              { value: "pan_right", label: "Pan Right" },
              { value: "pan_left", label: "Pan Left" },
              { value: "static", label: "Static" },
            ]}
            onChange={(v) =>
              onSetClipMotion(
                selectedClip.id,
                v as "zoom_in" | "zoom_out" | "pan_right" | "pan_left" | "static"
              )
            }
          />
          <button
            className="btn btn-sm"
            onClick={() =>
              onSetClipVolume(
                selectedClip.id,
                selectedClip.volume > 0.05 ? 0 : 0.85
              )
            }
            title="Toggle clip audio mute/unmute (M)"
            aria-label={selectedClip.volume > 0.05 ? "Mute clip audio" : "Unmute clip audio"}
          >
            {selectedClip.volume > 0.05 ? (
              <>
                <Volume2 size={11} /> {Math.round(selectedClip.volume * 100)}%
              </>
            ) : (
              <>
                <VolumeX size={11} color="var(--text-3)" /> Muted
              </>
            )}
          </button>
          <StudioSelect
            ariaLabel="Clip visual FX"
            prefix="FX:"
            direction="up"
            minMenuWidth={145}
            value={
              (selectedClip.rgb_glitch ?? 0) > 0.05
                ? "rgb_glitch"
                : (selectedClip.camera_shake ?? 0) > 0.05
                ? "camera_shake"
                : selectedClip.light_leak
                ? "light_leak"
                : selectedClip.zoom_punch
                ? "zoom_punch"
                : (selectedClip.blur ?? 0) > 0.05
                ? "blur"
                : "none"
            }
            options={[
              { value: "none", label: "Clean" },
              { value: "zoom_punch", label: "Impact Punch" },
              { value: "camera_shake", label: "Camera Shake" },
              { value: "rgb_glitch", label: "RGB Glitch" },
              { value: "light_leak", label: "35mm Light Leak" },
              { value: "blur", label: "Depth Blur" },
            ]}
            onChange={(v) =>
              onUpdateClip({
                ...selectedClip,
                blur: v === "blur" ? 0.45 : 0,
                camera_shake: v === "camera_shake" ? 0.65 : 0,
                rgb_glitch: v === "rgb_glitch" ? 0.6 : 0,
                light_leak: v === "light_leak",
                zoom_punch: v === "zoom_punch",
              })
            }
          />
          <button
            className="btn btn-sm"
            onClick={onSplitAtPlayhead}
            title="Split clip at playhead (⌘B or S)"
          >
            <Scissors size={11} /> Split
          </button>
          {onDetachAudio &&
            assetById(assets, selectedClip.asset_id)?.kind === "video" &&
            assetById(assets, selectedClip.asset_id)?.has_audio && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onDetachAudio(selectedClip.id)}
                title="Detach embedded audio to dedicated audio track A3+ (⌥⌘B)"
                data-testid="detach-audio-btn"
              >
                <Unlink size={11} /> Detach Audio
              </button>
            )}

          {/* Clean upward "Color" popover (Temp, Tint, Exposure, Contrast, Sat, Film LUT) */}
          <div ref={clipColorRef} style={{ position: "relative" }}>
            <button
              type="button"
              className={`btn btn-sm ${
                clipColorOpen || hasNonDefaultColorGrade(selectedClip.color)
                  ? "toolbar-btn-active"
                  : ""
              }`}
              onClick={() => {
                setClipColorOpen((v) => !v);
                setClipMoreOpen(false);
                setClipKfOpen(false);
              }}
              title="Color grade & Film LUT"
              data-testid="clip-color-popover-btn"
            >
              <Palette size={11} /> Color
            </button>
            {clipColorOpen && (
              <div className="clip-more-popover" style={{ width: 256 }} data-testid="clip-color-popover">
                <div className="toggle-row">
                  <span>Film LUT</span>
                  <StudioSelect
                    ariaLabel="Clip Film LUT"
                    align="right"
                    minMenuWidth={140}
                    value={selectedClip.color.lut_preset ?? "none"}
                    options={Object.values(LUT_PRESETS).map((l) => ({
                      value: l.id,
                      label: l.label,
                    }))}
                    onChange={(v) =>
                      onUpdateClip({
                        ...selectedClip,
                        color: { ...selectedClip.color, lut_preset: v as LutPreset },
                      })
                    }
                  />
                </div>
                {(
                  [
                    ["Temp", "temperature", -1, 1, 0.05, 0],
                    ["Tint", "tint", -1, 1, 0.05, 0],
                    ["Exposure", "exposure", -1, 1, 0.05, 0],
                    ["Contrast", "contrast", 0.65, 1.45, 0.05, 1],
                    ["Saturation", "saturation", 0, 1.8, 0.05, 1],
                  ] as const
                ).map(([lbl, field, minV, maxV, stepV, defV]) => {
                  const val = Number(selectedClip.color[field] ?? defV);
                  return (
                    <div className="toggle-row" key={field} style={{ gap: 8 }}>
                      <span style={{ minWidth: 62 }}>{lbl}</span>
                      <input
                        type="range"
                        min={minV}
                        max={maxV}
                        step={stepV}
                        value={val}
                        onChange={(e) =>
                          onUpdateClip({
                            ...selectedClip,
                            color: { ...selectedClip.color, [field]: Number(e.target.value) },
                          })
                        }
                        style={{ flex: 1, minWidth: 0, width: "100%", accentColor: "var(--accent)" }}
                      />
                      <span style={{ fontSize: 10, minWidth: 32, textAlign: "right", color: "var(--text-2)" }}>
                        {val.toFixed(2)}
                      </span>
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ width: "100%", justifyContent: "center", marginTop: 4 }}
                  onClick={() =>
                    onUpdateClip({
                      ...selectedClip,
                      color: {
                        brightness: 0,
                        contrast: 1,
                        saturation: 1,
                        temperature: 0,
                        tint: 0,
                        exposure: 0,
                        highlights: 0,
                        shadows: 0,
                        lut_preset: "none",
                        lut_path: null,
                      },
                    })
                  }
                >
                  Reset Color
                </button>
              </div>
            )}
          </div>

          {/* Clean upward Keyframes popover (inline ◆ diamonds without graph-editor bloat!) */}
          <div ref={clipKfRef} style={{ position: "relative" }}>
            {(() => {
              const kfCount = selectedClip.keyframes
                ? Object.values(selectedClip.keyframes).reduce(
                    (sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0),
                    0
                  )
                : 0;
              const localPlayT = Math.max(
                0,
                Math.min(selectedClip.duration, currentTime - selectedClip.timeline_start)
              );
              return (
                <>
                  <button
                    type="button"
                    className={`btn btn-sm ${clipKfOpen || kfCount > 0 ? "toolbar-btn-active" : ""}`}
                    onClick={() => {
                      setClipKfOpen((v) => !v);
                      setClipColorOpen(false);
                      setClipMoreOpen(false);
                    }}
                    title="Add or edit keyframe animation points"
                    aria-label={kfCount > 0 ? `Keyframes (${kfCount} active)` : "Add or edit keyframes"}
                    data-testid="clip-keyframes-btn"
                  >
                    ◆{kfCount > 0 ? ` ${kfCount}` : ""}
                  </button>
                  {clipKfOpen && (
                    <div className="clip-more-popover" style={{ minWidth: 225 }} data-testid="clip-keyframes-popover">
                      <div className="popover-section-title">
                        Keyframes @ {localPlayT.toFixed(1)}s
                      </div>
                      <button
                        type="button"
                        className="popover-action-btn"
                        onClick={() => {
                          const curScale = evaluateKeyframeTrack(
                            selectedClip.keyframes?.scale,
                            localPlayT,
                            selectedClip.motion.end_scale || 1.15
                          );
                          const curX = evaluateKeyframeTrack(
                            selectedClip.keyframes?.x,
                            localPlayT,
                            selectedClip.motion.end_x || 0.5
                          );
                          const curY = evaluateKeyframeTrack(
                            selectedClip.keyframes?.y,
                            localPlayT,
                            selectedClip.motion.end_y || 0.5
                          );
                          onUpdateClip({
                            ...selectedClip,
                            keyframes: {
                              ...(selectedClip.keyframes ?? {}),
                              scale: upsertKeyframePoint(selectedClip.keyframes?.scale, localPlayT, curScale),
                              x: upsertKeyframePoint(selectedClip.keyframes?.x, localPlayT, curX),
                              y: upsertKeyframePoint(selectedClip.keyframes?.y, localPlayT, curY),
                            },
                          });
                        }}
                      >
                        ◆ Drop Transform Keyframe Here
                      </button>
                      <button
                        type="button"
                        className="popover-action-btn"
                        onClick={() => {
                          const d = Math.max(1.2, selectedClip.duration);
                          onUpdateClip({
                            ...selectedClip,
                            keyframes: {
                              ...(selectedClip.keyframes ?? {}),
                              scale: [
                                { time_sec: 0, value: 1.0, easing: "ease_in_out" },
                                { time_sec: Math.round(d * 0.35 * 10) / 10, value: 1.35, easing: "ease_in_out" },
                                { time_sec: Math.round(d * 0.72 * 10) / 10, value: 1.35, easing: "linear" },
                                { time_sec: Math.round(d * 10) / 10, value: 1.0, easing: "ease_out" },
                              ],
                            },
                          });
                        }}
                      >
                        <Sparkles size={11} style={{ flexShrink: 0 }} aria-hidden="true" />
                        <span>Preset: Zoom In → Hold → Out</span>
                      </button>
                      <button
                        type="button"
                        className="popover-action-btn"
                        onClick={() => {
                          const d = Math.max(0.8, selectedClip.duration);
                          const f = Math.min(0.45, d * 0.25);
                          onUpdateClip({
                            ...selectedClip,
                            keyframes: {
                              ...(selectedClip.keyframes ?? {}),
                              opacity: [
                                { time_sec: 0, value: 0, easing: "ease_out" },
                                { time_sec: Math.round(f * 100) / 100, value: 1, easing: "linear" },
                                { time_sec: Math.round((d - f) * 100) / 100, value: 1, easing: "ease_in_out" },
                                { time_sec: Math.round(d * 100) / 100, value: 0, easing: "ease_out" },
                              ],
                            },
                          });
                        }}
                      >
                        <Sparkles size={11} style={{ flexShrink: 0 }} aria-hidden="true" />
                        <span>Preset: Smooth Fade In / Out</span>
                      </button>
                      {kfCount > 0 && (
                        <>
                          <div className="popover-divider" />
                          <button
                            type="button"
                            className="btn btn-sm btn-red"
                            style={{ width: "100%", justifyContent: "center" }}
                            onClick={() => onUpdateClip({ ...selectedClip, keyframes: undefined })}
                          >
                            Clear Keyframes ({kfCount})
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          {/* Clean upward "More" popover for secondary tweaks (Compositing, Chroma Key, Exposure, Flip, Rev, Freeze, Slip In, Duplicate) */}
          <div ref={clipMoreRef} style={{ position: "relative" }}>
            <button
              type="button"
              className={`btn btn-sm ${clipMoreOpen ? "toolbar-btn-active" : ""}`}
              onClick={() => {
                setClipMoreOpen((v) => !v);
                setClipColorOpen(false);
                setClipKfOpen(false);
              }}
              title="Compositing, Chroma Key, Flip, Reverse, Freeze, Slip In"
              data-testid="clip-more-popover-btn"
            >
              <MoreHorizontal size={12} /> More
            </button>
            {clipMoreOpen && (
              <div className="clip-more-popover" data-testid="clip-more-popover">
                <div className="toggle-row" style={{ gap: 8 }}>
                  <span>Opacity</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={selectedClip.opacity ?? 1}
                    onChange={(e) =>
                      onUpdateClip({ ...selectedClip, opacity: Number(e.target.value) })
                    }
                    style={{ flex: 1, accentColor: "var(--accent)" }}
                  />
                  <span style={{ fontSize: 10, minWidth: 30, textAlign: "right" }}>
                    {Math.round((selectedClip.opacity ?? 1) * 100)}%
                  </span>
                </div>
                <div className="toggle-row" style={{ gap: 8 }}>
                  <span>Rotate</span>
                  <input
                    type="range"
                    min={-45}
                    max={45}
                    step={1}
                    value={selectedClip.rotation_deg ?? 0}
                    onChange={(e) =>
                      onUpdateClip({ ...selectedClip, rotation_deg: Number(e.target.value) })
                    }
                    style={{ flex: 1, accentColor: "var(--accent)" }}
                  />
                  <span style={{ fontSize: 10, minWidth: 30, textAlign: "right" }}>
                    {Math.round(selectedClip.rotation_deg ?? 0)}°
                  </span>
                </div>
                {selectedClip.track >= 2 && !selectedClip.is_adjustment_layer && (
                  <>
                    <div className="toggle-row">
                      <span>Blend</span>
                      <StudioSelect
                        ariaLabel="Blend mode"
                        align="right"
                        minMenuWidth={120}
                        value={selectedClip.blend_mode ?? "normal"}
                        options={[
                          { value: "normal", label: "Normal" },
                          { value: "screen", label: "Screen" },
                          { value: "multiply", label: "Multiply" },
                          { value: "overlay", label: "Overlay" },
                          { value: "lighten", label: "Lighten" },
                        ]}
                        onChange={(v) =>
                          onUpdateClip({ ...selectedClip, blend_mode: v as BlendMode })
                        }
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Mask</span>
                      <StudioSelect
                        ariaLabel="Mask shape"
                        align="right"
                        minMenuWidth={125}
                        value={selectedClip.mask?.shape ?? "none"}
                        options={[
                          { value: "none", label: "None" },
                          { value: "rounded_rect", label: "Rounded" },
                          { value: "circle", label: "Circle" },
                          { value: "split_feather", label: "Soft Split" },
                        ]}
                        onChange={(v) =>
                          onUpdateClip({
                            ...selectedClip,
                            mask: {
                              shape: v as MaskShape,
                              radius: v === "rounded_rect" ? 28 : undefined,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Green Screen</span>
                      <StudioSwitch
                        checked={Boolean(selectedClip.chroma_key?.enabled)}
                        onChange={() =>
                          onUpdateClip({
                            ...selectedClip,
                            chroma_key: {
                              enabled: !selectedClip.chroma_key?.enabled,
                              color_hex: selectedClip.chroma_key?.color_hex ?? "#00b140",
                              similarity: selectedClip.chroma_key?.similarity ?? 0.22,
                              blend: selectedClip.chroma_key?.blend ?? 0.08,
                            },
                          })
                        }
                        ariaLabel="Green Screen Chroma Key"
                      />
                    </div>
                  </>
                )}
                <div className="popover-divider" />
                <div className="toggle-row">
                  <span>Exposure</span>
                  <div className="pill-group">
                    <button
                      className="pill-btn"
                      style={{ padding: "2px 6px" }}
                      aria-label="Decrease clip exposure"
                      onClick={() => onNudgeClipBrightness(selectedClip.id, -0.05)}
                    >
                      −
                    </button>
                    <span style={{ fontSize: 10.5, padding: "2px 6px", color: "var(--text-1)" }}>
                      {selectedClip.color.brightness >= 0 ? "+" : ""}
                      {Math.round(selectedClip.color.brightness * 100)}
                    </span>
                    <button
                      className="pill-btn"
                      style={{ padding: "2px 6px" }}
                      aria-label="Increase clip exposure"
                      onClick={() => onNudgeClipBrightness(selectedClip.id, 0.05)}
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="toggle-row">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <FlipHorizontal size={11} color="var(--text-3)" /> Mirror / Flip
                  </span>
                  <StudioSwitch
                    checked={Boolean(selectedClip.flip_h)}
                    onChange={() => onUpdateClip({ ...selectedClip, flip_h: !selectedClip.flip_h })}
                    ariaLabel="Mirror or Flip clip"
                  />
                </div>
                {assetById(assets, selectedClip.asset_id)?.kind === "video" && (
                  <>
                    <div className="toggle-row">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <Rewind size={11} color="var(--text-3)" /> Reverse
                      </span>
                      <StudioSwitch
                        checked={Boolean(selectedClip.reverse)}
                        onChange={() =>
                          onUpdateClip({ ...selectedClip, reverse: !selectedClip.reverse })
                        }
                        ariaLabel="Reverse clip"
                      />
                    </div>
                    <div className="toggle-row">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <Snowflake size={11} color="var(--text-3)" /> Freeze Frame
                      </span>
                      <StudioSwitch
                        checked={Boolean(selectedClip.freeze_frame)}
                        onChange={() =>
                          onUpdateClip({
                            ...selectedClip,
                            freeze_frame: !selectedClip.freeze_frame,
                          })
                        }
                        ariaLabel="Freeze Frame"
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Stabilize Handheld</span>
                      <StudioSwitch
                        checked={Boolean(selectedClip.stabilize)}
                        onChange={() =>
                          onUpdateClip({
                            ...selectedClip,
                            stabilize: !selectedClip.stabilize,
                          })
                        }
                        ariaLabel="Stabilize Handheld Video"
                      />
                    </div>
                    <div className="toggle-row">
                      <span>Slip In-Point</span>
                      <div className="pill-group">
                        <button
                          className="pill-btn"
                          style={{ padding: "2px 5px" }}
                          aria-label="Slip clip in-point earlier by 2 seconds"
                          onClick={() =>
                            onUpdateClip({
                              ...selectedClip,
                              source_in: Math.max(0, Math.round((selectedClip.source_in - 2) * 10) / 10),
                            })
                          }
                        >
                          −2s
                        </button>
                        <span style={{ fontSize: 10, padding: "2px 5px", color: "var(--text-1)" }}>
                          {selectedClip.source_in.toFixed(0)}s
                        </span>
                        <button
                          className="pill-btn"
                          style={{ padding: "2px 5px" }}
                          aria-label="Slip clip in-point later by 2 seconds"
                          onClick={() =>
                            onUpdateClip({
                              ...selectedClip,
                              source_in: Math.round((selectedClip.source_in + 2) * 10) / 10,
                            })
                          }
                        >
                          +2s
                        </button>
                      </div>
                    </div>
                  </>
                )}
                {onCopyClipAttributes && (
                  <button
                    className="btn btn-sm"
                    style={{ width: "100%", justifyContent: "center", marginTop: 2 }}
                    onClick={() => {
                      onCopyClipAttributes(selectedClip);
                      setClipMoreOpen(false);
                    }}
                    data-testid="clip-copy-look-btn"
                  >
                    Copy Look (⌥⌘C)
                  </button>
                )}
                {onPasteClipAttributes && copiedAttrLabel && (
                  <button
                    className="btn btn-sm"
                    style={{
                      width: "100%",
                      justifyContent: "center",
                      marginTop: 2,
                      borderColor: "var(--accent)",
                      color: "var(--accent)",
                    }}
                    onClick={() => {
                      onPasteClipAttributes([selectedClip.id]);
                      setClipMoreOpen(false);
                    }}
                    data-testid="clip-paste-look-btn"
                  >
                    Paste Look from {copiedAttrLabel} (⌥⌘V)
                  </button>
                )}
                <button
                  className="btn btn-sm"
                  style={{ width: "100%", justifyContent: "center", marginTop: 2 }}
                  onClick={() => {
                    onDuplicateClip(selectedClip.id);
                    setClipMoreOpen(false);
                  }}
                >
                  <Copy size={11} /> Duplicate Clip (⌘D)
                </button>
              </div>
            )}
          </div>

          <button
            className="btn btn-sm"
            style={{ marginLeft: "auto" }}
            onClick={() => onSelectClip(null)}
            aria-label="Close inspector"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {selectedOverlay && (
        <div className="inspector-bar" data-testid="graphic-inspector-bar">
          <span style={{ fontWeight: 600, color: "var(--accent)" }}>
            {selectedOverlay.kind === "custom_canvas" ? "FX:" : "Text:"}
          </span>
          <input
            ref={graphicTextInputRef}
            data-testid="graphic-text-input"
            aria-label="Overlay text"
            value={selectedOverlay.text}
            onChange={(e) =>
              onUpdateOverlay({ ...selectedOverlay, text: e.target.value })
            }
            style={{ flex: "1 1 160px", maxWidth: 230, minWidth: 120, padding: "3px 7px", fontSize: 11.5 }}
          />
          <input
            aria-label="Overlay subtitle"
            placeholder="Subtitle..."
            value={selectedOverlay.subtext ?? ""}
            onChange={(e) =>
              onUpdateOverlay({ ...selectedOverlay, subtext: e.target.value || null })
            }
            style={{ flex: "1 1 190px", maxWidth: 300, minWidth: 130, padding: "3px 7px", fontSize: 11.5 }}
          />
          <StudioSelect
            ariaLabel="Text style"
            direction="up"
            value={selectedOverlay.kind}
            options={(() => {
              const basics: Array<{ value: string; label: string }> = [
                { value: "title", label: "Title" },
                { value: "subtitle", label: "Subtitle" },
                { value: "lower_third", label: "Lower-Third" },
              ];
              if (!basics.some((b) => b.value === selectedOverlay.kind)) {
                const customLabel =
                  selectedOverlay.kind === "custom_canvas"
                    ? "AI Graphic"
                    : selectedOverlay.kind.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
                basics.push({ value: selectedOverlay.kind, label: customLabel });
              }
              return basics;
            })()}
            onChange={(v) => {
              onUpdateOverlay({
                ...selectedOverlay,
                kind: v as OverlayKind,
                template_id: null,
                template_props: null,
              });
            }}
          />
          {selectedOverlay.template_id && isMotionTemplateId(selectedOverlay.template_id) && (
            <div ref={tplPropsRef} style={{ position: "relative" }}>
              <button
                type="button"
                className={`btn btn-sm ${tplPropsOpen ? "toolbar-btn-active" : ""}`}
                onClick={() => setTplPropsOpen((v) => !v)}
                title="Edit Motion Template properties"
                data-testid="template-props-btn"
              >
                <SlidersHorizontal size={11} /> Props
              </button>
              {tplPropsOpen && (() => {
                const tid = selectedOverlay.template_id!;
                const def = MOTION_TEMPLATES[tid];
                const curProps = { ...def.defaultProps, ...(selectedOverlay.template_props ?? {}) };
                const patchProp = (key: string, val: unknown) => {
                  const nextProps = { ...curProps, [key]: val };
                  onUpdateOverlay({
                    ...selectedOverlay,
                    text:
                      key === "title" || key === "headline" || key === "label"
                        ? String(val || selectedOverlay.text).slice(0, 80)
                        : selectedOverlay.text,
                    template_props: nextProps,
                    render_code: compileMotionTemplateToCode(tid, nextProps),
                  });
                };
                return (
                  <div className="clip-more-popover" style={{ minWidth: 250 }} data-testid="template-props-popover">
                    <div className="popover-section-title">{def.label} Template</div>
                    {def.fields.map((f) => (
                      <div className="toggle-row" key={f.key} style={{ gap: 8 }}>
                        <span style={{ minWidth: 74 }}>{f.label}</span>
                        {f.type === "boolean" ? (
                          <StudioSwitch
                            checked={Boolean(curProps[f.key])}
                            onChange={() => patchProp(f.key, !curProps[f.key])}
                            ariaLabel={f.label}
                          />
                        ) : f.type === "select" && f.options ? (
                          <StudioSelect
                            ariaLabel={f.label}
                            align="right"
                            minMenuWidth={120}
                            value={String(curProps[f.key] ?? f.options[0]!.value)}
                            options={f.options}
                            onChange={(nv) => patchProp(f.key, nv)}
                          />
                        ) : f.type === "number" ? (
                          <input
                            type="number"
                            min={f.min}
                            max={f.max}
                            step={f.step ?? 1}
                            value={Number(curProps[f.key] ?? 0)}
                            onChange={(e) => patchProp(f.key, Number(e.target.value))}
                            style={{ width: 78, padding: "2px 6px", fontSize: 11 }}
                          />
                        ) : f.type === "color" ? (
                          <input
                            type="color"
                            value={String(curProps[f.key] || "#6ea8fe")}
                            onChange={(e) => patchProp(f.key, e.target.value)}
                            style={{ width: 32, height: 22, padding: 0, border: "none", background: "transparent" }}
                          />
                        ) : (
                          <input
                            type="text"
                            value={String(curProps[f.key] ?? "")}
                            onChange={(e) => patchProp(f.key, e.target.value)}
                            style={{ flex: 1, minWidth: 110, padding: "2px 6px", fontSize: 11 }}
                          />
                        )}
                      </div>
                    ))}
                    <div className="popover-divider" />
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ width: "100%", justifyContent: "center" }}
                      onClick={() => {
                        onUpdateOverlay({
                          ...selectedOverlay,
                          template_id: null,
                          template_props: null,
                        });
                        setTplPropsOpen(false);
                      }}
                    >
                      Convert to Custom Code
                    </button>
                  </div>
                );
              })()}
            </div>
          )}
          <StudioSelect
            ariaLabel="Overlay animation"
            direction="up"
            value={selectedOverlay.animation ?? "slide_up"}
            options={[
              { value: "slide_up", label: "Slide Up" },
              { value: "typewriter", label: "Typewriter" },
              { value: "pop", label: "Pop" },
              { value: "fade", label: "Fade" },
            ]}
            onChange={(v) =>
              onUpdateOverlay({ ...selectedOverlay, animation: v as OverlayAnimation })
            }
          />
          <div className="pill-group" title="Graphic font size" data-testid="graphic-size-group">
            {(
              [
                ["S", 30],
                ["M", 44],
                ["L", 64],
              ] as const
            ).map(([lbl, px]) => {
              const cur = selectedOverlay.font_size || 44;
              const active =
                (lbl === "S" && cur < 38) ||
                (lbl === "M" && cur >= 38 && cur < 55) ||
                (lbl === "L" && cur >= 55);
              return (
                <button
                  key={lbl}
                  type="button"
                  className={`pill-btn ${active ? "active" : ""}`}
                  style={{ padding: "2px 6px", fontSize: 10.5 }}
                  onClick={() => onUpdateOverlay({ ...selectedOverlay, font_size: px })}
                >
                  {lbl}
                </button>
              );
            })}
          </div>
          <div className="graphic-swatch-row" title="Accent color" data-testid="graphic-swatch-row">
            {["#f4f4f6", "#6ea8fe", "#34d399", "#fbbf24", "#f87171"].map((hex) => {
              const isSel = (selectedOverlay.accent_color || "#6ea8fe").toLowerCase() === hex;
              return (
                <button
                  key={hex}
                  type="button"
                  className={`graphic-swatch-dot ${isSel ? "active" : ""}`}
                  style={{ background: hex }}
                  aria-label={`Set accent color ${hex}`}
                  onClick={() => onUpdateOverlay({ ...selectedOverlay, accent_color: hex })}
                />
              );
            })}
          </div>
          <button
            className="btn btn-sm"
            style={{ marginLeft: "auto" }}
            onClick={() => setSelectedOverlayId(null)}
            aria-label="Close graphic inspector"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {audioSelected && primaryAudio && !selectedClip && !selectedOverlay && (
        <AudioInspectorBar
          primaryAudio={primaryAudio}
          audioAsset={audioAsset}
          extraAudioTracks={extraAudioTracks}
          contentDur={contentDur}
          isLocked={isTrackLocked(`A${primaryAudio.track}`)}
          onUpdateAudio={onUpdateAudio}
          onClearAudioSelection={() => {
            setAudioSelected(false);
            setSelectedAudioId(null);
          }}
        />
      )}

      <div
        ref={timelineBodyRef}
        className="timeline-body"
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) {
            e.preventDefault();
            // Smooth exponential cursor-anchored zoom for both mouse scroll wheels & trackpad pinch
            const delta = Math.max(-80, Math.min(80, e.deltaY));
            const factor = Math.exp(-delta * 0.0085);
            applyTimelineZoom(pxPerSec * factor, e.clientX);
          }
        }}
      >
        {viewMode === "transcript" ? (
          <div
            key="transcript"
            className={`timeline-view-pane${viewAnim === "lift" ? " ui-tab-panel ui-tab-panel--lift" : ""}`}
          >
            <TranscriptView
              timeline={timeline}
              assets={assets}
              currentTime={currentTime}
              onSeek={onSeek}
              onDeleteRange={(s, e) => onDeleteTranscriptRange?.(s, e)}
              onRemoveFillers={() => onRemoveFillers?.()}
              onGenerateCaptions={(style) => onGenerateCaptions?.(style)}
              onAutoMatchBRoll={() => onAutoMatchBRoll?.()}
              onTranscribeSpeech={async (scriptText) => {
                await onTranscribeSpeech?.(scriptText);
              }}
              onSynthesizeScript={onSynthesizeScript}
              defaultCaptionStyle={defaultCaptionStyle}
              busy={busyAgent}
            />
          </div>
        ) : (
          <div
            key="tracks"
            className={viewAnim === "lift" ? "ui-tab-panel ui-tab-panel--lift" : undefined}
            style={{ minWidth: "100%", width: laneWidth + 72, position: "relative" }}
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const x = e.clientX - rect.left - 72;
              if (x >= 0 && x <= laneWidth) {
                updateSkimmerDom(Math.min(totalDur, Math.max(0, x / pxPerSec)));
              } else {
                updateSkimmerDom(null);
              }
            }}
            onPointerLeave={() => updateSkimmerDom(null)}
          >
            {/* Solid Opaque Sticky Timecode Ruler (Premiere Pro / Final Cut Pro style) */}
            <div className="timeline-ruler-row" data-testid="timeline-ruler">
              <div className="track-label timeline-ruler-corner" title="Current playhead timecode">
                <span className="ruler-timecode">{fmtPlayheadCode(currentTime)}</span>
              </div>
              <div
                className="timeline-ruler-track"
                style={{ minWidth: laneWidth }}
                onPointerDown={handleRulerPointerDown}
                onPointerMove={handleRulerPointerMove}
                onPointerUp={handleRulerPointerUp}
              >
                {(() => {
                  const majorStep = rulerMajorStep;
                  const minorDivs = majorStep === 1 ? 4 : majorStep === 2 ? 4 : 5;
                  const count = Math.ceil(rulerDur / majorStep) + 1;
                  const fmtRuler = (s: number) => {
                    const m = Math.floor(s / 60);
                    const rem = s % 60;
                    return m > 0 ? `${m}:${String(rem).padStart(2, "0")}` : `${rem}s`;
                  };
                  return Array.from({ length: count }).map((_, idx) => {
                    const sec = idx * majorStep;
                    return (
                      <div
                        key={sec}
                        style={{
                          position: "absolute",
                          left: sec * pxPerSec,
                          top: 0,
                          bottom: 0,
                          width: majorStep * pxPerSec,
                          pointerEvents: "none",
                        }}
                      >
                        <div
                          style={{
                            position: "absolute",
                            left: 0,
                            top: 4,
                            bottom: 0,
                            borderLeft: "1px solid rgba(255,255,255,0.16)",
                            paddingLeft: sec === 0 ? 8 : 4,
                            fontSize: 10,
                            fontVariantNumeric: "tabular-nums",
                            color: "var(--text-3)",
                          }}
                        >
                          {fmtRuler(sec)}
                        </div>
                        {Array.from({ length: minorDivs - 1 }).map((__, mIdx) => {
                          const frac = (mIdx + 1) / minorDivs;
                          const isHalf = Math.abs(frac - 0.5) < 0.01;
                          return (
                            <div
                              key={mIdx}
                              style={{
                                position: "absolute",
                                left: frac * majorStep * pxPerSec,
                                bottom: 0,
                                height: isHalf ? 7 : 4,
                                width: 1,
                                background: isHalf
                                  ? "rgba(255,255,255,0.18)"
                                  : "rgba(255,255,255,0.08)",
                              }}
                            />
                          );
                        })}
                      </div>
                    );
                  });
                })()}
                {(timeline?.markers ?? []).map((m) => {
                  const rawKind = (m.kind || "note").toLowerCase();
                  const kindClass =
                    rawKind === "drop" ||
                    rawKind === "chapter" ||
                    rawKind === "beat" ||
                    rawKind === "note"
                      ? rawKind
                      : "note";
                  const kindLabel =
                    kindClass === "drop"
                      ? "Music Drop"
                      : kindClass === "chapter"
                      ? "Chapter"
                      : kindClass === "beat"
                      ? "Beat"
                      : "Marker";
                  const tooltip = `${m.label ? `${m.label} · ` : ""}${kindLabel} (${m.time.toFixed(1)}s) — click to jump`;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={`ruler-marker ruler-marker--${kindClass}`}
                      style={{ left: m.time * pxPerSec }}
                      title={tooltip}
                      aria-label={tooltip}
                      data-testid={`ruler-marker-${kindClass}`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSeek(Math.max(0, Math.min(totalDur, m.time)));
                      }}
                    >
                      <span className="ruler-marker-dot" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="timeline-tracks-wrap">
            <div className="track-row" style={{ height: fxLaneHeight }}>
              <div
                className="track-label track-accent-fx"
                style={{
                  flexDirection: "column",
                  justifyContent: !isFxCollapsed && fxRowCount > 1 ? "flex-start" : "center",
                  paddingTop: !isFxCollapsed && fxRowCount > 1 ? 4 : 0,
                  gap: 0,
                }}
              >
                {fxRowCount <= 1 ? (
                  <span>FX</span>
                ) : isFxCollapsed ? (
                  <button
                    type="button"
                    className="track-collapse-btn"
                    onClick={() => setFxCollapsed(false)}
                    title={`Expand ${fxRowCount} FX layers (${fxPlaced.length} effects)`}
                    data-testid="fx-collapse-toggle"
                  >
                    <ChevronRight size={10} />
                    <span>FX</span>
                    <span className="track-count-pill">{fxPlaced.length}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="track-collapse-btn"
                      style={{ height: fxRowPitch }}
                      onClick={() => setFxCollapsed(true)}
                      title="Collapse stacked FX rows into a compact summary strip"
                      data-testid="fx-collapse-toggle"
                    >
                      <ChevronDown size={10} />
                      <span>FX1</span>
                    </button>
                    {Array.from({ length: fxRowCount - 1 }).map((_, rIdx) => (
                      <span
                        key={rIdx + 1}
                        style={{
                          height: fxRowPitch,
                          lineHeight: `${fxPillH}px`,
                          fontSize: 9.5,
                          paddingLeft: 12,
                          color: "var(--text-3)",
                        }}
                      >
                        FX{rIdx + 2}
                      </span>
                    ))}
                  </>
                )}
              </div>
              <div
                className="track-lane"
                style={{ minWidth: laneWidth, cursor: "ew-resize", ...trackGridStyle }}
                onPointerDown={handleEmptyLanePointerDown}
                onPointerMove={handleEmptyLanePointerMove}
                onPointerUp={handleEmptyLanePointerUp}
              >
                {isFxCollapsed ? (
                  fxPlaced.map(({ ov }) => {
                    const fxMeta = classifyFxOverlay(ov);
                    return (
                      <div
                        key={ov.id}
                        className="fx-collapsed-bar"
                        style={{
                          left: ov.timeline_start * pxPerSec,
                          width: Math.max(8, ov.duration * pxPerSec - 1),
                          background: fxMeta.borderActive,
                        }}
                        onMouseEnter={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setHoveredFx({ ov, x: rect.left + rect.width / 2, y: rect.top });
                        }}
                        onMouseLeave={() => {
                          setHoveredFx((cur) => (cur?.ov.id === ov.id ? null : cur));
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFxCollapsed(false);
                          setSelectedOverlayId(ov.id);
                          onSeek(ov.timeline_start + Math.min(0.4, ov.duration * 0.35));
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectClip(null);
                          setAudioSelected(false);
                          setSelectedOverlayId(ov.id);
                          setCtxMenu({ kind: "overlay", ov, x: e.clientX, y: e.clientY });
                        }}
                      />
                    );
                  })
                ) : (
                  <>
                {fxRowCount > 1 &&
                  Array.from({ length: fxRowCount - 1 }).map((_, rIdx) => (
                    <div
                      key={`fx-div-${rIdx}`}
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: (rIdx + 1) * fxRowPitch,
                        height: 1,
                        background: "rgba(255, 255, 255, 0.045)",
                        pointerEvents: "none",
                      }}
                    />
                  ))}
                {fxPlaced.map(({ ov, row }) => {
                  const isLiveOv = liveOverlay?.id === ov.id;
                  const dispStart = isLiveOv ? liveOverlay.start : ov.timeline_start;
                  const dispDur = isLiveOv ? liveOverlay.duration : ov.duration;
                  const fxWidthPx = Math.max(24, dispDur * pxPerSec - 2);
                  const fxMeta = classifyFxOverlay(ov);
                  const showFxText = fxWidthPx >= 46;
                  return (
                  <div
                    key={ov.id}
                    className={`clip-block fx-pill ${selectedOverlayId === ov.id ? "selected" : ""}`}
                    data-testid={`fx-pill-${ov.id}`}
                    style={{
                      left: dispStart * pxPerSec,
                      top: 2 + row * fxRowPitch,
                      bottom: "auto",
                      height: fxPillH,
                      width: fxWidthPx,
                      padding: showFxText ? "0 6px" : "0 2px",
                      justifyContent: showFxText ? "flex-start" : "center",
                      gap: showFxText ? 4 : 0,
                      background: isLiveOv ? fxMeta.bgActive : fxMeta.bg,
                      borderColor: isLiveOv ? fxMeta.borderActive : fxMeta.border,
                      color: fxMeta.badgeColor,
                      cursor: isLiveOv ? "grabbing" : "grab",
                      zIndex: isLiveOv ? 10 : undefined,
                    }}
                    onMouseEnter={(e) => {
                      if (overlayDragRef.current) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      setHoveredFx({ ov, x: rect.left + rect.width / 2, y: rect.top });
                    }}
                    onMouseLeave={() => {
                      setHoveredFx((cur) => (cur?.ov.id === ov.id ? null : cur));
                    }}
                    onClick={() => {
                      if (overlayDidDragRef.current) {
                        overlayDidDragRef.current = false;
                        return;
                      }
                      setHoveredFx(null);
                      onSelectClip(null);
                      setAudioSelected(false);
                      setSelectedOverlayId(ov.id);
                      onSeek(ov.timeline_start + Math.min(0.4, ov.duration * 0.35));
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setHoveredFx(null);
                      onSelectClip(null);
                      setAudioSelected(false);
                      setSelectedOverlayId(ov.id);
                      setCtxMenu({ kind: "overlay", ov, x: e.clientX, y: e.clientY });
                    }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      if ((e.target as HTMLElement).dataset.resize === "1") return;
                      e.stopPropagation();
                      setHoveredFx(null);
                      overlayDidDragRef.current = false;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      overlayDragRef.current = { ov, mode: "move", startX: e.clientX };
                    }}
                    onPointerMove={(e) => {
                      const drag = overlayDragRef.current;
                      if (!drag || drag.mode !== "move" || drag.ov.id !== ov.id) return;
                      if (Math.abs(e.clientX - drag.startX) > 4) overlayDidDragRef.current = true;
                      const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                      const rawStart = Math.max(0, Math.min(totalDur - 0.5, drag.ov.timeline_start + deltaSec));
                      const snap = snapTime(rawStart);
                      setSnapGuideTime(snap.snapped ? snap.time : null);
                      setLiveOverlay({ id: ov.id, start: snap.time, duration: drag.ov.duration });
                    }}
                    onPointerUp={(e) => {
                      const drag = overlayDragRef.current;
                      overlayDragRef.current = null;
                      setLiveOverlay(null);
                      setSnapGuideTime(null);
                      if (!drag || drag.mode !== "move") return;
                      const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                      if (Math.abs(deltaSec) > 0.08) {
                        overlayDidDragRef.current = true;
                        const rawStart = Math.max(0, Math.min(totalDur - 0.5, drag.ov.timeline_start + deltaSec));
                        const snap = snapTime(rawStart);
                        onUpdateOverlay({ ...drag.ov, timeline_start: snap.time });
                      }
                    }}
                  >
                    {fxCategoryIcon(fxMeta.category)}
                    {showFxText && (
                      <span className="clip-name" style={{ color: "var(--text-1)" }}>
                        {ov.text || fxMeta.categoryLabel}
                        {isLiveOv ? ` (${dispStart.toFixed(1)}s · ${dispDur.toFixed(1)}s)` : ""}
                      </span>
                    )}
                    <div
                      data-resize="1"
                      className="fx-resize-handle"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        setHoveredFx(null);
                        e.currentTarget.setPointerCapture(e.pointerId);
                        overlayDragRef.current = { ov, mode: "resize", startX: e.clientX };
                      }}
                      onPointerMove={(e) => {
                        const drag = overlayDragRef.current;
                        if (!drag || drag.mode !== "resize" || drag.ov.id !== ov.id) return;
                        e.stopPropagation();
                        const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                        const nextDur = Math.max(
                          0.6,
                          Math.min(12, Math.round((drag.ov.duration + deltaSec) * 10) / 10)
                        );
                        setLiveOverlay({ id: ov.id, start: drag.ov.timeline_start, duration: nextDur });
                      }}
                      onPointerUp={(e) => {
                        e.stopPropagation();
                        const drag = overlayDragRef.current;
                        overlayDragRef.current = null;
                        setLiveOverlay(null);
                        if (!drag || drag.mode !== "resize") return;
                        const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                        if (Math.abs(deltaSec) > 0.08) {
                          const nextDur = Math.max(
                            0.6,
                            Math.min(12, Math.round((drag.ov.duration + deltaSec) * 10) / 10)
                          );
                          onUpdateOverlay({ ...drag.ov, duration: nextDur });
                        }
                      }}
                    />
                  </div>
                  );
                })}
                  </>
                )}
              </div>
            </div>

            {/* Dynamic Extra Upper Video Tracks (V3, V4, ... & Adjustment Layers — hidden when empty!) */}
            {extraVideoTracks.map(({ track, clips: tClips }) => {
              const tKey = `V${track}`;
              const isMuted = Boolean(timeline?.track_states?.[tKey]?.muted);
              const isLocked = Boolean(timeline?.track_states?.[tKey]?.locked);
              return (
                <div className="track-row" key={tKey} style={{ height: 28, opacity: isMuted ? 0.45 : 1 }}>
                  <div
                    className={`track-label track-accent-v2${isMuted ? " track-muted" : ""}${isLocked ? " track-locked" : ""}`}
                    style={{ cursor: onToggleTrackMute || onToggleTrackLock ? "pointer" : undefined }}
                    title={trackHeaderTooltip(tKey, isMuted, isLocked)}
                    onClick={(e) => handleTrackHeaderClick(tKey, e)}
                    onContextMenu={(e) => handleTrackHeaderContextMenu(tKey, e)}
                  >
                    <span>{tKey}{isMuted ? " ×" : ""}</span>
                    {isLocked && (
                      <button
                        type="button"
                        className="track-lock-icon-btn"
                        title={`Track ${tKey} is locked — click to unlock`}
                        aria-label={`Unlock ${tKey}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleTrackLock?.(tKey);
                        }}
                      >
                        <Lock size={10} strokeWidth={2.3} />
                      </button>
                    )}
                  </div>
                  <div
                    className="track-lane"
                    style={{ minWidth: laneWidth, cursor: "ew-resize", ...trackGridStyle }}
                    onPointerDown={handleEmptyLanePointerDown}
                    onPointerMove={handleEmptyLanePointerMove}
                    onPointerUp={handleEmptyLanePointerUp}
                  >
                    {tClips.map((clip) => {
                      const isLiveExtra = liveV2?.id === clip.id;
                      const dispStart = isLiveExtra ? liveV2.start : clip.timeline_start;
                      const dispDur = isLiveExtra ? liveV2.duration : clip.duration;
                      return (
                      <div
                        key={clip.id}
                        className={`clip-block ${
                          selectedClipId === clip.id || multiSelectedSet.has(clip.id)
                            ? "selected"
                            : ""
                        } ${multiSelectedSet.has(clip.id) ? "multi-selected" : ""}`}
                        style={{
                          left: dispStart * pxPerSec,
                          width: Math.max(14, dispDur * pxPerSec - 2),
                          background: clip.is_adjustment_layer
                            ? isLiveExtra
                              ? "linear-gradient(180deg, rgba(168, 85, 247, 0.36), rgba(126, 34, 206, 0.24))"
                              : "linear-gradient(180deg, rgba(168, 85, 247, 0.24), rgba(126, 34, 206, 0.14))"
                            : isLiveExtra
                            ? "rgba(245, 182, 66, 0.28)"
                            : "rgba(245, 182, 66, 0.16)",
                          borderColor: clip.is_adjustment_layer
                            ? "rgba(192, 132, 252, 0.55)"
                            : "rgba(245, 182, 66, 0.42)",
                          cursor: isLocked ? "not-allowed" : isLiveExtra ? "grabbing" : "grab",
                          zIndex: isLiveExtra ? 10 : undefined,
                        }}
                        title="Click to inspect · Drag horizontally to reposition · Drag right edge to resize · Right-click for options"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (v2DidDragRef.current) {
                            v2DidDragRef.current = false;
                            return;
                          }
                          handleSelectVideoClip(clip, e);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelectedOverlayId(null);
                          setAudioSelected(false);
                          onSelectClip(clip.id);
                          setCtxMenu({ kind: "clip", clip, x: e.clientX, y: e.clientY });
                        }}
                        onPointerDown={(e) => {
                          if ((e.target as HTMLElement).dataset.resize === "1") return;
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          if (guardTrackLock(tKey)) return;
                          v2DidDragRef.current = false;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          v2DragRef.current = { clip, mode: "move", startX: e.clientX };
                        }}
                        onPointerMove={(e) => {
                          const drag = v2DragRef.current;
                          if (!drag || drag.mode !== "move" || drag.clip.id !== clip.id) return;
                          if (Math.abs(e.clientX - drag.startX) > 4) v2DidDragRef.current = true;
                          const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                          const rawStart = Math.max(0, Math.min(totalDur - 0.5, drag.clip.timeline_start + deltaSec));
                          const snap = snapTime(rawStart);
                          setSnapGuideTime(snap.snapped ? snap.time : null);
                          setLiveV2({ id: clip.id, start: snap.time, duration: drag.clip.duration });
                        }}
                        onPointerUp={(e) => {
                          const drag = v2DragRef.current;
                          v2DragRef.current = null;
                          setLiveV2(null);
                          setSnapGuideTime(null);
                          if (!drag || drag.mode !== "move") return;
                          const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                          if (Math.abs(deltaSec) > 0.08) {
                            v2DidDragRef.current = true;
                            const rawStart = Math.max(0, Math.min(totalDur - 0.5, drag.clip.timeline_start + deltaSec));
                            const snap = snapTime(rawStart);
                            onUpdateClip({ ...drag.clip, timeline_start: Math.round(snap.time * 10) / 10 });
                          }
                        }}
                      >
                        <span
                          className="clip-name"
                          style={{ color: clip.is_adjustment_layer ? "#d8b4fe" : "var(--amber)" }}
                        >
                          {clip.is_adjustment_layer ? `ADJ · ${clip.label || "Grade"}` : clip.label || clip.asset_id}
                          {isLiveExtra ? ` (${dispStart.toFixed(1)}s · ${dispDur.toFixed(1)}s)` : ""}
                        </span>
                        <div
                          data-resize="1"
                          className="v2-resize-handle"
                          title={`Drag right edge to resize ${tKey} clip duration`}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            if (guardTrackLock(tKey)) return;
                            e.currentTarget.setPointerCapture(e.pointerId);
                            v2DragRef.current = { clip, mode: "resize", startX: e.clientX };
                          }}
                          onPointerMove={(e) => {
                            const drag = v2DragRef.current;
                            if (!drag || drag.mode !== "resize" || drag.clip.id !== clip.id) return;
                            e.stopPropagation();
                            const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                            const rawEnd = drag.clip.timeline_start + Math.max(0.6, drag.clip.duration + deltaSec);
                            const snap = snapTime(rawEnd, drag.clip.timeline_start + drag.clip.duration);
                            setSnapGuideTime(snap.snapped ? snap.time : null);
                            const nextDur = Math.max(0.6, Math.round((snap.time - drag.clip.timeline_start) * 10) / 10);
                            setLiveV2({ id: clip.id, start: drag.clip.timeline_start, duration: nextDur });
                          }}
                          onPointerUp={(e) => {
                            e.stopPropagation();
                            const drag = v2DragRef.current;
                            v2DragRef.current = null;
                            setLiveV2(null);
                            setSnapGuideTime(null);
                            if (!drag || drag.mode !== "resize") return;
                            const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                            if (Math.abs(deltaSec) > 0.08) {
                              const rawEnd = drag.clip.timeline_start + Math.max(0.6, drag.clip.duration + deltaSec);
                              const snap = snapTime(rawEnd, drag.clip.timeline_start + drag.clip.duration);
                              const nextDur = Math.max(0.6, Math.round((snap.time - drag.clip.timeline_start) * 10) / 10);
                              onUpdateClip({ ...drag.clip, duration: nextDur });
                            }
                          }}
                        />
                      </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {(() => {
              const v2Muted = Boolean(timeline?.track_states?.V2?.muted);
              const v2Locked = Boolean(timeline?.track_states?.V2?.locked);
              return (
            <div className="track-row" style={{ height: v2.length > 0 ? 34 : 22, opacity: v2Muted ? 0.45 : 1 }}>
              <div
                className={`track-label track-accent-v2${v2Muted ? " track-muted" : ""}${v2Locked ? " track-locked" : ""}`}
                style={{ cursor: onToggleTrackMute || onToggleTrackLock ? "pointer" : undefined }}
                title={trackHeaderTooltip("V2", v2Muted, v2Locked)}
                onClick={(e) => handleTrackHeaderClick("V2", e)}
                onContextMenu={(e) => handleTrackHeaderContextMenu("V2", e)}
              >
                <span>V2{v2Muted ? " ×" : ""}</span>
                {v2Locked && (
                  <button
                    type="button"
                    className="track-lock-icon-btn"
                    title="Track V2 is locked — click to unlock"
                    aria-label="Unlock V2"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleTrackLock?.("V2");
                    }}
                  >
                    <Lock size={10} strokeWidth={2.3} />
                  </button>
                )}
              </div>
              <div
                className={`track-lane ${binDropTarget?.track === "v2" ? "drop-target-active" : ""}`}
                style={{ minWidth: laneWidth, cursor: "ew-resize", ...trackGridStyle }}
                data-testid="v2-track-lane"
                onPointerDown={handleEmptyLanePointerDown}
                onPointerMove={handleEmptyLanePointerMove}
                onPointerUp={handleEmptyLanePointerUp}
                onDragOver={(e) => handleTrackBinDragOver("v2", e)}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setBinDropTarget((cur) => (cur?.track === "v2" ? null : cur));
                  }
                }}
                onDrop={(e) => {
                  setDraggingBinKind(null);
                  handleTrackBinDrop("v2", e);
                }}
              >
                {v2.length === 0 && (draggingBinKind || draggingOsFiles || draggedClipId) && (
                  <span
                    style={{
                      position: "absolute",
                      left: 12,
                      top: "50%",
                      transform: "translateY(-50%)",
                      fontSize: 10.5,
                      color: "var(--text-3)",
                      pointerEvents: "none",
                    }}
                  >
                    Drop here to layer as Picture-in-Picture / B-Roll
                  </span>
                )}
                  {binDropTarget?.track === "v2" && (
                    <div
                      className="timeline-drop-indicator"
                      style={{ left: binDropTarget.xPx }}
                    />
                  )}
                  {v2.map((clip) => {
                    const asset = assetById(assets, clip.asset_id);
                    const isLiveV2 = liveV2?.id === clip.id;
                    const dispStart = isLiveV2 ? liveV2.start : clip.timeline_start;
                    const dispDur = isLiveV2 ? liveV2.duration : clip.duration;
                    return (
                      <div
                        key={clip.id}
                        className={`clip-block ${
                          selectedClipId === clip.id || multiSelectedSet.has(clip.id)
                            ? "selected"
                            : ""
                        } ${multiSelectedSet.has(clip.id) ? "multi-selected" : ""}`}
                        style={{
                          left: dispStart * pxPerSec,
                          width: Math.max(10, dispDur * pxPerSec - 2),
                          background: isLiveV2
                            ? "rgba(245, 182, 66, 0.28)"
                            : "rgba(245, 182, 66, 0.16)",
                          borderColor: isLiveV2
                            ? "rgba(251, 191, 36, 0.8)"
                            : "rgba(245, 182, 66, 0.42)",
                          cursor: isLiveV2 ? "grabbing" : "grab",
                          zIndex: isLiveV2 ? 10 : undefined,
                        }}
                        title="Click to inspect · Drag horizontally to time or down onto V1 · Drag right edge to resize"
                        onClick={(e) => {
                          if (v2DidDragRef.current) {
                            v2DidDragRef.current = false;
                            return;
                          }
                          handleSelectVideoClip(clip, e);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelectedOverlayId(null);
                          setAudioSelected(false);
                          onSelectClip(clip.id);
                          setCtxMenu({ kind: "clip", clip, x: e.clientX, y: e.clientY });
                        }}
                        onPointerDown={(e) => {
                          if ((e.target as HTMLElement).dataset.resize === "1") return;
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          if (guardTrackLock("V2")) return;
                          v2DidDragRef.current = false;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          v2DragRef.current = { clip, mode: "move", startX: e.clientX };
                        }}
                        onPointerMove={(e) => {
                          const drag = v2DragRef.current;
                          if (!drag || drag.mode !== "move" || drag.clip.id !== clip.id) return;
                          const v1Rect = v1LaneRef.current?.getBoundingClientRect();
                          const overV1 =
                            Boolean(onMoveClipTrack) &&
                            Boolean(v1Rect) &&
                            e.clientY >= v1Rect!.top - 4 &&
                            e.clientY <= v1Rect!.bottom + 14;
                          if (Math.abs(e.clientX - drag.startX) > 4 || overV1) {
                            v2DidDragRef.current = true;
                          }
                          if (overV1 && v1Rect) {
                            const xPx = Math.max(0, Math.min(laneWidth, e.clientX - v1Rect.left));
                            const atTime = Math.max(0, Math.round((xPx / pxPerSec) * 10) / 10);
                            setBinDropTarget({ track: "v1", xPx, atTime });
                            setSnapGuideTime(null);
                            setLiveV2({
                              id: clip.id,
                              start: atTime,
                              duration: drag.clip.duration,
                              dropToV1: true,
                            });
                            return;
                          }
                          setBinDropTarget((cur) => (cur?.track === "v1" ? null : cur));
                          const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                          const rawStart = Math.max(0, Math.min(totalDur - 0.5, drag.clip.timeline_start + deltaSec));
                          const snap = snapTime(rawStart);
                          setSnapGuideTime(snap.snapped ? snap.time : null);
                          setLiveV2({
                            id: clip.id,
                            start: snap.time,
                            duration: drag.clip.duration,
                            dropToV1: false,
                          });
                        }}
                        onPointerUp={(e) => {
                          const drag = v2DragRef.current;
                          v2DragRef.current = null;
                          setLiveV2(null);
                          setSnapGuideTime(null);
                          setBinDropTarget((cur) => (cur?.track === "v1" ? null : cur));
                          if (!drag || drag.mode !== "move") return;
                          const v1Rect = v1LaneRef.current?.getBoundingClientRect();
                          const droppedOnV1 =
                            Boolean(onMoveClipTrack) &&
                            Boolean(v1Rect) &&
                            e.clientY >= v1Rect!.top - 4 &&
                            e.clientY <= v1Rect!.bottom + 14;
                          if (droppedOnV1 && v1Rect && onMoveClipTrack) {
                            v2DidDragRef.current = true;
                            const xPx = Math.max(0, Math.min(laneWidth, e.clientX - v1Rect.left));
                            const atTime = Math.max(0, Math.round((xPx / pxPerSec) * 10) / 10);
                            onMoveClipTrack(drag.clip.id, 1, atTime);
                            return;
                          }
                          const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                          if (Math.abs(deltaSec) > 0.08) {
                            v2DidDragRef.current = true;
                            const rawStart = Math.max(0, Math.min(totalDur - 0.5, drag.clip.timeline_start + deltaSec));
                            const snap = snapTime(rawStart);
                            onUpdateClip({ ...drag.clip, timeline_start: Math.round(snap.time * 10) / 10 });
                          }
                        }}
                      >
                        {asset?.thumb_path && (
                          <img
                            className="clip-thumb-mini"
                            src={mediaUrl(asset.thumb_path)}
                            alt=""
                            draggable={false}
                          />
                        )}
                        <span className="clip-name" style={{ color: "var(--amber)" }}>
                          {isLiveV2 && liveV2.dropToV1
                            ? `↓ Drop on V1 (${dispStart.toFixed(1)}s)`
                            : `PiP · ${clip.label || clip.asset_id}${
                                isLiveV2 ? ` (${dispStart.toFixed(1)}s · ${dispDur.toFixed(1)}s)` : ""
                              }`}
                        </span>
                        <div
                          data-resize="1"
                          className="v2-resize-handle"
                          title="Drag right edge to resize V2 clip duration"
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            if (guardTrackLock("V2")) return;
                            e.currentTarget.setPointerCapture(e.pointerId);
                            v2DragRef.current = { clip, mode: "resize", startX: e.clientX };
                          }}
                          onPointerMove={(e) => {
                            const drag = v2DragRef.current;
                            if (!drag || drag.mode !== "resize" || drag.clip.id !== clip.id) return;
                            e.stopPropagation();
                            const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                            const rawEnd = drag.clip.timeline_start + Math.max(0.6, drag.clip.duration + deltaSec);
                            const snap = snapTime(rawEnd, drag.clip.timeline_start + drag.clip.duration);
                            setSnapGuideTime(snap.snapped ? snap.time : null);
                            const nextDur = Math.max(0.6, Math.round((snap.time - drag.clip.timeline_start) * 10) / 10);
                            setLiveV2({ id: clip.id, start: drag.clip.timeline_start, duration: nextDur });
                          }}
                          onPointerUp={(e) => {
                            e.stopPropagation();
                            const drag = v2DragRef.current;
                            v2DragRef.current = null;
                            setLiveV2(null);
                            setSnapGuideTime(null);
                            if (!drag || drag.mode !== "resize") return;
                            const deltaSec = (e.clientX - drag.startX) / pxPerSec;
                            if (Math.abs(deltaSec) > 0.08) {
                              const rawEnd = drag.clip.timeline_start + Math.max(0.6, drag.clip.duration + deltaSec);
                              const snap = snapTime(rawEnd, drag.clip.timeline_start + drag.clip.duration);
                              const nextDur = Math.max(0.6, Math.round((snap.time - drag.clip.timeline_start) * 10) / 10);
                              onUpdateClip({ ...drag.clip, duration: nextDur });
                            }
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
              );
            })()}

            {(() => {
              const v1Muted = Boolean(timeline?.track_states?.V1?.muted);
              const v1Locked = Boolean(timeline?.track_states?.V1?.locked);
              return (
            <div className="track-row" style={{ height: 52, opacity: v1Muted ? 0.45 : 1 }}>
              <div
                className={`track-label track-accent-v1${v1Muted ? " track-muted" : ""}${v1Locked ? " track-locked" : ""}`}
                style={{ cursor: onToggleTrackMute || onToggleTrackLock ? "pointer" : undefined }}
                title={trackHeaderTooltip("V1", v1Muted, v1Locked)}
                onClick={(e) => handleTrackHeaderClick("V1", e)}
                onContextMenu={(e) => handleTrackHeaderContextMenu("V1", e)}
              >
                <span>V1{v1Muted ? " ×" : ""}</span>
                {v1Locked && (
                  <button
                    type="button"
                    className="track-lock-icon-btn"
                    title="Track V1 is locked — click to unlock"
                    aria-label="Unlock V1"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleTrackLock?.("V1");
                    }}
                  >
                    <Lock size={10} strokeWidth={2.3} />
                  </button>
                )}
              </div>
              <div
                ref={v1LaneRef}
                className={`track-lane v1-filmstrip-lane ${binDropTarget?.track === "v1" ? "drop-target-active" : ""}`}
                style={{ minWidth: laneWidth, cursor: "ew-resize", ...trackGridStyle }}
                data-testid="v1-track-lane"
                onPointerDown={handleEmptyLanePointerDown}
                onPointerMove={handleEmptyLanePointerMove}
                onPointerUp={handleEmptyLanePointerUp}
                onDragOver={(e) => handleTrackBinDragOver("v1", e)}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setBinDropTarget((cur) => (cur?.track === "v1" ? null : cur));
                  }
                }}
                onDrop={(e) => handleTrackBinDrop("v1", e)}
              >
                {binDropTarget?.track === "v1" && (
                  <div
                    className="timeline-drop-indicator"
                    style={{ left: binDropTarget.xPx }}
                    data-testid="v1-drop-indicator"
                  />
                )}
                {v1.map((clip, clipIdx) => {
                  const asset = assetById(assets, clip.asset_id);
                  const hunk = hunkForClip(clip.id);
                  const diffCls =
                    hunk?.kind === "add_clip"
                      ? "diff-added"
                      : hunk?.kind === "modify_clip"
                      ? "diff-modified"
                      : "";
                  const isTrimmingThis = liveTrim?.clipId === clip.id;
                  const trimmedIdx = liveTrim
                    ? v1.findIndex((c) => c.id === liveTrim.clipId)
                    : -1;
                  // Ripple subsequent clips smoothly in real time while trimming an earlier clip!
                  const rippleShiftSec =
                    liveTrim && trimmedIdx >= 0 && clipIdx > trimmedIdx
                      ? liveTrim.side === "right"
                        ? liveTrim.deltaSec
                        : -liveTrim.deltaSec
                      : 0;
                  const dispStart = Math.max(
                    0,
                    clip.timeline_start +
                      rippleShiftSec +
                      (isTrimmingThis && liveTrim.side === "left" ? Math.max(0, liveTrim.deltaSec) : 0)
                  );
                  const dispDuration = isTrimmingThis
                    ? liveTrim.side === "left"
                      ? Math.max(0.6, Math.round((clip.duration - liveTrim.deltaSec) * 10) / 10)
                      : Math.max(0.6, Math.round((clip.duration + liveTrim.deltaSec) * 10) / 10)
                    : clip.duration;
                  const clipWidthPx = Math.max(8, dispDuration * pxPerSec - 1);
                  const hasVideoAudio =
                    asset?.kind === "video" &&
                    asset.has_audio &&
                    clip.volume > 0.05;
                  const keyframes =
                    asset?.keyframes && asset.keyframes.length > 1
                      ? asset.keyframes.slice(0, Math.max(2, Math.min(6, Math.ceil(clipWidthPx / 64))))
                      : null;
                  return (
                    <div
                      key={clip.id}
                      className={`clip-block v1-filmstrip ${diffCls} ${
                        selectedClipId === clip.id || multiSelectedSet.has(clip.id)
                          ? "selected"
                          : ""
                      } ${multiSelectedSet.has(clip.id) ? "multi-selected" : ""} ${
                        reorderHover?.clipId === clip.id
                          ? reorderHover.side === "before"
                            ? "reorder-before"
                            : "reorder-after"
                          : ""
                      }`}
                      style={{
                        left: dispStart * pxPerSec,
                        width: clipWidthPx,
                        opacity: draggedClipId === clip.id ? 0.45 : 1,
                        zIndex: isTrimmingThis ? 9 : undefined,
                      }}
                      title={`${clip.label || asset?.filename || clip.asset_id} · ${dispDuration.toFixed(1)}s`}
                      draggable={!hunk && !liveTrim && !v1Locked}
                      onDragStart={(e) => {
                        if (
                          hunk ||
                          v1Locked ||
                          trimDragRef.current ||
                          (e.target as HTMLElement).closest("[data-trim-handle='1']")
                        ) {
                          if (v1Locked) guardTrackLock("V1");
                          e.preventDefault();
                          return;
                        }
                        setDraggedClipId(clip.id);
                        e.dataTransfer.setData("application/x-cutgraph-clip", clip.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragOver={(e) => {
                        if (draggedClipId && draggedClipId !== clip.id) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          const rect = e.currentTarget.getBoundingClientRect();
                          const side =
                            e.clientX - rect.left < rect.width * 0.5 ? "before" : "after";
                          setReorderHover({ clipId: clip.id, side });
                        } else if (
                          (onDropAssetOnTrack && isBinAssetDrag(e)) ||
                          (onDropOsFilesOnTrack && isOsFileDrag(e))
                        ) {
                          e.preventDefault();
                        }
                      }}
                      onDragLeave={() => {
                        setReorderHover((cur) => (cur?.clipId === clip.id ? null : cur));
                      }}
                      onDrop={(e) => {
                        if (draggedClipId && draggedClipId !== clip.id) {
                          e.preventDefault();
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          const side: "before" | "after" =
                            reorderHover?.clipId === clip.id
                              ? reorderHover.side
                              : e.clientX - rect.left < rect.width * 0.5
                              ? "before"
                              : "after";
                          onReorderV1Clip(draggedClipId, clip.id, side);
                          setDraggedClipId(null);
                          setReorderHover(null);
                        }
                        // If a bin asset or OS file is dropped on a clip, let the event bubble to v1-track-lane!
                      }}
                      onDragEnd={() => {
                        setDraggedClipId(null);
                        setReorderHover(null);
                      }}
                      onClick={(e) => {
                        handleSelectVideoClip(clip, e);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedOverlayId(null);
                        setAudioSelected(false);
                        onSelectClip(clip.id);
                        setCtxMenu({ kind: "clip", clip, x: e.clientX, y: e.clientY });
                      }}
                    >
                      {/* Full-bleed iMovie-style filmstrip visual frames */}
                      {keyframes ? (
                        <div className="v1-filmstrip-frames" style={hunk ? { opacity: 0.78 } : undefined}>
                          {keyframes.map((kf, kIdx) => (
                            <img
                              key={`${clip.id}-kf-${kIdx}`}
                              src={mediaUrl(kf.thumb_path)}
                              alt=""
                              draggable={false}
                              className="v1-filmstrip-frame"
                            />
                          ))}
                        </div>
                      ) : asset?.thumb_path ? (
                        <img
                          className="v1-filmstrip-cover"
                          src={mediaUrl(asset.thumb_path)}
                          alt=""
                          draggable={false}
                          style={hunk ? { opacity: 0.78 } : undefined}
                        />
                      ) : null}

                      {/* Clean compact top-right effect badges (only shown when active — zero clutter on normal clips!) */}
                      {(() => {
                        const badges: string[] = [];
                        if (clip.speed_ramp?.points?.length) badges.push("RAMP");
                        if (clip.color?.lut_preset && clip.color.lut_preset !== "none") badges.push("LUT");
                        if (clip.stabilize) badges.push("STAB");
                        if (clip.chroma_key?.enabled) badges.push("KEY");
                        if (badges.length === 0) return null;
                        if (clipWidthPx < 38) {
                          return (
                            <span
                              title={badges.join(" · ")}
                              style={{
                                position: "absolute",
                                top: 4,
                                right: 4,
                                width: 6,
                                height: 6,
                                borderRadius: "50%",
                                background: "#60a5fa",
                                boxShadow: "0 0 0 1.5px rgba(10, 14, 24, 0.85)",
                                pointerEvents: "none",
                                zIndex: 3,
                              }}
                            />
                          );
                        }
                        return (
                          <div
                            style={{
                              position: "absolute",
                              top: 3,
                              left: 3,
                              right: 3,
                              display: "flex",
                              justifyContent: "flex-end",
                              gap: 3,
                              overflow: "hidden",
                              pointerEvents: "none",
                              zIndex: 3,
                            }}
                          >
                            {badges.map((b) => (
                              <span
                                key={b}
                                style={{
                                  flexShrink: 0,
                                  fontSize: 8.5,
                                  fontWeight: 700,
                                  letterSpacing: 0.3,
                                  padding: "1px 4px",
                                  borderRadius: 4,
                                  background: "rgba(10, 14, 24, 0.78)",
                                  border: "1px solid rgba(110, 168, 254, 0.45)",
                                  color: "#93c5fd",
                                }}
                              >
                                {b}
                              </span>
                            ))}
                          </div>
                        );
                      })()}

                      {/* Inline golden ◆ keyframe diamonds along clip bottom (only shown when clip has keyframes!) */}
                      {clip.keyframes && (() => {
                        const times = new Set<number>();
                        for (const arr of Object.values(clip.keyframes)) {
                          if (!Array.isArray(arr)) continue;
                          for (const pt of arr) {
                            if (pt && Number.isFinite(pt.time_sec)) {
                              times.add(Math.round(pt.time_sec * 20) / 20);
                            }
                          }
                        }
                        if (times.size === 0) return null;
                        return (
                          <div
                            style={{
                              position: "absolute",
                              left: 0,
                              right: 0,
                              bottom: hasVideoAudio ? 16 : 2,
                              height: 10,
                              pointerEvents: "none",
                              zIndex: 4,
                            }}
                          >
                            {Array.from(times).map((kt) => {
                              const leftPx = Math.max(4, Math.min(clipWidthPx - 8, kt * pxPerSec));
                              return (
                                <span
                                  key={kt}
                                  style={{
                                    position: "absolute",
                                    left: leftPx,
                                    top: 0,
                                    fontSize: 9,
                                    lineHeight: "10px",
                                    color: "#fbbf24",
                                    textShadow: "0 1px 3px rgba(0,0,0,0.9)",
                                    transform: "translateX(-50%)",
                                  }}
                                >
                                  ◆
                                </span>
                              );
                            })}
                          </div>
                        );
                      })()}

                      {/* Subtle bottom scrim label (only when wide enough to read cleanly — zero ugly 1-letter "H..." truncation!) */}
                      {clipWidthPx >= 96 ? (
                        <div
                          className="v1-filmstrip-scrim"
                          style={hasVideoAudio ? { bottom: 15 } : undefined}
                        >
                          <span className="v1-filmstrip-label">
                            {clip.label || asset?.filename || clip.asset_id}
                          </span>
                          <span className="v1-filmstrip-dur">
                            {dispDuration.toFixed(1)}s
                          </span>
                        </div>
                      ) : clipWidthPx >= 34 ? (
                        <div
                          className={`v1-filmstrip-dur-pill ${isTrimmingThis ? "trimming" : ""}`}
                          style={hasVideoAudio ? { bottom: 17 } : undefined}
                        >
                          {dispDuration.toFixed(1)}s
                        </div>
                      ) : null}

                      {hasVideoAudio && asset && (
                        <div
                          title={`Embedded clip audio (${Math.round(clip.volume * 100)}%)`}
                          style={{
                            position: "absolute",
                            left: 0,
                            right: 0,
                            bottom: 0,
                            height: 15,
                            background: "rgba(0, 0, 0, 0.56)",
                            borderTop: "1px solid rgba(110, 168, 254, 0.25)",
                            pointerEvents: "none",
                            overflow: "hidden",
                            zIndex: 2,
                          }}
                        >
                          <AudioWaveformCanvas
                            audioUrl={mediaUrl(asset.proxy_path || asset.path)}
                            widthPx={clipWidthPx}
                            heightPx={15}
                            sourceIn={clip.source_in}
                            duration={clip.duration}
                            speed={clip.speed || 1}
                            volume={clip.volume}
                            variant="speech"
                          />
                        </div>
                      )}
                      {!hunk && onTrimClipStart && (
                        <div
                          title="Drag left edge to trim or extend clip start"
                          className="v1-trim-handle-left"
                          data-trim-handle="1"
                          data-testid={`v1-trim-left-${clip.id}`}
                          draggable={false}
                          onMouseDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onDragStart={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            e.stopPropagation();
                            if (guardTrackLock("V1")) return;
                            e.currentTarget.setPointerCapture(e.pointerId);
                            trimDragRef.current = {
                              clipId: clip.id,
                              side: "left",
                              startX: e.clientX,
                              baseDur: clip.duration,
                              baseSourceIn: clip.source_in,
                            };
                            setLiveTrim({ clipId: clip.id, side: "left", deltaSec: 0 });
                          }}
                          onPointerMove={(e) => {
                            const drag = trimDragRef.current;
                            if (!drag || drag.clipId !== clip.id || drag.side !== "left") return;
                            e.stopPropagation();
                            const rawDelta = (e.clientX - drag.startX) / pxPerSec;
                            const minDelta = asset?.kind === "video" ? -drag.baseSourceIn : -15;
                            const maxDelta = drag.baseDur - 0.6;
                            const clamped = Math.max(minDelta, Math.min(maxDelta, rawDelta));
                            setLiveTrim({
                              clipId: clip.id,
                              side: "left",
                              deltaSec: Math.round(clamped * 10) / 10,
                            });
                          }}
                          onPointerUp={(e) => {
                            e.stopPropagation();
                            const drag = trimDragRef.current;
                            trimDragRef.current = null;
                            setLiveTrim(null);
                            if (!drag || drag.side !== "left") return;
                            const rawDelta = (e.clientX - drag.startX) / pxPerSec;
                            if (Math.abs(rawDelta) > 0.08) {
                              const minDelta = asset?.kind === "video" ? -drag.baseSourceIn : -15;
                              const maxDelta = drag.baseDur - 0.6;
                              const clamped = Math.max(minDelta, Math.min(maxDelta, rawDelta));
                              onTrimClipStart(drag.clipId, Math.round(clamped * 100) / 100);
                            }
                          }}
                          onPointerCancel={() => {
                            trimDragRef.current = null;
                            setLiveTrim(null);
                          }}
                        />
                      )}
                      {!hunk && (
                        <div
                          title="Drag right edge to lengthen or shorten clip"
                          className="v1-trim-handle"
                          data-trim-handle="1"
                          data-testid={`v1-trim-right-${clip.id}`}
                          draggable={false}
                          onMouseDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onDragStart={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            e.stopPropagation();
                            if (guardTrackLock("V1")) return;
                            e.currentTarget.setPointerCapture(e.pointerId);
                            trimDragRef.current = {
                              clipId: clip.id,
                              side: "right",
                              startX: e.clientX,
                              baseDur: clip.duration,
                              baseSourceIn: clip.source_in,
                            };
                            setLiveTrim({ clipId: clip.id, side: "right", deltaSec: 0 });
                          }}
                          onPointerMove={(e) => {
                            const drag = trimDragRef.current;
                            if (!drag || drag.clipId !== clip.id || drag.side !== "right") return;
                            e.stopPropagation();
                            const rawDelta = (e.clientX - drag.startX) / pxPerSec;
                            const maxDur =
                              asset?.kind === "video" && asset.duration_sec > 0
                                ? Math.max(
                                    drag.baseDur,
                                    (asset.duration_sec - drag.baseSourceIn) / (clip.speed || 1)
                                  )
                                : 30;
                            const rawDur = Math.max(0.6, Math.min(maxDur, drag.baseDur + rawDelta));
                            const rawEnd = clip.timeline_start + rawDur;
                            const snap = snapTime(rawEnd, clip.timeline_start + drag.baseDur);
                            setSnapGuideTime(snap.snapped ? snap.time : null);
                            const snappedDur = Math.max(
                              0.6,
                              Math.min(maxDur, snap.time - clip.timeline_start)
                            );
                            setLiveTrim({
                              clipId: clip.id,
                              side: "right",
                              deltaSec: Math.round((snappedDur - drag.baseDur) * 10) / 10,
                            });
                          }}
                          onPointerUp={(e) => {
                            e.stopPropagation();
                            const drag = trimDragRef.current;
                            trimDragRef.current = null;
                            setLiveTrim(null);
                            setSnapGuideTime(null);
                            if (!drag || drag.side !== "right") return;
                            const rawDelta = (e.clientX - drag.startX) / pxPerSec;
                            if (Math.abs(rawDelta) > 0.08) {
                              const maxDur =
                                asset?.kind === "video" && asset.duration_sec > 0
                                  ? Math.max(
                                      drag.baseDur,
                                      (asset.duration_sec - drag.baseSourceIn) / (clip.speed || 1)
                                    )
                                  : 30;
                              const rawDur = Math.max(0.6, Math.min(maxDur, drag.baseDur + rawDelta));
                              const rawEnd = clip.timeline_start + rawDur;
                              const snap = snapTime(rawEnd, clip.timeline_start + drag.baseDur);
                              const snappedDur = Math.max(
                                0.6,
                                Math.min(maxDur, snap.time - clip.timeline_start)
                              );
                              onAdjustClipDuration(
                                drag.clipId,
                                Math.round((snappedDur - drag.baseDur) * 100) / 100
                              );
                            }
                          }}
                          onPointerCancel={() => {
                            trimDragRef.current = null;
                            setLiveTrim(null);
                            setSnapGuideTime(null);
                          }}
                        />
                      )}
                      {hunk && !agentBusy && clipWidthPx >= 54 && (
                        <div
                          className="hunk-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            className="btn btn-green btn-sm"
                            style={{ padding: "2px 4px" }}
                            title="Apply change"
                            aria-label={`Apply change: ${hunk.summary}`}
                            onClick={() => onResolveHunk(hunk.id, "accepted")}
                          >
                            <Check size={10} />
                          </button>
                          <button
                            className="btn btn-red btn-sm"
                            style={{ padding: "2px 4px" }}
                            title="Discard change"
                            aria-label={`Discard change: ${hunk.summary}`}
                            onClick={() => onResolveHunk(hunk.id, "rejected")}
                          >
                            <X size={10} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Authentic iMovie / Premiere Pro bowtie transition icons straddling the cut seams cleanly above trim grips */}
                {v1.map((clip, clipIdx) => {
                  if (clip.transition_in === "cut" || clipIdx === 0) return null;
                  const trimmedIdx = liveTrim
                    ? v1.findIndex((c) => c.id === liveTrim.clipId)
                    : -1;
                  const rippleShiftSec =
                    liveTrim && trimmedIdx >= 0 && clipIdx > trimmedIdx
                      ? liveTrim.side === "right"
                        ? liveTrim.deltaSec
                        : -liveTrim.deltaSec
                      : 0;
                  const seamX = Math.max(7, (clip.timeline_start + rippleShiftSec) * pxPerSec);
                  return (
                    <div
                      key={`tr-${clip.id}`}
                      className="v1-transition-bowtie"
                      style={{ left: seamX - 8 }}
                      title={`Transition: ${clip.transition_in.replace("_", " ")} (${clip.transition_sec.toFixed(1)}s)`}
                    >
                      <svg viewBox="0 0 12 10" width="10" height="8" aria-hidden="true">
                        <path d="M1 1 L6 5 L1 9 Z M11 1 L6 5 L11 9 Z" fill="currentColor" />
                      </svg>
                    </div>
                  );
                })}

                {removedHunks.map((h) => {
                  const bc = h.before_clip!;
                  return (
                    <div
                      key={h.id}
                      className="clip-block diff-removed"
                      style={{
                        left: bc.timeline_start * pxPerSec,
                        width: Math.max(8, bc.duration * pxPerSec - 2),
                      }}
                    >
                      <span className="clip-name">− {bc.label || bc.asset_id}</span>
                      {!agentBusy && (
                        <>
                          <button
                            className="btn btn-green btn-sm"
                            style={{ padding: "2px 4px" }}
                            title="Apply removal"
                            aria-label={`Apply removal of ${bc.label || bc.asset_id}`}
                            onClick={() => onResolveHunk(h.id, "accepted")}
                          >
                            <Check size={10} />
                          </button>
                          <button
                            className="btn btn-red btn-sm"
                            style={{ padding: "2px 4px" }}
                            title="Discard removal"
                            aria-label={`Discard removal of ${bc.label || bc.asset_id}`}
                            onClick={() => onResolveHunk(h.id, "rejected")}
                          >
                            <X size={10} />
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
              );
            })()}

            {a1AudioClips.length > 0 && (() => {
              const a1Muted = Boolean(timeline?.track_states?.A1?.muted);
              const a1Locked = Boolean(timeline?.track_states?.A1?.locked);
              return (
              <div className="track-row" style={{ height: 34, opacity: a1Muted ? 0.45 : 1 }}>
                <div
                  className={`track-label track-accent-a1${a1Muted ? " track-muted" : ""}${a1Locked ? " track-locked" : ""}`}
                  style={{ color: "#38bdf8", cursor: onToggleTrackMute || onToggleTrackLock ? "pointer" : undefined }}
                  title={trackHeaderTooltip("A1 VO", a1Muted, a1Locked)}
                  onClick={(e) => handleTrackHeaderClick("A1", e)}
                  onContextMenu={(e) => handleTrackHeaderContextMenu("A1", e)}
                >
                  <span>A1 VO{a1Muted ? " ×" : ""}</span>
                  {a1Locked && (
                    <button
                      type="button"
                      className="track-lock-icon-btn"
                      title="Track A1 is locked — click to unlock"
                      aria-label="Unlock A1"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleTrackLock?.("A1");
                      }}
                    >
                      <Lock size={10} strokeWidth={2.3} />
                    </button>
                  )}
                </div>
                <div
                  className="track-lane"
                  style={{ minWidth: laneWidth, cursor: "ew-resize", ...trackGridStyle }}
                  data-testid="a1-voiceover-lane"
                  onPointerDown={handleEmptyLanePointerDown}
                  onPointerMove={handleEmptyLanePointerMove}
                  onPointerUp={handleEmptyLanePointerUp}
                >
                  {a1AudioClips.map((a1Clip) => {
                    const a1Asset = assetById(assets, a1Clip.asset_id);
                    if (!a1Asset) return null;
                    const isDetachedVideo = a1Asset.kind === "video";
                    const isSelectedA1 = audioSelected && primaryAudio?.id === a1Clip.id;
                    const effStart =
                      liveA1Move && liveA1Move.id === a1Clip.id
                        ? liveA1Move.start
                        : a1Clip.timeline_start;
                    const clipWidthPx = Math.max(48, a1Clip.duration * pxPerSec);
                    const isNarrowAudio = clipWidthPx < 92;
                    return (
                      <div
                        key={a1Clip.id}
                        className={`clip-block${isSelectedA1 ? " selected" : ""}`}
                        data-testid={`a1-audio-clip-${a1Clip.id}`}
                        style={{
                          left: effStart * pxPerSec,
                          width: clipWidthPx,
                          top: 2,
                          bottom: 2,
                          background: isDetachedVideo
                            ? "linear-gradient(180deg, rgba(16, 185, 129, 0.22), rgba(6, 95, 70, 0.16))"
                            : "linear-gradient(180deg, rgba(56, 189, 248, 0.2), rgba(14, 116, 144, 0.14))",
                          borderColor: isSelectedA1
                            ? "#38bdf8"
                            : isDetachedVideo
                            ? "rgba(52, 211, 153, 0.48)"
                            : "rgba(56, 189, 248, 0.45)",
                          padding: 0,
                          overflow: "hidden",
                          cursor: a1Locked ? "not-allowed" : "grab",
                        }}
                        title={`${isDetachedVideo ? "Detached Audio" : "Voiceover"}: ${a1Asset.filename} (${a1Clip.duration.toFixed(1)}s) · Click to inspect · Drag to slip · Right-click for options`}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          if (a1Locked) {
                            onSelectClip(null);
                            setSelectedOverlayId(null);
                            setSelectedAudioId(a1Clip.id);
                            setAudioSelected(true);
                            guardTrackLock("A1");
                            return;
                          }
                          a1DragRef.current = {
                            clip: a1Clip,
                            startX: e.clientX,
                            baseStart: a1Clip.timeline_start,
                          };
                          setLiveA1Move({ id: a1Clip.id, start: a1Clip.timeline_start });
                          e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={(e) => {
                          const st = a1DragRef.current;
                          if (!st || st.clip.id !== a1Clip.id) return;
                          const deltaSec = (e.clientX - st.startX) / pxPerSec;
                          const rawStart = Math.max(0, st.baseStart + deltaSec);
                          const snap = snapTime(rawStart, st.baseStart);
                          setSnapGuideTime(snap.snapped ? snap.time : null);
                          setLiveA1Move({ id: a1Clip.id, start: Math.max(0, snap.time) });
                        }}
                        onPointerUp={(e) => {
                          const st = a1DragRef.current;
                          if (!st || st.clip.id !== a1Clip.id) return;
                          a1DragRef.current = null;
                          setSnapGuideTime(null);
                          const deltaSec = (e.clientX - st.startX) / pxPerSec;
                          setLiveA1Move(null);
                          if (Math.abs(deltaSec) > 0.05) {
                            const rawStart = Math.max(0, st.baseStart + deltaSec);
                            const snap = snapTime(rawStart, st.baseStart);
                            onUpdateAudio({
                              ...a1Clip,
                              timeline_start: Math.max(0, Math.round(snap.time * 100) / 100),
                            });
                          } else {
                            onSelectClip(null);
                            setSelectedOverlayId(null);
                            setSelectedAudioId(a1Clip.id);
                            setAudioSelected(true);
                            onSeek(a1Clip.timeline_start + 0.05);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectClip(null);
                          setSelectedOverlayId(null);
                          setSelectedAudioId(a1Clip.id);
                          setAudioSelected(true);
                          setCtxMenu({ kind: "audio", audio: a1Clip, x: e.clientX, y: e.clientY });
                        }}
                      >
                        <AudioWaveformCanvas
                          audioUrl={mediaUrl(a1Asset.path)}
                          widthPx={clipWidthPx}
                          heightPx={36}
                          sourceIn={a1Clip.source_in}
                          duration={a1Clip.duration}
                          volume={a1Clip.volume}
                          variant="speech"
                        />
                        <span
                          style={{
                            position: "absolute",
                            left: isNarrowAudio ? 4 : 6,
                            bottom: 3,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            fontSize: 10,
                            fontWeight: 600,
                            color: isDetachedVideo ? "#d1fae5" : "#e0f2fe",
                            background: "rgba(7, 13, 24, 0.78)",
                            padding: isNarrowAudio ? "1px 4px" : "2px 6px",
                            borderRadius: 4,
                            pointerEvents: "none",
                            maxWidth: "calc(100% - 8px)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {isDetachedVideo ? (
                            <Volume2 size={10} strokeWidth={2.2} style={{ color: "#34d399", flexShrink: 0 }} />
                          ) : (
                            <Mic size={10} strokeWidth={2.2} style={{ color: "#38bdf8", flexShrink: 0 }} />
                          )}
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {isNarrowAudio
                              ? `${a1Clip.duration.toFixed(1)}s`
                              : `${a1Asset.filename} · ${a1Clip.duration.toFixed(1)}s`}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
              );
            })()}

            {(() => {
              const a2Muted = Boolean(timeline?.track_states?.A2?.muted);
              const a2Locked = Boolean(timeline?.track_states?.A2?.locked);
              return (
            <div className="track-row" style={{ height: 40, opacity: a2Muted ? 0.45 : 1 }}>
              <div
                className={`track-label track-accent-a2${a2Muted ? " track-muted" : ""}${a2Locked ? " track-locked" : ""}`}
                style={{ cursor: onToggleTrackMute || onToggleTrackLock ? "pointer" : undefined }}
                title={trackHeaderTooltip("A2 Music", a2Muted, a2Locked)}
                onClick={(e) => handleTrackHeaderClick("A2", e)}
                onContextMenu={(e) => handleTrackHeaderContextMenu("A2", e)}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                  A2
                  <Music size={10} strokeWidth={2.2} aria-hidden="true" />
                  {a2Muted ? " ×" : ""}
                </span>
                {a2Locked && (
                  <button
                    type="button"
                    className="track-lock-icon-btn"
                    title="Track A2 is locked — click to unlock"
                    aria-label="Unlock A2"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleTrackLock?.("A2");
                    }}
                  >
                    <Lock size={10} strokeWidth={2.3} />
                  </button>
                )}
              </div>
              <div
                className={`track-lane ${binDropTarget?.track === "a2" ? "drop-target-active drop-target-audio" : ""}`}
                style={{ minWidth: laneWidth, cursor: "ew-resize", ...trackGridStyle }}
                data-testid="a2-track-lane"
                onPointerDown={handleEmptyLanePointerDown}
                onPointerMove={handleEmptyLanePointerMove}
                onPointerUp={handleEmptyLanePointerUp}
                onDragOver={(e) => handleTrackBinDragOver("a2", e)}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setBinDropTarget((cur) => (cur?.track === "a2" ? null : cur));
                  }
                }}
                onDrop={(e) => handleTrackBinDrop("a2", e)}
              >
                {a2AudioClips.map((a2Clip) => {
                  const a2Asset = assetById(assets, a2Clip.asset_id);
                  const isThisSelected = audioSelected && primaryAudio?.id === a2Clip.id;
                  const thisLiveEdit = liveAudioEdit?.id === a2Clip.id ? liveAudioEdit : null;
                  const thisLiveDur = liveAudioDur?.id === a2Clip.id ? liveAudioDur.dur : null;
                  const effAudioDur = thisLiveDur ?? a2Clip.duration;
                  const audioWidthPx = Math.max(60, effAudioDur * pxPerSec);
                  const effFadeIn = thisLiveEdit ? thisLiveEdit.fade_in : a2Clip.fade_in;
                  const effFadeOut = thisLiveEdit ? thisLiveEdit.fade_out : a2Clip.fade_out;
                  const effVol = thisLiveEdit ? thisLiveEdit.volume : a2Clip.volume;
                  const safeAudioDur = Math.max(0.05, effAudioDur);
                  const canvasH = 36;
                  const topY = 4;
                  const baseY = canvasH - 2;
                  const spanY = Math.max(1, baseY - topY);
                  const volY = baseY - Math.min(1, Math.max(0, effVol)) * spanY;
                  const fadeInX = Math.min(
                    audioWidthPx * 0.45,
                    (Math.max(0, effFadeIn) / safeAudioDur) * audioWidthPx
                  );
                  const fadeOutX = Math.max(
                    audioWidthPx * 0.55,
                    audioWidthPx - (Math.max(0, effFadeOut) / safeAudioDur) * audioWidthPx
                  );

                  const startA2ControlDrag = (
                    mode: "fade_in" | "fade_out" | "volume",
                    e: React.PointerEvent<HTMLDivElement>
                  ) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.preventDefault();
                    if (guardTrackLock("A2")) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    a2ControlDragRef.current = {
                      id: a2Clip.id,
                      mode,
                      startX: e.clientX,
                      startY: e.clientY,
                      baseFadeIn: a2Clip.fade_in || 0,
                      baseFadeOut: a2Clip.fade_out || 0,
                      baseVol: a2Clip.volume,
                      clipWidthPx: audioWidthPx,
                      clipDuration: safeAudioDur,
                    };
                    setLiveAudioEdit({
                      id: a2Clip.id,
                      mode,
                      fade_in: a2Clip.fade_in || 0,
                      fade_out: a2Clip.fade_out || 0,
                      volume: a2Clip.volume,
                    });
                  };

                  const moveA2ControlDrag = (e: React.PointerEvent<HTMLDivElement>) => {
                    const st = a2ControlDragRef.current;
                    if (!st || st.id !== a2Clip.id) return;
                    e.stopPropagation();
                    const maxFade = Math.min(8, st.clipDuration * 0.44);
                    if (st.mode === "fade_in") {
                      const deltaSec = (e.clientX - st.startX) / pxPerSec;
                      const nextFade = Math.max(
                        0,
                        Math.min(maxFade, Math.round((st.baseFadeIn + deltaSec) * 10) / 10)
                      );
                      setLiveAudioEdit({
                        id: a2Clip.id,
                        mode: "fade_in",
                        fade_in: nextFade,
                        fade_out: st.baseFadeOut,
                        volume: st.baseVol,
                      });
                    } else if (st.mode === "fade_out") {
                      // Dragging LEFT increases fade_out, dragging RIGHT decreases fade_out!
                      const deltaSec = (st.startX - e.clientX) / pxPerSec;
                      const nextFade = Math.max(
                        0,
                        Math.min(maxFade, Math.round((st.baseFadeOut + deltaSec) * 10) / 10)
                      );
                      setLiveAudioEdit({
                        id: a2Clip.id,
                        mode: "fade_out",
                        fade_in: st.baseFadeIn,
                        fade_out: nextFade,
                        volume: st.baseVol,
                      });
                    } else {
                      // Dragging UP increases volume (top = 100%), dragging DOWN decreases volume (bottom = 0%)
                      const deltaVol = (st.startY - e.clientY) / spanY;
                      const nextVol = Math.max(
                        0,
                        Math.min(1, Math.round((st.baseVol + deltaVol) * 100) / 100)
                      );
                      setLiveAudioEdit({
                        id: a2Clip.id,
                        mode: "volume",
                        fade_in: st.baseFadeIn,
                        fade_out: st.baseFadeOut,
                        volume: nextVol,
                      });
                    }
                  };

                  const endA2ControlDrag = (e: React.PointerEvent<HTMLDivElement>) => {
                    const st = a2ControlDragRef.current;
                    if (!st || st.id !== a2Clip.id) return;
                    a2ControlDragRef.current = null;
                    e.stopPropagation();
                    const latest = liveAudioRef.current;
                    setLiveAudioEdit(null);
                    if (latest && latest.id === a2Clip.id) {
                      onUpdateAudio({
                        ...a2Clip,
                        fade_in: latest.fade_in,
                        fade_out: latest.fade_out,
                        volume: latest.volume,
                      });
                    }
                  };

                  return (
                    <div
                      key={a2Clip.id}
                      className={`clip-block a2-waveform-clip ${isThisSelected ? "selected" : ""}`}
                      style={{
                        left: a2Clip.timeline_start * pxPerSec,
                        width: audioWidthPx,
                        background: "rgba(16, 185, 129, 0.065)",
                        borderColor: isThisSelected
                          ? "rgba(52, 211, 153, 0.8)"
                          : "rgba(52, 211, 153, 0.26)",
                        overflow: "visible",
                        alignItems: "flex-end",
                        padding: "3px 6px",
                        cursor: "ew-resize",
                      }}
                      title="Drag white dots for Fade In/Out · Drag white line up/down for Volume · Drag right edge to trim · Right-click for options"
                      data-testid={a2Clip.id === a2AudioClips[0]?.id ? "a2-audio-clip" : `a2-audio-clip-${a2Clip.id}`}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectClip(null);
                        setSelectedOverlayId(null);
                        setSelectedAudioId(a2Clip.id);
                        setAudioSelected(true);
                        setCtxMenu({ kind: "audio", audio: a2Clip, x: e.clientX, y: e.clientY });
                      }}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        if ((e.target as HTMLElement).closest("[data-a2-handle='1']")) return;
                        e.stopPropagation();
                        a2PointerRef.current = { id: a2Clip.id, startX: e.clientX, moved: false };
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        const st = a2PointerRef.current;
                        if (!st || st.id !== a2Clip.id) return;
                        if (Math.abs(e.clientX - st.startX) > 4) {
                          st.moved = true;
                          setIsScrubbing(true);
                        }
                        if (st.moved) {
                          const lane = e.currentTarget.parentElement as HTMLDivElement | null;
                          if (lane) seekFromClientX(lane, e.clientX);
                        }
                      }}
                      onPointerUp={(e) => {
                        const st = a2PointerRef.current;
                        if (!st || st.id !== a2Clip.id) return;
                        a2PointerRef.current = null;
                        setIsScrubbing(false);
                        if (!st.moved) {
                          onSelectClip(null);
                          setSelectedOverlayId(null);
                          if (isThisSelected) {
                            setAudioSelected(false);
                          } else {
                            setSelectedAudioId(a2Clip.id);
                            setAudioSelected(true);
                          }
                          const lane = e.currentTarget.parentElement as HTMLDivElement | null;
                          if (lane) seekFromClientX(lane, e.clientX);
                        }
                      }}
                    >
                      {/* Clipped inner container for Retina PCM waveform */}
                      <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: 4, pointerEvents: "none" }}>
                        {a2Asset && (
                          <AudioWaveformCanvas
                            audioUrl={mediaUrl(a2Asset.path)}
                            widthPx={audioWidthPx}
                            heightPx={canvasH}
                            sourceIn={a2Clip.source_in}
                            duration={a2Clip.duration}
                            volume={effVol}
                            fadeIn={effFadeIn}
                            fadeOut={effFadeOut}
                            beats={a2Asset.signals.beats}
                            variant="music"
                            selected={isThisSelected || Boolean(thisLiveEdit)}
                            fallbackEnergy={a2Asset.signals.energy_curve}
                          />
                        )}
                      </div>

                      {/* Real Interactive Horizontal Volume Line Handle (drag up/down like iMovie!) */}
                      {fadeOutX - fadeInX > 24 && (
                        <div
                          data-a2-handle="1"
                          data-testid="a2-volume-line"
                          className={`a2-vol-handle ${thisLiveEdit?.mode === "volume" ? "dragging" : ""}`}
                          style={{
                            left: fadeInX + 10,
                            width: Math.max(10, fadeOutX - fadeInX - 20),
                            top: volY - 6,
                          }}
                          title={`Drag up/down to adjust music volume (${Math.round(effVol * 100)}%)`}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => startA2ControlDrag("volume", e)}
                          onPointerMove={moveA2ControlDrag}
                          onPointerUp={endA2ControlDrag}
                        />
                      )}

                      {/* Real Interactive Fade-In White Dot Handle (drag left/right — NEVER hijacks playhead!) */}
                      <div
                        data-a2-handle="1"
                        data-testid="a2-fade-in-handle"
                        className={`a2-fade-handle ${thisLiveEdit?.mode === "fade_in" ? "dragging" : ""}`}
                        style={{
                          left: Math.max(7, fadeInX),
                          top: volY,
                        }}
                        title={`Drag left/right to adjust Fade In (${effFadeIn.toFixed(1)}s)`}
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => startA2ControlDrag("fade_in", e)}
                        onPointerMove={moveA2ControlDrag}
                        onPointerUp={endA2ControlDrag}
                      >
                        <span className="a2-fade-dot" />
                        {thisLiveEdit?.mode === "fade_in" && (
                          <span className="a2-live-pill">Fade In {effFadeIn.toFixed(1)}s</span>
                        )}
                      </div>

                      {/* Real Interactive Fade-Out White Dot Handle (drag left/right — NEVER hijacks playhead!) */}
                      <div
                        data-a2-handle="1"
                        data-testid="a2-fade-out-handle"
                        className={`a2-fade-handle ${thisLiveEdit?.mode === "fade_out" ? "dragging" : ""}`}
                        style={{
                          left: Math.min(audioWidthPx - 7, fadeOutX),
                          top: volY,
                        }}
                        title={`Drag left/right to adjust Fade Out (${effFadeOut.toFixed(1)}s)`}
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => startA2ControlDrag("fade_out", e)}
                        onPointerMove={moveA2ControlDrag}
                        onPointerUp={endA2ControlDrag}
                      >
                        <span className="a2-fade-dot" />
                        {thisLiveEdit?.mode === "fade_out" && (
                          <span className="a2-live-pill">Fade Out {effFadeOut.toFixed(1)}s</span>
                        )}
                      </div>

                      {thisLiveEdit?.mode === "volume" && (
                        <span
                          className="a2-live-pill"
                          style={{
                            left: Math.min(audioWidthPx - 60, Math.max(40, (fadeInX + fadeOutX) / 2)),
                            top: Math.max(4, volY - 22),
                          }}
                        >
                          Vol {Math.round(effVol * 100)}%
                        </span>
                      )}

                      {(() => {
                        const fadeInDotX = Math.max(7, fadeInX);
                        const fadeOutDotX = Math.min(audioWidthPx - 7, fadeOutX);
                        const leftClearPx = Math.ceil(fadeInDotX + 10);
                        const rightClearPx = Math.ceil(audioWidthPx - fadeOutDotX + 10);
                        const maxLeftMargin = Math.max(0, audioWidthPx - 52);
                        const badgeMarginLeft = Math.max(
                          0,
                          Math.min(leftClearPx - 6, maxLeftMargin)
                        );
                        const maxRightMargin = Math.max(0, audioWidthPx - 52 - badgeMarginLeft);
                        const badgeMarginRight = Math.max(
                          0,
                          Math.min(rightClearPx - 6, maxRightMargin)
                        );
                        const badgeMaxWidth = Math.max(
                          24,
                          audioWidthPx - 12 - badgeMarginLeft - badgeMarginRight
                        );
                        return (
                          <span
                            className="a2-track-badge"
                            style={{
                              position: "relative",
                              zIndex: 3,
                              marginLeft: badgeMarginLeft,
                              marginRight: badgeMarginRight,
                              maxWidth: badgeMaxWidth,
                            }}
                          >
                            <Music size={10} strokeWidth={2.2} style={{ flexShrink: 0 }} aria-hidden="true" />
                            <span className="a2-track-badge-text">
                              {a2Asset?.filename ?? a2Clip.asset_id}
                            </span>
                            {audioWidthPx >= 220 && a2Asset?.signals.bpm ? (
                              <span className="a2-track-badge-meta">
                                · {Math.round(a2Asset.signals.bpm)} BPM
                              </span>
                            ) : null}
                            {audioWidthPx >= 115 ? (
                              <span className="a2-track-badge-meta">
                                · {Math.round(effVol * 100)}%
                              </span>
                            ) : null}
                            {thisLiveDur !== null ? (
                              <span className="a2-track-badge-meta">
                                · {thisLiveDur.toFixed(1)}s
                              </span>
                            ) : null}
                          </span>
                        );
                      })()}

                      <div
                        data-a2-handle="1"
                        data-testid="a2-trim-handle"
                        className="a2-trim-handle"
                        title="Drag right edge to trim or extend soundtrack length"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          e.preventDefault();
                          if (guardTrackLock("A2")) return;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          const maxDur =
                            a2Asset && a2Asset.duration_sec > 0
                              ? Math.max(1, a2Asset.duration_sec - a2Clip.source_in)
                              : Math.max(totalDur + 30, a2Clip.duration + 30);
                          a2ResizeDragRef.current = {
                            id: a2Clip.id,
                            startX: e.clientX,
                            baseDur: a2Clip.duration,
                            maxDur,
                          };
                          setLiveAudioDur({ id: a2Clip.id, dur: a2Clip.duration });
                        }}
                        onPointerMove={(e) => {
                          const st = a2ResizeDragRef.current;
                          if (!st || st.id !== a2Clip.id) return;
                          e.stopPropagation();
                          const deltaSec = (e.clientX - st.startX) / pxPerSec;
                          const rawEnd =
                            a2Clip.timeline_start +
                            Math.max(1.0, Math.min(st.maxDur, st.baseDur + deltaSec));
                          const snap = snapTime(rawEnd, a2Clip.timeline_start + st.baseDur);
                          setSnapGuideTime(snap.snapped ? snap.time : null);
                          const nextDur = Math.max(
                            1.0,
                            Math.min(
                              st.maxDur,
                              Math.round((snap.time - a2Clip.timeline_start) * 10) / 10
                            )
                          );
                          setLiveAudioDur({ id: a2Clip.id, dur: nextDur });
                        }}
                        onPointerUp={(e) => {
                          const st = a2ResizeDragRef.current;
                          if (!st || st.id !== a2Clip.id) return;
                          a2ResizeDragRef.current = null;
                          setSnapGuideTime(null);
                          e.stopPropagation();
                          const deltaSec = (e.clientX - st.startX) / pxPerSec;
                          setLiveAudioDur(null);
                          if (Math.abs(deltaSec) > 0.08) {
                            const rawEnd =
                              a2Clip.timeline_start +
                              Math.max(1.0, Math.min(st.maxDur, st.baseDur + deltaSec));
                            const snap = snapTime(rawEnd, a2Clip.timeline_start + st.baseDur);
                            const nextDur = Math.max(
                              1.0,
                              Math.min(
                                st.maxDur,
                                Math.round((snap.time - a2Clip.timeline_start) * 10) / 10
                              )
                            );
                            onUpdateAudio({ ...a2Clip, duration: nextDur });
                          }
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
              );
            })()}

            {extraAudioTracks.map(({ track: aTrack, clips: extraClips }) => {
              const tKey = `A${aTrack}`;
              const aMuted = Boolean(timeline?.track_states?.[tKey]?.muted);
              const aLocked = Boolean(timeline?.track_states?.[tKey]?.locked);
              return (
              <div key={`a-track-${aTrack}`} className="track-row" style={{ height: 42, opacity: aMuted ? 0.45 : 1 }}>
                <div
                  className={`track-label track-accent-a2${aMuted ? " track-muted" : ""}${aLocked ? " track-locked" : ""}`}
                  style={{ color: "#34d399", cursor: onToggleTrackMute || onToggleTrackLock ? "pointer" : undefined }}
                  title={trackHeaderTooltip(tKey, aMuted, aLocked)}
                  onClick={(e) => handleTrackHeaderClick(tKey, e)}
                  onContextMenu={(e) => handleTrackHeaderContextMenu(tKey, e)}
                >
                  <span>{tKey}{aMuted ? " ×" : ""}</span>
                  {aLocked && (
                    <button
                      type="button"
                      className="track-lock-icon-btn"
                      title={`Track ${tKey} is locked — click to unlock`}
                      aria-label={`Unlock ${tKey}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleTrackLock?.(tKey);
                      }}
                    >
                      <Lock size={10} strokeWidth={2.3} />
                    </button>
                  )}
                </div>
                <div
                  className="track-lane"
                  style={{ minWidth: laneWidth, cursor: "ew-resize", ...trackGridStyle }}
                  data-testid={`a${aTrack}-audio-lane`}
                  onPointerDown={handleEmptyLanePointerDown}
                  onPointerMove={handleEmptyLanePointerMove}
                  onPointerUp={handleEmptyLanePointerUp}
                >
                  {extraClips.map((aClip) => {
                    const aAsset = assetById(assets, aClip.asset_id);
                    if (!aAsset) return null;
                    const isSelectedExtra = audioSelected && primaryAudio?.id === aClip.id;
                    const effStart =
                      liveA1Move && liveA1Move.id === aClip.id
                        ? liveA1Move.start
                        : aClip.timeline_start;
                    const clipWidthPx = Math.max(48, aClip.duration * pxPerSec);
                    const isNarrowAudio = clipWidthPx < 92;
                    return (
                      <div
                        key={aClip.id}
                        className={`clip-block${isSelectedExtra ? " selected" : ""}`}
                        data-testid={`a${aTrack}-audio-clip-${aClip.id}`}
                        style={{
                          left: effStart * pxPerSec,
                          width: clipWidthPx,
                          top: 2,
                          bottom: 2,
                          background:
                            "linear-gradient(180deg, rgba(16, 185, 129, 0.22), rgba(6, 95, 70, 0.16))",
                          borderColor: isSelectedExtra ? "#34d399" : "rgba(52, 211, 153, 0.48)",
                          padding: 0,
                          overflow: "hidden",
                          cursor: aLocked ? "not-allowed" : "grab",
                        }}
                        title={`Detached Audio: ${aAsset.filename} (${aClip.duration.toFixed(1)}s) · Click to inspect · Drag to slip · Right-click for options`}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          if (aLocked) {
                            onSelectClip(null);
                            setSelectedOverlayId(null);
                            setSelectedAudioId(aClip.id);
                            setAudioSelected(true);
                            guardTrackLock(tKey);
                            return;
                          }
                          a1DragRef.current = {
                            clip: aClip,
                            startX: e.clientX,
                            baseStart: aClip.timeline_start,
                          };
                          setLiveA1Move({ id: aClip.id, start: aClip.timeline_start });
                          e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={(e) => {
                          const st = a1DragRef.current;
                          if (!st || st.clip.id !== aClip.id) return;
                          const deltaSec = (e.clientX - st.startX) / pxPerSec;
                          const rawStart = Math.max(0, st.baseStart + deltaSec);
                          const snap = snapTime(rawStart, st.baseStart);
                          setSnapGuideTime(snap.snapped ? snap.time : null);
                          setLiveA1Move({ id: aClip.id, start: Math.max(0, snap.time) });
                        }}
                        onPointerUp={(e) => {
                          const st = a1DragRef.current;
                          if (!st || st.clip.id !== aClip.id) return;
                          a1DragRef.current = null;
                          setSnapGuideTime(null);
                          const deltaSec = (e.clientX - st.startX) / pxPerSec;
                          setLiveA1Move(null);
                          if (Math.abs(deltaSec) > 0.05) {
                            const rawStart = Math.max(0, st.baseStart + deltaSec);
                            const snap = snapTime(rawStart, st.baseStart);
                            onUpdateAudio({
                              ...aClip,
                              track: aTrack,
                              timeline_start: Math.max(0, Math.round(snap.time * 100) / 100),
                            });
                          } else {
                            onSelectClip(null);
                            setSelectedOverlayId(null);
                            setSelectedAudioId(aClip.id);
                            setAudioSelected(true);
                            onSeek(aClip.timeline_start + 0.05);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectClip(null);
                          setSelectedOverlayId(null);
                          setSelectedAudioId(aClip.id);
                          setAudioSelected(true);
                          setCtxMenu({ kind: "audio", audio: aClip, x: e.clientX, y: e.clientY });
                        }}
                      >
                        <AudioWaveformCanvas
                          audioUrl={mediaUrl(aAsset.path)}
                          widthPx={clipWidthPx}
                          heightPx={36}
                          sourceIn={aClip.source_in}
                          duration={aClip.duration}
                          volume={aClip.volume}
                          variant="music"
                        />
                        <span
                          style={{
                            position: "absolute",
                            left: isNarrowAudio ? 4 : 6,
                            bottom: 3,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            fontSize: 10,
                            fontWeight: 600,
                            color: "#d1fae5",
                            background: "rgba(7, 13, 24, 0.78)",
                            padding: isNarrowAudio ? "1px 4px" : "2px 6px",
                            borderRadius: 4,
                            pointerEvents: "none",
                            maxWidth: "calc(100% - 8px)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          <Volume2 size={10} strokeWidth={2.2} style={{ color: "#34d399", flexShrink: 0 }} />
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {isNarrowAudio
                              ? `${aClip.duration.toFixed(1)}s`
                              : `${aAsset.filename} · ${aClip.duration.toFixed(1)}s`}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
              );
            })}

            </div>

            {/* Shift+Drag Marquee Multi-Select Box */}
            {marqueeRange && marqueeRange.endSec - marqueeRange.startSec > 0.05 && (
              <div
                className="timeline-marquee-box"
                style={{
                  left: 72 + marqueeRange.startSec * pxPerSec,
                  width: Math.max(4, (marqueeRange.endSec - marqueeRange.startSec) * pxPerSec),
                  top: 28,
                  bottom: 6,
                }}
                data-testid="timeline-marquee-box"
              />
            )}

            {/* Magnetic Snap Amber Guide Line */}
            {snapGuideTime !== null && (
              <div
                className="timeline-snap-guide"
                style={{ left: 72 + snapGuideTime * pxPerSec }}
                data-testid="timeline-snap-guide"
              />
            )}

            {/* Ref-driven iMovie-Style Hover Skimmer Line & Live Timecode Indicator (0 React re-renders on hover!) */}
            <div
              ref={skimmerLineRef}
              className="timeline-skimmer-line"
              style={{ display: "none" }}
              data-testid="timeline-skimmer"
            >
              <span
                ref={skimmerPillRef}
                className="timeline-skimmer-pill"
                data-testid="timeline-skimmer-pill"
              />
            </div>

            <div
              ref={playheadRef}
              className="playhead-line"
              style={{ transform: `translate3d(${72 + currentTime * pxPerSec}px, 0, 0)` }}
            >
              <div
                className="playhead-handle"
                title="Drag playhead to scrub"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  scrubbingRef.current = true;
                  setIsScrubbing(true);
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (!scrubbingRef.current) return;
                  const container = e.currentTarget.parentElement?.parentElement;
                  if (!container) return;
                  const rect = container.getBoundingClientRect();
                  const x = Math.max(0, e.clientX - rect.left - 72);
                  onSeek(Math.min(totalDur, x / pxPerSec));
                }}
                onPointerUp={() => {
                  scrubbingRef.current = false;
                  setIsScrubbing(false);
                }}
                onPointerCancel={() => {
                  scrubbingRef.current = false;
                  setIsScrubbing(false);
                }}
              >
                {isScrubbing && (
                  <div
                    className={`playhead-tc-pill ${
                      currentTime * pxPerSec > laneWidth - 90 ? "flip-left" : ""
                    }`}
                    data-testid="playhead-tc-pill"
                  >
                    {`${String(Math.floor(currentTime / 60)).padStart(2, "0")}:${(currentTime % 60)
                      .toFixed(1)
                      .padStart(4, "0")}`}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Pro NLE Right-Click Context Menu for V1 Clips & FX Graphics */}
      {ctxMenu && (
        <TimelineContextMenu
          ctxMenu={ctxMenu}
          assets={assets}
          v1={v1}
          guardTrackLock={guardTrackLock}
          onClose={() => setCtxMenu(null)}
          onSplitAtPlayhead={onSplitAtPlayhead}
          onDuplicateClip={onDuplicateClip}
          onDetachAudio={onDetachAudio}
          onSetClipVolume={onSetClipVolume}
          onDeleteClip={onDeleteClip}
          onSelectClip={onSelectClip}
          onDuplicateOverlay={onDuplicateOverlay}
          onDeleteOverlay={onDeleteOverlay}
          onClearOverlaySelection={() => setSelectedOverlayId(null)}
          onUpdateAudio={onUpdateAudio}
          onDeleteAudio={onDeleteAudio}
          onClearAudioSelection={() => {
            setAudioSelected(false);
            setSelectedAudioId(null);
          }}
        />
      )}

      {/* Real 60fps Live-Rendered FX Hover Preview Popover (exact Canvas2D effect over underlying V1 frame!) */}
      {hoveredFx && !ctxMenu && !liveOverlay && (() => {
        const meta = classifyFxOverlay(hoveredFx.ov);
        const startT = hoveredFx.ov.timeline_start;
        const endT = startT + hoveredFx.ov.duration;
        const sampleT = startT + hoveredFx.ov.duration * 0.4;
        const underClip =
          v1.find((c) => sampleT >= c.timeline_start && sampleT <= c.timeline_start + c.duration) ??
          v1[0];
        const underAsset = underClip ? assetById(assets, underClip.asset_id) : undefined;
        const cardW = 240;
        const left = Math.max(
          10,
          Math.min(
            (typeof window !== "undefined" ? window.innerWidth : 1440) - cardW - 10,
            hoveredFx.x - cardW / 2
          )
        );
        const top = Math.max(52, hoveredFx.y - 206);
        return (
          <div
            className="fx-hover-card"
            style={{ left, top, width: cardW }}
            data-testid="fx-hover-preview"
          >
            <div className="fx-hover-thumb">
              <FxLivePreviewCanvas
                overlay={hoveredFx.ov}
                assets={assets}
                backdropThumbPath={underAsset?.thumb_path ?? null}
                accentColor={meta.accent}
              />
            </div>
            <div className="fx-hover-body">
              <div className="fx-hover-meta-row">
                <span
                  className="fx-hover-badge"
                  style={{ background: meta.badgeBg, color: meta.badgeColor }}
                >
                  {fxCategoryIcon(meta.category)}
                  {meta.categoryLabel}
                </span>
                <span className="fx-hover-time">
                  {startT.toFixed(1)}s–{endT.toFixed(1)}s ({hoveredFx.ov.duration.toFixed(1)}s)
                </span>
              </div>
              <div className="fx-hover-title">
                {hoveredFx.ov.text || meta.categoryLabel}
              </div>
              <div className="fx-hover-sub">
                {hoveredFx.ov.subtext || meta.summary}
              </div>
            </div>
          </div>
        );
      })()}
    </section>
  );
}
