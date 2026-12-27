import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  Crosshair,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  assetById,
  colorGradeToCssFilter,
  evaluateKeyframeTrack,
  evaluateSpeedRampSourceOffset,
  findActiveClipAt,
  findActiveOverlayClipsAt,
  findActiveOverlaysAt,
  LUT_PRESETS,
  resolveAudioTrackLanes,
  timelineDuration,
  type BlendMode,
  type ChromaKeySpec,
  type InspectionMoment,
  type MediaAsset,
  type RenderedFrameSample,
  type SpatialPin,
  type Timeline,
  type TravelGlobeSceneConfig,
} from "@video-editor/shared";
import { mapSnapshotUrl, mediaUrl } from "../api/studioApi";
import type { TravelGlobeRenderer as TravelGlobeRendererType } from "../scene3d/TravelGlobeRenderer";
import {
  extractGeoMapRequests,
  runCustomCanvasOverlay,
} from "../scene3d/customCanvasRunner";
import { getCachedWaveform } from "../utils/audioWaveformCache";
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
  toggleMute: () => boolean;
}

export interface PinnedTarget extends SpatialPin {
  id: string;
  index: number;
}

interface PreviewCanvasProps {
  timeline: Timeline | null;
  beforeTimeline?: Timeline | null;
  assets: MediaAsset[];
  currentTime: number;
  isPlaying: boolean;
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
  onMovePip?: (clipId: string, x: number, y: number) => void;
  onQuickUploadFiles?: (files: File[]) => Promise<void>;
  onDropAssetOnStage?: (assetId: string) => void;
  onQuickPrompt?: (prompt: string) => void;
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

export const PreviewCanvas = forwardRef<PreviewCanvasHandle, PreviewCanvasProps>(function PreviewCanvas(
  {
    timeline,
    beforeTimeline,
    assets,
    currentTime,
    isPlaying,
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
    onMovePip,
    onQuickUploadFiles,
    onDropAssetOnStage,
    onQuickPrompt,
    duckMultiplier = 0.26,
  },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const extraAudioRef = useRef<HTMLAudioElement | null>(null);
  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const videoCacheRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const mediaErrorRef = useRef<Map<string, { attempts: number; failed: boolean }>>(new Map());
  const mediaRetryTimersRef = useRef<Map<string, number>>(new Map());
  const lastFrameCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const clipSnapshotCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const pendingSeekRef = useRef<Map<string, number>>(new Map());
  const cropCacheRef = useRef<Map<string, BakedCropBox | null>>(new Map());
  const chromaScratchRef = useRef<HTMLCanvasElement | null>(null);
  const adjScratchRef = useRef<HTMLCanvasElement | null>(null);
  const overlayHitsRef = useRef<OverlayHitBox[]>([]);
  const pipHitRef = useRef<OverlayHitBox | null>(null);
  const dragOverlayRef = useRef<{ id: string; x: number; y: number } | null>(null);
  const dragPipRef = useRef<{ id: string; x: number; y: number } | null>(null);
  const globeRendererRef = useRef<TravelGlobeRendererType | null>(null);
  const globeLoadingRef = useRef(false);
  const globeConfigSigRef = useRef<string>("");
  const [pinMode, setPinMode] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  const fullPageScrubRef = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const isScrubbingRef = useRef(isScrubbing);
  isScrubbingRef.current = isScrubbing;
  const seekSeqRef = useRef(seekSeq);
  seekSeqRef.current = seekSeq;
  const lastHandledSeekSeqRef = useRef(seekSeq);
  const lastTickTimeRef = useRef(currentTime);
  const [masterVol, setMasterVol] = useState(0.85);
  const [draggingOverlayId, setDraggingOverlayId] = useState<string | null>(null);
  const [liveOverlayPos, setLiveOverlayPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [draggingPipId, setDraggingPipId] = useState<string | null>(null);
  const [livePipPos, setLivePipPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [hoveredOverlayBox, setHoveredOverlayBox] = useState<OverlayHitBox | null>(null);
  const [hoveredPipBox, setHoveredPipBox] = useState<OverlayHitBox | null>(null);
  const [splitPos, setSplitPos] = useState(0.5);
  const [stageDragKind, setStageDragKind] = useState<"files" | "asset" | null>(null);
  const stageDragDepthRef = useRef(0);
  const draggingSplitRef = useRef(false);
  const renderSceneRef = useRef<
    ((canvas: HTMLCanvasElement, tl: Timeline, atTime: number, captureMode: boolean) => void) | null
  >(null);

  const totalDur = timeline ? Math.max(timelineDuration(timeline), 0.1) : 0;
  const resolvedAudioLanes = resolveAudioTrackLanes(timeline?.audio_clips ?? [], assets);
  const a1AudioClips = resolvedAudioLanes.a1;
  const voiceAudio =
    a1AudioClips.find(
      (a) => currentTime >= a.timeline_start && currentTime <= a.timeline_start + a.duration
    ) ??
    a1AudioClips[0] ??
    null;
  const voiceAudioAsset = voiceAudio ? assetById(assets, voiceAudio.asset_id) : undefined;
  const extraAudioClips = resolvedAudioLanes.extra
    .flatMap((lane) => lane.clips)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const extraAudio =
    extraAudioClips.find(
      (a) => currentTime >= a.timeline_start && currentTime <= a.timeline_start + a.duration
    ) ??
    extraAudioClips[0] ??
    null;
  const extraAudioAsset = extraAudio ? assetById(assets, extraAudio.asset_id) : undefined;
  const a2AudioClips = resolvedAudioLanes.a2;
  const primaryAudio =
    a2AudioClips.find(
      (a) => currentTime >= a.timeline_start && currentTime <= a.timeline_start + a.duration
    ) ??
    a2AudioClips[0] ??
    (a1AudioClips.length > 0 || extraAudioClips.length > 0 ? null : timeline?.audio_clips[0] ?? null);
  const primaryAudioAsset = primaryAudio
    ? assetById(assets, primaryAudio.asset_id)
    : undefined;

  const snapshotVideoToCanvas = (
    cache: Map<string, HTMLCanvasElement>,
    key: string,
    vid: HTMLVideoElement
  ) => {
    if (vid.readyState < 2 || vid.videoWidth <= 0 || vid.videoHeight <= 0) return;
    let buf = cache.get(key);
    if (!buf) {
      buf = document.createElement("canvas");
      cache.set(key, buf);
    }
    if (buf.width !== vid.videoWidth || buf.height !== vid.videoHeight) {
      buf.width = vid.videoWidth;
      buf.height = vid.videoHeight;
    }
    const bctx = buf.getContext("2d");
    if (bctx) {
      try {
        bctx.drawImage(vid, 0, 0, buf.width, buf.height);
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

  // Clear pending media retry timers on unmount
  useEffect(() => {
    return () => {
      for (const timerId of mediaRetryTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      mediaRetryTimersRef.current.clear();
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
    if (!timeline) return;
    const scheduleMediaRetry = (src: string, kind: "video" | "image") => {
      const prev = mediaErrorRef.current.get(src) ?? { attempts: 0, failed: false };
      const attempts = prev.attempts + 1;
      mediaErrorRef.current.set(src, { attempts, failed: true });
      setImgLoadTick((n) => n + 1);
      if (attempts > 4 || mediaRetryTimersRef.current.has(src)) return;
      const delayMs = Math.min(8000, 1200 * Math.pow(2, attempts - 1));
      const timerId = window.setTimeout(() => {
        mediaRetryTimersRef.current.delete(src);
        if (kind === "video") {
          videoCacheRef.current.delete(src);
        } else {
          imgCacheRef.current.delete(src);
        }
        setMediaRetryTick((n) => n + 1);
      }, delayMs);
      mediaRetryTimersRef.current.set(src, timerId);
    };

    for (const clip of timeline.video_clips) {
      const asset = assetById(assets, clip.asset_id);
      if (!asset) continue;
      if (asset.kind === "video") {
        const vSrc = mediaUrl(asset.proxy_path || asset.path);
        if (vSrc && !videoCacheRef.current.has(vSrc)) {
          const vid = document.createElement("video");
          vid.crossOrigin = "anonymous";
          vid.muted = true;
          vid.playsInline = true;
          vid.preload = "auto";
          const markReady = () => {
            mediaErrorRef.current.delete(vSrc);
            snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
            setImgLoadTick((n) => n + 1);
          };
          vid.onloadeddata = markReady;
          vid.oncanplay = markReady;
          vid.onerror = () => {
            scheduleMediaRetry(vSrc, "video");
          };
          vid.onseeked = () => {
            // 1. Freeze freshly decoded frame into lastFrameCache so future seeks NEVER flash back to 0:00 thumb!
            snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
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
          vid.src = vSrc;
          videoCacheRef.current.set(vSrc, vid);
        }
      }
      const targetPath =
        asset.kind === "video"
          ? asset.thumb_path
          : asset.proxy_path || asset.thumb_path;
      const src = mediaUrl(targetPath);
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
        if (imgCacheRef.current.has(src)) continue;
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => setImgLoadTick((n) => n + 1);
        img.src = src;
        imgCacheRef.current.set(src, img);
      }
    }
  }, [timeline, assets, mediaRetryTick]);

  // Playback loop (60fps requestAnimationFrame) — pauses clock while scrubbing & honors every explicit seek!
  useEffect(() => {
    if (!isPlaying || !timeline || totalDur <= 0.1) return;
    let raf = 0;
    let last = performance.now();
    let localTime = currentTimeRef.current >= totalDur - 0.08 ? 0 : currentTimeRef.current;
    lastTickTimeRef.current = localTime;
    lastHandledSeekSeqRef.current = seekSeqRef.current;

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;

      // While the user is actively dragging/scrubbing the timeline, yield 100% control to their pointer!
      if (isScrubbingRef.current) {
        localTime = Math.max(0, Math.min(totalDur, currentTimeRef.current));
        lastTickTimeRef.current = localTime;
        lastHandledSeekSeqRef.current = seekSeqRef.current;
        raf = requestAnimationFrame(tick);
        return;
      }

      // If user clicked the ruler/clip or jumped cuts while playing, immediately re-anchor to their seek!
      if (
        seekSeqRef.current !== lastHandledSeekSeqRef.current ||
        Math.abs(currentTimeRef.current - lastTickTimeRef.current) > 0.001
      ) {
        localTime = Math.max(0, Math.min(totalDur, currentTimeRef.current));
        lastHandledSeekSeqRef.current = seekSeqRef.current;
      }

      localTime += dt;
      if (localTime >= totalDur) {
        lastTickTimeRef.current = 0;
        onTimeChange(0);
        onTogglePlay();
        return;
      }
      lastTickTimeRef.current = localTime;
      onTimeChange(localTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, totalDur]);

  // Bug-bash fix: cleanly stop & reset audio/video whenever switching projects!
  useEffect(() => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        // ignore
      }
    }
    for (const vid of videoCacheRef.current.values()) {
      vid.pause();
      vid.muted = true;
    }
    pendingSeekRef.current.clear();
  }, [timeline?.id, primaryAudioAsset?.path]);

  // Sync soundtrack HTML5 <audio> cleanly without 60fps thrashing (also handles V1 speech ducking!)
  const activeClipNow = timeline ? findActiveClipAt(timeline, currentTime, 1) : null;
  const activeClipAsset = activeClipNow
    ? assetById(assets, activeClipNow.asset_id)
    : undefined;
  const isTrackMuted = (key: string): boolean => Boolean(timeline?.track_states?.[key]?.muted);
  const v1Muted = isTrackMuted("V1");
  const a1Muted = isTrackMuted("A1");
  const a2Muted = isTrackMuted("A2");
  const extraAudioTrackMuted = extraAudio ? isTrackMuted(`A${extraAudio.track}`) : false;

  const v1HasLiveSpeech = Boolean(
    !v1Muted &&
      activeClipNow &&
      activeClipAsset?.kind === "video" &&
      activeClipAsset.has_audio &&
      activeClipNow.volume > 0.05
  );

  const computeVoiceActive = (t: number): boolean => {
    if (a1Muted || !voiceAudio || !voiceAudioAsset) return false;
    const rel = t - voiceAudio.timeline_start;
    return rel >= 0 && rel <= voiceAudio.duration;
  };

  const computeEnvelopeGain = (
    clip: NonNullable<typeof primaryAudio>,
    t: number,
    duckFactor = 1.0
  ): number => {
    const rel = t - clip.timeline_start;
    if (rel < 0 || rel > clip.duration) return 0;
    let env = 1;
    if (clip.fade_in > 0.02 && rel < clip.fade_in) {
      env *= Math.max(0, rel / clip.fade_in);
    }
    const rem = clip.duration - rel;
    if (clip.fade_out > 0.02 && rem < clip.fade_out) {
      env *= Math.max(0, rem / clip.fade_out);
    }
    const baseGain = evaluateKeyframeTrack(clip.volume_keyframes, rel, clip.volume);
    return Math.min(1, Math.max(0, baseGain * masterVol * duckFactor * env));
  };

  const computeLiveAudioGain = (t: number): number => {
    if (!primaryAudio || a2Muted) return 0;
    const speechActive = v1HasLiveSpeech || computeVoiceActive(t);
    const duckFactor = speechActive && primaryAudio.duck_under_speech ? duckMultiplier : 1.0;
    return computeEnvelopeGain(primaryAudio, t, duckFactor);
  };

  useEffect(() => {
    const el = audioRef.current;
    if (el && primaryAudio && primaryAudioAsset) {
      el.muted = muted || a2Muted;
      el.volume = computeLiveAudioGain(currentTime);
    }
    const vel = voiceAudioRef.current;
    if (vel && voiceAudio && voiceAudioAsset) {
      vel.muted = muted || a1Muted;
      vel.volume = a1Muted ? 0 : computeEnvelopeGain(voiceAudio, currentTime, 1.0);
    }
    const eel = extraAudioRef.current;
    if (eel && extraAudio && extraAudioAsset) {
      eel.muted = muted || extraAudioTrackMuted;
      eel.volume = extraAudioTrackMuted ? 0 : computeEnvelopeGain(extraAudio, currentTime, 1.0);
    }
  }, [muted, a1Muted, a2Muted, extraAudioTrackMuted, masterVol, primaryAudio, primaryAudioAsset, voiceAudio, voiceAudioAsset, extraAudio, extraAudioAsset, v1HasLiveSpeech, currentTime, duckMultiplier]);

  useEffect(() => {
    const syncTrackEl = (
      el: HTMLAudioElement | null,
      clip: NonNullable<typeof primaryAudio> | null,
      asset: NonNullable<typeof primaryAudioAsset> | null | undefined
    ) => {
      if (!el || !clip || !asset) return;
      const relTime = currentTime - clip.timeline_start;
      const inWindow = relTime >= 0 && relTime <= clip.duration;
      const targetT = Math.max(0, relTime + clip.source_in);
      if (isPlaying && !isScrubbing && inWindow) {
        if (Math.abs(el.currentTime - targetT) > 0.25) {
          try {
            el.currentTime = targetT;
          } catch {
            // ignore before metadata load
          }
        }
        if (el.paused) void el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
        if (inWindow && Math.abs(el.currentTime - targetT) > 0.2) {
          try {
            el.currentTime = targetT;
          } catch {
            // ignore
          }
        }
      }
    };
    syncTrackEl(audioRef.current, primaryAudio, primaryAudioAsset);
    syncTrackEl(voiceAudioRef.current, voiceAudio, voiceAudioAsset);
    syncTrackEl(extraAudioRef.current, extraAudio, extraAudioAsset);

    // Pause any non-active cached <video> elements so audio never bleeds across cuts
    const activeVideoSrcs = new Set<string>();
    if (!v1Muted && activeClipAsset?.kind === "video") {
      const s = mediaUrl(activeClipAsset.proxy_path || activeClipAsset.path);
      if (s) activeVideoSrcs.add(s);
    }
    if (timeline) {
      for (const ovClip of findActiveOverlayClipsAt(timeline, currentTime)) {
        if (timeline.track_states?.[`V${ovClip.track}`]?.muted) continue;
        const a = assetById(assets, ovClip.asset_id);
        if (a?.kind === "video") {
          const s = mediaUrl(a.proxy_path || a.path);
          if (s) activeVideoSrcs.add(s);
        }
      }
    }
    for (const [src, vid] of videoCacheRef.current.entries()) {
      if (!isPlaying || !activeVideoSrcs.has(src)) {
        if (!vid.paused) vid.pause();
        vid.muted = true;
      }
    }
  }, [isPlaying, isScrubbing, currentTime, v1Muted, timeline, assets, primaryAudio, primaryAudioAsset, voiceAudio, voiceAudioAsset, extraAudio, extraAudioAsset, activeClipAsset]);

  // Synchronous play toggle inside user gesture so browser autoplay ALWAYS unlocks sound!
  const handlePlayButtonClick = () => {
    const nextPlaying = !isPlaying;
    if (nextPlaying) {
      const tPlay = currentTime >= totalDur ? 0 : currentTime;
      const el = audioRef.current;
      if (el && primaryAudio && primaryAudioAsset) {
        const target = Math.max(0, tPlay - primaryAudio.timeline_start + primaryAudio.source_in);
        try {
          el.currentTime = target;
        } catch {
          // ignore
        }
        el.muted = muted || a2Muted;
        el.volume = computeLiveAudioGain(tPlay);
        if (!a2Muted && tPlay >= primaryAudio.timeline_start && tPlay <= primaryAudio.timeline_start + primaryAudio.duration) {
          void el.play().catch(() => {});
        }
      }
      const vel = voiceAudioRef.current;
      if (vel && voiceAudio && voiceAudioAsset) {
        const vTarget = Math.max(0, tPlay - voiceAudio.timeline_start + voiceAudio.source_in);
        try {
          vel.currentTime = vTarget;
        } catch {
          // ignore
        }
        vel.muted = muted || a1Muted;
        vel.volume = a1Muted ? 0 : computeEnvelopeGain(voiceAudio, tPlay, 1.0);
        if (!a1Muted && tPlay >= voiceAudio.timeline_start && tPlay <= voiceAudio.timeline_start + voiceAudio.duration) {
          void vel.play().catch(() => {});
        }
      }
      const eel = extraAudioRef.current;
      if (eel && extraAudio && extraAudioAsset) {
        const eTarget = Math.max(0, tPlay - extraAudio.timeline_start + extraAudio.source_in);
        try {
          eel.currentTime = eTarget;
        } catch {
          // ignore
        }
        eel.muted = muted || extraAudioTrackMuted;
        eel.volume = extraAudioTrackMuted ? 0 : computeEnvelopeGain(extraAudio, tPlay, 1.0);
        if (!extraAudioTrackMuted && tPlay >= extraAudio.timeline_start && tPlay <= extraAudio.timeline_start + extraAudio.duration) {
          void eel.play().catch(() => {});
        }
      }
      if (!v1Muted && activeClipNow && activeClipAsset?.kind === "video") {
        const vSrc = mediaUrl(activeClipAsset.proxy_path || activeClipAsset.path);
        const vid = videoCacheRef.current.get(vSrc);
        if (vid) {
          vid.muted = muted || activeClipNow.volume <= 0.05;
          vid.volume = Math.min(1, Math.max(0, activeClipNow.volume * masterVol));
          void vid.play().catch(() => {});
        }
      }
    } else {
      audioRef.current?.pause();
      voiceAudioRef.current?.pause();
      extraAudioRef.current?.pause();
      for (const vid of videoCacheRef.current.values()) {
        vid.pause();
      }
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
          if (allowLiveVideoControl && allowLive && vid.readyState >= 1) {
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
            const liveInstSpeed = targetClip.speed_ramp?.points?.length
              ? Math.max(0.25, Math.min(4.0, evaluateKeyframeTrack(targetClip.speed_ramp.points, localElapsed, speed)))
              : speed;
            // Frame-accurate (~1 frame) seek when paused/scrubbing; gentle tolerance during smooth playback
            const seekTol = !isPlaying
              ? 0.03
              : targetClip.reverse || targetClip.freeze_frame
              ? 0.08
              : 0.28;
            scheduleVideoSeek(vSrc, vid, targetT, seekTol);
            if (targetClip.freeze_frame || targetClip.reverse) {
              if (!vid.paused) vid.pause();
              vid.muted = true;
            } else if (isPlaying && vid.paused) {
              vid.playbackRate = liveInstSpeed;
              vid.muted = muted || targetClip.volume <= 0.05;
              vid.volume = Math.min(1, Math.max(0, targetClip.volume * masterVol));
              void vid.play().catch(() => {});
            } else if (isPlaying) {
              if (Math.abs(vid.playbackRate - liveInstSpeed) > 0.08) {
                vid.playbackRate = liveInstSpeed;
              }
              vid.muted = muted || targetClip.volume <= 0.05;
              vid.volume = Math.min(1, Math.max(0, targetClip.volume * masterVol));
            } else if (!isPlaying && !vid.paused) {
              vid.pause();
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
            // Keep per-video & per-clip frame caches fresh so seeking NEVER flashes back to 0:00 thumb!
            if (allowLiveVideoControl && allowLive) {
              snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
              snapshotVideoToCanvas(clipSnapshotCacheRef.current, targetClip.id, vid);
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
                const r = new TravelGlobeRenderer(cw, ch, "/textures/earth");
                globeRendererRef.current = r;
                return r.waitUntilReady();
              })
              .then(() => setImgLoadTick((k) => k + 1))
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
          ctx.filter = "blur(24px) brightness(0.65)";
          const bgScale = Math.max(cw / srcW, ch / srcH);
          const bgW = srcW * bgScale;
          const bgH = srcH * bgScale;
          ctx.drawImage(
            drawSource,
            srcX,
            srcY,
            srcW,
            srcH,
            (cw - bgW) / 2,
            (ch - bgH) / 2,
            bgW,
            bgH
          );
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
      const transDur = clip.transition_in !== "cut" ? Math.max(0.25, clip.transition_sec || 0.4) : 0;

      if (prevClip && transDur > 0 && elapsedInClip >= 0 && elapsedInClip < transDur) {
        const rawTp = Math.min(1, Math.max(0, elapsedInClip / transDur));
        const tp = 0.5 - 0.5 * Math.cos(Math.PI * rawTp);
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
        } else if (clip.transition_in === "slide_up") {
          ctx.save();
          ctx.translate(0, -tp * ch);
          drawClipVisual(prevClip, prevEndTime, false);
          ctx.restore();
          ctx.save();
          ctx.translate(0, (1 - tp) * ch);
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
          drawClipVisual(prevClip, prevEndTime, false);
          const zScale = 0.88 + 0.12 * tp;
          ctx.save();
          ctx.globalAlpha = tp;
          ctx.translate(cw / 2, ch / 2);
          ctx.scale(zScale, zScale);
          ctx.translate(-cw / 2, -ch / 2);
          drawClipVisual(clip, currentTime, true);
          ctx.restore();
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
          if (allowLive && vSrc !== v1Src && vid.readyState >= 1) {
            const v2Spd = v2Clip.speed || 1;
            const v2RampedOffset = evaluateSpeedRampSourceOffset(v2Clip.speed_ramp, localT, v2Spd);
            const v2Target = v2Clip.freeze_frame
              ? v2Clip.source_in
              : v2Clip.reverse
              ? Math.max(0, v2Clip.source_in + (v2Clip.duration - localT) * v2Spd)
              : v2Clip.source_in + v2RampedOffset;
            scheduleVideoSeek(vSrc, vid, v2Target, isPlaying ? 0.28 : 0.04);
            if (v2Clip.freeze_frame || v2Clip.reverse) {
              if (!vid.paused) vid.pause();
              vid.muted = true;
            } else if (isPlaying) {
              const v2InstSpeed = v2Clip.speed_ramp?.points?.length
                ? Math.max(0.25, Math.min(4.0, evaluateKeyframeTrack(v2Clip.speed_ramp.points, localT, v2Spd)))
                : v2Spd;
              if (Math.abs(vid.playbackRate - v2InstSpeed) > 0.08) {
                vid.playbackRate = v2InstSpeed;
              }
              vid.muted = muted || v2Clip.volume <= 0.05;
              vid.volume = Math.min(1, Math.max(0, v2Clip.volume * masterVol));
              if (vid.paused) void vid.play().catch(() => {});
            } else if (!vid.paused) {
              vid.pause();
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

        const drawCoverInto = (x: number, y: number, rw: number, rh: number) => {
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
          const effScale = evaluateKeyframeTrack(
            v2Clip.keyframes?.scale,
            localT,
            v2Clip.motion.end_scale || 1
          );
          const isPip = layout === "pip" || effScale <= 0.65;
          if (isPip) {
            const s = Math.min(0.55, Math.max(0.18, effScale || 0.34));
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

    // Render active programmatic animated overlays (100% matching graphics.rs!)
    // Z-order: full-frame custom_canvas scenes (0) -> transparent graphics/VFX (1) -> transition stingers (2)
    if (!captureMode && !pipHitFound) pipHitRef.current = null;
    const overlayZRank = (ov: { kind: string; render_code?: string | null }) => {
      if (ov.kind === "stinger_wipe") return 4;
      if (ov.kind === "subtitle") return 3;
      if (ov.kind === "viewfinder") return 2;
      if (ov.kind === "custom_canvas" && typeof ov.render_code === "string") {
        if (/fx\.stinger\s*\(/.test(ov.render_code)) return 4;
        if (/fx\.(subtitleBar|wordCaption|wordPop)\s*\(/.test(ov.render_code)) return 3;
        if (/fx\.(sourceCredit|docHeader|chapterRail)\s*\(/.test(ov.render_code)) return 2;
        if (/fx\.(paperBg|auroraBg)\s*\(/.test(ov.render_code)) return 0;
      }
      return 1;
    };
    const activeOverlays = [...findActiveOverlaysAt(timeline, currentTime)].sort(
      (a, b) => overlayZRank(a) - overlayZRank(b)
    );
    const nextHits: OverlayHitBox[] = [];
    for (const rawOv of activeOverlays) {
      const ov =
        liveOverlayPos && liveOverlayPos.id === rawOv.id
          ? { ...rawOv, x: liveOverlayPos.x, y: liveOverlayPos.y }
          : rawOv;
      const elapsed = currentTime - ov.timeline_start;
      const remain = ov.timeline_start + ov.duration - currentTime;
      const inP = 1 - Math.pow(1 - Math.min(1, Math.max(0, elapsed / 0.45)), 3);
      const outA = 1 - Math.pow(1 - Math.min(1, Math.max(0, remain / 0.28)), 3);
      const alpha = Math.min(1, inP * outA);
      const scaleFactor = cw / 1280;
      const accent = ov.accent_color || "#6c8cff";

      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha);

      if (ov.kind === "spotlight") {
        const bw = (ov.box_width ?? 0.3) * cw;
        const bh = (ov.box_height ?? 0.24) * ch;
        const bx = ov.x * cw - bw / 2;
        const by = ov.y * ch - bh / 2;
        nextHits.push({ id: ov.id, x0: bx / cw, y0: by / ch, x1: (bx + bw) / cw, y1: (by + bh) / ch });
        // Dim surround outside spotlight box using evenodd path
        ctx.fillStyle = "rgba(4,6,12,0.38)";
        ctx.beginPath();
        ctx.rect(0, 0, cw, ch);
        ctx.roundRect(bx, by, bw, bh, 12 * scaleFactor);
        ctx.fill("evenodd");

        ctx.strokeStyle = accent;
        ctx.lineWidth = 4 * scaleFactor;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 12 * scaleFactor);
        ctx.stroke();

        if (ov.text.trim()) {
          const lpx = Math.round(26 * scaleFactor);
          ctx.font = `700 ${lpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
          const tw = ctx.measureText(ov.text).width;
          const pw = tw + 28 * scaleFactor;
          const ph = lpx + 16 * scaleFactor;
          const px = Math.min(cw - pw - 12, Math.max(12, ov.x * cw - pw / 2));
          const py = by > ph + 16 ? by - ph - 10 : Math.min(ch - ph - 10, by + bh + 10);
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.roundRect(px, py, pw, ph, 8 * scaleFactor);
          ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(ov.text, px + pw / 2, py + ph / 2);
        }
        ctx.restore();
        continue;
      }

      // 0. Universal Programmable Custom Canvas2D Animation (motion graphics, explainers, charts, maps, VFX)
      if (ov.kind === "custom_canvas" && ov.render_code) {
        const assetImgMap = new Map<string, HTMLImageElement>();
        for (const a of assets) {
          if (a.kind !== "photo" && a.kind !== "video") continue;
          const tp =
            a.kind === "video" ? a.thumb_path : a.proxy_path || a.thumb_path || a.path;
          const loaded = tp ? imgCacheRef.current.get(mediaUrl(tp)) : undefined;
          if (loaded && loaded.complete && loaded.naturalWidth > 0) {
            assetImgMap.set(a.id, loaded);
          }
        }
        for (const req of extractGeoMapRequests(ov.render_code)) {
          const loaded = imgCacheRef.current.get(
            mapSnapshotUrl(req.lat, req.lon, req.zoom, req.style)
          );
          if (loaded && loaded.complete && loaded.naturalWidth > 0) {
            assetImgMap.set(req.key, loaded);
          }
        }
        runCustomCanvasOverlay(ctx, ov, cw, ch, elapsed, assetImgMap);
        ctx.restore();
        continue;
      }

      // 1. Kinetic Opening / Brand Intro Animation (matches graphics.rs!)
      if (ov.kind === "kinetic_intro") {
        const ringP = 1 - Math.pow(1 - Math.min(1, elapsed / 0.95), 3);
        const springT = Math.min(1, Math.max(0, (elapsed - 0.1) / 0.45));
        const c1 = 1.70158;
        const spring = 1 + (c1 + 1) * Math.pow(springT - 1, 3) + c1 * Math.pow(springT - 1, 2);
        const subP = 1 - Math.pow(1 - Math.min(1, Math.max(0, (elapsed - 0.32) / 0.4)), 3);

        // Dark radial studio veil
        const rGrad = ctx.createRadialGradient(cw / 2, ch / 2, ch * 0.08, cw / 2, ch / 2, cw * 0.65);
        rGrad.addColorStop(0, "rgba(8,11,18,0.68)");
        rGrad.addColorStop(1, "rgba(6,8,14,0.92)");
        ctx.fillStyle = rGrad;
        ctx.fillRect(0, 0, cw, ch);

        // Expanding concentric geometric vector rings
        const baseR = ch * 0.24 * (0.45 + 0.7 * ringP);
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2.5 * scaleFactor;
        ctx.beginPath();
        ctx.arc(cw / 2, ch / 2, baseR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.save();
        ctx.strokeStyle = "rgba(255,255,255,0.38)";
        ctx.setLineDash([18 * scaleFactor, 12 * scaleFactor]);
        ctx.lineWidth = 1.8 * scaleFactor;
        ctx.translate(cw / 2, ch / 2);
        ctx.rotate(elapsed * 0.7);
        ctx.beginPath();
        ctx.arc(0, 0, baseR * 1.38, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Animated geometric corner brackets snapping inward
        const m = (70 + (1 - inP) * 60) * scaleFactor;
        const arm = 34 * scaleFactor;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3 * scaleFactor;
        const corners: Array<[number, number, number, number]> = [
          [m, m, 1, 1],
          [cw - m, m, -1, 1],
          [m, ch - m, 1, -1],
          [cw - m, ch - m, -1, -1],
        ];
        for (const [ox, oy, sx, sy] of corners) {
          ctx.beginPath();
          ctx.moveTo(ox + sx * arm, oy);
          ctx.lineTo(ox, oy);
          ctx.lineTo(ox, oy + sy * arm);
          ctx.stroke();
        }

        // Elastic slam-in title + hairline + subtext
        const label = ov.text.trim() || "INTRO";
        const fpx = Math.round(Math.max(42, ov.font_size * 1.25) * scaleFactor * (0.78 + 0.22 * spring));
        ctx.font = `800 ${fpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = ov.color || "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const ty = ch / 2 - (1 - spring) * 26 * scaleFactor;
        ctx.fillText(label, cw / 2, ty);

        const ruleP = 1 - Math.pow(1 - Math.min(1, Math.max(0, (elapsed - 0.14) / 0.42)), 3);
        const halfRule = cw * 0.22 * ruleP;
        const ruleY = ch / 2 + fpx * 0.56;
        ctx.fillStyle = accent;
        ctx.fillRect(cw / 2 - halfRule, ruleY, halfRule * 2, 3 * scaleFactor);

        if (ov.subtext && ov.subtext.trim()) {
          ctx.globalAlpha = Math.max(0, alpha * subP);
          ctx.font = `500 ${Math.round(fpx * 0.34)}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = "rgba(255, 255, 255, 0.74)";
          ctx.fillText(ov.subtext, cw / 2, ruleY + fpx * 0.48 + (1 - subP) * 12);
        }
        ctx.restore();
        continue;
      }

      // 2. 3-Layer Geometric Stinger Wipe ("承上启下过场小动画" — matches graphics.rs!)
      if (ov.kind === "stinger_wipe") {
        const p = Math.min(1, Math.max(0, elapsed / Math.max(0.25, ov.duration)));
        const skew = cw * 0.16;
        const ribbons: Array<[string, number, number]> = [
          [accent, 0.0, 0.42],
          ["rgba(245,248,255,0.95)", 0.1, 0.16],
          ["rgba(12,16,26,0.98)", 0.16, 0.48],
        ];
        ctx.globalAlpha = 1;
        for (const [col, delay, widthFrac] of ribbons) {
          const lp = Math.min(1, Math.max(0, (p - delay) / Math.max(0.1, 1 - delay)));
          const eased = lp < 0.5 ? 4 * lp * lp * lp : 1 - Math.pow(-2 * lp + 2, 3) / 2;
          const rw = cw * widthFrac;
          const headX = -skew + eased * (cw + rw + skew * 2);
          const tailX = headX - rw;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.moveTo(tailX, 0);
          ctx.lineTo(headX, 0);
          ctx.lineTo(headX - skew, ch);
          ctx.lineTo(tailX - skew, ch);
          ctx.closePath();
          ctx.fill();
        }
        if (ov.text.trim() && p > 0.22 && p < 0.78) {
          const peak = 1 - Math.min(1, Math.abs(p - 0.5) / 0.28);
          ctx.globalAlpha = 1 - Math.pow(1 - peak, 3);
          const fpx = Math.round(Math.max(46, ov.font_size) * scaleFactor);
          ctx.font = `800 ${fpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(ov.text, cw / 2, ch / 2);
        }
        ctx.restore();
        continue;
      }

      // 3. Editorial Chapter Bumper ("章节过场动画" — matches graphics.rs!)
      if (ov.kind === "chapter_bumper") {
        const fillP = Math.min(1, Math.max(0, elapsed / Math.max(0.3, ov.duration)));
        const bandH = ch * 0.36;
        const bandY = (ch - bandH) / 2;
        const bandW = cw * inP;
        const bandX = (cw - bandW) / 2;
        ctx.fillStyle = "rgba(10,13,22,0.86)";
        ctx.fillRect(bandX, bandY, bandW, bandH);
        ctx.fillStyle = accent;
        ctx.fillRect(bandX, bandY, bandW, 2);
        ctx.fillRect(bandX, bandY + bandH - 2, bandW, 2);

        const rm = cw * 0.18;
        const rw = cw - rm * 2;
        const ry = bandY + bandH - 24 * scaleFactor;
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(rm, ry, rw, 4 * scaleFactor);
        ctx.fillStyle = accent;
        ctx.fillRect(rm, ry, rw * fillP, 4 * scaleFactor);

        const fpx = Math.round(Math.max(48, ov.font_size * 1.15) * scaleFactor);
        ctx.font = `800 ${fpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const ty = ch / 2 - (ov.subtext ? fpx * 0.24 : 0) + (1 - inP) * 18;
        ctx.fillText(ov.text.trim() || "NEXT CHAPTER", cw / 2, ty);
        if (ov.subtext && ov.subtext.trim()) {
          ctx.font = `500 ${Math.round(fpx * 0.38)}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = "rgba(255, 255, 255, 0.74)";
          ctx.fillText(ov.subtext, cw / 2, ty + fpx * 0.72);
        }
        ctx.restore();
        continue;
      }

      // 4. Animated Multi-Node Route Progress ("承上启下路线进度条" — matches graphics.rs!)
      if (ov.kind === "route_progress") {
        const travelP = 1 - Math.pow(1 - Math.min(1, Math.max(0, (elapsed - 0.15) / Math.max(0.3, ov.duration * 0.65))), 3);
        const capW = cw * 0.82;
        const capH = 92 * scaleFactor;
        const rx = (cw - capW) / 2;
        const ry = Math.min(ch - capH - 12, Math.max(12, ov.y * ch - capH / 2));
        nextHits.push({ id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + capW) / cw, y1: (ry + capH) / ch });

        ctx.fillStyle = "rgba(10,14,24,0.82)";
        ctx.beginPath();
        ctx.roundRect(rx, ry, capW, capH, 14 * scaleFactor);
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.14)";
        ctx.lineWidth = 1;
        ctx.stroke();

        const rawNodes = ov.text
          .split(/\||·|→|->/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 5);
        const nodes = rawNodes.length >= 2 ? rawNodes : ["START", "JOURNEY", "FINALE"];
        const lx = rx + capW * 0.12;
        const rgt = rx + capW * 0.88;
        const lineY = ry + capH * 0.36;
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(lx, lineY - 2, rgt - lx, 4);
        ctx.fillStyle = accent;
        ctx.fillRect(lx, lineY - 2, (rgt - lx) * travelP, 4);

        const nPx = Math.round(18 * scaleFactor);
        ctx.font = `700 ${nPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        nodes.forEach((lbl, idx) => {
          const frac = idx / Math.max(1, nodes.length - 1);
          const nx = lx + (rgt - lx) * frac;
          const reached = travelP + 0.02 >= frac;
          ctx.fillStyle = reached ? accent : "#5a6680";
          ctx.beginPath();
          ctx.arc(nx, lineY, 7 * scaleFactor, 0, Math.PI * 2);
          ctx.fill();
          if (reached) {
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.arc(nx, lineY, 3.2 * scaleFactor, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.fillStyle = reached ? "#ffffff" : "#9aa7c0";
          ctx.fillText(lbl, nx, lineY + 26 * scaleFactor);
        });
        ctx.restore();
        continue;
      }

      // 5. Camera REC Viewfinder HUD ("摄像机取景框特效" — matches graphics.rs!)
      if (ov.kind === "viewfinder") {
        const m = 36 * scaleFactor;
        const arm = 32 * scaleFactor;
        ctx.strokeStyle = "rgba(255,255,255,0.82)";
        ctx.lineWidth = 2.5 * scaleFactor;
        const corners: Array<[number, number, number, number]> = [
          [m, m, 1, 1],
          [cw - m, m, -1, 1],
          [m, ch - m, 1, -1],
          [cw - m, ch - m, -1, -1],
        ];
        for (const [ox, oy, sx, sy] of corners) {
          ctx.beginPath();
          ctx.moveTo(ox + sx * arm, oy);
          ctx.lineTo(ox, oy);
          ctx.lineTo(ox, oy + sy * arm);
          ctx.stroke();
        }
        // Center crosshair
        ctx.strokeStyle = "rgba(255,255,255,0.48)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cw / 2 - 14 * scaleFactor, ch / 2);
        ctx.lineTo(cw / 2 - 4 * scaleFactor, ch / 2);
        ctx.moveTo(cw / 2 + 4 * scaleFactor, ch / 2);
        ctx.lineTo(cw / 2 + 14 * scaleFactor, ch / 2);
        ctx.moveTo(cw / 2, ch / 2 - 14 * scaleFactor);
        ctx.lineTo(cw / 2, ch / 2 - 4 * scaleFactor);
        ctx.moveTo(cw / 2, ch / 2 + 4 * scaleFactor);
        ctx.lineTo(cw / 2, ch / 2 + 14 * scaleFactor);
        ctx.stroke();

        // Smoothly pulsing red REC tally dot + glow halo + live timecode + lens metadata
        const pulse = 0.68 + 0.32 * Math.sin(currentTime * 5.0);
        const hPx = Math.round(18 * scaleFactor);
        ctx.save();
        ctx.globalAlpha = pulse;
        ctx.fillStyle = "rgba(255,68,92,0.32)";
        ctx.beginPath();
        ctx.arc(m + 20 * scaleFactor, m + 20 * scaleFactor, 11 * scaleFactor, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ff445c";
        ctx.beginPath();
        ctx.arc(m + 20 * scaleFactor, m + 20 * scaleFactor, 6 * scaleFactor, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.font = `700 ${hPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#ffffff";
        ctx.fillText("REC", m + 34 * scaleFactor, m + 20 * scaleFactor);

        const mins = Math.floor(currentTime / 60);
        const secs = Math.floor(currentTime % 60);
        const frms = Math.floor((currentTime % 1) * 30);
        const tc = `00:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frms).padStart(2, "0")}`;
        ctx.textAlign = "right";
        ctx.fillStyle = accent;
        ctx.fillText(tc, cw - m - 14 * scaleFactor, m + 20 * scaleFactor);

        ctx.textAlign = "left";
        ctx.fillStyle = "rgba(220,232,252,0.82)";
        ctx.fillText(ov.text.trim() || "24MM · F/1.8 · 4K", m + 14 * scaleFactor, ch - m - 16 * scaleFactor);
        ctx.restore();
        continue;
      }

      // Compute dynamic display text (StatCounter roll-up or Typewriter reveal)
      let visibleText = ov.text;
      if (ov.kind === "stat_counter") {
        const match = ov.text.match(/(\d+(?:\.\d+)?)/);
        if (match && match.index !== undefined) {
          const target = parseFloat(match[1]!);
          const dec = match[1]!.includes(".") ? match[1]!.split(".")[1]!.length : 0;
          const pNum = 1 - Math.pow(1 - Math.min(1, elapsed / 0.9), 3);
          const cur = (target * pNum).toFixed(dec);
          visibleText =
            ov.text.slice(0, match.index) +
            cur +
            ov.text.slice(match.index + match[1]!.length);
        }
      } else if (ov.animation === "typewriter") {
        const rev = Math.min(1, elapsed / Math.min(1.1, ov.duration * 0.42));
        const n = Math.max(1, Math.ceil(ov.text.length * rev));
        const blink = Math.floor(elapsed * 3.2) % 2 === 0;
        visibleText = ov.text.slice(0, n) + (rev < 1 || blink ? "|" : "");
      }

      const animY =
        ov.animation === "slide_up"
          ? ch * 0.03 * (1 - inP)
          : ov.animation === "pop"
          ? ch * 0.015 * Math.cos((Math.min(1, elapsed / 0.3) * Math.PI) / 2)
          : 0;

      const hasSub = Boolean(ov.subtext && ov.subtext.trim());
      let fontPx = Math.round(ov.font_size * scaleFactor);
      let subPx = Math.round(fontPx * 0.46);
      const padX = 24 * scaleFactor;
      const padY = 14 * scaleFactor;
      const stripeW = ov.kind === "lower_third" ? 7 * scaleFactor : 0;
      const stripeGap = ov.kind === "lower_third" ? 16 * scaleFactor : 0;

      // Measure BOTH title (including typewriter cursor) AND subtext, and auto-fit within canvas width!
      ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      let titleW = ctx.measureText(visibleText).width;
      ctx.font = `600 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      let subW = hasSub ? ctx.measureText(ov.subtext!).width : 0;
      const maxInnerW = cw * 0.84 - padX * 2 - stripeW - stripeGap;
      const widest = Math.max(titleW, subW);
      if (widest > maxInnerW && widest > 1) {
        const shrink = maxInnerW / widest;
        fontPx = Math.max(14, Math.round(fontPx * shrink));
        subPx = Math.max(11, Math.round(subPx * shrink));
        ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        titleW = ctx.measureText(visibleText).width;
        ctx.font = `600 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        subW = hasSub ? ctx.measureText(ov.subtext!).width : 0;
      }

      const contentW = Math.max(titleW, subW);
      const subH = hasSub ? subPx * 1.8 : 0;
      const calloutLead = ov.kind === "callout" ? 42 * scaleFactor : 0;
      const rw = contentW + padX * 2 + stripeW + stripeGap + calloutLead;
      const rh = fontPx + subH + padY * 2;
      const cx = Math.min(cw - rw / 2 - 14, Math.max(rw / 2 + 14, ov.x * cw));
      const ty = ov.y * ch + animY;
      const rx = cx - rw / 2;
      const ry = ty - fontPx / 2 - padY;
      nextHits.push({ id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + rw) / cw, y1: (ry + rh) / ch });

      if (ov.kind === "callout") {
        // Refined frosted glass badge + delicate glowing anchor dot & hairline leader
        const dotX = rx + 10 * scaleFactor;
        const dotY = ry + rh / 2;
        const pillX = rx + calloutLead;
        const pillW = rw - calloutLead;

        ctx.save();
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.beginPath();
        ctx.arc(dotX, dotY, 7.5 * scaleFactor, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(dotX, dotY, 4 * scaleFactor, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = "rgba(255,255,255,0.45)";
        ctx.lineWidth = 1.4 * scaleFactor;
        ctx.beginPath();
        ctx.moveTo(dotX + 7.5 * scaleFactor, dotY);
        ctx.lineTo(pillX, dotY);
        ctx.stroke();

        ctx.shadowColor = "rgba(0,0,0,0.42)";
        ctx.shadowBlur = 18 * scaleFactor;
        ctx.shadowOffsetY = 5 * scaleFactor;
        ctx.fillStyle = ov.bg_color || "rgba(10,12,18,0.72)";
        ctx.beginPath();
        ctx.roundRect(pillX, ry, pillW, rh, 10 * scaleFactor);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = "rgba(255,255,255,0.14)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(pillX + 0.5, ry + 0.5, pillW - 1, rh - 1, 10 * scaleFactor);
        ctx.stroke();

        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = ov.color || "#ffffff";
        ctx.fillText(visibleText, pillX + 16 * scaleFactor, ty);
        if (hasSub) {
          ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
          ctx.fillText(ov.subtext!, pillX + 16 * scaleFactor, ty + fontPx * 0.85);
        }
        ctx.restore();
        continue;
      }

      if (ov.kind === "subtitle") {
        // Editorial frosted dark capsule (Apple TV+ / modern cinema style — zero harsh neon bar)
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.45)";
        ctx.shadowBlur = 20 * scaleFactor;
        ctx.shadowOffsetY = 5 * scaleFactor;
        ctx.fillStyle = "rgba(10,12,16,0.68)";
        ctx.beginPath();
        ctx.roundRect(rx, ry, rw, rh, Math.min(14 * scaleFactor, rh * 0.3));
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = "rgba(255,255,255,0.12)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1, Math.min(14 * scaleFactor, rh * 0.3));
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = ov.color || "#ffffff";
        ctx.fillText(visibleText, cx, ry + rh / 2);
        ctx.restore();
        continue;
      }

      if (ov.kind === "title") {
        // Boxless Cinematic Title: soft feathered radial scrim + crisp floating typography + expanding hairline rule
        // (Matches crates/video-core/src/graphics.rs draw_cinematic_title_frame — zero PowerPoint gray box!)
        const scrimR = Math.max(rw * 0.68, rh * 1.45);
        const scrim = ctx.createRadialGradient(cx, ry + rh * 0.5, scrimR * 0.12, cx, ry + rh * 0.5, scrimR);
        scrim.addColorStop(0, "rgba(6, 8, 12, 0.48)");
        scrim.addColorStop(0.65, "rgba(6, 8, 12, 0.18)");
        scrim.addColorStop(1, "rgba(6, 8, 12, 0)");
        ctx.fillStyle = scrim;
        ctx.fillRect(cx - scrimR, ry + rh * 0.5 - scrimR, scrimR * 2, scrimR * 2);

        const ruleP = 1 - Math.pow(1 - Math.min(1, elapsed / 0.42), 3);
        const halfRule = Math.min(contentW * 0.32, 90 * scaleFactor) * ruleP;
        const ruleY = ty + fontPx * 0.54;
        ctx.fillStyle = accent;
        ctx.globalAlpha *= 0.85;
        ctx.fillRect(cx - halfRule, ruleY, halfRule * 2, Math.max(1.5, 2 * scaleFactor));
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
        ctx.shadowBlur = 18 * scaleFactor;
        ctx.shadowOffsetY = 3 * scaleFactor;
        ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif`;
        ctx.fillStyle = ov.color || "#ffffff";
        ctx.fillText(visibleText, cx, ty);

        if (hasSub) {
          ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif`;
          ctx.fillStyle = "rgba(255, 255, 255, 0.76)";
          ctx.fillText(ov.subtext!, cx, ty + fontPx * 0.94);
        }
        ctx.restore();
        ctx.restore();
        continue;
      }

      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.42)";
      ctx.shadowBlur = 20 * scaleFactor;
      ctx.shadowOffsetY = 6 * scaleFactor;
      ctx.fillStyle = ov.bg_color || "rgba(10,12,18,0.68)";
      ctx.beginPath();
      ctx.roundRect(rx, ry, rw, rh, 11 * scaleFactor);
      ctx.fill();
      ctx.restore();

      // Subtle 1px frosted glass border
      ctx.strokeStyle = "rgba(255,255,255,0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1, 11 * scaleFactor);
      ctx.stroke();

      ctx.textBaseline = "middle";
      if (ov.kind === "lower_third") {
        // Left-aligned inside frosted glass card with subtle vertical accent hairline
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.roundRect(
          rx + 4 * scaleFactor,
          ry + 8 * scaleFactor,
          Math.max(3, 3.5 * scaleFactor),
          Math.max(8, (rh - 16 * scaleFactor) * Math.min(1, elapsed / 0.28)),
          2
        );
        ctx.fill();

        const textLeft = rx + stripeW + stripeGap;
        ctx.textAlign = "left";
        ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = ov.color || "#ffffff";
        ctx.fillText(visibleText, textLeft, ty);

        if (hasSub) {
          ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
          ctx.fillText(ov.subtext!, textLeft, ty + fontPx * 0.85);
        }
      } else {
        // Centered StatCounter with subtle expanding hairline rule
        if (ov.kind === "stat_counter") {
          const ruleP = 1 - Math.pow(1 - Math.min(1, elapsed / 0.4), 3);
          const halfRule = (contentW * 0.36) * ruleP;
          const ruleY = ty + fontPx * 0.56;
          ctx.fillStyle = accent;
          ctx.fillRect(cx - halfRule, ruleY, halfRule * 2, Math.max(2, 2 * scaleFactor));
        }

        ctx.textAlign = "center";
        ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = ov.color || "#ffffff";
        ctx.fillText(visibleText, cx, ty);

        if (hasSub) {
          ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = "rgba(255, 255, 255, 0.74)";
          ctx.fillText(ov.subtext!, cx, ty + fontPx * 0.92);
        }
      }
      ctx.restore();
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
  };

  renderSceneRef.current = renderSceneOnCanvas;

  // Render active frame + smooth Ken Burns + overlays onto 60fps Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !timeline) return;
    renderSceneOnCanvas(canvas, timeline, currentTime, false);
  }, [timeline, beforeTimeline, assets, currentTime, imgLoadTick, isPlaying, totalDur, muted, masterVol, hasPendingDiff, diffPreviewMode, splitPos, liveOverlayPos, livePipPos]);

  // Expose real-pixel composited strip capture for OpenVideo's Closed-Loop VLM Visual Critic!
  useImperativeHandle(
    ref,
    () => ({
      captureCompositedStrip: async (targetTimeline, moments) => {
        const isVert = targetTimeline.height > targetTimeline.width;
        const capW = isVert ? 540 : 960;
        const capH = isVert ? 960 : 540;
        const off = document.createElement("canvas");
        off.width = capW;
        off.height = capH;

        // Composite a crisp HD 2x2 Contact Sheet so small PiP typography & shadows stay razor-sharp for the VLM Critic!
        const cols = 2;
        const rows = Math.max(1, Math.ceil(moments.length / 2));
        const tileW = isVert ? 360 : 720;
        const tileH = isVert ? 640 : 405;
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
            let vid = videoCacheRef.current.get(vSrc);
            if (!vid) {
              vid = document.createElement("video");
              vid.crossOrigin = "anonymous";
              vid.muted = true;
              vid.playsInline = true;
              vid.preload = "auto";
              vid.src = vSrc;
              videoCacheRef.current.set(vSrc, vid);
            }
            if (vid.readyState < 2) {
              await new Promise<void>((resolve) => {
                let done = false;
                const finish = () => {
                  if (done) return;
                  done = true;
                  vid!.removeEventListener("loadeddata", finish);
                  vid!.removeEventListener("canplay", finish);
                  vid!.removeEventListener("error", finish);
                  resolve();
                };
                vid!.addEventListener("loadeddata", finish, { once: true });
                vid!.addEventListener("canplay", finish, { once: true });
                vid!.addEventListener("error", finish, { once: true });
                setTimeout(finish, 1100);
              });
            }
            if (vid.readyState >= 1) {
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
                    vid!.removeEventListener("seeked", finish);
                    resolve();
                  };
                  vid!.addEventListener("seeked", finish, { once: true });
                  try {
                    vid!.currentTime = clampedT;
                  } catch {
                    finish();
                  }
                  setTimeout(finish, 450);
                });
              }
              snapshotVideoToCanvas(lastFrameCacheRef.current, vSrc, vid);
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

          renderSceneRef.current?.(off, targetTimeline, m.timeSec, true);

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
      toggleMute: () => {
        const nextMuted = !mutedRef.current;
        mutedRef.current = nextMuted;
        setMuted(nextMuted);
        return nextMuted;
      },
    }),
    [assets, timeline, currentTime]
  );

  const isVertical = timeline ? timeline.height > timeline.width : false;
  const canvasW = isVertical ? 540 : 960;
  const canvasH = isVertical ? 960 : 540;

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!timeline) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.min(0.95, Math.max(0.05, (e.clientX - rect.left) / rect.width));
    const ny = Math.min(0.95, Math.max(0.05, (e.clientY - rect.top) / rect.height));
    if (hasPendingDiff && diffPreviewMode === "split" && Math.abs(nx - splitPos) < 0.06) {
      draggingSplitRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (pinMode) {
      onAddPin?.({ x: nx, y: ny, time: currentTime });
      setPinMode(false);
      return;
    }
    if (onMoveOverlay) {
      const hit = [...overlayHitsRef.current]
        .reverse()
        .find((b) => nx >= b.x0 && nx <= b.x1 && ny >= b.y0 && ny <= b.y1);
      if (hit) {
        dragOverlayRef.current = { id: hit.id, x: nx, y: ny };
        setDraggingOverlayId(hit.id);
        window.dispatchEvent(new CustomEvent("cutgraph:select-overlay", { detail: hit.id }));
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }
    if (onMovePip && pipHitRef.current) {
      const pb = pipHitRef.current;
      if (nx >= pb.x0 && nx <= pb.x1 && ny >= pb.y0 && ny <= pb.y1) {
        dragPipRef.current = { id: pb.id, x: nx, y: ny };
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

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (draggingSplitRef.current) {
      setSplitPos(Math.min(0.92, Math.max(0.08, (e.clientX - rect.left) / rect.width)));
      return;
    }
    const drag = dragOverlayRef.current;
    if (drag && onMoveOverlay) {
      const nx = Math.round(Math.min(0.9, Math.max(0.1, (e.clientX - rect.left) / rect.width)) * 100) / 100;
      const ny = Math.round(Math.min(0.9, Math.max(0.1, (e.clientY - rect.top) / rect.height)) * 100) / 100;
      drag.x = nx;
      drag.y = ny;
      setLiveOverlayPos({ id: drag.id, x: nx, y: ny });
      const hit = overlayHitsRef.current.find((b) => b.id === drag.id) ?? null;
      setHoveredOverlayBox(hit);
      return;
    }
    const pipDrag = dragPipRef.current;
    if (pipDrag && onMovePip) {
      const nx = Math.round(Math.min(0.86, Math.max(0.14, (e.clientX - rect.left) / rect.width)) * 100) / 100;
      const ny = Math.round(Math.min(0.86, Math.max(0.14, (e.clientY - rect.top) / rect.height)) * 100) / 100;
      pipDrag.x = nx;
      pipDrag.y = ny;
      setLivePipPos({ id: pipDrag.id, x: nx, y: ny });
      setHoveredPipBox(pipHitRef.current);
      return;
    }
    if (!pinMode) {
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const hit = onMoveOverlay
        ? [...overlayHitsRef.current]
            .reverse()
            .find((b) => nx >= b.x0 && nx <= b.x1 && ny >= b.y0 && ny <= b.y1)
        : undefined;
      setHoveredOverlayBox(hit ?? null);
      if (!hit && onMovePip && pipHitRef.current) {
        const pb = pipHitRef.current;
        setHoveredPipBox(nx >= pb.x0 && nx <= pb.x1 && ny >= pb.y0 && ny <= pb.y1 ? pb : null);
      } else {
        setHoveredPipBox(null);
      }
    }
  };

  const handleCanvasPointerUp = () => {
    draggingSplitRef.current = false;
    if (dragOverlayRef.current) {
      const finalDrag = dragOverlayRef.current;
      dragOverlayRef.current = null;
      setDraggingOverlayId(null);
      setLiveOverlayPos(null);
      if (onMoveOverlay) onMoveOverlay(finalDrag.id, finalDrag.x, finalDrag.y);
    }
    if (dragPipRef.current) {
      const finalPip = dragPipRef.current;
      dragPipRef.current = null;
      setDraggingPipId(null);
      setLivePipPos(null);
      if (onMovePip) onMovePip(finalPip.id, finalPip.x, finalPip.y);
    }
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!timeline || pinMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const hit = [...overlayHitsRef.current]
      .reverse()
      .find((b) => nx >= b.x0 && nx <= b.x1 && ny >= b.y0 && ny <= b.y1);
    if (hit) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("cutgraph:edit-overlay", { detail: hit.id }));
    }
  };

  const jumpCut = (dir: -1 | 1) => {
    if (!timeline) return;
    const v1 = timeline.video_clips
      .filter((c) => c.track === 1)
      .sort((a, b) => a.timeline_start - b.timeline_start);
    if (dir < 0) {
      const prev = [...v1].reverse().find((c) => c.timeline_start < currentTime - 0.15);
      onTimeChange(prev ? prev.timeline_start : 0);
    } else {
      const next = v1.find((c) => c.timeline_start > currentTime + 0.15);
      onTimeChange(next ? next.timeline_start : totalDur);
    }
  };

  return (
    <section
      className={`canvas-zone${fullPage ? " full-page-preview" : ""}`}
      aria-label="Live Video Preview"
      data-fullpage={fullPage ? "true" : "false"}
    >
      {primaryAudioAsset && (
        <audio
          ref={audioRef}
          src={mediaUrl(primaryAudioAsset.path)}
          preload="auto"
        />
      )}
      {voiceAudioAsset && (
        <audio
          ref={voiceAudioRef}
          src={mediaUrl(voiceAudioAsset.path)}
          preload="auto"
        />
      )}
      {extraAudioAsset && (
        <audio
          ref={extraAudioRef}
          src={mediaUrl(extraAudioAsset.path)}
          preload="auto"
        />
      )}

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
            aspectRatio: isVertical ? "9 / 16" : "16 / 9",
            height: isVertical ? "100%" : undefined,
            width: isVertical
              ? undefined
              : fullPage
              ? "min(100%, calc((100vh - 132px) * 16 / 9))"
              : "min(100%, 820px)",
            maxHeight: fullPage ? "calc(100vh - 132px)" : undefined,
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

          {/* Direct Canvas Overlay / PiP Hover & Drag Bounding Guide */}
          {(hoveredOverlayBox || hoveredPipBox) && !pinMode && (() => {
            const box = hoveredOverlayBox || hoveredPipBox!;
            const isPipGuide = !hoveredOverlayBox && Boolean(hoveredPipBox);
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
                <span className="canvas-overlay-guide-pill">
                  {draggingPipId
                    ? "Moving PiP…"
                    : isPipGuide
                    ? "Drag PiP to reposition"
                    : draggingOverlayId
                    ? "Moving graphic…"
                    : "Drag to move · Double-click to edit"}
                </span>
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
                {onQuickPrompt && assets.length > 0 && (
                  <div className="stage-starter-prompts">
                    <button
                      type="button"
                      className="quick-chip"
                      onClick={() =>
                        onQuickPrompt(
                          "Assemble a 20s highlight cut from my media with beat-synced cuts and a clean opening title."
                        )
                      }
                    >
                      Auto-Assemble Highlight Cut
                    </button>
                  </div>
                )}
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

      {fullPage && totalDur > 0 && (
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
            onClick={() => setPinMode((v) => !v)}
            title="Click anywhere on the video frame to zoom or direct the agent spatially"
          >
            <Crosshair size={13} />
            <span className="transport-pin-label">{pinMode ? "Click Frame…" : "Pin Target"}</span>
          </button>
        </div>

        <div className="transport-center">
          <button
            className="transport-icon-btn"
            onClick={() => jumpCut(-1)}
            aria-label="Previous cut"
            title="Previous cut"
          >
            <SkipBack size={14} />
          </button>
          <button
            className={`transport-play-btn ${isPlaying ? "playing" : ""}`}
            onClick={handlePlayButtonClick}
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
            aria-label="Next cut"
            title="Next cut"
          >
            <SkipForward size={14} />
          </button>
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
              if (!muted && timeline && isPlaying) {
                // Sample exact cached PCM peak from soundtrack + active V1 video audio
                if (primaryAudio && primaryAudioAsset && currentTime >= primaryAudio.timeline_start) {
                  const rel = currentTime - primaryAudio.timeline_start;
                  if (rel >= 0 && rel <= primaryAudio.duration) {
                    const wf = getCachedWaveform(mediaUrl(primaryAudioAsset.path));
                    if (wf && wf.peaks.length > 0) {
                      const idx = Math.min(
                        wf.peaks.length - 1,
                        Math.max(0, Math.floor((primaryAudio.source_in + rel) * wf.bucketsPerSec))
                      );
                      const norm = wf.maxPeak > 0.01 ? wf.peaks[idx]! / wf.maxPeak : wf.peaks[idx]!;
                      let env = 1;
                      if (primaryAudio.fade_in > 0 && rel < primaryAudio.fade_in) {
                        env *= rel / primaryAudio.fade_in;
                      }
                      const rem = primaryAudio.duration - rel;
                      if (primaryAudio.fade_out > 0 && rem < primaryAudio.fade_out) {
                        env *= Math.max(0, rem / primaryAudio.fade_out);
                      }
                      level = Math.max(level, norm * primaryAudio.volume * env);
                    }
                  }
                }
                const activeClip = findActiveClipAt(timeline, currentTime, 1);
                if (activeClip && activeClip.volume > 0.05) {
                  const a = assetById(assets, activeClip.asset_id);
                  if (a?.kind === "video" && a.has_audio) {
                    const wf = getCachedWaveform(mediaUrl(a.proxy_path || a.path));
                    if (wf && wf.peaks.length > 0) {
                      const srcT =
                        activeClip.source_in +
                        (currentTime - activeClip.timeline_start) * (activeClip.speed || 1);
                      const idx = Math.min(
                        wf.peaks.length - 1,
                        Math.max(0, Math.floor(srcT * wf.bucketsPerSec))
                      );
                      const norm = wf.maxPeak > 0.01 ? wf.peaks[idx]! / wf.maxPeak : wf.peaks[idx]!;
                      level = Math.max(level, norm * activeClip.volume);
                    }
                  }
                }
                level = Math.min(1, level * masterVol);
              }
              const litCount = Math.round(level * 10);
              return (
                <div
                  className="vu-meter"
                  title={isPlaying ? `Live audio level · ${Math.round(level * 100)}%` : "Audio level meter (active during playback)"}
                  aria-label="Audio level meter"
                  data-testid="transport-vu-meter"
                  data-level={Math.round(level * 100)}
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
              );
            })()}
          </div>
          <div className="transport-time-group">
            <div className="timecode">
              {formatTc(currentTime)} / {formatTc(totalDur)}
            </div>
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
