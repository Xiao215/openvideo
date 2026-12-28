import type {
  ColorGrade,
  EasingKind,
  KeyframePoint,
  LutPreset,
  SpeedRampPreset,
  SpeedRampSpec,
} from "./types";

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function applyEasing(t: number, easing: EasingKind = "ease_in_out"): number {
  const x = clamp(t, 0, 1);
  switch (easing) {
    case "linear":
      return x;
    case "ease_in":
      return x * x * x;
    case "ease_out":
      return 1 - Math.pow(1 - x, 2);
    case "expo_out":
      return x >= 0.999 ? 1 : 1 - Math.pow(2, -10 * x);
    case "back_out": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
    }
    case "hold":
      return x >= 1 ? 1 : 0;
    case "ease_in_out":
    default:
      return 0.5 - 0.5 * Math.cos(Math.PI * x);
  }
}

/**
 * Evaluate a multi-point keyframe track at clip-local time `localTimeSec`.
 * Falls back cleanly to `fallback` when the track is empty or undefined.
 */
export function evaluateKeyframeTrack(
  points: KeyframePoint[] | undefined | null,
  localTimeSec: number,
  fallback: number
): number {
  if (!points || points.length === 0) return fallback;
  if (!Number.isFinite(localTimeSec)) return fallback;
  const validPoints = points.filter(
    (p) => p && Number.isFinite(p.time_sec) && Number.isFinite(p.value)
  );
  if (validPoints.length === 0) return fallback;
  const sorted =
    validPoints.length <= 1
      ? validPoints
      : [...validPoints].sort((a, b) => a.time_sec - b.time_sec);
  const first = sorted[0]!;
  if (sorted.length === 1 || localTimeSec <= first.time_sec) {
    return first.value;
  }
  const last = sorted[sorted.length - 1]!;
  if (localTimeSec >= last.time_sec) {
    return last.value;
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (localTimeSec >= a.time_sec && localTimeSec <= b.time_sec) {
      const span = b.time_sec - a.time_sec;
      if (span <= 1e-4) return b.value;
      const rawP = (localTimeSec - a.time_sec) / span;
      const p = applyEasing(rawP, b.easing ?? a.easing ?? "ease_in_out");
      return a.value + (b.value - a.value) * p;
    }
  }
  return last.value;
}

/**
 * Insert or update a keyframe near `timeSec` (within `mergeTol` seconds) and keep sorted.
 */
export function upsertKeyframePoint(
  existing: KeyframePoint[] | undefined,
  timeSec: number,
  value: number,
  easing: EasingKind = "ease_in_out",
  mergeTol = 0.08
): KeyframePoint[] {
  const next = [...(existing ?? [])];
  if (!Number.isFinite(timeSec) || !Number.isFinite(value)) {
    return next.sort((a, b) => a.time_sec - b.time_sec);
  }
  const t = Math.max(0, round3(timeSec));
  const v = round3(value);
  const hitIdx = next.findIndex((k) => Math.abs(k.time_sec - t) <= mergeTol);
  if (hitIdx >= 0) {
    next[hitIdx] = { time_sec: t, value: v, easing };
  } else {
    next.push({ time_sec: t, value: v, easing });
  }
  next.sort((a, b) => a.time_sec - b.time_sec);
  return next;
}

export function removeKeyframeNear(
  existing: KeyframePoint[] | undefined,
  timeSec: number,
  tol = 0.12
): KeyframePoint[] {
  if (!existing || existing.length === 0) return [];
  return existing.filter((k) => Math.abs(k.time_sec - timeSec) > tol);
}

export interface LutPresetMeta {
  id: LutPreset;
  label: string;
  tagline: string;
  cssFilter: string;
  /** Subtle RGBA tint overlay for Canvas2D WYSIWYG parity */
  tintOverlay?: string;
}

export const LUT_PRESETS: Record<LutPreset, LutPresetMeta> = {
  none: {
    id: "none",
    label: "None",
    tagline: "Natural camera color",
    cssFilter: "",
  },
  kodak_2383: {
    id: "kodak_2383",
    label: "Kodak 2383",
    tagline: "Rich warm cinema print film",
    cssFilter: "contrast(1.12) saturate(1.14) sepia(0.14)",
    tintOverlay: "rgba(255, 198, 128, 0.06)",
  },
  fuji_eternal: {
    id: "fuji_eternal",
    label: "Fuji Eternal",
    tagline: "Soft emerald highlights & gentle contrast",
    cssFilter: "contrast(1.04) saturate(0.92) hue-rotate(-5deg)",
    tintOverlay: "rgba(120, 210, 190, 0.05)",
  },
  cine_teal: {
    id: "cine_teal",
    label: "Cine Teal",
    tagline: "Blockbuster teal shadows & amber skin",
    cssFilter: "contrast(1.14) saturate(1.16) hue-rotate(-8deg)",
    tintOverlay: "rgba(32, 130, 165, 0.06)",
  },
  muted_doc: {
    id: "muted_doc",
    label: "Muted Doc",
    tagline: "Restrained editorial documentary contrast",
    cssFilter: "contrast(1.06) saturate(0.76) brightness(0.98)",
  },
  pastel_film: {
    id: "pastel_film",
    label: "Pastel Film",
    tagline: "Airy lifted highlights & soft warm tones",
    cssFilter: "brightness(1.06) contrast(0.94) saturate(0.88) sepia(0.10)",
    tintOverlay: "rgba(255, 224, 210, 0.06)",
  },
  high_contrast_bw: {
    id: "high_contrast_bw",
    label: "Silver B&W",
    tagline: "Crisp monochrome with deep blacks",
    cssFilter: "grayscale(1) contrast(1.26) brightness(0.97)",
  },
};

export function colorGradeToCssFilter(
  grade?: Partial<ColorGrade> | null,
  lutPreset?: LutPreset
): string {
  const parts: string[] = [];
  const lut = lutPreset && lutPreset !== "none" ? LUT_PRESETS[lutPreset] : undefined;
  if (lut?.cssFilter) parts.push(lut.cssFilter);

  const g = grade ?? {};
  // Mirrors Rust render.rs build_color_grade_filter coefficients for preview<->export parity
  const bright = 1 + (g.brightness ?? 0) + (g.exposure ?? 0) * 0.28 + (g.shadows ?? 0) * 0.08;
  const contrast = (g.contrast ?? 1) + (g.highlights ?? 0) * 0.10;
  const sat = g.saturation ?? 1;

  if (Math.abs(bright - 1) > 0.015) parts.push(`brightness(${clamp(bright, 0.35, 2.0).toFixed(2)})`);
  if (Math.abs(contrast - 1) > 0.015) parts.push(`contrast(${clamp(contrast, 0.45, 2.0).toFixed(2)})`);
  if (Math.abs(sat - 1) > 0.015) parts.push(`saturate(${clamp(sat, 0, 2.2).toFixed(2)})`);
  return parts.join(" ");
}

/**
 * Computes a physically-aligned RGBA color-balance tint wash for Canvas2D `soft-light` compositing,
 * matching FFmpeg's `colorbalance=rm:gm:bm` for temperature/tint + LUT tint without CSS hue-rotate distortion.
 */
export function colorGradeToTintOverlay(
  grade?: Partial<ColorGrade> | null,
  lutPreset?: LutPreset
): string | null {
  const g = grade ?? {};
  const temp = clamp(g.temperature ?? 0, -1, 1);
  const tint = clamp(g.tint ?? 0, -1, 1);
  const hasTempTint = Math.abs(temp) > 0.02 || Math.abs(tint) > 0.02;
  if (hasTempTint) {
    // Positive temperature -> warm amber; negative -> cool blue. Positive tint -> magenta; negative -> green.
    const r = Math.round(clamp(128 + temp * 127 + tint * 54, 0, 255));
    const gr = Math.round(clamp(128 + temp * 24 - tint * 118, 0, 255));
    const b = Math.round(clamp(128 - temp * 127 + tint * 54, 0, 255));
    const strength = clamp(Math.max(Math.abs(temp), Math.abs(tint)) * 0.34, 0.02, 0.36);
    return `rgba(${r}, ${gr}, ${b}, ${strength.toFixed(3)})`;
  }
  const lut = lutPreset && lutPreset !== "none" ? LUT_PRESETS[lutPreset] : undefined;
  return lut?.tintOverlay ?? null;
}

export function hasNonDefaultColorGrade(grade?: Partial<ColorGrade> | null): boolean {
  if (!grade) return false;
  return (
    Math.abs(grade.brightness ?? 0) > 0.01 ||
    Math.abs((grade.contrast ?? 1) - 1) > 0.01 ||
    Math.abs((grade.saturation ?? 1) - 1) > 0.01 ||
    Math.abs(grade.temperature ?? 0) > 0.01 ||
    Math.abs(grade.tint ?? 0) > 0.01 ||
    Math.abs(grade.exposure ?? 0) > 0.01 ||
    Math.abs(grade.highlights ?? 0) > 0.01 ||
    Math.abs(grade.shadows ?? 0) > 0.01 ||
    Boolean(grade.lut_preset && grade.lut_preset !== "none") ||
    Boolean(grade.lut_path)
  );
}

/**
 * Build intuitive Phase 3 speed ramp curves for a given clip duration.
 */
export function buildSpeedRampSpec(
  preset: SpeedRampPreset,
  durationSec: number
): SpeedRampSpec | null {
  const d = Math.max(0.8, durationSec);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  switch (preset) {
    case "hero_slowmo":
      return {
        preset,
        points: [
          { time_sec: 0, value: 2.4, easing: "ease_out" },
          { time_sec: r2(d * 0.25), value: 0.45, easing: "ease_in_out" },
          { time_sec: r2(d * 0.72), value: 0.45, easing: "linear" },
          { time_sec: r2(d), value: 2.2, easing: "ease_in_out" },
        ],
      };
    case "beat_drop":
      return {
        preset,
        points: [
          { time_sec: 0, value: 2.8, easing: "ease_out" },
          { time_sec: r2(d * 0.32), value: 0.4, easing: "ease_out" },
          { time_sec: r2(d), value: 0.65, easing: "ease_in_out" },
        ],
      };
    case "fast_in":
      return {
        preset,
        points: [
          { time_sec: 0, value: 3.0, easing: "ease_out" },
          { time_sec: r2(d * 0.35), value: 1.0, easing: "ease_out" },
          { time_sec: r2(d), value: 1.0, easing: "linear" },
        ],
      };
    case "fast_out":
      return {
        preset,
        points: [
          { time_sec: 0, value: 1.0, easing: "linear" },
          { time_sec: r2(d * 0.65), value: 1.0, easing: "ease_in_out" },
          { time_sec: r2(d), value: 3.0, easing: "ease_out" },
        ],
      };
    default:
      return null;
  }
}

/**
 * Numerically integrate instantaneous speed(t) over [0, localTimeSec] to compute exact
 * source media offset in seconds for smooth PreviewCanvas speed-ramp playback & scrubbing.
 */
export function evaluateSpeedRampSourceOffset(
  ramp: SpeedRampSpec | null | undefined,
  localTimeSec: number,
  fallbackSpeed = 1.0
): number {
  const t = Number.isFinite(localTimeSec) ? Math.max(0, localTimeSec) : 0;
  const safeFallback = Number.isFinite(fallbackSpeed) ? Math.max(0, fallbackSpeed) : 1.0;
  if (!ramp || !Array.isArray(ramp.points) || ramp.points.length === 0) {
    return t * safeFallback;
  }
  const steps = Math.max(12, Math.min(64, Math.ceil(t * 16)));
  const dt = t / steps;
  let acc = 0;
  let prevV = clamp(evaluateKeyframeTrack(ramp.points, 0, safeFallback), 0.2, 4.5);
  for (let i = 1; i <= steps; i++) {
    const curT = i * dt;
    const curV = clamp(evaluateKeyframeTrack(ramp.points, curT, safeFallback), 0.2, 4.5);
    acc += ((prevV + curV) * 0.5) * dt;
    prevV = curV;
  }
  return acc;
}
