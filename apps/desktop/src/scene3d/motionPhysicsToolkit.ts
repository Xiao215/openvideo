/**
 * Studio Motion-Design Physics, Morphing, Transitions, App-UI Choreography & Particle Text Primitives.
 *
 * Pure deterministic math + Canvas2D helpers exposed on `fx.*` inside `custom_canvas` overlays.
 * Works identically in 60fps live PreviewCanvas and headless 1080p MP4 alpha-overlay export.
 */

const CJK_SANS =
  '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif';
const MONO_FONT =
  '"SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace';

export interface BouncePhysicsResult {
  /** Height above floor (0 = touching floor, positive = above floor). */
  y: number;
  /** Vertical velocity (negative = falling, positive = rising). */
  vy: number;
  /** Horizontal squash/stretch multiplier (volume-preserving: squashX * squashY ≈ 1). */
  squashX: number;
  /** Vertical squash/stretch multiplier. */
  squashY: number;
  /** Number of floor impacts that have occurred up to time `t`. */
  impactCount: number;
  /** Exact timestamps (in seconds) of each floor impact — pass directly to `synthesize_sfx`! */
  impactTimes: number[];
  /** True during the brief ~70ms squash contact window right after an impact. */
  justHit: boolean;
  /** True once energy has dissipated and the object rests on the floor. */
  grounded: boolean;
}

export type MorphShapeKind = "circle" | "square" | "triangle" | "cross" | "diamond" | "star";

export interface MotionPhysicsPrimitives {
  /** Real damped harmonic oscillator (Remotion/Apple Spring physics). */
  spring: (
    t: number,
    opts?: {
      stiffness?: number;
      damping?: number;
      mass?: number;
      from?: number;
      to?: number;
      velocity?: number;
      delay?: number;
    }
  ) => number;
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

/** Closed-form damped harmonic oscillator spring solver. */
export function solveSpring(
  t: number,
  opts?: {
    stiffness?: number;
    damping?: number;
    mass?: number;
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

  const k = Math.max(1, opts?.stiffness ?? 180);
  const c = Math.max(0.1, opts?.damping ?? 18);
  const m = Math.max(0.1, opts?.mass ?? 1);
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

/** Exact gravity drop + damped restitution bounces with volume-preserving squash & stretch. */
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

  const t0 = Math.sqrt((2 * H) / g); // first fall time
  const vImpact0 = g * t0;

  const impactTimes: number[] = [];
  let cursor = startSec + t0;
  let vBounce = vImpact0 * e;
  impactTimes.push(Math.round(cursor * 1000) / 1000);
  for (let b = 1; b < maxBounces; b++) {
    const hopDur = (2 * vBounce) / g;
    if (hopDur < 0.04) break;
    cursor += hopDur;
    impactTimes.push(Math.round(cursor * 1000) / 1000);
    vBounce *= e;
  }

  const localT = t - startSec;
  if (localT <= 0) {
    return {
      y: H,
      vy: 0,
      squashX: 1,
      squashY: 1,
      impactCount: 0,
      impactTimes,
      justHit: false,
      grounded: false,
    };
  }

  // First drop before impact 0
  if (localT < t0) {
    const y = Math.max(0, H - 0.5 * g * localT * localT);
    const vy = -g * localT;
    const speedRatio = Math.min(1, Math.abs(vy) / Math.max(1, vImpact0));
    const stretch = 1 + 0.28 * speedRatio * speedRatio;
    return {
      y,
      vy,
      squashX: 1 / Math.sqrt(stretch),
      squashY: stretch,
      impactCount: 0,
      impactTimes,
      justHit: false,
      grounded: false,
    };
  }

  // Walk bounce arcs
  let elapsed = localT - t0;
  let v = vImpact0 * e;
  let count = 1;
  for (let b = 0; b < maxBounces; b++) {
    const hopDur = (2 * v) / g;
    if (hopDur < 0.04) {
      return {
        y: 0,
        vy: 0,
        squashX: 1,
        squashY: 1,
        impactCount: count,
        impactTimes,
        justHit: false,
        grounded: true,
      };
    }
    if (elapsed <= hopDur) {
      const y = Math.max(0, v * elapsed - 0.5 * g * elapsed * elapsed);
      const vy = v - g * elapsed;
      const energy = Math.min(1, v / Math.max(1, vImpact0));
      // Brief ~75ms contact squash right after bounce
      const squashWindow = 0.075;
      if (elapsed < squashWindow) {
        const sProg = elapsed / squashWindow;
        const squish = Math.sin(Math.PI * (1 - sProg)) * 0.42 * (0.4 + 0.6 * energy);
        const squashX = 1 + squish;
        const squashY = Math.max(0.45, 1 / squashX);
        return {
          y: y * sProg,
          vy,
          squashX,
          squashY,
          impactCount: count,
          impactTimes,
          justHit: true,
          grounded: false,
        };
      }
      // Mid-air stretch proportional to vertical speed
      const speedRatio = Math.min(1, Math.abs(vy) / Math.max(1, vImpact0));
      const stretch = 1 + 0.22 * speedRatio;
      return {
        y,
        vy,
        squashX: 1 / Math.sqrt(stretch),
        squashY: stretch,
        impactCount: count,
        impactTimes,
        justHit: false,
        grounded: false,
      };
    }
    elapsed -= hopDur;
    v *= e;
    count++;
  }

  return {
    y: 0,
    vy: 0,
    squashX: 1,
    squashY: 1,
    impactCount: count,
    impactTimes,
    justHit: false,
    grounded: true,
  };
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

/** Sample normalized polar radius at angle theta for smooth shape-to-shape morphing. */
function shapeRadiusAtAngle(shape: MorphShapeKind, theta: number): number {
  const tau = Math.PI * 2;
  const a = ((theta % tau) + tau) % tau;
  switch (shape) {
    case "circle":
      return 1.0;
    case "square": {
      const c = Math.abs(Math.cos(a));
      const s = Math.abs(Math.sin(a));
      return 0.92 / Math.max(c, s, 0.001);
    }
    case "diamond": {
      const c = Math.abs(Math.cos(a));
      const s = Math.abs(Math.sin(a));
      return 1.08 / Math.max(c + s, 0.001);
    }
    case "triangle": {
      // Equilateral triangle pointing upward (-PI/2)
      const shifted = ((a + Math.PI / 2) % tau + tau) % tau;
      const sector = (shifted % (tau / 3)) - Math.PI / 3;
      return Math.min(1.22, 0.58 / Math.max(Math.cos(sector), 0.45));
    }
    case "cross": {
      const arm = 0.36;
      const c = Math.abs(Math.cos(a));
      const s = Math.abs(Math.sin(a));
      const minCS = Math.min(c, s);
      const maxCS = Math.max(c, s);
      // Inside one of the 4 cross arms vs inner corner
      const rArm = minCS > 1e-4 ? arm / minCS : 1.05;
      const rOuter = 1.05 / Math.max(maxCS, 0.001);
      return Math.min(rOuter, rArm);
    }
    case "star": {
      const k = 5;
      const wave = 0.5 + 0.5 * Math.cos(k * (a + Math.PI / 2));
      return 0.52 + 0.62 * Math.pow(wave, 1.3);
    }
  }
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

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cw: number,
  ch: number,
  r: number
) {
  const rad = Math.max(0, Math.min(r, cw / 2, ch / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + cw, y, x + cw, y + ch, rad);
  ctx.arcTo(x + cw, y + ch, x, y + ch, rad);
  ctx.arcTo(x, y + ch, x, y, rad);
  ctx.arcTo(x, y, x + cw, y, rad);
  ctx.closePath();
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
  const { ctx, w, h, s, clamp, lerp, easeInOut } = deps;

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
    const e = easeInOut(u);
    const samples = 64;
    const rot = opts?.rotation ?? 0;

    ctx.save();
    ctx.translate(cx, cy);
    if (rot) ctx.rotate(rot);
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const theta = (i / samples) * Math.PI * 2;
      const r0 = shapeRadiusAtAngle(fromShape, theta);
      const r1 = shapeRadiusAtAngle(toShape, theta);
      const r = lerp(r0, r1, e) * radius;
      const px = Math.cos(theta) * r;
      const py = Math.sin(theta) * r;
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

    ctx.save();
    if (opts?.shadow !== false) {
      ctx.shadowColor = isLight ? "rgba(15, 23, 42, 0.22)" : "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 42 * s;
      ctx.shadowOffsetY = 18 * s;
    }
    drawRoundedRectPath(ctx, x, y, cw, ch, rad);
    ctx.fillStyle = isLight ? "#f9f9fb" : "#14161e";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();

    // Clip interior cleanly
    drawRoundedRectPath(ctx, x, y, cw, ch, rad);
    ctx.clip();

    // Header bar
    const headerH = Math.round(48 * s);
    ctx.fillStyle = isLight ? "#ffffff" : "#1a1d27";
    ctx.fillRect(x, y, cw, headerH);
    ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(255, 255, 255, 0.07)";
    ctx.fillRect(x, y + headerH - 1, cw, 1);

    // macOS traffic lights
    const dotY = y + headerH / 2;
    const dotColors = ["#ff5f57", "#febc2e", "#28c840"];
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(x + (20 + i * 18) * s, dotY, 5.2 * s, 0, Math.PI * 2);
      ctx.fillStyle = dotColors[i]!;
      ctx.fill();
    }

    if (opts?.title) {
      ctx.font = `600 ${Math.round(16 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#111827" : "#f3f4f6";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(opts.title, x + 78 * s, dotY);
    }

    let curY = y + headerH + 14 * s;
    const padX = 18 * s;

    // Optional live search bar
    if (opts?.searchText !== undefined) {
      const barH = 38 * s;
      drawRoundedRectPath(ctx, x + padX, curY, cw - padX * 2, barH, 10 * s);
      ctx.fillStyle = isLight ? "#f1f3f7" : "rgba(255, 255, 255, 0.06)";
      ctx.fill();
      ctx.strokeStyle = isLight ? "rgba(37, 99, 235, 0.35)" : "rgba(96, 165, 250, 0.45)";
      ctx.lineWidth = 1.2 * s;
      ctx.stroke();

      ctx.font = `500 ${Math.round(15 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#111827" : "#f9fafb";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const txt = opts.searchText || "";
      ctx.fillText(txt, x + padX + 14 * s, curY + barH / 2);
      if (opts.showCursorCaret) {
        const tw = ctx.measureText(txt).width;
        ctx.fillStyle = "#2563eb";
        ctx.fillRect(x + padX + 16 * s + tw, curY + 9 * s, 2 * s, barH - 18 * s);
      }
      curY += barH + 16 * s;
    }

    // Sections & live-reorderable rows
    const sections = opts?.sections ?? [];
    for (const sec of sections) {
      if (curY > y + ch - 18 * s) break;
      ctx.save();
      if (sec.dotColor) {
        ctx.beginPath();
        ctx.arc(x + padX + 4 * s, curY + 8 * s, 3.5 * s, 0, Math.PI * 2);
        ctx.fillStyle = sec.dotColor;
        ctx.fill();
      }
      ctx.font = `600 ${Math.round(12.5 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#6b7280" : "#9ca3af";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const headLabel = sec.count !== undefined ? `${sec.heading}  ${sec.count}` : sec.heading;
      ctx.fillText(headLabel, x + padX + (sec.dotColor ? 14 * s : 0), curY + 8 * s);
      if (sec.rightAction) {
        ctx.textAlign = "right";
        ctx.fillStyle = "#2563eb";
        ctx.fillText(sec.rightAction, x + cw - padX, curY + 8 * s);
      }
      ctx.restore();
      curY += 24 * s;

      for (const item of sec.items) {
        const rowH = 38 * s;
        const ry = curY + (item.yOffsetPx ?? 0) * s;
        if (item.highlighted) {
          drawRoundedRectPath(ctx, x + padX - 6 * s, ry, cw - (padX - 6 * s) * 2, rowH, 8 * s);
          ctx.fillStyle = isLight ? "rgba(37, 99, 235, 0.1)" : "rgba(59, 130, 246, 0.18)";
          ctx.fill();
        }
        if (item.dotColor) {
          ctx.beginPath();
          ctx.arc(x + padX + 6 * s, ry + rowH / 2, 4 * s, 0, Math.PI * 2);
          ctx.fillStyle = item.dotColor;
          ctx.fill();
        }
        ctx.font = `${item.highlighted ? 600 : 500} ${Math.round(14.5 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isLight ? "#111827" : "#f3f4f6";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(item.label, x + padX + (item.dotColor ? 18 * s : 4 * s), ry + rowH / 2);

        let rightEdge = x + cw - padX;
        if (item.shortcut) {
          ctx.font = `600 ${Math.round(11.5 * s)}px ${MONO_FONT}`;
          const sw = ctx.measureText(item.shortcut).width + 12 * s;
          drawRoundedRectPath(ctx, rightEdge - sw, ry + 8 * s, sw, rowH - 16 * s, 5 * s);
          ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.06)" : "rgba(255, 255, 255, 0.08)";
          ctx.fill();
          ctx.fillStyle = isLight ? "#64748b" : "#94a3b8";
          ctx.textAlign = "center";
          ctx.fillText(item.shortcut, rightEdge - sw / 2, ry + rowH / 2 + 0.5 * s);
          rightEdge -= sw + 10 * s;
        }
        if (item.meta) {
          ctx.font = `500 ${Math.round(12 * s)}px ${MONO_FONT}`;
          ctx.fillStyle = isLight ? "#9ca3af" : "#6b7280";
          ctx.textAlign = "right";
          ctx.fillText(item.meta, rightEdge, ry + rowH / 2);
        }
        curY += rowH + 2 * s;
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
    const dotR = (opts?.dotRadius ?? 2.4) * s;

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

    // Smooth vortex convergence: particles spiral inward and morph into crisp white glyph
    const eased = 1 - Math.pow(1 - u, 3);
    const chaos = 1 - eased;

    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i]!;
      const angle0 = pt.seed * Math.PI * 2;
      const orbitR = (0.35 + 0.65 * deterministicHash(i * 31 + 7)) * spread * chaos;
      const theta = angle0 + swirlTurns * Math.PI * 2 * chaos;
      const px = cx + pt.tx * (0.25 + 0.75 * eased) + Math.cos(theta) * orbitR;
      const py = cy + pt.ty * (0.25 + 0.75 * eased) + Math.sin(theta) * orbitR * 0.62;
      ctx.fillStyle = u > 0.78 ? color : palette[i % palette.length]!;
      ctx.globalAlpha = clamp(0.25 + 0.75 * u, 0.25, 1);
      ctx.beginPath();
      ctx.arc(px, py, dotR * (0.75 + 0.55 * chaos), 0, Math.PI * 2);
      ctx.fill();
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

  return {
    spring: solveSpring,
    bouncePhysics: solveBouncePhysics,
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
