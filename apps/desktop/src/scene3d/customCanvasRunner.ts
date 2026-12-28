import {
  assertSafeSandboxKey,
  compileMotionTemplateToCode,
  FORBIDDEN_SANDBOX_PROPERTY_NAMES,
  instrumentCustomCanvasCode,
  isMotionTemplateId,
  SANDBOX_KEY_GUARD_PARAM,
  SANDBOX_SHADOWED_GLOBALS,
  type OverlayClip,
} from "@video-editor/shared";
import {
  createMotionEffectsPrimitives,
  type MotionEffectsPrimitives,
} from "./motionEffectsToolkit";
import {
  createNarrativePrimitives,
  type NarrativePrimitives,
} from "./narrativeToolkit";
import {
  createMotionPhysicsPrimitives,
  withAlpha,
  type MotionPhysicsPrimitives,
} from "./motionPhysicsToolkit";
export { withAlpha };

const CJK_SANS =
  '"Google Sans Flex Variable", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
const EDITORIAL_SERIF =
  '"Songti SC", "Noto Serif CJK SC", Georgia, "Times New Roman", serif';
const MONO_FONT =
  '"SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace';

export interface EditorialMotionToolkit
  extends MotionEffectsPrimitives,
    NarrativePrimitives,
    MotionPhysicsPrimitives {
  s: number;
  clamp: (v: number, lo?: number, hi?: number) => number;
  lerp: (a: number, b: number, t: number) => number;
  easeOut: (x: number) => number;
  easeInOut: (x: number) => number;
  easeBack: (x: number) => number;
  stage: (t: number, startSec: number, durSec: number) => number;
  paperBg: (
    tone?: "charcoal" | "emerald_dark" | "warm_paper" | "editorial_navy" | "crimson_noir"
  ) => void;
  photoCard: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    opts?: {
      assetId?: string;
      title?: string;
      subtitle?: string;
      angleDeg?: number;
      progress?: number;
      bg?: string;
      emblem?: "globe" | "pin" | "spark" | "shield" | "scale" | "gavel" | "chart" | "play";
      emblemColor?: string;
      captionBg?: string;
      captionColor?: string;
    }
  ) => void;
  image: (
    assetId: string,
    x: number,
    y: number,
    cw: number,
    ch: number,
    opts?: { radius?: number; borderColor?: string; alpha?: number; fit?: "cover" | "contain" }
  ) => boolean;
  timelineRibbon: (
    events: Array<{ year: string; label: string; highlight?: boolean }>,
    x: number,
    y: number,
    width: number,
    progress: number,
    opts?: { theme?: "dark" | "paper"; accentColor?: string }
  ) => void;
  splitCard: (
    left: { title: string; subtitle?: string; assetId?: string; bg?: string; badge?: string },
    right: { title: string; subtitle?: string; assetId?: string; bg?: string; badge?: string },
    progress: number,
    opts?: { topMargin?: number; bottomMargin?: number; dividerColor?: string }
  ) => void;
  metricCallout: (
    value: string | number,
    label: string,
    x: number,
    y: number,
    progress: number,
    opts?: { sublabel?: string; color?: string; theme?: "dark" | "paper"; align?: CanvasTextAlign }
  ) => void;
  calloutArrow: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    progress: number,
    opts?: { color?: string; curve?: number; width?: number }
  ) => void;
  quoteStrips: (
    lines: string[],
    x: number,
    y: number,
    progress: number,
    opts?: {
      fontSize?: number;
      highlightColor?: string;
      paperColor?: string;
      textColor?: string;
      angleDeg?: number;
      lineGap?: number;
    }
  ) => void;
  rotaryDial: (
    cx: number,
    cy: number,
    radius: number,
    opts?: {
      angleDeg?: number;
      labels?: Array<{ angleDeg: number; text: string; active?: boolean; danger?: boolean }>;
      ticks?: number;
      glowColor?: string;
    }
  ) => void;
  stamp: (
    text: string,
    x: number,
    y: number,
    progress: number,
    opts?: {
      color?: string;
      bgColor?: string;
      angleDeg?: number;
      fontSize?: number;
    }
  ) => void;
  editorialText: (
    lines: Array<{
      text: string;
      delay?: number;
      size?: number;
      weight?: number;
      color?: string;
      serif?: boolean;
      highlight?: string;
    }>,
    x: number,
    y: number,
    t: number,
    opts?: { align?: CanvasTextAlign; lineGap?: number }
  ) => void;
  dataChart: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    opts?: {
      title?: string;
      subtitle?: string;
      unit?: string;
      kind?: "bar" | "line";
      items?: Array<{ label: string; value: number; highlight?: boolean; note?: string; color?: string }>;
      series?: Array<{ name: string; color?: string; values: number[] }>;
      labels?: string[];
      progress?: number;
      theme?: "dark" | "paper" | "light";
      barColor?: string;
      highlightColor?: string;
      smooth?: boolean;
    }
  ) => void;
  chapterRail: (
    chapters: string[],
    activeIndex: number,
    overallProgress: number,
    opts?: { theme?: "dark" | "paper"; accentColor?: string }
  ) => void;
  drawEmblem: (
    kind: "globe" | "pin" | "spark" | "shield" | "scale" | "gavel" | "chart" | "play",
    cx: number,
    cy: number,
    size: number,
    color?: string
  ) => void;
  /** Phase 3 Ai/Ae Trim-Path vector SVG draw-on animation (0..100 viewBox paths) */
  svgDrawOn: (
    paths: string[],
    cx: number,
    cy: number,
    size: number,
    progress: number,
    opts?: {
      label?: string;
      sublabel?: string;
      strokeColor?: string;
      strokeWidth?: number;
      fillResolve?: boolean;
      backdropDim?: number;
    }
  ) => void;
  /**
   * Studio-grade word-timed caption renderer (Clean frosted glass, Pop kinetic highlight, Cinema film subtitle).
   * Declarative & versioned so caption typography upgrades automatically across all saved projects.
   */
  wordCaption: (
    words: Array<{ word: string; relStart: number; relEnd: number }>,
    t: number,
    dur: number,
    opts?: {
      style?: "clean" | "pop" | "cinema" | "bilingual";
      yNorm?: number;
      accentColor?: string;
    }
  ) => void;
}

type CompiledRenderFn = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dur: number,
  p: number,
  accent: string,
  fx: EditorialMotionToolkit,
  keyGuard: typeof assertSafeSandboxKey,
  ...shadowedGlobals: undefined[]
) => void;

const SHADOWED_UNDEFINED_ARGS: undefined[] = SANDBOX_SHADOWED_GLOBALS.map(() => undefined);
const MAX_COMPILE_CACHE_ENTRIES = 256;
const compileCache = new Map<string, CompiledRenderFn | null>();

function setCompileCacheEntry(code: string, fn: CompiledRenderFn | null): void {
  if (compileCache.has(code)) {
    compileCache.delete(code);
  } else if (compileCache.size >= MAX_COMPILE_CACHE_ENTRIES) {
    const oldest = compileCache.keys().next().value;
    if (oldest !== undefined) compileCache.delete(oldest);
  }
  compileCache.set(code, fn);
}

const sandboxedCtxCache = new WeakMap<
  CanvasRenderingContext2D,
  { w: number; h: number; proxy: CanvasRenderingContext2D }
>();

/**
 * Wrap the live CanvasRenderingContext2D in a cached locked Proxy so `custom_canvas` code
 * can call all Canvas2D drawing APIs at 60fps with zero per-frame allocations while NEVER
 * accessing the host `HTMLCanvasElement`, `ownerDocument`, `defaultView`, DOM nodes, or
 * prototype/constructor chains.
 */
function createSandboxedCanvasContext(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number
): CanvasRenderingContext2D {
  const cached = sandboxedCtxCache.get(ctx);
  if (cached && cached.w === w && cached.h === h) {
    return cached.proxy;
  }
  const safeCanvasMeta = Object.freeze(Object.assign(Object.create(null), { width: w, height: h }));
  const boundFnCache = new Map<string, (...args: unknown[]) => unknown>();

  const proxy = new Proxy(ctx, {
    get(target, prop) {
      if (typeof prop === "symbol") return undefined;
      if (prop === "canvas") return safeCanvasMeta;
      if (FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(prop)) {
        throw new Error(`Blocked unsafe canvas property '${prop}'`);
      }
      const val = (target as unknown as Record<string, unknown>)[prop];
      if (typeof val === "function") {
        let bound = boundFnCache.get(prop);
        if (!bound) {
          bound = (...args: unknown[]) => {
            const ret = (val as (...a: unknown[]) => unknown).apply(target, args);
            if (
              ret &&
              typeof ret === "object" &&
              (typeof Node !== "undefined" && ret instanceof Node)
            ) {
              return undefined;
            }
            return ret;
          };
          boundFnCache.set(prop, bound);
        }
        return bound;
      }
      return val;
    },
    set(target, prop, value) {
      if (typeof prop === "symbol" || prop === "canvas" || FORBIDDEN_SANDBOX_PROPERTY_NAMES.has(prop)) {
        return false;
      }
      (target as unknown as Record<string, unknown>)[prop] = value;
      return true;
    },
    getPrototypeOf() {
      return null;
    },
  });
  sandboxedCtxCache.set(ctx, { w, h, proxy });
  return proxy;
}

function compileRenderCode(code: string): CompiledRenderFn | null {
  if (compileCache.has(code)) {
    return compileCache.get(code) ?? null;
  }
  const trimmed = code.trim();
  const sandbox = instrumentCustomCanvasCode(trimmed);
  if (!sandbox.ok) {
    console.warn(`[OpenVideo CustomCanvas] sandbox blocked render_code: ${sandbox.reason}`);
    setCompileCacheEntry(code, null);
    return null;
  }
  try {
    const fn = new Function(
      "ctx",
      "w",
      "h",
      "t",
      "dur",
      "p",
      "accent",
      "fx",
      SANDBOX_KEY_GUARD_PARAM,
      ...SANDBOX_SHADOWED_GLOBALS,
      `"use strict";\n${sandbox.code}`
    ) as CompiledRenderFn;
    setCompileCacheEntry(code, fn);
    return fn;
  } catch (err) {
    console.warn("[OpenVideo CustomCanvas] compile error:", err);
    setCompileCacheEntry(code, null);
    return null;
  }
}

function createToolkit(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  accent: string,
  assetImages?: Map<string, HTMLImageElement>
): EditorialMotionToolkit {
  const s = Math.min(w, h) / 1080;
  const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
  const easeOut = (x: number) => {
    const c = clamp(x);
    return 1 - Math.pow(1 - c, 3);
  };
  const easeInOut = (x: number) => {
    const c = clamp(x);
    return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
  };
  const easeBack = (x: number) => {
    const c = clamp(x);
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
  };
  const stage = (t: number, startSec: number, durSec: number) =>
    clamp((t - startSec) / Math.max(0.05, durSec));

  const drawEmblem: EditorialMotionToolkit["drawEmblem"] = (
    kind,
    cx,
    cy,
    size,
    color = "#e4e4e7"
  ) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const r = size * 0.5;

    if (kind === "globe") {
      ctx.lineWidth = Math.max(2, r * 0.1);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.42, r * 0.82, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.82, 0);
      ctx.lineTo(r * 0.82, 0);
      ctx.moveTo(-r * 0.68, -r * 0.42);
      ctx.lineTo(r * 0.68, -r * 0.42);
      ctx.moveTo(-r * 0.68, r * 0.42);
      ctx.lineTo(r * 0.68, r * 0.42);
      ctx.stroke();
    } else if (kind === "pin") {
      ctx.beginPath();
      ctx.arc(0, -r * 0.24, r * 0.52, Math.PI, 0, false);
      ctx.quadraticCurveTo(r * 0.52, r * 0.22, 0, r * 0.86);
      ctx.quadraticCurveTo(-r * 0.52, r * 0.22, -r * 0.52, -r * 0.24);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#0b0d14";
      ctx.beginPath();
      ctx.arc(0, -r * 0.24, r * 0.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === "spark") {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const rad = i % 2 === 0 ? r * 0.88 : r * 0.26;
        const ang = (i * Math.PI) / 4 - Math.PI / 2;
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    } else if (kind === "chart") {
      const bars = [0.42, 0.72, 0.56, 0.92];
      const bw = r * 0.28;
      bars.forEach((hFrac, idx) => {
        const bx = -r * 0.74 + idx * r * 0.4;
        const bh = r * 1.4 * hFrac;
        ctx.beginPath();
        ctx.roundRect(bx, r * 0.74 - bh, bw, bh, r * 0.06);
        ctx.fill();
      });
    } else if (kind === "play") {
      ctx.beginPath();
      ctx.moveTo(-r * 0.42, -r * 0.62);
      ctx.lineTo(r * 0.66, 0);
      ctx.lineTo(-r * 0.42, r * 0.62);
      ctx.closePath();
      ctx.fill();
    } else if (kind === "gavel") {
      ctx.rotate(-0.55);
      ctx.beginPath();
      ctx.roundRect(-r * 0.58, -r * 0.38, r * 1.16, r * 0.46, r * 0.1);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-r * 0.12, r * 0.04, r * 0.24, r * 0.92, r * 0.08);
      ctx.fill();
      ctx.rotate(0.55);
      ctx.beginPath();
      ctx.roundRect(-r * 0.58, r * 0.66, r * 1.16, r * 0.18, r * 0.06);
      ctx.fill();
    } else if (kind === "shield") {
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.88);
      ctx.lineTo(r * 0.74, -r * 0.58);
      ctx.bezierCurveTo(r * 0.74, r * 0.24, r * 0.34, r * 0.68, 0, r * 0.9);
      ctx.bezierCurveTo(-r * 0.34, r * 0.68, -r * 0.74, r * 0.24, -r * 0.74, -r * 0.58);
      ctx.closePath();
      ctx.lineWidth = Math.max(2, r * 0.14);
      ctx.stroke();
      ctx.globalAlpha *= 0.2;
      ctx.fill();
    } else if (kind === "scale") {
      ctx.lineWidth = Math.max(2, r * 0.1);
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.76);
      ctx.lineTo(0, r * 0.76);
      ctx.moveTo(-r * 0.48, r * 0.76);
      ctx.lineTo(r * 0.48, r * 0.76);
      ctx.moveTo(-r * 0.72, -r * 0.44);
      ctx.lineTo(r * 0.72, -r * 0.44);
      ctx.stroke();
      for (const side of [-1, 1]) {
        const px = side * r * 0.66;
        ctx.beginPath();
        ctx.moveTo(px, -r * 0.44);
        ctx.lineTo(px - r * 0.22, r * 0.12);
        ctx.moveTo(px, -r * 0.44);
        ctx.lineTo(px + r * 0.22, r * 0.12);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, r * 0.12, r * 0.24, 0, Math.PI);
        ctx.fill();
      }
    }

    ctx.restore();
  };

  const paperBg: EditorialMotionToolkit["paperBg"] = (tone = "charcoal") => {
    const palettes: Record<
      string,
      { c0: string; c1: string; grid: string; grain: string }
    > = {
      charcoal: {
        c0: "#202226",
        c1: "#0c0d10",
        grid: "rgba(255,255,255,0.032)",
        grain: "rgba(255,255,255,0.04)",
      },
      emerald_dark: {
        c0: "#23382e",
        c1: "#0c1411",
        grid: "rgba(180,240,210,0.04)",
        grain: "rgba(255,255,255,0.038)",
      },
      warm_paper: {
        c0: "#f4efe4",
        c1: "#e2dac8",
        grid: "rgba(35,30,22,0.045)",
        grain: "rgba(30,24,18,0.036)",
      },
      light_paper: {
        c0: "#f8fafc",
        c1: "#e8edf5",
        grid: "rgba(15,23,42,0.042)",
        grain: "rgba(15,23,42,0.025)",
      },
      editorial_navy: {
        c0: "#1c283b",
        c1: "#0a0f18",
        grid: "rgba(148,187,255,0.04)",
        grain: "rgba(255,255,255,0.035)",
      },
      crimson_noir: {
        c0: "#2b161a",
        c1: "#0c090b",
        grid: "rgba(248,113,113,0.04)",
        grain: "rgba(255,255,255,0.038)",
      },
    };
    const normTone = String(tone || "charcoal").trim().toLowerCase();
    const resolvedKey =
      normTone === "warm" || normTone === "cream" || normTone === "ivory" || normTone === "parchment" || normTone === "paper" || normTone === "warm_paper"
        ? "warm_paper"
        : normTone === "light" || normTone === "white" || normTone === "clean" || normTone === "light_paper"
        ? "light_paper"
        : normTone === "navy" || normTone === "editorial" || normTone === "editorial_navy"
        ? "editorial_navy"
        : normTone === "emerald" || normTone === "emerald_dark"
        ? "emerald_dark"
        : normTone === "crimson" || normTone === "noir" || normTone === "crimson_noir"
        ? "crimson_noir"
        : "charcoal";
    const pal = palettes[resolvedKey] ?? palettes.charcoal!;

    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.44,
      Math.min(w, h) * 0.06,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.72
    );
    grad.addColorStop(0, pal.c0);
    grad.addColorStop(1, pal.c1);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle editorial drafting grid
    ctx.save();
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = Math.max(1, 1 * s);
    const step = Math.round(72 * s);
    for (let gx = step; gx < w; gx += step) {
      ctx.beginPath();
      ctx.moveTo(gx + 0.5, 0);
      ctx.lineTo(gx + 0.5, h);
      ctx.stroke();
    }
    for (let gy = step; gy < h; gy += step) {
      ctx.beginPath();
      ctx.moveTo(0, gy + 0.5);
      ctx.lineTo(w, gy + 0.5);
      ctx.stroke();
    }

    // Deterministic tactile paper/film specks (zero Math.random!)
    ctx.fillStyle = pal.grain;
    for (let i = 0; i < 160; i++) {
      const rx = Math.abs(Math.sin(i * 12.9898 + 1.23) * 43758.5453) % 1;
      const ry = Math.abs(Math.sin(i * 78.233 + 4.56) * 19283.1234) % 1;
      const sz = (1 + (i % 2)) * s;
      ctx.fillRect(rx * w, ry * h, sz, sz);
    }
    ctx.restore();
  };

  const photoCard: EditorialMotionToolkit["photoCard"] = (
    x,
    y,
    cw,
    ch,
    opts = {}
  ) => {
    const prog = easeOut(opts.progress ?? 1);
    if (prog <= 0.01) return;
    const angle = ((opts.angleDeg ?? -2) * Math.PI) / 180;
    const framePad = Math.round(14 * s);
    const bottomPad = opts.title
      ? Math.round((opts.subtitle ? 70 : 50) * s)
      : framePad;
    const slideY = (1 - prog) * 44 * s;

    ctx.save();
    ctx.globalAlpha *= clamp(prog * 1.4);
    ctx.translate(x, y + slideY);
    ctx.rotate(angle * (0.6 + 0.4 * prog));
    ctx.scale(0.92 + 0.08 * prog, 0.92 + 0.08 * prog);

    // Realistic archival card shadow + cream paper frame
    ctx.shadowColor = "rgba(0, 0, 0, 0.52)";
    ctx.shadowBlur = 32 * s;
    ctx.shadowOffsetY = 14 * s;
    ctx.fillStyle = "#f4f0e6";
    ctx.beginPath();
    ctx.roundRect(-cw / 2, -ch / 2, cw, ch, 4 * s);
    ctx.fill();
    ctx.shadowColor = "transparent";

    // Inner photo artwork area
    const ix = -cw / 2 + framePad;
    const iy = -ch / 2 + framePad;
    const iw = cw - framePad * 2;
    const ih = ch - framePad - bottomPad;
    const innerGrad = ctx.createLinearGradient(ix, iy, ix + iw, iy + ih);
    innerGrad.addColorStop(0, opts.bg || "#252932");
    innerGrad.addColorStop(1, "#12151b");
    ctx.fillStyle = innerGrad;
    ctx.fillRect(ix, iy, iw, ih);

    // Subtle editorial diagonal hatch inside card
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1 * s;
    ctx.strokeRect(ix + 1, iy + 1, iw - 2, ih - 2);

    const drawCoverImage = (
      img: HTMLImageElement,
      dx: number,
      dy: number,
      dw: number,
      dh: number
    ) => {
      const iw0 = img.naturalWidth || img.width;
      const ih0 = img.naturalHeight || img.height;
      if (iw0 <= 0 || ih0 <= 0) return;
      const sc = Math.max(dw / iw0, dh / ih0);
      const rw = iw0 * sc;
      const rh = ih0 * sc;
      ctx.save();
      ctx.beginPath();
      ctx.rect(dx, dy, dw, dh);
      ctx.clip();
      ctx.drawImage(img, dx + (dw - rw) / 2, dy + (dh - rh) / 2, rw, rh);
      ctx.restore();
    };

    const loadedPhoto = opts.assetId ? assetImages?.get(opts.assetId) : undefined;
    if (loadedPhoto && loadedPhoto.complete && loadedPhoto.naturalWidth > 0) {
      drawCoverImage(loadedPhoto, ix, iy, iw, ih);
    } else if (opts.emblem) {
      drawEmblem(
        opts.emblem,
        ix + iw / 2,
        iy + ih / 2,
        Math.min(iw, ih) * 0.56,
        opts.emblemColor || "#f4f0e6"
      );
    }

    // Floating editorial label strip at bottom of polaroid
    if (opts.title) {
      const stripY = iy + ih + (opts.subtitle ? bottomPad * 0.36 : bottomPad * 0.52);
      ctx.font = `800 ${Math.round(24 * s)}px ${CJK_SANS}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = opts.captionColor || "#18181b";
      ctx.fillText(opts.title, 0, stripY);
      if (opts.subtitle) {
        ctx.font = `600 ${Math.round(15 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = "#52525b";
        ctx.fillText(opts.subtitle, 0, stripY + 24 * s);
      }
    }

    // Translucent masking tape accent at top edge
    ctx.fillStyle = "rgba(232, 224, 200, 0.45)";
    ctx.fillRect(-34 * s, -ch / 2 - 8 * s, 68 * s, 18 * s);
    ctx.restore();
  };

  const quoteStrips: EditorialMotionToolkit["quoteStrips"] = (
    lines,
    x,
    y,
    progress,
    opts = {}
  ) => {
    const fpx = Math.round((opts.fontSize ?? 30) * s);
    const gap = Math.round((opts.lineGap ?? 14) * s);
    const angle = ((opts.angleDeg ?? -0.8) * Math.PI) / 180;
    const padX = Math.round(18 * s);
    const padY = Math.round(11 * s);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.font = `italic 700 ${fpx}px ${EDITORIAL_SERIF}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    lines.forEach((line, idx) => {
      const lp = easeOut(clamp((progress * lines.length - idx * 0.72) / 0.85));
      if (lp <= 0.01) return;
      const tw = ctx.measureText(line).width;
      const boxW = tw + padX * 2;
      const boxH = fpx + padY * 2;
      const ly = idx * (boxH + gap);
      const slideX = (1 - lp) * -28 * s;

      ctx.save();
      ctx.globalAlpha *= clamp(lp * 1.3);
      ctx.shadowColor = "rgba(0,0,0,0.42)";
      ctx.shadowBlur = 16 * s;
      ctx.shadowOffsetY = 6 * s;
      ctx.fillStyle = opts.paperColor || "#ebe7dc";
      ctx.fillRect(slideX, ly, boxW, boxH);
      ctx.shadowColor = "transparent";

      // Animated yellow/amber marker highlighter sweep behind text
      const hlProg = easeInOut(clamp((lp - 0.25) / 0.75));
      if (hlProg > 0) {
        ctx.fillStyle = opts.highlightColor || "rgba(250, 204, 21, 0.34)";
        ctx.fillRect(slideX + padX * 0.6, ly + boxH * 0.16, (tw + padX * 0.8) * hlProg, boxH * 0.68);
      }

      ctx.fillStyle = opts.textColor || "#18181b";
      ctx.fillText(line, slideX + padX, ly + boxH * 0.52);
      ctx.restore();
    });

    ctx.restore();
  };

  const rotaryDial: EditorialMotionToolkit["rotaryDial"] = (
    cx,
    cy,
    radius,
    opts = {}
  ) => {
    const angleRad = ((opts.angleDeg ?? -135) * Math.PI) / 180;
    const ticks = opts.ticks ?? 36;
    const glow = opts.glowColor || accent;

    ctx.save();
    ctx.translate(cx, cy);

    // Outer calibrated arc & tick marks
    for (let i = 0; i < ticks; i++) {
      const a = -Math.PI * 1.15 + (i / Math.max(1, ticks - 1)) * Math.PI * 1.3;
      const isMajor = i % 6 === 0;
      const r0 = radius * (isMajor ? 1.12 : 1.16);
      const r1 = radius * (isMajor ? 1.28 : 1.23);
      ctx.strokeStyle = isMajor ? "rgba(244,244,245,0.52)" : "rgba(244,244,245,0.22)";
      ctx.lineWidth = (isMajor ? 2.5 : 1.3) * s;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }

    // Outer dark recessed bezel + drop shadow
    ctx.shadowColor = "rgba(0,0,0,0.68)";
    ctx.shadowBlur = 42 * s;
    ctx.shadowOffsetY = 18 * s;
    const bezelGrad = ctx.createLinearGradient(-radius, -radius, radius, radius);
    bezelGrad.addColorStop(0, "#3a3f46");
    bezelGrad.addColorStop(0.5, "#171a1e");
    bezelGrad.addColorStop(1, "#090b0d");
    ctx.fillStyle = bezelGrad;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = "transparent";

    // Specular metallic rim highlight
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 2.2 * s;
    ctx.beginPath();
    ctx.arc(0, 0, radius - 1.5 * s, 0, Math.PI * 2);
    ctx.stroke();

    // Inner brushed machined knob face
    const innerR = radius * 0.82;
    const faceGrad = ctx.createRadialGradient(
      -innerR * 0.35,
      -innerR * 0.35,
      innerR * 0.1,
      0,
      0,
      innerR
    );
    faceGrad.addColorStop(0, "#3b4149");
    faceGrad.addColorStop(0.65, "#191c21");
    faceGrad.addColorStop(1, "#0d0f12");
    ctx.fillStyle = faceGrad;
    ctx.beginPath();
    ctx.arc(0, 0, innerR, 0, Math.PI * 2);
    ctx.fill();

    // Rotating raised grip ridge + indicator bar
    ctx.save();
    ctx.rotate(angleRad);
    const barGrad = ctx.createLinearGradient(0, -radius * 0.24, 0, radius * 0.24);
    barGrad.addColorStop(0, "#505660");
    barGrad.addColorStop(0.5, "#23272d");
    barGrad.addColorStop(1, "#0f1114");
    ctx.fillStyle = barGrad;
    ctx.shadowColor = "rgba(0,0,0,0.55)";
    ctx.shadowBlur = 12 * s;
    ctx.beginPath();
    ctx.roundRect(-radius * 0.2, -radius * 0.2, radius * 1.12, radius * 0.4, radius * 0.2);
    ctx.fill();
    ctx.shadowColor = "transparent";

    // Bright machined indicator notch at tip
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.roundRect(radius * 0.46, -radius * 0.05, radius * 0.38, radius * 0.1, radius * 0.05);
    ctx.fill();

    // Center metallic dome cap
    const capGrad = ctx.createRadialGradient(-8 * s, -8 * s, 2 * s, 0, 0, radius * 0.28);
    capGrad.addColorStop(0, "#525864");
    capGrad.addColorStop(1, "#181b20");
    ctx.fillStyle = capGrad;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Optional stage labels around the dial
    if (opts.labels) {
      for (const lbl of opts.labels) {
        const la = (lbl.angleDeg * Math.PI) / 180;
        const lx = Math.cos(la) * radius * 1.44;
        const ly = Math.sin(la) * radius * 1.44;
        const fpx = Math.round((lbl.active ? 38 : 26) * s);
        ctx.font = `800 ${fpx}px ${CJK_SANS}`;
        ctx.textAlign = Math.cos(la) < -0.25 ? "right" : Math.cos(la) > 0.25 ? "left" : "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = lbl.danger
          ? "#ef4444"
          : lbl.active
          ? "#f4f4f5"
          : "rgba(244,244,245,0.45)";
        ctx.fillText(lbl.text, lx, ly);
      }
    }

    ctx.restore();
  };

  const stamp: EditorialMotionToolkit["stamp"] = (
    text,
    x,
    y,
    progress,
    opts = {}
  ) => {
    const raw = clamp(progress);
    if (raw <= 0.01) return;
    const slam = easeBack(raw);
    const scale = lerp(1.85, 1.0, slam);
    const fpx = Math.round((opts.fontSize ?? 36) * s);
    const angle = ((opts.angleDeg ?? -4) * Math.PI) / 180;
    const bg = opts.bgColor || "#b91c1c";
    const fg = opts.color || "#fef2f2";

    ctx.save();
    ctx.globalAlpha *= clamp(raw * 2.2);
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(scale, scale);

    ctx.font = `900 ${fpx}px ${CJK_SANS}`;
    const tw = ctx.measureText(text).width;
    const padX = Math.round(22 * s);
    const padY = Math.round(12 * s);
    const bw = tw + padX * 2;
    const bh = fpx + padY * 2;

    ctx.shadowColor = "rgba(0,0,0,0.48)";
    ctx.shadowBlur = 18 * s;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 6 * s);
    ctx.fill();
    ctx.shadowColor = "transparent";

    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.roundRect(-bw / 2 + 4 * s, -bh / 2 + 4 * s, bw - 8 * s, bh - 8 * s, 4 * s);
    ctx.stroke();

    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 0, 2 * s);
    ctx.restore();
  };

  const editorialText: EditorialMotionToolkit["editorialText"] = (
    lines,
    x,
    y,
    t,
    opts = {}
  ) => {
    const align = opts.align || "left";
    const gap = Math.round((opts.lineGap ?? 14) * s);
    let curY = y;

    ctx.save();
    ctx.textAlign = align;
    ctx.textBaseline = "top";
    for (const ln of lines) {
      const lp = easeOut(stage(t, ln.delay ?? 0, 0.42));
      const fpx = Math.round((ln.size ?? 44) * s);
      if (lp > 0.01) {
        ctx.save();
        ctx.globalAlpha *= lp;
        const dy = (1 - lp) * 18 * s;
        ctx.font = `${ln.weight ?? 800} ${fpx}px ${ln.serif ? EDITORIAL_SERIF : CJK_SANS}`;
        if (ln.highlight) {
          const tw = ctx.measureText(ln.text).width;
          const hx = align === "center" ? x - tw / 2 : align === "right" ? x - tw : x;
          ctx.fillStyle = ln.highlight;
          ctx.fillRect(hx - 8 * s, curY + dy - 2 * s, tw + 16 * s, fpx + 6 * s);
        }
        ctx.fillStyle = ln.color || "#f4f4f5";
        ctx.fillText(ln.text, x, curY + dy);
        ctx.restore();
      }
      curY += fpx + gap;
    }
    ctx.restore();
  };

  const dataChart: EditorialMotionToolkit["dataChart"] = (
    x,
    y,
    cw,
    ch,
    opts = {}
  ) => {
    const safeOpts = opts && typeof opts === "object" ? opts : {};
    const safeOptsAny = safeOpts as Record<string, unknown>;
    const items = Array.isArray(safeOpts.items)
      ? safeOpts.items.map((it) => {
          const itAny = it as unknown as Record<string, unknown>;
          return {
            label: String(it?.label ?? itAny?.name ?? ""),
            value: Number.isFinite(Number(it?.value)) ? Number(it.value) : 0,
            highlight: Boolean(it?.highlight),
            color: typeof itAny?.color === "string" && itAny.color.trim() ? itAny.color.trim() : undefined,
            note: it?.note,
          };
        })
      : [];
    const normalizedSeries = Array.isArray(safeOpts.series)
      ? safeOpts.series.map((sr) => {
          const srAny = sr as unknown as Record<string, unknown>;
          const rawVals = Array.isArray(sr?.values)
            ? sr.values
            : Array.isArray(srAny?.data)
            ? (srAny.data as unknown[])
            : [];
          return {
            name: String(sr?.name ?? srAny?.label ?? ""),
            color: typeof sr?.color === "string" ? sr.color : undefined,
            values: rawVals.map(Number).filter(Number.isFinite),
          };
        })
      : [];
    const rawLabels = Array.isArray(safeOptsAny.labels)
      ? (safeOptsAny.labels as unknown[]).map((l) => String(l ?? ""))
      : [];
    const maxSeriesLen = normalizedSeries.reduce((m, sr) => Math.max(m, sr.values.length), 0);
    const isPaper = safeOpts.theme === "paper" || safeOpts.theme === "light";
    const fg = isPaper ? "#18181b" : "#f4f4f5";
    const sub = isPaper ? "#52525b" : "#a1a1aa";
    const grid = isPaper ? "rgba(24,24,27,0.12)" : "rgba(255,255,255,0.1)";
    const prog = easeOut(clamp(Number.isFinite(Number(safeOpts.progress)) ? Number(safeOpts.progress) : 1));
    const primaryAccent = safeOpts.highlightColor || accent || "#6ea8fe";

    const cardR = Math.max(0, Math.min(14 * s, cw / 2, ch / 2));
    ctx.save();
    // Card container with crisp subtle elevation
    ctx.save();
    ctx.shadowColor = isPaper ? "rgba(15,23,42,0.12)" : "rgba(0,0,0,0.38)";
    ctx.shadowBlur = 28 * s;
    ctx.shadowOffsetY = 12 * s;
    ctx.fillStyle = isPaper ? "rgba(255,255,255,0.92)" : "rgba(15,18,24,0.86)";
    ctx.beginPath();
    if (cw > 0 && ch > 0) ctx.roundRect(x, y, cw, ch, cardR);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = isPaper ? "rgba(24,24,27,0.12)" : "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1.4 * s;
    ctx.beginPath();
    if (cw > 0 && ch > 0) ctx.roundRect(x, y, cw, ch, cardR);
    ctx.stroke();

    const pad = 28 * s;
    let topOffset = pad;
    const headerMaxW = Math.max(80 * s, cw - pad * 2);
    if (safeOpts.title) {
      ctx.font = `800 ${Math.round(28 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = fg;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(String(safeOpts.title), x + pad, y + topOffset, headerMaxW);
      topOffset += 38 * s;
    }
    if (safeOpts.subtitle) {
      ctx.font = `500 ${Math.round(17 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = sub;
      ctx.fillText(String(safeOpts.subtitle), x + pad, y + topOffset, headerMaxW);
      topOffset += 30 * s;
    }

    const plotX = x + pad + (safeOpts.kind === "line" ? 56 * s : 0);
    const plotY = y + topOffset + 22 * s;
    const plotW = cw - pad * 2 - (safeOpts.kind === "line" ? 76 * s : 0);
    const plotH = Math.max(60 * s, ch - topOffset - pad - 60 * s);
    const allSeriesVals = normalizedSeries.flatMap((sr) => sr.values);
    const allVals = [...items.map((it) => it.value), ...allSeriesVals];
    const minVal = Math.min(0, ...(allVals.length ? allVals : [0]));
    const maxVal = Math.max(minVal < 0 ? 0 : 1, ...(allVals.length ? allVals : [1]));
    const span = Math.max(1e-6, maxVal - minVal);
    const yAtVal = (val: number) => plotY + plotH - clamp((val - minVal) / span, 0, 1.04) * plotH;
    const zeroY = yAtVal(0);
    const fmtVal = (raw: number, ref: number) =>
      Number.isInteger(ref) ? `${Math.round(raw)}` : raw.toFixed(1);

    // Horizontal reference gridlines + Y-axis labels for line mode
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1 * s;
    for (let g = 0; g <= 3; g++) {
      const gy = plotY + (plotH * g) / 3;
      ctx.beginPath();
      ctx.moveTo(plotX, gy);
      ctx.lineTo(plotX + plotW, gy);
      ctx.stroke();
      if (safeOpts.kind === "line") {
        const tickVal = maxVal - (span * g) / 3;
        ctx.font = `600 ${Math.round(16 * s)}px ${MONO_FONT}`;
        ctx.fillStyle = sub;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(`${tickVal.toFixed(span <= 15 ? 1 : 0)}${safeOpts.unit || ""}`, plotX - 10 * s, gy);
      }
    }
    if (minVal < 0) {
      ctx.strokeStyle = isPaper ? "rgba(24,24,27,0.32)" : "rgba(255,255,255,0.28)";
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.moveTo(plotX, zeroY);
      ctx.lineTo(plotX + plotW, zeroY);
      ctx.stroke();
    }

    const n = Math.max(1, items.length, rawLabels.length, maxSeriesLen);
    const axisLabels = Array.from({ length: n }, (_, i) =>
      items[i]?.label || rawLabels[i] || `${i + 1}`
    );
    const labelStride = n > 8 ? Math.ceil(n / 8) : 1;

    if (safeOpts.kind === "line" && n >= 2) {
      const xAt = (idx: number) => plotX + (plotW * idx) / (n - 1);
      const yAt = yAtVal;
      const linesToDraw =
        normalizedSeries.length > 0
          ? normalizedSeries.map((sr, i) => ({
              name: sr.name,
              color: sr.color || (i === 0 ? primaryAccent : "#34d399"),
              values: sr.values,
              primary: i === 0,
            }))
          : [
              {
                name: safeOpts.title || "",
                color: safeOpts.highlightColor || safeOpts.barColor || primaryAccent,
                values: items.map((it) => it.value),
                primary: true,
              },
            ];

      // Optional multi-series legend in top-right of card
      if (linesToDraw.length > 1) {
        let lx = x + cw - pad;
        ctx.textBaseline = "top";
        ctx.textAlign = "right";
        ctx.font = `700 ${Math.round(17 * s)}px ${CJK_SANS}`;
        for (let si = linesToDraw.length - 1; si >= 0; si--) {
          const sr = linesToDraw[si]!;
          if (!sr.name) continue;
          const tw = ctx.measureText(sr.name).width;
          ctx.fillStyle = fg;
          ctx.fillText(sr.name, lx, y + pad + 4 * s);
          ctx.fillStyle = sr.color;
          ctx.beginPath();
          ctx.arc(lx - tw - 12 * s, y + pad + 13 * s, 5.5 * s, 0, Math.PI * 2);
          ctx.fill();
          lx -= tw + 36 * s;
        }
      }

      const traceCurve = (pts: Array<[number, number]>, smooth: boolean) => {
        ctx.moveTo(pts[0]![0], pts[0]![1]);
        if (!smooth || pts.length < 3) {
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
          return;
        }
        // Smooth Catmull-Rom to cubic Bezier spline (clamped to prevent vertical overshoot)
        for (let i = 0; i < pts.length - 1; i++) {
          const p0 = pts[Math.max(0, i - 1)]!;
          const p1 = pts[i]!;
          const p2 = pts[i + 1]!;
          const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
          const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
          const cp1y = clamp(p1[1] + (p2[1] - p0[1]) / 6, plotY - 4 * s, plotY + plotH + 4 * s);
          const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
          const cp2y = clamp(p2[1] - (p3[1] - p1[1]) / 6, plotY - 4 * s, plotY + plotH + 4 * s);
          ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2[0], p2[1]);
        }
      };

      const useSmooth = safeOpts.smooth !== false;
      const totalSegs = n - 1;
      const drawCursor = prog * totalSegs;

      for (const ln of linesToDraw) {
        const pts: Array<[number, number]> = [];
        for (let i = 0; i < n; i++) {
          const v = ln.values[i] ?? ln.values[ln.values.length - 1] ?? 0;
          if (i <= Math.floor(drawCursor)) {
            pts.push([xAt(i), yAt(v)]);
          } else if (i === Math.floor(drawCursor) + 1 && drawCursor > i - 1) {
            const frac = drawCursor - (i - 1);
            const prevV = ln.values[i - 1] ?? v;
            pts.push([lerp(xAt(i - 1), xAt(i), frac), lerp(yAt(prevV), yAt(v), frac)]);
          }
        }
        if (pts.length < 2) continue;

        // Soft translucent gradient fill under primary curve down to zero baseline
        if (ln.primary) {
          ctx.save();
          const ag = ctx.createLinearGradient(0, plotY, 0, zeroY);
          ag.addColorStop(0, withAlpha(ln.color, 0.24));
          ag.addColorStop(1, withAlpha(ln.color, 0));
          ctx.fillStyle = ag;
          ctx.beginPath();
          traceCurve(pts, useSmooth);
          ctx.lineTo(pts[pts.length - 1]![0], zeroY);
          ctx.lineTo(pts[0]![0], zeroY);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        // Crisp curve stroke
        ctx.save();
        ctx.strokeStyle = ln.color;
        ctx.lineWidth = (ln.primary ? 4.0 : 2.6) * s;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        if (!isPaper) {
          ctx.shadowColor = ln.color;
          ctx.shadowBlur = (ln.primary ? 12 : 5) * s;
        }
        ctx.beginPath();
        traceCurve(pts, useSmooth);
        ctx.stroke();
        ctx.restore();

        // Live head dot + end value callout
        const [hx, hy] = pts[pts.length - 1]!;
        ctx.save();
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = ln.color;
        ctx.lineWidth = 3 * s;
        ctx.beginPath();
        ctx.arc(hx, hy, (ln.primary ? 6.5 : 4.5) * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (ln.primary && prog > 0.2) {
          const curIdx = Math.min(n - 1, Math.floor(drawCursor));
          const nxtIdx = Math.min(n - 1, curIdx + 1);
          const frac = drawCursor - curIdx;
          const v0 = ln.values[curIdx] ?? 0;
          const v1 = ln.values[nxtIdx] ?? v0;
          const liveV = lerp(v0, v1, clamp(frac));
          ctx.font = `800 ${Math.round(22 * s)}px ${MONO_FONT}`;
          ctx.fillStyle = ln.color;
          ctx.textAlign = hx > plotX + plotW * 0.85 ? "right" : "center";
          ctx.textBaseline = "bottom";
          ctx.fillText(`${fmtVal(liveV, v1)}${safeOpts.unit || ""}`, hx, hy - 12 * s);
        }
        ctx.restore();
      }

      // X-axis labels (auto-thinned so dense time-series never collide)
      ctx.font = `700 ${Math.round(18 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = sub;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const maxLabelW = (plotW / Math.min(n, 8)) * 0.92;
      axisLabels.forEach((lbl, idx) => {
        if (idx % labelStride !== 0 && idx !== n - 1) return;
        ctx.fillText(lbl, xAt(idx), plotY + plotH + 12 * s, maxLabelW);
      });
    } else {
      const barItems =
        items.length > 0
          ? items
          : normalizedSeries.length > 0
          ? normalizedSeries[0]!.values.map((value, idx) => ({
              label:
                (idx < rawLabels.length && rawLabels[idx]!.trim() ? axisLabels[idx]! : "") ||
                `#${idx + 1}`,
              value,
              highlight: false,
              color: normalizedSeries[0]!.color,
              note: undefined,
            }))
          : [];
      const barCount = Math.max(1, barItems.length);
      const barLabelStride = barCount > 8 ? Math.ceil(barCount / 8) : 1;
      const slotW = plotW / barCount;
      const barW = Math.max(2 * s, Math.min(slotW * 0.62, 108 * s));

      barItems.forEach((item, idx) => {
        const bp = easeOut(clamp((prog * barItems.length - idx * 0.45) / 0.85));
        const valY = yAtVal(item.value * bp);
        const isNeg = item.value < 0;
        const by = isNeg ? zeroY : valY;
        const bh = Math.max(4 * s, Math.abs(zeroY - valY));
        const bx = plotX + idx * slotW + (slotW - barW) / 2;

        const baseCol =
          item.color ||
          (item.highlight
            ? primaryAccent
            : safeOpts.barColor || (isPaper ? "#475569" : "#64748b"));
        const barGrad = ctx.createLinearGradient(0, by, 0, by + bh);
        barGrad.addColorStop(0, withAlpha(baseCol, 1));
        barGrad.addColorStop(1, withAlpha(baseCol, isPaper ? 0.72 : 0.62));
        ctx.fillStyle = barGrad;
        const barR = Math.max(0, Math.min(7 * s, barW / 2, bh / 2));
        ctx.beginPath();
        ctx.roundRect(
          bx,
          by,
          barW,
          bh,
          isNeg ? [0, 0, barR, barR] : [barR, barR, 0, 0]
        );
        ctx.fill();

        // Live counting value above/below bar (preserving decimal precision!)
        const shownVal = fmtVal(item.value * bp, item.value);
        ctx.font = `800 ${Math.round(23 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = item.color || (item.highlight ? primaryAccent : fg);
        ctx.textAlign = "center";
        ctx.textBaseline = isNeg ? "top" : "bottom";
        ctx.fillText(
          `${shownVal}${safeOpts.unit || ""}`,
          bx + barW / 2,
          isNeg ? by + bh + 8 * s : by - 10 * s,
          slotW * 0.92
        );

        // X-axis label (auto-thinned when dense)
        if (idx % barLabelStride === 0 || idx === barItems.length - 1) {
          ctx.font = `700 ${Math.round(19 * s)}px ${CJK_SANS}`;
          ctx.fillStyle = isPaper ? "#475569" : "#cbd5e1";
          ctx.textBaseline = "top";
          ctx.fillText(item.label, bx + barW / 2, plotY + plotH + 12 * s, slotW * 0.92);
        }
      });
    }

    ctx.restore();
  };

  const chapterRail: EditorialMotionToolkit["chapterRail"] = (
    chapters,
    activeIndex,
    overallProgress,
    opts = {}
  ) => {
    if (!chapters.length) return;
    const isPaper = opts.theme === "paper";
    const railH = Math.round(52 * s);
    const railY = h - railH;
    const acc = opts.accentColor || accent || "#6ea8fe";

    ctx.save();
    ctx.fillStyle = isPaper ? "rgba(235, 229, 216, 0.94)" : "rgba(10, 12, 16, 0.9)";
    ctx.fillRect(0, railY, w, railH);
    ctx.fillStyle = isPaper ? "rgba(24,24,27,0.12)" : "rgba(255,255,255,0.1)";
    ctx.fillRect(0, railY, w, 1.5 * s);

    // Top animated progress hairline
    ctx.fillStyle = acc;
    ctx.fillRect(0, railY, w * clamp(overallProgress), 3.5 * s);

    const marginX = 56 * s;
    const usableW = w - marginX * 2;
    const slotW = usableW / chapters.length;

    chapters.forEach((label, idx) => {
      const cx = marginX + idx * slotW + slotW * 0.12;
      const cy = railY + railH * 0.54;
      const isActive = idx === activeIndex;
      const isDone = idx < activeIndex;

      ctx.fillStyle = isActive
        ? acc
        : isDone
        ? isPaper
          ? "#18181b"
          : "#e4e4e7"
        : isPaper
        ? "rgba(24,24,27,0.34)"
        : "rgba(255,255,255,0.32)";
      ctx.beginPath();
      ctx.arc(cx - 10 * s, cy, (isActive ? 5 : 3.5) * s, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `${isActive ? 800 : 600} ${Math.round(20 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isActive
        ? isPaper
          ? "#09090b"
          : "#ffffff"
        : isPaper
        ? "rgba(24,24,27,0.6)"
        : "rgba(255,255,255,0.56)";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, cx + 2 * s, cy);
    });

    ctx.restore();
  };

  const image: EditorialMotionToolkit["image"] = (
    assetId,
    x,
    y,
    cw,
    ch,
    opts = {}
  ) => {
    const img = assetImages?.get(assetId);
    if (!img || !img.complete || img.naturalWidth <= 0) return false;
    const rad = (opts.radius ?? 8) * s;
    const iw0 = img.naturalWidth;
    const ih0 = img.naturalHeight;
    const sc =
      opts.fit === "contain"
        ? Math.min(cw / iw0, ch / ih0)
        : Math.max(cw / iw0, ch / ih0);
    const rw = iw0 * sc;
    const rh = ih0 * sc;
    ctx.save();
    if (opts.alpha !== undefined) ctx.globalAlpha *= clamp(opts.alpha);
    ctx.beginPath();
    ctx.roundRect(x, y, cw, ch, rad);
    ctx.clip();
    ctx.drawImage(img, x + (cw - rw) / 2, y + (ch - rh) / 2, rw, rh);
    ctx.restore();
    if (opts.borderColor) {
      ctx.save();
      ctx.strokeStyle = opts.borderColor;
      ctx.lineWidth = 2 * s;
      ctx.beginPath();
      ctx.roundRect(x, y, cw, ch, rad);
      ctx.stroke();
      ctx.restore();
    }
    return true;
  };

  const timelineRibbon: EditorialMotionToolkit["timelineRibbon"] = (
    events,
    x,
    y,
    width,
    progress,
    opts = {}
  ) => {
    if (!events.length) return;
    const isPaper = opts.theme === "paper";
    const acc = opts.accentColor || accent;
    const fg = isPaper ? "#18181b" : "#f4f4f5";
    const sub = isPaper ? "#52525b" : "#a1a1aa";
    const track = isPaper ? "rgba(24,24,27,0.16)" : "rgba(255,255,255,0.16)";
    const prog = easeOut(clamp(progress));

    ctx.save();
    // Base horizontal rail + animated filled line
    ctx.fillStyle = track;
    ctx.fillRect(x, y - 2 * s, width, 4 * s);
    ctx.fillStyle = acc;
    ctx.fillRect(x, y - 2 * s, width * prog, 4 * s);

    const n = events.length;
    const step = n > 1 ? width / (n - 1) : 0;
    events.forEach((ev, idx) => {
      const nx = n > 1 ? x + idx * step : x + width / 2;
      const threshold = n > 1 ? idx / (n - 1) : 0;
      const ep = easeOut(clamp((prog - threshold * 0.72) / 0.28));
      if (ep <= 0.01) return;

      const isHi = Boolean(ev.highlight);
      const r = (isHi ? 10 : 7) * s * (0.6 + 0.4 * ep);
      ctx.save();
      ctx.globalAlpha *= ep;
      if (isHi) {
        ctx.fillStyle = acc;
        ctx.globalAlpha = ep * 0.25;
        ctx.beginPath();
        ctx.arc(nx, y, r * 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = ep;
      }
      ctx.fillStyle = isHi ? acc : fg;
      ctx.beginPath();
      ctx.arc(nx, y, r, 0, Math.PI * 2);
      ctx.fill();

      // Year badge above node
      ctx.font = `800 ${Math.round((isHi ? 34 : 28) * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isHi ? acc : fg;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(ev.year, nx, y - 24 * s);

      // Event label below node
      ctx.font = `600 ${Math.round(23 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isHi ? fg : sub;
      ctx.textBaseline = "top";
      ctx.fillText(ev.label, nx, y + 24 * s, Math.max(120 * s, step * 0.88));
      ctx.restore();
    });
    ctx.restore();
  };

  const splitCard: EditorialMotionToolkit["splitCard"] = (
    left,
    right,
    progress,
    opts = {}
  ) => {
    const prog = easeOut(clamp(progress));
    const topM = (opts.topMargin ?? 60) * s;
    const botM = (opts.bottomMargin ?? 80) * s;
    const cardH = h - topM - botM;
    const halfW = w / 2;
    const drawSide = (
      side: { title: string; subtitle?: string; assetId?: string; bg?: string; badge?: string },
      sx: number,
      offsetX: number
    ) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(sx, topM, halfW, cardH);
      ctx.clip();
      ctx.translate(offsetX, 0);
      ctx.fillStyle = side.bg || "#151821";
      ctx.fillRect(sx, topM, halfW, cardH);
      if (side.assetId) {
        image(side.assetId, sx, topM, halfW, cardH, { radius: 0, alpha: 0.72 });
        const veil = ctx.createLinearGradient(0, topM, 0, topM + cardH);
        veil.addColorStop(0, "rgba(8,10,14,0.22)");
        veil.addColorStop(1, "rgba(8,10,14,0.82)");
        ctx.fillStyle = veil;
        ctx.fillRect(sx, topM, halfW, cardH);
      }
      if (side.badge) {
        ctx.font = `700 ${Math.round(18 * s)}px ${CJK_SANS}`;
        const bw = ctx.measureText(side.badge).width + 26 * s;
        ctx.fillStyle = "rgba(9,9,11,0.78)";
        ctx.beginPath();
        ctx.roundRect(sx + 34 * s, topM + 28 * s, bw, 34 * s, 6 * s);
        ctx.fill();
        ctx.fillStyle = "#f4f4f5";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(side.badge, sx + 47 * s, topM + 45 * s);
      }
      ctx.font = `800 ${Math.round(42 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(side.title, sx + 34 * s, topM + cardH - (side.subtitle ? 64 : 34) * s);
      if (side.subtitle) {
        ctx.font = `500 ${Math.round(22 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = "rgba(244,244,245,0.78)";
        ctx.fillText(side.subtitle, sx + 34 * s, topM + cardH - 30 * s);
      }
      ctx.restore();
    };

    drawSide(left, 0, (1 - prog) * -40 * s);
    drawSide(right, halfW, (1 - prog) * 40 * s);

    // Crisp center divider line
    ctx.save();
    ctx.fillStyle = opts.dividerColor || "rgba(255,255,255,0.8)";
    ctx.fillRect(halfW - 1.5 * s, topM, 3 * s, cardH * prog);
    ctx.restore();
  };

  const metricCallout: EditorialMotionToolkit["metricCallout"] = (
    value,
    label,
    x,
    y,
    progress,
    opts = {}
  ) => {
    const prog = easeOut(clamp(progress));
    if (prog <= 0.01) return;
    const isPaper = opts.theme === "paper";
    const align = opts.align || "left";
    const valueStr = String(value ?? "");
    const labelStr = String(label ?? "");
    const numMatch = valueStr.match(/^([^0-9.-]*)(-?[0-9][0-9,]*(?:\.[0-9]+)?)(.*)$/);
    let shown = valueStr;
    if (numMatch) {
      if (prog >= 0.99) {
        shown = valueStr;
      } else {
        const prefix = numMatch[1] || "";
        const rawNumStr = numMatch[2] || "0";
        const rawNum = Number(rawNumStr.replace(/,/g, ""));
        const suffix = numMatch[3] || "";
        const decIdx = rawNumStr.indexOf(".");
        const decPlaces = decIdx >= 0 ? rawNumStr.length - decIdx - 1 : 0;
        const cur = rawNum * prog;
        shown = `${prefix}${
          decPlaces > 0 ? cur.toFixed(decPlaces) : Math.round(cur).toLocaleString("en-US")
        }${suffix}`;
      }
    }

    ctx.save();
    ctx.globalAlpha *= prog;
    ctx.textAlign = align;
    ctx.textBaseline = "top";
    ctx.font = `900 ${Math.round(86 * s)}px ${CJK_SANS}`;
    ctx.fillStyle = opts.color || accent;
    ctx.fillText(shown, x, y + (1 - prog) * 20 * s);

    ctx.font = `700 ${Math.round(26 * s)}px ${CJK_SANS}`;
    ctx.fillStyle = isPaper ? "#18181b" : "#f4f4f5";
    ctx.fillText(labelStr, x, y + 96 * s);

    if (opts.sublabel) {
      ctx.font = `500 ${Math.round(18 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isPaper ? "#52525b" : "#a1a1aa";
      ctx.fillText(String(opts.sublabel), x, y + 132 * s);
    }
    ctx.restore();
  };

  const calloutArrow: EditorialMotionToolkit["calloutArrow"] = (
    x0,
    y0,
    x1,
    y1,
    progress,
    opts = {}
  ) => {
    const prog = easeOut(clamp(progress));
    if (prog <= 0.01) return;
    const col = opts.color || accent;
    const lw = (opts.width ?? 4) * s;
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2 + (opts.curve ?? -60) * s;

    ctx.save();
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = lw;
    ctx.lineCap = "round";

    const steps = 28;
    const maxStep = Math.max(1, Math.round(steps * prog));
    let px = x0;
    let py = y0;
    let prevX = x0;
    let prevY = y0;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    for (let i = 1; i <= maxStep; i++) {
      const u = i / steps;
      const omt = 1 - u;
      prevX = px;
      prevY = py;
      px = omt * omt * x0 + 2 * omt * u * mx + u * u * x1;
      py = omt * omt * y0 + 2 * omt * u * my + u * u * y1;
      ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Crisp arrowhead at current tip
    const ang = Math.atan2(py - prevY, px - prevX);
    const headLen = 16 * s;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px - headLen * Math.cos(ang - 0.45), py - headLen * Math.sin(ang - 0.45));
    ctx.lineTo(px - headLen * Math.cos(ang + 0.45), py - headLen * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  const wordCaption: EditorialMotionToolkit["wordCaption"] = (
    words,
    t,
    dur,
    opts
  ) => {
    if (!Array.isArray(words) || words.length === 0) return;
    const styleMode = opts?.style ?? "clean";
    const isVert = h > w;
    const yNorm = opts?.yNorm ?? (isVert ? 0.76 : 0.87);
    const accentCol = opts?.accentColor || accent || "#6c8cff";
    const fadeIn = clamp(t / 0.16, 0, 1);
    const fadeOut = clamp((dur - t) / 0.16, 0, 1);
    const alpha = Math.min(fadeIn, fadeOut);
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.globalAlpha = alpha;
    const basePx = Math.round(Math.min(w, h) * (isVert ? 0.048 : 0.036));
    const weight = styleMode === "pop" ? 700 : styleMode === "cinema" ? 500 : 600;
    ctx.font = `${weight} ${basePx}px ${CJK_SANS}`;
    ctx.textBaseline = "middle";

    const spaceW = Math.round(basePx * (styleMode === "pop" ? 0.42 : 0.34));
    const measured = words.map((item) => ({
      ...item,
      width: ctx.measureText(item.word).width,
    }));
    const rawTotalW =
      measured.reduce((sum, item) => sum + item.width, 0) +
      Math.max(0, measured.length - 1) * spaceW;
    // Auto-fit gracefully if a long phrase approaches horizontal safe bounds
    const maxLineW = w * 0.84;
    const fitScale = rawTotalW > maxLineW && rawTotalW > 1 ? maxLineW / rawTotalW : 1;
    const effPx = Math.max(16, Math.round(basePx * fitScale));
    if (fitScale < 1) {
      ctx.font = `${weight} ${effPx}px ${CJK_SANS}`;
      for (const item of measured) {
        item.width = ctx.measureText(item.word).width;
      }
    }
    const effSpaceW = Math.round(effPx * (styleMode === "pop" ? 0.42 : 0.34));
    const totalW =
      measured.reduce((sum, item) => sum + item.width, 0) +
      Math.max(0, measured.length - 1) * effSpaceW;

    const easeIn = easeOut(clamp(t / 0.2, 0, 1));
    const y = h * yNorm + (1 - easeIn) * 8 * s;

    let activeIdx = measured.findIndex((item) => t >= item.relStart && t < item.relEnd);
    if (activeIdx < 0) {
      for (let i = measured.length - 1; i >= 0; i--) {
        if (t >= measured[i]!.relStart) {
          activeIdx = i;
          break;
        }
      }
    }

    if (styleMode === "clean" || styleMode === "bilingual") {
      const padX = Math.round(effPx * 0.65);
      const padY = Math.round(effPx * 0.36);
      const boxW = Math.min(w * 0.9, totalW + padX * 2);
      const boxH = effPx + padY * 2;
      const boxX = (w - boxW) * 0.5;
      const boxY = y - boxH * 0.5;
      const radius = Math.round(boxH * 0.28);

      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
      ctx.shadowBlur = 22 * s;
      ctx.shadowOffsetY = 6 * s;
      ctx.fillStyle = "rgba(10, 12, 16, 0.68)";
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, radius);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1, radius);
      ctx.stroke();
    }

    let curX = (w - totalW) * 0.5;
    for (let i = 0; i < measured.length; i++) {
      const item = measured[i]!;
      const isActive = i === activeIdx;
      const isPast = activeIdx >= 0 && i < activeIdx;
      const wordCenterX = curX + item.width * 0.5;

      ctx.save();
      if (styleMode === "pop") {
        const prog = isActive ? clamp((t - item.relStart) / 0.14, 0, 1) : 0;
        const scale = isActive ? 1 + 0.11 * Math.sin(prog * Math.PI * 0.5) : 1;
        ctx.translate(wordCenterX, y);
        ctx.scale(scale, scale);
        ctx.textAlign = "center";
        ctx.shadowColor = "rgba(0, 0, 0, 0.92)";
        ctx.shadowBlur = 16 * s;
        ctx.shadowOffsetY = 3 * s;
        // Crisp subtle outline on pop words keeps contrast razor-sharp on bright footage without clipping neighbors
        ctx.lineWidth = Math.max(2, effPx * 0.1);
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(8, 10, 16, 0.86)";
        ctx.strokeText(item.word, 0, 0);
        ctx.fillStyle = isActive
          ? "#fde047"
          : isPast
          ? "#ffffff"
          : "rgba(255, 255, 255, 0.78)";
        ctx.fillText(item.word, 0, 0);
      } else if (styleMode === "cinema") {
        ctx.textAlign = "left";
        ctx.shadowColor = "rgba(0, 0, 0, 0.92)";
        ctx.shadowBlur = 14 * s;
        ctx.shadowOffsetY = 2 * s;
        ctx.fillStyle = isActive
          ? "#ffffff"
          : isPast
          ? "rgba(255, 255, 255, 0.9)"
          : "rgba(255, 255, 255, 0.62)";
        ctx.fillText(item.word, curX, y);
      } else {
        ctx.textAlign = "left";
        ctx.fillStyle = isActive
          ? "#ffffff"
          : isPast
          ? "rgba(255, 255, 255, 0.92)"
          : "rgba(255, 255, 255, 0.5)";
        ctx.fillText(item.word, curX, y);
        if (isActive) {
          const barY = y + effPx * 0.56;
          ctx.fillStyle = accentCol;
          ctx.beginPath();
          ctx.roundRect(curX, barY, item.width, Math.max(2, Math.round(effPx * 0.065)), 2);
          ctx.fill();
        }
      }
      ctx.restore();
      curX += item.width + effSpaceW;
    }
    ctx.restore();
  };

  const svgDrawOn: EditorialMotionToolkit["svgDrawOn"] = (
    paths,
    cx,
    cy,
    size,
    progress,
    opts
  ) => {
    const p = clamp(progress, 0, 1);
    const strokeColor = opts?.strokeColor || accent || "#6ea8fe";
    const strokeW = Math.max(1, Number(opts?.strokeWidth ?? 4));
    const fillResolve = opts?.fillResolve !== false;
    const dim = clamp(Number(opts?.backdropDim ?? 0.45), 0, 0.92);

    ctx.save();
    if (dim > 0.01) {
      const dimAlpha = dim * easeOut(Math.min(1, p * 4)) * easeOut(Math.min(1, (1 - p) * 5 + 0.15));
      ctx.fillStyle = `rgba(8, 10, 16, ${dimAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }

    const drawP = easeInOut(Math.min(1, p / 0.65));
    const fillP = fillResolve ? easeOut(Math.max(0, (p - 0.55) / 0.3)) : 0;
    const scalePop = 0.92 + 0.08 * easeBack(Math.min(1, p / 0.45));
    const drawSize = Math.max(40, size) * scalePop;
    const unitScale = drawSize / 100;

    ctx.save();
    ctx.translate(cx - drawSize / 2, cy - drawSize / 2);
    ctx.scale(unitScale, unitScale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const safePaths = Array.isArray(paths) && paths.length > 0 ? paths : ["M 50 8 A 42 42 0 1 1 49.9 8 Z"];
    const dashTotal = 420;
    for (let i = 0; i < safePaths.length; i++) {
      const dStr = String(safePaths[i] || "");
      if (!dStr) continue;
      const p2d = typeof Path2D !== "undefined" ? new Path2D(dStr) : null;
      if (!p2d) continue;
      const stagger = clamp((drawP * safePaths.length - i * 0.35) / Math.max(0.65, safePaths.length - i * 0.35), 0, 1);
      if (fillP > 0.02) {
        ctx.save();
        ctx.globalAlpha = fillP * 0.22;
        ctx.fillStyle = strokeColor;
        ctx.fill(p2d);
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = strokeW / Math.max(0.4, unitScale * 0.35);
      ctx.setLineDash([dashTotal * stagger, dashTotal]);
      ctx.shadowColor = strokeColor;
      ctx.shadowBlur = 12;
      ctx.stroke(p2d);
      ctx.restore();
    }
    ctx.restore();

    // Optional clean editorial label lockup below the vector mark
    const label = (opts?.label || "").trim();
    const sublabel = (opts?.sublabel || "").trim();
    if (label) {
      const textP = easeOut(Math.max(0, (p - 0.32) / 0.32));
      ctx.save();
      ctx.globalAlpha = textP;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const titleY = cy + drawSize * 0.62 + (1 - textP) * 16 * s;
      ctx.font = `700 ${Math.round(48 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = "#ffffff";
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = 14 * s;
      ctx.fillText(label, cx, titleY);
      if (sublabel) {
        ctx.shadowBlur = 0;
        ctx.shadowColor = "transparent";
        ctx.font = `600 ${Math.round(22 * s)}px ${MONO_FONT}`;
        ctx.fillStyle = strokeColor;
        ctx.fillText(sublabel.toUpperCase(), cx, titleY + 58 * s);
      }
      ctx.restore();
    }
    ctx.restore();
  };

  const motionPrimitives = createMotionEffectsPrimitives({
    ctx,
    w,
    h,
    s,
    accent,
    clamp,
    lerp,
    easeOut,
    easeInOut,
    easeBack,
    stage,
    assetImages,
  });

  const narrativePrimitives = createNarrativePrimitives({
    ctx,
    w,
    h,
    s,
    accent,
    clamp,
    lerp,
    easeOut,
    easeInOut,
    easeBack,
    assetImages,
  });

  const physicsPrimitives = createMotionPhysicsPrimitives({
    ctx,
    w,
    h,
    s,
    clamp,
    lerp,
    easeInOut,
  });

  return {
    s,
    clamp,
    lerp,
    easeOut,
    easeInOut,
    easeBack,
    stage,
    paperBg,
    photoCard,
    image,
    timelineRibbon,
    splitCard,
    metricCallout,
    calloutArrow,
    quoteStrips,
    rotaryDial,
    stamp,
    editorialText,
    dataChart,
    chapterRail,
    drawEmblem,
    svgDrawOn,
    wordCaption,
    ...motionPrimitives,
    ...narrativePrimitives,
    ...physicsPrimitives,
  };
}

export interface GeoMapRequest {
  key: string;
  lat: number;
  lon: number;
  zoom: number;
  style: "dark" | "voyager" | "light" | "terrain";
}

export function geoMapCacheKey(geo: {
  lat: number;
  lon: number;
  zoom?: number;
  style?: "dark" | "voyager" | "light" | "terrain";
}): string {
  const lat = Math.max(-80, Math.min(80, Number.isFinite(Number(geo.lat)) ? Number(geo.lat) : 0));
  const lon = Math.max(-180, Math.min(180, Number.isFinite(Number(geo.lon)) ? Number(geo.lon) : 0));
  const z = Math.round(Math.max(3, Math.min(15, Number(geo.zoom ?? 11))));
  const st =
    geo.style === "dark" || geo.style === "light" || geo.style === "terrain"
      ? geo.style
      : "voyager";
  return `__map_${lat.toFixed(2)}_${lon.toFixed(2)}_z${z}_${st}`;
}

const geoMapRequestCache = new Map<string, GeoMapRequest[]>();

export function extractGeoMapRequests(renderCode: string): GeoMapRequest[] {
  const cached = geoMapRequestCache.get(renderCode);
  if (cached) return cached;
  const found: GeoMapRequest[] = [];
  const seen = new Set<string>();
  const blockRe = /geo\s*:\s*\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(renderCode)) !== null) {
    const block = m[1] ?? "";
    const latMatch = block.match(/\blat\s*:\s*(-?\d+(?:\.\d+)?)/);
    const lonMatch = block.match(/\blon\s*:\s*(-?\d+(?:\.\d+)?)/);
    if (!latMatch || !lonMatch) continue;
    const lat = Math.max(-80, Math.min(80, Number(latMatch[1])));
    const lon = Math.max(-180, Math.min(180, Number(lonMatch[1])));
    const zm = block.match(/\bzoom\s*:\s*(\d+(?:\.\d+)?)/);
    const sm = block.match(/\bstyle\s*:\s*['"](dark|light|voyager|terrain)['"]/);
    const zoom = Math.round(Math.max(3, Math.min(15, Number(zm?.[1] ?? 11))));
    const style = (sm?.[1] as "dark" | "voyager" | "light" | "terrain") || "voyager";
    const key = geoMapCacheKey({ lat, lon, zoom, style });
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ key, lat, lon, zoom, style });
    }
  }
  if (geoMapRequestCache.size > 256) geoMapRequestCache.clear();
  geoMapRequestCache.set(renderCode, found);
  return found;
}

/**
 * Safely execute a deterministic AI-authored Canvas2D animation overlay (`kind: "custom_canvas"`).
 * Used identically by both live 60fps PreviewCanvas and headless 1080p MP4 alpha-overlay export!
 */
export function runCustomCanvasOverlay(
  ctx: CanvasRenderingContext2D,
  ov: OverlayClip,
  w: number,
  h: number,
  localTime: number,
  assetImages?: Map<string, HTMLImageElement>
): boolean {
  const code =
    ov.render_code ||
    (ov.template_id && isMotionTemplateId(ov.template_id)
      ? compileMotionTemplateToCode(ov.template_id, ov.template_props)
      : null);
  if (!code) return false;
  const fn = compileRenderCode(code);
  if (!fn) return false;

  const dur = Math.max(0.1, ov.duration);
  const t = Math.max(0, Math.min(dur, localTime));
  const p = Math.max(0, Math.min(1, t / dur));
  const accent = ov.accent_color || "#38bdf8";
  const fx = createToolkit(ctx, w, h, accent, assetImages);
  const safeCtx = createSandboxedCanvasContext(ctx, w, h);

  ctx.save();
  try {
    fn.call(
      undefined,
      safeCtx,
      w,
      h,
      t,
      dur,
      p,
      accent,
      fx,
      assertSafeSandboxKey,
      ...SHADOWED_UNDEFINED_ARGS
    );
    return true;
  } catch (err) {
    console.warn(`[OpenVideo CustomCanvas] runtime error in ${ov.id}:`, err);
    return false;
  } finally {
    ctx.restore();
  }
}
