import {
  auditAudioMix,
  auditCustomCanvasCode,
  hasDetectedSpeech,
  isSourcedBrollAsset,
} from "./critic";
import {
  buildSpeedRampSpec,
  evaluateKeyframeTrack,
} from "./keyframes";
import {
  compileMotionTemplateToCode,
  isMotionTemplateId,
  MOTION_TEMPLATES,
} from "./motionTemplates";
import {
  assetById,
  createTimelineBranch,
  detachAudioFromClip,
  duplicateClipInTimeline,
  repackV1Timeline,
  snapTimelineToBeats,
  splitClipAtTime,
  tightenSpeechTimeline,
  timelineDuration,
} from "./diffUtils";
import type { ToolDefinition } from "./openaiClient";
import {
  autoColorMatchTimeline,
  autoMatchBRollCutaways,
  buildTimelineTranscript,
  deleteTranscriptRange,
  detectMusicDrops,
  findHighlightMoments,
  forkHighlightBranch,
  generateSourceCreditOverlays,
  generateWordCaptions,
  polishPacingWithDropsAndJLCuts,
  removeFillerWordsFromTimeline,
  smartAutoReframeTimeline,
  syncTimelineAndSubtitlesToVoiceover,
} from "./studioFeatures";
import type {
  AudioClip,
  BlendMode,
  CaptionStyle,
  ChromaKeySpec,
  ClarifyQuestion,
  ClipCrop,
  ClipKeyframes,
  ClipLayout,
  ClipMask,
  ColorLook,
  ConnectorConfig,
  DirectionProposal,
  EasingKind,
  HighlightCandidate,
  KeyframePoint,
  LintReport,
  LutPreset,
  MaskShape,
  MediaAsset,
  MotionSpec,
  MotionTemplateId,
  OverlayAnimation,
  OverlayClip,
  OverlayKind,
  Project,
  RenderedFrameSample,
  SourcedResourceSummary,
  SpatialPin,
  SpeedRampPreset,
  SpeedRampSpec,
  Timeline,
  TimelineMarker,
  TransitionKind,
  VideoClip,
} from "./types";
import { parseSubtitleCues, type VoiceoverRequest } from "./agent";

export interface ScoutMediaTaskInput {
  kind: "audio_bgm" | "audio_sfx" | "video" | "photo";
  query: string;
  role: string;
  orientation?: "landscape" | "portrait";
}

export interface DirectorHostHooks {
  /** Run deterministic Rust/local linter (optionally with autofix) on the working timeline. */
  runLinter?: (
    timeline: Timeline,
    autofix: boolean
  ) => Promise<{ timeline: Timeline; report: LintReport }>;
  /** Render & capture up to 4 live preview frames at specific timestamps so the Director can see pixels mid-turn. */
  captureFrames?: (
    timeline: Timeline,
    timestamps: number[]
  ) => Promise<RenderedFrameSample[]>;
  /** Synthesize spoken voiceover (TTS) onto track A1 VO and measure exact cue timings. */
  synthesizeVoiceover?: (req: VoiceoverRequest) => Promise<{
    project: Project;
    asset: MediaAsset;
    cues: Array<{ text: string; start_sec: number; end_sec: number; duration_sec?: number }>;
    total_duration_sec: number;
  } | null>;
  /** On-demand visual dailies indexing of unindexed photos/videos via contact sheets & film grammar. */
  indexProjectMedia?: (opts: {
    assetIds?: string[];
    includeKeyframes?: boolean;
  }) => Promise<{
    project: Project;
    captionedCount: number;
    keyframedVideosCount: number;
    summary: string;
  }>;
  /** Source Monitor: capture a crisp timestamped contact sheet (or full photo) of a raw Media Bin asset BEFORE placing it. */
  inspectAssetFrames?: (opts: {
    assetId: string;
    startSec?: number;
    endSec?: number;
    count?: number;
  }) => Promise<{
    dataUrl: string;
    timestamps: number[];
    label: string;
  } | null>;
  /** Batch speech transcription on speech-bearing raw clips + automatic repeated-take grouping. */
  transcribeAssets?: (opts: {
    assetIds?: string[];
  }) => Promise<{
    project: Project;
    transcribedCount: number;
    summary: string;
  }>;
  /** Read, search, paginate, or parse subtitles from a full local data/document asset (CSV/MD/PDF/DOCX/SRT/VTT). */
  readDataAsset?: (opts: {
    assetId: string;
    startLine?: number;
    limit?: number;
    query?: string;
    parseSubtitles?: boolean;
  }) => Promise<{
    ok: boolean;
    filename: string;
    totalLines: number;
    startLine: number;
    endLine: number;
    content: string;
    matchedLines?: number;
    cues?: Array<{ start: number; end: number; text: string }>;
  }>;
  /** Read-only listing of supported media/data files in a user-named local folder (blocks sensitive OS/key dirs). */
  browseLocalFolder?: (opts: {
    dirPath: string;
  }) => Promise<{
    ok: boolean;
    dirPath: string;
    files: Array<{ name: string; path: string; kind: string; sizeBytes: number; mtimeIso?: string }>;
    truncated?: boolean;
  }>;
  /** Import specific user-requested local files into the active project via unified Rust ingestion. */
  importLocalMedia?: (opts: {
    paths: string[];
  }) => Promise<{
    ok: boolean;
    project: Project;
    assets: MediaAsset[];
  }>;
  /** Search and import verified royalty-free online media into the project's Media Bin. */
  scoutMedia?: (tasks: ScoutMediaTaskInput[]) => Promise<{
    project: Project;
    imported: SourcedResourceSummary[];
    notes: string[];
  }>;
  /** Invoke a tool on a connected Streamable HTTP MCP server. */
  callMcpTool?: (
    connector: ConnectorConfig,
    toolName: string,
    args: Record<string, unknown>
  ) => Promise<unknown>;
  /** Currently connected & enabled MCP connectors whose tools should be exposed to the Director. */
  mcpConnectors?: ConnectorConfig[];
}

export interface DirectorToolLogEntry {
  name: string;
  label: string;
  ok: boolean;
  summary: string;
  durationMs: number;
}

export interface DirectorToolContext {
  project: Project;
  timeline: Timeline;
  activePin?: SpatialPin | null;
  allowDialogue: boolean;
  hosts?: DirectorHostHooks;
  /** Captured side-channel payloads returned to the UI */
  clarify?: ClarifyQuestion[];
  clarifyReply?: string;
  proposal?: DirectionProposal;
  proposalReply?: string;
  highlights?: HighlightCandidate[];
  sourcedResources: SourcedResourceSummary[];
  lockedVo?: {
    clip: AudioClip;
    cues: Array<{ text: string; start_sec: number; end_sec: number; duration_sec?: number }>;
    totalSec: number;
  };
  branchForked?: string;
  /** Frames captured mid-turn via inspect_preview_frames (injected as multimodal follow-up images) */
  pendingVisualFrames: RenderedFrameSample[];
  toolLog: DirectorToolLogEntry[];
}

export interface ToolExecutionResult {
  ok: boolean;
  label: string;
  summary: string;
  data: Record<string, unknown>;
  /** If true, the Director loop should stop immediately (e.g., clarify or propose returned to user) */
  terminateLoop?: boolean;
  /** Optional images to attach on the next LLM turn (from inspect_preview_frames) */
  frames?: RenderedFrameSample[];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function sanitizeTransition(t: unknown): TransitionKind {
  if (
    t === "crossfade" ||
    t === "dip_black" ||
    t === "slide_left" ||
    t === "slide_up" ||
    t === "wipe_right" ||
    t === "zoom_in" ||
    t === "flash_white" ||
    t === "circle_open" ||
    t === "radial" ||
    t === "pixelize"
  ) {
    return t;
  }
  return "cut";
}

function sanitizeLayout(l: unknown): ClipLayout {
  if (
    l === "pip" ||
    l === "split_left" ||
    l === "split_right" ||
    l === "split_top" ||
    l === "split_bottom"
  ) {
    return l;
  }
  return "full";
}

function sanitizeOverlayKind(k: unknown): OverlayKind {
  if (
    k === "title" ||
    k === "subtitle" ||
    k === "lower_third" ||
    k === "callout" ||
    k === "spotlight" ||
    k === "stat_counter" ||
    k === "kinetic_intro" ||
    k === "stinger_wipe" ||
    k === "chapter_bumper" ||
    k === "route_progress" ||
    k === "viewfinder" ||
    k === "custom_canvas"
  ) {
    return k;
  }
  if (k === "custom" || k === "canvas") return "custom_canvas";
  return "title";
}

function sanitizeOverlayAnimation(a: unknown): OverlayAnimation {
  if (a === "slide_up" || a === "pop" || a === "typewriter") return a;
  return "fade";
}

function sanitizeLutPreset(l: unknown): LutPreset {
  if (
    l === "kodak_2383" ||
    l === "fuji_eternal" ||
    l === "cine_teal" ||
    l === "muted_doc" ||
    l === "pastel_film" ||
    l === "high_contrast_bw"
  ) {
    return l;
  }
  return "none";
}

function sanitizeBlendMode(b: unknown): BlendMode {
  if (b === "screen" || b === "multiply" || b === "overlay" || b === "lighten") return b;
  return "normal";
}

function sanitizeMaskShape(m: unknown): MaskShape {
  if (m === "rounded_rect" || m === "circle" || m === "split_feather") return m;
  return "none";
}

function coerceFiniteNum(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim().length > 0) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function coerceBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const low = v.trim().toLowerCase();
    if (low === "true" || low === "1" || low === "yes") return true;
    if (low === "false" || low === "0" || low === "no") return false;
  }
  return undefined;
}

function normalizeCrudOp(raw: unknown): string {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "delete" || s === "del" || s === "drop") return "remove";
  if (s === "modify" || s === "edit" || s === "patch" || s === "trim" || s === "set") return "update";
  if (s === "insert" || s === "create" || s === "append") return "add";
  return s;
}

function sanitizeKeyframeList(
  raw: unknown,
  minVal: number,
  maxVal: number
): KeyframePoint[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts: KeyframePoint[] = [];
  for (const item of raw.slice(0, 24)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const t = Number(o.time_sec ?? o.t ?? 0);
    const v = Number(o.value ?? o.v);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    const easing: EasingKind =
      o.easing === "linear" || o.easing === "ease_out" ? o.easing : "ease_in_out";
    pts.push({
      time_sec: Math.max(0, round2(t)),
      value: clamp(Math.round(v * 1000) / 1000, minVal, maxVal),
      easing,
    });
  }
  pts.sort((a, b) => a.time_sec - b.time_sec);
  return pts;
}

function resolveMotionInput(raw: unknown, fallback?: MotionSpec, isV2 = false): MotionSpec {
  const presets: Record<string, MotionSpec> = {
    static: { start_scale: 1.0, end_scale: 1.0, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "linear" },
    zoom_in: { start_scale: 1.0, end_scale: 1.1, start_x: 0.48, start_y: 0.5, end_x: 0.52, end_y: 0.48, easing: "ease_in_out" },
    zoom_out: { start_scale: 1.1, end_scale: 1.0, start_x: 0.52, start_y: 0.48, end_x: 0.48, end_y: 0.52, easing: "ease_in_out" },
    pan_right: { start_scale: 1.06, end_scale: 1.12, start_x: 0.44, start_y: 0.5, end_x: 0.56, end_y: 0.5, easing: "ease_out" },
    pan_left: { start_scale: 1.1, end_scale: 1.04, start_x: 0.56, start_y: 0.5, end_x: 0.44, end_y: 0.5, easing: "ease_in_out" },
  };
  const minScale = isV2 ? 0.2 : 1.0;
  if (typeof raw === "string") {
    const key = raw.toLowerCase().replace(/-/g, "_");
    if (presets[key]) return presets[key]!;
  }
  if (raw && typeof raw === "object") {
    const m = raw as Partial<MotionSpec>;
    const base = fallback ?? (isV2
      ? { start_scale: 0.34, end_scale: 0.34, start_x: 0.8, start_y: 0.22, end_x: 0.8, end_y: 0.22, easing: "ease_in_out" as const }
      : presets.zoom_in!);
    return {
      start_scale: clamp(Number(m.start_scale ?? base.start_scale), minScale, 1.8),
      end_scale: clamp(Number(m.end_scale ?? base.end_scale), minScale, 1.8),
      start_x: clamp(Number(m.start_x ?? base.start_x), 0.1, 0.9),
      start_y: clamp(Number(m.start_y ?? base.start_y), 0.1, 0.9),
      end_x: clamp(Number(m.end_x ?? base.end_x), 0.1, 0.9),
      end_y: clamp(Number(m.end_y ?? base.end_y), 0.1, 0.9),
      easing:
        m.easing === "linear" || m.easing === "ease_out" || m.easing === "ease_in_out"
          ? m.easing
          : base.easing,
    };
  }
  return (
    fallback ??
    (isV2
      ? { start_scale: 0.34, end_scale: 0.34, start_x: 0.8, start_y: 0.22, end_x: 0.8, end_y: 0.22, easing: "ease_in_out" }
      : presets.zoom_in!)
  );
}

/**
 * Compact, token-efficient summary of the current timeline (omits verbose render_code strings
 * so the Director can inspect specific overlays on demand via `inspect_item_details`).
 */
export function buildCompactTimelineOverview(tl: Timeline, assets: MediaAsset[]): Record<string, unknown> {
  const total = round2(timelineDuration(tl));
  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const v2 = tl.video_clips
    .filter((c) => c.track !== 1)
    .sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start);

  const mapClip = (c: VideoClip) => {
    const asset = assetById(assets, c.asset_id);
    const out: Record<string, unknown> = {
      id: c.id,
      asset_id: c.asset_id,
      track: c.track,
      start: round2(c.timeline_start),
      dur: round2(c.duration),
      label: c.label || asset?.filename || c.asset_id,
    };
    if (c.source_in > 0.01) out.source_in = round2(c.source_in);
    if (c.transition_in !== "cut") {
      out.transition_in = c.transition_in;
      out.transition_sec = round2(c.transition_sec);
    }
    if (Math.abs((c.speed || 1) - 1) > 0.02) out.speed = round2(c.speed);
    if (c.volume < 0.05) out.muted = true;
    if (c.track !== 1 && c.layout) out.layout = c.layout;
    if (c.j_cut_sec && c.j_cut_sec > 0.02) out.j_cut_sec = round2(c.j_cut_sec);
    if (c.is_adjustment_layer) out.is_adjustment_layer = true;
    if (c.opacity !== undefined && c.opacity < 0.99) out.opacity = round2(c.opacity);
    if (c.rotation_deg && Math.abs(c.rotation_deg) > 0.2) out.rotation_deg = round2(c.rotation_deg);
    if (c.blend_mode && c.blend_mode !== "normal") out.blend_mode = c.blend_mode;
    if (c.mask && c.mask.shape !== "none") out.mask = c.mask.shape;
    if (c.chroma_key?.enabled) out.chroma_key = c.chroma_key.color_hex;
    if (c.color?.lut_preset && c.color.lut_preset !== "none") out.lut_preset = c.color.lut_preset;
    if (c.speed_ramp) out.speed_ramp = c.speed_ramp.preset || "custom";
    if (c.stabilize) out.stabilize = true;
    if (c.keyframes) {
      const kfKeys = Object.entries(c.keyframes)
        .filter(([, arr]) => Array.isArray(arr) && arr.length > 0)
        .map(([k, arr]) => `${k}(${(arr as KeyframePoint[]).length})`);
      if (kfKeys.length > 0) out.keyframes = kfKeys;
    }
    const fxFlags: string[] = [];
    if (c.reverse) fxFlags.push("reverse");
    if (c.flip_h) fxFlags.push("flip_h");
    if (c.freeze_frame) fxFlags.push("freeze");
    if ((c.blur ?? 0) > 0.02) fxFlags.push(`blur:${round2(c.blur!)}`);
    if ((c.camera_shake ?? 0) > 0.02) fxFlags.push(`shake:${round2(c.camera_shake!)}`);
    if ((c.rgb_glitch ?? 0) > 0.02) fxFlags.push(`glitch:${round2(c.rgb_glitch!)}`);
    if (c.light_leak) fxFlags.push("light_leak");
    if (c.zoom_punch) fxFlags.push("zoom_punch");
    if (fxFlags.length > 0) out.fx = fxFlags;
    return out;
  };

  const overlays = tl.overlays
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start)
    .map((o) => ({
      id: o.id,
      kind: o.kind,
      start: round2(o.timeline_start),
      dur: round2(o.duration),
      text: o.text.slice(0, 60),
      ...(o.subtext ? { subtext: o.subtext.slice(0, 48) } : {}),
      ...(o.template_id ? { template_id: o.template_id, template_props: o.template_props } : {}),
      ...(o.render_code && !o.template_id ? { has_render_code: true, code_preview: o.render_code.slice(0, 90) } : {}),
    }));

  const audio = tl.audio_clips.map((a) => ({
    id: a.id,
    asset_id: a.asset_id,
    track: a.track,
    start: round2(a.timeline_start),
    dur: round2(a.duration),
    vol: round2(a.volume),
    fade_in: round2(a.fade_in),
    fade_out: round2(a.fade_out),
    duck: a.duck_under_speech,
    ...(a.volume_keyframes && a.volume_keyframes.length > 0
      ? { volume_keyframes: a.volume_keyframes.length }
      : {}),
  }));

  const activeTrackStates = Object.fromEntries(
    Object.entries(tl.track_states ?? {}).filter(([, st]) => st && (st.muted || st.locked))
  );

  return {
    branch: tl.name,
    resolution: `${tl.width}x${tl.height}`,
    aspect_ratio: tl.height > tl.width ? "9:16" : tl.width === tl.height ? "1:1" : "16:9",
    fps: tl.fps,
    total_duration_sec: total,
    style: {
      color_look: tl.color_look ?? "natural",
      lut_preset: tl.lut_preset ?? "none",
      letterbox: Boolean(tl.letterbox),
      vignette: Boolean(tl.vignette),
      film_grain: round2(tl.film_grain ?? 0),
      chapter_bar: Boolean(tl.chapter_bar),
      sound_fx: Boolean(tl.sound_fx),
      voice_enhance: Boolean(tl.voice_enhance),
    },
    ...(Object.keys(activeTrackStates).length > 0 ? { track_states: activeTrackStates } : {}),
    v1_clips: v1.map(mapClip),
    upper_track_clips: v2.map(mapClip),
    overlays,
    audio_clips: audio,
    markers: (tl.markers ?? []).map((m) => ({ id: m.id, time: round2(m.time), label: m.label, kind: m.kind })),
  };
}

/**
 * Deterministic in-memory auto-fix mirroring Rust `auto_fix_timeline` without touching disk.
 */
function autoFixTimelineLocal(tl: Timeline, assets: MediaAsset[]): Timeline {
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const hasBgmOrVo = tl.audio_clips.some(
    (au) => au.volume > 0.05 && (au.track === 2 || (au.track === 1 && assetMap.get(au.asset_id)?.kind !== "video"))
  );
  const hasVo = tl.audio_clips.some(
    (au) => au.volume > 0.05 && au.track === 1 && assetMap.get(au.asset_id)?.kind !== "video"
  );
  let next: Timeline = {
    ...tl,
    video_clips: tl.video_clips.map((c) => {
      let updated = c.track === 1 && c.duration < 0.6 ? { ...c, duration: 0.6 } : c;
      const asset = assetMap.get(updated.asset_id);
      if (asset?.kind === "video" && asset.duration_sec > 0.5 && !updated.is_adjustment_layer && !updated.freeze_frame) {
        const speed = Math.max(0.25, updated.speed || 1);
        const maxDur = Math.max(0.5, round2((asset.duration_sec - updated.source_in) / speed));
        if (updated.duration > maxDur + 0.15) {
          updated = { ...updated, duration: maxDur };
        }
      }
      if (hasBgmOrVo && !updated.is_adjustment_layer && updated.volume > 0.25) {
        if (asset?.kind === "video" && asset.has_audio && isSourcedBrollAsset(asset) && !hasDetectedSpeech(asset)) {
          updated = { ...updated, volume: 0 };
        }
      }
      return updated;
    }),
    audio_clips: tl.audio_clips.map((au) => {
      const a = assetMap.get(au.asset_id);
      const isVo =
        au.track === 1 || Boolean(a?.signals.tags?.some((t) => t === "voiceover" || t === "tts"));
      const minFade = isVo ? 0.08 : 0.6;
      let updated = au.fade_out < (isVo ? 0.04 : 0.3) ? { ...au, fade_out: minFade } : au;
      if (a && a.duration_sec > 0.5) {
        const maxAuDur = Math.max(0.5, round2(a.duration_sec - updated.source_in));
        if (updated.duration > maxAuDur + 0.15) {
          updated = { ...updated, duration: maxAuDur };
        }
      }
      if (hasVo && updated.track === 2 && updated.duck_under_speech === false && updated.volume > 0.45) {
        updated = { ...updated, duck_under_speech: true };
      }
      return updated;
    }),
  };
  next = repackV1Timeline(next, true);
  const totalDur = Math.max(0.5, timelineDuration(next));
  const isVertical = next.height > next.width;
  next = {
    ...next,
    overlays: next.overlays.map((ov) => {
      let updated = ov;
      if (updated.timeline_start + updated.duration > totalDur + 0.2) {
        const clampedStart = Math.min(updated.timeline_start, Math.max(0, totalDur - 0.5));
        const clampedDur = Math.max(0.4, round2(totalDur - clampedStart));
        updated = { ...updated, timeline_start: round2(clampedStart), duration: clampedDur };
      }
      if (isVertical && (updated.y > 0.84 || updated.y < 0.14 || updated.x < 0.18 || updated.x > 0.82)) {
        updated = {
          ...updated,
          x: round2(clamp(updated.x, 0.2, 0.8)),
          y: round2(clamp(updated.y, 0.16, 0.82)),
        };
      }
      return updated;
    }),
  };
  return next;
}

/**
 * Deterministic in-memory timeline linter with full parity to Rust `lint_timeline`
 * plus muted-track diagnostics and static Canvas2D code auditing.
 */
function runLocalFallbackLinter(tl: Timeline, assets: MediaAsset[]): LintReport {
  const issues: LintReport["issues"] = [];
  const assetIds = new Set(assets.map((a) => a.id));
  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);

  if (v1.length === 0 && tl.overlays.length === 0) {
    issues.push({
      code: "EMPTY_TIMELINE",
      severity: "error",
      message: "Timeline has no video clips or overlays.",
      auto_fixable: false,
    });
  }

  for (let i = 0; i < v1.length; i++) {
    const c = v1[i]!;
    if (!c.is_adjustment_layer && !assetIds.has(c.asset_id)) {
      issues.push({
        code: "MISSING_ASSET",
        severity: "error",
        message: `Clip ${c.id} references missing asset ${c.asset_id}.`,
        time: c.timeline_start,
        clip_id: c.id,
        auto_fixable: false,
      });
    }
    const asset = assetById(assets, c.asset_id);
    if (asset?.signals.culled) {
      issues.push({
        code: "CULLED_ASSET_USED",
        severity: "warning",
        message: `Clip ${c.id} uses a culled low-quality asset (${c.asset_id}).`,
        time: c.timeline_start,
        clip_id: c.id,
        auto_fixable: false,
      });
    }
      if (c.duration < 0.6) {
        issues.push({
          code: "CLIP_TOO_SHORT",
          severity: "warning",
          message: `Clip ${c.id} is very brief (${c.duration.toFixed(2)}s); viewers may miss it.`,
          time: c.timeline_start,
          clip_id: c.id,
          auto_fixable: true,
        });
      } else if (asset?.kind === "photo" && c.duration > 9.5) {
      const hasOverlay = tl.overlays.some(
        (ov) =>
          ov.timeline_start < c.timeline_start + c.duration &&
          ov.timeline_start + ov.duration > c.timeline_start
      );
      if (!hasOverlay) {
        issues.push({
          code: "CLIP_TOO_LONG",
          severity: "warning",
          message: `Still photo '${asset.filename}' lingers for ${c.duration.toFixed(1)}s without a cut or graphic.`,
          time: c.timeline_start,
          clip_id: c.id,
          auto_fixable: false,
        });
      }
    }
    if (i > 0) {
      const prev = v1[i - 1]!;
      const gap = c.timeline_start - (prev.timeline_start + prev.duration);
      if (gap > 0.08) {
        issues.push({
          code: "TIMELINE_GAP",
          severity: "warning",
          message: `Black gap of ${gap.toFixed(2)}s between ${prev.id} and ${c.id}.`,
          time: prev.timeline_start + prev.duration,
          clip_id: c.id,
          auto_fixable: true,
        });
      }
      const prevAsset = assetById(assets, prev.asset_id);
      if (
        asset &&
        prevAsset &&
        asset.signals.scene_group > 0 &&
        asset.signals.scene_group === prevAsset.signals.scene_group &&
        asset.id !== prevAsset.id
      ) {
        issues.push({
          code: "CONSECUTIVE_DUPLICATE_SCENE",
          severity: "warning",
          message: `Clips ${prev.id} and ${c.id} share scene_group #${asset.signals.scene_group} consecutively.`,
          time: c.timeline_start,
          clip_id: c.id,
          auto_fixable: false,
        });
      }
    }
  }

  // Source-EOF overrun checks across ALL video clips (V1..Vn) & audio clips
  for (const c of tl.video_clips) {
    if (c.is_adjustment_layer || c.freeze_frame) continue;
    const asset = assetById(assets, c.asset_id);
    if (!asset || asset.kind !== "video" || asset.duration_sec <= 0.5) continue;
    const neededEnd = c.source_in + c.duration * Math.max(0.25, c.speed || 1);
    if (neededEnd > asset.duration_sec + 0.2) {
      issues.push({
        code: "SOURCE_EOF_OVERRUN",
        severity: "warning",
        message: `Clip '${c.id}' reads to ${neededEnd.toFixed(1)}s of '${asset.filename}' (only ${asset.duration_sec.toFixed(1)}s long) — will freeze on the last frame.`,
        time: c.timeline_start,
        clip_id: c.id,
        auto_fixable: true,
      });
    }
  }

  // Audio asset & abrupt fade-out checks
  for (const au of tl.audio_clips) {
    if (!assetIds.has(au.asset_id)) {
      issues.push({
        code: "MISSING_AUDIO_ASSET",
        severity: "error",
        message: `Audio clip '${au.id}' references missing asset '${au.asset_id}'.`,
        time: au.timeline_start,
        clip_id: au.id,
        auto_fixable: false,
      });
    }
    const a = assetById(assets, au.asset_id);
    if (a && a.duration_sec > 0.5 && au.source_in + au.duration > a.duration_sec + 0.25) {
      issues.push({
        code: "SOURCE_EOF_OVERRUN",
        severity: "warning",
        message: `Audio '${au.id}' reads to ${(au.source_in + au.duration).toFixed(1)}s of '${a.filename}' (only ${a.duration_sec.toFixed(1)}s long) — will cut silent early.`,
        time: au.timeline_start,
        clip_id: au.id,
        auto_fixable: true,
      });
    }
    const isVo =
      au.track === 1 || Boolean(a?.signals.tags?.some((t) => t === "voiceover" || t === "tts"));
    const minFadeOut = isVo ? 0.04 : 0.3;
    if (au.fade_out < minFadeOut) {
      issues.push({
        code: "ABRUPT_AUDIO_END",
        severity: "warning",
        message: `Audio '${au.id}' ends abruptly without a fade-out.`,
        time: au.timeline_start + au.duration,
        clip_id: au.id,
        auto_fixable: true,
      });
    }
  }

  // Audio mix clash & unducked BGM checks (unmuted sourced B-roll fighting soundtrack/VO)
  for (const ai of auditAudioMix(tl, assets)) {
    issues.push({
      code: /duck_under_speech/i.test(ai.observation) ? "UNDUCKED_BGM_UNDER_VO" : "AUDIO_MIX_CLASH",
      severity: ai.severity === "critical" ? "error" : "warning",
      message: `${ai.observation} Fix: ${ai.fix_directive}`,
      time: ai.timestamp_sec,
      auto_fixable: true,
    });
  }

  // Muted track diagnostics (helps AI diagnose "why is my music silent / B-roll invisible?")
  for (const [trackKey, state] of Object.entries(tl.track_states ?? {})) {
    if (!state?.muted) continue;
    const m = /^([VA])(\d+)$/i.exec(trackKey);
    if (!m) continue;
    const isVideo = m[1]!.toUpperCase() === "V";
    const num = Number(m[2]);
    const count = isVideo
      ? tl.video_clips.filter((c) => c.track === num).length
      : tl.audio_clips.filter((a) => a.track === num).length;
    if (count > 0) {
      issues.push({
        code: "MUTED_TRACK_WITH_CLIPS",
        severity: "info",
        message: `Track ${trackKey.toUpperCase()} is muted while containing ${count} ${isVideo ? "video" : "audio"} clip${count === 1 ? "" : "s"}.`,
        auto_fixable: false,
      });
    }
  }

  // Overlay bounds, 9:16 safe-zone, and text collision checks
  const totalDur = timelineDuration(tl);
  const isVertical = tl.height > tl.width;
  const nonCardKinds = new Set(["spotlight", "stinger_wipe", "viewfinder", "custom_canvas"]);
  for (let i = 0; i < tl.overlays.length; i++) {
    const ov = tl.overlays[i]!;
    if (totalDur > 0 && ov.timeline_start + ov.duration > totalDur + 0.2) {
      issues.push({
        code: "OVERLAY_OUT_OF_BOUNDS",
        severity: "warning",
        message: `Overlay '${ov.text || ov.id}' extends past video end.`,
        time: ov.timeline_start,
        clip_id: ov.id,
        auto_fixable: true,
      });
    }
    if (isVertical && (ov.y > 0.84 || ov.y < 0.14 || ov.x < 0.18 || ov.x > 0.82)) {
      issues.push({
        code: "SAFE_ZONE_MARGIN",
        severity: "warning",
        message: `Overlay '${ov.text || ov.id}' sits near 9:16 vertical edge (x=${ov.x.toFixed(2)}, y=${ov.y.toFixed(2)}).`,
        time: ov.timeline_start,
        clip_id: ov.id,
        auto_fixable: true,
      });
    }
    for (let j = i + 1; j < tl.overlays.length; j++) {
      const other = tl.overlays[j]!;
      const timeOverlap =
        ov.timeline_start < other.timeline_start + other.duration - 0.1 &&
        other.timeline_start < ov.timeline_start + ov.duration - 0.1;
      const yClose = Math.abs(ov.y - other.y) < 0.14;
      if (timeOverlap && yClose && !nonCardKinds.has(ov.kind) && !nonCardKinds.has(other.kind)) {
        issues.push({
          code: "OVERLAY_COLLISION",
          severity: "warning",
          message: `Overlays '${ov.text || ov.id}' and '${other.text || other.id}' overlap on screen at ${ov.timeline_start.toFixed(1)}s.`,
          time: ov.timeline_start,
          clip_id: other.id,
          auto_fixable: false,
        });
      }
    }
  }

  // Merge deterministic Canvas2D static code audit!
  for (const ci of auditCustomCanvasCode(tl)) {
    issues.push({
      code: "CANVAS_AUDIT",
      severity: ci.severity === "critical" ? "error" : "warning",
      message: `${ci.observation} Fix: ${ci.fix_directive}`,
      time: ci.timestamp_sec,
      auto_fixable: false,
    });
  }

  const errCount = issues.filter((i) => i.severity === "error").length;
  const warnCount = issues.filter((i) => i.severity === "warning").length;
  const infoCount = issues.filter((i) => i.severity === "info").length;
  const score = Math.max(0, 100 - errCount * 30 - warnCount * 8 - infoCount * 2);
  return {
    passed: errCount === 0,
    score,
    issues,
  };
}

function mcpSafeToolName(connectorId: string, toolName: string): string {
  const c = connectorId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 20);
  const t = toolName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 36);
  return `mcp__${c}__${t}`;
}

/**
 * Build the complete OpenAI-compatible ToolDefinition catalog for the Director Agent.
 * Designed to be crisp, non-overlapping, and intuitive so the LLM picks the right tool on pass 1.
 */
export function buildDirectorToolDefinitions(ctx: DirectorToolContext): ToolDefinition[] {
  const hasSpeechOrTranscript = ctx.project.assets.some(
    (a) =>
      (a.signals.transcript_words && a.signals.transcript_words.length > 0) ||
      Boolean(a.signals.transcript && a.signals.transcript.trim().length > 0) ||
      a.signals.speech_segments.length > 0 ||
      a.signals.audio_class === "speech"
  );
  const hasVisualAssets = ctx.project.assets.some(
    (a) => (a.kind === "video" || a.kind === "photo" || a.kind === "scene_3d") && !a.signals.culled
  );
  const hasDataAssets = ctx.project.assets.some((a) => a.kind === "data");

  const tools: ToolDefinition[] = [
    // ── 1. INSPECT & VERIFY ─────────────────────────────────────────────────
    {
      type: "function",
      function: {
        name: "get_timeline_overview",
        description:
          "Read a compact summary of the current working timeline (all clip IDs, timestamps, tracks, overlays, audio clips, markers, and global style). Call this anytime you need to confirm current timestamps or IDs after running studio tools.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "inspect_asset_details",
        description:
          "Inspect deep metadata for 1–5 Media Bin assets: video keyframes (with timestamps + visual descriptions for choosing exact source_in sub-clips), spoken transcript words & filler words, speech_segments, BPM, beat timestamps, music_drops_sec, focal_point, photometry, and CSV data previews.",
        parameters: {
          type: "object",
          properties: {
            asset_ids: {
              type: "array",
              items: { type: "string" },
              description: "List of asset IDs (e.g. ['v01', 'a01']) to inspect.",
            },
          },
          required: ["asset_ids"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "inspect_item_details",
        description:
          "Inspect the full raw properties of specific timeline items (video clip IDs, overlay IDs including full render_code, or audio clip IDs) before making surgical edits.",
        parameters: {
          type: "object",
          properties: {
            ids: {
              type: "array",
              items: { type: "string" },
              description: "Clip, overlay, or audio IDs (e.g. ['c02', 'ov01']).",
            },
          },
          required: ["ids"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_timeline_linter",
        description:
          "Run OpenVideo's deterministic quality linter + static Canvas2D code auditor (checks black gaps, missing/culled assets, consecutive duplicate scenes, off-beat cuts, overlay collisions, shadow leaks, Math.random, and scene-vs-caption timing drift). Use autofix=true to auto-heal gaps/fades.",
        parameters: {
          type: "object",
          properties: {
            autofix: {
              type: "boolean",
              description: "If true, automatically fix auto-fixable timeline issues (gaps, audio fades).",
            },
          },
          additionalProperties: false,
        },
      },
    },
    // ── 2. CONTEXT-AWARE DETERMINISTIC STUDIO TOOLS ─────────────────────────
    ...(hasSpeechOrTranscript
      ? [
          {
            type: "function" as const,
            function: {
              name: "remove_filler_words",
              description:
                "One-click remove all detected spoken filler words ('um', 'uh', 'er', 'basically', '嗯', '呃', etc.) from V1/A1 clips with frame-accurate ripple and overlay sync. ALWAYS prefer this tool when the user asks to remove filler words or clean up ums/uhs.",
              parameters: {
                type: "object",
                properties: {},
                additionalProperties: false,
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "cut_transcript_or_silences",
              description:
                "Edit talking-head / narrated video by speech: either remove all dead silences automatically (mode='remove_silences', adds subtle punch-in cuts & Studio Voice EQ) OR cut a specific spoken time range [start_sec, end_sec] with frame-accurate ripple across V1, A1, and overlays (mode='delete_range').",
              parameters: {
                type: "object",
                properties: {
                  mode: {
                    type: "string",
                    enum: ["remove_silences", "delete_range"],
                    description:
                      "'remove_silences' tightens pauses automatically; 'delete_range' cuts [start_sec, end_sec].",
                  },
                  start_sec: {
                    type: "number",
                    description: "Required for mode='delete_range': start timeline timestamp in seconds.",
                  },
                  end_sec: {
                    type: "number",
                    description: "Required for mode='delete_range': end timeline timestamp in seconds.",
                  },
                },
                required: ["mode"],
                additionalProperties: false,
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "generate_word_captions",
              description:
                "Generate crisp, word-synced animated captions (versioned fx.wordCaption overlays) directly from the timeline's A1 voiceover or V1 video transcripts. Replaces any prior auto-captions cleanly. ALWAYS prefer this over manually hand-coding word caption overlays.",
              parameters: {
                type: "object",
                properties: {
                  style: {
                    type: "string",
                    enum: ["clean", "pop", "cinema", "bilingual"],
                    description:
                      "Caption visual style: 'clean' (minimal broadcast), 'pop' (energetic creator highlight), 'cinema' (soft editorial), or 'bilingual'.",
                  },
                },
                required: ["style"],
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
    {
      type: "function",
      function: {
        name: "smart_auto_reframe",
        description:
          "Reframe the entire timeline to a new aspect ratio ('9:16' vertical Shorts/Reels, '16:9' widescreen, or '1:1' square) using each asset's detected subject focal_point so faces/subjects stay centered and overlays stay in safe zones. ALWAYS use this when converting between 16:9 and 9:16!",
        parameters: {
          type: "object",
          properties: {
            aspect_ratio: {
              type: "string",
              enum: ["9:16", "16:9", "1:1"],
              description: "Target aspect ratio.",
            },
          },
          required: ["aspect_ratio"],
          additionalProperties: false,
        },
      },
    },
    ...(hasVisualAssets
      ? [
          {
            type: "function" as const,
            function: {
              name: "auto_color_match",
              description:
                "Normalize exposure, contrast, and saturation across all V1 clips using real photometric asset signals so shots cut together cohesively. Optionally anchor to a specific reference_clip_id.",
              parameters: {
                type: "object",
                properties: {
                  reference_clip_id: {
                    type: "string",
                    description:
                      "Optional clip ID whose brightness/contrast/saturation serves as the hero look.",
                  },
                },
                additionalProperties: false,
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "auto_match_broll",
              description:
                "Semantically match spoken transcript segments on V1/A1 to visually indexed Media Bin photos/videos and automatically place timed V2 B-roll cutaways (never covering the same asset twice).",
              parameters: {
                type: "object",
                properties: {
                  layout: {
                    type: "string",
                    enum: ["full", "pip"],
                    description: "How V2 B-roll clips display over V1 (default 'full' cutaway).",
                  },
                  max_cutaways: {
                    type: "number",
                    description: "Maximum number of V2 B-roll clips to insert (1..8, default 5).",
                  },
                },
                additionalProperties: false,
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "find_and_fork_highlights",
              description:
                "Analyze the timeline to rank the top 2–3 highlight windows by speech hooks, audio energy peaks, and visual quality. Optionally fork the top (or chosen) highlight immediately into a new timeline branch (e.g., a 9:16 vertical Short).",
              parameters: {
                type: "object",
                properties: {
                  count: {
                    type: "number",
                    description: "Number of highlight candidates to find (1..4, default 3).",
                  },
                  target_duration_sec: {
                    type: "number",
                    description: "Ideal length of each highlight window in seconds (default 15).",
                  },
                  fork_top_as_short: {
                    type: "boolean",
                    description:
                      "If true, immediately fork the #1 ranked highlight into a new branch.",
                  },
                  vertical_9x16: {
                    type: "boolean",
                    description:
                      "When forking, auto-reframe the forked branch to 1080x1920 vertical 9:16 (default true).",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
    {
      type: "function",
      function: {
        name: "polish_pacing",
        description:
          "Align V1 cuts to musical drops and beat grids, add subtle J-cut dialogue leads between spoken clips, and smooth pacing rhythm automatically.",
        parameters: {
          type: "object",
          properties: {
            snap_to_beats: {
              type: "boolean",
              description: "Also snap cuts gently to detected music beats (default true).",
            },
            add_source_credits: {
              type: "boolean",
              description: "Also add subtle corner fx.sourceCredit overlays for externally sourced/CC media (default false).",
            },
          },
          additionalProperties: false,
        },
      },
    },
    // ── 3. SURGICAL TIMELINE PATCH TOOLS ────────────────────────────────────
    {
      type: "function",
      function: {
        name: "edit_video_clips",
        description:
          "Surgically add, update, split, reorder, duplicate, detach audio from, or remove video clips WITHOUT rewriting untouched clips. Always keep existing clip IDs when updating. Use this for building cuts, trimming durations, changing source_in, setting transitions, speed, motion, color, layout (V2 PiP/split), j_cut_sec, or dynamic VFX (camera_shake, rgb_glitch, light_leak, zoom_punch, blur, reverse, flip_h, freeze_frame).",
        parameters: {
          type: "object",
          properties: {
            ops: {
              type: "array",
              description: "Ordered list of clip operations to apply.",
              items: {
                type: "object",
                properties: {
                  op: {
                    type: "string",
                    enum: ["add", "update", "batch_update", "remove", "split", "reorder", "duplicate", "detach_audio", "replace_all_v1"],
                  },
                  id: { type: "string", description: "Clip ID (required for update/remove/duplicate/detach_audio; optional for add/split)." },
                  clip_ids: {
                    type: "array",
                    items: { type: "string" },
                    description: "For op='batch_update': optional explicit clip IDs to patch.",
                  },
                  filter: {
                    type: "string",
                    enum: ["all", "sourced_broll", "non_speech"],
                    description: "For op='batch_update': target all clips on track, only sourced stock/YouTube B-roll, or all non-speech clips (e.g. mute all B-roll in 1 call).",
                  },
                  asset_id: { type: "string", description: "Valid Media Bin asset_id (required for add)." },
                  track: { type: "number", description: "Track number: 1 for main V1, 2+ for upper V2/V3/V4 B-roll, PiP, split-screen, or adjustment layers." },
                  timeline_start: { type: "number", description: "Start time in seconds (required for V2+ or split time)." },
                  duration: { type: "number", description: "Clip duration in seconds (0.5..60)." },
                  source_in: { type: "number", description: "Offset into source video in seconds." },
                  label: { type: "string" },
                  motion: {
                    description: "Preset string ('zoom_in'|'zoom_out'|'pan_left'|'pan_right'|'static') OR object {start_scale,end_scale,start_x,start_y,end_x,end_y,easing}.",
                  },
                  transition_in: {
                    type: "string",
                    enum: ["cut", "crossfade", "dip_black", "slide_left", "slide_up", "wipe_right", "zoom_in", "flash_white", "circle_open", "radial", "pixelize"],
                  },
                  transition_sec: { type: "number" },
                  speed: { type: "number", description: "Playback speed 0.25..4.0." },
                  volume: { type: "number", description: "Clip audio volume 0..1.5." },
                  j_cut_sec: { type: "number", description: "J-cut dialogue lead-in seconds (0..1.0)." },
                  opacity: { type: "number", description: "Layer opacity 0..1 (default 1.0)." },
                  rotation_deg: { type: "number", description: "Rotation angle in degrees (-360..360)." },
                  blend_mode: {
                    type: "string",
                    enum: ["normal", "screen", "multiply", "overlay", "lighten"],
                  },
                  crop: {
                    type: "object",
                    properties: {
                      top: { type: "number" },
                      right: { type: "number" },
                      bottom: { type: "number" },
                      left: { type: "number" },
                    },
                  },
                  mask: {
                    type: "object",
                    properties: {
                      shape: { type: "string", enum: ["none", "rounded_rect", "circle", "split_feather"] },
                      radius: { type: "number" },
                      feather: { type: "number" },
                    },
                  },
                  chroma_key: {
                    type: "object",
                    properties: {
                      enabled: { type: "boolean" },
                      color_hex: { type: "string", description: "Key hex color, e.g. '#00b140' for green screen." },
                      similarity: { type: "number", description: "Match tolerance 0.05..0.5 (default 0.22)." },
                      blend: { type: "number", description: "Edge feather 0..0.3 (default 0.08)." },
                    },
                  },
                  color: {
                    type: "object",
                    properties: {
                      brightness: { type: "number" },
                      contrast: { type: "number" },
                      saturation: { type: "number" },
                      temperature: { type: "number", description: "Warm (+1) / Cool (-1) white balance." },
                      tint: { type: "number", description: "Magenta (+1) / Green (-1) tint." },
                      exposure: { type: "number", description: "Exposure (-1..+1)." },
                      highlights: { type: "number" },
                      shadows: { type: "number" },
                      lut_preset: {
                        type: "string",
                        enum: ["none", "kodak_2383", "fuji_eternal", "cine_teal", "muted_doc", "pastel_film", "high_contrast_bw"],
                      },
                      lut_path: { type: "string" },
                    },
                  },
                  layout: {
                    type: "string",
                    enum: ["full", "pip", "split_left", "split_right", "split_top", "split_bottom"],
                  },
                  reverse: { type: "boolean" },
                  flip_h: { type: "boolean" },
                  freeze_frame: { type: "boolean" },
                  blur: { type: "number" },
                  camera_shake: { type: "number" },
                  rgb_glitch: { type: "number" },
                  light_leak: { type: "boolean" },
                  zoom_punch: { type: "boolean" },
                  stabilize: { type: "boolean", description: "1-click handheld video stabilization (deshake)." },
                  alternatives: { type: "array", items: { type: "string" } },
                  insert_index: { type: "number", description: "Optional 0-based position in V1 for add/reorder." },
                  split_at_sec: { type: "number", description: "Timeline timestamp (seconds) for op='split'." },
                  order_ids: { type: "array", items: { type: "string" }, description: "For op='reorder': full ordered list of V1 clip IDs." },
                  clips: {
                    type: "array",
                    description: "For op='replace_all_v1': full sequence of new V1 clips when assembling a brand-new cut from scratch.",
                    items: { type: "object" },
                  },
                },
                required: ["op"],
              },
            },
            repack_v1: {
              type: "boolean",
              description: "Contiguously repack V1 clips with zero black gaps after edits (default true).",
            },
          },
          required: ["ops"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "edit_overlays",
        description:
          "Surgically add, update, or remove overlays & programmatic motion graphics (titles, lower thirds, callouts, stingers, VFX, or custom_canvas using built-in fx.* helpers like fx.chapterCard, fx.diagonalSplit, fx.comparisonBars, fx.processFlow, fx.mapRoute, fx.stinger, fx.vfx, fx.photoStack, fx.browserWindow, fx.terminalCard, fx.bentoGrid, fx.kineticTitle, fx.subtitleBar, fx.dataChart). Untouched overlays remain completely intact.",
        parameters: {
          type: "object",
          properties: {
            ops: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  op: { type: "string", enum: ["add", "update", "remove", "duplicate", "clear"] },
                  id: { type: "string" },
                  kind: {
                    type: "string",
                    enum: [
                      "title",
                      "subtitle",
                      "lower_third",
                      "callout",
                      "spotlight",
                      "stat_counter",
                      "kinetic_intro",
                      "stinger_wipe",
                      "chapter_bumper",
                      "route_progress",
                      "viewfinder",
                      "custom_canvas",
                    ],
                  },
                  timeline_start: { type: "number" },
                  duration: { type: "number" },
                  text: { type: "string" },
                  subtext: { type: "string" },
                  x: { type: "number" },
                  y: { type: "number" },
                  font_size: { type: "number" },
                  color: { type: "string" },
                  bg_color: { type: "string" },
                  accent_color: { type: "string" },
                  animation: { type: "string", enum: ["fade", "slide_up", "pop", "typewriter"] },
                  box_width: { type: "number" },
                  box_height: { type: "number" },
                  render_code: {
                    type: "string",
                    description: "Pure deterministic Canvas2D JS body receiving (ctx,w,h,t,dur,p,accent,fx). Prefer 1-4 line fx.* helper calls.",
                  },
                },
                required: ["op"],
              },
            },
          },
          required: ["ops"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "set_keyframes",
        description:
          "Choreograph multi-point keyframed animation over time on a video clip (scale, x, y, rotation_deg, opacity, blur) OR an audio clip (volume_keyframes for music swells). Use this for multi-stop screen-demo zooms, smooth fade-ins/outs, floating PiP movement, or dynamic audio swells.",
        parameters: {
          type: "object",
          properties: {
            clip_id: { type: "string", description: "Target video clip ID (mutually exclusive with audio_id)." },
            audio_id: { type: "string", description: "Target audio clip ID for volume_keyframes automation." },
            scale: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
            x: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
            y: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
            rotation_deg: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
            opacity: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
            blur: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
            volume_keyframes: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
            clear: { type: "boolean", description: "If true, clear all keyframes on the target clip." },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "add_or_update_motion_template",
        description:
          "Create or update one or many typed MOGRT-style Motion Graphic Templates (chapter_card, diagonal_split, comparison_bars, process_flow, map_route, bento_grid, browser_window, terminal_card, photo_stack, kinetic_title, or svg_draw_on) in a SINGLE call. Pass either single-template fields OR an `ops` array to batch multiple templates at once!",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "Optional existing overlay ID to update (omit to add a new template)." },
            template_id: {
              type: "string",
              enum: [
                "chapter_card",
                "diagonal_split",
                "comparison_bars",
                "process_flow",
                "map_route",
                "bento_grid",
                "browser_window",
                "terminal_card",
                "photo_stack",
                "kinetic_title",
                "svg_draw_on",
              ],
            },
            timeline_start: { type: "number" },
            duration: { type: "number" },
            text: { type: "string", description: "Short readable timeline pill label." },
            accent_color: { type: "string" },
            props: {
              type: "object",
              description: "Template properties (e.g. {num, title, eyebrow, accentColor} for chapter_card; {title, items:[{label,value,unit,highlight}]} for comparison_bars; {title, lat, lon, zoom, mapStyle, points} for map_route; {label, sublabel, strokeColor, paths} for svg_draw_on).",
            },
            ops: {
              type: "array",
              description: "Batch mode: create or update multiple motion templates in one tool call.",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  template_id: { type: "string" },
                  timeline_start: { type: "number" },
                  duration: { type: "number" },
                  text: { type: "string" },
                  accent_color: { type: "string" },
                  props: { type: "object" },
                },
                required: ["template_id"],
              },
            },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "apply_speed_ramp",
        description:
          "Apply a smooth Premiere/CapCut-style variable Speed Ramp (time remapping) to a video clip — e.g. 'beat_drop' (fast 2.8x slamming into 0.4x slow-mo), 'hero_slowmo' (fast->slow->fast), 'fast_in', 'fast_out', 'none' (clear), or custom control points [{time_sec, value, easing}].",
        parameters: {
          type: "object",
          properties: {
            clip_id: { type: "string" },
            preset: {
              type: "string",
              enum: ["none", "hero_slowmo", "beat_drop", "fast_in", "fast_out", "custom"],
            },
            points: {
              type: "array",
              description: "Optional custom speed curve points [{time_sec, value (0.25..4.0), easing}].",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number" },
                  value: { type: "number" },
                  easing: { type: "string", enum: ["linear", "ease_in_out", "ease_out"] },
                },
                required: ["time_sec", "value"],
              },
            },
          },
          required: ["clip_id"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "add_adjustment_layer",
        description:
          "Add a Premiere/After Effects style Adjustment Layer on an upper video track (V2/V3) that applies a color grade, Film LUT, blur, or warm light leak across ALL underlying clips during [timeline_start, timeline_start + duration] — ideal for flashbacks, act mood shifts, or dream sequences.",
        parameters: {
          type: "object",
          properties: {
            timeline_start: { type: "number" },
            duration: { type: "number" },
            track: { type: "number", description: "Upper track number (default 3 so it sits above V2 B-roll)." },
            label: { type: "string" },
            opacity: { type: "number", description: "Effect intensity 0..1 (default 1.0)." },
            blur: { type: "number" },
            light_leak: { type: "boolean" },
            color: {
              type: "object",
              properties: {
                brightness: { type: "number" },
                contrast: { type: "number" },
                saturation: { type: "number" },
                temperature: { type: "number" },
                tint: { type: "number" },
                exposure: { type: "number" },
                highlights: { type: "number" },
                shadows: { type: "number" },
                lut_preset: {
                  type: "string",
                  enum: ["none", "kodak_2383", "fuji_eternal", "cine_teal", "muted_doc", "pastel_film", "high_contrast_bw"],
                },
              },
            },
          },
          required: ["timeline_start", "duration"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "edit_audio_and_style",
        description:
          "Update audio tracks (A1 VO, A2 BGM, A3+ SFX/Ambience — volume, fades, source_in, duck_under_speech, volume_keyframes), global film finishing (color_look, lut_preset, lut_path, letterbox, vignette, film_grain, chapter_bar, sound_fx, voice_enhance), track mute/lock states, and timeline markers.",
        parameters: {
          type: "object",
          properties: {
            style: {
              type: "object",
              properties: {
                color_look: {
                  type: "string",
                  enum: ["natural", "warm_golden", "cool_cinema", "teal_orange", "noir_bw"],
                },
                lut_preset: {
                  type: "string",
                  enum: ["none", "kodak_2383", "fuji_eternal", "cine_teal", "muted_doc", "pastel_film", "high_contrast_bw"],
                },
                lut_path: { type: "string" },
                letterbox: { type: "boolean" },
                vignette: { type: "boolean" },
                film_grain: { type: "number" },
                chapter_bar: { type: "boolean" },
                sound_fx: { type: "boolean" },
                voice_enhance: { type: "boolean" },
              },
            },
            audio_ops: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  op: { type: "string", enum: ["add", "update", "remove", "split", "duplicate"] },
                  id: { type: "string" },
                  asset_id: { type: "string" },
                  track: { type: "number", description: "1 = Voiceover/Dialogue, 2 = Music/BGM, 3+ = SFX/Ambience." },
                  timeline_start: { type: "number" },
                  split_at_sec: { type: "number", description: "For op='split': timeline timestamp in seconds." },
                  duration: { type: "number" },
                  source_in: { type: "number" },
                  volume: { type: "number" },
                  fade_in: { type: "number" },
                  fade_out: { type: "number" },
                  duck_under_speech: { type: "boolean" },
                },
                required: ["op"],
              },
            },
            marker_ops: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  op: { type: "string", enum: ["add", "update", "remove"] },
                  id: { type: "string" },
                  time: { type: "number" },
                  label: { type: "string" },
                  kind: { type: "string" },
                },
                required: ["op"],
              },
            },
            track_states: {
              type: "object",
              description:
                "Optional map of track keys (e.g. 'V1', 'V2', 'V3', 'A1', 'A2', 'A3') to { muted?: boolean, locked?: boolean } to mute/unmute or lock tracks.",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "manage_branches",
        description:
          "List timeline branches, create a named alternate cut branch (e.g. 'director-cut', 'short-teaser'), or switch the active branch without overwriting 'main'.",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list", "create", "switch"] },
            branch_name: { type: "string", description: "Target branch name (required for create/switch)." },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
    },
  ];

  // Host-backed multimodal / synthesis / scouting tools (only advertised when host provides them!)
  if (ctx.hosts?.captureFrames) {
    tools.push({
      type: "function",
      function: {
        name: "inspect_preview_frames",
        description:
          "Render and visually inspect 1–4 composited frames from the current working timeline at exact timestamps. Call this after creating complex motion graphics or layouts to verify typography legibility, framing, and alignment with your own eyes before finishing.",
        parameters: {
          type: "object",
          properties: {
            timestamps: {
              type: "array",
              items: { type: "number" },
              description: "1 to 4 timestamps in seconds (e.g. [1.2, 4.5, 9.0]).",
            },
          },
          required: ["timestamps"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.synthesizeVoiceover) {
    tools.push({
      type: "function",
      function: {
        name: "synthesize_voiceover",
        description:
          "Synthesize broadcast-EQ spoken voiceover (TTS) onto track A1 VO, automatically duck A2 background music, and sync V1 cuts + subtitles to the exact measured speech cues. Budget ~4.2 Chinese chars/sec or ~2.4 English words/sec.",
        parameters: {
          type: "object",
          properties: {
            voice: { type: "string", description: "Optional voice name or 'auto'." },
            speed: { type: "number", description: "Optional speaking rate (0.8..1.3, default 1.0)." },
            segments: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  start_sec: { type: "number" },
                  text: { type: "string" },
                },
                required: ["start_sec", "text"],
              },
              description: "Ordered narration cues aligned with scene starts.",
            },
          },
          required: ["segments"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.indexProjectMedia) {
    tools.push({
      type: "function",
      function: {
        name: "index_project_media",
        description:
          "Visually screen unindexed Media Bin photos & videos using timestamped contact sheets to log Film Dailies (usability verdict: hero/usable/marginal/reject, editorial_role, shot_scale, camera_motion, hook_score, safe_zone, and grounded best_windows sub-clips). ALWAYS call this first whenever unindexed_visual_count > 0 and you are selecting, assembling, or designing cuts from raw media.",
        parameters: {
          type: "object",
          properties: {
            asset_ids: {
              type: "array",
              items: { type: "string" },
              description: "Optional subset of asset_ids to index; omit to index all unindexed media.",
            },
            include_keyframes: {
              type: "boolean",
              description: "Whether to log temporal contact-sheet frames & best sub-clips for videos (default true).",
            },
          },
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.inspectAssetFrames) {
    tools.push({
      type: "function",
      function: {
        name: "inspect_asset_frames",
        description:
          "Source Monitor: visually inspect a raw Media Bin video or photo BEFORE placing it on the timeline. Extracts a crisp labeled contact sheet (2–9 frames) across the full clip or zoomed into a specific [start_sec .. end_sec] window so you can verify focus, watermarks, exact action beats, and precision source_in cut points.",
        parameters: {
          type: "object",
          properties: {
            asset_id: {
              type: "string",
              description: "Media Bin asset ID (e.g. 'v03' or 'p01').",
            },
            start_sec: {
              type: "number",
              description: "Optional start of time window inside the raw video (default 0).",
            },
            end_sec: {
              type: "number",
              description: "Optional end of time window inside the raw video (omit or 0 for full duration).",
            },
            count: {
              type: "integer",
              description: "Number of frames in the contact sheet (2–9, default 6).",
            },
          },
          required: ["asset_id"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.transcribeAssets) {
    tools.push({
      type: "function",
      function: {
        name: "transcribe_assets",
        description:
          "Transcribe spoken dialogue/narration on raw Media Bin clips (auto-targets speech-bearing clips when asset_ids is omitted) and detect repeated takes (take_group) so you know what is said in each take and can pick the cleanest delivery.",
        parameters: {
          type: "object",
          properties: {
            asset_ids: {
              type: "array",
              items: { type: "string" },
              description: "Optional subset of video/audio asset_ids to transcribe; omit to transcribe all untranstcribed speech clips.",
            },
          },
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.readDataAsset && hasDataAssets) {
    tools.push({
      type: "function",
      function: {
        name: "read_data_asset",
        description:
          "Read, paginate, search, or parse subtitle cues from the FULL contents of an attached data/document asset (CSV, JSON, MD, TXT, PDF, DOCX, SRT, VTT) without 4KB truncation.",
        parameters: {
          type: "object",
          properties: {
            asset_id: { type: "string", description: "Data asset ID (e.g. 'd01')." },
            start_line: { type: "integer", description: "1-based start line (default 1)." },
            limit: { type: "integer", description: "Max lines to return (default 120, max 300)." },
            query: { type: "string", description: "Optional case-insensitive filter substring to search matching lines." },
            parse_subtitles: {
              type: "boolean",
              description: "If true (or if file is .srt/.vtt), also parse and return timed subtitle cues [{start, end, text}].",
            },
          },
          required: ["asset_id"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.browseLocalFolder) {
    tools.push({
      type: "function",
      function: {
        name: "browse_local_folder",
        description:
          "List supported media & document files inside a local folder path the user explicitly mentioned (read-only; blocks sensitive OS/key directories). Follow up with import_local_media to bring chosen files into the project.",
        parameters: {
          type: "object",
          properties: {
            dir_path: {
              type: "string",
              description: "Absolute or ~/ folder path (e.g. '~/Downloads/BerlinTrip').",
            },
          },
          required: ["dir_path"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.importLocalMedia) {
    tools.push({
      type: "function",
      function: {
        name: "import_local_media",
        description:
          "Import specific local video, photo, audio, or document files (from browse_local_folder or user-given paths) into the active project with full Rust signal & keyframe indexing. Returns the newly created asset IDs.",
        parameters: {
          type: "object",
          properties: {
            paths: {
              type: "array",
              items: { type: "string" },
              description: "Up to 20 local file paths to import into the project.",
            },
          },
          required: ["paths"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.scoutMedia) {
    tools.push({
      type: "function",
      function: {
        name: "scout_online_media",
        description:
          "Search and import verified royalty-free stock video B-roll, archival photos, background music (BGM), or sound effects (SFX) into the Media Bin when the user asks for media that isn't in their local project yet. Returns newly imported asset_ids you can immediately place on the timeline.",
        parameters: {
          type: "object",
          properties: {
            tasks: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: ["audio_bgm", "audio_sfx", "video", "photo"] },
                  query: { type: "string", description: "Concise English search keywords." },
                  role: { type: "string", description: "How this asset will be used in the cut." },
                  orientation: { type: "string", enum: ["landscape", "portrait"] },
                },
                required: ["kind", "query", "role"],
              },
            },
          },
          required: ["tasks"],
          additionalProperties: false,
        },
      },
    });
  }

  // Co-Pilot dialogue tools (ONLY when autonomy === "copilot" && !forceExecute)
  if (ctx.allowDialogue) {
    tools.push(
      {
        type: "function",
        function: {
          name: "ask_clarification",
          description:
            "Ask the user 1–2 concise visual multiple-choice questions BEFORE editing when their request is genuinely ambiguous (e.g., broad 'add animation' / 'make it cooler' without specifying style/layer). Always put your top recommendation at index 0 with recommended_reason.",
          parameters: {
            type: "object",
            properties: {
              reply: { type: "string", description: "1 friendly sentence in the user's language." },
              questions: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    question: { type: "string" },
                    options: { type: "array", items: { type: "string" } },
                    recommended_index: { type: "number" },
                    recommended_reason: { type: "string" },
                  },
                  required: ["question", "options"],
                },
              },
            },
            required: ["reply", "questions"],
            additionalProperties: false,
          },
        },
      },
      {
        type: "function",
        function: {
          name: "propose_direction",
          description:
            "Present a concrete multi-layer visual & animation blueprint for 1-click user approval before making a major stylistic overhaul or when the user asks to plan first.",
          parameters: {
            type: "object",
            properties: {
              reply: { type: "string", description: "1 friendly sentence in the user's language." },
              title: { type: "string" },
              style_summary: { type: "string" },
              animations: { type: "array", items: { type: "string" } },
              pacing_and_audio: { type: "string" },
              execution_prompt: {
                type: "string",
                description: "Self-contained instruction to execute this exact plan when approved.",
              },
            },
            required: ["reply", "title", "style_summary", "animations", "pacing_and_audio", "execution_prompt"],
            additionalProperties: false,
          },
        },
      }
    );
  }

  // Dynamic MCP tools from connected & enabled MCP connectors!
  const connectors = (ctx.hosts?.mcpConnectors ?? []).filter(
    (c) => c.enabled && c.status === "connected" && c.tools.length > 0
  );
  if (ctx.hosts?.callMcpTool) {
    for (const conn of connectors) {
      for (const t of conn.tools.slice(0, 12)) {
        tools.push({
          type: "function",
          function: {
            name: mcpSafeToolName(conn.id, t.name),
            description: `[MCP: ${conn.name}] ${t.description || t.name}`,
            parameters: {
              type: "object",
              properties: {
                args: {
                  type: "object",
                  description: "Arguments object to pass to the MCP tool.",
                },
              },
              additionalProperties: true,
            },
          },
        });
      }
    }
  }

  return tools;
}

function nextUniqueId(existing: Set<string>, prefix: string): string {
  let seq = existing.size + 1;
  let candidate = `${prefix}${String(seq).padStart(2, "0")}`;
  while (existing.has(candidate)) {
    seq += 1;
    candidate = `${prefix}${String(seq).padStart(2, "0")}`;
  }
  existing.add(candidate);
  return candidate;
}

function buildClipFromInput(
  raw: Record<string, unknown>,
  id: string,
  validVisual: Set<string>,
  existing?: VideoClip,
  assets?: MediaAsset[],
  hasActiveAudioTrack?: boolean
): VideoClip | null {
  const isAdjustment =
    raw.is_adjustment_layer !== undefined
      ? Boolean(raw.is_adjustment_layer)
      : existing?.is_adjustment_layer ?? false;
  const assetId = isAdjustment
    ? "adjustment"
    : typeof raw.asset_id === "string"
    ? raw.asset_id
    : existing?.asset_id;
  if (!isAdjustment && (!assetId || !validVisual.has(assetId))) return null;

  const track =
    raw.track !== undefined
      ? clamp(Math.round(Number(raw.track) || 1), 1, 8)
      : existing?.track ?? (isAdjustment ? 3 : 1);
  const isUpper = track >= 2;
  const timelineStart = Math.max(
    0,
    round2(Number(raw.timeline_start ?? existing?.timeline_start ?? 0) || 0)
  );
  const duration = clamp(
    round2(Number(raw.duration ?? existing?.duration ?? 3.0) || 3.0),
    0.5,
    60
  );
  const transKind =
    raw.transition_in !== undefined
      ? sanitizeTransition(raw.transition_in)
      : existing?.transition_in ?? "cut";
  const transSec =
    raw.transition_sec !== undefined
      ? clamp(Number(raw.transition_sec) || 0, 0, 1.0)
      : raw.transition_in !== undefined
      ? transKind === "cut"
        ? 0
        : 0.35
      : existing?.transition_sec ?? 0;

  const colorObj = (raw.color as Partial<VideoClip["color"]> | undefined) ?? {};
  const baseColor = existing?.color ?? { brightness: 0, contrast: 1, saturation: 1 };

  const cropObj =
    raw.crop && typeof raw.crop === "object"
      ? ({
          top: clamp(Number((raw.crop as Partial<ClipCrop>).top ?? 0) || 0, 0, 0.45),
          right: clamp(Number((raw.crop as Partial<ClipCrop>).right ?? 0) || 0, 0, 0.45),
          bottom: clamp(Number((raw.crop as Partial<ClipCrop>).bottom ?? 0) || 0, 0, 0.45),
          left: clamp(Number((raw.crop as Partial<ClipCrop>).left ?? 0) || 0, 0, 0.45),
        } satisfies ClipCrop)
      : existing?.crop;

  const maskObj =
    raw.mask && typeof raw.mask === "object"
      ? ({
          shape: sanitizeMaskShape((raw.mask as Partial<ClipMask>).shape),
          radius:
            (raw.mask as Partial<ClipMask>).radius !== undefined
              ? clamp(Number((raw.mask as Partial<ClipMask>).radius) || 28, 0, 200)
              : existing?.mask?.radius,
          feather:
            (raw.mask as Partial<ClipMask>).feather !== undefined
              ? clamp(Number((raw.mask as Partial<ClipMask>).feather) || 0, 0, 1)
              : existing?.mask?.feather,
        } satisfies ClipMask)
      : existing?.mask;

  const chromaObj =
    raw.chroma_key && typeof raw.chroma_key === "object"
      ? ({
          enabled: Boolean((raw.chroma_key as Partial<ChromaKeySpec>).enabled),
          color_hex:
            typeof (raw.chroma_key as Partial<ChromaKeySpec>).color_hex === "string"
              ? (raw.chroma_key as Partial<ChromaKeySpec>).color_hex!
              : existing?.chroma_key?.color_hex ?? "#00b140",
          similarity: clamp(
            Number((raw.chroma_key as Partial<ChromaKeySpec>).similarity ?? existing?.chroma_key?.similarity ?? 0.22),
            0.02,
            0.6
          ),
          blend: clamp(
            Number((raw.chroma_key as Partial<ChromaKeySpec>).blend ?? existing?.chroma_key?.blend ?? 0.08),
            0,
            0.4
          ),
        } satisfies ChromaKeySpec)
      : existing?.chroma_key;

  return {
    id,
    asset_id: assetId!,
    track,
    timeline_start: timelineStart,
    duration,
    source_in: Math.max(0, round2(Number(raw.source_in ?? existing?.source_in ?? 0) || 0)),
    motion:
      raw.motion !== undefined
        ? resolveMotionInput(raw.motion, existing?.motion, isUpper)
        : existing?.motion ?? resolveMotionInput(undefined, undefined, isUpper),
    transition_in: transKind,
    transition_sec: transSec,
    color: {
      brightness: clamp(Number(colorObj.brightness ?? baseColor.brightness), -0.35, 0.35),
      contrast: clamp(Number(colorObj.contrast ?? baseColor.contrast), 0.65, 1.45),
      saturation: clamp(Number(colorObj.saturation ?? baseColor.saturation), 0.0, 1.8),
      temperature: clamp(Number(colorObj.temperature ?? baseColor.temperature ?? 0), -1, 1),
      tint: clamp(Number(colorObj.tint ?? baseColor.tint ?? 0), -1, 1),
      exposure: clamp(Number(colorObj.exposure ?? baseColor.exposure ?? 0), -1, 1),
      highlights: clamp(Number(colorObj.highlights ?? baseColor.highlights ?? 0), -1, 1),
      shadows: clamp(Number(colorObj.shadows ?? baseColor.shadows ?? 0), -1, 1),
      lut_preset:
        colorObj.lut_preset !== undefined
          ? sanitizeLutPreset(colorObj.lut_preset)
          : baseColor.lut_preset ?? "none",
      lut_path:
        colorObj.lut_path !== undefined
          ? colorObj.lut_path
            ? String(colorObj.lut_path)
            : null
          : baseColor.lut_path ?? null,
    },
    speed: clamp(Number(raw.speed ?? existing?.speed ?? 1) || 1, 0.25, 4.0),
    volume: (() => {
      if (raw.volume !== undefined) return clamp(Number(raw.volume), 0, 1.5);
      if (existing) return clamp(existing.volume, 0, 1.5);
      const asset = assets && assetId ? assetById(assets, assetId) : undefined;
      if (asset?.kind === "video" && !hasDetectedSpeech(asset)) {
        if (isSourcedBrollAsset(asset) || hasActiveAudioTrack) return 0;
      }
      return 0.85;
    })(),
    label: typeof raw.label === "string" ? raw.label.slice(0, 64) : existing?.label ?? assetId!,
    alternatives: Array.isArray(raw.alternatives)
      ? raw.alternatives.map(String).filter((aid) => validVisual.has(aid) && aid !== assetId)
      : existing?.alternatives ?? [],
    reverse: raw.reverse !== undefined ? Boolean(raw.reverse) : existing?.reverse ?? false,
    flip_h: raw.flip_h !== undefined ? Boolean(raw.flip_h) : existing?.flip_h ?? false,
    blur: raw.blur !== undefined ? clamp(Number(raw.blur) || 0, 0, 1) : existing?.blur ?? 0,
    freeze_frame:
      raw.freeze_frame !== undefined ? Boolean(raw.freeze_frame) : existing?.freeze_frame ?? false,
    layout: raw.layout !== undefined ? sanitizeLayout(raw.layout) : existing?.layout ?? "full",
    camera_shake:
      raw.camera_shake !== undefined
        ? clamp(Number(raw.camera_shake) || 0, 0, 1)
        : existing?.camera_shake ?? 0,
    rgb_glitch:
      raw.rgb_glitch !== undefined
        ? clamp(Number(raw.rgb_glitch) || 0, 0, 1)
        : existing?.rgb_glitch ?? 0,
    light_leak:
      raw.light_leak !== undefined ? Boolean(raw.light_leak) : existing?.light_leak ?? false,
    zoom_punch:
      raw.zoom_punch !== undefined ? Boolean(raw.zoom_punch) : existing?.zoom_punch ?? false,
    j_cut_sec:
      raw.j_cut_sec !== undefined
        ? clamp(round2(Number(raw.j_cut_sec) || 0), 0, 1.0)
        : existing?.j_cut_sec ?? 0,
    opacity:
      raw.opacity !== undefined
        ? clamp(round2(Number(raw.opacity)), 0, 1)
        : existing?.opacity ?? 1.0,
    rotation_deg:
      raw.rotation_deg !== undefined
        ? clamp(round2(Number(raw.rotation_deg) || 0), -360, 360)
        : existing?.rotation_deg ?? 0,
    blend_mode:
      raw.blend_mode !== undefined
        ? sanitizeBlendMode(raw.blend_mode)
        : existing?.blend_mode ?? "normal",
    crop: cropObj,
    mask: maskObj,
    chroma_key: chromaObj,
    keyframes: existing?.keyframes,
    is_adjustment_layer: isAdjustment,
    speed_ramp: existing?.speed_ramp ?? null,
    stabilize:
      raw.stabilize !== undefined ? Boolean(raw.stabilize) : existing?.stabilize ?? false,
  };
}

/**
 * Execute a single Director tool call against the mutable `DirectorToolContext`.
 * Every tool returns structured JSON feedback so the LLM can verify its work or self-correct.
 */
export async function executeDirectorTool(
  ctx: DirectorToolContext,
  toolName: string,
  rawArgs: Record<string, unknown>
): Promise<ToolExecutionResult> {
  const startedAt = Date.now();
  const finish = (res: ToolExecutionResult): ToolExecutionResult => {
    ctx.toolLog.push({
      name: toolName,
      label: res.label,
      ok: res.ok,
      summary: res.summary,
      durationMs: Math.max(1, Date.now() - startedAt),
    });
    return res;
  };

  try {
    // Dynamic MCP tool dispatch
    if (toolName.startsWith("mcp__") && ctx.hosts?.callMcpTool) {
      const connectors = (ctx.hosts.mcpConnectors ?? []).filter(
        (c) => c.enabled && c.status === "connected"
      );
      for (const conn of connectors) {
        for (const t of conn.tools) {
          if (mcpSafeToolName(conn.id, t.name) === toolName) {
            const payload =
              rawArgs.args && typeof rawArgs.args === "object"
                ? (rawArgs.args as Record<string, unknown>)
                : rawArgs;
            const out = await ctx.hosts.callMcpTool(conn, t.name, payload);
            return finish({
              ok: true,
              label: `MCP · ${conn.name}: ${t.name}`,
              summary: `Called ${t.name} on ${conn.name}`,
              data: { ok: true, result: out },
            });
          }
        }
      }
      return finish({
        ok: false,
        label: `MCP tool not found`,
        summary: `Unknown MCP tool ${toolName}`,
        data: { ok: false, error: `MCP tool '${toolName}' is not connected.` },
      });
    }

    switch (toolName) {
      case "get_timeline_overview": {
        const overview = buildCompactTimelineOverview(ctx.timeline, ctx.project.assets);
        return finish({
          ok: true,
          label: "Inspected timeline state",
          summary: `${ctx.timeline.video_clips.length} clips · ${ctx.timeline.overlays.length} overlays · ${overview.total_duration_sec}s`,
          data: { ok: true, timeline: overview },
        });
      }

      case "inspect_asset_details": {
        const ids = Array.isArray(rawArgs.asset_ids) ? rawArgs.asset_ids.map(String).slice(0, 6) : [];
        const details = ids.map((id) => {
          const a = assetById(ctx.project.assets, id);
          if (!a) return { id, error: "Asset not found" };
          return {
            id: a.id,
            filename: a.filename,
            kind: a.kind,
            resolution: `${a.width}x${a.height}`,
            duration_sec: round2(a.duration_sec),
            fps: round2(a.fps),
            has_audio: a.has_audio,
            captured_at: a.captured_at ?? null,
            orientation: a.signals.orientation,
            quality_score: Math.round(a.signals.quality_score),
            scene_group: a.signals.scene_group,
            culled: a.signals.culled,
            cull_reason: a.signals.cull_reason ?? null,
            visual_indexed: Boolean(a.signals.visual_indexed),
            usability: a.signals.usability ?? null,
            usability_reason: a.signals.usability_reason ?? null,
            editorial_role: a.signals.editorial_role ?? null,
            shot_scale: a.signals.shot_scale ?? null,
            camera_motion: a.signals.camera_motion ?? null,
            camera_stability: a.signals.camera_stability ?? null,
            hook_score: a.signals.hook_score ?? null,
            audio_class: a.signals.audio_class ?? null,
            bgm_has_vocals: a.signals.bgm_has_vocals ?? null,
            audio_mood: a.signals.audio_mood ?? null,
            take_group: a.signals.take_group ?? null,
            recommended_subclips: a.signals.recommended_subclips ?? [],
            photometry: {
              brightness: round2(a.signals.brightness),
              contrast: round2(a.signals.contrast),
              saturation: round2(a.signals.saturation),
              sharpness: round2(a.signals.sharpness),
              dominant_hex: a.signals.dominant_hex,
              lighting: a.signals.lighting,
            },
            focal_point: a.signals.focal_point,
            safe_zone: a.signals.safe_zone,
            caption: a.signals.visual_caption,
            tags: a.signals.tags,
            keyframes: (a.keyframes ?? []).map((k) => ({
              time: round2(k.time),
              caption: k.caption,
              sharpness: k.sharpness ?? undefined,
              brightness: k.brightness ?? undefined,
              motion_delta: k.motion_delta ?? undefined,
            })),
            bpm: a.signals.bpm,
            beats: a.signals.beats.slice(0, 240),
            music_drops_sec: a.kind === "audio" ? detectMusicDrops(a) : [],
            energy_curve:
              a.kind === "audio" && a.signals.energy_curve.length > 0
                ? a.signals.energy_curve.slice(0, 120).map((v) => round2(v))
                : undefined,
            speech_segments: a.signals.speech_segments.slice(0, 80),
            transcript: a.signals.transcript,
            transcript_words_count: a.signals.transcript_words?.length ?? 0,
            filler_words: (a.signals.transcript_words ?? [])
              .filter((w) => w.filler)
              .slice(0, 40),
            data_preview: a.data_preview ? a.data_preview.slice(0, 4000) : undefined,
          };
        });
        return finish({
          ok: true,
          label: `Inspected ${details.length} asset${details.length === 1 ? "" : "s"}`,
          summary: ids.join(", "),
          data: { ok: true, assets: details },
        });
      }

      case "inspect_item_details": {
        const ids = Array.isArray(rawArgs.ids) ? rawArgs.ids.map(String).slice(0, 8) : [];
        const found: Record<string, unknown>[] = [];
        for (const id of ids) {
          const vc = ctx.timeline.video_clips.find((c) => c.id === id);
          if (vc) {
            found.push({ item_type: "video_clip", ...vc });
            continue;
          }
          const ov = ctx.timeline.overlays.find((o) => o.id === id);
          if (ov) {
            found.push({ item_type: "overlay", ...ov });
            continue;
          }
          const au = ctx.timeline.audio_clips.find((a) => a.id === id);
          if (au) {
            found.push({ item_type: "audio_clip", ...au });
            continue;
          }
          found.push({ id, error: "Not found on active timeline" });
        }
        return finish({
          ok: true,
          label: `Inspected ${ids.join(", ")}`,
          summary: `Loaded full details for ${ids.length} item(s)`,
          data: { ok: true, items: found },
        });
      }

      case "run_timeline_linter": {
        const autofix = Boolean(rawArgs.autofix);
        let report: LintReport;
        if (ctx.hosts?.runLinter) {
          const out = await ctx.hosts.runLinter(ctx.timeline, autofix);
          ctx.timeline = out.timeline;
          report = out.report;
          // Merge static canvas, audio-mix, and source-EOF audit issues AND recompute score/passed accurately
          const canvasIssues = auditCustomCanvasCode(ctx.timeline);
          const audioIssues = auditAudioMix(ctx.timeline, ctx.project.assets);
          const eofIssues: LintReport["issues"] = [];
          for (const vc of ctx.timeline.video_clips) {
            if (vc.is_adjustment_layer || vc.freeze_frame) continue;
            const a = assetById(ctx.project.assets, vc.asset_id);
            if (!a || a.kind !== "video" || a.duration_sec <= 0.5) continue;
            const endNeeded = vc.source_in + vc.duration * Math.max(0.25, vc.speed || 1);
            if (endNeeded > a.duration_sec + 0.2) {
              eofIssues.push({
                code: "SOURCE_EOF_OVERRUN",
                severity: "warning",
                message: `Clip '${vc.id}' reads to ${endNeeded.toFixed(1)}s of '${a.filename}' (only ${a.duration_sec.toFixed(1)}s long) — will freeze on the last frame.`,
                time: vc.timeline_start,
                clip_id: vc.id,
                auto_fixable: true,
              });
            }
          }
          const extraIssues: LintReport["issues"] = [
            ...canvasIssues.map((ci) => ({
              code: "CANVAS_AUDIT",
              severity: (ci.severity === "critical" ? "error" : "warning") as "error" | "warning",
              message: `${ci.observation} Fix: ${ci.fix_directive}`,
              time: ci.timestamp_sec,
              auto_fixable: false,
            })),
            ...audioIssues.map((ai) => ({
              code: /duck_under_speech/i.test(ai.observation) ? "UNDUCKED_BGM_UNDER_VO" : "AUDIO_MIX_CLASH",
              severity: (ai.severity === "critical" ? "error" : "warning") as "error" | "warning",
              message: `${ai.observation} Fix: ${ai.fix_directive}`,
              time: ai.timestamp_sec,
              auto_fixable: true,
            })),
            ...eofIssues,
          ];
          if (extraIssues.length > 0) {
            const mergedIssues = [...report.issues, ...extraIssues];
            const errCount = mergedIssues.filter((i) => i.severity === "error").length;
            const warnCount = mergedIssues.filter((i) => i.severity === "warning").length;
            const infoCount = mergedIssues.filter((i) => i.severity === "info").length;
            const recomputedScore = Math.max(0, 100 - errCount * 30 - warnCount * 8 - infoCount * 2);
            report = {
              passed: errCount === 0,
              score: Math.min(report.score, recomputedScore),
              issues: mergedIssues,
            };
          }
        } else {
          if (autofix) {
            ctx.timeline = autoFixTimelineLocal(ctx.timeline, ctx.project.assets);
          }
          report = runLocalFallbackLinter(ctx.timeline, ctx.project.assets);
        }
        return finish({
          ok: true,
          label: `Timeline Linter (${report.score}/100)`,
          summary: `${report.issues.length} issue${report.issues.length === 1 ? "" : "s"} · score ${report.score}/100`,
          data: { ok: true, report },
        });
      }

      case "inspect_preview_frames": {
        if (!ctx.hosts?.captureFrames) {
          return finish({
            ok: false,
            label: "Preview capture unavailable",
            summary: "No live canvas available in this environment",
            data: { ok: false, error: "Preview frame capture is not available in headless mode." },
          });
        }
        const total = Math.max(0.5, timelineDuration(ctx.timeline));
        const rawTs = Array.isArray(rawArgs.timestamps) ? rawArgs.timestamps : [];
        const timestamps = rawTs
          .map((t) => clamp(round2(Number(t) || 0), 0.05, Math.max(0.1, total - 0.05)))
          .slice(0, 4);
        if (timestamps.length === 0) {
          timestamps.push(round2(total * 0.15), round2(total * 0.5), round2(total * 0.85));
        }
        const frames = await ctx.hosts.captureFrames(ctx.timeline, timestamps);
        ctx.pendingVisualFrames.push(...frames);
        return finish({
          ok: true,
          label: `Inspected ${frames.length} preview frame${frames.length === 1 ? "" : "s"}`,
          summary: `Captured at ${timestamps.map((t) => `${t}s`).join(", ")}`,
          data: {
            ok: true,
            captured_timestamps: frames.map((f) => f.timestamp_sec),
            note: "Rendered frames are attached in the next user message for visual inspection.",
          },
          frames,
        });
      }

      case "index_project_media": {
        if (!ctx.hosts?.indexProjectMedia) {
          return finish({
            ok: false,
            label: "Media indexing unavailable",
            summary: "Visual media indexer is not available in this environment",
            data: { ok: false, error: "Visual media indexing is unavailable." },
          });
        }
        const assetIds = Array.isArray(rawArgs.asset_ids)
          ? rawArgs.asset_ids.map(String).filter(Boolean)
          : undefined;
        const includeKeyframes = rawArgs.include_keyframes !== false;
        const idxRes = await ctx.hosts.indexProjectMedia({ assetIds, includeKeyframes });
        ctx.project = idxRes.project;
        const indexedAssets = ctx.project.assets
          .filter(
            (a) =>
              (a.kind === "photo" || a.kind === "video") &&
              (!assetIds || assetIds.includes(a.id))
          )
          .map((a) => ({
            id: a.id,
            filename: a.filename,
            kind: a.kind,
            duration_sec: round2(a.duration_sec),
            captured_at: a.captured_at ?? null,
            usability: a.signals.usability ?? null,
            usability_reason: a.signals.usability_reason ?? null,
            editorial_role: a.signals.editorial_role ?? null,
            shot_scale: a.signals.shot_scale ?? null,
            camera_motion: a.signals.camera_motion ?? null,
            hook_score: a.signals.hook_score ?? null,
            visual_caption: a.signals.visual_caption ?? null,
            tags: a.signals.tags ?? [],
            lighting: a.signals.lighting ?? null,
            safe_zone: a.signals.safe_zone ?? null,
            best_windows: (a.signals.recommended_subclips ?? []).map((sc) => ({
              start: sc.start,
              end: sc.end,
              score: sc.score,
              label: sc.label,
            })),
            keyframes: (a.keyframes ?? [])
              .filter((k) => Boolean(k.caption))
              .map((k) => ({ t: round2(k.time), caption: k.caption })),
          }));
        return finish({
          ok: true,
          label: `Indexed ${idxRes.captionedCount} shot${idxRes.captionedCount === 1 ? "" : "s"} & ${idxRes.keyframedVideosCount} video${idxRes.keyframedVideosCount === 1 ? "" : "s"}`,
          summary: idxRes.summary,
          data: {
            ok: true,
            captioned_count: idxRes.captionedCount,
            keyframed_videos_count: idxRes.keyframedVideosCount,
            summary: idxRes.summary,
            assets: indexedAssets,
          },
        });
      }

      case "inspect_asset_frames": {
        if (!ctx.hosts?.inspectAssetFrames) {
          return finish({
            ok: false,
            label: "Source Monitor unavailable",
            summary: "Raw asset frame inspection is unavailable in this environment",
            data: { ok: false, error: "inspect_asset_frames host hook unavailable." },
          });
        }
        const assetId = String(rawArgs.asset_id || "").trim();
        const asset = assetById(ctx.project.assets, assetId);
        if (!asset) {
          return finish({
            ok: false,
            label: `Asset ${assetId} not found`,
            summary: "Unknown asset_id",
            data: { ok: false, error: `Asset '${assetId}' not found in Media Bin.` },
          });
        }
        const startSec = coerceFiniteNum(rawArgs.start_sec) ?? 0;
        const endSec = coerceFiniteNum(rawArgs.end_sec) ?? 0;
        const count = Math.max(1, Math.min(9, Math.round(coerceFiniteNum(rawArgs.count) ?? 6)));
        const shot = await ctx.hosts.inspectAssetFrames({
          assetId: asset.id,
          startSec: Math.max(0, startSec),
          endSec: Math.max(0, endSec),
          count,
        });
        if (!shot || !shot.dataUrl) {
          return finish({
            ok: false,
            label: `Could not inspect ${asset.id}`,
            summary: "Frame extraction returned no image",
            data: { ok: false, error: `Failed to capture frames for ${asset.id}.` },
          });
        }
        const sample: RenderedFrameSample = {
          timestamp_sec: shot.timestamps[0] ?? startSec,
          label: shot.label,
          data_url: shot.dataUrl,
        };
        ctx.pendingVisualFrames.push(sample);
        return finish({
          ok: true,
          label: `Source Monitor: ${asset.id} (${shot.timestamps.length} frame${shot.timestamps.length === 1 ? "" : "s"})`,
          summary: shot.timestamps.map((t) => `${t.toFixed(1)}s`).join(", "),
          data: {
            ok: true,
            asset_id: asset.id,
            filename: asset.filename,
            duration_sec: round2(asset.duration_sec),
            timestamps: shot.timestamps,
            note: "Contact sheet attached in the next message with burned-in #N timestamp badges.",
          },
          frames: [sample],
        });
      }

      case "read_data_asset": {
        const assetId = String(rawArgs.asset_id || "").trim();
        const asset = assetById(ctx.project.assets, assetId);
        if (!asset) {
          return finish({
            ok: false,
            label: `Data asset ${assetId} not found`,
            summary: "Unknown asset_id",
            data: { ok: false, error: `Asset '${assetId}' not found.` },
          });
        }
        const startLine = Math.max(1, Math.round(coerceFiniteNum(rawArgs.start_line) ?? 1));
        const limit = Math.max(1, Math.min(300, Math.round(coerceFiniteNum(rawArgs.limit) ?? 120)));
        const query = typeof rawArgs.query === "string" && rawArgs.query.trim() ? rawArgs.query.trim() : undefined;
        const wantSubs = coerceBool(rawArgs.parse_subtitles) ?? /\.(srt|vtt)$/i.test(asset.filename);
        if (ctx.hosts?.readDataAsset) {
          const res = await ctx.hosts.readDataAsset({
            assetId: asset.id,
            startLine,
            limit,
            query,
            parseSubtitles: wantSubs,
          });
          return finish({
            ok: res.ok,
            label: `Read ${asset.filename} (L${res.startLine}–${res.endLine}/${res.totalLines})`,
            summary: res.cues?.length ? `${res.cues.length} subtitle cues` : `${res.totalLines} lines`,
            data: res,
          });
        }
        const rawText = asset.data_preview ?? "";
        const allLines = rawText.split("\n");
        const filtered = query
          ? allLines.filter((l) => l.toLowerCase().includes(query.toLowerCase()))
          : allLines;
        const slice = filtered.slice(startLine - 1, startLine - 1 + limit);
        const cues = wantSubs ? parseSubtitleCues(rawText) : undefined;
        return finish({
          ok: true,
          label: `Read ${asset.filename}`,
          summary: cues?.length ? `${cues.length} subtitle cues` : `${slice.length} lines`,
          data: {
            ok: true,
            filename: asset.filename,
            totalLines: allLines.length,
            startLine,
            endLine: startLine + slice.length - 1,
            content: slice.join("\n"),
            cues,
          },
        });
      }

      case "browse_local_folder": {
        if (!ctx.hosts?.browseLocalFolder) {
          return finish({
            ok: false,
            label: "Local folder browse unavailable",
            summary: "Host hook unavailable",
            data: { ok: false, error: "browse_local_folder is unavailable in this environment." },
          });
        }
        const dirPath = String(rawArgs.dir_path || "").trim();
        if (!dirPath) {
          return finish({
            ok: false,
            label: "Missing folder path",
            summary: "dir_path required",
            data: { ok: false, error: "dir_path is required." },
          });
        }
        const res = await ctx.hosts.browseLocalFolder({ dirPath });
        return finish({
          ok: res.ok,
          label: `Listed ${res.files.length} file${res.files.length === 1 ? "" : "s"} in folder`,
          summary: res.dirPath,
          data: res,
        });
      }

      case "import_local_media": {
        if (!ctx.hosts?.importLocalMedia) {
          return finish({
            ok: false,
            label: "Local media import unavailable",
            summary: "Host hook unavailable",
            data: { ok: false, error: "import_local_media is unavailable in this environment." },
          });
        }
        const paths = Array.isArray(rawArgs.paths)
          ? rawArgs.paths.map((p) => String(p || "").trim()).filter(Boolean).slice(0, 20)
          : [];
        if (paths.length === 0) {
          return finish({
            ok: false,
            label: "No paths provided",
            summary: "paths array empty",
            data: { ok: false, error: "Provide at least one file path in paths." },
          });
        }
        const res = await ctx.hosts.importLocalMedia({ paths });
        if (res.project) ctx.project = res.project;
        return finish({
          ok: res.ok,
          label: `Imported ${res.assets.length} local file${res.assets.length === 1 ? "" : "s"}`,
          summary: res.assets.map((a) => `${a.id}:${a.filename}`).join(", "),
          data: {
            ok: res.ok,
            imported: res.assets.map((a) => ({
              id: a.id,
              filename: a.filename,
              kind: a.kind,
              duration_sec: round2(a.duration_sec),
              quality_score: Math.round(a.signals.quality_score),
              audio_class: a.signals.audio_class ?? null,
            })),
          },
        });
      }

      case "transcribe_assets": {
        if (!ctx.hosts?.transcribeAssets) {
          return finish({
            ok: false,
            label: "Batch transcription unavailable",
            summary: "Transcription host hook unavailable",
            data: { ok: false, error: "transcribe_assets is unavailable in this environment." },
          });
        }
        const assetIds = Array.isArray(rawArgs.asset_ids)
          ? rawArgs.asset_ids.map(String).filter(Boolean)
          : undefined;
        const trRes = await ctx.hosts.transcribeAssets({ assetIds });
        ctx.project = trRes.project;
        const transcripts = ctx.project.assets
          .filter(
            (a) =>
              Boolean(a.signals.transcript) &&
              (!assetIds || assetIds.includes(a.id))
          )
          .map((a) => ({
            id: a.id,
            filename: a.filename,
            duration_sec: round2(a.duration_sec),
            take_group: a.signals.take_group ?? null,
            transcript: a.signals.transcript!.slice(0, 600),
            word_count: a.signals.transcript_words?.length ?? 0,
            filler_count: (a.signals.transcript_words ?? []).filter((w) => w.filler).length,
          }));
        return finish({
          ok: true,
          label: `Transcribed ${trRes.transcribedCount} clip${trRes.transcribedCount === 1 ? "" : "s"}`,
          summary: trRes.summary,
          data: {
            ok: true,
            transcribed_count: trRes.transcribedCount,
            summary: trRes.summary,
            transcripts,
          },
        });
      }

      case "remove_filler_words": {
        const res = removeFillerWordsFromTimeline(ctx.timeline, ctx.project.assets);
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Removed ${res.removedCount} filler word${res.removedCount === 1 ? "" : "s"}`,
          summary:
            res.removedCount > 0
              ? `Trimmed ${res.removedCount} fillers (-${res.removedSec}s)`
              : "No filler words detected in current timeline transcripts",
          data: {
            ok: true,
            removed_count: res.removedCount,
            removed_sec: res.removedSec,
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
          },
        });
      }

      case "cut_transcript_or_silences": {
        const mode = rawArgs.mode === "delete_range" ? "delete_range" : "remove_silences";
        if (mode === "remove_silences") {
          const res = tightenSpeechTimeline(ctx.timeline, ctx.project.assets);
          ctx.timeline = res.timeline;
          return finish({
            ok: true,
            label: `Tightened speech (-${res.removedSec}s)`,
            summary: `Removed ${res.removedSec}s of silence across ${res.cutsCreated} cuts + Voice EQ on`,
            data: {
              ok: true,
              removed_sec: res.removedSec,
              cuts_created: res.cutsCreated,
              total_duration_sec: round2(timelineDuration(ctx.timeline)),
            },
          });
        }
        const startSec = Number(rawArgs.start_sec);
        const endSec = Number(rawArgs.end_sec);
        if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec + 0.06) {
          return finish({
            ok: false,
            label: "Invalid transcript cut range",
            summary: "start_sec must be less than end_sec",
            data: { ok: false, error: "Provide valid start_sec < end_sec (at least 0.08s apart)." },
          });
        }
        ctx.timeline = deleteTranscriptRange(ctx.timeline, ctx.project.assets, startSec, endSec);
        return finish({
          ok: true,
          label: `Cut ${startSec.toFixed(1)}s–${endSec.toFixed(1)}s`,
          summary: `Removed ${round2(endSec - startSec)}s and rippled timeline`,
          data: {
            ok: true,
            cut_range: [round2(startSec), round2(endSec)],
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
          },
        });
      }

      case "generate_word_captions": {
        const style: CaptionStyle =
          rawArgs.style === "pop" || rawArgs.style === "cinema" || rawArgs.style === "bilingual"
            ? rawArgs.style
            : "clean";
        const segments = buildTimelineTranscript(ctx.timeline, ctx.project.assets);
        if (segments.length === 0) {
          return finish({
            ok: false,
            label: "No speech transcript found",
            summary: "No transcribed speech on timeline to caption",
            data: {
              ok: false,
              error:
                "No transcript found on A1 voiceover or V1 clips. Either synthesize voiceover first or add manual subtitle overlays.",
            },
          });
        }
        const res = generateWordCaptions(ctx.timeline, ctx.project.assets, style);
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Generated ${res.count} ${style} captions`,
          summary: `Created ${res.count} word-synced fx.wordCaption overlays`,
          data: {
            ok: true,
            style,
            caption_count: res.count,
          },
        });
      }

      case "smart_auto_reframe": {
        const ar =
          rawArgs.aspect_ratio === "9:16" || rawArgs.aspect_ratio === "1:1"
            ? rawArgs.aspect_ratio
            : "16:9";
        const dims =
          ar === "9:16"
            ? { w: 1080, h: 1920 }
            : ar === "1:1"
            ? { w: 1080, h: 1080 }
            : { w: 1920, h: 1080 };
        ctx.timeline = smartAutoReframeTimeline(ctx.timeline, ctx.project.assets, dims.w, dims.h);
        return finish({
          ok: true,
          label: `Smart Reframe → ${ar}`,
          summary: `Reframed timeline to ${dims.w}×${dims.h} with subject focal tracking`,
          data: {
            ok: true,
            aspect_ratio: ar,
            width: dims.w,
            height: dims.h,
            clip_count: ctx.timeline.video_clips.length,
          },
        });
      }

      case "auto_color_match": {
        const refId = typeof rawArgs.reference_clip_id === "string" ? rawArgs.reference_clip_id : undefined;
        const res = autoColorMatchTimeline(ctx.timeline, ctx.project.assets, refId);
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Matched color across ${res.matchedCount} clips`,
          summary: `Normalized exposure, contrast & saturation using photometry`,
          data: {
            ok: true,
            matched_count: res.matchedCount,
            reference_label: res.referenceLabel,
          },
        });
      }

      case "auto_match_broll": {
        const layout = rawArgs.layout === "pip" ? "pip" : "full";
        const maxCutaways = clamp(Math.round(Number(rawArgs.max_cutaways) || 5), 1, 8);
        const res = autoMatchBRollCutaways(ctx.timeline, ctx.project.assets, {
          layout,
          maxCutaways,
        });
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Matched ${res.addedCount} B-roll cutaways`,
          summary:
            res.addedCount > 0
              ? `Placed ${res.addedCount} semantic V2 cutaways (${layout})`
              : "No additional unused visual assets matched spoken beats",
          data: {
            ok: true,
            added_count: res.addedCount,
            matches: res.matches,
          },
        });
      }

      case "find_and_fork_highlights": {
        const count = clamp(Math.round(Number(rawArgs.count) || 3), 1, 4);
        const targetDur = clamp(Number(rawArgs.target_duration_sec) || 15, 6, 60);
        const cands = findHighlightMoments(ctx.timeline, ctx.project.assets, count, targetDur);
        ctx.highlights = cands;
        let forkedBranch: string | undefined;
        if (rawArgs.fork_top_as_short && cands.length > 0) {
          const vertical = rawArgs.vertical_9x16 !== false;
          const forkedProj = forkHighlightBranch(ctx.project, cands[0]!, vertical);
          ctx.project = forkedProj;
          forkedBranch = forkedProj.active_branch;
          ctx.branchForked = forkedBranch;
          ctx.timeline = forkedProj.branches[forkedBranch] ?? ctx.timeline;
        }
        return finish({
          ok: true,
          label: forkedBranch
            ? `Forked highlight → ${forkedBranch}`
            : `Found ${cands.length} highlights`,
          summary: forkedBranch
            ? `Created branch "${forkedBranch}" (${cands[0]!.start_sec}s–${cands[0]!.end_sec}s)`
            : `Ranked top ${cands.length} highlight windows`,
          data: {
            ok: true,
            highlights: cands,
            forked_branch: forkedBranch,
          },
        });
      }

      case "polish_pacing": {
        const paced = polishPacingWithDropsAndJLCuts(ctx.timeline, ctx.project.assets);
        let nextTl = paced.timeline;
        if (rawArgs.snap_to_beats !== false) {
          nextTl = snapTimelineToBeats(nextTl, ctx.project.assets);
        }
        let creditsAdded = 0;
        if (rawArgs.add_source_credits) {
          const cr = generateSourceCreditOverlays(nextTl, ctx.project.assets);
          nextTl = cr.timeline;
          creditsAdded = cr.addedCount;
        }
        ctx.timeline = nextTl;
        return finish({
          ok: true,
          label: "Polished pacing & beat drops",
          summary: `${paced.dropsAligned} drop alignments · ${paced.jCutsApplied} J-cuts${creditsAdded > 0 ? ` · ${creditsAdded} credits` : ""}`,
          data: {
            ok: true,
            drops_aligned: paced.dropsAligned,
            j_cuts_applied: paced.jCutsApplied,
            credits_added: creditsAdded,
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
          },
        });
      }

      case "synthesize_voiceover": {
        if (!ctx.hosts?.synthesizeVoiceover) {
          return finish({
            ok: false,
            label: "Voiceover TTS unavailable",
            summary: "Voiceover synthesis host is not connected",
            data: { ok: false, error: "Voiceover synthesis is not available in this environment." },
          });
        }
        const rawSegs = Array.isArray(rawArgs.segments) ? rawArgs.segments : [];
        const segments = rawSegs
          .map((s) => {
            const obj = s as Record<string, unknown>;
            return {
              start_sec: Math.max(0, Number(obj?.start_sec) || 0),
              text: String(obj?.text || "").trim(),
            };
          })
          .filter((s) => s.text.length > 0)
          .slice(0, 80);
        if (segments.length === 0) {
          return finish({
            ok: false,
            label: "Empty voiceover segments",
            summary: "No narration text provided",
            data: { ok: false, error: "Provide at least 1 non-empty segment with start_sec and text." },
          });
        }
        let tts;
        try {
          tts = await ctx.hosts.synthesizeVoiceover({
            voice: typeof rawArgs.voice === "string" ? rawArgs.voice : "auto",
            speed: typeof rawArgs.speed === "number" ? rawArgs.speed : undefined,
            segments,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return finish({
            ok: false,
            label: "Voiceover synthesis failed",
            summary: msg,
            data: { ok: false, error: msg },
          });
        }
        if (!tts) {
          return finish({
            ok: false,
            label: "Voiceover synthesis failed",
            summary: "TTS provider returned no audio",
            data: { ok: false, error: "Voiceover TTS synthesis failed." },
          });
        }
        ctx.project = { ...ctx.project, assets: tts.project.assets };
        const existingNonVo = ctx.timeline.audio_clips
          .filter((a) => a.track !== 1)
          .map((a) => ({ ...a, duck_under_speech: true }));
        const voClip: AudioClip = {
          id: `au_vo_${Date.now().toString(36).slice(-4)}`,
          asset_id: tts.asset.id,
          track: 1,
          timeline_start: 0,
          duration: tts.total_duration_sec,
          source_in: 0,
          volume: 1.0,
          fade_in: 0.05,
          fade_out: 0.15,
          duck_under_speech: false,
        };
        ctx.lockedVo = {
          clip: voClip,
          cues: tts.cues,
          totalSec: tts.total_duration_sec,
        };
        const withVo: Timeline = {
          ...ctx.timeline,
          audio_clips: [voClip, ...existingNonVo],
        };
        ctx.timeline = syncTimelineAndSubtitlesToVoiceover(
          withVo,
          tts.cues,
          tts.total_duration_sec,
          segments.map((s) => s.start_sec)
        );
        return finish({
          ok: true,
          label: `Synthesized ${segments.length}-cue voiceover`,
          summary: `${round2(tts.total_duration_sec)}s broadcast VO on A1 + synced timeline`,
          data: {
            ok: true,
            asset_id: tts.asset.id,
            total_duration_sec: round2(tts.total_duration_sec),
            measured_cues: tts.cues.map((c) => ({
              start_sec: round2(c.start_sec),
              end_sec: round2(c.end_sec),
              text: c.text.slice(0, 60),
            })),
          },
        });
      }

      case "scout_online_media": {
        if (!ctx.hosts?.scoutMedia) {
          return finish({
            ok: false,
            label: "Online media scouting disabled",
            summary: "Local-only media policy or scouting unavailable",
            data: { ok: false, error: "Online media scouting is disabled (local-only mode)." },
          });
        }
        const rawTasks = Array.isArray(rawArgs.tasks) ? rawArgs.tasks : [];
        const tasks: ScoutMediaTaskInput[] = rawTasks
          .map((t) => {
            const o = t as Record<string, unknown>;
            const kind =
              o.kind === "audio_bgm" || o.kind === "audio_sfx" || o.kind === "photo"
                ? o.kind
                : "video";
            return {
              kind: kind as ScoutMediaTaskInput["kind"],
              query: String(o.query || "").trim(),
              role: String(o.role || "B-roll").trim(),
              orientation:
                o.orientation === "portrait" || o.orientation === "landscape"
                  ? (o.orientation as "landscape" | "portrait")
                  : undefined,
            };
          })
          .filter((t) => t.query.length > 0)
          .slice(0, 8);
        if (tasks.length === 0) {
          return finish({
            ok: false,
            label: "No scout queries",
            summary: "Empty scout task list",
            data: { ok: false, error: "Provide at least one scout task with query and role." },
          });
        }
        const out = await ctx.hosts.scoutMedia(tasks);
        ctx.project = out.project;
        ctx.sourcedResources.push(...out.imported);
        return finish({
          ok: true,
          label: `Imported ${out.imported.length} online asset${out.imported.length === 1 ? "" : "s"}`,
          summary: out.imported.map((r) => `${r.assetId} (${r.kind})`).join(", ") || "No matches imported",
          data: {
            ok: true,
            imported: out.imported.map((r) => ({
              asset_id: r.assetId,
              kind: r.kind,
              title: r.title,
              role: r.role,
              duration_sec: r.durationSec,
              source: r.source,
            })),
            notes: out.notes,
          },
        });
      }

      case "edit_video_clips": {
        const ops = Array.isArray(rawArgs.ops) ? (rawArgs.ops as Array<Record<string, unknown>>) : [];
        if (ops.length === 0) {
          return finish({
            ok: false,
            label: "No clip operations",
            summary: "ops array was empty",
            data: { ok: false, error: "Provide at least one clip op in ops[]." },
          });
        }
        const validVisual = new Set(
          ctx.project.assets.filter((a) => a.kind !== "audio" && a.kind !== "data").map((a) => a.id)
        );
        let tl = { ...ctx.timeline, video_clips: [...ctx.timeline.video_clips], audio_clips: [...ctx.timeline.audio_clips] };
        const changedIds: string[] = [];
        const warnings: string[] = [];
        let v1Touched = false;
        let preserveV1Order = false;

        const hasActiveAudioTrack = tl.audio_clips.some((a) => a.volume > 0.05);
        const isVideoTrackLocked = (trackNum: number) =>
          Boolean(tl.track_states?.[`V${trackNum}`]?.locked);
        for (const opObj of ops) {
          const op = normalizeCrudOp(opObj.op);
          if (op === "replace_all_v1" && Array.isArray(opObj.clips)) {
            if (isVideoTrackLocked(1)) {
              warnings.push("Track V1 is locked; unlock it via edit_audio_and_style before replacing V1 clips.");
              continue;
            }
            const other = tl.video_clips.filter((c) => c.track !== 1);
            const ids = new Set(other.map((c) => c.id));
            const nextV1: VideoClip[] = [];
            for (const rawClip of opObj.clips as Array<Record<string, unknown>>) {
              const cid =
                typeof rawClip.id === "string" && rawClip.id.trim() && !ids.has(rawClip.id.trim())
                  ? rawClip.id.trim()
                  : nextUniqueId(ids, "c");
              ids.add(cid);
              const built = buildClipFromInput(
                { ...rawClip, track: 1 },
                cid,
                validVisual,
                undefined,
                ctx.project.assets,
                hasActiveAudioTrack
              );
              if (built) {
                nextV1.push(built);
                changedIds.push(built.id);
              } else {
                warnings.push(`Skipped invalid asset_id '${String(rawClip.asset_id)}'`);
              }
            }
            if (nextV1.length > 0) {
              tl.video_clips = [...nextV1, ...other];
              v1Touched = true;
              preserveV1Order = true;
            }
          } else if (op === "add") {
            const ids = new Set(tl.video_clips.map((c) => c.id));
            const cid =
              typeof opObj.id === "string" && opObj.id.trim() && !ids.has(opObj.id.trim())
                ? opObj.id.trim()
                : nextUniqueId(ids, "c");
            const built = buildClipFromInput(
              opObj,
              cid,
              validVisual,
              undefined,
              ctx.project.assets,
              hasActiveAudioTrack
            );
            if (!built) {
              warnings.push(`Cannot add clip: invalid or missing asset_id '${String(opObj.asset_id)}'.`);
              continue;
            }
            if (isVideoTrackLocked(built.track)) {
              warnings.push(`Track V${built.track} is locked; skipped adding clip '${built.id}'.`);
              continue;
            }
            if (built.track === 1) {
              const v1 = tl.video_clips.filter((c) => c.track === 1).sort((a, b) => a.timeline_start - b.timeline_start);
              const other = tl.video_clips.filter((c) => c.track !== 1);
              const insertIdx = coerceFiniteNum(opObj.insert_index);
              const idx =
                insertIdx !== undefined
                  ? clamp(Math.floor(insertIdx), 0, v1.length)
                  : v1.length;
              v1.splice(idx, 0, built);
              tl.video_clips = [...v1, ...other];
              v1Touched = true;
              preserveV1Order = true;
            } else {
              tl.video_clips.push(built);
            }
            changedIds.push(built.id);
          } else if (op === "update") {
            const id = String(opObj.id || "");
            const idx = tl.video_clips.findIndex((c) => c.id === id);
            if (idx < 0) {
              warnings.push(`Clip '${id}' not found.`);
              continue;
            }
            const cur = tl.video_clips[idx]!;
            if (isVideoTrackLocked(cur.track)) {
              warnings.push(`Track V${cur.track} is locked; skipped updating clip '${cur.id}'.`);
              continue;
            }
            const updated = buildClipFromInput(
              opObj,
              cur.id,
              validVisual,
              cur,
              ctx.project.assets,
              hasActiveAudioTrack
            );
            if (!updated) {
              warnings.push(`Invalid asset_id update for clip '${id}'.`);
              continue;
            }
            tl.video_clips[idx] = updated;
            if (cur.track === 1 || updated.track === 1) {
              v1Touched = true;
              preserveV1Order = true;
            }
            changedIds.push(updated.id);
          } else if (op === "remove") {
            const id = String(opObj.id || "");
            const target = tl.video_clips.find((c) => c.id === id);
            if (!target) {
              warnings.push(`Clip '${id}' not found.`);
              continue;
            }
            if (isVideoTrackLocked(target.track)) {
              warnings.push(`Track V${target.track} is locked; skipped removing clip '${target.id}'.`);
              continue;
            }
            tl.video_clips = tl.video_clips.filter((c) => c.id !== id);
            if (target.track === 1) {
              v1Touched = true;
              preserveV1Order = true;
            }
            changedIds.push(id);
          } else if (op === "batch_update") {
            const targetTrack = coerceFiniteNum(opObj.track);
            const explicitIds = Array.isArray(opObj.clip_ids)
              ? new Set(opObj.clip_ids.map(String))
              : null;
            const filterMode = String(opObj.filter || "all").toLowerCase();
            let matchedCount = 0;
            tl.video_clips = tl.video_clips.map((cur) => {
              if (explicitIds && !explicitIds.has(cur.id)) return cur;
              if (targetTrack !== undefined && cur.track !== Math.round(targetTrack)) return cur;
              const asset = assetById(ctx.project.assets, cur.asset_id);
              if (filterMode === "sourced_broll" && !isSourcedBrollAsset(asset)) return cur;
              if (filterMode === "non_speech" && hasDetectedSpeech(asset)) return cur;
              if (isVideoTrackLocked(cur.track)) {
                warnings.push(`Track V${cur.track} is locked; skipped batch_update on '${cur.id}'.`);
                return cur;
              }
              const patch: Record<string, unknown> = { ...opObj };
              delete patch.op;
              delete patch.clip_ids;
              delete patch.filter;
              delete patch.id;
              delete patch.track;
              const updated = buildClipFromInput(
                patch,
                cur.id,
                validVisual,
                cur,
                ctx.project.assets,
                hasActiveAudioTrack
              );
              if (!updated) return cur;
              matchedCount++;
              changedIds.push(updated.id);
              if (cur.track === 1) {
                v1Touched = true;
                preserveV1Order = true;
              }
              return updated;
            });
            if (matchedCount === 0) {
              warnings.push(`batch_update matched 0 clips (filter='${filterMode}').`);
            }
          } else if (op === "split") {
            const splitSec = coerceFiniteNum(
              opObj.split_at_sec ?? opObj.split_time ?? opObj.at_sec ?? opObj.time_sec ?? opObj.timeline_start
            );
            const explicitId = typeof opObj.id === "string" && opObj.id.trim() ? opObj.id.trim() : null;
            const explicitClip = explicitId ? tl.video_clips.find((c) => c.id === explicitId) : undefined;
            if (explicitClip && explicitClip.track >= 2) {
              if (isVideoTrackLocked(explicitClip.track)) {
                warnings.push(`Track V${explicitClip.track} is locked; skipped splitting '${explicitClip.id}'.`);
                continue;
              }
              if (
                splitSec !== undefined &&
                splitSec > explicitClip.timeline_start + 0.4 &&
                splitSec < explicitClip.timeline_start + explicitClip.duration - 0.4
              ) {
                const leftDur = round2(splitSec - explicitClip.timeline_start);
                const rightDur = round2(explicitClip.duration - leftDur);
                const spd = explicitClip.speed || 1;
                const ids = new Set(tl.video_clips.map((c) => c.id));
                const rightId = nextUniqueId(ids, `${explicitClip.id}_b`);
                const leftClip = { ...explicitClip, duration: leftDur };
                const rightClip = {
                  ...explicitClip,
                  id: rightId,
                  timeline_start: round2(splitSec),
                  duration: rightDur,
                  source_in: round2(explicitClip.source_in + leftDur * spd),
                  transition_in: "cut" as const,
                  transition_sec: 0,
                };
                tl.video_clips = tl.video_clips.flatMap((c) =>
                  c.id === explicitClip.id ? [leftClip, rightClip] : [c]
                );
                changedIds.push(leftClip.id, rightClip.id);
              } else {
                warnings.push(`Could not split V${explicitClip.track} clip '${explicitClip.id}' at ${splitSec}s.`);
              }
            } else {
              if (isVideoTrackLocked(1)) {
                warnings.push("Track V1 is locked; skipped splitting V1 clip.");
                continue;
              }
              const splitTl =
                splitSec !== undefined ? splitClipAtTime(tl, splitSec, ctx.project.assets) : null;
              if (splitTl) {
                tl = splitTl;
                v1Touched = true;
                preserveV1Order = true;
                changedIds.push(`split@${round2(splitSec!)}s`);
              } else {
                warnings.push(`Could not split V1 clip at ${splitSec}s (must be >0.45s inside a clip).`);
              }
            }
          } else if (op === "duplicate") {
            const id = String(opObj.id || "");
            const target = tl.video_clips.find((c) => c.id === id);
            if (!target) {
              warnings.push(`Clip '${id}' not found to duplicate.`);
              continue;
            }
            if (isVideoTrackLocked(target.track)) {
              warnings.push(`Track V${target.track} is locked; skipped duplicating '${id}'.`);
              continue;
            }
            const beforeLen = tl.video_clips.length;
            tl = duplicateClipInTimeline(tl, id);
            if (tl.video_clips.length > beforeLen) {
              if (target.track === 1) {
                v1Touched = true;
                preserveV1Order = true;
              }
              changedIds.push(id);
            } else {
              warnings.push(`Clip '${id}' not found to duplicate.`);
            }
          } else if (op === "detach_audio") {
            const id = String(opObj.id || "");
            const target = tl.video_clips.find((c) => c.id === id);
            if (target && isVideoTrackLocked(target.track)) {
              warnings.push(`Track V${target.track} is locked; skipped detaching audio from '${id}'.`);
              continue;
            }
            const det = detachAudioFromClip(tl, id, ctx.project.assets);
            if (det) {
              tl = det.timeline;
              changedIds.push(id, det.audioClip.id);
            } else {
              warnings.push(`Could not detach audio from clip '${id}' (no embedded audio or clip missing).`);
            }
          } else if (op === "reorder" && Array.isArray(opObj.order_ids)) {
            if (isVideoTrackLocked(1)) {
              warnings.push("Track V1 is locked; skipped reordering V1 clips.");
              continue;
            }
            const order = opObj.order_ids.map(String);
            const v1Map = new Map(tl.video_clips.filter((c) => c.track === 1).map((c) => [c.id, c]));
            const other = tl.video_clips.filter((c) => c.track !== 1);
            const ordered: VideoClip[] = [];
            for (const cid of order) {
              const hit = v1Map.get(cid);
              if (hit) {
                ordered.push(hit);
                v1Map.delete(cid);
              }
            }
            for (const leftover of v1Map.values()) {
              ordered.push(leftover);
            }
            tl.video_clips = [...ordered, ...other];
            v1Touched = true;
            preserveV1Order = true;
            changedIds.push(...ordered.map((c) => c.id));
          } else {
            warnings.push(
              `Unknown clip op '${String(opObj.op)}'. Supported ops: add, update, batch_update, remove, split, reorder, duplicate, detach_audio, replace_all_v1.`
            );
          }
        }

        if (v1Touched && rawArgs.repack_v1 !== false) {
          tl = repackV1Timeline(tl, preserveV1Order);
        }
        ctx.timeline = tl;

        const opSucceeded = changedIds.length > 0 || warnings.length === 0;
        return finish({
          ok: opSucceeded,
          label: `Edited ${changedIds.length} clip${changedIds.length === 1 ? "" : "s"}`,
          summary: `${changedIds.slice(0, 5).join(", ")}${changedIds.length > 5 ? ` +${changedIds.length - 5} more` : ""}`,
          data: {
            ok: opSucceeded,
            changed_ids: changedIds,
            warnings: warnings.length > 0 ? warnings : undefined,
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
            v1_count: ctx.timeline.video_clips.filter((c) => c.track === 1).length,
            v2_count: ctx.timeline.video_clips.filter((c) => c.track !== 1).length,
          },
        });
      }

      case "edit_overlays": {
        const ops = Array.isArray(rawArgs.ops) ? (rawArgs.ops as Array<Record<string, unknown>>) : [];
        if (ops.length === 0) {
          return finish({
            ok: false,
            label: "No overlay operations",
            summary: "ops array was empty",
            data: { ok: false, error: "Provide at least one overlay op in ops[]." },
          });
        }
        const overlays = [...ctx.timeline.overlays];
        const ids = new Set(overlays.map((o) => o.id));
        const changedIds: string[] = [];
        const warnings: string[] = [];

        for (const opObj of ops) {
          const op = normalizeCrudOp(opObj.op);
          if (op === "clear") {
            const count = overlays.length;
            overlays.length = 0;
            ids.clear();
            if (count > 0) changedIds.push(`cleared:${count}`);
          } else if (op === "duplicate") {
            const id = String(opObj.id || "");
            const src = overlays.find((o) => o.id === id);
            if (!src) {
              warnings.push(`Overlay '${id}' not found to duplicate.`);
              continue;
            }
            const dupId = nextUniqueId(ids, "ov");
            ids.add(dupId);
            const start = coerceFiniteNum(opObj.timeline_start) ?? round2(src.timeline_start + Math.min(1.5, src.duration));
            overlays.push({ ...src, id: dupId, timeline_start: Math.max(0, round2(start)) });
            changedIds.push(dupId);
          } else if (op === "remove") {
            const id = String(opObj.id || "");
            const idx = overlays.findIndex((o) => o.id === id);
            if (idx >= 0) {
              overlays.splice(idx, 1);
              changedIds.push(id);
            } else {
              warnings.push(`Overlay '${id}' not found.`);
            }
          } else if (op === "add" || op === "update") {
            const existingIdx =
              typeof opObj.id === "string" ? overlays.findIndex((o) => o.id === opObj.id) : -1;
            const existing = existingIdx >= 0 ? overlays[existingIdx] : undefined;
            if (op === "update" && !existing) {
              warnings.push(`Overlay '${String(opObj.id)}' not found.`);
              continue;
            }
            const id =
              existing?.id ??
              (typeof opObj.id === "string" && opObj.id.trim() && !ids.has(opObj.id.trim())
                ? opObj.id.trim()
                : nextUniqueId(ids, "ov"));
            ids.add(id);

            const renderCode =
              opObj.render_code !== undefined
                ? typeof opObj.render_code === "string" && opObj.render_code.trim().length > 0
                  ? opObj.render_code.slice(0, 20000)
                  : null
                : existing?.render_code ?? null;
            const kind: OverlayKind = renderCode
              ? "custom_canvas"
              : opObj.kind !== undefined
              ? sanitizeOverlayKind(opObj.kind)
              : existing?.kind ?? "title";

            const ov: OverlayClip = {
              id,
              kind,
              timeline_start: Math.max(
                0,
                round2(Number(opObj.timeline_start ?? existing?.timeline_start ?? 0) || 0)
              ),
              duration: clamp(
                round2(Number(opObj.duration ?? existing?.duration ?? 3.0) || 3.0),
                kind === "custom_canvas" || kind === "stinger_wipe" ? 0.35 : 0.6,
                180
              ),
              text:
                opObj.text !== undefined
                  ? String(opObj.text).trim().slice(0, 320)
                  : existing?.text ?? "",
              subtext:
                opObj.subtext !== undefined
                  ? opObj.subtext
                    ? String(opObj.subtext).slice(0, 320)
                    : null
                  : existing?.subtext ?? null,
              x: clamp(Number(opObj.x ?? existing?.x ?? 0.5), 0.08, 0.92),
              y: clamp(Number(opObj.y ?? existing?.y ?? 0.8), 0.08, 0.92),
              font_size: Math.round(clamp(Number(opObj.font_size ?? existing?.font_size ?? 46), 20, 84)),
              color: typeof opObj.color === "string" ? opObj.color : existing?.color ?? "#FFFFFF",
              bg_color:
                typeof opObj.bg_color === "string"
                  ? opObj.bg_color
                  : existing?.bg_color ?? "rgba(10,12,18,0.58)",
              animation:
                opObj.animation !== undefined
                  ? sanitizeOverlayAnimation(opObj.animation)
                  : existing?.animation ?? "slide_up",
              accent_color:
                opObj.accent_color !== undefined
                  ? opObj.accent_color
                    ? String(opObj.accent_color)
                    : null
                  : existing?.accent_color ?? null,
              box_width:
                opObj.box_width !== undefined
                  ? clamp(Number(opObj.box_width), 0.08, 0.9)
                  : existing?.box_width ?? null,
              box_height:
                opObj.box_height !== undefined
                  ? clamp(Number(opObj.box_height), 0.08, 0.9)
                  : existing?.box_height ?? null,
              render_code: renderCode,
              // Preserve MOGRT template linkage on timing/position updates so Inspector Props never break!
              ...(existing?.template_id && opObj.render_code === undefined && kind === "custom_canvas"
                ? {
                    template_id: existing.template_id,
                    template_props: existing.template_props,
                  }
                : {}),
            };

            if (existingIdx >= 0) overlays[existingIdx] = ov;
            else overlays.push(ov);
            changedIds.push(ov.id);
          } else if (op === "import_subtitles") {
            let rawCues: Array<{ start: number; end: number; text: string }> = [];
            if (Array.isArray(opObj.cues)) {
              rawCues = (opObj.cues as Array<Record<string, unknown>>)
                .map((c) => ({
                  start: coerceFiniteNum(c.start) ?? 0,
                  end: coerceFiniteNum(c.end) ?? 0,
                  text: String(c.text || "").trim(),
                }))
                .filter((c) => c.text.length > 0 && c.end > c.start);
            } else if (typeof opObj.asset_id === "string") {
              if (ctx.hosts?.readDataAsset) {
                try {
                  const fullRes = await ctx.hosts.readDataAsset({
                    assetId: opObj.asset_id,
                    startLine: 1,
                    limit: 5,
                    parseSubtitles: true,
                  });
                  if (Array.isArray(fullRes.cues) && fullRes.cues.length > 0) {
                    rawCues = fullRes.cues;
                  }
                } catch {
                  // fall back to data_preview
                }
              }
              if (rawCues.length === 0) {
                rawCues = parseSubtitleCues(assetById(ctx.project.assets, opObj.asset_id)?.data_preview ?? "");
              }
            }
            if (rawCues.length === 0) {
              warnings.push("import_subtitles found 0 valid cues (pass cues[] or an .srt/.vtt asset_id).");
              continue;
            }
            if (coerceBool(opObj.replace_existing) !== false) {
              for (let k = overlays.length - 1; k >= 0; k--) {
                if (overlays[k]!.kind === "subtitle") overlays.splice(k, 1);
              }
            }
            const usedIds = new Set(overlays.map((o) => o.id));
            for (const cue of rawCues.slice(0, 240)) {
              const cid = nextUniqueId(usedIds, "sub");
              usedIds.add(cid);
              overlays.push({
                id: cid,
                kind: "subtitle",
                timeline_start: round2(Math.max(0, cue.start)),
                duration: clamp(round2(cue.end - cue.start), 0.4, 30),
                text: cue.text.slice(0, 240),
                subtext: null,
                x: 0.5,
                y: 0.86,
                font_size: 36,
                color: "#FFFFFF",
                bg_color: "rgba(10,12,18,0.68)",
                animation: "fade",
                accent_color: null,
              });
              changedIds.push(cid);
            }
          } else {
            warnings.push(
              `Unknown overlay op '${String(opObj.op)}'. Supported ops: add, update, remove, duplicate, clear, import_subtitles.`
            );
          }
        }

        overlays.sort((a, b) => a.timeline_start - b.timeline_start);
        ctx.timeline = { ...ctx.timeline, overlays };

        // Immediate Canvas2D static code hygiene feedback so the agent fixes shadow/random bugs on the spot!
        const auditAlerts = auditCustomCanvasCode(ctx.timeline)
          .filter((a) => changedIds.some((id) => a.observation.includes(id)))
          .map((a) => `[${a.severity.toUpperCase()}] ${a.observation} -> ${a.fix_directive}`);

        const ovOk = changedIds.length > 0 || warnings.length === 0;
        return finish({
          ok: ovOk,
          label: `Updated ${changedIds.length} overlay${changedIds.length === 1 ? "" : "s"}`,
          summary: changedIds.slice(0, 5).join(", "),
          data: {
            ok: ovOk,
            changed_ids: changedIds,
            overlay_count: overlays.length,
            warnings: [...warnings, ...auditAlerts].length > 0 ? [...warnings, ...auditAlerts] : undefined,
          },
        });
      }

      case "set_keyframes": {
        if (typeof rawArgs.audio_id === "string" && rawArgs.audio_id.trim()) {
          const aid = rawArgs.audio_id.trim();
          const idx = ctx.timeline.audio_clips.findIndex((a) => a.id === aid);
          if (idx < 0) {
            return finish({
              ok: false,
              label: "Audio clip not found",
              summary: `Audio '${aid}' not found`,
              data: { ok: false, error: `Audio clip '${aid}' not found.` },
            });
          }
          const cur = ctx.timeline.audio_clips[idx]!;
          const nextVolKf = rawArgs.clear
            ? undefined
            : sanitizeKeyframeList(rawArgs.volume_keyframes, 0, 1.5);
          const nextAudio = [...ctx.timeline.audio_clips];
          nextAudio[idx] = { ...cur, volume_keyframes: nextVolKf };
          ctx.timeline = { ...ctx.timeline, audio_clips: nextAudio };
          return finish({
            ok: true,
            label: `Keyframed audio ${aid}`,
            summary: rawArgs.clear
              ? `Cleared volume keyframes on ${aid}`
              : `Set ${nextVolKf?.length ?? 0} volume keyframes on ${aid}`,
            data: { ok: true, audio_id: aid, count: nextVolKf?.length ?? 0 },
          });
        }

        const cid = typeof rawArgs.clip_id === "string" ? rawArgs.clip_id.trim() : "";
        const idx = ctx.timeline.video_clips.findIndex((c) => c.id === cid);
        if (idx < 0) {
          return finish({
            ok: false,
            label: "Clip not found for keyframes",
            summary: `Clip '${cid}' not found`,
            data: { ok: false, error: `Video clip '${cid}' not found.` },
          });
        }
        const cur = ctx.timeline.video_clips[idx]!;
        let nextKfs: ClipKeyframes | undefined;
        if (rawArgs.clear) {
          nextKfs = undefined;
        } else {
          const merged: ClipKeyframes = { ...(cur.keyframes ?? {}) };
          const minScale = cur.track >= 2 ? 0.15 : 1.0;
          if (rawArgs.scale !== undefined) merged.scale = sanitizeKeyframeList(rawArgs.scale, minScale, 2.5);
          if (rawArgs.x !== undefined) merged.x = sanitizeKeyframeList(rawArgs.x, 0.05, 0.95);
          if (rawArgs.y !== undefined) merged.y = sanitizeKeyframeList(rawArgs.y, 0.05, 0.95);
          if (rawArgs.rotation_deg !== undefined) merged.rotation_deg = sanitizeKeyframeList(rawArgs.rotation_deg, -360, 360);
          if (rawArgs.opacity !== undefined) merged.opacity = sanitizeKeyframeList(rawArgs.opacity, 0, 1);
          if (rawArgs.blur !== undefined) merged.blur = sanitizeKeyframeList(rawArgs.blur, 0, 1);
          nextKfs = merged;
        }
        const nextClips = [...ctx.timeline.video_clips];
        nextClips[idx] = { ...cur, keyframes: nextKfs };
        ctx.timeline = { ...ctx.timeline, video_clips: nextClips };
        const props = nextKfs
          ? Object.entries(nextKfs)
              .filter(([, v]) => Array.isArray(v) && v.length > 0)
              .map(([k, v]) => `${k}(${(v as KeyframePoint[]).length})`)
          : [];
        return finish({
          ok: true,
          label: `Keyframed ${cid}`,
          summary: rawArgs.clear ? `Cleared keyframes on ${cid}` : props.join(", ") || "Updated keyframes",
          data: { ok: true, clip_id: cid, tracks: props },
        });
      }

      case "add_or_update_motion_template": {
        const batchItems: Array<Record<string, unknown>> =
          Array.isArray(rawArgs.ops) && rawArgs.ops.length > 0
            ? (rawArgs.ops as Array<Record<string, unknown>>)
            : [rawArgs];
        const overlays = [...ctx.timeline.overlays];
        const applied: Array<{
          id: string;
          template_id: string;
          label: string;
          timeline_start: number;
          duration: number;
        }> = [];
        const tplWarnings: string[] = [];

        for (const item of batchItems) {
          const tid = item.template_id;
          if (!isMotionTemplateId(tid)) {
            tplWarnings.push(`Unknown template_id '${String(tid)}'.`);
            continue;
          }
          const def = MOTION_TEMPLATES[tid];
          const existingIdx =
            typeof item.id === "string"
              ? overlays.findIndex((o) => o.id === item.id)
              : -1;
          const existing = existingIdx >= 0 ? overlays[existingIdx] : undefined;
          const ids = new Set(overlays.map((o) => o.id));
          const id =
            existing?.id ??
            (typeof item.id === "string" && item.id.trim() && !ids.has(item.id.trim())
              ? item.id.trim()
              : nextUniqueId(ids, "tpl"));

          const incomingProps =
            item.props && typeof item.props === "object"
              ? (item.props as Record<string, unknown>)
              : {};
          const mergedProps: Record<string, unknown> = {
            ...def.defaultProps,
            ...(existing?.template_id === tid ? existing.template_props ?? {} : {}),
            ...incomingProps,
          };
          const compiledCode = compileMotionTemplateToCode(tid as MotionTemplateId, mergedProps);
          const labelText =
            typeof item.text === "string" && item.text.trim()
              ? item.text.trim().slice(0, 80)
              : String(
                  mergedProps.title ??
                    mergedProps.headline ??
                    mergedProps.label ??
                    existing?.text ??
                    def.label
                ).slice(0, 80);

          const nextOv: OverlayClip = {
            id,
            kind: "custom_canvas",
            timeline_start: Math.max(
              0,
              round2(coerceFiniteNum(item.timeline_start) ?? existing?.timeline_start ?? 0)
            ),
            duration: clamp(
              round2(coerceFiniteNum(item.duration) ?? existing?.duration ?? def.defaultDuration),
              0.4,
              60
            ),
            text: labelText,
            subtext: existing?.subtext ?? null,
            x: existing?.x ?? 0.5,
            y: existing?.y ?? 0.5,
            font_size: existing?.font_size ?? 46,
            color: existing?.color ?? "#FFFFFF",
            bg_color: existing?.bg_color ?? "rgba(10,12,18,0.58)",
            animation: existing?.animation ?? "fade",
            accent_color:
              typeof item.accent_color === "string"
                ? item.accent_color
                : typeof mergedProps.accentColor === "string"
                ? mergedProps.accentColor
                : typeof mergedProps.strokeColor === "string"
                ? mergedProps.strokeColor
                : existing?.accent_color ?? "#6ea8fe",
            box_width: existing?.box_width ?? null,
            box_height: existing?.box_height ?? null,
            render_code: compiledCode,
            template_id: tid,
            template_props: mergedProps,
          };

          if (existingIdx >= 0) overlays[existingIdx] = nextOv;
          else overlays.push(nextOv);
          applied.push({
            id,
            template_id: tid,
            label: labelText,
            timeline_start: nextOv.timeline_start,
            duration: nextOv.duration,
          });
        }

        if (applied.length === 0) {
          return finish({
            ok: false,
            label: "Unknown motion template",
            summary: tplWarnings[0] ?? "Invalid template_id",
            data: { ok: false, error: tplWarnings.join(" ") || "No valid motion templates." },
          });
        }

        overlays.sort((a, b) => a.timeline_start - b.timeline_start);
        ctx.timeline = { ...ctx.timeline, overlays };

        const first = applied[0]!;
        return finish({
          ok: true,
          label:
            applied.length === 1
              ? `Motion template: ${first.label}`
              : `Applied ${applied.length} motion templates`,
          summary:
            applied.length === 1
              ? `${first.id} (${first.timeline_start}s–${round2(first.timeline_start + first.duration)}s)`
              : applied.map((a) => `${a.id}:${a.template_id}`).join(", "),
          data: {
            ok: true,
            id: first.id,
            template_id: first.template_id,
            timeline_start: first.timeline_start,
            duration: first.duration,
            applied,
            warnings: tplWarnings.length > 0 ? tplWarnings : undefined,
          },
        });
      }

      case "apply_speed_ramp": {
        const cid = typeof rawArgs.clip_id === "string" ? rawArgs.clip_id.trim() : "";
        const idx = ctx.timeline.video_clips.findIndex((c) => c.id === cid);
        if (idx < 0) {
          return finish({
            ok: false,
            label: "Clip not found for speed ramp",
            summary: `Clip '${cid}' not found`,
            data: { ok: false, error: `Video clip '${cid}' not found.` },
          });
        }
        const cur = ctx.timeline.video_clips[idx]!;
        const presetRaw = String(rawArgs.preset || (Array.isArray(rawArgs.points) ? "custom" : "beat_drop"));
        let nextRamp: SpeedRampSpec | null = null;
        if (presetRaw === "none") {
          nextRamp = null;
        } else if (Array.isArray(rawArgs.points) && rawArgs.points.length >= 2) {
          const pts = sanitizeKeyframeList(rawArgs.points, 0.25, 4.0) ?? [];
          nextRamp = pts.length >= 2 ? { preset: "custom", points: pts } : null;
        } else {
          const p =
            presetRaw === "hero_slowmo" ||
            presetRaw === "beat_drop" ||
            presetRaw === "fast_in" ||
            presetRaw === "fast_out"
              ? (presetRaw as SpeedRampPreset)
              : "beat_drop";
          nextRamp = buildSpeedRampSpec(p, cur.duration);
        }

        const nextClips = [...ctx.timeline.video_clips];
        nextClips[idx] = { ...cur, speed_ramp: nextRamp, speed: nextRamp ? 1 : cur.speed };
        ctx.timeline = { ...ctx.timeline, video_clips: nextClips };
        const sampleMid = nextRamp
          ? round2(evaluateKeyframeTrack(nextRamp.points, cur.duration * 0.5, 1))
          : 1;
        return finish({
          ok: true,
          label: nextRamp ? `Applied ${nextRamp.preset} speed ramp` : `Cleared speed ramp on ${cid}`,
          summary: nextRamp
            ? `${cid} (${nextRamp.points.length} ramp points · mid ${sampleMid}×)`
            : `Reset ${cid} to flat speed`,
          data: {
            ok: true,
            clip_id: cid,
            preset: nextRamp?.preset ?? "none",
            point_count: nextRamp?.points.length ?? 0,
          },
        });
      }

      case "add_adjustment_layer": {
        const ids = new Set(ctx.timeline.video_clips.map((c) => c.id));
        const id = nextUniqueId(ids, "adj");
        const built = buildClipFromInput(
          {
            ...rawArgs,
            is_adjustment_layer: true,
            track: rawArgs.track !== undefined ? clamp(Math.round(Number(rawArgs.track) || 3), 2, 8) : 3,
            label: typeof rawArgs.label === "string" && rawArgs.label.trim() ? rawArgs.label : "Adjustment Layer",
          },
          id,
          new Set<string>()
        );
        if (!built) {
          return finish({
            ok: false,
            label: "Failed to add adjustment layer",
            summary: "Invalid parameters",
            data: { ok: false, error: "Could not create adjustment layer." },
          });
        }
        ctx.timeline = {
          ...ctx.timeline,
          video_clips: [...ctx.timeline.video_clips, built],
        };
        return finish({
          ok: true,
          label: `Added Adjustment Layer (${built.label})`,
          summary: `V${built.track} · ${built.timeline_start}s–${round2(built.timeline_start + built.duration)}s`,
          data: {
            ok: true,
            id: built.id,
            track: built.track,
            timeline_start: built.timeline_start,
            duration: built.duration,
          },
        });
      }

      case "edit_audio_and_style": {
        let tl = {
          ...ctx.timeline,
          audio_clips: [...ctx.timeline.audio_clips],
          markers: [...(ctx.timeline.markers ?? [])],
        };
        const changes: string[] = [];
        const warnings: string[] = [];

        if (rawArgs.style && typeof rawArgs.style === "object") {
          const st = rawArgs.style as Record<string, unknown>;
          if (
            st.color_look === "natural" ||
            st.color_look === "warm_golden" ||
            st.color_look === "cool_cinema" ||
            st.color_look === "teal_orange" ||
            st.color_look === "noir_bw"
          ) {
            tl.color_look = st.color_look as ColorLook;
            changes.push(`look:${st.color_look}`);
          }
          if (st.lut_preset !== undefined) {
            tl.lut_preset = sanitizeLutPreset(st.lut_preset);
            changes.push(`lut:${tl.lut_preset}`);
          }
          if (st.lut_path !== undefined) {
            tl.lut_path = st.lut_path ? String(st.lut_path) : null;
            changes.push(`lut_path:${tl.lut_path ? "set" : "cleared"}`);
          }
          const letterboxB = coerceBool(st.letterbox);
          if (letterboxB !== undefined) {
            tl.letterbox = letterboxB;
            changes.push(`letterbox:${tl.letterbox}`);
          }
          const vignetteB = coerceBool(st.vignette);
          if (vignetteB !== undefined) {
            tl.vignette = vignetteB;
            changes.push(`vignette:${tl.vignette}`);
          }
          const grainN = coerceFiniteNum(st.film_grain);
          if (grainN !== undefined) {
            tl.film_grain = clamp(round2(grainN), 0, 1);
            changes.push(`grain:${tl.film_grain}`);
          }
          const chapterBarB = coerceBool(st.chapter_bar);
          if (chapterBarB !== undefined) {
            tl.chapter_bar = chapterBarB;
            changes.push(`chapter_bar:${tl.chapter_bar}`);
          }
          const soundFxB = coerceBool(st.sound_fx);
          if (soundFxB !== undefined) {
            tl.sound_fx = soundFxB;
            changes.push(`sound_fx:${tl.sound_fx}`);
          }
          const voiceEnhB = coerceBool(st.voice_enhance);
          if (voiceEnhB !== undefined) {
            tl.voice_enhance = voiceEnhB;
            changes.push(`voice_enhance:${tl.voice_enhance}`);
          }
        }

        if (Array.isArray(rawArgs.audio_ops)) {
          const validAudio = new Set(
            ctx.project.assets
              .filter((a) => a.kind === "audio" || (a.kind === "video" && a.has_audio))
              .map((a) => a.id)
          );
          const ids = new Set(tl.audio_clips.map((a) => a.id));
          const isAudioTrackLocked = (trackNum: number) =>
            Boolean(tl.track_states?.[`A${trackNum}`]?.locked);
          for (const rawOp of rawArgs.audio_ops as Array<Record<string, unknown>>) {
            const op = normalizeCrudOp(rawOp.op);
            if (op === "remove") {
              const id = String(rawOp.id || "");
              const existingAu = tl.audio_clips.find((a) => a.id === id);
              if (!existingAu) {
                warnings.push(`Audio clip '${id}' not found to remove.`);
                continue;
              }
              if (isAudioTrackLocked(existingAu.track)) {
                warnings.push(`Track A${existingAu.track} is locked; skipped removing audio '${id}'.`);
                continue;
              }
              tl.audio_clips = tl.audio_clips.filter((a) => a.id !== id);
              changes.push(`-audio:${id}`);
            } else if (op === "split") {
              const id = String(rawOp.id || "");
              const splitSec = coerceFiniteNum(
                rawOp.split_at_sec ?? rawOp.split_time ?? rawOp.at_sec ?? rawOp.time_sec ?? rawOp.timeline_start
              );
              const cur = tl.audio_clips.find((a) => a.id === id);
              if (!cur) {
                warnings.push(`Audio clip '${id}' not found to split.`);
                continue;
              }
              if (isAudioTrackLocked(cur.track)) {
                warnings.push(`Track A${cur.track} is locked; skipped splitting audio '${id}'.`);
                continue;
              }
              if (
                splitSec === undefined ||
                splitSec <= cur.timeline_start + 0.3 ||
                splitSec >= cur.timeline_start + cur.duration - 0.3
              ) {
                warnings.push(`Cannot split audio '${id}' at ${splitSec}s (must be >0.3s inside clip).`);
                continue;
              }
              const leftDur = round2(splitSec - cur.timeline_start);
              const rightDur = round2(cur.duration - leftDur);
              const rightId = nextUniqueId(ids, `${cur.id}_b`);
              ids.add(rightId);
              const leftAu: AudioClip = { ...cur, duration: leftDur, fade_out: Math.min(cur.fade_out, 0.15) };
              const rightAu: AudioClip = {
                ...cur,
                id: rightId,
                timeline_start: round2(splitSec),
                duration: rightDur,
                source_in: round2(cur.source_in + leftDur),
                fade_in: Math.min(cur.fade_in, 0.15),
              };
              tl.audio_clips = tl.audio_clips.flatMap((a) => (a.id === cur.id ? [leftAu, rightAu] : [a]));
              changes.push(`split:${cur.id}->${rightId}`);
            } else if (op === "duplicate") {
              const id = String(rawOp.id || "");
              const cur = tl.audio_clips.find((a) => a.id === id);
              if (!cur) {
                warnings.push(`Audio clip '${id}' not found to duplicate.`);
                continue;
              }
              if (isAudioTrackLocked(cur.track)) {
                warnings.push(`Track A${cur.track} is locked; skipped duplicating audio '${id}'.`);
                continue;
              }
              const dupId = nextUniqueId(ids, "au");
              ids.add(dupId);
              const dupStart = coerceFiniteNum(rawOp.timeline_start) ?? round2(cur.timeline_start + cur.duration);
              tl.audio_clips.push({ ...cur, id: dupId, timeline_start: Math.max(0, round2(dupStart)) });
              changes.push(`+audio:${dupId}`);
            } else if (op === "add" || op === "update") {
              const idx =
                typeof rawOp.id === "string"
                  ? tl.audio_clips.findIndex((a) => a.id === rawOp.id)
                  : -1;
              const cur = idx >= 0 ? tl.audio_clips[idx] : undefined;
              if (op === "update" && !cur) {
                warnings.push(`Audio clip '${String(rawOp.id || "")}' not found to update.`);
                continue;
              }
              const targetTrack =
                rawOp.track !== undefined
                  ? clamp(Math.round(Number(rawOp.track) || 2), 1, 6)
                  : cur?.track ?? 2;
              if (isAudioTrackLocked(cur?.track ?? targetTrack)) {
                warnings.push(`Track A${cur?.track ?? targetTrack} is locked; skipped audio update.`);
                continue;
              }
              const assetId =
                typeof rawOp.asset_id === "string" ? rawOp.asset_id : cur?.asset_id;
              if (!assetId || !validAudio.has(assetId)) {
                warnings.push(`Invalid audio asset_id '${String(rawOp.asset_id)}'.`);
                continue;
              }
              const id =
                cur?.id ??
                (typeof rawOp.id === "string" && rawOp.id.trim() && !ids.has(rawOp.id.trim())
                  ? rawOp.id.trim()
                  : nextUniqueId(ids, "au"));
              ids.add(id);
              const nextAu: AudioClip = {
                id,
                asset_id: assetId,
                track:
                  rawOp.track !== undefined
                    ? clamp(Math.round(Number(rawOp.track) || 2), 1, 6)
                    : cur?.track ?? 2,
                timeline_start: Math.max(
                  0,
                  round2(Number(rawOp.timeline_start ?? cur?.timeline_start ?? 0) || 0)
                ),
                duration: Math.max(
                  0.5,
                  round2(Number(rawOp.duration ?? cur?.duration ?? Math.max(10, timelineDuration(tl))) || 15)
                ),
                source_in: Math.max(0, round2(Number(rawOp.source_in ?? cur?.source_in ?? 0) || 0)),
                volume: clamp(
                  rawOp.volume !== undefined ? Number(rawOp.volume) : cur?.volume ?? 0.85,
                  0,
                  1.5
                ),
                fade_in: clamp(
                  rawOp.fade_in !== undefined ? Number(rawOp.fade_in) : cur?.fade_in ?? 0.6,
                  0,
                  8
                ),
                fade_out: clamp(
                  rawOp.fade_out !== undefined ? Number(rawOp.fade_out) : cur?.fade_out ?? 1.6,
                  0,
                  8
                ),
                duck_under_speech:
                  rawOp.duck_under_speech !== undefined
                    ? Boolean(rawOp.duck_under_speech)
                    : cur?.duck_under_speech ?? true,
                ...(cur?.volume_keyframes ? { volume_keyframes: cur.volume_keyframes } : {}),
              };
              if (idx >= 0) tl.audio_clips[idx] = nextAu;
              else tl.audio_clips.push(nextAu);
              changes.push(`audio:${nextAu.id}`);
            } else {
              warnings.push(`Unknown audio op '${String(rawOp.op)}'. Supported ops: add, update, remove, split, duplicate.`);
            }
          }
        }

        if (rawArgs.track_states && typeof rawArgs.track_states === "object" && !Array.isArray(rawArgs.track_states)) {
          const nextStates = { ...(tl.track_states ?? {}) };
          for (const [rawKey, rawVal] of Object.entries(rawArgs.track_states as Record<string, unknown>)) {
            const match = /^([va])(\d+)$/i.exec(rawKey.trim());
            if (!match || !rawVal || typeof rawVal !== "object") continue;
            const key = `${match[1]!.toUpperCase()}${match[2]}`;
            const curSt = nextStates[key] ?? { muted: false, locked: false };
            const patchObj = rawVal as Record<string, unknown>;
            const mutedB = coerceBool(patchObj.muted);
            const lockedB = coerceBool(patchObj.locked);
            nextStates[key] = {
              muted: mutedB !== undefined ? mutedB : curSt.muted,
              locked: lockedB !== undefined ? lockedB : curSt.locked,
            };
            changes.push(
              `track:${key}(${nextStates[key]!.muted ? "muted" : "active"}${nextStates[key]!.locked ? ",locked" : ""})`
            );
          }
          tl.track_states = nextStates;
        }

        if (Array.isArray(rawArgs.marker_ops)) {
          const mIds = new Set(tl.markers.map((m) => m.id));
          for (const rawM of rawArgs.marker_ops as Array<Record<string, unknown>>) {
            const op = normalizeCrudOp(rawM.op);
            if (op === "remove") {
              const id = String(rawM.id || "");
              tl.markers = tl.markers.filter((m) => m.id !== id);
              changes.push(`-marker:${id}`);
            } else if (op === "update") {
              const id = String(rawM.id || "");
              const idx = tl.markers.findIndex((m) => m.id === id);
              if (idx < 0) {
                warnings.push(`Marker '${id}' not found to update.`);
                continue;
              }
              const curM = tl.markers[idx]!;
              const nextTime = coerceFiniteNum(rawM.time);
              tl.markers[idx] = {
                ...curM,
                time: nextTime !== undefined ? Math.max(0, round2(nextTime)) : curM.time,
                label: typeof rawM.label === "string" ? rawM.label.slice(0, 60) : curM.label,
                kind: typeof rawM.kind === "string" ? rawM.kind.slice(0, 24) : curM.kind,
              };
              changes.push(`~marker:${id}`);
            } else if (op === "add") {
              const id =
                typeof rawM.id === "string" && rawM.id.trim() && !mIds.has(rawM.id.trim())
                  ? rawM.id.trim()
                  : nextUniqueId(mIds, "mk");
              const mk: TimelineMarker = {
                id,
                time: Math.max(0, round2(Number(rawM.time) || 0)),
                label: String(rawM.label || "Marker").slice(0, 60),
                kind: String(rawM.kind || "chapter").slice(0, 24),
              };
              tl.markers.push(mk);
              changes.push(`+marker:${mk.label}`);
            } else {
              warnings.push(`Unknown marker op '${String(rawM.op)}'. Supported ops: add, update, remove.`);
            }
          }
          tl.markers.sort((a, b) => a.time - b.time);
        }

        ctx.timeline = tl;
        const audioOk = changes.length > 0 || warnings.length === 0;
        return finish({
          ok: audioOk,
          label: "Updated audio & finishing",
          summary: changes.join(", ") || "No changes",
          data: {
            ok: audioOk,
            changes,
            warnings: warnings.length > 0 ? warnings : undefined,
          },
        });
      }

      case "manage_branches": {
        const action = String(rawArgs.action || "list").toLowerCase();
        const branchNames = Object.keys(ctx.project.branches);
        if (action === "list") {
          return finish({
            ok: true,
            label: `Listed ${branchNames.length} branch${branchNames.length === 1 ? "" : "es"}`,
            summary: `Active: ${ctx.project.active_branch}`,
            data: {
              ok: true,
              active_branch: ctx.project.active_branch,
              branches: branchNames.map((name) => {
                const b = ctx.project.branches[name]!;
                return {
                  name,
                  duration_sec: round2(timelineDuration(b)),
                  resolution: `${b.width}x${b.height}`,
                  clips: b.video_clips.length,
                };
              }),
            },
          });
        }
        const rawName = String(rawArgs.branch_name || "").trim();
        const safeName = rawName.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40);
        if (!safeName) {
          return finish({
            ok: false,
            label: "Invalid branch name",
            summary: "Provide a non-empty branch_name",
            data: { ok: false, error: "Provide a valid branch_name (letters, numbers, -, _)." },
          });
        }
        if (action === "create") {
          const baseProj = {
            ...ctx.project,
            branches: { ...ctx.project.branches, [ctx.project.active_branch]: ctx.timeline },
          };
          const created = createTimelineBranch(baseProj, safeName);
          ctx.project = created;
          ctx.timeline = JSON.parse(JSON.stringify(created.branches[safeName]!)) as Timeline;
          ctx.branchForked = safeName;
          return finish({
            ok: true,
            label: `Created branch '${safeName}'`,
            summary: `Switched active branch to ${safeName}`,
            data: { ok: true, active_branch: safeName, branches: Object.keys(created.branches) },
          });
        }
        if (action === "switch") {
          if (!ctx.project.branches[safeName]) {
            return finish({
              ok: false,
              label: `Branch '${safeName}' not found`,
              summary: `Available: ${branchNames.join(", ")}`,
              data: { ok: false, error: `Branch '${safeName}' does not exist.`, branches: branchNames },
            });
          }
          ctx.project = { ...ctx.project, active_branch: safeName };
          ctx.timeline = JSON.parse(JSON.stringify(ctx.project.branches[safeName]!)) as Timeline;
          ctx.branchForked = safeName;
          return finish({
            ok: true,
            label: `Switched to branch '${safeName}'`,
            summary: `${round2(timelineDuration(ctx.timeline))}s timeline`,
            data: { ok: true, active_branch: safeName },
          });
        }
        return finish({
          ok: false,
          label: `Unknown branch action '${action}'`,
          summary: "Use list, create, or switch",
          data: { ok: false, error: "Supported actions: list, create, switch." },
        });
      }

      case "ask_clarification": {
        const rawQs = Array.isArray(rawArgs.questions) ? rawArgs.questions : [];
        const cleanQs: ClarifyQuestion[] = rawQs
          .map((q) => {
            const o = q as Record<string, unknown>;
            const opts = Array.isArray(o.options)
              ? o.options.map(String).filter(Boolean).slice(0, 4)
              : [];
            const recIdx =
              typeof o.recommended_index === "number" &&
              o.recommended_index >= 0 &&
              o.recommended_index < opts.length
                ? Math.floor(o.recommended_index)
                : 0;
            return {
              question: String(o.question || "").trim(),
              options: opts,
              recommended_index: recIdx,
              recommended_reason:
                typeof o.recommended_reason === "string" && o.recommended_reason.trim()
                  ? o.recommended_reason.trim()
                  : undefined,
            };
          })
          .filter((q) => q.question.length > 0 && q.options.length >= 2)
          .slice(0, 3);

        ctx.clarify = cleanQs;
        ctx.clarifyReply =
          typeof rawArgs.reply === "string" && rawArgs.reply.trim()
            ? rawArgs.reply.trim()
            : "Quick confirmation before I build this:";
        return finish({
          ok: true,
          label: "Confirming creative direction",
          summary: `${cleanQs.length} question${cleanQs.length === 1 ? "" : "s"}`,
          data: { ok: true, presented_to_user: true },
          terminateLoop: true,
        });
      }

      case "propose_direction": {
        ctx.proposal = {
          title: String(rawArgs.title || "Creative Direction"),
          style_summary: String(rawArgs.style_summary || ""),
          animations: Array.isArray(rawArgs.animations)
            ? rawArgs.animations.map(String).slice(0, 6)
            : [],
          pacing_and_audio: String(rawArgs.pacing_and_audio || ""),
          execution_prompt: String(rawArgs.execution_prompt || ""),
        };
        ctx.proposalReply =
          typeof rawArgs.reply === "string" && rawArgs.reply.trim()
            ? rawArgs.reply.trim()
            : "Here is the visual & animation plan — click Approve to build:";
        return finish({
          ok: true,
          label: "Drafted creative proposal",
          summary: ctx.proposal.title,
          data: { ok: true, presented_to_user: true },
          terminateLoop: true,
        });
      }

      default:
        return finish({
          ok: false,
          label: `Unknown tool: ${toolName}`,
          summary: `Tool '${toolName}' is not registered`,
          data: { ok: false, error: `Unknown tool '${toolName}'.` },
        });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return finish({
      ok: false,
      label: `Tool failed: ${toolName}`,
      summary: msg.slice(0, 120),
      data: { ok: false, error: msg },
    });
  }
}
