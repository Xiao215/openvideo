/**
 * Studio Motion-Design Physics, Morphing, Transitions, App-UI Choreography & Particle Text Primitives.
 *
 * Pure deterministic math + Canvas2D helpers exposed on `fx.*` inside `custom_canvas` overlays.
 * Works identically in 60fps live PreviewCanvas and headless 1080p MP4 alpha-overlay export.
 */

const CJK_SANS =
  '"Google Sans Flex Variable", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
const EDITORIAL_SERIF =
  '"Songti SC", "Noto Serif CJK SC", Georgia, "Times New Roman", serif';
const MONO_FONT =
  '"SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace';

export interface BouncePhysicsResult {
  /** Height above floor (0 = touching floor, positive = above floor). */
  y: number;
  /** Normalized height above floor in [0, 1] relative to drop height `height` (resolution-independent!). */
  yNorm: number;
  /** Vertical velocity (negative = falling, positive = rising). */
  vy: number;
  /** Horizontal squash/stretch multiplier (volume-preserving: squashX * squashY ≈ 1). */
  squashX: number;
  /** Vertical squash/stretch multiplier. */
  squashY: number;
  /** Ground contact shadow scale/opacity factor in [0.25, 1.15] (widest & darkest right at impact). */
  shadowScale: number;
  /** Number of floor impacts that have occurred up to time `t`. */
  impactCount: number;
  /** Exact timestamps (in seconds) of each floor impact — pass directly to `synthesize_sfx`! */
  impactTimes: number[];
  /** True during the brief ~75ms squash contact window right after an impact. */
  justHit: boolean;
  /** True once energy has dissipated and the object rests on the floor. */
  grounded: boolean;
}

export type StaggerFrom = "start" | "center" | "end" | "edges";
export type StaggerEase = "spring" | "out" | "inOut" | "back" | "linear";
export type KineticTypeEffect =
  | "mask_rise"
  | "spring_pop"
  | "elastic_drop"
  | "wave"
  | "tracking_snap"
  | "squash_land";

export interface StaggerOptions {
  startSec?: number;
  stepSec?: number;
  duration?: number;
  from?: StaggerFrom;
  ease?: StaggerEase;
  stiffness?: number;
  damping?: number;
}

export type KeyframeTrackEase =
  | "linear"
  | "out"
  | "in"
  | "inOut"
  | "spring"
  | "back"
  | "backIn"
  | "hold";

export type KeyframeTrackPoint =
  | [number, number]
  | [number, number, KeyframeTrackEase]
  | { t: number; v: number; ease?: KeyframeTrackEase };

export type MorphShapeKind =
  | "circle"
  | "square"
  | "triangle"
  | "cross"
  | "diamond"
  | "star"
  | "hexagon";

export interface LayoutRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r?: number;
  opacity?: number;
}

export interface LerpRectResult {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  opacity: number;
  cx: number;
  cy: number;
  scaleX: number;
  scaleY: number;
}

export interface TextBoxMetrics {
  lines: string[];
  width: number;
  height: number;
  lineHeight: number;
}

export interface MotionPhysicsPrimitives {
  /** Real damped harmonic oscillator (supports physics stiffness/damping OR perceptual Framer Motion duration/bounce). */
  spring: (
    t: number,
    opts?: {
      stiffness?: number;
      damping?: number;
      mass?: number;
      duration?: number;
      bounce?: number;
      from?: number;
      to?: number;
      velocity?: number;
      delay?: number;
    }
  ) => number;
  /** FLIP / shared-element rect interpolator (smoothly morphs x, y, w, h, radius & opacity across layout states; supports spring overshoot). */
  lerpRect: (from: LayoutRect, to: LayoutRect, progress: number) => LerpRectResult;
  /** Elevated UI surface/card with layered ambient+contact shadows, crisp border, optional specular top highlight & optional clipped content callback. */
  surface: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    opts?: {
      radius?: number;
      bg?: string;
      theme?: "light" | "dark";
      border?: string;
      highlight?: boolean;
      elevation?: 0 | 1 | 2 | 3;
      opacity?: number;
      padding?: number;
    },
    drawContent?: (inner: { x: number; y: number; w: number; h: number; pad: number }) => void
  ) => void;
  /** CJK + Latin word-aware auto-wrapping text primitive with optional measurement-only mode and masked line reveal. */
  textBox: (
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    opts?: {
      fontSize?: number;
      weight?: number;
      font?: "sans" | "serif" | "mono";
      color?: string;
      align?: CanvasTextAlign;
      lineHeight?: number;
      maxLines?: number;
      measureOnly?: boolean;
      reveal?: number;
    }
  ) => TextBoxMetrics;
  /** Gravity-drop & damped restitution bounce solver with volume-preserving squash & stretch. */
  bouncePhysics: (
    t: number,
    opts?: {
      height?: number;
      gravity?: number;
      restitution?: number;
      startSec?: number;
      maxBounces?: number;
    }
  ) => BouncePhysicsResult;
  /** Universal pivot/contact-anchored squash & stretch transform helper for any shape, glyph, or card. */
  withSquash: (
    anchorX: number,
    anchorY: number,
    squashX: number,
    squashY: number,
    drawFn: () => void
  ) => void;
  /** Universal rhythmic/spatial stagger timing helper for grids, lists, charts, and multi-element choreography. */
  stagger: (index: number, total: number, t: number, opts?: StaggerOptions) => number;
  /** Universal shutter-angle directional motion blur / ghost trail helper for any moving element. */
  motionTrail: (
    t: number,
    drawAtTime: (sampleT: number, sampleIdx: number, isMain: boolean) => void,
    opts?: {
      samples?: number;
      shutterSec?: number;
      maxAlpha?: number;
      mode?: "trail" | "centered";
    }
  ) => void;
  /** Universal per-character kinetic typography engine (CJK & Latin, kerning-aware, 6 animation modes + motion blur). */
  kineticType: (
    text: string,
    cx: number,
    cy: number,
    t: number,
    opts?: {
      fontSize?: number;
      weight?: number;
      color?: string;
      palette?: string[];
      font?: "sans" | "serif" | "mono";
      align?: CanvasTextAlign;
      tracking?: number;
      effect?: KineticTypeEffect;
      stagger?: number;
      startSec?: number;
      duration?: number;
      stiffness?: number;
      damping?: number;
      motionBlur?: number;
      maxWidth?: number;
    }
  ) => void;
  /** Universal scene camera rig (smooth zoom, pan, roll, continuous drift, and deterministic impact shake). */
  camera: (
    opts: {
      zoom?: number;
      panX?: number;
      panY?: number;
      rotateDeg?: number;
      shake?: number;
      drift?: number;
      t?: number;
    },
    drawFn: () => void
  ) => void;
  /** Multi-keyframe animation track evaluator (enter -> react -> hold/drift -> snappy exit in 1 line). */
  track: (t: number, keyframes: KeyframeTrackPoint[]) => number;
  /** Exponential impact impulse (0 before hitTime, 1 at hitTime, smooth decay to 0) for beat kicks & camera punch. */
  pulse: (t: number, hitTime: number, decaySec?: number) => number;
  /** Crisp geometric impact burst (radial accent ticks + expanding shockwave ring) triggered at hitTime. */
  burst: (
    cx: number,
    cy: number,
    t: number,
    hitTime: number,
    opts?: {
      color?: string;
      palette?: string[];
      radius?: number;
      rays?: number;
      duration?: number;
      ring?: boolean;
      lineWidth?: number;
    }
  ) => void;
  /** Theme-neutral living canvas backdrop with subtle moving depth (mesh/grid/dots/rings/minimal) & optional micro-grain. */
  ambientField: (
    t: number,
    opts?: {
      bg?: string;
      colors?: string[];
      style?: "mesh" | "grid" | "dots" | "rings" | "minimal";
      speed?: number;
      opacity?: number;
      grain?: number;
    }
  ) => void;
  /** State-isolated rectangular clip mask wrapper (ideal for razor-sharp editorial slide reveals instead of flat opacity fades). */
  maskRect: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    drawFn: () => void,
    opts?: { radius?: number }
  ) => void;
  /** State-isolated circular clip mask wrapper for iris/portal reveals and match-cut transitions. */
  maskCircle: (cx: number, cy: number, radius: number, drawFn: () => void) => void;
  /** Exact CSS/After Effects cubic-bezier easing curve solver. */
  cubicBezier: (x: number, x1: number, y1: number, x2: number, y2: number) => number;
  /** Deterministic pseudo-random number in [0, 1) for particle systems & grain (never use Math.random). */
  hash: (n: number) => number;
  /** Smooth 64-vertex polar contour morph between geometric shapes. */
  morphShape: (
    cx: number,
    cy: number,
    radius: number,
    fromShape: MorphShapeKind,
    toShape: MorphShapeKind,
    progress: number,
    opts?: { fill?: string; stroke?: string; lineWidth?: number; rotation?: number }
  ) => void;
  /** Stepped pixel/staircase color-block wipe transition (Bauhaus / Motion Study style). */
  steppedWipe: (
    progress: number,
    fillColor: string,
    opts?: { steps?: number; direction?: "lr" | "rl" | "tb" | "bt"; trailColor?: string }
  ) => void;
  /** Expanding circular portal / iris reveal wipe. */
  circleReveal: (
    cx: number,
    cy: number,
    maxRadius: number,
    progress: number,
    fillColor: string
  ) => void;
  /** Crisp macOS keyboard shortcut cap (`⌘1`, `⌘T`, `Space`, etc.). */
  keycap: (
    label: string,
    x: number,
    y: number,
    opts?: { pressed?: boolean; theme?: "light" | "dark"; size?: number }
  ) => void;
  /** Interactive macOS/App UI promo window with live-reordering list rows, status dots & search input. */
  appMockup: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    opts?: {
      title?: string;
      theme?: "light" | "dark";
      searchText?: string;
      showCursorCaret?: boolean;
      sections?: Array<{
        heading: string;
        dotColor?: string;
        count?: number;
        rightAction?: string;
        items: Array<{
          label: string;
          meta?: string;
          shortcut?: string;
          dotColor?: string;
          highlighted?: boolean;
          yOffsetPx?: number;
        }>;
      }>;
      radius?: number;
      shadow?: boolean;
    }
  ) => void;
  /** Swirling chromatic particle vortex that coalesces deterministically into crisp display typography. */
  drawParticleText: (
    text: string,
    cx: number,
    cy: number,
    progress: number,
    opts?: {
      fontSize?: number;
      color?: string;
      palette?: string[];
      swirlTurns?: number;
      spread?: number;
      dotRadius?: number;
    }
  ) => void;
}

/** Deterministic integer hash -> [0, 1). */
export function deterministicHash(n: number): number {
  let x = (Math.floor(n * 10007) | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/** Exponential impact impulse: 0 before hitTime, snaps to 1 at hitTime, decays cleanly over decaySec. */
export function solvePulse(t: number, hitTime: number, decaySec = 0.28): number {
  const dt = t - hitTime;
  if (dt < 0) return 0;
  const d = Math.max(0.02, decaySec);
  if (dt > d * 4.5) return 0;
  return Math.exp((-dt / d) * 3.2);
}

/** Multi-keyframe animation track evaluator supporting enter -> react -> exit choreography in 1 call. */
export function solveKeyframeTrack(t: number, keyframes: KeyframeTrackPoint[]): number {
  if (!Array.isArray(keyframes) || keyframes.length === 0) return 0;
  const pts = keyframes
    .map((k) =>
      Array.isArray(k)
        ? { t: Number(k[0]) || 0, v: Number(k[1]) || 0, ease: (k[2] ?? "inOut") as KeyframeTrackEase }
        : { t: Number(k?.t) || 0, v: Number(k?.v) || 0, ease: (k?.ease ?? "inOut") as KeyframeTrackEase }
    )
    .sort((a, b) => a.t - b.t);
  if (pts.length === 1 || t <= pts[0]!.t) return pts[0]!.v;
  const last = pts[pts.length - 1]!;
  if (t >= last.t) return last.v;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const span = Math.max(1e-4, b.t - a.t);
      const u = Math.max(0, Math.min(1, (t - a.t) / span));
      const ease = b.ease;
      if (ease === "hold") return a.v;
      if (ease === "linear") return a.v + (b.v - a.v) * u;
      if (ease === "out") {
        const e = 1 - Math.pow(1 - u, 3);
        return a.v + (b.v - a.v) * e;
      }
      if (ease === "in") {
        const e = u * u * u;
        return a.v + (b.v - a.v) * e;
      }
      if (ease === "back") {
        const c1 = 1.70158;
        const c3 = c1 + 1;
        const e = 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
        return a.v + (b.v - a.v) * e;
      }
      if (ease === "backIn") {
        const c1 = 1.70158;
        const c3 = c1 + 1;
        const e = c3 * u * u * u - c1 * u * u;
        return a.v + (b.v - a.v) * e;
      }
      if (ease === "spring") {
        const k = solveSpring(t - a.t, {
          stiffness: Math.max(120, Math.min(360, 140 / Math.max(0.25, span))),
          damping: 15,
          from: 0,
          to: 1,
        });
        return a.v + (b.v - a.v) * k;
      }
      // inOut (smooth quintic S-curve)
      const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      return a.v + (b.v - a.v) * e;
    }
  }
  return last.v;
}

/**
 * Closed-form damped harmonic oscillator spring solver.
 * Supports both classic physics (`stiffness`, `damping`, `mass`) AND Framer Motion / SwiftUI
 * perceptual parameters (`duration` in seconds, `bounce` in [-0.95, 0.95]).
 */
export function solveSpring(
  t: number,
  opts?: {
    stiffness?: number;
    damping?: number;
    mass?: number;
    duration?: number;
    bounce?: number;
    from?: number;
    to?: number;
    velocity?: number;
    delay?: number;
  }
): number {
  const from = opts?.from ?? 0;
  const to = opts?.to ?? 1;
  const delay = opts?.delay ?? 0;
  const localT = t - delay;
  if (localT <= 0) return from;

  const m = Math.max(0.1, opts?.mass ?? 1);
  let k: number;
  let c: number;
  const usePerceptual = opts?.duration !== undefined || opts?.bounce !== undefined;
  if (usePerceptual && opts?.stiffness === undefined && opts?.damping === undefined) {
    const dur = Math.max(0.08, opts?.duration ?? 0.6);
    const bounce = Math.max(-0.95, Math.min(0.95, opts?.bounce ?? 0.2));
    const omega0Perceptual = (2 * Math.PI) / dur;
    const zetaPerceptual = bounce >= 0 ? 1 - bounce : 1 / (1 + bounce);
    k = m * omega0Perceptual * omega0Perceptual;
    c = 2 * zetaPerceptual * omega0Perceptual * m;
  } else {
    k = Math.max(1, opts?.stiffness ?? 180);
    c = Math.max(0.1, opts?.damping ?? 18);
  }
  const v0 = opts?.velocity ?? 0;

  const x0 = from - to;
  const omega0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));

  let displacement: number;
  if (zeta < 1) {
    // Underdamped: crisp elastic overshoot & settle
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const expTerm = Math.exp(-zeta * omega0 * localT);
    const a = x0;
    const b = (v0 + zeta * omega0 * x0) / omegaD;
    displacement = expTerm * (a * Math.cos(omegaD * localT) + b * Math.sin(omegaD * localT));
  } else if (Math.abs(zeta - 1) < 1e-4) {
    // Critically damped: fastest settle without overshoot
    const expTerm = Math.exp(-omega0 * localT);
    displacement = expTerm * (x0 + (v0 + omega0 * x0) * localT);
  } else {
    // Overdamped
    const r1 = -omega0 * (zeta - Math.sqrt(zeta * zeta - 1));
    const r2 = -omega0 * (zeta + Math.sqrt(zeta * zeta - 1));
    const c1 = (v0 - r2 * x0) / (r1 - r2);
    const c2 = x0 - c1;
    displacement = c1 * Math.exp(r1 * localT) + c2 * Math.exp(r2 * localT);
  }

  return Math.abs(displacement) < 1e-4 && localT > 0.25 ? to : to + displacement;
}

/**
 * FLIP / shared-element rect interpolator (Framer Motion `layoutId` equivalent).
 * Accepts raw eased or overshooting spring progress so cards/pills morph fluidly between states.
 */
export function solveLerpRect(
  from: LayoutRect,
  to: LayoutRect,
  progress: number
): LerpRectResult {
  const p = Number.isFinite(progress) ? progress : 0;
  const x = from.x + (to.x - from.x) * p;
  const y = from.y + (to.y - from.y) * p;
  const w = Math.max(0, from.w + (to.w - from.w) * p);
  const h = Math.max(0, from.h + (to.h - from.h) * p);
  const r0 = from.r ?? 0;
  const r1 = to.r ?? r0;
  const r = Math.max(0, r0 + (r1 - r0) * p);
  const op0 = from.opacity ?? 1;
  const op1 = to.opacity ?? 1;
  const opacity = Math.max(0, Math.min(1, op0 + (op1 - op0) * p));
  return {
    x,
    y,
    w,
    h,
    r,
    opacity,
    cx: x + w / 2,
    cy: y + h / 2,
    scaleX: from.w > 0 ? w / from.w : 1,
    scaleY: from.h > 0 ? h / from.h : 1,
  };
}

const CJK_CHAR_RE = /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;

/**
 * Pure CJK + Latin word-aware line wrapper.
 * Wraps Latin text cleanly on whitespace (splitting long words only if a single word exceeds maxWidth),
 * wraps CJK text character-by-character, preserves explicit newlines, and supports maxLines ellipsis.
 */
export function wrapCjkLatinLines(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number,
  maxLines?: number
): string[] {
  const safeText = typeof text === "string" ? text : text == null ? "" : String(text);
  if (!safeText) return [];
  const limitW = Math.max(16, maxWidth);
  const paragraphs = safeText.split(/\r?\n/);
  const out: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      out.push("");
      continue;
    }
    // Tokenize into CJK individual chars, whitespace runs, and non-whitespace Latin runs
    const tokens: string[] = [];
    let buf = "";
    const flushBuf = () => {
      if (buf) {
        tokens.push(buf);
        buf = "";
      }
    };
    for (const ch of Array.from(para)) {
      if (/\s/.test(ch)) {
        flushBuf();
        tokens.push(" ");
      } else if (CJK_CHAR_RE.test(ch)) {
        flushBuf();
        tokens.push(ch);
      } else {
        buf += ch;
      }
    }
    flushBuf();

    let line = "";
    for (const tok of tokens) {
      if (tok === " " && line.length === 0) continue;
      const candidate = line + tok;
      if (measureWidth(candidate) <= limitW) {
        line = candidate;
      } else if (line.length > 0) {
        out.push(line.trimEnd());
        if (tok === " ") {
          line = "";
        } else if (measureWidth(tok) <= limitW) {
          line = tok;
        } else {
          // Single token wider than maxWidth: break by character
          let chunk = "";
          for (const ch of Array.from(tok)) {
            if (chunk && measureWidth(chunk + ch) > limitW) {
              out.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          line = chunk;
        }
      } else {
        // Empty line, single token exceeds limitW: break by character
        let chunk = "";
        for (const ch of Array.from(tok)) {
          if (chunk && measureWidth(chunk + ch) > limitW) {
            out.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        line = chunk;
      }
    }
    if (line.length > 0) out.push(line.trimEnd());
  }

  if (maxLines && maxLines > 0 && out.length > maxLines) {
    const truncated = out.slice(0, maxLines);
    let last = truncated[maxLines - 1] ?? "";
    const ell = "…";
    while (last.length > 0 && measureWidth(last + ell) > limitW) {
      last = Array.from(last).slice(0, -1).join("").trimEnd();
    }
    truncated[maxLines - 1] = last + ell;
    return truncated;
  }
  return out;
}

/**
 * Exact gravity drop + damped restitution bounces with:
 * - Distinct elastic contact compression dwell (no upward launch teleport!)
 * - C¹ continuous volume-preserving squash & stretch (squashX * squashY === 1)
 * - Exact Newtonian parabolic arcs with zero-stretch apex hang-time
 * - Damped harmonic settle micro-wobble at rest
 * - Exact impact timestamps aligned to each floor contact
 */
export function solveBouncePhysics(
  t: number,
  opts?: {
    height?: number;
    gravity?: number;
    restitution?: number;
    startSec?: number;
    maxBounces?: number;
  }
): BouncePhysicsResult {
  const H = Math.max(1, opts?.height ?? 320);
  const g = Math.max(10, opts?.gravity ?? 1600);
  const e = Math.max(0.1, Math.min(0.95, opts?.restitution ?? 0.62));
  const startSec = opts?.startSec ?? 0;
  const maxBounces = Math.max(1, Math.min(12, Math.round(opts?.maxBounces ?? 6)));

  const t0 = Math.sqrt((2 * H) / g); // initial drop duration
  const vImpact0 = g * t0;

  // Precompute all bounce phases: (impact -> elastic contact dwell -> ballistic hop)
  interface BouncePhase {
    impactTime: number;
    contactDur: number;
    hopDur: number;
    vIn: number;
    vOut: number;
    energy: number;
  }

  const phases: BouncePhase[] = [];
  const impactTimes: number[] = [];
  let cursor = t0;
  let vIn = vImpact0;
  for (let b = 0; b < maxBounces; b++) {
    const vOut = vIn * e;
    const hopDur = (2 * vOut) / g;
    const energy = Math.min(1, vIn / Math.max(1, vImpact0));
    // Crisp 2–4 frame elastic contact compression (scales naturally with impact energy)
    const contactDur = Math.max(0.022, Math.min(0.062, 0.024 + 0.036 * energy));
    impactTimes.push(Math.round((startSec + cursor) * 1000) / 1000);
    phases.push({
      impactTime: cursor,
      contactDur,
      hopDur,
      vIn,
      vOut,
      energy,
    });
    if (hopDur < 0.045) break;
    cursor += contactDur + hopDur;
    vIn = vOut;
  }

  const calcAirStretch = (vyAbs: number): number => {
    const speedRatio = Math.min(1, vyAbs / Math.max(1, vImpact0));
    return 1 + 0.22 * speedRatio * speedRatio;
  };

  const smoothHermite = (u: number): number => {
    const c = Math.max(0, Math.min(1, u));
    return c * c * (3 - 2 * c);
  };

  const localT = t - startSec;
  if (localT <= 0) {
    return {
      y: H,
      yNorm: 1,
      vy: 0,
      squashX: 1,
      squashY: 1,
      shadowScale: 0.3,
      impactCount: 0,
      impactTimes,
      justHit: false,
      grounded: false,
    };
  }

  // Phase 0: initial free-fall drop before impact 0
  if (localT < t0) {
    const y = Math.max(0, H - 0.5 * g * localT * localT);
    const yNorm = y / H;
    const vy = -g * localT;
    const stretch = calcAirStretch(Math.abs(vy));
    return {
      y,
      yNorm,
      vy,
      squashX: 1 / stretch,
      squashY: stretch,
      shadowScale: 0.3 + 0.7 * Math.pow(Math.max(0, 1 - yNorm), 0.8),
      impactCount: 0,
      impactTimes,
      justHit: false,
      grounded: false,
    };
  }

  // Walk elastic contact + ballistic air phases
  for (let i = 0; i < phases.length; i++) {
    const ph = phases[i]!;
    const contactEnd = ph.impactTime + ph.contactDur;
    const hopEnd = contactEnd + ph.hopDur;
    const isFinalBounce = i === phases.length - 1 && ph.hopDur < 0.045;

    // 1. Elastic contact dwell (y strictly pinned to 0; smooth C¹ stretchIn -> squash -> stretchOut)
    if (localT < contactEnd) {
      const u = (localT - ph.impactTime) / Math.max(1e-4, ph.contactDur);
      const stretchIn = calcAirStretch(ph.vIn);
      const stretchOut = isFinalBounce ? 1 : calcAirStretch(ph.vOut);
      // Peak compression occurs slightly before midpoint (uPeak = 0.44) for snappy impact weight
      const uPeak = 0.44;
      const maxSquish = 0.36 * (0.28 + 0.72 * ph.energy);
      const peakSy = 1 / (1 + maxSquish);

      let sy: number;
      if (u <= uPeak) {
        const w = smoothHermite(u / uPeak);
        sy = stretchIn + (peakSy - stretchIn) * w;
      } else {
        const w = smoothHermite((u - uPeak) / (1 - uPeak));
        sy = peakSy + (stretchOut - peakSy) * w;
      }
      const sx = 1 / Math.max(0.45, sy);
      const compressFrac = Math.max(0, (1 - sy) / Math.max(1e-4, 1 - peakSy));
      const vyBlend = -ph.vIn * (1 - smoothHermite(u)) + (isFinalBounce ? 0 : ph.vOut) * smoothHermite(u);

      return {
        y: 0,
        yNorm: 0,
        vy: vyBlend,
        squashX: sx,
        squashY: sy,
        shadowScale: 1 + 0.16 * maxSquish * compressFrac,
        impactCount: i + 1,
        impactTimes,
        justHit: true,
        grounded: false,
      };
    }

    // 2. True Newtonian parabolic hop starting smoothly from y=0 at tau=0
    if (!isFinalBounce && localT < hopEnd) {
      const tau = localT - contactEnd;
      const yArc = Math.max(0, ph.vOut * tau - 0.5 * g * tau * tau);
      const vy = ph.vOut - g * tau;
      const stretch = calcAirStretch(Math.abs(vy));
      const yNorm = yArc / H;
      return {
        y: yArc,
        yNorm,
        vy,
        squashX: 1 / stretch,
        squashY: stretch,
        shadowScale: 0.3 + 0.7 * Math.pow(Math.max(0, 1 - yNorm), 0.8),
        impactCount: i + 1,
        impactTimes,
        justHit: false,
        grounded: false,
      };
    }
  }

  // 3. Final tactile damped harmonic settle wobble (eliminates abrupt 1-frame freeze at rest)
  const lastPhase = phases[phases.length - 1];
  const settleStart = lastPhase
    ? lastPhase.impactTime + lastPhase.contactDur + (lastPhase.hopDur < 0.045 ? 0 : lastPhase.hopDur)
    : t0;
  const settleT = Math.max(0, localT - settleStart);
  const settleDur = 0.22;
  if (settleT < settleDur && lastPhase) {
    const amp = 0.08 * Math.min(1, lastPhase.energy + 0.2);
    const osc = -amp * Math.exp(-15 * settleT) * Math.sin(26 * settleT);
    const sy = Math.max(0.85, Math.min(1.15, 1 + osc));
    return {
      y: 0,
      yNorm: 0,
      vy: 0,
      squashX: 1 / sy,
      squashY: sy,
      shadowScale: 1 + Math.max(0, (1 - sy) * 0.4),
      impactCount: phases.length,
      impactTimes,
      justHit: false,
      grounded: settleT > 0.12,
    };
  }

  return {
    y: 0,
    yNorm: 0,
    vy: 0,
    squashX: 1,
    squashY: 1,
    shadowScale: 1,
    impactCount: phases.length,
    impactTimes,
    justHit: false,
    grounded: true,
  };
}

/** Deterministic rhythmic & spatial stagger solver for multi-element choreography (grids, lists, typography). */
export function solveStagger(
  index: number,
  total: number,
  t: number,
  opts?: StaggerOptions
): number {
  const n = Math.max(1, Math.round(total));
  const i = Math.max(0, Math.min(n - 1, Math.round(index)));
  const startSec = opts?.startSec ?? 0;
  const stepSec = Math.max(0, opts?.stepSec ?? 0.05);
  const duration = Math.max(0.05, opts?.duration ?? 0.45);
  const from: StaggerFrom = opts?.from ?? "start";
  const ease: StaggerEase = opts?.ease ?? "out";

  let order = i;
  if (from === "end") {
    order = n - 1 - i;
  } else if (from === "center") {
    order = Math.abs(i - (n - 1) / 2);
  } else if (from === "edges") {
    const mid = (n - 1) / 2;
    order = Math.max(0, mid - Math.abs(i - mid));
  }

  const localT = t - (startSec + order * stepSec);
  if (localT <= 0) return 0;

  if (ease === "spring") {
    return solveSpring(localT, {
      stiffness: opts?.stiffness ?? 220,
      damping: opts?.damping ?? 16,
      from: 0,
      to: 1,
    });
  }

  const u = Math.max(0, Math.min(1, localT / duration));
  switch (ease) {
    case "linear":
      return u;
    case "inOut":
      return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    case "back": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
    }
    case "out":
    default:
      return 1 - Math.pow(1 - u, 3);
  }
}

/** Exact cubic-bezier(x1, y1, x2, y2) solver via Newton-Raphson + bisection fallback. */
export function solveCubicBezier(x: number, x1: number, y1: number, x2: number, y2: number): number {
  const clamped = x < 0 ? 0 : x > 1 ? 1 : x;
  if (clamped === 0 || clamped === 1) return clamped;

  const sampleX = (u: number) => ((3 * x1 - 3 * x2 + 1) * u + (3 * x2 - 6 * x1)) * u * u + 3 * x1 * u;
  const sampleDX = (u: number) => (3 * (3 * x1 - 3 * x2 + 1) * u + 2 * (3 * x2 - 6 * x1)) * u + 3 * x1;
  const sampleY = (u: number) => ((3 * y1 - 3 * y2 + 1) * u + (3 * y2 - 6 * y1)) * u * u + 3 * y1 * u;

  let u = clamped;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(u) - clamped;
    if (Math.abs(err) < 1e-5) break;
    const dx = sampleDX(u);
    if (Math.abs(dx) < 1e-5) break;
    u -= err / dx;
  }
  if (u < 0 || u > 1 || Math.abs(sampleX(u) - clamped) > 1e-4) {
    let lo = 0;
    let hi = 1;
    u = clamped;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      if (sampleX(mid) < clamped) lo = mid;
      else hi = mid;
      u = mid;
    }
  }
  return sampleY(u);
}

/**
 * 240 polar samples = exact LCM multiple of 3, 4, 5, 6, 8, 10, 12, 15, 16, 20, 24!
 * Starting at -PI/2 guarantees every vertex of triangle, square, diamond, star, cross,
 * and hexagon lands on an exact sample with razor-sharp corners and zero chamfering.
 */
const MORPH_SAMPLES = 240;
const MORPH_START_ANGLE = -Math.PI / 2;

const MORPH_COS = new Float32Array(MORPH_SAMPLES);
const MORPH_SIN = new Float32Array(MORPH_SAMPLES);
for (let i = 0; i < MORPH_SAMPLES; i++) {
  const th = MORPH_START_ANGLE + (i / MORPH_SAMPLES) * Math.PI * 2;
  MORPH_COS[i] = Math.cos(th);
  MORPH_SIN[i] = Math.sin(th);
}

/** Exact polar ray-to-polygon-edge intersection for any star-shaped polygon around the origin. */
function polygonRadiusAtRay(
  verts: ReadonlyArray<readonly [number, number]>,
  dx: number,
  dy: number
): number {
  let best = 1.0;
  let found = false;
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const [vx, vy] = verts[i]!;
    const [nx, ny] = verts[(i + 1) % n]!;
    const ex = nx - vx;
    const ey = ny - vy;
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-9) continue;
    const t = (vx * ey - vy * ex) / denom;
    const u = (vx * dy - vy * dx) / denom;
    if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      if (!found || t < best) {
        best = t;
        found = true;
      }
    }
  }
  return best;
}

function normalizeMorphShape(raw: string): MorphShapeKind | "pentagon" | "octagon" {
  const key = String(raw || "circle").trim().toLowerCase();
  if (key === "hex" || key === "hexagon") return "hexagon";
  if (key === "tri" || key === "triangle") return "triangle";
  if (key === "sq" || key === "rect" || key === "square" || key === "box") return "square";
  if (key === "diamond" || key === "rhombus") return "diamond";
  if (key === "cross" || key === "plus") return "cross";
  if (key === "star" || key === "spark") return "star";
  if (key === "pent" || key === "pentagon") return "pentagon";
  if (key === "oct" || key === "octagon") return "octagon";
  return "circle";
}

function buildPolygonVertices(shape: MorphShapeKind | "pentagon" | "octagon"): Array<readonly [number, number]> | null {
  switch (shape) {
    case "circle":
      return null;
    case "square": {
      const h = 0.88;
      return [
        [h, -h],
        [h, h],
        [-h, h],
        [-h, -h],
      ];
    }
    case "diamond": {
      const r = 1.08;
      return [
        [0, -r],
        [r, 0],
        [0, r],
        [-r, 0],
      ];
    }
    case "triangle": {
      // Crisp equilateral triangle pointing straight UP (-PI/2)
      const r = 1.14;
      return [0, 1, 2].map((k) => {
        const a = -Math.PI / 2 + (k * Math.PI * 2) / 3;
        return [Math.cos(a) * r, Math.sin(a) * r] as const;
      });
    }
    case "pentagon": {
      const r = 1.08;
      return [0, 1, 2, 3, 4].map((k) => {
        const a = -Math.PI / 2 + (k * Math.PI * 2) / 5;
        return [Math.cos(a) * r, Math.sin(a) * r] as const;
      });
    }
    case "hexagon": {
      const r = 1.05;
      return [0, 1, 2, 3, 4, 5].map((k) => {
        const a = -Math.PI / 2 + (k * Math.PI * 2) / 6;
        return [Math.cos(a) * r, Math.sin(a) * r] as const;
      });
    }
    case "octagon": {
      const r = 1.03;
      return [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
        const a = -Math.PI / 2 + Math.PI / 8 + (k * Math.PI * 2) / 8;
        return [Math.cos(a) * r, Math.sin(a) * r] as const;
      });
    }
    case "cross": {
      const a = 0.34;
      const L = 1.04;
      return [
        [-a, -L],
        [a, -L],
        [a, -a],
        [L, -a],
        [L, a],
        [a, a],
        [a, L],
        [-a, L],
        [-a, a],
        [-L, a],
        [-L, -a],
        [-a, -a],
      ];
    }
    case "star": {
      // Exact crisp 5-pointed geometric star pointing straight UP (golden-ratio inner radius)
      const rOut = 1.12;
      const rIn = 0.44;
      const pts: Array<readonly [number, number]> = [];
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        const r = k % 2 === 0 ? rOut : rIn;
        pts.push([Math.cos(a) * r, Math.sin(a) * r] as const);
      }
      return pts;
    }
  }
}

const morphRadiusCache = new Map<string, Float32Array>();

/** Cached 240-sample exact polar radius table per shape (O(1) lookup, razor-sharp vertices). */
export function getMorphShapeRadii(shape: MorphShapeKind): Float32Array {
  const norm = normalizeMorphShape(shape);
  const cached = morphRadiusCache.get(norm);
  if (cached) return cached;
  const table = new Float32Array(MORPH_SAMPLES);
  const verts = buildPolygonVertices(norm);
  if (!verts) {
    table.fill(1.0);
  } else {
    for (let i = 0; i < MORPH_SAMPLES; i++) {
      table[i] = polygonRadiusAtRay(verts, MORPH_COS[i]!, MORPH_SIN[i]!);
    }
  }
  morphRadiusCache.set(norm, table);
  return table;
}

interface ParticlePoint {
  tx: number;
  ty: number;
  seed: number;
}

const particleTextCache = new Map<string, ParticlePoint[]>();

function sampleTextParticlePoints(text: string, fontSize: number): ParticlePoint[] {
  const key = `${text}|${Math.round(fontSize)}`;
  const cached = particleTextCache.get(key);
  if (cached) return cached;

  const pts: ParticlePoint[] = [];
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    const estW = Math.min(1200, Math.max(240, Math.ceil(text.length * fontSize * 0.95) + 80));
    const estH = Math.min(480, Math.max(120, Math.ceil(fontSize * 1.6)));
    canvas.width = estW;
    canvas.height = estH;
    const octx = canvas.getContext("2d");
    if (octx) {
      octx.clearRect(0, 0, estW, estH);
      octx.fillStyle = "#ffffff";
      octx.textAlign = "center";
      octx.textBaseline = "middle";
      octx.font = `900 ${Math.round(fontSize)}px ${CJK_SANS}`;
      octx.fillText(text, estW / 2, estH / 2);
      const data = octx.getImageData(0, 0, estW, estH).data;
      const step = Math.max(3, Math.round(fontSize / 26));
      let idx = 0;
      for (let y = 0; y < estH; y += step) {
        for (let x = 0; x < estW; x += step) {
          const alpha = data[(y * estW + x) * 4 + 3] ?? 0;
          if (alpha > 120) {
            pts.push({
              tx: x - estW / 2,
              ty: y - estH / 2,
              seed: deterministicHash(++idx * 17),
            });
          }
        }
      }
    }
  }
  // Cap at ~750 points deterministically so 60fps preview stays buttery smooth
  let finalPts = pts;
  if (pts.length > 750) {
    const stride = pts.length / 750;
    finalPts = [];
    for (let i = 0; i < 750; i++) {
      finalPts.push(pts[Math.floor(i * stride)]!);
    }
  }
  if (particleTextCache.size > 32) particleTextCache.clear();
  particleTextCache.set(key, finalPts);
  return finalPts;
}

function parseRgbChannels(input: string): [number, number, number] | null {
  const s = input.trim();
  if (!s) return null;
  const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hexMatch) {
    const h = hexMatch[1]!;
    if (h.length === 3 || h.length === 4) {
      return [
        parseInt(h[0]! + h[0]!, 16),
        parseInt(h[1]! + h[1]!, 16),
        parseInt(h[2]! + h[2]!, 16),
      ];
    }
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }
  const rgbMatch = s.match(/^rgba?\(\s*([^)]+)\s*\)$/i);
  if (rgbMatch) {
    const body = rgbMatch[1]!.split("/")[0] ?? "";
    const parts = body.split(/[\s,]+/).filter(Boolean);
    if (parts.length >= 3) {
      const parseChannel = (token: string): number => {
        if (token.endsWith("%")) {
          const pct = parseFloat(token.slice(0, -1));
          return Number.isFinite(pct)
            ? Math.round(Math.max(0, Math.min(255, (pct / 100) * 255)))
            : NaN;
        }
        const num = parseFloat(token);
        return Number.isFinite(num) ? Math.round(Math.max(0, Math.min(255, num))) : NaN;
      };
      const r = parseChannel(parts[0]!);
      const g = parseChannel(parts[1]!);
      const b = parseChannel(parts[2]!);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b];
      }
    }
  }
  return null;
}

/**
 * Safely apply an alpha value in [0, 1] to any CSS color string (`#rgb`, `#rgba`, `#rrggbb`,
 * `#rrggbbaa`, `rgb(...)`, `rgba(...)`, or named/unknown CSS colors via `fallbackHex`).
 * Guarantees a valid `rgba(r, g, b, a)` string that never throws `DOMException` in
 * `CanvasGradient.addColorStop()`.
 */
export function withAlpha(color: string, alpha: number, fallbackHex = "#6ea8fe"): string {
  const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
  const cleanAlpha = Number(a.toFixed(4));
  const raw = typeof color === "string" ? color.trim() : "";
  if (raw.toLowerCase() === "transparent") {
    return "rgba(0, 0, 0, 0)";
  }
  const rgb = parseRgbChannels(raw) ?? parseRgbChannels(fallbackHex) ?? [110, 168, 254];
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${cleanAlpha})`;
}

function appendRoundedRectSubpath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cw: number,
  ch: number,
  r: number
) {
  const rad = Math.max(0, Math.min(r, cw / 2, ch / 2));
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + cw, y, x + cw, y + ch, rad);
  ctx.arcTo(x + cw, y + ch, x, y + ch, rad);
  ctx.arcTo(x, y + ch, x, y, rad);
  ctx.arcTo(x, y, x + cw, y, rad);
  ctx.closePath();
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cw: number,
  ch: number,
  r: number
) {
  ctx.beginPath();
  appendRoundedRectSubpath(ctx, x, y, cw, ch, r);
}

export function createMotionPhysicsPrimitives(deps: {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  s: number;
  clamp: (v: number, lo?: number, hi?: number) => number;
  lerp: (a: number, b: number, t: number) => number;
  easeInOut: (x: number) => number;
}): MotionPhysicsPrimitives {
  const { ctx, w, h, s, clamp, easeInOut } = deps;

  const morphShape: MotionPhysicsPrimitives["morphShape"] = (
    cx,
    cy,
    radius,
    fromShape,
    toShape,
    progress,
    opts
  ) => {
    const u = clamp(progress, 0, 1);
    // Snappy studio cubic-bezier easing (feels crisp & weighted instead of flat quadratic)
    const e = solveCubicBezier(u, 0.22, 1, 0.36, 1);
    const rot = opts?.rotation ?? 0;
    const r0 = getMorphShapeRadii(fromShape);
    const r1 = getMorphShapeRadii(toShape);

    ctx.save();
    ctx.translate(cx, cy);
    if (rot) ctx.rotate(rot);
    ctx.beginPath();
    for (let i = 0; i < MORPH_SAMPLES; i++) {
      const r = (r0[i]! + (r1[i]! - r0[i]!) * e) * radius;
      const px = MORPH_COS[i]! * r;
      const py = MORPH_SIN[i]! * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    if (opts?.fill !== "none") {
      ctx.fillStyle = opts?.fill ?? "#ffffff";
      ctx.fill();
    }
    if (opts?.stroke) {
      ctx.strokeStyle = opts.stroke;
      ctx.lineWidth = (opts.lineWidth ?? 3) * s;
      ctx.lineJoin = "miter";
      ctx.miterLimit = 6;
      ctx.stroke();
    }
    ctx.restore();
  };

  const steppedWipe: MotionPhysicsPrimitives["steppedWipe"] = (progress, fillColor, opts) => {
    const u = clamp(progress, 0, 1);
    if (u <= 0) return;
    const steps = Math.max(3, Math.min(20, Math.round(opts?.steps ?? 8)));
    const dir = opts?.direction ?? "lr";
    const trailColor = opts?.trailColor;

    ctx.save();
    const isHorizontal = dir === "lr" || dir === "rl";
    const bandSize = isHorizontal ? h / steps : w / steps;
    for (let i = 0; i < steps; i++) {
      const stagger = (i / Math.max(1, steps - 1)) * 0.36;
      const localP = clamp((u - stagger) / (1 - 0.36), 0, 1);
      if (localP <= 0) continue;
      const eased = 1 - Math.pow(1 - localP, 3);
      // Quantize edge cleanly for crisp stepped staircase feel
      const qP = Math.min(1, Math.round(eased * 14) / 14);
      if (isHorizontal) {
        const y0 = Math.floor(i * bandSize);
        const bh = Math.ceil(bandSize) + 1;
        const bw = Math.ceil(w * qP);
        const x0 = dir === "lr" ? 0 : w - bw;
        if (trailColor && qP < 1) {
          ctx.fillStyle = trailColor;
          const lead = Math.round(32 * s);
          ctx.fillRect(dir === "lr" ? bw - 2 : x0 - lead, y0, lead + 2, bh);
        }
        ctx.fillStyle = fillColor;
        ctx.fillRect(x0, y0, bw, bh);
      } else {
        const x0 = Math.floor(i * bandSize);
        const bw = Math.ceil(bandSize) + 1;
        const bh = Math.ceil(h * qP);
        const y0 = dir === "tb" ? 0 : h - bh;
        if (trailColor && qP < 1) {
          ctx.fillStyle = trailColor;
          const lead = Math.round(32 * s);
          ctx.fillRect(x0, dir === "tb" ? bh - 2 : y0 - lead, bw, lead + 2);
        }
        ctx.fillStyle = fillColor;
        ctx.fillRect(x0, y0, bw, bh);
      }
    }
    ctx.restore();
  };

  const circleReveal: MotionPhysicsPrimitives["circleReveal"] = (
    cx,
    cy,
    maxRadius,
    progress,
    fillColor
  ) => {
    const u = clamp(progress, 0, 1);
    if (u <= 0) return;
    const r = maxRadius * easeInOut(u);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(0.5, r), 0, Math.PI * 2);
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.restore();
  };

  const keycap: MotionPhysicsPrimitives["keycap"] = (label, x, y, opts) => {
    const theme = opts?.theme ?? "light";
    const pressed = Boolean(opts?.pressed);
    const sz = (opts?.size ?? 34) * s;

    ctx.save();
    ctx.font = `600 ${Math.round(sz * 0.56)}px ${MONO_FONT}`;
    const textW = ctx.measureText(label).width;
    const cw = Math.max(sz * 1.15, textW + sz * 0.65);
    const ch = sz;
    const dy = pressed ? 2 * s : 0;

    // Tactile key depth lip
    if (!pressed) {
      drawRoundedRectPath(ctx, x, y + 3 * s, cw, ch, 8 * s);
      ctx.fillStyle = theme === "light" ? "rgba(15, 23, 42, 0.18)" : "rgba(0, 0, 0, 0.55)";
      ctx.fill();
    }

    drawRoundedRectPath(ctx, x, y + dy, cw, ch, 8 * s);
    ctx.fillStyle =
      pressed
        ? theme === "light"
          ? "#e2e8f0"
          : "#2b3245"
        : theme === "light"
        ? "#ffffff"
        : "#1c202c";
    ctx.fill();
    ctx.strokeStyle =
      theme === "light" ? "rgba(15, 23, 42, 0.16)" : "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 1.5 * s;
    ctx.stroke();

    ctx.fillStyle = theme === "light" ? "#0f172a" : "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + cw / 2, y + dy + ch / 2 + 0.5 * s);
    ctx.restore();
  };

  const appMockup: MotionPhysicsPrimitives["appMockup"] = (x, y, cw, ch, opts) => {
    const theme = opts?.theme ?? "light";
    const isLight = theme === "light";
    const rad = (opts?.radius ?? 18) * s;
    const headerH = Math.round(54 * s);
    const padX = 24 * s;
    const searchBarH = opts?.searchText !== undefined ? 48 * s : 0;
    const rowH = 54 * s;
    const sections = opts?.sections ?? [];
    const hasSubtitles = sections.some((sec) =>
      (sec.items ?? []).some((it) => {
        const anyIt = it as unknown as Record<string, unknown>;
        return Boolean(anyIt?.subtitle ?? anyIt?.desc ?? anyIt?.description);
      })
    );
    const effRowH = hasSubtitles ? 62 * s : rowH;
    // Auto-compact window height cleanly to content so short palettes never leave 70% hollow empty space
    const contentEstH =
      headerH +
      20 * s +
      (searchBarH > 0 ? searchBarH + 20 * s : 0) +
      sections.reduce((acc, sec) => acc + 32 * s + (sec.items?.length ?? 0) * (effRowH + 4 * s) + 14 * s, 0) +
      16 * s;
    const effH = sections.length > 0 || searchBarH > 0 ? Math.min(ch, Math.max(240 * s, contentEstH)) : ch;
    const effY = y + Math.max(0, (ch - effH) / 2);

    ctx.save();
    if (opts?.shadow !== false) {
      ctx.shadowColor = isLight ? "rgba(15, 23, 42, 0.22)" : "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 42 * s;
      ctx.shadowOffsetY = 18 * s;
    }
    drawRoundedRectPath(ctx, x, effY, cw, effH, rad);
    ctx.fillStyle = isLight ? "#f9f9fb" : "#14161e";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();

    // Clip interior cleanly
    drawRoundedRectPath(ctx, x, effY, cw, effH, rad);
    ctx.clip();

    // Header bar
    ctx.fillStyle = isLight ? "#ffffff" : "#1a1d27";
    ctx.fillRect(x, effY, cw, headerH);
    ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(255, 255, 255, 0.07)";
    ctx.fillRect(x, effY + headerH - 1, cw, 1);

    // macOS traffic lights
    const dotY = effY + headerH / 2;
    const dotColors = ["#ff5f57", "#febc2e", "#28c840"];
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(x + (22 + i * 20) * s, dotY, 6 * s, 0, Math.PI * 2);
      ctx.fillStyle = dotColors[i]!;
      ctx.fill();
    }

    if (opts?.title) {
      ctx.font = `700 ${Math.round(20 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#111827" : "#f3f4f6";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(opts.title, x + 88 * s, dotY);
    }

    let curY = effY + headerH + 18 * s;

    // Optional live search bar
    if (opts?.searchText !== undefined) {
      drawRoundedRectPath(ctx, x + padX, curY, cw - padX * 2, searchBarH, 12 * s);
      ctx.fillStyle = isLight ? "#f1f3f7" : "rgba(255, 255, 255, 0.07)";
      ctx.fill();
      ctx.strokeStyle = isLight ? "rgba(37, 99, 235, 0.35)" : "rgba(96, 165, 250, 0.45)";
      ctx.lineWidth = 1.4 * s;
      ctx.stroke();

      ctx.font = `500 ${Math.round(20 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#111827" : "#f9fafb";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const txt = opts.searchText || "";
      ctx.fillText(txt, x + padX + 18 * s, curY + searchBarH / 2);
      if (opts.showCursorCaret) {
        const tw = ctx.measureText(txt).width;
        ctx.fillStyle = "#3b82f6";
        ctx.fillRect(x + padX + 20 * s + tw, curY + 11 * s, 2.5 * s, searchBarH - 22 * s);
      }
      curY += searchBarH + 20 * s;
    }

    // Sections & live-reorderable rows
    for (const sec of sections) {
      if (curY > effY + effH - 22 * s) break;
      ctx.save();
      if (sec.dotColor) {
        ctx.beginPath();
        ctx.arc(x + padX + 5 * s, curY + 10 * s, 4.5 * s, 0, Math.PI * 2);
        ctx.fillStyle = sec.dotColor;
        ctx.fill();
      }
      ctx.font = `700 ${Math.round(16 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#6b7280" : "#9ca3af";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const secAny = sec as unknown as Record<string, unknown>;
      const secHeading = String(sec.heading ?? secAny.title ?? secAny.label ?? "").trim();
      const headLabel = sec.count !== undefined ? `${secHeading}  ${sec.count}` : secHeading;
      if (headLabel) {
        ctx.fillText(headLabel, x + padX + (sec.dotColor ? 18 * s : 0), curY + 10 * s);
      }
      if (sec.rightAction) {
        ctx.textAlign = "right";
        ctx.fillStyle = "#2563eb";
        ctx.fillText(sec.rightAction, x + cw - padX, curY + 10 * s);
      }
      ctx.restore();
      curY += 32 * s;

      for (const item of sec.items ?? []) {
        const itAny = item as unknown as Record<string, unknown>;
        const itemLabel = String(
          item.label ?? itAny.title ?? itAny.name ?? itAny.text ?? ""
        ).trim();
        const itemSub = String(
          itAny.subtitle ?? itAny.desc ?? itAny.description ?? ""
        ).trim();
        const itemShortcut = String(item.shortcut ?? itAny.badge ?? itAny.tag ?? "").trim();
        const itemMeta = String(item.meta ?? itAny.value ?? "").trim();
        const ry = curY + (item.yOffsetPx ?? 0) * s;
        if (item.highlighted) {
          drawRoundedRectPath(ctx, x + padX - 8 * s, ry, cw - (padX - 8 * s) * 2, effRowH, 10 * s);
          ctx.fillStyle = isLight ? "rgba(37, 99, 235, 0.12)" : "rgba(59, 130, 246, 0.22)";
          ctx.fill();
        }
        if (item.dotColor) {
          ctx.beginPath();
          ctx.arc(x + padX + 8 * s, ry + effRowH / 2, 5 * s, 0, Math.PI * 2);
          ctx.fillStyle = item.dotColor;
          ctx.fill();
        }

        let rightEdge = x + cw - padX;
        if (itemShortcut) {
          ctx.font = `600 ${Math.round(15 * s)}px ${MONO_FONT}`;
          const sw = ctx.measureText(itemShortcut).width + 18 * s;
          const pillH = Math.min(30 * s, effRowH - 18 * s);
          drawRoundedRectPath(ctx, rightEdge - sw, ry + (effRowH - pillH) / 2, sw, pillH, 7 * s);
          ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(255, 255, 255, 0.1)";
          ctx.fill();
          ctx.fillStyle = isLight ? "#475569" : "#cbd5e1";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(itemShortcut, rightEdge - sw / 2, ry + effRowH / 2 + 0.5 * s);
          rightEdge -= sw + 12 * s;
        }
        if (itemMeta) {
          ctx.font = `500 ${Math.round(15 * s)}px ${MONO_FONT}`;
          ctx.fillStyle = isLight ? "#6b7280" : "#9ca3af";
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          ctx.fillText(itemMeta, rightEdge, ry + effRowH / 2);
          rightEdge -= ctx.measureText(itemMeta).width + 12 * s;
        }

        const textLeft = x + padX + (item.dotColor ? 24 * s : 6 * s);
        const availW = Math.max(60 * s, rightEdge - textLeft - 8 * s);
        ctx.font = `${item.highlighted ? 700 : 600} ${Math.round(20 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isLight ? "#111827" : "#f3f4f6";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        if (itemSub) {
          ctx.fillText(itemLabel, textLeft, ry + effRowH * 0.34, availW);
          ctx.font = `500 ${Math.round(15 * s)}px ${CJK_SANS}`;
          ctx.fillStyle = isLight ? "#64748b" : "#94a3b8";
          ctx.fillText(itemSub, textLeft, ry + effRowH * 0.69, availW);
        } else {
          ctx.fillText(itemLabel, textLeft, ry + effRowH / 2, availW);
        }
        curY += effRowH + 2 * s;
      }
      curY += 10 * s;
    }

    ctx.restore();
  };

  const drawParticleText: MotionPhysicsPrimitives["drawParticleText"] = (
    text,
    cx,
    cy,
    progress,
    opts
  ) => {
    const u = clamp(progress, 0, 1);
    const fontSize = (opts?.fontSize ?? 132) * s;
    const color = opts?.color ?? "#f4f4f6";
    const palette = opts?.palette ?? ["#f43f5e", "#3b82f6", "#10b981", "#f59e0b", "#f4f4f6"];
    const swirlTurns = opts?.swirlTurns ?? 1.8;
    const spread = (opts?.spread ?? 440) * s;
    const dotR = (opts?.dotRadius ?? 3.4) * s;

    const pts = sampleTextParticlePoints(text, fontSize);
    ctx.save();
    if (pts.length === 0 || u >= 0.98) {
      // Final crisp vector text lock-in
      ctx.font = `900 ${Math.round(fontSize)}px ${CJK_SANS}`;
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, cx, cy);
      ctx.restore();
      return;
    }

    // Smooth vortex convergence: luminous chromatic particle streaks spiral inward into crisp vector glyphs
    const eased = 1 - Math.pow(1 - u, 3);
    const chaos = 1 - eased;

    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i]!;
      const angle0 = pt.seed * Math.PI * 2;
      const orbitR = (0.32 + 0.68 * deterministicHash(i * 31 + 7)) * spread * chaos;
      const theta = angle0 + swirlTurns * Math.PI * 2 * chaos;
      const px = cx + pt.tx * (0.28 + 0.72 * eased) + Math.cos(theta) * orbitR;
      const py = cy + pt.ty * (0.28 + 0.72 * eased) + Math.sin(theta) * orbitR * 0.62;
      const c = u > 0.8 ? color : palette[i % palette.length]!;
      ctx.fillStyle = c;
      ctx.globalAlpha = clamp(0.68 + 0.32 * u, 0.65, 1);
      if (chaos > 0.14) {
        // Subtle directional streak along swirl tangent so vortex feels kinetic, not noisy static dots
        const tx = -Math.sin(theta) * (8 + 18 * chaos) * s;
        const ty = Math.cos(theta) * (5 + 11 * chaos) * s;
        ctx.strokeStyle = c;
        ctx.lineWidth = dotR * (0.95 + 0.45 * chaos);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px - tx, py - ty);
        ctx.lineTo(px, py);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(px, py, dotR * (0.85 + 0.35 * chaos), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Cross-fade solid crisp typography in final 20%
    if (u > 0.78) {
      ctx.globalAlpha = clamp((u - 0.78) / 0.2, 0, 1);
      ctx.font = `900 ${Math.round(fontSize)}px ${CJK_SANS}`;
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, cx, cy);
    }
    ctx.restore();
  };

  const withSquash: MotionPhysicsPrimitives["withSquash"] = (
    anchorX,
    anchorY,
    squashX,
    squashY,
    drawFn
  ) => {
    const sx = Number.isFinite(squashX) ? clamp(squashX, 0.2, 3.0) : 1;
    const sy = Number.isFinite(squashY) ? clamp(squashY, 0.2, 3.0) : 1;
    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.scale(sx, sy);
    ctx.translate(-anchorX, -anchorY);
    try {
      drawFn();
    } finally {
      ctx.restore();
    }
  };

  const motionTrail: MotionPhysicsPrimitives["motionTrail"] = (t, drawAtTime, opts) => {
    const samples = Math.max(2, Math.min(12, Math.round(opts?.samples ?? 6)));
    const shutterSec = clamp(opts?.shutterSec ?? 0.035, 0.004, 0.25);
    const maxAlpha = clamp(opts?.maxAlpha ?? 0.32, 0.05, 0.75);
    const mode = opts?.mode ?? "trail";
    const baseAlpha = ctx.globalAlpha;

    // Draw trailing/shutter ghost frames first with smooth quadratic optical falloff, then crisp main frame
    for (let i = samples - 1; i >= 1; i--) {
      const frac = i / samples;
      const offset =
        mode === "centered" ? (frac - 0.5) * shutterSec : -frac * shutterSec;
      const sampleT = Math.max(0, t + offset);
      if (Math.abs(sampleT - t) < 1e-4) continue;
      const weight = (1 - frac) * (1 - frac) * maxAlpha;
      ctx.save();
      ctx.globalAlpha = baseAlpha * weight;
      try {
        drawAtTime(sampleT, i, false);
      } finally {
        ctx.restore();
      }
    }
    ctx.save();
    ctx.globalAlpha = baseAlpha;
    try {
      drawAtTime(t, 0, true);
    } finally {
      ctx.restore();
    }
  };

  const kineticType: MotionPhysicsPrimitives["kineticType"] = (text, cx, cy, t, opts) => {
    const safeText = String(text ?? "");
    if (!safeText) return;
    const glyphs = Array.from(safeText);
    const fontFamily =
      opts?.font === "serif"
        ? EDITORIAL_SERIF
        : opts?.font === "mono"
        ? MONO_FONT
        : CJK_SANS;
    const weight = opts?.weight ?? 900;
    const color = opts?.color ?? "#f4f4f6";
    const palette = opts?.palette;
    const align: CanvasTextAlign = opts?.align ?? "center";
    const effect: KineticTypeEffect = opts?.effect ?? "mask_rise";
    const staggerStep = opts?.stagger ?? 0.045;
    const startSec = opts?.startSec ?? 0;
    const duration = Math.max(0.08, opts?.duration ?? 0.52);
    const stiffness = opts?.stiffness ?? 220;
    const damping = opts?.damping ?? 15;
    const motionBlur = clamp(opts?.motionBlur ?? 0, 0, 1);

    let fontSize = (opts?.fontSize ?? 116) * s;
    let baseTracking = (opts?.tracking ?? 0) * s;
    const maxWidth = (opts?.maxWidth ?? w * 0.88);

    ctx.save();
    ctx.font = `${weight} ${Math.round(fontSize)}px ${fontFamily}`;

    const measureTotalWidth = (trk: number): { widths: number[]; total: number } => {
      const widths = glyphs.map((ch) => Math.max(fontSize * 0.25, ctx.measureText(ch).width));
      const total =
        widths.reduce((acc, cw) => acc + cw, 0) + Math.max(0, glyphs.length - 1) * trk;
      return { widths, total };
    };

    let layout = measureTotalWidth(baseTracking);
    if (layout.total > maxWidth && layout.total > 0) {
      const fitScale = maxWidth / layout.total;
      fontSize *= fitScale;
      baseTracking *= fitScale;
      ctx.font = `${weight} ${Math.round(fontSize)}px ${fontFamily}`;
      layout = measureTotalWidth(baseTracking);
    }

    const drawPassAtTime = (sampleT: number) => {
      const passTrackProg =
        effect === "tracking_snap"
          ? solveSpring(sampleT - startSec, { stiffness: 170, damping: 18, from: 0, to: 1 })
          : 1;
      const passTracking =
        effect === "tracking_snap"
          ? baseTracking + (1 - passTrackProg) * fontSize * 0.42
          : baseTracking;
      const passTotalW =
        layout.widths.reduce((acc, cw) => acc + cw, 0) +
        Math.max(0, glyphs.length - 1) * passTracking;
      let cursorX =
        align === "left" || align === "start"
          ? cx
          : align === "right" || align === "end"
          ? cx - passTotalW
          : cx - passTotalW / 2;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      for (let i = 0; i < glyphs.length; i++) {
        const ch = glyphs[i]!;
        const gw = layout.widths[i]!;
        const gx = cursorX + gw / 2;
        cursorX += gw + passTracking;
        if (!ch.trim()) continue;

        const gLocalT = sampleT - (startSec + i * staggerStep);
        if (gLocalT < 0) continue;

        const fill = palette && palette.length > 0 ? palette[i % palette.length]! : color;
        ctx.save();
        ctx.fillStyle = fill;

        if (effect === "mask_rise") {
          const u = clamp(gLocalT / duration, 0, 1);
          const eased = solveCubicBezier(u, 0.16, 1, 0.3, 1);
          const clipH = fontSize * 1.45;
          ctx.beginPath();
          ctx.rect(gx - gw * 0.85, cy - clipH / 2, gw * 1.7, clipH);
          ctx.clip();
          const dy = (1 - eased) * fontSize * 1.05;
          ctx.globalAlpha *= clamp(u * 2.5, 0, 1);
          ctx.fillText(ch, gx, cy + dy);
        } else if (effect === "spring_pop") {
          const k = solveSpring(gLocalT, { stiffness, damping, from: 0, to: 1 });
          const sc = Math.max(0.01, k);
          ctx.translate(gx, cy);
          ctx.scale(sc, sc);
          ctx.rotate((1 - k) * (i % 2 === 0 ? -0.18 : 0.18));
          ctx.globalAlpha *= clamp(gLocalT / 0.08, 0, 1);
          ctx.fillText(ch, 0, 0);
        } else if (effect === "elastic_drop") {
          const k = solveSpring(gLocalT, { stiffness: stiffness * 0.9, damping: Math.max(10, damping * 0.78), from: 0, to: 1 });
          const dy = (1 - k) * -fontSize * 0.95;
          ctx.globalAlpha *= clamp(gLocalT / 0.08, 0, 1);
          ctx.fillText(ch, gx, cy + dy);
        } else if (effect === "squash_land") {
          const b = solveBouncePhysics(gLocalT, {
            height: fontSize * 1.35,
            gravity: fontSize * 11,
            restitution: 0.45,
            startSec: 0,
            maxBounces: 3,
          });
          const floorY = cy + fontSize * 0.38;
          ctx.translate(gx, floorY - b.y);
          ctx.scale(b.squashX, b.squashY);
          ctx.globalAlpha *= clamp(gLocalT / 0.06, 0, 1);
          ctx.fillText(ch, 0, -fontSize * 0.38);
        } else if (effect === "wave") {
          const enter = clamp(gLocalT / 0.25, 0, 1);
          const waveY = Math.sin(sampleT * 5.2 - i * 0.55) * fontSize * 0.14 * enter;
          ctx.globalAlpha *= enter;
          ctx.fillText(ch, gx, cy + waveY);
        } else {
          // tracking_snap
          const u = clamp((sampleT - startSec) / duration, 0, 1);
          ctx.globalAlpha *= clamp(u * 2.2, 0, 1);
          ctx.fillText(ch, gx, cy);
        }
        ctx.restore();
      }
    };

    if (motionBlur > 0.01) {
      motionTrail(t, (st) => drawPassAtTime(st), {
        samples: Math.max(3, Math.round(3 + motionBlur * 5)),
        shutterSec: 0.014 + motionBlur * 0.032,
        maxAlpha: 0.16 + motionBlur * 0.22,
        mode: "trail",
      });
    } else {
      drawPassAtTime(t);
    }
    ctx.restore();
  };

  const camera: MotionPhysicsPrimitives["camera"] = (opts, drawFn) => {
    const ct = opts.t ?? 0;
    const drift = clamp(opts.drift ?? 0, 0, 1);
    const driftZoom = drift > 0 ? 1 + drift * (0.028 * Math.sin(ct * 0.9) + 0.015 * ct) : 1;
    const driftPanX = drift > 0 ? Math.sin(ct * 0.65) * 14 * drift * s : 0;
    const driftPanY = drift > 0 ? Math.cos(ct * 0.52) * 9 * drift * s : 0;
    const zoom = Number.isFinite(opts.zoom) ? clamp(opts.zoom! * driftZoom, 0.2, 6.0) : driftZoom;
    const panX = (Number.isFinite(opts.panX) ? opts.panX! : 0) + driftPanX;
    const panY = (Number.isFinite(opts.panY) ? opts.panY! : 0) + driftPanY;
    const rotateRad = ((opts.rotateDeg ?? 0) * Math.PI) / 180;
    const shake = clamp(opts.shake ?? 0, 0, 60) * s;
    // Smooth frame-rate-independent multi-octave organic camera trauma (identical at 24/30/60fps)
    const sx =
      shake > 0
        ? (Math.sin(ct * 37.3) * 0.55 + Math.sin(ct * 73.1 + 1.4) * 0.3 + Math.sin(ct * 129.7 + 2.8) * 0.15) * shake
        : 0;
    const sy =
      shake > 0
        ? (Math.cos(ct * 41.7 + 0.7) * 0.55 + Math.sin(ct * 81.9 + 2.1) * 0.3 + Math.cos(ct * 137.3 + 0.5) * 0.15) * shake
        : 0;

    ctx.save();
    ctx.translate(w / 2 + panX + sx, h / 2 + panY + sy);
    if (rotateRad !== 0) ctx.rotate(rotateRad);
    if (zoom !== 1) ctx.scale(zoom, zoom);
    ctx.translate(-w / 2, -h / 2);
    try {
      drawFn();
    } finally {
      ctx.restore();
    }
  };

  const burst: MotionPhysicsPrimitives["burst"] = (cx, cy, t, hitTime, opts) => {
    const dt = t - hitTime;
    const dur = Math.max(0.12, opts?.duration ?? 0.42);
    if (dt < 0 || dt > dur) return;
    const u = dt / dur;
    const eased = 1 - Math.pow(1 - u, 3);
    const fade = 1 - u;
    const maxR = (opts?.radius ?? 140) * s;
    const rays = Math.max(4, Math.min(20, Math.round(opts?.rays ?? 10)));
    const palette = opts?.palette;
    const color = opts?.color ?? "#ffffff";
    const lw = (opts?.lineWidth ?? 4) * s;

    ctx.save();
    if (opts?.ring !== false) {
      ctx.globalAlpha = fade * 0.75;
      ctx.strokeStyle = palette?.[0] ?? color;
      ctx.lineWidth = Math.max(1, lw * (1 - u * 0.7));
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * (0.2 + 0.95 * eased), 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.lineCap = "round";
    for (let i = 0; i < rays; i++) {
      const angle = (i / rays) * Math.PI * 2 + deterministicHash(i + hitTime * 13) * 0.2;
      const rInner = maxR * (0.18 + 0.78 * eased);
      const rOuter = maxR * (0.36 + 0.82 * Math.pow(eased, 0.75));
      ctx.strokeStyle = palette && palette.length > 0 ? palette[i % palette.length]! : color;
      ctx.globalAlpha = fade * 0.92;
      ctx.lineWidth = Math.max(1.2, lw * (1 - u * 0.6));
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * rInner, cy + Math.sin(angle) * rInner);
      ctx.lineTo(cx + Math.cos(angle) * rOuter, cy + Math.sin(angle) * rOuter);
      ctx.stroke();
    }
    ctx.restore();
  };

  const ambientField: MotionPhysicsPrimitives["ambientField"] = (t, opts) => {
    const bg = opts?.bg ?? "#0b0d14";
    const colors =
      opts?.colors && opts.colors.length > 0
        ? opts.colors
        : ["rgba(99, 102, 241, 0.22)", "rgba(56, 189, 248, 0.16)"];
    const style = opts?.style ?? "mesh";
    const speed = opts?.speed ?? 1;
    const opacity = clamp(opts?.opacity ?? 1, 0, 1);
    const grain = clamp(opts?.grain ?? 0.04, 0, 0.25);

    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    if (style === "mesh" || style === "minimal") {
      const count = Math.min(3, colors.length);
      for (let i = 0; i < count; i++) {
        const cx = w * (0.25 + 0.5 * ((i * 0.618 + 0.2) % 1) + 0.12 * Math.sin(t * 0.48 * speed + i * 2.1));
        const cy = h * (0.3 + 0.4 * ((i * 0.382 + 0.3) % 1) + 0.1 * Math.cos(t * 0.39 * speed + i * 1.7));
        const rad = Math.max(w, h) * (0.48 + 0.08 * Math.sin(t * 0.35 * speed + i));
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        g.addColorStop(0, colors[i]!);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = opacity * (style === "minimal" ? 0.55 : 0.9);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
    } else if (style === "grid") {
      const step = Math.round(68 * s);
      const driftX = (t * 22 * speed * s) % step;
      const driftY = (t * 14 * speed * s) % step;
      ctx.strokeStyle = colors[0]!;
      ctx.globalAlpha = opacity * 0.22;
      ctx.lineWidth = Math.max(1, 1.1 * s);
      ctx.beginPath();
      for (let x = -step + driftX; x <= w + step; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = -step + driftY; y <= h + step; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();
    } else if (style === "dots") {
      const step = Math.round(56 * s);
      const driftX = (t * 16 * speed * s) % step;
      const driftY = (t * 10 * speed * s) % step;
      ctx.fillStyle = colors[0]!;
      ctx.globalAlpha = opacity * 0.28;
      const r = Math.max(1.2, 2.0 * s);
      for (let y = -step + driftY; y <= h + step; y += step) {
        for (let x = -step + driftX; x <= w + step; x += step) {
          const wave = 0.65 + 0.35 * Math.sin(t * 2.2 * speed + (x + y) * 0.008);
          ctx.beginPath();
          ctx.arc(x, y, r * wave, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (style === "rings") {
      ctx.strokeStyle = colors[0]!;
      ctx.lineWidth = Math.max(1, 1.4 * s);
      for (let i = 0; i < 5; i++) {
        const phase = ((t * 0.22 * speed + i / 5) % 1);
        ctx.globalAlpha = opacity * (1 - phase) * 0.26;
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, phase * Math.hypot(w, h) * 0.52, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Subtle deterministic tactile studio micro-grain (never flickers erratically, gives organic film texture)
    if (grain > 0.005) {
      const frameIdx = Math.floor(t * 24);
      const speckCount = Math.round(90 * (grain / 0.05));
      ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
      ctx.globalAlpha = grain;
      const dot = Math.max(1, 1.6 * s);
      for (let i = 0; i < speckCount; i++) {
        const gx = deterministicHash(frameIdx * 97 + i * 13) * w;
        const gy = deterministicHash(frameIdx * 131 + i * 29 + 7) * h;
        ctx.fillRect(gx, gy, dot, dot);
      }
    }
    ctx.restore();
  };

  const maskRect: MotionPhysicsPrimitives["maskRect"] = (x, y, cw, ch, drawFn, opts) => {
    ctx.save();
    if (opts?.radius && opts.radius > 0) {
      drawRoundedRectPath(ctx, x, y, cw, ch, opts.radius);
    } else {
      ctx.beginPath();
      ctx.rect(x, y, cw, ch);
    }
    ctx.clip();
    try {
      drawFn();
    } finally {
      ctx.restore();
    }
  };

  const maskCircle: MotionPhysicsPrimitives["maskCircle"] = (cx, cy, radius, drawFn) => {
    if (radius <= 0.1) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    try {
      drawFn();
    } finally {
      ctx.restore();
    }
  };

  const surface: MotionPhysicsPrimitives["surface"] = (
    x,
    y,
    cw,
    ch,
    opts,
    drawContent
  ) => {
    if (cw <= 0.5 || ch <= 0.5) return;
    const theme = opts?.theme ?? "dark";
    const isLight = theme === "light";
    const radius = (opts?.radius ?? 16) * s;
    const bg = opts?.bg ?? (isLight ? "#ffffff" : "rgba(18, 20, 28, 0.94)");
    const border =
      opts?.border ?? (isLight ? "rgba(15, 23, 42, 0.09)" : "rgba(255, 255, 255, 0.12)");
    const highlight = opts?.highlight ?? true;
    const elevation = opts?.elevation ?? 2;
    const opacity = clamp(opts?.opacity ?? 1, 0, 1);
    const pad = (opts?.padding ?? 24) * s;

    ctx.save();
    try {
      ctx.globalAlpha *= opacity;

      // 2-pass layered ambient + crisp contact shadow (Figma/Linear/Apple-grade elevation).
      // Clip strictly to the exterior via evenodd so translucent fills are painted only ONCE
      // without 3× alpha compounding inside the card.
      if (elevation > 0) {
        const layers: Array<{ blur: number; dy: number; alpha: number }> =
          elevation === 1
            ? [
                { blur: 10, dy: 3, alpha: isLight ? 0.06 : 0.24 },
                { blur: 3, dy: 1, alpha: isLight ? 0.05 : 0.18 },
              ]
            : elevation === 2
              ? [
                  { blur: 34, dy: 14, alpha: isLight ? 0.1 : 0.36 },
                  { blur: 8, dy: 3, alpha: isLight ? 0.06 : 0.22 },
                ]
              : [
                  { blur: 58, dy: 24, alpha: isLight ? 0.14 : 0.48 },
                  { blur: 14, dy: 6, alpha: isLight ? 0.08 : 0.28 },
                ];
        for (const layer of layers) {
          ctx.save();
          const padClip = Math.ceil((layer.blur * 2 + Math.abs(layer.dy) + 16) * s);
          const clipLeft = Math.min(0, x - padClip);
          const clipTop = Math.min(0, y - padClip);
          const clipRight = Math.max(w, x + cw + padClip);
          const clipBottom = Math.max(h, y + ch + padClip);
          ctx.beginPath();
          ctx.rect(clipLeft, clipTop, clipRight - clipLeft, clipBottom - clipTop);
          appendRoundedRectSubpath(ctx, x, y, cw, ch, radius);
          ctx.clip("evenodd");

          drawRoundedRectPath(ctx, x, y, cw, ch, radius);
          ctx.shadowColor = `rgba(0, 0, 0, ${layer.alpha})`;
          ctx.shadowBlur = layer.blur * s;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = layer.dy * s;
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;
          ctx.restore();
        }
      }

      // Main surface fill (painted once)
      drawRoundedRectPath(ctx, x, y, cw, ch, radius);
      ctx.fillStyle = bg;
      ctx.fill();

      // Optional clipped inner content callback
      if (drawContent) {
        ctx.save();
        drawRoundedRectPath(ctx, x, y, cw, ch, radius);
        ctx.clip();
        try {
          drawContent({
            x: x + pad,
            y: y + pad,
            w: Math.max(0, cw - pad * 2),
            h: Math.max(0, ch - pad * 2),
            pad,
          });
        } finally {
          ctx.restore();
        }
      }

      // Subtle specular top-edge inner highlight (gives crisp UI-card sheen without heaviness)
      if (highlight && cw > 16 * s) {
        ctx.save();
        drawRoundedRectPath(ctx, x + 0.5 * s, y + 0.5 * s, cw - s, ch - s, Math.max(0, radius - 0.5 * s));
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(x + radius * 0.6, y + 1 * s);
        ctx.lineTo(x + cw - radius * 0.6, y + 1 * s);
        ctx.strokeStyle = isLight ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.16)";
        ctx.lineWidth = Math.max(1, 1.2 * s);
        ctx.stroke();
        ctx.restore();
      }

      // Crisp outer hairline border
      if (border && border !== "none") {
        drawRoundedRectPath(ctx, x + 0.5 * s, y + 0.5 * s, cw - s, ch - s, Math.max(0, radius - 0.5 * s));
        ctx.strokeStyle = border;
        ctx.lineWidth = Math.max(1, 1.1 * s);
        ctx.stroke();
      }
    } finally {
      ctx.restore();
    }
  };

  const textBox: MotionPhysicsPrimitives["textBox"] = (text, x, y, maxWidth, opts) => {
    const safeText = typeof text === "string" ? text : text == null ? "" : String(text);
    const fontSize = (opts?.fontSize ?? 32) * s;
    const weight = opts?.weight ?? 500;
    const fontFamily =
      opts?.font === "serif" ? EDITORIAL_SERIF : opts?.font === "mono" ? MONO_FONT : CJK_SANS;
    const color = opts?.color ?? "#ffffff";
    const align = opts?.align ?? "left";
    const lineHeight = fontSize * (opts?.lineHeight ?? 1.38);
    const measureOnly = Boolean(opts?.measureOnly);
    const reveal = opts?.reveal === undefined ? 1 : clamp(opts.reveal, 0, 1);

    ctx.save();
    ctx.font = `${weight} ${Math.round(fontSize)}px ${fontFamily}`;
    const lines = wrapCjkLatinLines(
      safeText,
      maxWidth,
      (str) => ctx.measureText(str).width,
      opts?.maxLines
    );
    let maxMeasuredW = 0;
    for (const line of lines) {
      maxMeasuredW = Math.max(maxMeasuredW, ctx.measureText(line).width);
    }
    const totalH = lines.length > 0 ? (lines.length - 1) * lineHeight + fontSize * 1.15 : 0;

    if (!measureOnly && lines.length > 0 && reveal > 0.001) {
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.textBaseline = "top";
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      const drawX =
        align === "center"
          ? x + maxWidth / 2
          : align === "right" || align === "end"
            ? x + maxWidth
            : x;

      for (let i = 0; i < lines.length; i++) {
        const ly = y + i * lineHeight;
        if (reveal >= 0.999) {
          ctx.fillText(lines[i]!, drawX, ly);
        } else {
          // Staggered masked rise reveal per line
          const staggerSpan = Math.min(0.45, Math.max(0, (lines.length - 1) * 0.08));
          const lineStart = lines.length > 1 ? (i / (lines.length - 1)) * staggerSpan : 0;
          const localP = clamp((reveal - lineStart) / Math.max(0.15, 1 - staggerSpan), 0, 1);
          const eased = 1 - Math.pow(1 - localP, 3);
          if (eased <= 0.001) continue;
          ctx.save();
          ctx.beginPath();
          ctx.rect(x - 4 * s, ly - fontSize * 0.15, maxWidth + 8 * s, lineHeight + fontSize * 0.15);
          ctx.clip();
          ctx.globalAlpha *= eased;
          ctx.fillText(lines[i]!, drawX, ly + (1 - eased) * fontSize * 0.65);
          ctx.restore();
        }
      }
    }

    ctx.restore();
    return {
      lines,
      width: maxMeasuredW,
      height: totalH,
      lineHeight,
    };
  };

  return {
    spring: solveSpring,
    lerpRect: solveLerpRect,
    surface,
    textBox,
    bouncePhysics: solveBouncePhysics,
    withSquash,
    stagger: solveStagger,
    motionTrail,
    kineticType,
    camera,
    track: solveKeyframeTrack,
    pulse: solvePulse,
    burst,
    ambientField,
    maskRect,
    maskCircle,
    cubicBezier: solveCubicBezier,
    hash: deterministicHash,
    morphShape,
    steppedWipe,
    circleReveal,
    keycap,
    appMockup,
    drawParticleText,
  };
}
