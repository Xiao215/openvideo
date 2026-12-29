import {
  auditAudioMix,
  auditCustomCanvasCode,
  hasDetectedSpeech,
  isSourcedBrollAsset,
} from "../critic";
import {
  assetById,
  repackV1Timeline,
  timelineDuration,
} from "../diffUtils";
import type {
  BlendMode,
  ChromaKeySpec,
  ClipCrop,
  ClipLayout,
  ClipMask,
  EasingKind,
  KeyframePoint,
  LintReport,
  LutPreset,
  MaskShape,
  MediaAsset,
  MotionSpec,
  OverlayAnimation,
  OverlayKind,
  PrivacyBlurStyle,
  PrivacyTrackPoint,
  Timeline,
  TransitionKind,
  VideoClip,
} from "../types";

export function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function isTrackLocked(tl: Timeline, kind: "V" | "A", trackNum: number): boolean {
  return Boolean(tl.track_states?.[`${kind}${trackNum}`]?.locked);
}

export function sanitizeEasing(e: unknown, fallback: EasingKind = "ease_in_out"): EasingKind {
  if (
    e === "linear" ||
    e === "ease_in_out" ||
    e === "ease_out" ||
    e === "ease_in" ||
    e === "expo_out" ||
    e === "back_out" ||
    e === "hold"
  ) {
    return e;
  }
  return fallback;
}

export function sanitizeTransition(t: unknown): TransitionKind {
  if (
    t === "crossfade" ||
    t === "dip_black" ||
    t === "slide_left" ||
    t === "slide_right" ||
    t === "slide_up" ||
    t === "slide_down" ||
    t === "wipe_right" ||
    t === "zoom_in" ||
    t === "flash_white" ||
    t === "circle_open" ||
    t === "radial" ||
    t === "pixelize" ||
    t === "blur_dissolve" ||
    t === "whip_pan"
  ) {
    return t;
  }
  return "cut";
}

export function sanitizeLayout(l: unknown): ClipLayout {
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

export function sanitizeOverlayKind(k: unknown): OverlayKind {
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
    k === "custom_canvas" ||
    k === "privacy_blur"
  ) {
    return k;
  }
  if (k === "custom" || k === "canvas") return "custom_canvas";
  if (k === "privacy" || k === "redact" || k === "blur_box") return "privacy_blur";
  return "title";
}

export function sanitizePrivacyStyle(raw: unknown): PrivacyBlurStyle {
  if (raw === "gaussian" || raw === "solid" || raw === "pixelate") return raw;
  if (raw === "blur") return "gaussian";
  if (raw === "mosaic" || raw === "pixel") return "pixelate";
  if (raw === "black" || raw === "box" || raw === "mask") return "solid";
  return "pixelate";
}

export function sanitizeBlurStrength(raw: unknown, fallback = 0.65): number {
  const n = coerceFiniteNum(raw);
  if (n === undefined) return fallback;
  const normalized = n > 1 && n <= 100 ? n / 100 : n;
  return round2(clamp(normalized, 0.1, 1.0));
}

export function sanitizePrivacyTrackList(
  raw: unknown,
  maxDurationSec?: number
): PrivacyTrackPoint[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts: PrivacyTrackPoint[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const t = coerceFiniteNum(o.time_sec ?? o.t);
    const x = coerceFiniteNum(o.x);
    const y = coerceFiniteNum(o.y);
    if (t === undefined || x === undefined || y === undefined) continue;
    const bw = coerceFiniteNum(o.box_width ?? o.w);
    const bh = coerceFiniteNum(o.box_height ?? o.h);
    const clampedT =
      maxDurationSec !== undefined && Number.isFinite(maxDurationSec) && maxDurationSec > 0
        ? clamp(t, 0, maxDurationSec)
        : Math.max(0, t);
    pts.push({
      time_sec: Math.round(clampedT * 1000) / 1000,
      x: Math.round(clamp(x, 0, 1) * 10000) / 10000,
      y: Math.round(clamp(y, 0, 1) * 10000) / 10000,
      ...(bw !== undefined && bw > 0
        ? { box_width: Math.round(clamp(bw, 0.02, 1) * 10000) / 10000 }
        : {}),
      ...(bh !== undefined && bh > 0
        ? { box_height: Math.round(clamp(bh, 0.02, 1) * 10000) / 10000 }
        : {}),
    });
  }
  pts.sort((a, b) => a.time_sec - b.time_sec);
  return pts;
}

export function sanitizeOverlayAnimation(a: unknown): OverlayAnimation {
  if (a === "slide_up" || a === "pop" || a === "typewriter") return a;
  return "fade";
}

export function sanitizeLutPreset(l: unknown): LutPreset {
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

export function sanitizeBlendMode(b: unknown): BlendMode {
  if (b === "screen" || b === "multiply" || b === "overlay" || b === "lighten") return b;
  return "normal";
}

export function sanitizeMaskShape(m: unknown): MaskShape {
  if (m === "rounded_rect" || m === "circle" || m === "split_feather") return m;
  return "none";
}

export function coerceFiniteNum(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim().length > 0) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function coerceBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const low = v.trim().toLowerCase();
    if (low === "true" || low === "1" || low === "yes") return true;
    if (low === "false" || low === "0" || low === "no") return false;
  }
  return undefined;
}

export function normalizeCrudOp(raw: unknown): string {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "delete" || s === "del" || s === "drop") return "remove";
  if (s === "modify" || s === "edit" || s === "patch" || s === "trim" || s === "set") return "update";
  if (s === "insert" || s === "create" || s === "append") return "add";
  return s;
}

export function sanitizeKeyframeList(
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
    const easing: EasingKind = sanitizeEasing(o.easing, "ease_in_out");
    pts.push({
      time_sec: Math.max(0, round2(t)),
      value: clamp(Math.round(v * 1000) / 1000, minVal, maxVal),
      easing,
    });
  }
  pts.sort((a, b) => a.time_sec - b.time_sec);
  return pts;
}

export function resolveMotionInput(raw: unknown, fallback?: MotionSpec, isV2 = false): MotionSpec {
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
      easing: sanitizeEasing(m.easing, base.easing),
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
    if (c.smooth_slowmo) out.smooth_slowmo = true;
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
export function autoFixTimelineLocal(tl: Timeline, assets: MediaAsset[]): Timeline {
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
export function runLocalFallbackLinter(tl: Timeline, assets: MediaAsset[]): LintReport {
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
    if (!c.is_adjustment_layer && asset?.signals.culled) {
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

  // Validate V2+ upper-track clips for missing/culled assets (matching Rust lint_timeline parity)
  for (const c of tl.video_clips) {
    if (c.track < 2 || c.is_adjustment_layer) continue;
    if (!assetIds.has(c.asset_id)) {
      issues.push({
        code: "MISSING_ASSET",
        severity: "error",
        message: `V${c.track} clip ${c.id} references missing asset ${c.asset_id}.`,
        time: c.timeline_start,
        clip_id: c.id,
        auto_fixable: false,
      });
    } else {
      const asset = assetById(assets, c.asset_id);
      if (asset?.signals.culled) {
        issues.push({
          code: "CULLED_ASSET_USED",
          severity: "warning",
          message: `V${c.track} clip ${c.id} uses a culled low-quality asset (${c.asset_id}).`,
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


export function nextUniqueId(existing: Set<string>, prefix: string): string {
  let seq = existing.size + 1;
  let candidate = `${prefix}${String(seq).padStart(2, "0")}`;
  while (existing.has(candidate)) {
    seq += 1;
    candidate = `${prefix}${String(seq).padStart(2, "0")}`;
  }
  existing.add(candidate);
  return candidate;
}

export function buildClipFromInput(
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

  const rawTrack = coerceFiniteNum(raw.track);
  const track =
    rawTrack !== undefined
      ? clamp(Math.round(rawTrack), 1, 8)
      : existing?.track ?? (isAdjustment ? 3 : 1);
  const isUpper = track >= 2;
  const rawStart = coerceFiniteNum(raw.timeline_start);
  const timelineStart = Math.max(
    0,
    round2(rawStart ?? existing?.timeline_start ?? 0)
  );
  const rawDur = coerceFiniteNum(raw.duration);
  const duration = clamp(
    round2(rawDur ?? existing?.duration ?? 3.0),
    0.5,
    60
  );
  const transKind =
    raw.transition_in !== undefined
      ? sanitizeTransition(raw.transition_in)
      : existing?.transition_in ?? "cut";
  const rawTransSec = coerceFiniteNum(raw.transition_sec);
  const transSec =
    rawTransSec !== undefined
      ? clamp(rawTransSec, 0, 1.0)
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
          top: clamp(coerceFiniteNum((raw.crop as Partial<ClipCrop>).top) ?? 0, 0, 0.45),
          right: clamp(coerceFiniteNum((raw.crop as Partial<ClipCrop>).right) ?? 0, 0, 0.45),
          bottom: clamp(coerceFiniteNum((raw.crop as Partial<ClipCrop>).bottom) ?? 0, 0, 0.45),
          left: clamp(coerceFiniteNum((raw.crop as Partial<ClipCrop>).left) ?? 0, 0, 0.45),
        } satisfies ClipCrop)
      : existing?.crop;

  const rawMaskRadius =
    raw.mask && typeof raw.mask === "object"
      ? coerceFiniteNum((raw.mask as Partial<ClipMask>).radius)
      : undefined;
  const rawMaskFeather =
    raw.mask && typeof raw.mask === "object"
      ? coerceFiniteNum((raw.mask as Partial<ClipMask>).feather)
      : undefined;
  const maskObj =
    raw.mask && typeof raw.mask === "object"
      ? ({
          shape: sanitizeMaskShape((raw.mask as Partial<ClipMask>).shape),
          radius:
            rawMaskRadius !== undefined
              ? clamp(rawMaskRadius, 0, 200)
              : existing?.mask?.radius,
          feather:
            rawMaskFeather !== undefined
              ? clamp(rawMaskFeather, 0, 1)
              : existing?.mask?.feather,
        } satisfies ClipMask)
      : existing?.mask;

  const chromaObj =
    raw.chroma_key && typeof raw.chroma_key === "object"
      ? ({
          enabled:
            coerceBool((raw.chroma_key as Partial<ChromaKeySpec>).enabled) ??
            existing?.chroma_key?.enabled ??
            false,
          color_hex:
            typeof (raw.chroma_key as Partial<ChromaKeySpec>).color_hex === "string"
              ? (raw.chroma_key as Partial<ChromaKeySpec>).color_hex!
              : existing?.chroma_key?.color_hex ?? "#00b140",
          similarity: clamp(
            coerceFiniteNum((raw.chroma_key as Partial<ChromaKeySpec>).similarity) ??
              existing?.chroma_key?.similarity ??
              0.22,
            0.02,
            0.6
          ),
          blend: clamp(
            coerceFiniteNum((raw.chroma_key as Partial<ChromaKeySpec>).blend) ??
              existing?.chroma_key?.blend ??
              0.08,
            0,
            0.4
          ),
        } satisfies ChromaKeySpec)
      : existing?.chroma_key;

  const defaultVolume = (): number => {
    if (existing) return clamp(existing.volume, 0, 1.5);
    const asset = assets && assetId ? assetById(assets, assetId) : undefined;
    if (asset?.kind === "video" && !hasDetectedSpeech(asset)) {
      if (isSourcedBrollAsset(asset) || hasActiveAudioTrack) return 0;
    }
    return 0.85;
  };
  const rawVol = coerceFiniteNum(raw.volume);
  const rawSpeed = coerceFiniteNum(raw.speed);
  const rawSourceIn = coerceFiniteNum(raw.source_in);
  const rawBlur = coerceFiniteNum(raw.blur);
  const rawCameraShake = coerceFiniteNum(raw.camera_shake);
  const rawRgbGlitch = coerceFiniteNum(raw.rgb_glitch);
  const rawJCut = coerceFiniteNum(raw.j_cut_sec);
  const rawOpacity = coerceFiniteNum(raw.opacity);
  const rawRotation = coerceFiniteNum(raw.rotation_deg);

  return {
    id,
    asset_id: assetId!,
    track,
    timeline_start: timelineStart,
    duration,
    source_in: Math.max(0, round2(rawSourceIn ?? existing?.source_in ?? 0)),
    motion:
      raw.motion !== undefined
        ? resolveMotionInput(raw.motion, existing?.motion, isUpper)
        : existing?.motion ?? resolveMotionInput(undefined, undefined, isUpper),
    transition_in: transKind,
    transition_sec: transSec,
    color: {
      brightness: clamp(coerceFiniteNum(colorObj.brightness) ?? baseColor.brightness, -0.35, 0.35),
      contrast: clamp(coerceFiniteNum(colorObj.contrast) ?? baseColor.contrast, 0.65, 1.45),
      saturation: clamp(coerceFiniteNum(colorObj.saturation) ?? baseColor.saturation, 0.0, 1.8),
      temperature: clamp(coerceFiniteNum(colorObj.temperature) ?? baseColor.temperature ?? 0, -1, 1),
      tint: clamp(coerceFiniteNum(colorObj.tint) ?? baseColor.tint ?? 0, -1, 1),
      exposure: clamp(coerceFiniteNum(colorObj.exposure) ?? baseColor.exposure ?? 0, -1, 1),
      highlights: clamp(coerceFiniteNum(colorObj.highlights) ?? baseColor.highlights ?? 0, -1, 1),
      shadows: clamp(coerceFiniteNum(colorObj.shadows) ?? baseColor.shadows ?? 0, -1, 1),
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
    speed: clamp(rawSpeed ?? existing?.speed ?? 1, 0.25, 4.0),
    volume: rawVol !== undefined ? clamp(rawVol, 0, 1.5) : defaultVolume(),
    label: typeof raw.label === "string" ? raw.label.slice(0, 64) : existing?.label ?? assetId!,
    alternatives: Array.isArray(raw.alternatives)
      ? raw.alternatives.map(String).filter((aid) => validVisual.has(aid) && aid !== assetId)
      : existing?.alternatives ?? [],
    reverse: coerceBool(raw.reverse) ?? existing?.reverse ?? false,
    flip_h: coerceBool(raw.flip_h) ?? existing?.flip_h ?? false,
    blur: rawBlur !== undefined ? clamp(rawBlur, 0, 1) : existing?.blur ?? 0,
    freeze_frame: coerceBool(raw.freeze_frame) ?? existing?.freeze_frame ?? false,
    layout: raw.layout !== undefined ? sanitizeLayout(raw.layout) : existing?.layout ?? "full",
    camera_shake:
      rawCameraShake !== undefined
        ? clamp(rawCameraShake, 0, 1)
        : existing?.camera_shake ?? 0,
    rgb_glitch:
      rawRgbGlitch !== undefined
        ? clamp(rawRgbGlitch, 0, 1)
        : existing?.rgb_glitch ?? 0,
    light_leak: coerceBool(raw.light_leak) ?? existing?.light_leak ?? false,
    zoom_punch: coerceBool(raw.zoom_punch) ?? existing?.zoom_punch ?? false,
    j_cut_sec:
      rawJCut !== undefined
        ? clamp(round2(rawJCut), 0, 1.0)
        : existing?.j_cut_sec ?? 0,
    opacity:
      rawOpacity !== undefined
        ? clamp(round2(rawOpacity), 0, 1)
        : existing?.opacity ?? 1.0,
    rotation_deg:
      rawRotation !== undefined
        ? clamp(round2(rawRotation), -360, 360)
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
    stabilize: coerceBool(raw.stabilize) ?? existing?.stabilize ?? false,
    smooth_slowmo: coerceBool(raw.smooth_slowmo) ?? existing?.smooth_slowmo ?? false,
  };
}
