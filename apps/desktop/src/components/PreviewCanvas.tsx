import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  Camera,
  Crosshair,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  assetById,
  colorGradeToCssFilter,
  colorGradeToTintOverlay,
  evaluateKeyframeTrack,
  evaluatePrivacyBoxAtTime,
  evaluateSpeedRampSourceOffset,
  findActiveClipAt,
  findActiveOverlayClipsAt,
  findActiveOverlaysAt,
  LUT_PRESETS,
  resolveAudioTrackLanes,
  timelineDuration,
  type AudioClip,
  type BlendMode,
  type ChromaKeySpec,
  type InspectionMoment,
  type MediaAsset,
  type OverlayClip,
  type RenderedFrameSample,
  type SpatialPin,
  type Timeline,
  type TravelGlobeSceneConfig,
} from "@video-editor/shared";
import { mapSnapshotUrl, mediaUrl } from "../api/studioApi";
import type { TravelGlobeRenderer as TravelGlobeRendererType } from "../scene3d/TravelGlobeRenderer";
import {
  extractGeoMapRequests,
} from "../scene3d/customCanvasRunner";
import { computeClipEnvelopeGain, computeSpeechDuckFactor } from "./previewAudioMath";
import {
  overlayZRank,
  renderOverlayOnCanvas,
} from "../scene3d/renderOverlayOnCanvas";
import { getCachedWaveform } from "../utils/audioWaveformCache";
import { shouldRouteThroughWebAudio, webAudioPreviewBus } from "../utils/webAudioPreviewBus";
import { OpenVideoLogo } from "./OpenVideoLogo";

export interface CapturedStripResult {
  frames: RenderedFrameSample[];
  contactSheetDataUrl: string;
}

export interface PreviewCanvasHandle {
  captureCompositedStrip: (
    targetTimeline: Timeline,
    moments: InspectionMoment[]
  ) => Promise<CapturedStripResult>;
  captureSingleFrame: (timeSec: number, targetTimeline?: Timeline) => Promise<string | null>;
  capturePosterDataUrl: (targetTimeline?: Timeline) => string | null;
  toggleMute: () => boolean;
  startPlayback: (rate?: number) => void;
  pausePlayback: () => void;
  togglePlay: () => void;
}

export interface PinnedTarget extends SpatialPin {
  id: string;
  index: number;
  note?: string;
}

interface PreviewCanvasProps {
  projectKey?: string;
  timeline: Timeline | null;
  beforeTimeline?: Timeline | null;
  assets: MediaAsset[];
  currentTime: number;
  selectedOverlayId?: string | null;
  isPlaying: boolean;
  playbackRate?: number;
  onPlaybackRateChange?: (rate: number) => void;
  isScrubbing?: boolean;
  seekSeq?: number;
  onTimeChange: (t: number) => void;
  onTogglePlay: () => void;
  hasPendingDiff: boolean;
  diffPreviewMode: "after" | "split" | "before";
  onDiffPreviewModeChange?: (mode: "after" | "split" | "before") => void;
  pinnedTargets?: PinnedTarget[];
  onAddPin?: (pin: SpatialPin) => void;
  onRemovePin?: (id: string) => void;
  onMoveOverlay?: (overlayId: string, x: number, y: number) => void;
  onResizeOverlay?: (overlayId: string, fontSize: number) => void;
  onResizePrivacyBox?: (overlayId: string, boxWidth: number, boxHeight: number) => void;
  onUpdateOverlay?: (ov: OverlayClip, opts?: { coalesceKey?: string }) => void;
  onMovePip?: (clipId: string, x: number, y: number) => void;
  onResizePip?: (clipId: string, scale: number) => void;
  onQuickUploadFiles?: (files: File[]) => Promise<void>;
  onDropAssetOnStage?: (assetId: string) => void;
  onQuickPrompt?: (prompt: string) => void;
  onImportMedia?: () => void;
  duckMultiplier?: number;
}

interface BakedCropBox {
  sx: number;
  sw: number;
}

interface OverlayHitBox {
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function isPipClipTrackLocked(
  timeline: Timeline | null | undefined,
  clipId: string
): boolean {
  if (!timeline) return false;
  const clip = timeline.video_clips.find((c) => c.id === clipId);
  if (!clip) return false;
  return Boolean(timeline.track_states?.[`V${clip.track}`]?.locked);
}

/** Returns true when the FX overlay track is locked in `timeline.track_states`. */
export function isFxTrackLocked(timeline: Timeline | null | undefined): boolean {
  return Boolean(timeline?.track_states?.FX?.locked);
}

/**
 * Returns active overlays visible at `atTime` sorted in canonical Z-order.
 * When track `FX` is muted, decorative overlays are hidden while `privacy_blur`
 * overlays stay rendered so redacted content can never leak (matching Rust render.rs).
 */
export function selectVisibleOverlaysAt(
  timeline: Timeline,
  atTime: number
): OverlayClip[] {
  const fxMuted = Boolean(timeline.track_states?.FX?.muted);
  return findActiveOverlaysAt(timeline, atTime)
    .filter((o) => !fxMuted || o.kind === "privacy_blur")
    .sort((a, b) => overlayZRank(a) - overlayZRank(b));
}

function detectVideoPillarbox(vid: HTMLVideoElement): BakedCropBox | null {
  const w = vid.videoWidth;
  const h = vid.videoHeight;
  if (w < 160 || h < 90 || w / h < 1.2) return null;
  const sw = 120;
  const sh = 68;
  const off = document.createElement("canvas");
  off.width = sw;
  off.height = sh;
  const octx = off.getContext("2d", { willReadFrequently: true });
  if (!octx) return null;
  try {
    octx.drawImage(vid, 0, 0, sw, sh);
    const data = octx.getImageData(0, 0, sw, sh).data;
    const colLuma = (col: number) => {
      let sum = 0;
      const y0 = Math.floor(sh * 0.15);
      const y1 = Math.floor(sh * 0.85);
      for (let y = y0; y < y1; y++) {
        const idx = (y * sw + col) * 4;
        sum += (data[idx]! * 0.299 + data[idx + 1]! * 0.587 + data[idx + 2]! * 0.114);
      }
      return sum / Math.max(1, y1 - y0);
    };
    let left = 0;
    while (left < sw * 0.42 && colLuma(left) < 12) left++;
    let right = sw - 1;
    while (right > sw * 0.58 && colLuma(right) < 12) right--;
    const leftRatio = left / sw;
    const rightRatio = (sw - 1 - right) / sw;
    if (leftRatio > 0.12 && rightRatio > 0.12 && right - left > sw * 0.2) {
      const inset = 0.018;
      const sxFrac = Math.min(0.45, leftRatio + inset);
      const exFrac = Math.max(sxFrac + 0.18, 1 - rightRatio - inset);
      return {
        sx: Math.round(sxFrac * w),
        sw: Math.round((exFrac - sxFrac) * w),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function computePreviewCanvasSize(
  width?: number,
  height?: number,
  maxPixels = 960 * 540,
  maxEdge = 960
): { width: number; height: number } {
  const srcW = Number.isFinite(width) && (width ?? 0) > 0 ? width! : 1920;
  const srcH = Number.isFinite(height) && (height ?? 0) > 0 ? height! : 1080;
  const areaScale = Math.sqrt(maxPixels / (srcW * srcH));
  const edgeScale = maxEdge / Math.max(srcW, srcH);
  const scale = Math.min(areaScale, edgeScale);
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return {
    width: even(srcW * scale),
    height: even(srcH * scale),
  };
}

export function selectAudioClipForLane(
  clips: AudioClip[],
  currentTime: number
): AudioClip | null {
  if (clips.length === 0) return null;
  const active = clips.find(
    (a) => currentTime >= a.timeline_start && currentTime <= a.timeline_start + a.duration
  );
  if (active) return active;
  let nextUpcoming: AudioClip | null = null;
  let lastPreceding: AudioClip | null = null;
  for (const clip of clips) {
    if (clip.timeline_start > currentTime) {
      if (!nextUpcoming || clip.timeline_start < nextUpcoming.timeline_start) {
        nextUpcoming = clip;
      }
    } else if (clip.timeline_start + clip.duration < currentTime) {
      if (
        !lastPreceding ||
        clip.timeline_start + clip.duration > lastPreceding.timeline_start + lastPreceding.duration
      ) {
        lastPreceding = clip;
      }
    }
  }
  return nextUpcoming ?? lastPreceding ?? clips[0] ?? null;
}

export function resolveAudioElementCrossOrigin(
  url: string | null | undefined
): "anonymous" | undefined {
  return shouldRouteThroughWebAudio(url) ? "anonymous" : undefined;
}

export function computeVideoClipAudioState(params: {
  clipVolume: number | undefined;
  trackMuted: boolean;
  globalMuted: boolean;
  masterVol: number;
  isPlaying: boolean;
  isScrubbing: boolean;
  freezeFrame?: boolean;
  reverse?: boolean;
  playbackRate?: number;
}): { shouldPlay: boolean; muted: boolean; volume: number } {
  const rawClipVol =
    typeof params.clipVolume === "number" && Number.isFinite(params.clipVolume)
      ? Math.max(0, Math.min(1.5, params.clipVolume))
      : 1;
  const clampedMaster =
    typeof params.masterVol === "number" && Number.isFinite(params.masterVol)
      ? Math.max(0, Math.min(1, params.masterVol))
      : 0.85;
  const isReverse = Boolean(params.reverse) || (params.playbackRate ?? 1) < 0;
  const shouldPlay =
    params.isPlaying && !params.isScrubbing && !params.freezeFrame && !isReverse;
  const audible =
    shouldPlay && !params.globalMuted && !params.trackMuted && rawClipVol > 0.05;
  const volume = Math.min(1, Math.max(0, rawClipVol * clampedMaster));
  return {
    shouldPlay,
    muted: !audible,
    volume,
  };
}

export const PreviewCanvas = forwardRef<PreviewCanvasHandle, PreviewCanvasProps>(function PreviewCanvas(
  {
    projectKey,
    timeline,
    beforeTimeline,
    assets,
    currentTime,
    selectedOverlayId = null,
    isPlaying,
    playbackRate = 1,
    onPlaybackRateChange,
    isScrubbing = false,
    seekSeq = 0,
    onTimeChange,
    onTogglePlay,
    hasPendingDiff,
    diffPreviewMode,
    pinnedTargets = [],
    onAddPin,
    onRemovePin,
    onMoveOverlay,
    onResizeOverlay,
    onResizePrivacyBox,
    onUpdateOverlay,
    onMovePip,
    onResizePip,
    onQuickUploadFiles,
    onDropAssetOnStage,
    onQuickPrompt,
    onImportMedia,
    duckMultiplier = 0.26,
  },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoPoolRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const extraAudioRefs = useRef<Map<number, HTMLAudioElement>>(new Map());
  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const videoCacheRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const unlockedMediaRef = useRef<WeakSet<HTMLMediaElement>>(new WeakSet());
  const primingMediaRef = useRef<WeakSet<HTMLMediaElement>>(new WeakSet());
  const playBlockedRef = useRef(false);
  const mediaErrorRef = useRef<Map<string, { attempts: number; failed: boolean }>>(new Map());
  const mediaRetryTimersRef = useRef<Map<string, number>>(new Map());
  const lastFrameCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const clipSnapshotCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const lastSnapshotAtRef = useRef<Map<string, number>>(new Map());
  const pendingSeekRef = useRef<Map<string, number>>(new Map());
  const cropCacheRef = useRef<Map<string, BakedCropBox | null>>(new Map());
  const chromaScratchRef = useRef<HTMLCanvasElement | null>(null);
  const adjScratchRef = useRef<HTMLCanvasElement | null>(null);
  const blurBackdropScratchRef = useRef<HTMLCanvasElement | null>(null);
  const pixelizeScratchRef = useRef<HTMLCanvasElement | null>(null);
  const maskScratchRef = useRef<HTMLCanvasElement | null>(null);
  const overlayHitsRef = useRef<OverlayHitBox[]>([]);
  const pipHitRef = useRef<OverlayHitBox | null>(null);
  const dragOverlayRef = useRef<{
    id: string;
    isPrivacy?: boolean;
    x: number;
    y: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const dragPipRef = useRef<{
    id: string;
    x: number;
    y: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const resizeTargetRef = useRef<{
    kind: "overlay" | "pip" | "privacy_box";
    id: string;
    startClientX: number;
    startClientY: number;
    baseValue: number;
    currentValue: number;
    baseWidth?: number;
    baseHeight?: number;
    currentWidth?: number;
    currentHeight?: number;
  } | null>(null);
  const [snapGuides, setSnapGuides] = useState<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });
  const globeRendererRef = useRef<TravelGlobeRendererType | null>(null);
  const globeLoadingRef = useRef(false);
  const globeConfigSigRef = useRef<string>("");
  const isMountedRef = useRef(true);
  const [pinMode, setPinMode] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  const fullPageScrubRef = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (e.key === "Escape" && fullPage) {
        e.preventDefault();
        e.stopPropagation();
        setFullPage(false);
        return;
      }
      if (!isInput && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFullPage((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [fullPage]);
  const [imgLoadTick, setImgLoadTick] = useState(0);
  const [mediaRetryTick, setMediaRetryTick] = useState(0);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const isScrubbingRef = useRef(isScrubbing);
  isScrubbingRef.current = isScrubbing;
  const seekSeqRef = useRef(seekSeq);
  seekSeqRef.current = seekSeq;
  const lastHandledSeekSeqRef = useRef(seekSeq);
  const lastTickTimeRef = useRef(currentTime);
  const [masterVol, setMasterVol] = useState(0.85);
  const masterVolRef = useRef(masterVol);
  masterVolRef.current = masterVol;
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const duckMultiplierRef = useRef(duckMultiplier);
  duckMultiplierRef.current = duckMultiplier;
  const [draggingOverlayId, setDraggingOverlayId] = useState<string | null>(null);
  const [inlineEditOverlayId, setInlineEditOverlayId] = useState<string | null>(null);
  const inlineEditOverlayIdRef = useRef<string | null>(null);
  inlineEditOverlayIdRef.current = inlineEditOverlayId;
  const inlineTextRef = useRef<HTMLTextAreaElement | null>(null);
  const timelineRef = useRef<Timeline | null>(timeline);
  timelineRef.current = timeline;

  // Trigger inline on-canvas typing whenever a plain text overlay is double-clicked or newly created
  useEffect(() => {
    const onEditOv = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (!id || !onUpdateOverlay) return;
      if (isFxTrackLocked(timelineRef.current)) {
        window.dispatchEvent(
          new CustomEvent("cutgraph:toast", {
            detail: "Track FX is locked — unlock header to edit overlays",
          })
        );
        return;
      }
      // Wait 1 animation frame so newly created overlays are present in timelineRef.current
      requestAnimationFrame(() => {
        if (isFxTrackLocked(timelineRef.current)) {
          setInlineEditOverlayId(null);
          return;
        }
        const ov = timelineRef.current?.overlays.find((o) => o.id === id);
        if (ov && ov.kind !== "custom_canvas" && ov.kind !== "privacy_blur") {
          setInlineEditOverlayId(id);
          requestAnimationFrame(() => {
            const ta = inlineTextRef.current;
            if (ta) {
              ta.focus();
              if (ov.text === "Your Title" || ov.text === "Text") {
                ta.select();
              } else {
                const len = ta.value.length;
                ta.setSelectionRange(len, len);
              }
            }
          });
        } else {
          setInlineEditOverlayId(null);
        }
      });
    };
    window.addEventListener("cutgraph:edit-overlay", onEditOv);
    return () => window.removeEventListener("cutgraph:edit-overlay", onEditOv);
  }, [onUpdateOverlay]);

  // Reset stale inline text editor whenever switching projects or the edited overlay is removed
  useEffect(() => {
    setInlineEditOverlayId(null);
  }, [projectKey]);

  useEffect(() => {
    if (!inlineEditOverlayId) return;
    const stillExists = Boolean(timeline?.overlays.some((o) => o.id === inlineEditOverlayId));
    if (!stillExists) {
      setInlineEditOverlayId(null);
    }
  }, [inlineEditOverlayId, timeline?.overlays]);

  // Trigger a clean canvas redraw when entering/exiting inline text edit mode so canvas text hides/reappears immediately
  useEffect(() => {
    const cv = canvasRef.current;
    const tl = timelineRef.current;
    if (cv && tl && renderSceneRef.current) {
      renderSceneRef.current(cv, tl, currentTimeRef.current, false);
    }
  }, [inlineEditOverlayId]);
  const [liveOverlayPos, setLiveOverlayPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [liveOverlaySize, setLiveOverlaySize] = useState<{ id: string; size: number } | null>(null);
  const [livePrivacyBox, setLivePrivacyBox] = useState<{ id: string; box_width: number; box_height: number } | null>(null);
  const [draggingPipId, setDraggingPipId] = useState<string | null>(null);
  const [livePipPos, setLivePipPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [livePipScale, setLivePipScale] = useState<{ id: string; scale: number } | null>(null);
  const [hoveredOverlayBox, setHoveredOverlayBox] = useState<OverlayHitBox | null>(null);
  const [hoveredPipBox, setHoveredPipBox] = useState<OverlayHitBox | null>(null);
  const [splitPos, setSplitPos] = useState(0.5);
  const [stageDragKind, setStageDragKind] = useState<"files" | "asset" | null>(null);
  const stageDragDepthRef = useRef(0);
  const draggingSplitRef = useRef(false);
  const renderSceneRef = useRef<
    ((canvas: HTMLCanvasElement, tl: Timeline, atTime: number, captureMode: boolean) => void) | null
  >(null);

  const trueDur = useMemo(
    () => (timeline ? Math.max(0, timelineDuration(timeline)) : 0),
    [timeline]
  );
  const totalDur = useMemo(
    () => (timeline ? Math.max(trueDur, 0.1) : 0),
    [timeline, trueDur]
  );
  const hasUsableMedia = useMemo(
    () =>
      assets.some(
        (a) =>
          (a.kind === "video" || a.kind === "photo" || a.kind === "audio") &&
          !a.signals?.culled
      ),
    [assets]
  );
  const resolvedAudioLanes = useMemo(
    () => resolveAudioTrackLanes(timeline?.audio_clips ?? [], assets),
    [timeline?.audio_clips, assets]
  );
  const a1AudioClips = resolvedAudioLanes.a1;
  const voiceAudio = useMemo(
    () => selectAudioClipForLane(a1AudioClips, currentTime),
    [a1AudioClips, currentTime]
  );
  const voiceAudioAsset = voiceAudio ? assetById(assets, voiceAudio.asset_id) : undefined;
  const extraLanePlayers = useMemo(
    () =>
      resolvedAudioLanes.extra.map((lane) => {
        const clip = selectAudioClipForLane(lane.clips, currentTime);
        const asset = clip ? assetById(assets, clip.asset_id) : undefined;
        return {
          track: lane.track,
          clip,
          asset,
        };
      }),
    [resolvedAudioLanes.extra, assets, currentTime]
  );
  const extraLanePathsSig = extraLanePlayers
    .map((lp) => `${lp.track}:${lp.asset?.path ?? ""}`)
    .join("|");
  const extraAudioClips = useMemo(
    () =>
      resolvedAudioLanes.extra
        .flatMap((lane) => lane.clips)
        .sort((a, b) => a.timeline_start - b.timeline_start),
    [resolvedAudioLanes.extra]
  );
  const a2AudioClips = resolvedAudioLanes.a2;
  const primaryAudio = useMemo(
    () =>
      selectAudioClipForLane(a2AudioClips, currentTime) ??
      (a1AudioClips.length > 0 || extraAudioClips.length > 0
        ? null
        : timeline?.audio_clips[0] ?? null),
    [a2AudioClips, a1AudioClips.length, extraAudioClips.length, timeline?.audio_clips, currentTime]
  );
  const primaryAudioAsset = primaryAudio
    ? assetById(assets, primaryAudio.asset_id)
    : undefined;

  const snapshotVideoToCanvas = (
    cache: Map<string, HTMLCanvasElement>,
    key: string,
    vid: HTMLVideoElement,
    minIntervalMs = 0
  ) => {
    if (vid.readyState < 2 || vid.videoWidth <= 0 || vid.videoHeight <= 0) return;
    const now = performance.now();
    if (minIntervalMs > 0) {
      const prevAt = lastSnapshotAtRef.current.get(key) ?? 0;
      if (now - prevAt < minIntervalMs && cache.has(key)) return;
    }
    lastSnapshotAtRef.current.set(key, now);
    let buf = cache.get(key);
    if (!buf) {
      // Bound GPU backing-store memory on long multi-clip timelines (LRU max 16 snapshots)
      if (cache.size >= 16) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
      buf = document.createElement("canvas");
      cache.set(key, buf);
    }
    // Cap fallback snapshot to preview resolution (max 640px wide) — 9×–36× faster than 1080p/4K blits
    const scale = Math.min(1, 640 / Math.max(1, vid.videoWidth));
    const sw = Math.max(2, Math.round(vid.videoWidth * scale));
    const sh = Math.max(2, Math.round(vid.videoHeight * scale));
    if (buf.width !== sw || buf.height !== sh) {
      buf.width = sw;
      buf.height = sh;
    }
    const bctx = buf.getContext("2d");
    if (bctx) {
      try {
        bctx.drawImage(vid, 0, 0, sw, sh);
      } catch {
        // ignore transient frame decode error
      }
    }
  };

  // Single-flight latest-target seek controller (prevents Chrome seek-thrashing & stale/backwards frame swaps!)
  const scheduleVideoSeek = (
    vSrc: string,
    vid: HTMLVideoElement,
    targetT: number,
    seekTol: number
  ) => {
    const safeDur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : targetT + 1;
    const clamped = Math.max(0, Math.min(Math.max(0, safeDur - 0.02), targetT));
    if (vid.seeking) {
      // Never abort an in-flight hardware decode — queue ONLY the latest target for immediate follow-up on seeked!
      pendingSeekRef.current.set(vSrc, clamped);
      return;
    }
    if (Math.abs(vid.currentTime - clamped) > seekTol) {
      pendingSeekRef.current.delete(vSrc);
      try {
        vid.currentTime = clamped;
      } catch {
        // ignore seek before metadata load
      }
    }
  };

  // Helper to release an HTMLVideoElement decoder & backing buffers cleanly
  const releaseVideoEl = (vid: HTMLVideoElement) => {
    try {
      primingMediaRef.current.delete(vid);
      vid.pause();
      vid.onloadeddata = null;
      vid.oncanplay = null;
      vid.onerror = null;
      vid.onseeked = null;
      vid.removeAttribute("src");
      vid.load();
      vid.remove();
    } catch {
      // ignore teardown errors
    }
  };

  const scheduleMediaRetry = (src: string, kind: "video" | "image") => {
    const prev = mediaErrorRef.current.get(src) ?? { attempts: 0, failed: false };
    const attempts = prev.attempts + 1;
    mediaErrorRef.current.set(src, { attempts, failed: true });
    setImgLoadTick((n) => n + 1);
    if (attempts > 4 || mediaRetryTimersRef.current.has(src)) return;
    const delayMs = Math.min(8000, 1200 * Math.pow(2, attempts - 1));
    const timerId = window.setTimeout(() => {
      mediaRetryTimersRef.current.delete(src);
      if (!isMountedRef.current) return;
      if (kind === "video") {
        const oldVid = videoCacheRef.current.get(src);
        if (oldVid) releaseVideoEl(oldVid);
        videoCacheRef.current.delete(src);
      } else {
        imgCacheRef.current.delete(src);
      }
      setMediaRetryTick((n) => n + 1);
    }, delayMs);
    mediaRetryTimersRef.current.set(src, timerId);
  };

  // Single video-element factory shared by live preload AND captureCompositedStrip so
  // onloadeddata/oncanplay/onerror/onseeked (and pendingSeekRef cleanup) are ALWAYS wired!
  const getOrCreateVideoEl = (vSrc: string): HTMLVideoElement => {
    const existing = videoCacheRef.current.get(vSrc);
    if (existing) {
      if (videoPoolRef.current && !existing.isConnected) {
        videoPoolRef.current.appendChild(existing);
      }
      return existing;
    }
    const vid = document.createElement("video");
    vid.crossOrigin = "anonymous";
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";
    vid.setAttribute("playsinline", "");
    vid.setAttribute("webkit-playsinline", "");
    const markReady = () => {
      mediaErrorRef.current.delete(vSrc);
      if (!vid.seeking && vid.readyState >= 2) {
        snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
      }
      setImgLoadTick((n) => n + 1);
      // If playback already started while this clip was loading, immediately redraw & start audio/video sync
      if (isPlayingRef.current && !isScrubbingRef.current && canvasRef.current && timelineRef.current) {
        renderSceneRef.current?.(canvasRef.current, timelineRef.current, lastTickTimeRef.current, false);
      }
    };
    vid.onloadeddata = markReady;
    vid.oncanplay = markReady;
    vid.onerror = () => {
      scheduleMediaRetry(vSrc, "video");
    };
    vid.onseeked = () => {
      // 1. Freeze freshly decoded frame into lastFrameCache so future seeks NEVER flash back to 0:00 thumb!
      if (!vid.seeking && vid.readyState >= 2) {
        snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
      }
      // 2. Immediately repaint canvas with the newly decoded frame!
      setImgLoadTick((n) => n + 1);
      // 3. If user kept dragging while this decode was in flight, dispatch ONE clean seek to latest target!
      const queued = pendingSeekRef.current.get(vSrc);
      if (queued !== undefined) {
        pendingSeekRef.current.delete(vSrc);
        if (Math.abs(vid.currentTime - queued) > 0.03) {
          try {
            vid.currentTime = queued;
          } catch {
            // ignore
          }
        }
      }
    };
    if (videoPoolRef.current) {
      videoPoolRef.current.appendChild(vid);
    }
    vid.src = vSrc;
    videoCacheRef.current.set(vSrc, vid);
    return vid;
  };

  // Clear media caches, WebGL2 globe renderer, and retry timers on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      for (const timerId of mediaRetryTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      mediaRetryTimersRef.current.clear();
      for (const vid of videoCacheRef.current.values()) {
        releaseVideoEl(vid);
      }
      videoCacheRef.current.clear();
      for (const img of imgCacheRef.current.values()) {
        img.onload = null;
        img.onerror = null;
        img.src = "";
      }
      imgCacheRef.current.clear();
      lastFrameCacheRef.current.clear();
      clipSnapshotCacheRef.current.clear();
      pendingSeekRef.current.clear();
      cropCacheRef.current.clear();
      if (globeRendererRef.current) {
        try {
          globeRendererRef.current.dispose();
        } catch {
          // ignore WebGL2 dispose error
        }
        globeRendererRef.current = null;
      }
      globeLoadingRef.current = false;
    };
  }, []);

  // Retry failed media elements automatically if the server comes back or window regains focus
  useEffect(() => {
    const retryFailedMedia = () => {
      let changed = false;
      for (const [src, state] of mediaErrorRef.current.entries()) {
        if (!state.failed) continue;
        videoCacheRef.current.delete(src);
        imgCacheRef.current.delete(src);
        mediaErrorRef.current.set(src, { attempts: 0, failed: false });
        changed = true;
      }
      if (changed) setMediaRetryTick((n) => n + 1);
    };
    window.addEventListener("focus", retryFailedMedia);
    window.addEventListener("online", retryFailedMedia);
    return () => {
      window.removeEventListener("focus", retryFailedMedia);
      window.removeEventListener("online", retryFailedMedia);
    };
  }, []);

  // Preload proxy images & live <video> elements used on the timeline for silky 60fps Canvas playback
  useEffect(() => {
    const activeVideoSrcs = new Set<string>();
    const activeImgSrcs = new Set<string>();

    const pruneUnusedMedia = () => {
      for (const [src, vid] of videoCacheRef.current.entries()) {
        if (!activeVideoSrcs.has(src)) {
          releaseVideoEl(vid);
          videoCacheRef.current.delete(src);
          lastFrameCacheRef.current.delete(src);
          pendingSeekRef.current.delete(src);
        }
      }
      for (const [src, img] of imgCacheRef.current.entries()) {
        if (!activeImgSrcs.has(src)) {
          img.onload = null;
          img.onerror = null;
          img.src = "";
          imgCacheRef.current.delete(src);
        }
      }
    };

    if (!timeline) {
      pruneUnusedMedia();
      return;
    }

    for (const clip of timeline.video_clips) {
      const asset = assetById(assets, clip.asset_id);
      if (!asset) continue;
      if (asset.kind === "video") {
        const vSrc = mediaUrl(asset.proxy_path || asset.path);
        if (vSrc) {
          activeVideoSrcs.add(vSrc);
          getOrCreateVideoEl(vSrc);
        }
      }
      const targetPath =
        asset.kind === "video"
          ? asset.thumb_path
          : asset.proxy_path || asset.thumb_path;
      const src = mediaUrl(targetPath);
      if (src) activeImgSrcs.add(src);
      if (!src || imgCacheRef.current.has(src)) continue;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        mediaErrorRef.current.delete(src);
        setImgLoadTick((n) => n + 1);
      };
      img.onerror = () => {
        scheduleMediaRetry(src, "image");
      };
      img.src = src;
      imgCacheRef.current.set(src, img);
    }
    // Also preload project photos/thumbs so `custom_canvas` (`fx.photoCard({ assetId })`) can composite real user photos!
    for (const asset of assets) {
      if (asset.kind !== "photo" && asset.kind !== "video") continue;
      const targetPath =
        asset.kind === "video"
          ? asset.thumb_path
          : asset.proxy_path || asset.thumb_path || asset.path;
      const src = mediaUrl(targetPath);
      if (src) activeImgSrcs.add(src);
      if (!src || imgCacheRef.current.has(src)) continue;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        mediaErrorRef.current.delete(src);
        setImgLoadTick((n) => n + 1);
      };
      img.onerror = () => {
        scheduleMediaRetry(src, "image");
      };
      img.src = src;
      imgCacheRef.current.set(src, img);
    }
    // Preload any real map backdrops referenced via `geo: { lat, lon, zoom, style }` in custom_canvas
    for (const ov of timeline.overlays) {
      if (ov.kind !== "custom_canvas" || !ov.render_code) continue;
      for (const req of extractGeoMapRequests(ov.render_code)) {
        const src = mapSnapshotUrl(req.lat, req.lon, req.zoom, req.style);
        activeImgSrcs.add(src);
        if (imgCacheRef.current.has(src)) continue;
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => setImgLoadTick((n) => n + 1);
        img.src = src;
        imgCacheRef.current.set(src, img);
      }
    }

    pruneUnusedMedia();
  }, [timeline, assets, mediaRetryTick]);

  const syncAudioTracksAtRef = useRef<
    ((t: number, playing: boolean, rate: number, scrubbing: boolean) => void) | null
  >(null);

  const safePlayMedia = (el: HTMLMediaElement) => {
    primingMediaRef.current.delete(el);
    try {
      const p = el.play();
      if (p && typeof p.then === "function") {
        void p
          .then(() => {
            unlockedMediaRef.current.add(el);
            playBlockedRef.current = false;
          })
          .catch((err: unknown) => {
            const name =
              err && typeof err === "object" && "name" in err
                ? String((err as { name?: unknown }).name)
                : "";
            if (name === "NotAllowedError") {
              playBlockedRef.current = true;
            }
          });
      } else {
        unlockedMediaRef.current.add(el);
        playBlockedRef.current = false;
      }
    } catch {
      // ignore synchronous play rejection
    }
  };

  // WebKit/WKWebView enforces per-element user-gesture unlock for audible playback.
  // Silently prime any inactive timeline media elements during the Play gesture so
  // upcoming cuts (Clip 2+, V2+, A1/A2/A3 cues) play with full sound inside RAF!
  const primeInactiveMediaElement = (
    el: HTMLMediaElement,
    isNowActive: () => boolean
  ) => {
    if (unlockedMediaRef.current.has(el) || !el.paused) return;
    if (primingMediaRef.current.has(el)) return;
    primingMediaRef.current.add(el);
    const prevVol = el.volume;
    el.volume = 0;
    el.muted = false;
    try {
      const p = el.play();
      if (p && typeof p.then === "function") {
        void p
          .then(() => {
            unlockedMediaRef.current.add(el);
            primingMediaRef.current.delete(el);
            if (!isNowActive()) {
              el.pause();
              el.muted = true;
              el.volume = prevVol;
            }
          })
          .catch(() => {
            primingMediaRef.current.delete(el);
            if (!isNowActive()) {
              el.muted = true;
              el.volume = prevVol;
            }
          });
      } else {
        unlockedMediaRef.current.add(el);
        primingMediaRef.current.delete(el);
        if (!isNowActive()) {
          el.pause();
          el.muted = true;
          el.volume = prevVol;
        }
      }
    } catch {
      primingMediaRef.current.delete(el);
      el.muted = true;
      el.volume = prevVol;
    }
  };

  // Decoupled 60fps Playback Engine:
  //  - Renders live `<canvas>` AND moves the timeline playhead on the GPU compositor at full 60fps
  //  - Syncs audio tracks at 60fps so short SFX/VO cues and cut transitions never lag or drop
  //  - Commits React state (`onTimeChange`) at ~12.5Hz (every 80ms) during continuous playback
  //    (and immediately on pause/wrap/seek), preventing 60Hz full-tree React reconciliation drops!
  useEffect(() => {
    if (!isPlaying || !timeline || totalDur <= 0.1) return;
    let raf = 0;
    let last = performance.now();
    const startRate = playbackRateRef.current || 1;
    let localTime =
      startRate > 0 && currentTimeRef.current >= totalDur - 0.08
        ? 0
        : currentTimeRef.current;
    let lastCommittedTime = localTime;
    let lastObservedPropTime = currentTimeRef.current;
    let lastCommitAt = last;
    lastTickTimeRef.current = localTime;
    lastHandledSeekSeqRef.current = seekSeqRef.current;

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;

      // While the user is actively dragging/scrubbing the timeline, yield 100% control to their pointer!
      if (isScrubbingRef.current) {
        localTime = Math.max(0, Math.min(totalDur, currentTimeRef.current));
        lastCommittedTime = localTime;
        lastObservedPropTime = currentTimeRef.current;
        lastTickTimeRef.current = localTime;
        lastHandledSeekSeqRef.current = seekSeqRef.current;
        raf = requestAnimationFrame(tick);
        return;
      }

      // If user clicked the ruler/clip or jumped cuts while playing, immediately re-anchor to their seek!
      // Ignore stale unchanged `currentTimeRef.current` props while React lags behind our 60fps RAF loop.
      const observedPropTime = currentTimeRef.current;
      const propTimeChanged = observedPropTime !== lastObservedPropTime;
      lastObservedPropTime = observedPropTime;
      if (
        seekSeqRef.current !== lastHandledSeekSeqRef.current ||
        (propTimeChanged && Math.abs(observedPropTime - lastCommittedTime) > 0.015)
      ) {
        localTime = Math.max(0, Math.min(totalDur, observedPropTime));
        lastCommittedTime = localTime;
        lastHandledSeekSeqRef.current = seekSeqRef.current;
      }

      const rate = playbackRateRef.current || 1;
      localTime += dt * rate;
      if (rate < 0 && localTime <= 0) {
        localTime = 0;
        lastCommittedTime = 0;
        lastTickTimeRef.current = 0;
        window.dispatchEvent(new CustomEvent("openvideo:playhead", { detail: 0 }));
        onTimeChange(0);
        onPlaybackRateChange?.(1);
        onTogglePlay();
        return;
      }
      if (rate > 0 && localTime >= totalDur) {
        localTime = 0;
        lastCommittedTime = 0;
        lastTickTimeRef.current = 0;
        window.dispatchEvent(new CustomEvent("openvideo:playhead", { detail: 0 }));
        onTimeChange(0);
        onPlaybackRateChange?.(1);
        onTogglePlay();
        return;
      }
      lastTickTimeRef.current = localTime;

      // Direct 60fps canvas composite + audio sync + GPU playhead update (0 React renders, 0 layout reflows!)
      if (canvasRef.current && renderSceneRef.current) {
        renderSceneRef.current(canvasRef.current, timeline, localTime, false);
      }
      syncAudioTracksAtRef.current?.(localTime, true, rate, false);
      window.dispatchEvent(new CustomEvent("openvideo:playhead", { detail: localTime }));

      if (now - lastCommitAt >= 80) {
        lastCommitAt = now;
        lastCommittedTime = localTime;
        onTimeChange(localTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (Math.abs(localTime - lastCommittedTime) > 0.005) {
        onTimeChange(localTime);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, totalDur, timeline]);

  // Sync live Web Audio API Voice Enhance EQ + master limiter with timeline settings
  useEffect(() => {
    webAudioPreviewBus.setVoiceEnhance(Boolean(timeline?.voice_enhance));
    webAudioPreviewBus.setMasterLimiter(true);
  }, [timeline?.voice_enhance]);

  // Callback refs detach `<audio>` elements synchronously on unmount/swap (avoiding stale null refs in passive unmount effects)
  const setPrimaryAudioRef = useCallback((el: HTMLAudioElement | null) => {
    const prev = audioRef.current;
    if (prev && prev !== el) {
      prev.pause();
      webAudioPreviewBus.detachElement(prev);
    }
    audioRef.current = el;
  }, []);

  const setVoiceAudioRef = useCallback((el: HTMLAudioElement | null) => {
    const prev = voiceAudioRef.current;
    if (prev && prev !== el) {
      prev.pause();
      webAudioPreviewBus.detachElement(prev);
    }
    voiceAudioRef.current = el;
  }, []);

  // Attach `<audio>` elements to Web Audio processing bus once unlocked
  useEffect(() => {
    if (!isPlaying) return;
    webAudioPreviewBus.unlock();
    webAudioPreviewBus.attachElement(audioRef.current, "music");
    webAudioPreviewBus.attachElement(voiceAudioRef.current, "voice");
    for (const eel of extraAudioRefs.current.values()) {
      webAudioPreviewBus.attachElement(eel, "sfx");
    }
  }, [isPlaying, primaryAudioAsset?.path, voiceAudioAsset?.path, extraLanePathsSig]);

  // Cleanly stop & reset ALL audio/video tracks whenever switching projects or timelines!
  useEffect(() => {
    const resetAudioEl = (el: HTMLAudioElement | null | undefined) => {
      if (!el) return;
      primingMediaRef.current.delete(el);
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        // ignore
      }
    };
    resetAudioEl(audioRef.current);
    resetAudioEl(voiceAudioRef.current);
    for (const eel of extraAudioRefs.current.values()) {
      resetAudioEl(eel);
    }
    for (const vid of videoCacheRef.current.values()) {
      primingMediaRef.current.delete(vid);
      vid.pause();
      vid.muted = true;
    }
    pendingSeekRef.current.clear();
    playBlockedRef.current = false;
  }, [projectKey, timeline?.id]);

  // Sync soundtrack HTML5 <audio> cleanly without 60fps thrashing (also handles V1 speech ducking!)
  const activeClipNow = timeline ? findActiveClipAt(timeline, currentTime, 1) : null;
  const activeClipAsset = activeClipNow
    ? assetById(assets, activeClipNow.asset_id)
    : undefined;
  const isTrackMuted = (key: string): boolean => Boolean(timelineRef.current?.track_states?.[key]?.muted);
  const v1Muted = isTrackMuted("V1");
  const a1Muted = isTrackMuted("A1");
  const a2Muted = isTrackMuted("A2");

  const v1HasLiveSpeech = Boolean(
    !v1Muted &&
      activeClipNow &&
      activeClipAsset?.kind === "video" &&
      activeClipAsset.has_audio &&
      activeClipNow.volume > 0.05
  );

  const computeVoiceActive = (t: number): boolean => {
    if (isTrackMuted("A1") || !voiceAudio || !voiceAudioAsset) return false;
    const rel = t - voiceAudio.timeline_start;
    return rel >= 0 && rel <= voiceAudio.duration;
  };

  const computeEnvelopeGain = (
    clip: NonNullable<typeof primaryAudio>,
    t: number,
    duckFactor = 1.0
  ): number => computeClipEnvelopeGain(clip, t, masterVolRef.current, duckFactor);

  // Smooth deterministic 0.32s attack/release speech ducking ramp matching Rust export
  const computeSmoothDuckFactor = (t: number): number =>
    computeSpeechDuckFactor({
      primaryAudio,
      t,
      timeline: timelineRef.current,
      assets: assetsRef.current,
      voiceAudio,
      voiceAudioAsset,
      isA1Muted: isTrackMuted("A1"),
      isV1Muted: isTrackMuted("V1"),
      duckMultiplier: duckMultiplierRef.current,
    });

  const computeLiveAudioGain = (t: number): number => {
    if (!primaryAudio || isTrackMuted("A2")) return 0;
    const duckFactor = computeSmoothDuckFactor(t);
    return computeEnvelopeGain(primaryAudio, t, duckFactor);
  };

  const syncAudioTracksAt = (
    t: number,
    playing: boolean,
    rate: number,
    scrubbing: boolean
  ) => {
    const syncTrackEl = (
      el: HTMLAudioElement | null,
      clip: NonNullable<typeof primaryAudio> | null,
      asset: NonNullable<typeof primaryAudioAsset> | null | undefined,
      trackMuted: boolean,
      gain: number
    ) => {
      if (!el || !clip || !asset) return;
      if (primingMediaRef.current.has(el)) return;
      const relTime = t - clip.timeline_start;
      const inWindow = relTime >= 0 && relTime <= clip.duration;
      const targetT = Math.max(0, relTime + clip.source_in);
      const nextMuted = mutedRef.current || trackMuted;
      if (el.muted !== nextMuted) el.muted = nextMuted;
      const clampedGain = trackMuted ? 0 : Math.min(1, Math.max(0, gain));
      if (Math.abs(el.volume - clampedGain) > 0.005) {
        el.volume = clampedGain;
      }
      if (playing && rate > 0 && !scrubbing && inWindow) {
        const clampedRate = Math.max(0.5, Math.min(4, rate));
        if (Math.abs(el.playbackRate - clampedRate) > 0.01) {
          try {
            el.playbackRate = clampedRate;
          } catch {
            // ignore
          }
        }
        if (el.readyState >= 1 && Math.abs(el.currentTime - targetT) > 0.25 * clampedRate) {
          try {
            el.currentTime = targetT;
          } catch {
            // ignore before metadata load
          }
        }
        if (el.paused) safePlayMedia(el);
      } else {
        if (!el.paused) el.pause();
        if (el.readyState >= 1 && inWindow && Math.abs(el.currentTime - targetT) > 0.2) {
          try {
            el.currentTime = targetT;
          } catch {
            // ignore
          }
        }
      }
    };

    const curA2Muted = isTrackMuted("A2");
    const curA1Muted = isTrackMuted("A1");
    syncTrackEl(
      audioRef.current,
      primaryAudio,
      primaryAudioAsset,
      curA2Muted,
      computeLiveAudioGain(t)
    );
    syncTrackEl(
      voiceAudioRef.current,
      voiceAudio,
      voiceAudioAsset,
      curA1Muted,
      voiceAudio ? computeEnvelopeGain(voiceAudio, t, 1.0) : 0
    );
    for (const lp of extraLanePlayers) {
      const laneMuted = isTrackMuted(`A${lp.track}`);
      syncTrackEl(
        extraAudioRefs.current.get(lp.track) ?? null,
        lp.clip,
        lp.asset,
        laneMuted,
        lp.clip ? computeEnvelopeGain(lp.clip, t, 1.0) : 0
      );
    }
  };
  syncAudioTracksAtRef.current = syncAudioTracksAt;

  useEffect(() => {
    const syncTime = isPlaying ? lastTickTimeRef.current : currentTime;
    syncAudioTracksAt(syncTime, isPlaying, playbackRate, isScrubbing);

    // Pause & mute all cached <video> elements immediately when paused or scrubbing.
    // During active playback, renderSceneOnCanvas controls per-clip play/pause/mute at exact 60fps localTime
    // (avoiding the 80ms React-commit lag race that used to re-mute newly entered video clips across cuts).
    if (!isPlaying || isScrubbing) {
      for (const vid of videoCacheRef.current.values()) {
        if (primingMediaRef.current.has(vid)) continue;
        if (!vid.paused) vid.pause();
        vid.muted = true;
      }
    }
  }, [isPlaying, playbackRate, isScrubbing, currentTime, muted, masterVol, v1Muted, a1Muted, a2Muted, timeline, assets, primaryAudio, primaryAudioAsset, voiceAudio, voiceAudioAsset, extraLanePlayers, duckMultiplier]);

  const pauseAllMedia = () => {
    playBlockedRef.current = false;
    audioRef.current?.pause();
    voiceAudioRef.current?.pause();
    for (const eel of extraAudioRefs.current.values()) {
      eel.pause();
    }
    for (const vid of videoCacheRef.current.values()) {
      primingMediaRef.current.delete(vid);
      if (!vid.paused) vid.pause();
      vid.muted = true;
    }
  };

  // Synchronous playback starter invoked directly inside user gestures (Play button, Canvas click, Space, L)
  // so WKWebView / Safari / Chromium autoplay policies ALWAYS unlock audio across every timeline clip!
  const startPlaybackFromGesture = (startRate = 1) => {
    const tl = timelineRef.current;
    const curAssets = assetsRef.current;
    if (!tl) return;
    const rawDur = Math.max(0, timelineDuration(tl));
    if (rawDur <= 0) return;
    const effTotal = Math.max(rawDur, 0.1);

    webAudioPreviewBus.unlock();
    webAudioPreviewBus.attachElement(audioRef.current, "music");
    webAudioPreviewBus.attachElement(voiceAudioRef.current, "voice");
    for (const eel of extraAudioRefs.current.values()) {
      webAudioPreviewBus.attachElement(eel, "sfx");
    }

    const tPlay =
      startRate > 0 && currentTimeRef.current >= effTotal - 0.08
        ? 0
        : currentTimeRef.current;
    if (tPlay !== currentTimeRef.current) {
      currentTimeRef.current = tPlay;
      lastTickTimeRef.current = tPlay;
      onTimeChange(tPlay);
    }

    // 1. Start active `<audio>` tracks and silently prime inactive ones for future cues in this gesture
    const startOrPrimeAudio = (
      el: HTMLAudioElement | null,
      clip: AudioClip | null,
      asset: MediaAsset | undefined,
      trackMuted: boolean,
      gain: number
    ) => {
      if (!el || !clip || !asset) return;
      const inWindow =
        startRate > 0 &&
        tPlay >= clip.timeline_start &&
        tPlay <= clip.timeline_start + clip.duration;
      const target = Math.max(0, tPlay - clip.timeline_start + clip.source_in);
      if (el.readyState >= 1) {
        try {
          el.currentTime = target;
        } catch {
          // ignore
        }
      }
      if (inWindow) {
        const clampedRate = Math.max(0.5, Math.min(4, startRate));
        try {
          el.playbackRate = clampedRate;
        } catch {
          // ignore
        }
        el.muted = mutedRef.current || trackMuted;
        el.volume = trackMuted ? 0 : Math.min(1, Math.max(0, gain));
        safePlayMedia(el);
      } else {
        primeInactiveMediaElement(el, () => {
          const curT = lastTickTimeRef.current;
          return (
            isPlayingRef.current &&
            !isScrubbingRef.current &&
            (playbackRateRef.current || 1) > 0 &&
            curT >= clip.timeline_start &&
            curT <= clip.timeline_start + clip.duration
          );
        });
      }
    };

    const lanes = resolveAudioTrackLanes(tl.audio_clips ?? [], curAssets);
    const a2ClipAtStart =
      selectAudioClipForLane(lanes.a2, tPlay) ??
      (lanes.a1.length > 0 || lanes.extra.some((l) => l.clips.length > 0)
        ? null
        : tl.audio_clips[0] ?? null);
    const a2AssetAtStart = a2ClipAtStart ? assetById(curAssets, a2ClipAtStart.asset_id) : undefined;
    const a1ClipAtStart = selectAudioClipForLane(lanes.a1, tPlay);
    const a1AssetAtStart = a1ClipAtStart ? assetById(curAssets, a1ClipAtStart.asset_id) : undefined;

    startOrPrimeAudio(
      audioRef.current,
      a2ClipAtStart,
      a2AssetAtStart,
      Boolean(tl.track_states?.A2?.muted),
      a2ClipAtStart && !tl.track_states?.A2?.muted
        ? computeEnvelopeGain(a2ClipAtStart, tPlay, computeSmoothDuckFactor(tPlay))
        : 0
    );
    startOrPrimeAudio(
      voiceAudioRef.current,
      a1ClipAtStart,
      a1AssetAtStart,
      Boolean(tl.track_states?.A1?.muted),
      a1ClipAtStart && !tl.track_states?.A1?.muted
        ? computeEnvelopeGain(a1ClipAtStart, tPlay, 1.0)
        : 0
    );
    for (const lane of lanes.extra) {
      const laneClip = selectAudioClipForLane(lane.clips, tPlay);
      const laneAsset = laneClip ? assetById(curAssets, laneClip.asset_id) : undefined;
      const laneMuted = Boolean(tl.track_states?.[`A${lane.track}`]?.muted);
      startOrPrimeAudio(
        extraAudioRefs.current.get(lane.track) ?? null,
        laneClip,
        laneAsset,
        laneMuted,
        laneClip && !laneMuted ? computeEnvelopeGain(laneClip, tPlay, 1.0) : 0
      );
    }

    // 2. Start active V1 & V2..Vn `<video>` clips at `tPlay` and prime all other cached `<video>` elements
    const startedVideoSrcs = new Set<string>();
    const activeClipsAtPlay: Timeline["video_clips"] = [];
    if (!tl.track_states?.V1?.muted) {
      const v1Clip = findActiveClipAt(tl, tPlay, 1);
      if (v1Clip) activeClipsAtPlay.push(v1Clip);
    }
    for (const ovClip of findActiveOverlayClipsAt(tl, tPlay)) {
      if (ovClip.is_adjustment_layer) continue;
      if (tl.track_states?.[`V${ovClip.track}`]?.muted) continue;
      activeClipsAtPlay.push(ovClip);
    }

    for (const vc of activeClipsAtPlay) {
      const va = assetById(curAssets, vc.asset_id);
      if (!va || va.kind !== "video") continue;
      const vSrc = mediaUrl(va.proxy_path || va.path);
      if (!vSrc || startedVideoSrcs.has(vSrc)) continue;
      const vid = getOrCreateVideoEl(vSrc);
      const audioState = computeVideoClipAudioState({
        clipVolume: vc.volume,
        trackMuted: Boolean(tl.track_states?.[`V${vc.track}`]?.muted),
        globalMuted: mutedRef.current,
        masterVol: masterVolRef.current,
        isPlaying: true,
        isScrubbing: false,
        freezeFrame: vc.freeze_frame,
        reverse: vc.reverse,
        playbackRate: startRate,
      });
      if (!audioState.shouldPlay) continue;
      const localElapsed = Math.max(0, tPlay - vc.timeline_start);
      const spd = vc.speed || 1;
      const targetT =
        vc.source_in + evaluateSpeedRampSourceOffset(vc.speed_ramp, localElapsed, spd);
      const instSpeed = Math.max(
        0.25,
        Math.min(
          4.0,
          (vc.speed_ramp?.points?.length
            ? evaluateKeyframeTrack(vc.speed_ramp.points, localElapsed, spd)
            : spd) * Math.abs(startRate)
        )
      );
      if (vid.readyState >= 1) {
        const safeDur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : targetT + 1;
        const clampedT = Math.max(0, Math.min(Math.max(0, safeDur - 0.02), targetT));
        if (Math.abs(vid.currentTime - clampedT) > 0.06 || vid.ended) {
          try {
            vid.currentTime = clampedT;
          } catch {
            // ignore
          }
        }
      }
      try {
        vid.playbackRate = instSpeed;
      } catch {
        // ignore
      }
      vid.muted = audioState.muted;
      vid.volume = audioState.volume;
      safePlayMedia(vid);
      startedVideoSrcs.add(vSrc);
    }

    for (const [src, vid] of videoCacheRef.current.entries()) {
      if (startedVideoSrcs.has(src)) continue;
      if (!vid.paused) vid.pause();
      vid.muted = true;
      primeInactiveMediaElement(vid, () => {
        if (!isPlayingRef.current || isScrubbingRef.current || !timelineRef.current) return false;
        const curTl = timelineRef.current;
        const curT = lastTickTimeRef.current;
        const v1 = curTl.track_states?.V1?.muted ? null : findActiveClipAt(curTl, curT, 1);
        if (v1) {
          const a = assetById(assetsRef.current, v1.asset_id);
          if (a?.kind === "video" && mediaUrl(a.proxy_path || a.path) === src) return true;
        }
        for (const ov of findActiveOverlayClipsAt(curTl, curT)) {
          if (ov.is_adjustment_layer || curTl.track_states?.[`V${ov.track}`]?.muted) continue;
          const a = assetById(assetsRef.current, ov.asset_id);
          if (a?.kind === "video" && mediaUrl(a.proxy_path || a.path) === src) return true;
        }
        return false;
      });
    }
  };

  // Automatic autoplay-policy recovery: if any media play() was rejected before a user gesture,
  // re-unlock immediately on the very next click or keypress while playing.
  useEffect(() => {
    if (!isPlaying) return;
    const recoverAudioOnGesture = () => {
      if (!playBlockedRef.current || !isPlayingRef.current) return;
      playBlockedRef.current = false;
      startPlaybackFromGesture(playbackRateRef.current || 1);
    };
    window.addEventListener("pointerdown", recoverAudioOnGesture, { capture: true, passive: true });
    window.addEventListener("keydown", recoverAudioOnGesture, { capture: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", recoverAudioOnGesture, true);
      window.removeEventListener("keydown", recoverAudioOnGesture, true);
    };
  }, [isPlaying]);

  // Synchronous play toggle inside user gesture so browser autoplay ALWAYS unlocks sound!
  const handlePlayButtonClick = () => {
    if (trueDur <= 0 && !isPlayingRef.current) return;
    const nextPlaying = !isPlayingRef.current;
    if (nextPlaying) {
      if (playbackRateRef.current !== 1) onPlaybackRateChange?.(1);
      startPlaybackFromGesture(1);
    } else {
      pauseAllMedia();
    }
    onTogglePlay();
  };

  // Core compositor function shared by BOTH live 60fps preview AND Renderer-in-the-Loop Visual Critic capture!
  const renderSceneOnCanvas = (
    canvas: HTMLCanvasElement,
    renderTimeline: Timeline,
    renderTime: number,
    captureMode: boolean
  ) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const timeline = renderTimeline;
    const currentTime = renderTime;
    const totalDur = Math.max(timelineDuration(timeline), 0.1);
    const allowLive = !captureMode;
    const liveActiveVideoSrcs = new Set<string>();

    const cw = canvas.width;
    const ch = canvas.height;
    ctx.fillStyle = "#07090e";
    ctx.fillRect(0, 0, cw, ch);

    const clip = timeline.track_states?.V1?.muted ? null : findActiveClipAt(timeline, currentTime, 1);
    const baseLookFilter =
      timeline.color_look === "warm_golden"
        ? "sepia(0.16) saturate(1.12) contrast(1.05)"
        : timeline.color_look === "cool_cinema"
        ? "hue-rotate(-8deg) saturate(0.92) contrast(1.08)"
        : timeline.color_look === "teal_orange"
        ? "contrast(1.1) saturate(1.14)"
        : timeline.color_look === "noir_bw"
        ? "grayscale(1) contrast(1.2)"
        : "";
    const globalLutMeta =
      timeline.lut_preset && timeline.lut_preset !== "none"
        ? LUT_PRESETS[timeline.lut_preset]
        : undefined;
    const lookFilter =
      [baseLookFilter, globalLutMeta?.cssFilter ?? ""].filter(Boolean).join(" ") || "none";

    const mapBlendMode = (mode?: BlendMode): GlobalCompositeOperation => {
      switch (mode) {
        case "screen":
          return "screen";
        case "multiply":
          return "multiply";
        case "overlay":
          return "overlay";
        case "lighten":
          return "lighten";
        default:
          return "source-over";
      }
    };

    const applyChromaKeyOffscreen = (
      source: CanvasImageSource,
      sw: number,
      sh: number,
      ck: ChromaKeySpec
    ): HTMLCanvasElement | CanvasImageSource => {
      const targetW = Math.min(480, Math.max(64, Math.round(sw)));
      const targetH = Math.max(64, Math.round((targetW * sh) / Math.max(1, sw)));
      let scratch = chromaScratchRef.current;
      if (!scratch) {
        scratch = document.createElement("canvas");
        chromaScratchRef.current = scratch;
      }
      if (scratch.width !== targetW || scratch.height !== targetH) {
        scratch.width = targetW;
        scratch.height = targetH;
      }
      const sctx = scratch.getContext("2d", { willReadFrequently: true });
      if (!sctx) return source;
      sctx.clearRect(0, 0, targetW, targetH);
      sctx.drawImage(source, 0, 0, targetW, targetH);
      const hex = (ck.color_hex || "#00b140").replace("#", "");
      const kr = parseInt(hex.slice(0, 2), 16) || 0;
      const kg = parseInt(hex.slice(2, 4), 16) || 177;
      const kb = parseInt(hex.slice(4, 6), 16) || 64;
      const simDist = Math.max(0.02, ck.similarity || 0.22) * 442;
      const blendDist = Math.max(0.01, ck.blend || 0.08) * 442;
      try {
        const imgData = sctx.getImageData(0, 0, targetW, targetH);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const dr = d[i]! - kr;
          const dg = d[i + 1]! - kg;
          const db = d[i + 2]! - kb;
          const dist = Math.sqrt(dr * dr + dg * dg + db * db);
          if (dist < simDist) {
            d[i + 3] = 0;
          } else if (dist < simDist + blendDist) {
            const frac = (dist - simDist) / blendDist;
            d[i + 3] = Math.round(d[i + 3]! * frac);
          }
        }
        sctx.putImageData(imgData, 0, 0);
        return scratch;
      } catch {
        return source;
      }
    };

    // Helper: draw any VideoClip frame with Ken Burns, orientation/pillarbox blurred backdrop, and per-clip color grade!
    const drawClipVisual = (
      targetClip: NonNullable<typeof clip>,
      atTime: number,
      allowLiveVideoControl: boolean
    ) => {
      const asset = assetById(assets, targetClip.asset_id);
      let drawSource: CanvasImageSource | null = null;
      let natW = 0;
      let natH = 0;
      let bakedCrop: BakedCropBox | null = null;

      if (asset?.kind === "video") {
        const vSrc = mediaUrl(asset.proxy_path || asset.path);
        const vid = vSrc ? videoCacheRef.current.get(vSrc) : undefined;
        if (vid) {
          if (allowLiveVideoControl && allowLive) {
            liveActiveVideoSrcs.add(vSrc);
          }
          if (allowLiveVideoControl && allowLive && vid.readyState >= 1) {
            const livePlaying = isPlayingRef.current;
            const liveScrubbing = isScrubbingRef.current;
            const localElapsed = Math.max(0, atTime - targetClip.timeline_start);
            const speed = targetClip.speed || 1;
            const rampedOffset = evaluateSpeedRampSourceOffset(
              targetClip.speed_ramp,
              localElapsed,
              speed
            );
            const targetT = targetClip.freeze_frame
              ? targetClip.source_in
              : targetClip.reverse
              ? Math.max(0, targetClip.source_in + (targetClip.duration - localElapsed) * speed)
              : targetClip.source_in + rampedOffset;
            const shuttleRate = playbackRateRef.current || 1;
            const isReverseShuttle = livePlaying && shuttleRate < 0;
            const liveInstSpeed = Math.max(
              0.25,
              Math.min(
                4.0,
                (targetClip.speed_ramp?.points?.length
                  ? evaluateKeyframeTrack(targetClip.speed_ramp.points, localElapsed, speed)
                  : speed) * Math.abs(shuttleRate)
              )
            );
            const audioState = computeVideoClipAudioState({
              clipVolume: targetClip.volume,
              trackMuted: Boolean(timeline.track_states?.[`V${targetClip.track}`]?.muted),
              globalMuted: mutedRef.current,
              masterVol: masterVolRef.current,
              isPlaying: livePlaying,
              isScrubbing: liveScrubbing,
              freezeFrame: targetClip.freeze_frame,
              reverse: targetClip.reverse,
              playbackRate: shuttleRate,
            });
            // Frame-accurate (~1 frame) seek when paused/scrubbing; gentle tolerance during smooth playback
            const seekTol = !livePlaying || liveScrubbing
              ? 0.03
              : targetClip.reverse || targetClip.freeze_frame || isReverseShuttle
              ? 0.08
              : 0.28 * Math.max(1, Math.abs(shuttleRate));
            scheduleVideoSeek(vSrc, vid, targetT, seekTol);
            if (!audioState.shouldPlay) {
              if (!vid.paused) vid.pause();
              vid.muted = true;
            } else {
              if (Math.abs(vid.playbackRate - liveInstSpeed) > 0.08) {
                try {
                  vid.playbackRate = liveInstSpeed;
                } catch {
                  // ignore
                }
              }
              vid.muted = audioState.muted;
              vid.volume = audioState.volume;
              if (vid.paused) {
                safePlayMedia(vid);
              }
            }
          }

          const hasLiveFrame = vid.readyState >= 2 && vid.videoWidth > 0 && !vid.seeking;
          // For outgoing transition clips sharing the same video element, prefer that clip's own frozen frame!
          if (!allowLiveVideoControl) {
            const clipBuf = clipSnapshotCacheRef.current.get(targetClip.id);
            if (clipBuf && clipBuf.width > 0) {
              drawSource = clipBuf;
              natW = clipBuf.width;
              natH = clipBuf.height;
              bakedCrop = cropCacheRef.current.get(vSrc) ?? null;
            }
          }

          if (!drawSource && hasLiveFrame) {
            if (!cropCacheRef.current.has(vSrc)) {
              cropCacheRef.current.set(vSrc, detectVideoPillarbox(vid));
            }
            bakedCrop = cropCacheRef.current.get(vSrc) ?? null;
            drawSource = vid;
            natW = vid.videoWidth;
            natH = vid.videoHeight;
            // Keep per-video & per-clip fallback caches fresh (throttled during smooth playback to avoid 60Hz full-frame GPU blits;
            // capture immediately near clip tail so outgoing crossfades always hold an exact fresh frame!)
            if (allowLiveVideoControl && allowLive) {
              const nearClipEnd =
                targetClip.timeline_start + targetClip.duration - currentTime <= 0.6;
              const throttleMs = isPlaying && !nearClipEnd ? 220 : 0;
              snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid, throttleMs);
              snapshotVideoToCanvas(clipSnapshotCacheRef.current, targetClip.id, vid, throttleMs);
            }
          } else if (!drawSource) {
            // While hardware decoder is mid-seek (readyState < 2 or vid.seeking), hold the IMMEDIATELY PRIOR decoded frame!
            const cachedBuf = lastFrameCacheRef.current.get(vSrc);
            if (cachedBuf && cachedBuf.width > 0) {
              drawSource = cachedBuf;
              natW = cachedBuf.width;
              natH = cachedBuf.height;
              bakedCrop = cropCacheRef.current.get(vSrc) ?? null;
            }
          }
        }
      }

      // Live 60fps Programmable 3D WebGL2 Scene Clip (e.g. Travel Globe 3D)
      if (
        asset &&
        asset.kind === "scene_3d" &&
        asset.scene_config &&
        (asset.scene_config as Record<string, unknown>).template === "travel_globe_3d"
      ) {
        const cfg = asset.scene_config as unknown as TravelGlobeSceneConfig;
        if (!globeRendererRef.current) {
          if (!globeLoadingRef.current) {
            globeLoadingRef.current = true;
            void import("../scene3d/TravelGlobeRenderer")
              .then(({ TravelGlobeRenderer }) => {
                if (!isMountedRef.current) return;
                const r = new TravelGlobeRenderer(cw, ch, "/textures/earth");
                if (!isMountedRef.current) {
                  r.dispose();
                  return;
                }
                globeRendererRef.current = r;
                return r.waitUntilReady();
              })
              .then(() => {
                if (isMountedRef.current) setImgLoadTick((k) => k + 1);
              })
              .catch(() => {
                globeLoadingRef.current = false;
              });
          }
          ctx.fillStyle = "#080b12";
          ctx.fillRect(0, 0, cw, ch);
          ctx.fillStyle = "#9aa7c0";
          ctx.font = "600 16px -apple-system, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("Loading 3D scene…", cw / 2, ch / 2);
          return;
        }
        globeRendererRef.current.resize(cw, ch);
        const sig = `${asset.id}:${cfg.style}:${cfg.legs.length}:${cfg.durationSec}`;
        if (globeConfigSigRef.current !== sig) {
          globeRendererRef.current.setConfig(cfg);
          globeConfigSigRef.current = sig;
        }
        const localTime = Math.max(
          0,
          (atTime - targetClip.timeline_start) * (targetClip.speed || 1) +
            (targetClip.source_in || 0)
        );
        globeRendererRef.current.renderAt(localTime, ctx);
        return;
      }

      if (!drawSource && asset) {
        const targetPath =
          asset.kind === "video"
            ? asset.thumb_path
            : asset.proxy_path || asset.thumb_path;
        const src = targetPath ? mediaUrl(targetPath) : "";
        const img = src ? imgCacheRef.current.get(src) : undefined;
        if (img && img.complete && img.naturalWidth > 0) {
          drawSource = img;
          natW = img.naturalWidth;
          natH = img.naturalHeight;
        }
      }

      if (drawSource && natW > 0 && natH > 0) {
        const cropL = Math.min(0.45, Math.max(0, targetClip.crop?.left ?? 0));
        const cropR = Math.min(0.45, Math.max(0, targetClip.crop?.right ?? 0));
        const cropT = Math.min(0.45, Math.max(0, targetClip.crop?.top ?? 0));
        const cropB = Math.min(0.45, Math.max(0, targetClip.crop?.bottom ?? 0));
        const baseSrcX = bakedCrop ? bakedCrop.sx : 0;
        const baseSrcW = bakedCrop ? bakedCrop.sw : natW;
        const srcX = baseSrcX + baseSrcW * cropL;
        const srcY = natH * cropT;
        const srcW = Math.max(8, baseSrcW * (1 - cropL - cropR));
        const srcH = Math.max(8, natH * (1 - cropT - cropB));

        const rawProgress = Math.min(
          1,
          Math.max(
            0,
            (atTime - targetClip.timeline_start) / Math.max(0.05, targetClip.duration)
          )
        );
        const localT = Math.max(0, atTime - targetClip.timeline_start);
        const p =
          targetClip.motion.easing === "linear"
            ? rawProgress
            : targetClip.motion.easing === "ease_out"
            ? 1 - Math.pow(1 - rawProgress, 2)
            : 0.5 - 0.5 * Math.cos(Math.PI * rawProgress);

        const punchBoost = targetClip.zoom_punch
          ? 0.16 * Math.sin(Math.PI * Math.min(1, localT / 0.28))
          : 0;
        const shakeAmp = (targetClip.camera_shake ?? 0) > 0.02 ? (targetClip.camera_shake ?? 0) * 18 : 0;
        const shakeHeadroom = shakeAmp > 0 ? 1.07 : 1.0;
        const shakeDx = shakeAmp > 0 ? shakeAmp * Math.sin(44 * localT) * Math.exp(-2.6 * localT) : 0;
        const shakeDy = shakeAmp > 0 ? shakeAmp * 0.8 * Math.cos(39 * localT) * Math.exp(-2.6 * localT) : 0;

        const baseScale =
          targetClip.motion.start_scale +
          (targetClip.motion.end_scale - targetClip.motion.start_scale) * p;
        const kfScale = evaluateKeyframeTrack(targetClip.keyframes?.scale, localT, baseScale);
        const scale = (kfScale + punchBoost) * shakeHeadroom;
        const baseFx =
          targetClip.motion.start_x + (targetClip.motion.end_x - targetClip.motion.start_x) * p;
        const baseFy =
          targetClip.motion.start_y + (targetClip.motion.end_y - targetClip.motion.start_y) * p;
        const fx = evaluateKeyframeTrack(targetClip.keyframes?.x, localT, baseFx);
        const fy = evaluateKeyframeTrack(targetClip.keyframes?.y, localT, baseFy);
        const rotDeg = evaluateKeyframeTrack(
          targetClip.keyframes?.rotation_deg,
          localT,
          targetClip.rotation_deg ?? 0
        );
        const effOpacity = Math.max(
          0,
          Math.min(1, evaluateKeyframeTrack(targetClip.keyframes?.opacity, localT, targetClip.opacity ?? 1))
        );
        const effBlurVal = evaluateKeyframeTrack(
          targetClip.keyframes?.blur,
          localT,
          targetClip.blur ?? 0
        );

        const clipGradeCss = colorGradeToCssFilter(targetClip.color, targetClip.color?.lut_preset);
        const blurPx = effBlurVal > 0.02 ? Math.round(effBlurVal * 14) : 0;
        const filterParts: string[] = [];
        if (lookFilter !== "none") filterParts.push(lookFilter);
        if (clipGradeCss) filterParts.push(clipGradeCss);
        if (blurPx > 0) filterParts.push(`blur(${blurPx}px)`);
        const combinedFilter = filterParts.length > 0 ? filterParts.join(" ") : "none";

        const canvasRatio = cw / ch;
        const imgRatio = srcW / srcH;
        const mismatch =
          Boolean(bakedCrop) ||
          (canvasRatio > 1.1 && imgRatio < 0.9) ||
          (canvasRatio < 0.9 && imgRatio > 1.1);

        ctx.save();
        ctx.globalAlpha *= effOpacity;
        if (shakeDx !== 0 || shakeDy !== 0) {
          ctx.translate(shakeDx, shakeDy);
        }
        if (Math.abs(rotDeg) > 0.1) {
          ctx.translate(cw / 2, ch / 2);
          ctx.rotate((rotDeg * Math.PI) / 180);
          ctx.translate(-cw / 2, -ch / 2);
        }
        if (targetClip.flip_h) {
          ctx.translate(cw, 0);
          ctx.scale(-1, 1);
        }
        if (mismatch) {
          // Fast downsampled blurred backdrop (64×36 scratch canvas -> 225× fewer pixels than 960×540 blur(24px)!)
          let blurScratch = blurBackdropScratchRef.current;
          if (!blurScratch) {
            blurScratch = document.createElement("canvas");
            blurScratch.width = 64;
            blurScratch.height = 36;
            blurBackdropScratchRef.current = blurScratch;
          }
          const bctx = blurScratch.getContext("2d");
          if (bctx) {
            const bw = blurScratch.width;
            const bh = blurScratch.height;
            const bgScale = Math.max(bw / srcW, bh / srcH);
            const bgW = srcW * bgScale;
            const bgH = srcH * bgScale;
            bctx.save();
            bctx.filter = "blur(2px) brightness(0.65)";
            bctx.drawImage(
              drawSource,
              srcX,
              srcY,
              srcW,
              srcH,
              (bw - bgW) / 2,
              (bh - bgH) / 2,
              bgW,
              bgH
            );
            bctx.restore();
            ctx.filter = "none";
            ctx.drawImage(blurScratch, 0, 0, cw, ch);
          }
          ctx.filter = combinedFilter;

          const fitScale = Math.min(cw / srcW, ch / srcH);
          const boxW = srcW * fitScale;
          const boxH = srcH * fitScale;
          const boxX = (cw - boxW) / 2;
          const boxY = (ch - boxH) / 2;
          ctx.beginPath();
          ctx.rect(boxX, boxY, boxW, boxH);
          ctx.clip();
          const drawW = boxW * scale;
          const drawH = boxH * scale;
          const dx = boxX - (drawW - boxW) * fx;
          const dy = boxY - (drawH - boxH) * fy;
          ctx.drawImage(drawSource, srcX, srcY, srcW, srcH, dx, dy, drawW, drawH);
        } else {
          ctx.filter = combinedFilter;
          const coverScale = Math.max(cw / srcW, ch / srcH) * scale;
          const drawW = srcW * coverScale;
          const drawH = srcH * coverScale;
          const dx = -(drawW - cw) * fx;
          const dy = -(drawH - ch) * fy;
          ctx.drawImage(drawSource, srcX, srcY, srcW, srcH, dx, dy, drawW, drawH);
        }
        // Per-clip RGB Chromatic Glitch Split (matches FFmpeg rgbashift)
        if ((targetClip.rgb_glitch ?? 0) > 0.02) {
          const shift = Math.round((targetClip.rgb_glitch ?? 0) * 11);
          const coverScale = Math.max(cw / srcW, ch / srcH) * scale;
          const dw = srcW * coverScale;
          const dh = srcH * coverScale;
          const dx = -(dw - cw) * fx;
          const dy = -(dh - ch) * fy;
          ctx.globalCompositeOperation = "screen";
          ctx.globalAlpha = 0.28 * effOpacity;
          ctx.filter = "sepia(1) hue-rotate(-50deg) saturate(4)";
          ctx.drawImage(drawSource, srcX, srcY, srcW, srcH, dx - shift, dy, dw, dh);
          ctx.filter = "sepia(1) hue-rotate(155deg) saturate(4)";
          ctx.drawImage(drawSource, srcX, srcY, srcW, srcH, dx + shift, dy, dw, dh);
          ctx.globalCompositeOperation = "source-over";
          ctx.globalAlpha = 1;
        }
        // White-balance / LUT soft-light color wash (matches FFmpeg colorbalance=rm:gm:bm)
        const tintWash = colorGradeToTintOverlay(targetClip.color, targetClip.color?.lut_preset);
        if (tintWash) {
          ctx.save();
          ctx.globalCompositeOperation = "soft-light";
          ctx.filter = "none";
          ctx.fillStyle = tintWash;
          ctx.fillRect(0, 0, cw, ch);
          ctx.restore();
        }
        // Per-clip Warm 35mm Anamorphic Light Leak Sweep
        if (targetClip.light_leak) {
          const sweepX = cw * (0.15 + 0.7 * Math.min(1, localT / Math.max(1.2, targetClip.duration)));
          const leakGrad = ctx.createRadialGradient(sweepX, ch * 0.22, 10, sweepX, ch * 0.22, cw * 0.55);
          leakGrad.addColorStop(0, "rgba(255, 168, 72, 0.34)");
          leakGrad.addColorStop(0.5, "rgba(255, 110, 56, 0.14)");
          leakGrad.addColorStop(1, "rgba(255, 80, 40, 0)");
          ctx.globalCompositeOperation = "screen";
          ctx.filter = "none";
          ctx.fillStyle = leakGrad;
          ctx.fillRect(0, 0, cw, ch);
          ctx.globalCompositeOperation = "source-over";
        }
        ctx.restore();
      } else if (asset) {
        const primaryUrl = mediaUrl(asset.proxy_path || asset.path);
        const thumbUrl = mediaUrl(asset.thumb_path);
        const errState =
          (primaryUrl && mediaErrorRef.current.get(primaryUrl)) ||
          (thumbUrl && mediaErrorRef.current.get(thumbUrl)) ||
          null;
        ctx.fillStyle = "#181f2e";
        ctx.fillRect(0, 0, cw, ch);
        ctx.fillStyle = errState?.failed ? "#f59e0b" : "#9aa7c0";
        ctx.font = "600 18px system-ui";
        ctx.textAlign = "center";
        const statusText = errState?.failed
          ? errState.attempts <= 4
            ? `Unable to load ${asset.filename} — retrying...`
            : `Media unavailable: ${asset.filename}`
          : `Loading ${asset.filename}...`;
        ctx.fillText(statusText, cw / 2, ch / 2);
      }
    };

    if (clip) {
      const v1Sorted = timeline.video_clips
        .filter((c) => c.track === 1)
        .sort((a, b) => a.timeline_start - b.timeline_start);
      const clipIdx = v1Sorted.findIndex((c) => c.id === clip.id);
      const prevClip = clipIdx > 0 ? v1Sorted[clipIdx - 1]! : null;
      const elapsedInClip = currentTime - clip.timeline_start;
      const minTrans = clip.transition_in === "whip_pan" ? 0.16 : 0.22;
      const defaultTrans = clip.transition_in === "whip_pan" ? 0.24 : 0.36;
      const transDur = clip.transition_in !== "cut" ? Math.max(minTrans, clip.transition_sec || defaultTrans) : 0;

      if (prevClip && transDur > 0 && elapsedInClip >= 0 && elapsedInClip < transDur) {
        const rawTp = Math.min(1, Math.max(0, elapsedInClip / transDur));
        // Cubic S-curve ease-in-out matching FFmpeg custom xfade expressions
        const tp = rawTp < 0.5 ? 4 * rawTp * rawTp * rawTp : 1 - Math.pow(-2 * rawTp + 2, 3) / 2;
        const prevEndTime = prevClip.timeline_start + prevClip.duration - 0.02;

        if (clip.transition_in === "dip_black") {
          if (rawTp < 0.5) {
            ctx.save();
            ctx.globalAlpha = 1 - rawTp * 2;
            drawClipVisual(prevClip, prevEndTime, false);
            ctx.restore();
          } else {
            ctx.save();
            ctx.globalAlpha = (rawTp - 0.5) * 2;
            drawClipVisual(clip, currentTime, true);
            ctx.restore();
          }
        } else if (clip.transition_in === "slide_left") {
          ctx.save();
          ctx.translate(-tp * cw, 0);
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.restore();
          ctx.save();
          ctx.translate((1 - tp) * cw, 0);
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "slide_right") {
          ctx.save();
          ctx.translate(tp * cw, 0);
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.restore();
          ctx.save();
          ctx.translate(-(1 - tp) * cw, 0);
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "slide_up") {
          ctx.save();
          ctx.translate(0, -tp * ch);
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.restore();
          ctx.save();
          ctx.translate(0, (1 - tp) * ch);
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "slide_down") {
          ctx.save();
          ctx.translate(0, tp * ch);
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.restore();
          ctx.save();
          ctx.translate(0, -(1 - tp) * ch);
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "whip_pan") {
          // Snappy motion-blurred directional whip pan matching FFmpeg smoothleft
          const whipT = rawTp < 0.5 ? 4 * rawTp * rawTp * rawTp : 1 - Math.pow(-2 * rawTp + 2, 3) / 2;
          const blurPx = Math.round(Math.sin(Math.PI * rawTp) * 14);
          ctx.save();
          if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
          ctx.translate(-whipT * cw, 0);
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.restore();
          ctx.save();
          if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
          ctx.translate((1 - whipT) * cw, 0);
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "blur_dissolve") {
          // Smooth optical blur dissolve matching FFmpeg xfade=transition=hblur
          const blurPx = Math.round(Math.sin(Math.PI * rawTp) * 10);
          ctx.save();
          if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.globalAlpha = tp;
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "wipe_right") {
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, cw * tp, ch);
          ctx.clip();
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "flash_white") {
          if (rawTp < 0.5) {
            drawClipVisual(prevClip, prevEndTime, false);
            ctx.fillStyle = `rgba(255,255,255,${(rawTp * 2).toFixed(3)})`;
            ctx.fillRect(0, 0, cw, ch);
          } else {
            drawClipVisual(clip, currentTime, true);
            ctx.fillStyle = `rgba(255,255,255,${((1 - rawTp) * 2).toFixed(3)})`;
            ctx.fillRect(0, 0, cw, ch);
          }
        } else if (clip.transition_in === "circle_open") {
          drawClipVisual(prevClip, prevEndTime, false);
          const maxR = Math.hypot(cw / 2, ch / 2);
          ctx.save();
          ctx.beginPath();
          ctx.arc(cw / 2, ch / 2, maxR * tp, 0, Math.PI * 2);
          ctx.clip();
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "radial") {
          drawClipVisual(prevClip, prevEndTime, false);
          const maxR = Math.hypot(cw, ch);
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(cw / 2, ch / 2);
          ctx.arc(cw / 2, ch / 2, maxR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * tp);
          ctx.closePath();
          ctx.clip();
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "zoom_in") {
          // Dual-clip optical zoom punch matching FFmpeg custom zoom_in xfade
          const outScale = 1.0 + 0.22 * tp;
          const inScale = 0.86 + 0.14 * tp;
          ctx.save();
          ctx.translate(cw / 2, ch / 2);
          ctx.scale(outScale, outScale);
          ctx.translate(-cw / 2, -ch / 2);
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.restore();
          ctx.save();
          ctx.globalAlpha = tp;
          ctx.translate(cw / 2, ch / 2);
          ctx.scale(inScale, inScale);
          ctx.translate(-cw / 2, -ch / 2);
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        } else if (clip.transition_in === "pixelize") {
          // Matches Rust FFmpeg xfade=transition=pixelize: smoothly pixelate blocks peaking at midpoint
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.save();
          ctx.globalAlpha = tp;
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
          const blockPeak = Math.sin(Math.PI * rawTp);
          const blockSize = Math.max(1, Math.round(1 + blockPeak * Math.max(18, cw / 32)));
          if (blockSize > 1) {
            const sw = Math.max(4, Math.round(cw / blockSize));
            const sh = Math.max(4, Math.round(ch / blockSize));
            let small = pixelizeScratchRef.current;
            if (!small) {
              small = document.createElement("canvas");
              pixelizeScratchRef.current = small;
            }
            if (small.width !== sw || small.height !== sh) {
              small.width = sw;
              small.height = sh;
            }
            const pctx = small.getContext("2d");
            if (pctx) {
              pctx.imageSmoothingEnabled = true;
              pctx.clearRect(0, 0, sw, sh);
              pctx.drawImage(canvas, 0, 0, cw, ch, 0, 0, sw, sh);
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.clearRect(0, 0, cw, ch);
              ctx.drawImage(small, 0, 0, sw, sh, 0, 0, cw, ch);
              ctx.restore();
            }
          }
        } else {
          // crossfade
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.save();
          ctx.globalAlpha = tp;
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
        }
      } else {
        drawClipVisual(clip, currentTime, true);
      }
    }
    // Empty timeline state is rendered by the interactive React onboarding overlay below!

    // Optional V2..Vn B-Roll / PiP / Split-Screen / Chroma Key / Masked / Blended Layers + Adjustment Layers!
    const activeUpperClips = findActiveOverlayClipsAt(timeline, currentTime);
    let pipHitFound = false;
    for (const v2Clip of activeUpperClips) {
      const localT = Math.max(0, currentTime - v2Clip.timeline_start);
      const effOp = Math.max(
        0,
        Math.min(1, evaluateKeyframeTrack(v2Clip.keyframes?.opacity, localT, v2Clip.opacity ?? 1))
      );

      // Adjustment Layer: applies color grade / LUT / blur / light leak over everything drawn below!
      if (v2Clip.is_adjustment_layer) {
        const adjCss = colorGradeToCssFilter(v2Clip.color, v2Clip.color?.lut_preset);
        const adjBlurVal = evaluateKeyframeTrack(v2Clip.keyframes?.blur, localT, v2Clip.blur ?? 0);
        const adjBlurPx = adjBlurVal > 0.02 ? Math.round(adjBlurVal * 14) : 0;
        const adjFilter = [adjCss, adjBlurPx > 0 ? `blur(${adjBlurPx}px)` : ""]
          .filter(Boolean)
          .join(" ");
        if (adjFilter) {
          let scratch = adjScratchRef.current;
          if (!scratch) {
            scratch = document.createElement("canvas");
            adjScratchRef.current = scratch;
          }
          if (scratch.width !== cw || scratch.height !== ch) {
            scratch.width = cw;
            scratch.height = ch;
          }
          const sctx = scratch.getContext("2d");
          if (sctx) {
            sctx.clearRect(0, 0, cw, ch);
            sctx.drawImage(canvas, 0, 0);
            ctx.save();
            ctx.globalAlpha = effOp;
            ctx.filter = adjFilter;
            ctx.drawImage(scratch, 0, 0);
            ctx.restore();
          }
        }
        if (v2Clip.light_leak) {
          const sweepX = cw * (0.15 + 0.7 * Math.min(1, localT / Math.max(1.2, v2Clip.duration)));
          const leakGrad = ctx.createRadialGradient(sweepX, ch * 0.22, 10, sweepX, ch * 0.22, cw * 0.55);
          leakGrad.addColorStop(0, "rgba(255, 168, 72, 0.34)");
          leakGrad.addColorStop(0.5, "rgba(255, 110, 56, 0.14)");
          leakGrad.addColorStop(1, "rgba(255, 80, 40, 0)");
          ctx.save();
          ctx.globalCompositeOperation = "screen";
          ctx.globalAlpha = effOp;
          ctx.fillStyle = leakGrad;
          ctx.fillRect(0, 0, cw, ch);
          ctx.restore();
        }
        continue;
      }

      const v2Asset = assetById(assets, v2Clip.asset_id);
      let v2Source: CanvasImageSource | null = null;
      let v2W = 0;
      let v2H = 0;
      if (v2Asset?.kind === "video") {
        const vSrc = mediaUrl(v2Asset.proxy_path || v2Asset.path);
        const vid = vSrc ? videoCacheRef.current.get(vSrc) : undefined;
        if (vid) {
          const v1Asset = clip ? assetById(assets, clip.asset_id) : undefined;
          const v1Src = v1Asset?.kind === "video" ? mediaUrl(v1Asset.proxy_path || v1Asset.path) : "";
          const v2TrackMuted = Boolean(timeline.track_states?.[`V${v2Clip.track}`]?.muted);
          if (allowLive && vSrc !== v1Src && !v2TrackMuted) {
            liveActiveVideoSrcs.add(vSrc);
          }
          if (allowLive && vSrc !== v1Src && vid.readyState >= 1) {
            const livePlaying = isPlayingRef.current;
            const liveScrubbing = isScrubbingRef.current;
            const v2Spd = v2Clip.speed || 1;
            const v2RampedOffset = evaluateSpeedRampSourceOffset(v2Clip.speed_ramp, localT, v2Spd);
            const v2Target = v2Clip.freeze_frame
              ? v2Clip.source_in
              : v2Clip.reverse
              ? Math.max(0, v2Clip.source_in + (v2Clip.duration - localT) * v2Spd)
              : v2Clip.source_in + v2RampedOffset;
            const shuttleRate = playbackRateRef.current || 1;
            const isReverseShuttle = livePlaying && shuttleRate < 0;
            const v2AudioState = computeVideoClipAudioState({
              clipVolume: v2Clip.volume,
              trackMuted: v2TrackMuted,
              globalMuted: mutedRef.current,
              masterVol: masterVolRef.current,
              isPlaying: livePlaying,
              isScrubbing: liveScrubbing,
              freezeFrame: v2Clip.freeze_frame,
              reverse: v2Clip.reverse,
              playbackRate: shuttleRate,
            });
            scheduleVideoSeek(
              vSrc,
              vid,
              v2Target,
              !livePlaying || liveScrubbing ? 0.04 : isReverseShuttle ? 0.08 : 0.28 * Math.max(1, Math.abs(shuttleRate))
            );
            if (!v2AudioState.shouldPlay || v2TrackMuted) {
              if (!vid.paused) vid.pause();
              vid.muted = true;
            } else {
              const v2InstSpeed = Math.max(
                0.25,
                Math.min(
                  4.0,
                  (v2Clip.speed_ramp?.points?.length
                    ? evaluateKeyframeTrack(v2Clip.speed_ramp.points, localT, v2Spd)
                    : v2Spd) * Math.abs(shuttleRate)
                )
              );
              if (Math.abs(vid.playbackRate - v2InstSpeed) > 0.08) {
                try {
                  vid.playbackRate = v2InstSpeed;
                } catch {
                  // ignore
                }
              }
              vid.muted = v2AudioState.muted;
              vid.volume = v2AudioState.volume;
              if (vid.paused) safePlayMedia(vid);
            }
          }
          if (vid.readyState >= 2 && vid.videoWidth > 0 && !vid.seeking) {
            v2Source = vid;
            v2W = vid.videoWidth;
            v2H = vid.videoHeight;
          } else {
            const cachedBuf = lastFrameCacheRef.current.get(vSrc);
            if (cachedBuf && cachedBuf.width > 0) {
              v2Source = cachedBuf;
              v2W = cachedBuf.width;
              v2H = cachedBuf.height;
            }
          }
        }
      }
      if (!v2Source && v2Asset) {
        const targetPath =
          v2Asset.kind === "video"
            ? v2Asset.thumb_path
            : v2Asset.proxy_path || v2Asset.thumb_path;
        const img = targetPath ? imgCacheRef.current.get(mediaUrl(targetPath)) : undefined;
        if (img && img.complete && img.naturalWidth > 0) {
          v2Source = img;
          v2W = img.naturalWidth;
          v2H = img.naturalHeight;
        }
      }
      if (v2Source && v2W > 0 && v2H > 0) {
        if (v2Clip.chroma_key?.enabled) {
          v2Source = applyChromaKeyOffscreen(v2Source, v2W, v2H, v2Clip.chroma_key);
          if (v2Source instanceof HTMLCanvasElement) {
            v2W = v2Source.width;
            v2H = v2Source.height;
          }
        }
        const v2RotDeg = evaluateKeyframeTrack(
          v2Clip.keyframes?.rotation_deg,
          localT,
          v2Clip.rotation_deg ?? 0
        );
        const v2GradeCss = colorGradeToCssFilter(v2Clip.color, v2Clip.color?.lut_preset);
        const v2BlurVal = evaluateKeyframeTrack(v2Clip.keyframes?.blur, localT, v2Clip.blur ?? 0);
        const v2Filter =
          [lookFilter !== "none" ? lookFilter : "", v2GradeCss, v2BlurVal > 0.02 ? `blur(${Math.round(v2BlurVal * 14)}px)` : ""]
            .filter(Boolean)
            .join(" ") || "none";
        const layout = v2Clip.layout ?? "full";
        const maskShape = v2Clip.mask?.shape ?? "none";

        const applyMaskPath = (x: number, y: number, rw: number, rh: number, defaultRadius = 0) => {
          ctx.beginPath();
          if (maskShape === "circle") {
            const rad = Math.min(rw, rh) / 2;
            ctx.arc(x + rw / 2, y + rh / 2, rad, 0, Math.PI * 2);
          } else if (maskShape === "rounded_rect") {
            ctx.roundRect(x, y, rw, rh, v2Clip.mask?.radius ?? 28);
          } else if (defaultRadius > 0) {
            ctx.roundRect(x, y, rw, rh, defaultRadius);
          } else {
            ctx.rect(x, y, rw, rh);
          }
        };

        const drawSplitFeatheredInto = (
          x: number,
          y: number,
          rw: number,
          rh: number,
          defaultRadius = 0,
          withShadow = false
        ): boolean => {
          const mw = Math.max(1, Math.round(rw));
          const mh = Math.max(1, Math.round(rh));
          let mScratch = maskScratchRef.current;
          if (!mScratch) {
            mScratch = document.createElement("canvas");
            maskScratchRef.current = mScratch;
          }
          if (mScratch.width !== mw || mScratch.height !== mh) {
            mScratch.width = mw;
            mScratch.height = mh;
          }
          const mctx = mScratch.getContext("2d");
          if (!mctx) return false;
          mctx.save();
          mctx.clearRect(0, 0, mw, mh);
          if (defaultRadius > 0) {
            mctx.beginPath();
            mctx.roundRect(0, 0, mw, mh, defaultRadius);
            mctx.clip();
          }
          if (v2Clip.flip_h) {
            mctx.translate(mw, 0);
            mctx.scale(-1, 1);
          }
          mctx.filter = v2Filter;
          const sc = Math.max(mw / v2W, mh / v2H);
          const dw = v2W * sc;
          const dh = v2H * sc;
          mctx.drawImage(v2Source!, (mw - dw) / 2, (mh - dh) / 2, dw, dh);
          mctx.restore();

          // Soft feathered edge wipe matching Rust geq: alpha * clip(1 - (X/W - 0.5) * 4, 0, 1)
          const featherSpan = Math.max(0.05, Math.min(0.5, v2Clip.mask?.feather ?? 0.25));
          const fadeEnd = Math.min(1, 0.5 + featherSpan);
          mctx.save();
          mctx.globalCompositeOperation = "destination-in";
          const grad = mctx.createLinearGradient(0, 0, mw, 0);
          grad.addColorStop(0, "rgba(0,0,0,1)");
          grad.addColorStop(0.5, "rgba(0,0,0,1)");
          grad.addColorStop(fadeEnd, "rgba(0,0,0,0)");
          grad.addColorStop(1, "rgba(0,0,0,0)");
          mctx.fillStyle = grad;
          mctx.fillRect(0, 0, mw, mh);
          mctx.restore();

          ctx.save();
          ctx.globalAlpha = effOp;
          ctx.globalCompositeOperation = mapBlendMode(v2Clip.blend_mode);
          if (Math.abs(v2RotDeg) > 0.1) {
            ctx.translate(x + rw / 2, y + rh / 2);
            ctx.rotate((v2RotDeg * Math.PI) / 180);
            ctx.translate(-(x + rw / 2), -(y + rh / 2));
          }
          if (withShadow) {
            ctx.shadowColor = "rgba(0,0,0,0.45)";
            ctx.shadowBlur = 14;
          }
          ctx.drawImage(mScratch, 0, 0, mw, mh, x, y, rw, rh);
          ctx.restore();
          return true;
        };

        const drawCoverInto = (x: number, y: number, rw: number, rh: number) => {
          if (maskShape === "split_feather" && drawSplitFeatheredInto(x, y, rw, rh, 0, false)) {
            return;
          }
          ctx.save();
          ctx.globalAlpha = effOp;
          ctx.globalCompositeOperation = mapBlendMode(v2Clip.blend_mode);
          if (Math.abs(v2RotDeg) > 0.1) {
            ctx.translate(x + rw / 2, y + rh / 2);
            ctx.rotate((v2RotDeg * Math.PI) / 180);
            ctx.translate(-(x + rw / 2), -(y + rh / 2));
          }
          applyMaskPath(x, y, rw, rh, 0);
          ctx.clip();
          if (v2Clip.flip_h) {
            ctx.translate(x + rw, y);
            ctx.scale(-1, 1);
            ctx.translate(-x, -y);
          }
          ctx.filter = v2Filter;
          const sc = Math.max(rw / v2W, rh / v2H);
          const dw = v2W * sc;
          const dh = v2H * sc;
          ctx.drawImage(v2Source!, x + (rw - dw) / 2, y + (rh - dh) / 2, dw, dh);
          ctx.restore();
        };

        if (layout === "split_left" || layout === "split_right") {
          const halfW = Math.round(cw / 2);
          drawCoverInto(layout === "split_left" ? 0 : halfW, 0, halfW, ch);
          ctx.fillStyle = "rgba(255,255,255,0.65)";
          ctx.fillRect(halfW - 1, 0, 3, ch);
        } else if (layout === "split_top" || layout === "split_bottom") {
          const halfH = Math.round(ch / 2);
          drawCoverInto(0, layout === "split_top" ? 0 : halfH, cw, halfH);
          ctx.fillStyle = "rgba(255,255,255,0.65)";
          ctx.fillRect(0, halfH - 1, cw, 3);
        } else {
          const baseScale = evaluateKeyframeTrack(
            v2Clip.keyframes?.scale,
            localT,
            v2Clip.motion.end_scale || 1
          );
          const effScale =
            livePipScale && livePipScale.id === v2Clip.id ? livePipScale.scale : baseScale;
          const isPip = layout === "pip" || effScale <= 0.65;
          if (isPip) {
            const s = Math.min(0.55, Math.max(0.22, effScale || 0.34));
            const pipW = Math.round(cw * s);
            const pipH = maskShape === "circle" ? pipW : Math.round(pipW * (v2H / v2W));
            const kfX = evaluateKeyframeTrack(v2Clip.keyframes?.x, localT, v2Clip.motion.end_x);
            const kfY = evaluateKeyframeTrack(v2Clip.keyframes?.y, localT, v2Clip.motion.end_y);
            const effPipX =
              livePipPos && livePipPos.id === v2Clip.id ? livePipPos.x : kfX;
            const effPipY =
              livePipPos && livePipPos.id === v2Clip.id ? livePipPos.y : kfY;
            const pipX = Math.max(
              12,
              Math.min(cw - pipW - 12, Math.round(effPipX * cw - pipW / 2))
            );
            const pipY = Math.max(
              12,
              Math.min(ch - pipH - 12, Math.round(effPipY * ch - pipH / 2))
            );
            if (!captureMode) {
              pipHitFound = true;
              pipHitRef.current = {
                id: v2Clip.id,
                x0: pipX / cw,
                y0: pipY / ch,
                x1: (pipX + pipW) / cw,
                y1: (pipY + pipH) / ch,
              };
            }
            if (maskShape === "split_feather" && drawSplitFeatheredInto(pipX, pipY, pipW, pipH, 10, true)) {
              // Feathered PiP rendered cleanly via offscreen gradient mask (no hard outer box border)
            } else {
              ctx.save();
              ctx.globalAlpha = effOp;
              ctx.globalCompositeOperation = mapBlendMode(v2Clip.blend_mode);
              if (Math.abs(v2RotDeg) > 0.1) {
                ctx.translate(pipX + pipW / 2, pipY + pipH / 2);
                ctx.rotate((v2RotDeg * Math.PI) / 180);
                ctx.translate(-(pipX + pipW / 2), -(pipY + pipH / 2));
              }
              ctx.shadowColor = "rgba(0,0,0,0.55)";
              ctx.shadowBlur = 18;
              applyMaskPath(pipX, pipY, pipW, pipH, 10);
              ctx.clip();
              ctx.filter = v2Filter;
              const sc = Math.max(pipW / v2W, pipH / v2H);
              const dw = v2W * sc;
              const dh = v2H * sc;
              ctx.drawImage(v2Source, pipX + (pipW - dw) / 2, pipY + (pipH - dh) / 2, dw, dh);
              ctx.restore();
              if (!v2Clip.chroma_key?.enabled) {
                ctx.save();
                ctx.globalAlpha = effOp;
                ctx.strokeStyle = "rgba(255,255,255,0.32)";
                ctx.lineWidth = 2;
                applyMaskPath(pipX, pipY, pipW, pipH, 10);
                ctx.stroke();
                ctx.restore();
              }
            }
          } else {
            drawCoverInto(0, 0, cw, ch);
          }
        }
      }
    }

    if (globalLutMeta?.tintOverlay) {
      ctx.save();
      ctx.fillStyle = globalLutMeta.tintOverlay;
      ctx.fillRect(0, 0, cw, ch);
      ctx.restore();
    }

    // Subtle Film Vignette (matches Rust finishing filter)
    if (timeline.vignette) {
      const grad = ctx.createRadialGradient(
        cw / 2,
        ch / 2,
        cw * 0.25,
        cw / 2,
        ch / 2,
        cw * 0.68
      );
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, "rgba(0,0,0,0.46)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, cw, ch);
    }

    // Optional 2.39:1 Cinema Letterbox Bars
    if (timeline.letterbox) {
      const barH = Math.round(ch * 0.105);
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, cw, barH);
      ctx.fillRect(0, ch - barH, cw, barH);
    }

    // Optional Minimalist Chapter Progress Bar (matches graphics.rs!)
    if (timeline.chapter_bar && totalDur > 0.2) {
      const barY = timeline.letterbox ? Math.round(ch * 0.895) - 12 : ch - 18;
      const marginX = Math.round(cw * 0.05);
      const trackW = cw - marginX * 2;
      const prog = Math.min(1, Math.max(0, currentTime / totalDur));
      ctx.save();
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      ctx.fillRect(marginX, barY, trackW, 4);
      ctx.fillStyle = "rgba(116,152,255,0.92)";
      ctx.fillRect(marginX, barY, trackW * prog, 4);
      const v1Cuts = timeline.video_clips.filter((c) => c.track === 1 && c.timeline_start > 0.2);
      ctx.fillStyle = "rgba(10,12,18,0.85)";
      for (const c of v1Cuts) {
        const cx = marginX + (c.timeline_start / totalDur) * trackW;
        ctx.fillRect(cx - 1, barY - 2, 2, 8);
      }
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(marginX + trackW * prog, barY + 2, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Render active programmatic animated overlays via shared single-source-of-truth renderer
    if (!captureMode && !pipHitFound) pipHitRef.current = null;
    const activeOverlays = selectVisibleOverlaysAt(timeline, currentTime);
    const nextHits: OverlayHitBox[] = [];
    // Build asset image map at most ONCE per frame (only when a custom_canvas overlay is active)
    let sharedAssetImgMap: Map<string, HTMLImageElement> | undefined;
    for (const rawOv of activeOverlays) {
      let ov = rawOv;
      const elapsed = currentTime - ov.timeline_start;
      if (liveOverlayPos && liveOverlayPos.id === rawOv.id) {
        if (rawOv.kind === "privacy_blur") {
          const evalBox = evaluatePrivacyBoxAtTime(rawOv, Math.max(0, elapsed));
          ov = {
            ...ov,
            motion_track: undefined,
            x: liveOverlayPos.x,
            y: liveOverlayPos.y,
            box_width: evalBox.box_width,
            box_height: evalBox.box_height,
          };
        } else {
          ov = { ...ov, x: liveOverlayPos.x, y: liveOverlayPos.y };
        }
      }
      if (liveOverlaySize && liveOverlaySize.id === rawOv.id) {
        ov = { ...ov, font_size: liveOverlaySize.size };
      }
      if (livePrivacyBox && livePrivacyBox.id === rawOv.id && rawOv.kind === "privacy_blur") {
        const evalBox = evaluatePrivacyBoxAtTime(rawOv, Math.max(0, elapsed));
        ov = {
          ...ov,
          motion_track: undefined,
          x: liveOverlayPos && liveOverlayPos.id === rawOv.id ? liveOverlayPos.x : evalBox.x,
          y: liveOverlayPos && liveOverlayPos.id === rawOv.id ? liveOverlayPos.y : evalBox.y,
          box_width: livePrivacyBox.box_width,
          box_height: livePrivacyBox.box_height,
        };
      }
      let assetImgMap: Map<string, HTMLImageElement> | undefined;
      if (ov.kind === "custom_canvas" && ov.render_code) {
        if (!sharedAssetImgMap) {
          sharedAssetImgMap = new Map<string, HTMLImageElement>();
          for (const a of assets) {
            if (a.kind !== "photo" && a.kind !== "video") continue;
            const tp =
              a.kind === "video" ? a.thumb_path : a.proxy_path || a.thumb_path || a.path;
            const loaded = tp ? imgCacheRef.current.get(mediaUrl(tp)) : undefined;
            if (loaded && loaded.complete && loaded.naturalWidth > 0) {
              sharedAssetImgMap.set(a.id, loaded);
            }
          }
        }
        assetImgMap = sharedAssetImgMap;
        for (const req of extractGeoMapRequests(ov.render_code)) {
          if (!assetImgMap.has(req.key)) {
            const loaded = imgCacheRef.current.get(
              mapSnapshotUrl(req.lat, req.lon, req.zoom, req.style)
            );
            if (loaded && loaded.complete && loaded.naturalWidth > 0) {
              assetImgMap.set(req.key, loaded);
            }
          }
        }
      }
      if (!captureMode && inlineEditOverlayIdRef.current === ov.id) {
        continue;
      }
      const domGuideActiveForOv =
        !captureMode &&
        !pinMode &&
        (hoveredOverlayBox?.id === ov.id ||
          draggingOverlayId === ov.id ||
          resizeTargetRef.current?.id === ov.id);
      const hit = renderOverlayOnCanvas(
        ctx,
        ov,
        cw,
        ch,
        elapsed,
        currentTime,
        assetImgMap,
        !captureMode && selectedOverlayId === ov.id && !domGuideActiveForOv
          ? { selected: true }
          : undefined
      );
      if (hit) nextHits.push(hit);
    }
    if (!captureMode) {
      overlayHitsRef.current = nextHits;
    }

    // Live Before / After Split-Screen Comparison Wipe (when pending diff is in "split" mode!)
    if (!captureMode && hasPendingDiff && diffPreviewMode === "split" && beforeTimeline) {
      const splitX = Math.round(cw * splitPos);
      const beforeClip = findActiveClipAt(beforeTimeline, currentTime, 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, ch);
      ctx.clip();
      ctx.fillStyle = "#07090e";
      ctx.fillRect(0, 0, splitX, ch);
      if (beforeClip) {
        const bAsset = assetById(assets, beforeClip.asset_id);
        const bPath =
          bAsset?.kind === "video"
            ? bAsset.thumb_path
            : bAsset?.proxy_path || bAsset?.thumb_path;
        const bImg = bPath ? imgCacheRef.current.get(mediaUrl(bPath)) : undefined;
        if (bImg && bImg.complete && bImg.naturalWidth > 0) {
          const bLook =
            beforeTimeline.color_look === "warm_golden"
              ? "sepia(0.16) saturate(1.12) contrast(1.05)"
              : beforeTimeline.color_look === "cool_cinema"
              ? "hue-rotate(-8deg) saturate(0.92) contrast(1.08)"
              : beforeTimeline.color_look === "teal_orange"
              ? "contrast(1.1) saturate(1.14)"
              : beforeTimeline.color_look === "noir_bw"
              ? "grayscale(1) contrast(1.2)"
              : "none";
          ctx.filter = bLook;
          const s = Math.max(cw / bImg.naturalWidth, ch / bImg.naturalHeight);
          const dw = bImg.naturalWidth * s;
          const dh = bImg.naturalHeight * s;
          ctx.drawImage(bImg, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
          ctx.filter = "none";
        }
      }
      if (beforeTimeline.letterbox) {
        const barH = Math.round(ch * 0.105);
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, splitX, barH);
        ctx.fillRect(0, ch - barH, splitX, barH);
      }
      ctx.restore();

      // Crisp Split Wipe Handle & Labels
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, ch);
      ctx.stroke();

      ctx.fillStyle = "rgba(10,12,18,0.8)";
      ctx.beginPath();
      ctx.roundRect(12, 12, 74, 24, 6);
      ctx.roundRect(cw - 84, 12, 72, 24, 6);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 11px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("BEFORE", 49, 24);
      ctx.fillStyle = "#30d188";
      ctx.fillText("AFTER", cw - 48, 24);
      ctx.restore();
    }

    // Pause & mute any cached <video> elements that are not active at this exact frame so
    // audio cuts cleanly on frame boundaries without lagging behind React's 80ms state commits!
    if (allowLive) {
      const livePlaying = isPlayingRef.current && !isScrubbingRef.current;
      for (const [src, vid] of videoCacheRef.current.entries()) {
        if (primingMediaRef.current.has(vid)) continue;
        if (!livePlaying || !liveActiveVideoSrcs.has(src)) {
          if (!vid.paused) vid.pause();
          vid.muted = true;
        }
      }
    }
  };

  renderSceneRef.current = renderSceneOnCanvas;

  // Render active frame + smooth Ken Burns + overlays onto 60fps Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !timeline) return;
    const explicitSeekPending = seekSeqRef.current !== lastHandledSeekSeqRef.current;
    const renderAt =
      isPlaying && !isScrubbingRef.current && !explicitSeekPending
        ? lastTickTimeRef.current
        : currentTime;
    renderSceneOnCanvas(canvas, timeline, renderAt, false);
  }, [timeline, beforeTimeline, assets, currentTime, selectedOverlayId, hoveredOverlayBox?.id, draggingOverlayId, pinMode, imgLoadTick, isPlaying, totalDur, muted, masterVol, hasPendingDiff, diffPreviewMode, splitPos, liveOverlayPos, liveOverlaySize, livePrivacyBox, livePipPos, livePipScale]);

  // Expose real-pixel composited strip capture for OpenVideo's Closed-Loop VLM Visual Critic!
  useImperativeHandle(
    ref,
    () => ({
      captureCompositedStrip: async (targetTimeline, moments) => {
        const { width: capW, height: capH } = computePreviewCanvasSize(
          targetTimeline.width,
          targetTimeline.height
        );
        const off = document.createElement("canvas");
        off.width = capW;
        off.height = capH;

        // Composite a crisp HD 2x2 / 3x2 / 3x3 Contact Sheet preserving exact timeline aspect ratio (16:9, 9:16, 1:1, 4:5, etc.)
        const cols = moments.length <= 4 ? 2 : 3;
        const rows = Math.max(1, Math.ceil(moments.length / cols));
        const isVert = capH > capW;
        const { width: tileW, height: tileH } = computePreviewCanvasSize(
          capW,
          capH,
          cols === 2 ? 720 * 405 : 520 * 292,
          cols === 2 ? (isVert ? 640 : 720) : isVert ? 534 : 520
        );
        const gap = 8;
        const sheet = document.createElement("canvas");
        sheet.width = cols * tileW + (cols + 1) * gap;
        sheet.height = rows * tileH + (rows + 1) * gap;
        const sctx = sheet.getContext("2d");
        if (sctx) {
          sctx.fillStyle = "#06080f";
          sctx.fillRect(0, 0, sheet.width, sheet.height);
        }

        const ensureVideoReadyAndSeek = async (
          clip: Timeline["video_clips"][number],
          atSec: number
        ) => {
          const asset = assetById(assets, clip.asset_id);
          if (!asset) return;
          if (asset.kind === "video") {
            const vSrc = mediaUrl(asset.proxy_path || asset.path);
            if (!vSrc) return;
            const vid = getOrCreateVideoEl(vSrc);
            if (!vid.paused) vid.pause();
            pendingSeekRef.current.delete(vSrc);
            if (vid.readyState < 2) {
              await new Promise<void>((resolve) => {
                let done = false;
                const finish = () => {
                  if (done) return;
                  done = true;
                  vid.removeEventListener("loadeddata", finish);
                  vid.removeEventListener("canplay", finish);
                  vid.removeEventListener("error", finish);
                  resolve();
                };
                vid.addEventListener("loadeddata", finish, { once: true });
                vid.addEventListener("canplay", finish, { once: true });
                vid.addEventListener("error", finish, { once: true });
                setTimeout(finish, 1100);
              });
            }
            if (vid.readyState >= 1) {
              if (!vid.paused) vid.pause();
              pendingSeekRef.current.delete(vSrc);
              const elapsed = Math.max(0, atSec - clip.timeline_start);
              const spd = clip.speed || 1;
              const rampedOffset = evaluateSpeedRampSourceOffset(
                clip.speed_ramp,
                elapsed,
                spd
              );
              const targetT = clip.freeze_frame
                ? clip.source_in
                : clip.reverse
                ? Math.max(0, clip.source_in + (clip.duration - elapsed) * spd)
                : clip.source_in + rampedOffset;
              const clampedT =
                Number.isFinite(vid.duration) && vid.duration > 0
                  ? Math.max(0, Math.min(Math.max(0, vid.duration - 0.02), targetT))
                  : Math.max(0, targetT);
              if (Math.abs(vid.currentTime - clampedT) > 0.06) {
                await new Promise<void>((resolve) => {
                  let done = false;
                  const finish = () => {
                    if (done) return;
                    done = true;
                    vid.removeEventListener("seeked", finish);
                    resolve();
                  };
                  vid.addEventListener("seeked", finish, { once: true });
                  try {
                    vid.currentTime = clampedT;
                  } catch {
                    finish();
                  }
                  setTimeout(finish, 450);
                });
              }
              if (!vid.seeking && vid.readyState >= 2) {
                snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
              }
            }
          } else if (asset.kind === "photo") {
            const pSrc = mediaUrl(asset.proxy_path || asset.thumb_path || asset.path);
            if (!pSrc) return;
            let img = imgCacheRef.current.get(pSrc);
            if (!img) {
              img = new Image();
              img.crossOrigin = "anonymous";
              img.src = pSrc;
              imgCacheRef.current.set(pSrc, img);
            }
            if (!img.complete) {
              await new Promise<void>((resolve) => {
                let done = false;
                const finish = () => {
                  if (done) return;
                  done = true;
                  img!.removeEventListener("load", finish);
                  img!.removeEventListener("error", finish);
                  resolve();
                };
                img!.addEventListener("load", finish, { once: true });
                img!.addEventListener("error", finish, { once: true });
                setTimeout(finish, 900);
              });
            }
          } else if (asset.kind === "scene_3d" && globeRendererRef.current) {
            await globeRendererRef.current.waitUntilReady();
          }
        };

        const probeA = document.createElement("canvas");
        probeA.width = 48;
        probeA.height = 27;
        const pCtxA = probeA.getContext("2d", { willReadFrequently: true });
        const probeB = document.createElement("canvas");
        probeB.width = 48;
        probeB.height = 27;
        const pCtxB = probeB.getContext("2d", { willReadFrequently: true });
        const totalCapDur = Math.max(0.5, timelineDuration(targetTimeline));

        const samples: RenderedFrameSample[] = [];
        for (let idx = 0; idx < moments.length; idx++) {
          const m = moments[idx]!;
          // Ensure BOTH V1 and every active upper-track (V2..Vn) video/photo clip are loaded & seeked accurately!
          const v1Clip = findActiveClipAt(targetTimeline, m.timeSec, 1);
          const upperClips = findActiveOverlayClipsAt(targetTimeline, m.timeSec);
          const activeClips = [
            ...(v1Clip ? [v1Clip] : []),
            ...upperClips,
          ];
          await Promise.all(activeClips.map((c) => ensureVideoReadyAndSeek(c, m.timeSec)));

          // On pure-motion custom_canvas moments (no video clips underneath), measure pixel liveness +0.55s later
          // so the Visual Critic deterministically catches frozen static holds!
          let motionDelta: number | undefined;
          const activeCustom = targetTimeline.overlays.find(
            (o) =>
              o.kind === "custom_canvas" &&
              m.timeSec >= o.timeline_start &&
              m.timeSec + 0.55 <= o.timeline_start + o.duration - 0.08
          );
          if (
            activeClips.length === 0 &&
            activeCustom &&
            m.timeSec + 0.55 < totalCapDur &&
            pCtxA &&
            pCtxB
          ) {
            renderSceneRef.current?.(off, targetTimeline, m.timeSec + 0.55, true);
            pCtxB.drawImage(off, 0, 0, 48, 27);
            const dB = pCtxB.getImageData(0, 0, 48, 27).data;
            renderSceneRef.current?.(off, targetTimeline, m.timeSec, true);
            pCtxA.drawImage(off, 0, 0, 48, 27);
            const dA = pCtxA.getImageData(0, 0, 48, 27).data;
            let sum = 0;
            const pxCount = 48 * 27;
            for (let k = 0; k < dA.length; k += 4) {
              const lA = (dA[k]! + dA[k + 1]! + dA[k + 2]!) / 3;
              const lB = (dB[k]! + dB[k + 1]! + dB[k + 2]!) / 3;
              sum += Math.abs(lA - lB);
            }
            motionDelta = Math.round((sum / pxCount) * 100) / 100;
          } else {
            renderSceneRef.current?.(off, targetTimeline, m.timeSec, true);
          }

          // Stamp subtle crisp timestamp & moment badge so the VLM critic sees exact temporal context
          const octx = off.getContext("2d");
          if (octx) {
            octx.save();
            const tag = `#${idx + 1} · ${formatTc(m.timeSec)} · ${m.label}`;
            octx.font = "600 12px -apple-system, BlinkMacSystemFont, sans-serif";
            const tw = octx.measureText(tag).width + 16;
            octx.fillStyle = "rgba(6, 9, 16, 0.82)";
            octx.strokeStyle = "rgba(255, 255, 255, 0.25)";
            octx.lineWidth = 1;
            octx.beginPath();
            octx.roundRect(8, 8, tw, 24, 6);
            octx.fill();
            octx.stroke();
            octx.fillStyle = "#f1f5f9";
            octx.textAlign = "left";
            octx.textBaseline = "middle";
            octx.fillText(tag, 16, 20);
            octx.restore();
          }

          if (sctx) {
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const dx = gap + col * (tileW + gap);
            const dy = gap + row * (tileH + gap);
            sctx.drawImage(off, dx, dy, tileW, tileH);
          }

          samples.push({
            timestamp_sec: m.timeSec,
            label: m.label,
            data_url: off.toDataURL("image/jpeg", 0.88),
            motion_delta: motionDelta,
          });
        }

        // Restore live canvas renderer size for 3D globe if needed
        if (canvasRef.current && globeRendererRef.current) {
          globeRendererRef.current.resize(canvasRef.current.width, canvasRef.current.height);
          if (timeline) {
            renderSceneRef.current?.(canvasRef.current, timeline, currentTime, false);
          }
        }
        return {
          frames: samples,
          contactSheetDataUrl: sheet.toDataURL("image/jpeg", 0.9),
        };
      },
      captureSingleFrame: async (timeSec, targetTimeline) => {
        const tl = targetTimeline ?? timeline;
        if (!tl || !renderSceneRef.current) return null;
        const dur = Math.max(0, timelineDuration(tl));
        const clampedT = Number.isFinite(timeSec)
          ? Math.max(0, Math.min(dur > 0 ? Math.max(0, dur - 0.02) : 0, timeSec))
          : 0;
        const { width: capW, height: capH } = computePreviewCanvasSize(tl.width, tl.height);
        const off = document.createElement("canvas");
        off.width = capW;
        off.height = capH;

        const v1Clip = findActiveClipAt(tl, clampedT, 1);
        const upperClips = findActiveOverlayClipsAt(tl, clampedT);
        const activeClips = [...(v1Clip ? [v1Clip] : []), ...upperClips];
        await Promise.all(
          activeClips.map(async (clip) => {
            const asset = assetById(assets, clip.asset_id);
            if (!asset) return;
            if (asset.kind === "video") {
              const vSrc = mediaUrl(asset.proxy_path || asset.path);
              if (!vSrc) return;
              const vid = getOrCreateVideoEl(vSrc);
              if (!vid.paused) vid.pause();
              pendingSeekRef.current.delete(vSrc);
              if (vid.readyState < 2) {
                await new Promise<void>((resolve) => {
                  let done = false;
                  const finish = () => {
                    if (done) return;
                    done = true;
                    vid.removeEventListener("loadeddata", finish);
                    vid.removeEventListener("canplay", finish);
                    vid.removeEventListener("error", finish);
                    resolve();
                  };
                  vid.addEventListener("loadeddata", finish, { once: true });
                  vid.addEventListener("canplay", finish, { once: true });
                  vid.addEventListener("error", finish, { once: true });
                  setTimeout(finish, 1100);
                });
              }
              if (vid.readyState >= 1) {
                const elapsed = Math.max(0, clampedT - clip.timeline_start);
                const spd = clip.speed || 1;
                const rampedOffset = evaluateSpeedRampSourceOffset(
                  clip.speed_ramp,
                  elapsed,
                  spd
                );
                const targetT = clip.freeze_frame
                  ? clip.source_in
                  : clip.reverse
                  ? Math.max(0, clip.source_in + (clip.duration - elapsed) * spd)
                  : clip.source_in + rampedOffset;
                const clampedVidT =
                  Number.isFinite(vid.duration) && vid.duration > 0
                    ? Math.max(0, Math.min(Math.max(0, vid.duration - 0.02), targetT))
                    : Math.max(0, targetT);
                if (Math.abs(vid.currentTime - clampedVidT) > 0.06) {
                  await new Promise<void>((resolve) => {
                    let done = false;
                    const finish = () => {
                      if (done) return;
                      done = true;
                      vid.removeEventListener("seeked", finish);
                      resolve();
                    };
                    vid.addEventListener("seeked", finish, { once: true });
                    try {
                      vid.currentTime = clampedVidT;
                    } catch {
                      finish();
                    }
                    setTimeout(finish, 450);
                  });
                }
                if (!vid.seeking && vid.readyState >= 2) {
                  snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
                }
              }
            } else if (asset.kind === "photo") {
              const pSrc = mediaUrl(asset.proxy_path || asset.thumb_path || asset.path);
              if (!pSrc) return;
              let img = imgCacheRef.current.get(pSrc);
              if (!img) {
                img = new Image();
                img.crossOrigin = "anonymous";
                img.src = pSrc;
                imgCacheRef.current.set(pSrc, img);
              }
              if (!img.complete) {
                await new Promise<void>((resolve) => {
                  let done = false;
                  const finish = () => {
                    if (done) return;
                    done = true;
                    img!.removeEventListener("load", finish);
                    img!.removeEventListener("error", finish);
                    resolve();
                  };
                  img!.addEventListener("load", finish, { once: true });
                  img!.addEventListener("error", finish, { once: true });
                  setTimeout(finish, 900);
                });
              }
            } else if (asset.kind === "scene_3d" && globeRendererRef.current) {
              await globeRendererRef.current.waitUntilReady();
            }
          })
        );

        renderSceneRef.current(off, tl, clampedT, true);
        let dataUrl: string | null = null;
        try {
          dataUrl = off.toDataURL("image/jpeg", 0.9);
        } catch {
          dataUrl = null;
        }
        if (canvasRef.current && globeRendererRef.current) {
          globeRendererRef.current.resize(canvasRef.current.width, canvasRef.current.height);
          if (timeline) {
            renderSceneRef.current(canvasRef.current, timeline, currentTime, false);
          }
        }
        return dataUrl;
      },
      capturePosterDataUrl: (targetTimeline) => {
        const tl = targetTimeline ?? timeline;
        if (!tl) return null;
        const hasContent =
          (tl.video_clips?.length ?? 0) > 0 || (tl.overlays?.length ?? 0) > 0;
        if (!hasContent) return null;

        const isMostlyBlankBlack = (src: HTMLCanvasElement): boolean => {
          try {
            const probe = document.createElement("canvas");
            probe.width = 24;
            probe.height = 14;
            const pctx = probe.getContext("2d");
            if (!pctx) return false;
            pctx.drawImage(src, 0, 0, probe.width, probe.height);
            const data = pctx.getImageData(0, 0, probe.width, probe.height).data;
            let maxLum = 0;
            for (let i = 0; i < data.length; i += 4) {
              const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
              if (lum > maxLum) maxLum = lum;
            }
            return maxLum < 18;
          } catch {
            return false;
          }
        };

        const downscaleToPosterDataUrl = (src: HTMLCanvasElement): string | null => {
          if (!src.width || !src.height) return null;
          try {
            const maxEdge = 480;
            const scale = Math.min(1, maxEdge / Math.max(src.width, src.height));
            const outW = Math.max(2, Math.round(src.width * scale));
            const outH = Math.max(2, Math.round(src.height * scale));
            const out = document.createElement("canvas");
            out.width = outW;
            out.height = outH;
            const octx = out.getContext("2d");
            if (!octx) return null;
            octx.fillStyle = "#080a0f";
            octx.fillRect(0, 0, outW, outH);
            octx.drawImage(src, 0, 0, outW, outH);
            return out.toDataURL("image/jpeg", 0.82);
          } catch {
            return null;
          }
        };

        const isSplitPreview = hasPendingDiff && diffPreviewMode === "split";
        // Prefer the live preview canvas when the user has already scrubbed onto a non-black frame
        // (skip live canvas during Before/After split wipes so the wipe bar is never baked into posters).
        if (
          !targetTimeline &&
          !isSplitPreview &&
          canvasRef.current &&
          !isMostlyBlankBlack(canvasRef.current)
        ) {
          return downscaleToPosterDataUrl(canvasRef.current);
        }

        const renderFn = renderSceneRef.current;
        if (!renderFn) {
          return !isSplitPreview &&
            canvasRef.current &&
            !isMostlyBlankBlack(canvasRef.current)
            ? downscaleToPosterDataUrl(canvasRef.current)
            : null;
        }

        const { width: capW, height: capH } = computePreviewCanvasSize(tl.width, tl.height);
        const off = document.createElement("canvas");
        off.width = capW;
        off.height = capH;

        const dur = Math.max(0.1, timelineDuration(tl));
        const candidates: number[] = [];
        const sortedOverlays = [...(tl.overlays ?? [])].sort(
          (a, b) => (a.timeline_start ?? 0) - (b.timeline_start ?? 0)
        );
        if (sortedOverlays.length > 0) {
          const firstOv = sortedOverlays[0];
          candidates.push(
            Math.max(0, firstOv.timeline_start + Math.min(1.2, Math.max(0.25, firstOv.duration * 0.45)))
          );
        }
        candidates.push(Math.min(Math.max(1.5, dur * 0.2), Math.max(0.1, dur - 0.25)));
        candidates.push(Math.min(Math.max(0.5, dur * 0.45), Math.max(0.1, dur - 0.2)));
        candidates.push(Math.max(0, Math.min(currentTime, dur)));

        let chosenDataUrl: string | null = null;
        for (const t of candidates) {
          try {
            renderFn(off, tl, t, true);
            if (!isMostlyBlankBlack(off)) {
              chosenDataUrl = downscaleToPosterDataUrl(off);
              break;
            }
          } catch {
            // try next candidate timestamp
          }
        }

        if (canvasRef.current && globeRendererRef.current) {
          globeRendererRef.current.resize(canvasRef.current.width, canvasRef.current.height);
          if (timeline) {
            renderFn(canvasRef.current, timeline, currentTime, false);
          }
        }
        return chosenDataUrl;
      },
      toggleMute: () => {
        const nextMuted = !mutedRef.current;
        mutedRef.current = nextMuted;
        setMuted(nextMuted);
        return nextMuted;
      },
      startPlayback: (rate = 1) => {
        startPlaybackFromGesture(rate);
      },
      pausePlayback: () => {
        pauseAllMedia();
      },
      togglePlay: () => {
        handlePlayButtonClick();
      },
    }),
    [assets, timeline, currentTime, hasPendingDiff, diffPreviewMode]
  );

  const { width: canvasW, height: canvasH } = computePreviewCanvasSize(
    timeline?.width,
    timeline?.height
  );
  const isVertical = canvasH > canvasW;

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!timeline) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (hasPendingDiff && diffPreviewMode === "split" && Math.abs(nx - splitPos) < 0.06) {
      draggingSplitRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (pinMode) {
      onAddPin?.({
        x: Math.min(0.95, Math.max(0.05, nx)),
        y: Math.min(0.95, Math.max(0.05, ny)),
        time: currentTime,
      });
      if (!e.shiftKey) {
        setPinMode(false);
      }
      return;
    }
    if (onMoveOverlay) {
      const hit = [...overlayHitsRef.current]
        .reverse()
        .find((b) => nx >= b.x0 && nx <= b.x1 && ny >= b.y0 && ny <= b.y1);
      if (hit) {
        window.dispatchEvent(new CustomEvent("cutgraph:select-overlay", { detail: hit.id }));
        if (isFxTrackLocked(timeline)) {
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", {
              detail: "Track FX is locked — unlock header to edit overlays",
            })
          );
          return;
        }
        const curOv = timeline.overlays.find((o) => o.id === hit.id);
        const isPrivacy = curOv?.kind === "privacy_blur";
        dragOverlayRef.current = {
          id: hit.id,
          isPrivacy,
          x: isPrivacy ? (hit.x0 + hit.x1) / 2 : curOv?.x ?? (hit.x0 + hit.x1) / 2,
          y: isPrivacy ? (hit.y0 + hit.y1) / 2 : curOv?.y ?? (hit.y0 + hit.y1) / 2,
          startClientX: e.clientX,
          startClientY: e.clientY,
          moved: false,
        };
        setDraggingOverlayId(hit.id);
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }
    if (onMovePip && pipHitRef.current) {
      const pb = pipHitRef.current;
      if (nx >= pb.x0 && nx <= pb.x1 && ny >= pb.y0 && ny <= pb.y1) {
        if (isPipClipTrackLocked(timeline, pb.id)) {
          const lockedClip = timeline.video_clips.find((c) => c.id === pb.id);
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", {
              detail: `Track V${lockedClip?.track ?? 2} is locked — unlock header to move PiP`,
            })
          );
          return;
        }
        const curPip = timeline.video_clips.find((c) => c.id === pb.id);
        dragPipRef.current = {
          id: pb.id,
          x: curPip?.motion.end_x ?? (pb.x0 + pb.x1) / 2,
          y: curPip?.motion.end_y ?? (pb.y0 + pb.y1) / 2,
          startClientX: e.clientX,
          startClientY: e.clientY,
          moved: false,
        };
        setDraggingPipId(pb.id);
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }
    // Single-click empty video area toggles Play/Pause (like QuickTime / CapCut / YouTube)
    if (
      (timeline.video_clips.length > 0 || timeline.overlays.length > 0) &&
      e.button === 0
    ) {
      handlePlayButtonClick();
    }
  };

  const snapNormalizedCoord = (val: number, lo: number, hi: number): { snapped: number; guide: number | null } => {
    const clamped = Math.min(hi, Math.max(lo, val));
    const targets = [0.5, 0.1, 0.9, 0.333, 0.667];
    for (const target of targets) {
      if (Math.abs(clamped - target) <= 0.024) {
        return { snapped: Math.round(target * 100) / 100, guide: target };
      }
    }
    return { snapped: Math.round(clamped * 100) / 100, guide: null };
  };

  const handleGrabCoverPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const dataUrl = canvas.toDataURL("image/png");
      const tc = formatTc(currentTime).replace(/[^0-9a-zA-Z_-]/g, "_");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `openvideo_cover_${tc}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: `Saved cover frame PNG at ${formatTc(currentTime)}`,
        })
      );
    } catch {
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: "Could not capture cover frame PNG",
        })
      );
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const safeW = Math.max(1, rect.width);
    const safeH = Math.max(1, rect.height);
    if (draggingSplitRef.current) {
      setSplitPos(Math.min(0.92, Math.max(0.08, (e.clientX - rect.left) / safeW)));
      return;
    }
    const rz = resizeTargetRef.current;
    if (rz) {
      const dx = e.clientX - rz.startClientX;
      const dy = e.clientY - rz.startClientY;
      if (rz.kind === "privacy_box" && onResizePrivacyBox) {
        const nextW =
          Math.round(Math.max(0.04, Math.min(0.95, (rz.baseWidth ?? 0.24) + (dx * 2) / safeW)) * 1000) /
          1000;
        const nextH =
          Math.round(Math.max(0.04, Math.min(0.95, (rz.baseHeight ?? 0.16) + (dy * 2) / safeH)) * 1000) /
          1000;
        rz.currentWidth = nextW;
        rz.currentHeight = nextH;
        setLivePrivacyBox({ id: rz.id, box_width: nextW, box_height: nextH });
        const hit = overlayHitsRef.current.find((b) => b.id === rz.id) ?? null;
        if (hit) setHoveredOverlayBox(hit);
      } else if (rz.kind === "overlay" && onResizeOverlay) {
        const nextSize = Math.round(Math.max(18, Math.min(110, rz.baseValue + dx * 0.28)));
        rz.currentValue = nextSize;
        setLiveOverlaySize({ id: rz.id, size: nextSize });
      } else if (rz.kind === "pip" && onResizePip) {
        const nextScale =
          Math.round(Math.max(0.22, Math.min(0.55, rz.baseValue + dx / Math.max(160, rect.width))) * 100) /
          100;
        rz.currentValue = nextScale;
        setLivePipScale({ id: rz.id, scale: nextScale });
      }
      return;
    }
    const drag = dragOverlayRef.current;
    if (drag && onMoveOverlay) {
      if (!drag.moved && Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) <= 4) {
        return;
      }
      drag.moved = true;
      const rawX = (e.clientX - rect.left) / safeW;
      const rawY = (e.clientY - rect.top) / safeH;
      const minBound = drag.isPrivacy ? 0.02 : 0.1;
      const maxBound = drag.isPrivacy ? 0.98 : 0.9;
      const sx = e.altKey
        ? { snapped: Math.round(Math.min(maxBound, Math.max(minBound, rawX)) * 100) / 100, guide: null }
        : snapNormalizedCoord(rawX, minBound, maxBound);
      const sy = e.altKey
        ? { snapped: Math.round(Math.min(maxBound, Math.max(minBound, rawY)) * 100) / 100, guide: null }
        : snapNormalizedCoord(rawY, minBound, maxBound);
      drag.x = sx.snapped;
      drag.y = sy.snapped;
      setSnapGuides({ x: sx.guide, y: sy.guide });
      setLiveOverlayPos({ id: drag.id, x: sx.snapped, y: sy.snapped });
      const hit = overlayHitsRef.current.find((b) => b.id === drag.id) ?? null;
      setHoveredOverlayBox(hit);
      return;
    }
    const pipDrag = dragPipRef.current;
    if (pipDrag && onMovePip) {
      if (!pipDrag.moved && Math.hypot(e.clientX - pipDrag.startClientX, e.clientY - pipDrag.startClientY) <= 4) {
        return;
      }
      pipDrag.moved = true;
      const rawX = (e.clientX - rect.left) / safeW;
      const rawY = (e.clientY - rect.top) / safeH;
      const sx = e.altKey ? { snapped: Math.round(Math.min(0.86, Math.max(0.14, rawX)) * 100) / 100, guide: null } : snapNormalizedCoord(rawX, 0.14, 0.86);
      const sy = e.altKey ? { snapped: Math.round(Math.min(0.86, Math.max(0.14, rawY)) * 100) / 100, guide: null } : snapNormalizedCoord(rawY, 0.14, 0.86);
      pipDrag.x = sx.snapped;
      pipDrag.y = sy.snapped;
      setSnapGuides({ x: sx.guide, y: sy.guide });
      setLivePipPos({ id: pipDrag.id, x: sx.snapped, y: sy.snapped });
      setHoveredPipBox(pipHitRef.current);
      return;
    }
    if (!pinMode) {
      const nx = (e.clientX - rect.left) / safeW;
      const ny = (e.clientY - rect.top) / safeH;
      const hit = onMoveOverlay
        ? [...overlayHitsRef.current]
            .reverse()
            .find((b) => nx >= b.x0 && nx <= b.x1 && ny >= b.y0 && ny <= b.y1)
        : undefined;
      setHoveredOverlayBox(hit ?? null);
      if (!hit && onMovePip && pipHitRef.current && !isPipClipTrackLocked(timeline, pipHitRef.current.id)) {
        const pb = pipHitRef.current;
        setHoveredPipBox(nx >= pb.x0 && nx <= pb.x1 && ny >= pb.y0 && ny <= pb.y1 ? pb : null);
      } else {
        setHoveredPipBox(null);
      }
    }
  };

  const handleCanvasPointerUp = () => {
    draggingSplitRef.current = false;
    setSnapGuides({ x: null, y: null });
    if (resizeTargetRef.current) {
      const finalResize = resizeTargetRef.current;
      resizeTargetRef.current = null;
      setLiveOverlaySize(null);
      setLivePrivacyBox(null);
      setLivePipScale(null);
      if (finalResize.kind === "privacy_box" && onResizePrivacyBox) {
        const nextW = finalResize.currentWidth ?? finalResize.baseWidth ?? 0.24;
        const nextH = finalResize.currentHeight ?? finalResize.baseHeight ?? 0.16;
        if (nextW !== finalResize.baseWidth || nextH !== finalResize.baseHeight) {
          onResizePrivacyBox(finalResize.id, nextW, nextH);
        }
      } else if (finalResize.currentValue !== finalResize.baseValue) {
        if (finalResize.kind === "overlay" && onResizeOverlay) {
          onResizeOverlay(finalResize.id, finalResize.currentValue);
        } else if (
          finalResize.kind === "pip" &&
          onResizePip &&
          !isPipClipTrackLocked(timelineRef.current, finalResize.id)
        ) {
          onResizePip(finalResize.id, finalResize.currentValue);
        }
      }
    }
    if (dragOverlayRef.current) {
      const finalDrag = dragOverlayRef.current;
      dragOverlayRef.current = null;
      setDraggingOverlayId(null);
      setLiveOverlayPos(null);
      if (finalDrag.moved && onMoveOverlay) {
        onMoveOverlay(finalDrag.id, finalDrag.x, finalDrag.y);
      }
    }
    if (dragPipRef.current) {
      const finalPip = dragPipRef.current;
      dragPipRef.current = null;
      setDraggingPipId(null);
      setLivePipPos(null);
      if (finalPip.moved && onMovePip && !isPipClipTrackLocked(timelineRef.current, finalPip.id)) {
        onMovePip(finalPip.id, finalPip.x, finalPip.y);
      }
    }
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!timeline || pinMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    const hit = [...overlayHitsRef.current]
      .reverse()
      .find((b) => nx >= b.x0 && nx <= b.x1 && ny >= b.y0 && ny <= b.y1);
    if (hit) {
      e.preventDefault();
      if (isFxTrackLocked(timeline)) {
        window.dispatchEvent(
          new CustomEvent("cutgraph:toast", {
            detail: "Track FX is locked — unlock header to edit overlays",
          })
        );
        return;
      }
      window.dispatchEvent(new CustomEvent("cutgraph:edit-overlay", { detail: hit.id }));
    }
  };

  const jumpCut = (dir: -1 | 1) => {
    if (!timeline || trueDur <= 0) return;
    const v1 = timeline.video_clips
      .filter((c) => c.track === 1)
      .sort((a, b) => a.timeline_start - b.timeline_start);
    if (dir < 0) {
      const prev = [...v1].reverse().find((c) => c.timeline_start < currentTime - 0.15);
      onTimeChange(prev ? prev.timeline_start : 0);
    } else {
      const next = v1.find((c) => c.timeline_start > currentTime + 0.15);
      onTimeChange(next ? next.timeline_start : trueDur);
    }
  };

  return (
    <section
      className={`canvas-zone${fullPage ? " full-page-preview" : ""}`}
      aria-label="Live Video Preview"
      data-fullpage={fullPage ? "true" : "false"}
    >
      <div
        ref={videoPoolRef}
        aria-hidden="true"
        style={{
          position: "fixed",
          left: 0,
          top: 0,
          width: 1,
          height: 1,
          opacity: 0.001,
          pointerEvents: "none",
          overflow: "hidden",
          zIndex: -1,
        }}
      />
      {primaryAudioAsset && (() => {
        const src = mediaUrl(primaryAudioAsset.path);
        const onAudioReady = () => {
          syncAudioTracksAtRef.current?.(
            isPlayingRef.current ? lastTickTimeRef.current : currentTimeRef.current,
            isPlayingRef.current,
            playbackRateRef.current || 1,
            isScrubbingRef.current
          );
        };
        return (
          <audio
            ref={setPrimaryAudioRef}
            crossOrigin={resolveAudioElementCrossOrigin(src)}
            src={src}
            preload="auto"
            onLoadedMetadata={onAudioReady}
            onCanPlay={onAudioReady}
          />
        );
      })()}
      {voiceAudioAsset && (() => {
        const src = mediaUrl(voiceAudioAsset.path);
        const onAudioReady = () => {
          syncAudioTracksAtRef.current?.(
            isPlayingRef.current ? lastTickTimeRef.current : currentTimeRef.current,
            isPlayingRef.current,
            playbackRateRef.current || 1,
            isScrubbingRef.current
          );
        };
        return (
          <audio
            ref={setVoiceAudioRef}
            crossOrigin={resolveAudioElementCrossOrigin(src)}
            src={src}
            preload="auto"
            onLoadedMetadata={onAudioReady}
            onCanPlay={onAudioReady}
          />
        );
      })()}
      {extraLanePlayers.map((lp) => {
        if (!lp.asset) return null;
        const src = mediaUrl(lp.asset.path);
        const onAudioReady = () => {
          syncAudioTracksAtRef.current?.(
            isPlayingRef.current ? lastTickTimeRef.current : currentTimeRef.current,
            isPlayingRef.current,
            playbackRateRef.current || 1,
            isScrubbingRef.current
          );
        };
        return (
          <audio
            key={`extra-audio-lane-${lp.track}`}
            crossOrigin={resolveAudioElementCrossOrigin(src)}
            ref={(el) => {
              const prev = extraAudioRefs.current.get(lp.track);
              if (prev && prev !== el) {
                prev.pause();
                webAudioPreviewBus.detachElement(prev);
              }
              if (el) {
                extraAudioRefs.current.set(lp.track, el);
              } else {
                extraAudioRefs.current.delete(lp.track);
              }
            }}
            src={src}
            preload="auto"
            onLoadedMetadata={onAudioReady}
            onCanPlay={onAudioReady}
          />
        );
      })}

      <div
        className="canvas-stage"
        onDragEnter={(e) => {
          const types = Array.from(e.dataTransfer.types || []);
          if (types.includes("application/x-cutgraph-clip")) return;
          const kind = types.includes("application/x-cutgraph-asset")
            ? onDropAssetOnStage
              ? "asset"
              : null
            : types.includes("Files") && onQuickUploadFiles
            ? "files"
            : null;
          if (!kind) return;
          e.preventDefault();
          stageDragDepthRef.current += 1;
          setStageDragKind(kind);
        }}
        onDragOver={(e) => {
          const types = Array.from(e.dataTransfer.types || []);
          if (types.includes("application/x-cutgraph-clip")) return;
          const ok =
            (types.includes("application/x-cutgraph-asset") && Boolean(onDropAssetOnStage)) ||
            (types.includes("Files") && Boolean(onQuickUploadFiles));
          if (!ok) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(e) => {
          const types = Array.from(e.dataTransfer.types || []);
          if (types.includes("application/x-cutgraph-clip")) return;
          stageDragDepthRef.current = Math.max(0, stageDragDepthRef.current - 1);
          if (stageDragDepthRef.current === 0) setStageDragKind(null);
        }}
        onDrop={(e) => {
          const types = Array.from(e.dataTransfer.types || []);
          stageDragDepthRef.current = 0;
          setStageDragKind(null);
          if (types.includes("application/x-cutgraph-clip")) return;
          if (types.includes("application/x-cutgraph-asset") && onDropAssetOnStage) {
            e.preventDefault();
            const raw = e.dataTransfer.getData("application/x-cutgraph-asset");
            let id = "";
            if (raw) {
              try {
                id = (JSON.parse(raw) as { id?: string }).id || "";
              } catch {
                // ignore
              }
            }
            if (!id) id = e.dataTransfer.getData("text/plain");
            if (id) onDropAssetOnStage(id);
            return;
          }
          if (onQuickUploadFiles && types.includes("Files")) {
            e.preventDefault();
            const files = Array.from(e.dataTransfer.files || []);
            if (files.length > 0) void onQuickUploadFiles(files);
          }
        }}
      >
        <div
          className={`canvas-frame ${stageDragKind ? "drag-active" : ""}`}
          style={{
            aspectRatio: `${canvasW} / ${canvasH}`,
            // Contain strictly inside the stage box (100cqw x 100cqh) while preserving exact pixel aspect ratio
            // so circles never stretch into ellipses when the timeline is tall or the viewport is wide/short.
            width: isVertical
              ? `min(100cqw, calc(100cqh * ${canvasW} / ${canvasH}))`
              : fullPage
              ? `min(100cqw, calc(100cqh * ${canvasW} / ${canvasH}))`
              : `min(100cqw, calc(100cqh * ${canvasW} / ${canvasH}), 820px)`,
            height: "auto",
            cursor: pinMode
              ? "crosshair"
              : draggingOverlayId || draggingPipId
              ? "grabbing"
              : hoveredOverlayBox || hoveredPipBox
              ? "grab"
              : timeline &&
                (timeline.video_clips.length > 0 || timeline.overlays.length > 0)
              ? "pointer"
              : "default",
          }}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
          onDoubleClick={handleCanvasDoubleClick}
          onPointerLeave={() => {
            if (!dragOverlayRef.current) setHoveredOverlayBox(null);
            if (!dragPipRef.current) setHoveredPipBox(null);
          }}
        >
          <canvas ref={canvasRef} width={canvasW} height={canvasH} />

          {stageDragKind &&
            timeline &&
            (timeline.video_clips.length > 0 || timeline.overlays.length > 0) && (
              <div className="stage-drop-badge" data-testid="stage-drop-badge">
                {stageDragKind === "asset"
                  ? "Drop to layer into scene"
                  : "Drop files to import & add to timeline"}
              </div>
            )}

          {/* Magnetic WYSIWYG Center & Title-Safe Snap Guides */}
          {snapGuides.x !== null && (
            <div
              className="canvas-snap-guide-v"
              style={{ left: `${snapGuides.x * 100}%` }}
              data-testid="canvas-snap-guide-x"
            />
          )}
          {snapGuides.y !== null && (
            <div
              className="canvas-snap-guide-h"
              style={{ top: `${snapGuides.y * 100}%` }}
              data-testid="canvas-snap-guide-y"
            />
          )}

          {/* Direct On-Canvas Inline Text Editor (Premiere Pro / CapCut / Figma style) */}
          {inlineEditOverlayId && onUpdateOverlay && (() => {
            const editOv = timeline?.overlays.find((o) => o.id === inlineEditOverlayId);
            if (!editOv || editOv.kind === "custom_canvas" || editOv.kind === "privacy_blur") return null;
            const canvasRect = canvasRef.current?.getBoundingClientRect();
            const displayScale =
              canvasRect && timeline && timeline.height > 0
                ? canvasRect.height / timeline.height
                : 0.45;
            const scaledFontPx = Math.max(14, Math.round((editOv.font_size || 52) * displayScale));
            const hasBg = Boolean(editOv.bg_color && editOv.bg_color !== "transparent");
            return (
              <textarea
                ref={inlineTextRef}
                rows={Math.max(1, editOv.text.split("\n").length)}
                className="canvas-inline-text-editor"
                data-testid="canvas-inline-text-editor"
                aria-label="Edit text directly on video canvas"
                value={editOv.text}
                style={{
                  left: `${(editOv.x ?? 0.5) * 100}%`,
                  top: `${(editOv.y ?? 0.5) * 100}%`,
                  fontSize: `${scaledFontPx}px`,
                  color: editOv.color || "#ffffff",
                  background: hasBg ? editOv.bg_color : "rgba(10, 12, 18, 0.42)",
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onChange={(e) =>
                  onUpdateOverlay(
                    { ...editOv, text: e.target.value },
                    { coalesceKey: `overlay:${editOv.id}:text` }
                  )
                }
                onBlur={() => setInlineEditOverlayId(null)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "Enter")) {
                    e.preventDefault();
                    setInlineEditOverlayId(null);
                  }
                }}
              />
            );
          })()}

          {/* Direct Canvas Overlay / PiP Hover & Drag Bounding Guide */}
          {(hoveredOverlayBox || hoveredPipBox) && !pinMode && !inlineEditOverlayId && (() => {
            const rawBox = hoveredOverlayBox || hoveredPipBox!;
            const isPipGuide = !hoveredOverlayBox && Boolean(hoveredPipBox);
            const hoveredOv = !isPipGuide
              ? timeline?.overlays.find((o) => o.id === rawBox.id) ?? null
              : null;
            const isPrivacyGuide = hoveredOv?.kind === "privacy_blur";
            const fxLocked = !isPipGuide && isFxTrackLocked(timeline);

            // Synchronously compute live normalized privacy rect during active drag/resize so DOM guide never lags Canvas by 1 frame
            let box = rawBox;
            if (
              isPrivacyGuide &&
              hoveredOv &&
              (liveOverlayPos?.id === rawBox.id || livePrivacyBox?.id === rawBox.id)
            ) {
              const evalBox = evaluatePrivacyBoxAtTime(
                hoveredOv,
                Math.max(0, currentTime - hoveredOv.timeline_start)
              );
              const cx = liveOverlayPos?.id === rawBox.id ? liveOverlayPos.x : evalBox.x;
              const cy = liveOverlayPos?.id === rawBox.id ? liveOverlayPos.y : evalBox.y;
              const bw = livePrivacyBox?.id === rawBox.id ? livePrivacyBox.box_width : evalBox.box_width;
              const bh = livePrivacyBox?.id === rawBox.id ? livePrivacyBox.box_height : evalBox.box_height;
              box = {
                id: rawBox.id,
                x0: Math.max(0, Math.min(1, cx - bw / 2)),
                y0: Math.max(0, Math.min(1, cy - bh / 2)),
                x1: Math.max(0, Math.min(1, cx + bw / 2)),
                y1: Math.max(0, Math.min(1, cy + bh / 2)),
              };
            }

            const canResize = isPipGuide
              ? Boolean(onResizePip) && !isPipClipTrackLocked(timeline, box.id)
              : fxLocked
              ? false
              : isPrivacyGuide
              ? Boolean(onResizePrivacyBox)
              : Boolean(onResizeOverlay);
            const privacyLabelPrefix = isPrivacyGuide
              ? `${hoveredOv?.text?.trim() || "Privacy Region"} · `
              : "";
            const flipPillBottom = box.y0 < 0.08;

            return (
              <div
                className="canvas-overlay-guide"
                style={{
                  left: `${box.x0 * 100}%`,
                  top: `${box.y0 * 100}%`,
                  width: `${Math.max(4, (box.x1 - box.x0) * 100)}%`,
                  height: `${Math.max(4, (box.y1 - box.y0) * 100)}%`,
                  borderColor: isPipGuide ? "rgba(251, 191, 36, 0.85)" : undefined,
                }}
                data-testid="canvas-overlay-guide"
              >
                <span
                  className={`canvas-overlay-guide-pill${flipPillBottom ? " canvas-overlay-guide-pill-bottom" : ""}`}
                >
                  {draggingPipId
                    ? "Moving PiP (⌥ free)…"
                    : isPipGuide
                    ? "Drag PiP · Corner to resize"
                    : fxLocked
                    ? "Track FX locked"
                    : draggingOverlayId
                    ? isPrivacyGuide
                      ? `${privacyLabelPrefix}Moving blur (⌥ free)…`
                      : "Moving graphic (⌥ free)…"
                    : isPrivacyGuide
                    ? `${privacyLabelPrefix}Drag to move · Corner to resize`
                    : "Drag to move · Double-click to edit"}
                </span>
                {canResize && (
                  <div
                    className="canvas-resize-corner"
                    title={
                      isPipGuide
                        ? "Drag to resize PiP scale"
                        : isPrivacyGuide
                        ? "Drag to resize privacy blur box"
                        : "Drag to resize text size"
                    }
                    data-testid="canvas-resize-handle"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (isPipGuide && isPipClipTrackLocked(timeline, box.id)) return;
                      if (!isPipGuide && isFxTrackLocked(timeline)) {
                        window.dispatchEvent(
                          new CustomEvent("cutgraph:toast", {
                            detail: "Track FX is locked — unlock header to edit overlays",
                          })
                        );
                        return;
                      }
                      if (isPrivacyGuide) {
                        const evalPriv = hoveredOv
                          ? evaluatePrivacyBoxAtTime(
                              hoveredOv,
                              Math.max(0, currentTime - hoveredOv.timeline_start)
                            )
                          : null;
                        const baseW = Math.max(
                          0.04,
                          Math.min(0.95, evalPriv ? evalPriv.box_width : box.x1 - box.x0)
                        );
                        const baseH = Math.max(
                          0.04,
                          Math.min(0.95, evalPriv ? evalPriv.box_height : box.y1 - box.y0)
                        );
                        resizeTargetRef.current = {
                          kind: "privacy_box",
                          id: box.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          baseValue: 0,
                          currentValue: 0,
                          baseWidth: baseW,
                          baseHeight: baseH,
                          currentWidth: baseW,
                          currentHeight: baseH,
                        };
                      } else {
                        const baseVal = isPipGuide
                          ? Math.max(
                              0.22,
                              Math.min(
                                0.55,
                                timeline?.video_clips.find((c) => c.id === box.id)?.motion.end_scale ?? 0.34
                              )
                            )
                          : hoveredOv?.font_size ?? 44;
                        resizeTargetRef.current = {
                          kind: isPipGuide ? "pip" : "overlay",
                          id: box.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          baseValue: baseVal,
                          currentValue: baseVal,
                        };
                      }
                      e.currentTarget.parentElement?.parentElement?.setPointerCapture?.(e.pointerId);
                    }}
                  />
                )}
              </div>
            );
          })()}

          {/* Minimal Studio Empty-State Canvas whenever timeline has 0 clips AND 0 overlays */}
          {(!timeline ||
            (timeline.video_clips.length === 0 && timeline.overlays.length === 0)) && (
            <div
              className="stage-empty-overlay"
              onPointerDown={(e) => e.stopPropagation()}
              data-testid="stage-getting-started"
            >
              <div className="stage-empty-minimal">
                <div className="stage-empty-mark" aria-hidden="true">
                  <OpenVideoLogo size={26} />
                </div>
                <div className="stage-empty-sub">
                  Drop media here or describe a cut
                </div>
                <div className="stage-starter-prompts">
                  {onQuickPrompt && hasUsableMedia ? (
                    <button
                      type="button"
                      className="btn btn-sm stage-empty-cta"
                      data-testid="stage-auto-assemble-btn"
                      onClick={() =>
                        onQuickPrompt(
                          "Assemble a 20s highlight cut from my media with beat-synced cuts and a clean opening title."
                        )
                      }
                    >
                      <Sparkles size={13} strokeWidth={2} aria-hidden="true" />
                      <span>Auto-Assemble Highlight Cut</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm stage-empty-cta"
                      data-testid="stage-import-media-btn"
                      onClick={() => {
                        if (onImportMedia) {
                          onImportMedia();
                        } else {
                          window.dispatchEvent(new CustomEvent("cutgraph:import-media"));
                        }
                      }}
                    >
                      <Upload size={13} strokeWidth={2} aria-hidden="true" />
                      <span>Import Media</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {pinnedTargets.map((pin) => (
            <button
              key={pin.id}
              type="button"
              className="spatial-pin-dot"
              data-testid={`spatial-pin-${pin.index}`}
              style={{
                left: `${pin.x * 100}%`,
                top: `${pin.y * 100}%`,
              }}
              title={`Pin ${pin.index} · ${formatTc(pin.time)} (${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%) — click to remove`}
              aria-label={`Remove spatial pin ${pin.index} at ${formatTc(pin.time)}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onRemovePin?.(pin.id);
              }}
            >
              {pin.index}
            </button>
          ))}
        </div>
      </div>

      {fullPage && trueDur > 0 && (
        <div
          className="fullpage-scrub-wrap"
          data-testid="fullpage-scrub-bar"
          onPointerDown={(e) => {
            e.preventDefault();
            fullPageScrubRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
            onTimeChange(Math.round(frac * totalDur * 100) / 100);
          }}
          onPointerMove={(e) => {
            if (!fullPageScrubRef.current) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
            onTimeChange(Math.round(frac * totalDur * 100) / 100);
          }}
          onPointerUp={() => {
            fullPageScrubRef.current = false;
          }}
        >
          <div className="fullpage-scrub-track">
            <div
              className="fullpage-scrub-fill"
              style={{ width: `${Math.min(100, Math.max(0, (currentTime / totalDur) * 100))}%` }}
            />
          </div>
        </div>
      )}

      <div className={`transport-bar ${hasPendingDiff ? "has-diff" : ""}`}>
        <div className="transport-left">
          <button
            className={`btn btn-sm transport-pin ${pinMode ? "toolbar-btn-active" : ""}`}
            onClick={() => {
              const next = !pinMode;
              if (next && isPlaying) {
                onTogglePlay();
              }
              setPinMode(next);
            }}
            title="Click anywhere on the video frame to pin a review note or direct the agent spatially (hold Shift to add multiple)"
            data-testid="transport-pin-btn"
          >
            <Crosshair size={13} />
            <span className="transport-pin-label">{pinMode ? "Click Frame…" : "Pin Target"}</span>
          </button>
        </div>

        <div className="transport-center">
          <button
            className="transport-icon-btn"
            onClick={() => jumpCut(-1)}
            disabled={trueDur <= 0}
            aria-label="Previous cut"
            title="Previous cut"
          >
            <SkipBack size={14} />
          </button>
          <button
            className={`transport-play-btn ${isPlaying ? "playing" : ""}`}
            onClick={handlePlayButtonClick}
            disabled={trueDur <= 0 && !isPlaying}
            aria-label={isPlaying ? "Pause" : "Play"}
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            data-testid="play-toggle-btn"
          >
            {isPlaying ? (
              <Pause size={13} fill="currentColor" strokeWidth={1.8} />
            ) : (
              <Play size={13} fill="currentColor" strokeWidth={1.8} style={{ marginLeft: 1.5 }} />
            )}
          </button>
          <button
            className="transport-icon-btn"
            onClick={() => jumpCut(1)}
            disabled={trueDur <= 0}
            aria-label="Next cut"
            title="Next cut"
          >
            <SkipForward size={14} />
          </button>
          {isPlaying && playbackRate !== 1 && (
            <button
              type="button"
              className="btn btn-sm"
              style={{
                padding: "2px 7px",
                fontSize: 11,
                fontWeight: 600,
                color: playbackRate < 0 ? "var(--amber)" : "var(--accent)",
              }}
              onClick={() => onPlaybackRateChange?.(1)}
              title="Shuttle speed (J reverse · K pause · L forward) — click to reset to 1×"
              data-testid="shuttle-rate-badge"
            >
              {playbackRate < 0 ? `−${Math.abs(playbackRate)}×` : `${playbackRate}×`}
            </button>
          )}
        </div>

        <div className="transport-right">
          <div className="transport-audio">
            <button
              className="btn btn-sm"
              onClick={() => setMuted((m) => !m)}
              title={muted ? "Unmute audio" : "Mute audio"}
              aria-label={muted ? "Unmute audio" : "Mute audio"}
            >
              {muted ? <VolumeX size={13} color="var(--red)" /> : <Volume2 size={13} />}
            </button>
            <input
              aria-label="Master volume"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : masterVol}
              onChange={(e) => {
                const v = Number(e.target.value);
                setMasterVol(v);
                if (v > 0 && muted) setMuted(false);
              }}
              className="transport-vol-slider"
            />
            {(() => {
              let level = 0;
              const lookupAssetWaveform = (asset: MediaAsset) =>
                getCachedWaveform(mediaUrl(asset.path)) ??
                getCachedWaveform(mediaUrl(asset.proxy_path || asset.path));

              const sampleAudioClipPeak = (
                clip: AudioClip | null | undefined,
                asset: MediaAsset | undefined,
                trackMuted: boolean,
                duckFactor = 1.0
              ) => {
                if (!clip || !asset || trackMuted) return;
                const rel = currentTime - clip.timeline_start;
                if (rel < 0 || rel > clip.duration) return;
                const wf = lookupAssetWaveform(asset);
                if (!wf || wf.peaks.length === 0) return;
                const idx = Math.min(
                  wf.peaks.length - 1,
                  Math.max(0, Math.floor((clip.source_in + rel) * wf.bucketsPerSec))
                );
                const rawLinear = Math.min(1, Math.max(0, wf.peaks[idx]!));
                let env = 1;
                if (clip.fade_in > 0 && rel < clip.fade_in) env *= rel / clip.fade_in;
                const rem = clip.duration - rel;
                if (clip.fade_out > 0 && rem < clip.fade_out) env *= Math.max(0, rem / clip.fade_out);
                const baseGain = evaluateKeyframeTrack(clip.volume_keyframes, rel, clip.volume);
                level = Math.max(level, rawLinear * baseGain * duckFactor * env);
              };

              if (!muted && timeline && isPlaying) {
                const speechActive = v1HasLiveSpeech || computeVoiceActive(currentTime);
                const bgmDuck =
                  speechActive && primaryAudio?.duck_under_speech ? duckMultiplier : 1.0;
                sampleAudioClipPeak(primaryAudio, primaryAudioAsset, isTrackMuted("A2"), bgmDuck);
                sampleAudioClipPeak(voiceAudio, voiceAudioAsset, isTrackMuted("A1"), 1.0);
                for (const lp of extraLanePlayers) {
                  sampleAudioClipPeak(lp.clip, lp.asset, isTrackMuted(`A${lp.track}`), 1.0);
                }

                const activeClip = !isTrackMuted("V1")
                  ? findActiveClipAt(timeline, currentTime, 1)
                  : null;
                if (activeClip && activeClip.volume > 0.05 && !activeClip.freeze_frame) {
                  const a = assetById(assets, activeClip.asset_id);
                  if (a?.kind === "video" && a.has_audio) {
                    const wf = lookupAssetWaveform(a);
                    if (wf && wf.peaks.length > 0) {
                      const srcT =
                        activeClip.source_in +
                        (currentTime - activeClip.timeline_start) * (activeClip.speed || 1);
                      const idx = Math.min(
                        wf.peaks.length - 1,
                        Math.max(0, Math.floor(srcT * wf.bucketsPerSec))
                      );
                      const rawLinear = Math.min(1, Math.max(0, wf.peaks[idx]!));
                      level = Math.max(level, rawLinear * activeClip.volume);
                    }
                  }
                }
                level = Math.min(1, level * masterVol);
                if (playbackRate > 0) {
                  const liveBusPeak = webAudioPreviewBus.readLivePeakLinear();
                  if (liveBusPeak > level) level = liveBusPeak;
                }
              }
              const db = level > 0.001 ? Math.max(-48, Math.round(20 * Math.log10(level))) : -Infinity;
              const dbLabel = Number.isFinite(db) ? `${db}dB` : "−∞";
              const litCount = Math.round(level * 10);
              return (
                <div
                  className="vu-meter-wrap"
                  title={
                    isPlaying
                      ? `Live master audio peak · ${dbLabel} (A1 + A2 + A3 + V1)`
                      : "Master audio dBFS peak meter (active during playback)"
                  }
                >
                  <div
                    className="vu-meter"
                    aria-label="Audio level meter"
                    data-testid="transport-vu-meter"
                    data-level={Math.round(level * 100)}
                    data-db={dbLabel}
                  >
                    {Array.from({ length: 10 }).map((_, idx) => {
                      const on = idx < litCount;
                      const zone = idx >= 8 ? "hot" : idx >= 6 ? "warm" : "ok";
                      return (
                        <span
                          key={idx}
                          className={`vu-seg ${zone} ${on ? "on" : ""}`}
                        />
                      );
                    })}
                  </div>
                  <span
                    className={`vu-db-readout ${db >= -3 ? "hot" : db >= -9 ? "warm" : ""}`}
                    data-testid="transport-vu-db"
                  >
                    {dbLabel}
                  </span>
                </div>
              );
            })()}
          </div>
          <div className="transport-time-group">
            <div className="timecode" data-testid="transport-timecode">
              {formatTc(currentTime)} / {formatTc(trueDur)}
            </div>
            <button
              type="button"
              className="transport-icon-btn"
              disabled={
                !timeline ||
                (timeline.video_clips.length === 0 && timeline.overlays.length === 0)
              }
              onClick={handleGrabCoverPng}
              title="Grab current frame as Cover Thumbnail PNG"
              aria-label="Save cover thumbnail PNG"
              data-testid="grab-cover-frame-btn"
            >
              <Camera size={13} />
            </button>
            <button
              type="button"
              className={`transport-icon-btn preview-fullscreen-btn ${fullPage ? "active" : ""}`}
              onClick={() => setFullPage((v) => !v)}
              title={fullPage ? "Exit full-page preview (Esc / F)" : "Full-page video preview (F)"}
              aria-label={fullPage ? "Exit full-page preview" : "Full-page video preview"}
              data-testid="preview-fullscreen-btn"
            >
              {fullPage ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
});

function formatTc(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}
