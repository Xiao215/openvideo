import { memo, useId, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Crosshair,
  EyeOff,
  Film,
  Layers,
  Lock,
  RotateCcw,
  Scissors,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Volume2,
  X,
} from "lucide-react";
import {
  LUT_PRESETS,
  MOTION_TEMPLATES,
  buildSpeedRampSpec,
  compileMotionTemplateToCode,
  evaluatePrivacyBoxAtTime,
  isMotionTemplateId,
  repackV1Timeline,
  type AudioClip,
  type LutPreset,
  type MediaAsset,
  type OverlayAnimation,
  type OverlayClip,
  type OverlayKind,
  type PrivacyBlurStyle,
  type PrivacyTrackPoint,
  type SpeedRampPreset,
  type Timeline,
  type TransitionKind,
  type VideoClip,
} from "@video-editor/shared";
import { StudioSelect } from "./StudioSelect";
import { StudioSwitch } from "./StudioSwitch";

export interface InspectorUpdateOptions {
  coalesceKey?: string;
}

export interface InspectorPanelProps {
  selectedOverlay: OverlayClip | null;
  selectedClip: VideoClip | null;
  selectedAudio: AudioClip | null;
  assets: MediaAsset[];
  /** Current timeline playhead in seconds (used for motion-track pinning). */
  currentTime?: number;
  /** Seeks timeline playhead to a specific timestamp (e.g. clicking a Motion Track keyframe chip). */
  onSeek?: (timeSec: number) => void;
  isLocked?: boolean;
  lockedTrackKey?: string | null;
  onUpdateOverlay: (ov: OverlayClip, opts?: InspectorUpdateOptions) => void;
  onDeleteOverlay: (id: string) => void;
  onDuplicateOverlay?: (id: string) => void;
  onUpdateClip: (clip: VideoClip, opts?: InspectorUpdateOptions) => void;
  onDeleteClip: (id: string) => void;
  onDetachAudio?: (clipId: string) => void;
  onUpdateAudio: (au: AudioClip, opts?: InspectorUpdateOptions) => void;
  onDeleteAudio: (id: string) => void;
  onAskAgent: (promptText: string) => void;
  onClearSelection: () => void;
}

export const INSPECTOR_TRANSITION_OPTIONS: Array<{ value: TransitionKind; label: string }> = [
  { value: "cut", label: "Cut" },
  { value: "crossfade", label: "Crossfade" },
  { value: "flash_white", label: "Flash White" },
  { value: "dip_black", label: "Dip Black" },
  { value: "whip_pan", label: "Whip Pan" },
  { value: "blur_dissolve", label: "Blur Dissolve" },
  { value: "slide_left", label: "Slide Left" },
  { value: "slide_right", label: "Slide Right" },
  { value: "slide_up", label: "Slide Up" },
  { value: "slide_down", label: "Slide Down" },
  { value: "wipe_right", label: "Wipe Right" },
  { value: "zoom_in", label: "Zoom In" },
  { value: "circle_open", label: "Circle Open" },
  { value: "radial", label: "Radial Sweep" },
  { value: "pixelize", label: "Pixelize" },
];

export type InspectorSpeedOption =
  | { value: string; label: string; kind: "constant"; speed: number }
  | { value: `ramp:${SpeedRampPreset}`; label: string; kind: "ramp"; preset: SpeedRampPreset };

export const INSPECTOR_SPEED_OPTIONS: InspectorSpeedOption[] = [
  { value: "0.5", label: "0.5× Slow", kind: "constant", speed: 0.5 },
  { value: "0.75", label: "0.75×", kind: "constant", speed: 0.75 },
  { value: "1", label: "1.0× Normal", kind: "constant", speed: 1 },
  { value: "1.25", label: "1.25×", kind: "constant", speed: 1.25 },
  { value: "1.4", label: "1.4×", kind: "constant", speed: 1.4 },
  { value: "1.5", label: "1.5×", kind: "constant", speed: 1.5 },
  { value: "2", label: "2.0× Fast", kind: "constant", speed: 2 },
  { value: "4", label: "4.0×", kind: "constant", speed: 4 },
  { value: "ramp:beat_drop", label: "Ramp: Beat Drop", kind: "ramp", preset: "beat_drop" },
  { value: "ramp:hero_slowmo", label: "Ramp: Hero Slow-Mo", kind: "ramp", preset: "hero_slowmo" },
  { value: "ramp:fast_in", label: "Ramp: Fast In", kind: "ramp", preset: "fast_in" },
  { value: "ramp:fast_out", label: "Ramp: Fast Out", kind: "ramp", preset: "fast_out" },
];

function formatTitleCaseToken(raw: string): string {
  return raw
    .replace(/_/g, " ")
    .trim()
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

/**
 * Resolves the active speed/ramp value and option list for both InspectorPanel and TimelinePanel.
 * Appends a fallback option whenever a clip uses a custom speed (e.g. 1.75×) or custom speed ramp
 * so StudioSelect never falls back to displaying "0.5× Slow".
 */
export function resolveClipSpeedSelectState(
  clip: Pick<VideoClip, "speed" | "speed_ramp">
): { value: string; options: InspectorSpeedOption[] } {
  const ramp = clip.speed_ramp;
  const hasActiveRamp = Boolean(
    ramp && ((ramp.preset && ramp.preset !== "none") || (ramp.points?.length ?? 0) > 0)
  );
  if (hasActiveRamp && ramp) {
    const preset: SpeedRampPreset =
      ramp.preset && ramp.preset !== "none" ? ramp.preset : "custom";
    const value = `ramp:${preset}` as `ramp:${SpeedRampPreset}`;
    if (INSPECTOR_SPEED_OPTIONS.some((o) => o.value === value)) {
      return { value, options: INSPECTOR_SPEED_OPTIONS };
    }
    const label =
      preset === "custom" ? "Ramp: Custom" : `Ramp: ${formatTitleCaseToken(preset)}`;
    return {
      value,
      options: [
        ...INSPECTOR_SPEED_OPTIONS,
        { value, label, kind: "ramp", preset },
      ],
    };
  }

  const rawSpeed =
    typeof clip.speed === "number" && Number.isFinite(clip.speed) && clip.speed > 0
      ? clip.speed
      : 1;
  const matched = INSPECTOR_SPEED_OPTIONS.find(
    (o) => o.kind === "constant" && Math.abs(o.speed - rawSpeed) < 1e-3
  );
  if (matched) {
    return { value: matched.value, options: INSPECTOR_SPEED_OPTIONS };
  }
  const rounded = Math.round(rawSpeed * 100) / 100;
  const value = String(rounded);
  return {
    value,
    options: [
      ...INSPECTOR_SPEED_OPTIONS,
      { value, label: `${rounded}×`, kind: "constant", speed: rounded },
    ],
  };
}

/**
 * Resolves the active transition value and option list for both InspectorPanel and TimelinePanel.
 * Appends a fallback option for any unrecognized transition string so StudioSelect never falsely
 * displays "Cut".
 */
export function resolveClipTransitionSelectState(
  transitionIn: TransitionKind | string | null | undefined
): { value: string; options: Array<{ value: string; label: string }> } {
  const value = (transitionIn && String(transitionIn).trim()) || "cut";
  if (INSPECTOR_TRANSITION_OPTIONS.some((o) => o.value === value)) {
    return { value, options: INSPECTOR_TRANSITION_OPTIONS };
  }
  return {
    value,
    options: [
      ...INSPECTOR_TRANSITION_OPTIONS,
      { value, label: formatTitleCaseToken(value) },
    ],
  };
}

const OVERLAY_ANIMATION_OPTIONS: Array<{ value: OverlayAnimation; label: string }> = [
  { value: "fade", label: "Fade" },
  { value: "slide_up", label: "Slide Up" },
  { value: "pop", label: "Pop" },
  { value: "typewriter", label: "Typewriter" },
];

const TEXT_COLOR_SWATCHES = ["#ffffff", "#f8fafc", "#111827", "#6ea8fe", "#34d399", "#fbbf24", "#f87171"];
const ACCENT_COLOR_SWATCHES = ["#6ea8fe", "#a78bfa", "#34d399", "#fbbf24", "#f87171", "#f4f4f6"];

function normalizeHex(color: string | null | undefined, fallback: string): string {
  const c = (color || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c;
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  }
  return fallback;
}

export function parseFiniteNumber(raw: string): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function clampAudioFade(value: number, clipDuration: number): number {
  const safeDur = Number.isFinite(clipDuration) ? Math.max(0, clipDuration) : 0;
  const maxFade = Math.min(8, safeDur);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(maxFade, value));
}

export function formatAudioTrackLabel(track: number): string {
  if (track === 1) return "A1 Voice";
  if (track === 2) return "A2 Music";
  if (track === 3) return "A3 SFX";
  return `A${track} Audio`;
}

export function computeClipTransitionPatch(
  clip: Pick<VideoClip, "transition_sec">,
  nextKind: TransitionKind
): Pick<VideoClip, "transition_in" | "transition_sec"> {
  return {
    transition_in: nextKind,
    transition_sec:
      nextKind === "cut"
        ? 0
        : clip.transition_sec > 0.05
        ? clip.transition_sec
        : 0.4,
  };
}

const PRIVACY_STYLE_OPTIONS: Array<{ value: PrivacyBlurStyle; label: string }> = [
  { value: "pixelate", label: "Pixelate" },
  { value: "gaussian", label: "Gaussian" },
  { value: "solid", label: "Solid" },
];

/**
 * Appends or updates a `PrivacyTrackPoint` at the current timeline playhead
 * (clamped into `[0, overlay.duration]`), evaluating the interpolated box at `timeSec`
 * before merging any `override` fields so partial edits (e.g. resizing width/height or
 * dragging x/y) never overwrite unrelated tracked dimensions with stale static values.
 */
export function upsertPrivacyTrackPoint(
  overlay: OverlayClip,
  currentTimeSec: number,
  override?: Partial<Pick<PrivacyTrackPoint, "x" | "y" | "box_width" | "box_height">>
): OverlayClip {
  const safeDur =
    typeof overlay.duration === "number" && Number.isFinite(overlay.duration) && overlay.duration > 0
      ? overlay.duration
      : 0;
  const rawLocal = Number.isFinite(currentTimeSec)
    ? Math.max(0, currentTimeSec - (Number.isFinite(overlay.timeline_start) ? overlay.timeline_start : 0))
    : 0;
  const clampedLocal = safeDur > 0 ? Math.min(safeDur, rawLocal) : rawLocal;
  const timeSec = Math.round(clampedLocal * 1000) / 1000;

  const evaluated = evaluatePrivacyBoxAtTime(overlay, timeSec);
  const rawX =
    typeof override?.x === "number" && Number.isFinite(override.x) ? override.x : evaluated.x;
  const rawY =
    typeof override?.y === "number" && Number.isFinite(override.y) ? override.y : evaluated.y;
  const rawW =
    typeof override?.box_width === "number" && Number.isFinite(override.box_width)
      ? override.box_width
      : evaluated.box_width;
  const rawH =
    typeof override?.box_height === "number" && Number.isFinite(override.box_height)
      ? override.box_height
      : evaluated.box_height;

  const clampDim = (v: number) => Math.round(Math.max(0.04, Math.min(0.95, v)) * 1000) / 1000;
  const clampCoord = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000;

  const nextPoint: PrivacyTrackPoint = {
    time_sec: timeSec,
    x: clampCoord(rawX),
    y: clampCoord(rawY),
    box_width: clampDim(rawW),
    box_height: clampDim(rawH),
  };

  const existing = Array.isArray(overlay.motion_track) ? overlay.motion_track : [];
  const filtered = existing.filter(
    (pt) => Math.abs((pt?.time_sec ?? -999) - timeSec) > 0.05
  );
  const nextTrack = [...filtered, nextPoint].sort((a, b) => a.time_sec - b.time_sec);
  return {
    ...overlay,
    motion_track: nextTrack,
  };
}

/** Removes a single motion-track keyframe at `index`, returning `undefined` when empty. */
export function removePrivacyTrackPoint(
  track: ReadonlyArray<PrivacyTrackPoint> | undefined,
  index: number
): PrivacyTrackPoint[] | undefined {
  if (!Array.isArray(track) || index < 0 || index >= track.length) {
    return track && track.length > 0 ? [...track] : undefined;
  }
  const next = track.filter((_, i) => i !== index);
  return next.length > 0 ? next : undefined;
}

/**
 * Clears all motion tracking keyframes on a `privacy_blur` overlay back to static placement.
 * When `currentTimeSec` is provided and `motion_track` was active, bakes the current
 * playhead-evaluated box into static `x / y / box_width / box_height` so the blur region
 * stays right where the user is looking instead of jumping back to its initial center.
 */
export function clearPrivacyTrack(
  overlay: OverlayClip,
  currentTimeSec?: number
): OverlayClip {
  const hasTrack = Array.isArray(overlay.motion_track) && overlay.motion_track.length > 0;
  if (hasTrack && typeof currentTimeSec === "number" && Number.isFinite(currentTimeSec)) {
    const safeDur =
      typeof overlay.duration === "number" && Number.isFinite(overlay.duration) && overlay.duration > 0
        ? overlay.duration
        : 0;
    const rawLocal = Math.max(
      0,
      currentTimeSec - (Number.isFinite(overlay.timeline_start) ? overlay.timeline_start : 0)
    );
    const localTime = safeDur > 0 ? Math.min(safeDur, rawLocal) : rawLocal;
    const evalBox = evaluatePrivacyBoxAtTime(overlay, localTime);
    return {
      ...overlay,
      x: Math.round(evalBox.x * 1000) / 1000,
      y: Math.round(evalBox.y * 1000) / 1000,
      box_width: Math.round(Math.max(0.04, Math.min(0.95, evalBox.box_width)) * 1000) / 1000,
      box_height: Math.round(Math.max(0.04, Math.min(0.95, evalBox.box_height)) * 1000) / 1000,
      motion_track: undefined,
    };
  }
  return {
    ...overlay,
    motion_track: undefined,
  };
}

/**
 * Applies a VideoClip update from InspectorPanel safely:
 * - Refuses edits on locked tracks
 * - Clamps V1 (and video) durations against available source duration
 * - Rebuilds active non-custom speed_ramp specs when duration changes
 * - Repacks V1 timeline so subsequent V1 clips ripple without gaps or overlaps
 */
export function applyInspectorClipUpdate(
  tl: Timeline,
  clip: VideoClip,
  assets: MediaAsset[]
): Timeline {
  const existing = tl.video_clips.find((c) => c.id === clip.id);
  if (!existing) return tl;
  if (
    tl.track_states?.[`V${existing.track}`]?.locked ||
    tl.track_states?.[`V${clip.track}`]?.locked
  ) {
    return tl;
  }

  let nextClip = clip;
  const durationChanged = Math.abs(clip.duration - existing.duration) > 1e-6;
  if (durationChanged) {
    const minDur = clip.track === 1 ? 0.5 : 0.3;
    let nextDur = Number.isFinite(clip.duration) ? clip.duration : existing.duration;
    const asset = assets.find((a) => a.id === clip.asset_id);
    if (asset?.kind === "video" && asset.duration_sec > 0) {
      const speed = clip.speed > 0 ? clip.speed : 1;
      const available = (asset.duration_sec - (clip.source_in || 0)) / speed;
      const maxAvailable = Math.max(minDur, available);
      nextDur = Math.min(nextDur, maxAvailable);
    }
    nextDur = Math.max(minDur, Math.round(nextDur * 100) / 100);

    const preset = clip.speed_ramp?.preset;
    const nextSpeedRamp =
      preset && preset !== "none" && preset !== "custom"
        ? buildSpeedRampSpec(preset, nextDur)
        : clip.speed_ramp;

    nextClip = {
      ...clip,
      duration: nextDur,
      speed_ramp: nextSpeedRamp,
    };
  }

  const nextTimeline: Timeline = {
    ...tl,
    video_clips: tl.video_clips.map((c) => (c.id === clip.id ? nextClip : c)),
  };

  if (nextClip.track === 1 && durationChanged) {
    return repackV1Timeline(nextTimeline);
  }
  return nextTimeline;
}

function LockedBanner({ trackKey }: { trackKey?: string | null }) {
  return (
    <div
      className="inspector-section"
      data-testid="inspector-locked-banner"
      style={{
        padding: "8px 10px",
        borderRadius: 7,
        background: "rgba(245, 182, 66, 0.08)",
        border: "1px solid rgba(245, 182, 66, 0.28)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          fontSize: 11,
          color: "var(--amber)",
          lineHeight: 1.35,
        }}
      >
        <Lock size={12} style={{ flexShrink: 0 }} />
        <span>
          Track {trackKey ?? "locked"} is locked. Unlock the track header in the timeline to edit.
        </span>
      </div>
    </div>
  );
}

export const InspectorPanel = memo(function InspectorPanel({
  selectedOverlay,
  selectedClip,
  selectedAudio,
  assets,
  currentTime = 0,
  onSeek,
  isLocked = false,
  lockedTrackKey = null,
  onUpdateOverlay,
  onDeleteOverlay,
  onDuplicateOverlay,
  onUpdateClip,
  onDeleteClip,
  onDetachAudio,
  onUpdateAudio,
  onDeleteAudio,
  onAskAgent,
  onClearSelection,
}: InspectorPanelProps) {
  const idPrefix = useId();
  const [animOpen, setAnimOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const lutOptions = useMemo<Array<{ value: LutPreset; label: string }>>(
    () => Object.values(LUT_PRESETS).map((l) => ({ value: l.id, label: l.label })),
    []
  );

  // ── 1. Overlay / Text / AI Motion Template Inspector ────────────────────────
  if (selectedOverlay) {
    const isCustomCanvas = selectedOverlay.kind === "custom_canvas";
    const isPrivacyBlur = selectedOverlay.kind === "privacy_blur";
    const templateId =
      selectedOverlay.template_id && isMotionTemplateId(selectedOverlay.template_id)
        ? selectedOverlay.template_id
        : null;
    const templateDef = templateId ? MOTION_TEMPLATES[templateId] : null;
    const headerTitle = templateDef
      ? templateDef.label
      : isPrivacyBlur
      ? "Privacy Blur"
      : isCustomCanvas
      ? "AI Graphic"
      : "Text";
    const bgMode: "none" | "dark" | "glass" =
      !selectedOverlay.bg_color || selectedOverlay.bg_color === "transparent"
        ? "none"
        : selectedOverlay.bg_color.includes("0.3") || selectedOverlay.bg_color.includes("0.28")
        ? "glass"
        : "dark";

    const updateOverlaySafe = (ov: OverlayClip, opts?: InspectorUpdateOptions) => {
      if (isLocked) return;
      onUpdateOverlay(ov, opts);
    };

    const privacyTrackCount = isPrivacyBlur ? selectedOverlay.motion_track?.length ?? 0 : 0;
    const privacyLocalElapsed = isPrivacyBlur
      ? Math.max(
          0,
          Math.min(
            Number.isFinite(selectedOverlay.duration) && selectedOverlay.duration > 0
              ? selectedOverlay.duration
              : 0,
            currentTime - (Number.isFinite(selectedOverlay.timeline_start) ? selectedOverlay.timeline_start : 0)
          )
        )
      : 0;
    const evaluatedPrivacyBox =
      isPrivacyBlur && privacyTrackCount > 0
        ? evaluatePrivacyBoxAtTime(selectedOverlay, privacyLocalElapsed)
        : null;
    const displayOverlayX = evaluatedPrivacyBox ? evaluatedPrivacyBox.x : selectedOverlay.x ?? 0.5;
    const displayOverlayY = evaluatedPrivacyBox ? evaluatedPrivacyBox.y : selectedOverlay.y ?? 0.5;

    const fontSizeId = `${idPrefix}-ov-font-size`;
    const textColorId = `${idPrefix}-ov-text-color`;
    const accentColorId = `${idPrefix}-ov-accent-color`;
    const posXId = `${idPrefix}-ov-x`;
    const posYId = `${idPrefix}-ov-y`;
    const startId = `${idPrefix}-ov-start`;
    const durationId = `${idPrefix}-ov-duration`;
    const privacyLabelId = `${idPrefix}-ov-priv-label`;
    const privacyStrengthId = `${idPrefix}-ov-priv-strength`;
    const privacyWidthId = `${idPrefix}-ov-priv-width`;
    const privacyHeightId = `${idPrefix}-ov-priv-height`;

    return (
      <aside className="inspector-panel" data-testid="studio-inspector-panel">
        <div className="inspector-header">
          <div className="inspector-header-title">
            {isPrivacyBlur ? (
              <EyeOff size={13} />
            ) : isCustomCanvas ? (
              <Layers size={13} />
            ) : (
              <Type size={13} />
            )}
            <span>{headerTitle}</span>
            <span className="inspector-id-chip">{selectedOverlay.id.slice(0, 12)}</span>
            {isLocked && (
              <span className="inspector-locked-pill" data-testid="inspector-locked-pill">
                <Lock size={10} />
                {lockedTrackKey ?? "Locked"}
              </span>
            )}
          </div>
          <div className="inspector-header-actions">
            {onDuplicateOverlay && (
              <button
                type="button"
                className="icon-btn"
                title={isLocked ? `Track ${lockedTrackKey ?? ""} locked` : "Duplicate overlay (⌘D)"}
                aria-label="Duplicate overlay"
                disabled={isLocked}
                onClick={() => {
                  if (!isLocked) onDuplicateOverlay(selectedOverlay.id);
                }}
              >
                <Copy size={12} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn danger"
              title={isLocked ? `Track ${lockedTrackKey ?? ""} locked` : "Delete overlay (Del)"}
              aria-label="Delete overlay"
              disabled={isLocked}
              onClick={() => {
                if (!isLocked) onDeleteOverlay(selectedOverlay.id);
              }}
            >
              <Trash2 size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Deselect"
              aria-label="Deselect overlay"
              onClick={onClearSelection}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className="inspector-scroll">
          {isLocked && <LockedBanner trackKey={lockedTrackKey} />}

          {/* A. Typed AI Motion Template structured properties */}
          {templateId && templateDef && (() => {
            const curProps = {
              ...templateDef.defaultProps,
              ...(selectedOverlay.template_props ?? {}),
            };
            const patchProp = (key: string, val: unknown, coalesceKey?: string) => {
              const nextProps = { ...curProps, [key]: val };
              updateOverlaySafe(
                {
                  ...selectedOverlay,
                  text:
                    key === "title" || key === "headline" || key === "label"
                      ? String(val || selectedOverlay.text).slice(0, 80)
                      : selectedOverlay.text,
                  template_props: nextProps,
                  render_code: compileMotionTemplateToCode(templateId, nextProps),
                },
                coalesceKey ? { coalesceKey } : undefined
              );
            };
            return (
              <section className="inspector-section" data-testid="inspector-template-props">
                <div className="inspector-section-title">Template Properties</div>
                <div className="inspector-fields">
                  {templateDef.fields.map((f) => {
                    const fieldId = `${idPrefix}-tpl-${f.key}`;
                    const fieldCoalesceKey = `overlay:${selectedOverlay.id}:tpl:${f.key}`;
                    return (
                      <div className="inspector-field" key={f.key}>
                        <label
                          className="inspector-label"
                          htmlFor={
                            f.type === "number" || f.type === "color" || f.type === "text"
                              ? fieldId
                              : undefined
                          }
                        >
                          {f.label}
                        </label>
                        {f.type === "boolean" ? (
                          <StudioSwitch
                            checked={Boolean(curProps[f.key])}
                            onChange={() => patchProp(f.key, !curProps[f.key])}
                            ariaLabel={f.label}
                            disabled={isLocked}
                          />
                        ) : f.type === "select" && f.options ? (
                          <StudioSelect
                            ariaLabel={f.label}
                            value={String(curProps[f.key] ?? f.options[0]!.value)}
                            options={f.options}
                            disabled={isLocked}
                            onChange={(nv) => patchProp(f.key, nv)}
                          />
                        ) : f.type === "number" ? (
                          <input
                            id={fieldId}
                            type="number"
                            className="inspector-input"
                            aria-label={f.label}
                            min={f.min}
                            max={f.max}
                            step={f.step ?? 1}
                            disabled={isLocked}
                            value={Number(curProps[f.key] ?? 0)}
                            onChange={(e) => {
                              const parsed = parseFiniteNumber(e.target.value);
                              if (parsed === null) return;
                              let clamped = parsed;
                              if (typeof f.min === "number") clamped = Math.max(f.min, clamped);
                              if (typeof f.max === "number") clamped = Math.min(f.max, clamped);
                              patchProp(f.key, clamped, fieldCoalesceKey);
                            }}
                          />
                        ) : f.type === "color" ? (
                          <div className="inspector-color-row">
                            <input
                              type="color"
                              className="inspector-color-picker"
                              aria-label={`${f.label} color picker`}
                              disabled={isLocked}
                              value={normalizeHex(String(curProps[f.key] || ""), "#6ea8fe")}
                              onChange={(e) => patchProp(f.key, e.target.value, fieldCoalesceKey)}
                            />
                            <input
                              id={fieldId}
                              type="text"
                              className="inspector-input mono"
                              aria-label={`${f.label} hex value`}
                              disabled={isLocked}
                              value={String(curProps[f.key] ?? "")}
                              onChange={(e) => patchProp(f.key, e.target.value, fieldCoalesceKey)}
                            />
                          </div>
                        ) : (
                          <input
                            id={fieldId}
                            type="text"
                            className="inspector-input"
                            aria-label={f.label}
                            disabled={isLocked}
                            value={String(curProps[f.key] ?? "")}
                            onChange={(e) => patchProp(f.key, e.target.value, fieldCoalesceKey)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })()}

          {/* B0. Dedicated Privacy Blur Redaction & Motion Track controls */}
          {isPrivacyBlur && (() => {
            const activeStyle: PrivacyBlurStyle =
              selectedOverlay.privacy_style === "gaussian" ||
              selectedOverlay.privacy_style === "solid"
                ? selectedOverlay.privacy_style
                : "pixelate";
            const strengthPct = Math.round(
              Math.max(
                0.1,
                Math.min(
                  1,
                  typeof selectedOverlay.blur_strength === "number" &&
                    Number.isFinite(selectedOverlay.blur_strength)
                    ? selectedOverlay.blur_strength
                    : 0.65
                )
              ) * 100
            );
            const rawBoxWidth = evaluatedPrivacyBox
              ? evaluatedPrivacyBox.box_width
              : selectedOverlay.box_width;
            const rawBoxHeight = evaluatedPrivacyBox
              ? evaluatedPrivacyBox.box_height
              : selectedOverlay.box_height;
            const widthPct = Math.round(
              Math.max(
                0.04,
                Math.min(
                  0.95,
                  typeof rawBoxWidth === "number" && Number.isFinite(rawBoxWidth)
                    ? rawBoxWidth
                    : 0.18
                )
              ) * 100
            );
            const heightPct = Math.round(
              Math.max(
                0.04,
                Math.min(
                  0.95,
                  typeof rawBoxHeight === "number" && Number.isFinite(rawBoxHeight)
                    ? rawBoxHeight
                    : 0.12
                )
              ) * 100
            );
            const trackCount = privacyTrackCount;

            return (
              <>
                <section className="inspector-section" data-testid="inspector-privacy-section">
                  <div className="inspector-section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Shield size={12} />
                    <span>Privacy Redaction</span>
                  </div>
                  <div className="inspector-fields">
                    <div className="inspector-field">
                      <label className="inspector-label" htmlFor={privacyLabelId}>
                        Region Label
                      </label>
                      <input
                        id={privacyLabelId}
                        type="text"
                        className="inspector-input"
                        aria-label="Privacy region label"
                        placeholder="e.g. Face, Plate, API Key"
                        disabled={isLocked}
                        value={selectedOverlay.text}
                        onChange={(e) =>
                          updateOverlaySafe(
                            { ...selectedOverlay, text: e.target.value },
                            { coalesceKey: `overlay:${selectedOverlay.id}:text` }
                          )
                        }
                      />
                    </div>

                    <div className="inspector-field">
                      <span className="inspector-label" id={`${idPrefix}-priv-style-label`}>
                        Redaction Style
                      </span>
                      <div
                        className="inspector-seg"
                        role="group"
                        aria-labelledby={`${idPrefix}-priv-style-label`}
                      >
                        {PRIVACY_STYLE_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            className={activeStyle === opt.value ? "active" : ""}
                            aria-pressed={activeStyle === opt.value}
                            disabled={isLocked}
                            data-testid={`inspector-privacy-style-${opt.value}`}
                            onClick={() =>
                              updateOverlaySafe({
                                ...selectedOverlay,
                                privacy_style: opt.value,
                              })
                            }
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="inspector-field">
                      <div className="inspector-row-between">
                        <label className="inspector-label" htmlFor={privacyStrengthId}>
                          Blur Strength
                        </label>
                        <span className="inspector-value-mono">{strengthPct}%</span>
                      </div>
                      <input
                        id={privacyStrengthId}
                        type="range"
                        className="inspector-slider"
                        aria-label="Blur strength percentage"
                        min={10}
                        max={100}
                        step={1}
                        disabled={isLocked}
                        value={strengthPct}
                        data-testid="inspector-privacy-strength-slider"
                        onChange={(e) => {
                          const parsed = parseFiniteNumber(e.target.value);
                          if (parsed === null) return;
                          const clamped = Math.max(10, Math.min(100, parsed));
                          updateOverlaySafe(
                            {
                              ...selectedOverlay,
                              blur_strength: Math.round(clamped) / 100,
                            },
                            { coalesceKey: `overlay:${selectedOverlay.id}:blur_strength` }
                          );
                        }}
                      />
                    </div>

                    <div className="inspector-field">
                      <div className="inspector-row-between">
                        <label className="inspector-label" htmlFor={privacyWidthId}>
                          Region Width
                        </label>
                        <span className="inspector-value-mono">{widthPct}%</span>
                      </div>
                      <input
                        id={privacyWidthId}
                        type="range"
                        className="inspector-slider"
                        aria-label="Privacy region width percentage"
                        min={4}
                        max={95}
                        step={1}
                        disabled={isLocked}
                        value={widthPct}
                        data-testid="inspector-privacy-width-slider"
                        onChange={(e) => {
                          const parsed = parseFiniteNumber(e.target.value);
                          if (parsed === null) return;
                          const nextW = Math.round(Math.max(4, Math.min(95, parsed))) / 100;
                          const nextOv =
                            trackCount > 0
                              ? upsertPrivacyTrackPoint(selectedOverlay, currentTime, {
                                  box_width: nextW,
                                })
                              : { ...selectedOverlay, box_width: nextW };
                          updateOverlaySafe(nextOv, {
                            coalesceKey: `overlay:${selectedOverlay.id}:box_width`,
                          });
                        }}
                      />
                    </div>

                    <div className="inspector-field">
                      <div className="inspector-row-between">
                        <label className="inspector-label" htmlFor={privacyHeightId}>
                          Region Height
                        </label>
                        <span className="inspector-value-mono">{heightPct}%</span>
                      </div>
                      <input
                        id={privacyHeightId}
                        type="range"
                        className="inspector-slider"
                        aria-label="Privacy region height percentage"
                        min={4}
                        max={95}
                        step={1}
                        disabled={isLocked}
                        value={heightPct}
                        data-testid="inspector-privacy-height-slider"
                        onChange={(e) => {
                          const parsed = parseFiniteNumber(e.target.value);
                          if (parsed === null) return;
                          const nextH = Math.round(Math.max(4, Math.min(95, parsed))) / 100;
                          const nextOv =
                            trackCount > 0
                              ? upsertPrivacyTrackPoint(selectedOverlay, currentTime, {
                                  box_height: nextH,
                                })
                              : { ...selectedOverlay, box_height: nextH };
                          updateOverlaySafe(nextOv, {
                            coalesceKey: `overlay:${selectedOverlay.id}:box_height`,
                          });
                        }}
                      />
                    </div>
                  </div>
                </section>

                <section className="inspector-section" data-testid="inspector-privacy-track-section">
                  <div className="inspector-row-between">
                    <div className="inspector-section-title" style={{ marginBottom: 0 }}>
                      Motion Track
                    </div>
                    <span className="inspector-value-mono" data-testid="inspector-privacy-track-count">
                      {trackCount === 0
                        ? "Static"
                        : `${trackCount} keyframe${trackCount === 1 ? "" : "s"}`}
                    </span>
                  </div>
                  <div className="inspector-fields" style={{ marginTop: 8 }}>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="inspector-ai-btn"
                        style={{
                          flex: 1,
                          minWidth: 140,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 6,
                        }}
                        disabled={isLocked}
                        data-testid="inspector-privacy-pin-btn"
                        onClick={() =>
                          updateOverlaySafe(upsertPrivacyTrackPoint(selectedOverlay, currentTime))
                        }
                      >
                        <Crosshair size={12} />
                        <span>Pin Position at Playhead</span>
                      </button>
                      {trackCount > 0 && (
                        <button
                          type="button"
                          className="inspector-link-btn"
                          style={{
                            padding: "6px 10px",
                            borderRadius: 6,
                            border: "1px solid var(--border)",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                          }}
                          disabled={isLocked}
                          data-testid="inspector-privacy-clear-track-btn"
                          onClick={() =>
                            updateOverlaySafe(clearPrivacyTrack(selectedOverlay, currentTime))
                          }
                        >
                          <Trash2 size={12} />
                          <span>Clear Track</span>
                        </button>
                      )}
                    </div>
                    {trackCount > 0 && (
                      <div className="inspector-track-kf-chips">
                        {(selectedOverlay.motion_track ?? []).map((pt, idx) => (
                          <span
                            key={`${pt.time_sec}-${idx}`}
                            className="inspector-track-kf-chip"
                            data-testid="privacy-track-kf-chip"
                          >
                            <button
                              type="button"
                              className="inspector-track-kf-jump"
                              title={`Jump to ${(selectedOverlay.timeline_start + pt.time_sec).toFixed(1)}s`}
                              onClick={() => onSeek?.(selectedOverlay.timeline_start + pt.time_sec)}
                            >
                              {pt.time_sec.toFixed(1)}s
                            </button>
                            <button
                              type="button"
                              className="inspector-track-kf-remove"
                              disabled={isLocked}
                              aria-label={`Remove keyframe at ${pt.time_sec.toFixed(1)}s`}
                              onClick={() => {
                                const nextTrack = removePrivacyTrackPoint(
                                  selectedOverlay.motion_track,
                                  idx
                                );
                                updateOverlaySafe(
                                  nextTrack
                                    ? { ...selectedOverlay, motion_track: nextTrack }
                                    : clearPrivacyTrack(selectedOverlay, currentTime)
                                );
                              }}
                            >
                              <X size={10} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="inspector-hint">
                      Drag the box on preview, scrub to a new timestamp, and pin keyframes to follow moving subjects.
                    </div>
                  </div>
                </section>
              </>
            );
          })()}

          {/* B. Plain Text / Lower-Third / Subtitle Typography controls */}
          {!isCustomCanvas && !isPrivacyBlur && (
            <>
              <section className="inspector-section">
                <div className="inspector-section-title">Text</div>
                <textarea
                  className="inspector-textarea"
                  rows={2}
                  aria-label="Overlay text"
                  placeholder="Type your text…"
                  disabled={isLocked}
                  value={selectedOverlay.text}
                  onChange={(e) =>
                    updateOverlaySafe(
                      { ...selectedOverlay, text: e.target.value },
                      { coalesceKey: `overlay:${selectedOverlay.id}:text` }
                    )
                  }
                  data-testid="inspector-text-input"
                />
                <input
                  type="text"
                  className="inspector-input"
                  aria-label="Subtitle"
                  placeholder="Optional subtitle…"
                  disabled={isLocked}
                  value={selectedOverlay.subtext ?? ""}
                  onChange={(e) =>
                    updateOverlaySafe(
                      {
                        ...selectedOverlay,
                        subtext: e.target.value || null,
                      },
                      { coalesceKey: `overlay:${selectedOverlay.id}:subtext` }
                    )
                  }
                />
                <div className="inspector-hint">
                  Tip: Double-click text on the video preview to type directly on-canvas.
                </div>
              </section>

              <section className="inspector-section">
                <div className="inspector-section-title">Appearance</div>
                <div className="inspector-fields">
                  <div className="inspector-field">
                    <div className="inspector-row-between">
                      <label className="inspector-label" htmlFor={fontSizeId}>
                        Size
                      </label>
                      <span className="inspector-value-mono">
                        {Math.round(selectedOverlay.font_size || 52)}px
                      </span>
                    </div>
                    <input
                      id={fontSizeId}
                      type="range"
                      className="inspector-slider"
                      aria-label="Font size"
                      min={18}
                      max={140}
                      step={1}
                      disabled={isLocked}
                      value={Math.round(selectedOverlay.font_size || 52)}
                      onChange={(e) => {
                        const parsed = parseFiniteNumber(e.target.value);
                        if (parsed === null) return;
                        updateOverlaySafe(
                          {
                            ...selectedOverlay,
                            font_size: Math.max(18, Math.min(140, parsed)),
                          },
                          { coalesceKey: `overlay:${selectedOverlay.id}:font_size` }
                        );
                      }}
                      data-testid="inspector-font-size-slider"
                    />
                  </div>

                  <div className="inspector-field">
                    <label className="inspector-label" htmlFor={textColorId}>
                      Text Color
                    </label>
                    <div className="inspector-color-row">
                      <input
                        id={textColorId}
                        type="color"
                        aria-label="Text color picker"
                        className="inspector-color-picker"
                        disabled={isLocked}
                        value={normalizeHex(selectedOverlay.color, "#ffffff")}
                        onChange={(e) =>
                          updateOverlaySafe(
                            { ...selectedOverlay, color: e.target.value },
                            { coalesceKey: `overlay:${selectedOverlay.id}:color` }
                          )
                        }
                      />
                      <div className="inspector-swatches">
                        {TEXT_COLOR_SWATCHES.map((hex) => {
                          const active =
                            normalizeHex(selectedOverlay.color, "#ffffff").toLowerCase() === hex;
                          return (
                            <button
                              key={hex}
                              type="button"
                              className={`inspector-swatch ${active ? "active" : ""}`}
                              style={{ background: hex }}
                              aria-label={`Set text color ${hex}`}
                              aria-pressed={active}
                              disabled={isLocked}
                              onClick={() =>
                                updateOverlaySafe({ ...selectedOverlay, color: hex })
                              }
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="inspector-field">
                    <label className="inspector-label" htmlFor={accentColorId}>
                      Accent
                    </label>
                    <div className="inspector-color-row">
                      <input
                        id={accentColorId}
                        type="color"
                        aria-label="Accent color picker"
                        className="inspector-color-picker"
                        disabled={isLocked}
                        value={normalizeHex(selectedOverlay.accent_color, "#6ea8fe")}
                        onChange={(e) =>
                          updateOverlaySafe(
                            { ...selectedOverlay, accent_color: e.target.value },
                            { coalesceKey: `overlay:${selectedOverlay.id}:accent_color` }
                          )
                        }
                      />
                      <div className="inspector-swatches">
                        {ACCENT_COLOR_SWATCHES.map((hex) => {
                          const active =
                            normalizeHex(selectedOverlay.accent_color, "#6ea8fe").toLowerCase() ===
                            hex;
                          return (
                            <button
                              key={hex}
                              type="button"
                              className={`inspector-swatch ${active ? "active" : ""}`}
                              style={{ background: hex }}
                              aria-label={`Set accent color ${hex}`}
                              aria-pressed={active}
                              disabled={isLocked}
                              onClick={() =>
                                updateOverlaySafe({ ...selectedOverlay, accent_color: hex })
                              }
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="inspector-field">
                    <span className="inspector-label" id={`${idPrefix}-backdrop-label`}>
                      Backdrop
                    </span>
                    <div
                      className="inspector-seg"
                      role="group"
                      aria-labelledby={`${idPrefix}-backdrop-label`}
                    >
                      {(
                        [
                          ["none", "None", "transparent"],
                          ["glass", "Soft", "rgba(10,12,18,0.32)"],
                          ["dark", "Pill", "rgba(10,12,18,0.72)"],
                        ] as const
                      ).map(([id, lbl, bgVal]) => (
                        <button
                          key={id}
                          type="button"
                          className={bgMode === id ? "active" : ""}
                          aria-pressed={bgMode === id}
                          disabled={isLocked}
                          onClick={() =>
                            updateOverlaySafe({ ...selectedOverlay, bg_color: bgVal })
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="inspector-field">
                    <span className="inspector-label" id={`${idPrefix}-layout-label`}>
                      Layout
                    </span>
                    <div
                      className="inspector-seg"
                      role="group"
                      aria-labelledby={`${idPrefix}-layout-label`}
                    >
                      {(
                        [
                          ["title", "Title"],
                          ["lower_third", "Lower Third"],
                          ["subtitle", "Caption"],
                        ] as Array<[OverlayKind, string]>
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          className={selectedOverlay.kind === k ? "active" : ""}
                          aria-pressed={selectedOverlay.kind === k}
                          disabled={isLocked}
                          onClick={() =>
                            updateOverlaySafe({
                              ...selectedOverlay,
                              kind: k,
                              y:
                                k === "lower_third"
                                  ? 0.82
                                  : k === "subtitle"
                                  ? 0.88
                                  : selectedOverlay.y,
                            })
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {/* C. Raw AI Custom Canvas label */}
          {isCustomCanvas && !templateDef && (
            <section className="inspector-section">
              <div className="inspector-section-title">Graphic Label</div>
              <input
                type="text"
                className="inspector-input"
                aria-label="Graphic label"
                disabled={isLocked}
                value={selectedOverlay.text}
                onChange={(e) =>
                  updateOverlaySafe(
                    { ...selectedOverlay, text: e.target.value },
                    { coalesceKey: `overlay:${selectedOverlay.id}:text` }
                  )
                }
              />
            </section>
          )}

          {/* D. Position & Timing (shared across all overlays) */}
          <section className="inspector-section">
            <div className="inspector-row-between">
              <div className="inspector-section-title" style={{ marginBottom: 0 }}>
                Position &amp; Timing
              </div>
              <button
                type="button"
                className="inspector-link-btn"
                disabled={isLocked}
                onClick={() =>
                  updateOverlaySafe(
                    isPrivacyBlur && privacyTrackCount > 0
                      ? upsertPrivacyTrackPoint(selectedOverlay, currentTime, { x: 0.5, y: 0.5 })
                      : { ...selectedOverlay, x: 0.5, y: 0.5 }
                  )
                }
                title="Center on canvas"
              >
                <RotateCcw size={10} /> Center
              </button>
            </div>
            <div className="inspector-grid-2">
              <div className="inspector-field">
                <label className="inspector-label" htmlFor={posXId}>
                  X (%)
                </label>
                <input
                  id={posXId}
                  type="number"
                  className="inspector-input mono"
                  aria-label="Overlay X position percentage"
                  min={0}
                  max={100}
                  step={1}
                  disabled={isLocked}
                  value={Math.round(displayOverlayX * 100)}
                  onChange={(e) => {
                    const parsed = parseFiniteNumber(e.target.value);
                    if (parsed === null) return;
                    const nextX = Math.max(0, Math.min(1, parsed / 100));
                    updateOverlaySafe(
                      isPrivacyBlur && privacyTrackCount > 0
                        ? upsertPrivacyTrackPoint(selectedOverlay, currentTime, { x: nextX })
                        : { ...selectedOverlay, x: nextX },
                      { coalesceKey: `overlay:${selectedOverlay.id}:x` }
                    );
                  }}
                />
              </div>
              <div className="inspector-field">
                <label className="inspector-label" htmlFor={posYId}>
                  Y (%)
                </label>
                <input
                  id={posYId}
                  type="number"
                  className="inspector-input mono"
                  aria-label="Overlay Y position percentage"
                  min={0}
                  max={100}
                  step={1}
                  disabled={isLocked}
                  value={Math.round(displayOverlayY * 100)}
                  onChange={(e) => {
                    const parsed = parseFiniteNumber(e.target.value);
                    if (parsed === null) return;
                    const nextY = Math.max(0, Math.min(1, parsed / 100));
                    updateOverlaySafe(
                      isPrivacyBlur && privacyTrackCount > 0
                        ? upsertPrivacyTrackPoint(selectedOverlay, currentTime, { y: nextY })
                        : { ...selectedOverlay, y: nextY },
                      { coalesceKey: `overlay:${selectedOverlay.id}:y` }
                    );
                  }}
                />
              </div>
              <div className="inspector-field">
                <label className="inspector-label" htmlFor={startId}>
                  Start (s)
                </label>
                <input
                  id={startId}
                  type="number"
                  className="inspector-input mono"
                  aria-label="Overlay start time in seconds"
                  min={0}
                  step={0.1}
                  disabled={isLocked}
                  value={Number(selectedOverlay.timeline_start.toFixed(2))}
                  onChange={(e) => {
                    const parsed = parseFiniteNumber(e.target.value);
                    if (parsed === null) return;
                    updateOverlaySafe(
                      {
                        ...selectedOverlay,
                        timeline_start: Math.max(0, parsed),
                      },
                      { coalesceKey: `overlay:${selectedOverlay.id}:timeline_start` }
                    );
                  }}
                />
              </div>
              <div className="inspector-field">
                <label className="inspector-label" htmlFor={durationId}>
                  Duration (s)
                </label>
                <input
                  id={durationId}
                  type="number"
                  className="inspector-input mono"
                  aria-label="Overlay duration in seconds"
                  min={0.3}
                  step={0.1}
                  disabled={isLocked}
                  value={Number(selectedOverlay.duration.toFixed(2))}
                  onChange={(e) => {
                    const parsed = parseFiniteNumber(e.target.value);
                    if (parsed === null) return;
                    updateOverlaySafe(
                      {
                        ...selectedOverlay,
                        duration: Math.max(0.3, parsed),
                      },
                      { coalesceKey: `overlay:${selectedOverlay.id}:duration` }
                    );
                  }}
                />
              </div>
            </div>
          </section>

          {/* E. Collapsible Animation section for plain text */}
          {!isCustomCanvas && !isPrivacyBlur && (
            <section className="inspector-section">
              <button
                type="button"
                className="inspector-collapse-toggle"
                aria-expanded={animOpen}
                onClick={() => setAnimOpen((v) => !v)}
              >
                {animOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>Animation</span>
                <span className="inspector-collapse-meta">
                  {(selectedOverlay.animation ?? "fade").replace("_", " ")}
                </span>
              </button>
              {animOpen && (
                <div className="inspector-fields" style={{ marginTop: 8 }}>
                  <StudioSelect
                    ariaLabel="Overlay animation"
                    value={selectedOverlay.animation ?? "fade"}
                    options={OVERLAY_ANIMATION_OPTIONS}
                    disabled={isLocked}
                    onChange={(v) => {
                      const match = OVERLAY_ANIMATION_OPTIONS.find((opt) => opt.value === v);
                      if (!match) return;
                      updateOverlaySafe({
                        ...selectedOverlay,
                        animation: match.value,
                      });
                    }}
                  />
                </div>
              )}
            </section>
          )}

          {/* F. AI Refine shortcut & optional code preview for custom_canvas */}
          <section className="inspector-section">
            <button
              type="button"
              className="btn btn-sm inspector-ai-btn"
              onClick={() =>
                onAskAgent(
                  `Refine overlay @${selectedOverlay.id} ("${(selectedOverlay.text || headerTitle).slice(0, 40)}"): `
                )
              }
              data-testid="inspector-ask-agent-btn"
            >
              <Sparkles size={12} />
              <span>Ask Agent to Refine…</span>
            </button>

            {templateId && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: "100%", justifyContent: "center", marginTop: 6 }}
                disabled={isLocked}
                onClick={() =>
                  updateOverlaySafe({
                    ...selectedOverlay,
                    template_id: null,
                    template_props: null,
                  })
                }
              >
                <Code2 size={12} />
                <span>Convert to Custom Code</span>
              </button>
            )}

            {isCustomCanvas && selectedOverlay.render_code && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="inspector-collapse-toggle"
                  aria-expanded={codeOpen}
                  onClick={() => setCodeOpen((v) => !v)}
                >
                  {codeOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>Render Code</span>
                  <span className="inspector-collapse-meta">
                    {selectedOverlay.render_code.split("\n").length} lines
                  </span>
                </button>
                {codeOpen && (
                  <pre className="inspector-code-preview">{selectedOverlay.render_code}</pre>
                )}
              </div>
            )}
          </section>
        </div>
      </aside>
    );
  }

  // ── 2. Video Clip Inspector ─────────────────────────────────────────────────
  if (selectedClip) {
    const clipAsset = assetMap.get(selectedClip.asset_id);
    const clipColor = selectedClip.color ?? {
      brightness: 0,
      contrast: 1,
      saturation: 1,
    };
    const speedSelect = resolveClipSpeedSelectState(selectedClip);
    const transitionSelect = resolveClipTransitionSelectState(selectedClip.transition_in);

    const updateClipSafe = (clip: VideoClip, opts?: InspectorUpdateOptions) => {
      if (isLocked) return;
      onUpdateClip(clip, opts);
    };

    const clipDurId = `${idPrefix}-clip-duration`;
    const clipOpacityId = `${idPrefix}-clip-opacity`;
    const clipVolId = `${idPrefix}-clip-volume`;

    return (
      <aside className="inspector-panel" data-testid="studio-inspector-panel">
        <div className="inspector-header">
          <div className="inspector-header-title">
            <Film size={13} />
            <span>{selectedClip.label || clipAsset?.filename || "Video Clip"}</span>
            {isLocked && (
              <span className="inspector-locked-pill" data-testid="inspector-locked-pill">
                <Lock size={10} />
                {lockedTrackKey ?? `V${selectedClip.track}`}
              </span>
            )}
          </div>
          <div className="inspector-header-actions">
            <button
              type="button"
              className="icon-btn danger"
              title={isLocked ? `Track ${lockedTrackKey ?? `V${selectedClip.track}`} locked` : "Delete clip"}
              aria-label="Delete clip"
              disabled={isLocked}
              onClick={() => {
                if (!isLocked) onDeleteClip(selectedClip.id);
              }}
            >
              <Trash2 size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Deselect"
              aria-label="Deselect clip"
              onClick={onClearSelection}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className="inspector-scroll">
          {isLocked && <LockedBanner trackKey={lockedTrackKey ?? `V${selectedClip.track}`} />}

          <section className="inspector-section">
            <div className="inspector-section-title">Timing &amp; Motion</div>
            <div className="inspector-fields">
              <div className="inspector-grid-2">
                <div className="inspector-field">
                  <span className="inspector-label">Start (s)</span>
                  <div className="inspector-static-val mono">
                    {selectedClip.timeline_start.toFixed(2)}s
                  </div>
                </div>
                <div className="inspector-field">
                  <label className="inspector-label" htmlFor={clipDurId}>
                    Duration (s)
                  </label>
                  <input
                    id={clipDurId}
                    type="number"
                    className="inspector-input mono"
                    aria-label="Clip duration in seconds"
                    min={selectedClip.track === 1 ? 0.5 : 0.3}
                    step={0.1}
                    disabled={isLocked}
                    value={Number(selectedClip.duration.toFixed(2))}
                    onChange={(e) => {
                      const parsed = parseFiniteNumber(e.target.value);
                      if (parsed === null) return;
                      updateClipSafe(
                        {
                          ...selectedClip,
                          duration: Math.max(selectedClip.track === 1 ? 0.5 : 0.3, parsed),
                        },
                        { coalesceKey: `clip:${selectedClip.id}:duration` }
                      );
                    }}
                  />
                </div>
              </div>

              <div className="inspector-field">
                <span className="inspector-label">Speed / Ramp</span>
                <StudioSelect
                  ariaLabel="Clip speed"
                  value={speedSelect.value}
                  options={speedSelect.options}
                  disabled={isLocked}
                  onChange={(v) => {
                    const opt = speedSelect.options.find((o) => o.value === v);
                    if (!opt) return;
                    if (opt.kind === "ramp") {
                      const nextRamp = buildSpeedRampSpec(opt.preset, selectedClip.duration);
                      if (!nextRamp) return;
                      updateClipSafe({
                        ...selectedClip,
                        speed: 1,
                        speed_ramp: nextRamp,
                      });
                    } else {
                      updateClipSafe({
                        ...selectedClip,
                        speed: opt.speed,
                        speed_ramp: null,
                      });
                    }
                  }}
                />
              </div>

              <div className="inspector-field">
                <span className="inspector-label">Transition In</span>
                <StudioSelect
                  ariaLabel="Transition in"
                  value={transitionSelect.value}
                  options={transitionSelect.options}
                  disabled={isLocked}
                  onChange={(v) => {
                    const match = INSPECTOR_TRANSITION_OPTIONS.find((opt) => opt.value === v);
                    if (!match) return;
                    updateClipSafe({
                      ...selectedClip,
                      ...computeClipTransitionPatch(selectedClip, match.value),
                    });
                  }}
                />
              </div>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-section-title">Transform &amp; Video</div>
            <div className="inspector-fields">
              <div className="inspector-field">
                <div className="inspector-row-between">
                  <label className="inspector-label" htmlFor={clipOpacityId}>
                    Opacity
                  </label>
                  <span className="inspector-value-mono">
                    {Math.round((selectedClip.opacity ?? 1) * 100)}%
                  </span>
                </div>
                <input
                  id={clipOpacityId}
                  type="range"
                  className="inspector-slider"
                  aria-label="Clip opacity"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={isLocked}
                  value={selectedClip.opacity ?? 1}
                  onChange={(e) => {
                    const parsed = parseFiniteNumber(e.target.value);
                    if (parsed === null) return;
                    updateClipSafe(
                      { ...selectedClip, opacity: Math.max(0, Math.min(1, parsed)) },
                      { coalesceKey: `clip:${selectedClip.id}:opacity` }
                    );
                  }}
                />
              </div>
              <div className="inspector-row-between">
                <span className="inspector-label">Flip Horizontal</span>
                <StudioSwitch
                  checked={Boolean(selectedClip.flip_h)}
                  disabled={isLocked}
                  onChange={() =>
                    updateClipSafe({ ...selectedClip, flip_h: !selectedClip.flip_h })
                  }
                  ariaLabel="Flip horizontal"
                />
              </div>
              <div className="inspector-row-between">
                <span className="inspector-label">Stabilize</span>
                <StudioSwitch
                  checked={Boolean(selectedClip.stabilize)}
                  disabled={isLocked}
                  onChange={() =>
                    updateClipSafe({ ...selectedClip, stabilize: !selectedClip.stabilize })
                  }
                  ariaLabel="Stabilize footage"
                />
              </div>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-row-between">
              <div className="inspector-section-title" style={{ marginBottom: 0 }}>
                Color &amp; Look
              </div>
              <button
                type="button"
                className="inspector-link-btn"
                disabled={isLocked}
                onClick={() =>
                  updateClipSafe({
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
                <RotateCcw size={10} /> Reset
              </button>
            </div>
            <div className="inspector-fields" style={{ marginTop: 8 }}>
              <div className="inspector-field">
                <span className="inspector-label">Film LUT</span>
                <StudioSelect
                  ariaLabel="Film LUT"
                  value={clipColor.lut_preset || "none"}
                  options={lutOptions}
                  disabled={isLocked}
                  onChange={(v) => {
                    const match = lutOptions.find((opt) => opt.value === v);
                    if (!match) return;
                    updateClipSafe({
                      ...selectedClip,
                      color: { ...clipColor, lut_preset: match.value },
                    });
                  }}
                />
              </div>
              {(
                [
                  ["Exposure", "exposure", -1, 1, 0.05, 0],
                  ["Contrast", "contrast", 0.65, 1.45, 0.05, 1],
                  ["Saturation", "saturation", 0, 1.8, 0.05, 1],
                  ["Temperature", "temperature", -1, 1, 0.05, 0],
                ] as const
              ).map(([lbl, field, minV, maxV, stepV, defV]) => {
                const val = Number(clipColor[field] ?? defV);
                const sliderId = `${idPrefix}-clip-color-${field}`;
                return (
                  <div className="inspector-field" key={field}>
                    <div className="inspector-row-between">
                      <label className="inspector-label" htmlFor={sliderId}>
                        {lbl}
                      </label>
                      <span className="inspector-value-mono">{val.toFixed(2)}</span>
                    </div>
                    <input
                      id={sliderId}
                      type="range"
                      className="inspector-slider"
                      aria-label={lbl}
                      min={minV}
                      max={maxV}
                      step={stepV}
                      disabled={isLocked}
                      value={val}
                      onChange={(e) => {
                        const parsed = parseFiniteNumber(e.target.value);
                        if (parsed === null) return;
                        updateClipSafe(
                          {
                            ...selectedClip,
                            color: {
                              ...clipColor,
                              [field]: Math.max(minV, Math.min(maxV, parsed)),
                            },
                          },
                          { coalesceKey: `clip:${selectedClip.id}:color:${field}` }
                        );
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </section>

          {clipAsset?.has_audio && (
            <section className="inspector-section">
              <div className="inspector-section-title">Clip Audio</div>
              <div className="inspector-fields">
                <div className="inspector-field">
                  <div className="inspector-row-between">
                    <label className="inspector-label" htmlFor={clipVolId}>
                      Volume
                    </label>
                    <span className="inspector-value-mono">
                      {Math.round((selectedClip.volume ?? 1) * 100)}%
                    </span>
                  </div>
                  <input
                    id={clipVolId}
                    type="range"
                    className="inspector-slider"
                    aria-label="Clip audio volume"
                    min={0}
                    max={1.5}
                    step={0.05}
                    disabled={isLocked}
                    value={selectedClip.volume ?? 1}
                    onChange={(e) => {
                      const parsed = parseFiniteNumber(e.target.value);
                      if (parsed === null) return;
                      updateClipSafe(
                        { ...selectedClip, volume: Math.max(0, Math.min(1.5, parsed)) },
                        { coalesceKey: `clip:${selectedClip.id}:volume` }
                      );
                    }}
                  />
                </div>
                {onDetachAudio && selectedClip.volume > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ width: "100%", justifyContent: "center" }}
                    disabled={isLocked}
                    onClick={() => {
                      if (!isLocked) onDetachAudio(selectedClip.id);
                    }}
                  >
                    <Scissors size={12} />
                    <span>Detach Audio (⌥⌘B)</span>
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </aside>
    );
  }

  // ── 3. Audio Clip Inspector ─────────────────────────────────────────────────
  if (selectedAudio) {
    const auAsset = assetMap.get(selectedAudio.asset_id);
    const trackLabel = formatAudioTrackLabel(selectedAudio.track);
    const maxFade = Math.min(8, Math.max(0, Number.isFinite(selectedAudio.duration) ? selectedAudio.duration : 0));

    const updateAudioSafe = (au: AudioClip, opts?: InspectorUpdateOptions) => {
      if (isLocked) return;
      onUpdateAudio(au, opts);
    };

    const audioVolId = `${idPrefix}-audio-volume`;
    const audioFadeInId = `${idPrefix}-audio-fade-in`;
    const audioFadeOutId = `${idPrefix}-audio-fade-out`;

    return (
      <aside className="inspector-panel" data-testid="studio-inspector-panel">
        <div className="inspector-header">
          <div className="inspector-header-title">
            <Volume2 size={13} />
            <span>{trackLabel}</span>
            <span className="inspector-id-chip">
              {(auAsset?.filename || selectedAudio.asset_id).slice(0, 16)}
            </span>
            {isLocked && (
              <span className="inspector-locked-pill" data-testid="inspector-locked-pill">
                <Lock size={10} />
                {lockedTrackKey ?? `A${selectedAudio.track}`}
              </span>
            )}
          </div>
          <div className="inspector-header-actions">
            <button
              type="button"
              className="icon-btn danger"
              title={isLocked ? `Track ${lockedTrackKey ?? `A${selectedAudio.track}`} locked` : "Remove audio clip"}
              aria-label="Remove audio clip"
              disabled={isLocked}
              onClick={() => {
                if (!isLocked) onDeleteAudio(selectedAudio.id);
              }}
            >
              <Trash2 size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Deselect"
              aria-label="Deselect audio"
              onClick={onClearSelection}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className="inspector-scroll">
          {isLocked && <LockedBanner trackKey={lockedTrackKey ?? `A${selectedAudio.track}`} />}

          <section className="inspector-section">
            <div className="inspector-section-title">Mix &amp; Fades</div>
            <div className="inspector-fields">
              <div className="inspector-field">
                <div className="inspector-row-between">
                  <label className="inspector-label" htmlFor={audioVolId}>
                    Volume
                  </label>
                  <span className="inspector-value-mono">
                    {Math.round(selectedAudio.volume * 100)}%
                  </span>
                </div>
                <input
                  id={audioVolId}
                  type="range"
                  className="inspector-slider"
                  aria-label="Audio volume"
                  min={0}
                  max={1.5}
                  step={0.05}
                  disabled={isLocked}
                  value={selectedAudio.volume}
                  onChange={(e) => {
                    const parsed = parseFiniteNumber(e.target.value);
                    if (parsed === null) return;
                    updateAudioSafe(
                      { ...selectedAudio, volume: Math.max(0, Math.min(1.5, parsed)) },
                      { coalesceKey: `audio:${selectedAudio.id}:volume` }
                    );
                  }}
                />
              </div>

              <div className="inspector-grid-2">
                <div className="inspector-field">
                  <label className="inspector-label" htmlFor={audioFadeInId}>
                    Fade In (s)
                  </label>
                  <input
                    id={audioFadeInId}
                    type="number"
                    className="inspector-input mono"
                    aria-label="Fade in duration in seconds"
                    min={0}
                    max={Number(maxFade.toFixed(2))}
                    step={0.1}
                    disabled={isLocked}
                    value={Number(selectedAudio.fade_in.toFixed(1))}
                    onChange={(e) => {
                      const parsed = parseFiniteNumber(e.target.value);
                      if (parsed === null) return;
                      updateAudioSafe(
                        {
                          ...selectedAudio,
                          fade_in: clampAudioFade(parsed, selectedAudio.duration),
                        },
                        { coalesceKey: `audio:${selectedAudio.id}:fade_in` }
                      );
                    }}
                  />
                </div>
                <div className="inspector-field">
                  <label className="inspector-label" htmlFor={audioFadeOutId}>
                    Fade Out (s)
                  </label>
                  <input
                    id={audioFadeOutId}
                    type="number"
                    className="inspector-input mono"
                    aria-label="Fade out duration in seconds"
                    min={0}
                    max={Number(maxFade.toFixed(2))}
                    step={0.1}
                    disabled={isLocked}
                    value={Number(selectedAudio.fade_out.toFixed(1))}
                    onChange={(e) => {
                      const parsed = parseFiniteNumber(e.target.value);
                      if (parsed === null) return;
                      updateAudioSafe(
                        {
                          ...selectedAudio,
                          fade_out: clampAudioFade(parsed, selectedAudio.duration),
                        },
                        { coalesceKey: `audio:${selectedAudio.id}:fade_out` }
                      );
                    }}
                  />
                </div>
              </div>

              {selectedAudio.track === 2 && (
                <div className="inspector-row-between">
                  <span className="inspector-label">Lower for Voice</span>
                  <StudioSwitch
                    checked={Boolean(selectedAudio.duck_under_speech)}
                    disabled={isLocked}
                    onChange={() =>
                      updateAudioSafe({
                        ...selectedAudio,
                        duck_under_speech: !selectedAudio.duck_under_speech,
                      })
                    }
                    ariaLabel="Lower music under voice"
                  />
                </div>
              )}
            </div>
          </section>
        </div>
      </aside>
    );
  }

  // ── 4. Clean Empty State ────────────────────────────────────────────────────
  return (
    <aside className="inspector-panel inspector-empty" data-testid="studio-inspector-panel">
      <div className="inspector-empty-body">
        <SlidersHorizontal size={22} className="inspector-empty-icon" />
        <div className="inspector-empty-title">Nothing selected</div>
        <div className="inspector-empty-sub">
          Click any text, AI graphic, video clip, or audio track to inspect and adjust its properties.
        </div>
      </div>
    </aside>
  );
});
