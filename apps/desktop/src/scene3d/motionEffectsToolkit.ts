import { withAlpha } from "./motionPhysicsToolkit";

const CJK_SANS =
  '"Google Sans Flex Variable", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
const MONO_FONT =
  '"JetBrains Mono", "SF Mono", "Fira Code", ui-monospace, Menlo, monospace';

export interface MotionEffectsPrimitives {
  auroraBg: (
    palette?: "apple_dark" | "linear_midnight" | "ember_dark" | "emerald_tech" | "light_studio",
    t?: number
  ) => void;
  stinger: (
    style:
      | "whip_pan"
      | "film_burn"
      | "paper_tear"
      | "shutter_wipe"
      | "glitch_slice"
      | "iris_portal"
      | "ink_sweep",
    progress: number,
    opts?: { color?: string; secondaryColor?: string; label?: string; direction?: "left" | "right" }
  ) => void;
  vfx: (
    kind: "light_leak" | "particles" | "film_gate" | "crt_scan" | "speed_lines",
    t: number,
    opts?: {
      intensity?: number;
      color?: string;
      mode?: "dust" | "embers" | "snow" | "bokeh" | "sparks";
      count?: number;
      cx?: number;
      cy?: number;
      label?: string;
    }
  ) => void;
  browserWindow: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    opts?: {
      url?: string;
      title?: string;
      assetId?: string;
      theme?: "dark" | "light";
      progress?: number;
      tiltDeg?: number;
      accentColor?: string;
      badge?: string;
    }
  ) => void;
  terminalCard: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    lines: string[],
    t: number,
    opts?: { title?: string; charsPerSec?: number; progress?: number; accentColor?: string }
  ) => void;
  cursor: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    progress: number,
    opts?: { clickProgress?: number; color?: string; scale?: number }
  ) => void;
  bentoGrid: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    cards: Array<{
      badge?: string;
      metric?: string;
      title: string;
      subtitle?: string;
      accent?: string;
      highlight?: boolean;
    }>,
    progress: number,
    opts?: { cols?: number; theme?: "dark" | "light" }
  ) => void;
  kineticTitle: (
    lines: Array<{
      text: string;
      delay?: number;
      size?: number;
      weight?: number;
      color?: string;
      highlightWord?: string;
      highlightColor?: string;
    }>,
    x: number,
    y: number,
    t: number,
    opts?: { align?: CanvasTextAlign; lineGap?: number; accentRule?: boolean; accentColor?: string }
  ) => void;
  wordPop: (
    words: string[],
    x: number,
    y: number,
    t: number,
    opts?: { wordDur?: number; fontSize?: number; accentColor?: string; textColor?: string }
  ) => void;
  photoStack: (
    items: Array<{
      assetId?: string;
      title?: string;
      caption?: string;
      angleDeg?: number;
      bg?: string;
    }>,
    cx: number,
    cy: number,
    progress: number,
    opts?: { cardW?: number; cardH?: number; spread?: number; showTape?: boolean }
  ) => void;
  mapRoute: (
    stops: Array<{ x: number; y: number; label: string; sublabel?: string }>,
    x: number,
    y: number,
    cw: number,
    ch: number,
    progress: number,
    opts?: {
      theme?: "dark" | "paper";
      accentColor?: string;
      title?: string;
      routeTag?: string;
      geo?: { lat: number; lon: number; zoom?: number; style?: "dark" | "voyager" | "light" | "terrain" };
    }
  ) => void;
}

interface HelperDeps {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  s: number;
  accent: string;
  clamp: (v: number, lo?: number, hi?: number) => number;
  lerp: (a: number, b: number, t: number) => number;
  easeOut: (x: number) => number;
  easeInOut: (x: number) => number;
  easeBack: (x: number) => number;
  stage: (t: number, startSec: number, durSec: number) => number;
  assetImages?: Map<string, HTMLImageElement>;
}

function hash01(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
  const rad = Math.max(0, Math.min(Number.isFinite(r) ? r : 0, w / 2, h / 2));
  ctx.roundRect(x, y, w, h, rad);
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  cw: number,
  ch: number
) {
  const iw = img.naturalWidth || 1;
  const ih = img.naturalHeight || 1;
  const srcRatio = iw / ih;
  const dstRatio = cw / Math.max(1, ch);
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (srcRatio > dstRatio) {
    sw = ih * dstRatio;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / dstRatio;
    sy = (ih - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, cw, ch);
}

export function createMotionEffectsPrimitives(deps: HelperDeps): MotionEffectsPrimitives {
  const { ctx, w, h, s, accent, clamp, lerp, easeOut, easeInOut, easeBack, stage, assetImages } =
    deps;

  const auroraBg: MotionEffectsPrimitives["auroraBg"] = (palette = "apple_dark", t = 0) => {
    const themes = {
      apple_dark: {
        base: "#05060b",
        blobs: ["rgba(86,115,255,0.28)", "rgba(168,85,247,0.22)", "rgba(56,189,248,0.18)"],
        grid: "rgba(255,255,255,0.032)",
      },
      linear_midnight: {
        base: "#070911",
        blobs: ["rgba(56,189,248,0.24)", "rgba(99,102,241,0.24)", "rgba(45,212,191,0.15)"],
        grid: "rgba(255,255,255,0.028)",
      },
      ember_dark: {
        base: "#0b0708",
        blobs: ["rgba(249,115,22,0.26)", "rgba(239,68,68,0.20)", "rgba(245,182,66,0.18)"],
        grid: "rgba(255,235,215,0.028)",
      },
      emerald_tech: {
        base: "#050c0a",
        blobs: ["rgba(16,185,129,0.25)", "rgba(20,184,166,0.20)", "rgba(56,189,248,0.14)"],
        grid: "rgba(210,255,235,0.03)",
      },
      light_studio: {
        base: "#f5f5f7",
        blobs: ["rgba(99,102,241,0.12)", "rgba(56,189,248,0.13)", "rgba(236,72,153,0.09)"],
        grid: "rgba(15,23,42,0.04)",
      },
    };
    const cfg = themes[palette] ?? themes.apple_dark;

    ctx.save();
    ctx.fillStyle = cfg.base;
    ctx.fillRect(0, 0, w, h);

    // 3 drifting smooth silk aurora orbs
    const centers = [
      [w * (0.26 + 0.1 * Math.sin(t * 0.55)), h * (0.28 + 0.08 * Math.cos(t * 0.42)), w * 0.56],
      [w * (0.76 + 0.09 * Math.cos(t * 0.48)), h * (0.34 + 0.1 * Math.sin(t * 0.36)), w * 0.52],
      [w * (0.5 + 0.12 * Math.sin(t * 0.31 + 1.4)), h * (0.78 + 0.07 * Math.cos(t * 0.44)), w * 0.58],
    ];
    centers.forEach(([cx, cy, rad], i) => {
      const g = ctx.createRadialGradient(cx!, cy!, 0, cx!, cy!, rad!);
      g.addColorStop(0, cfg.blobs[i % cfg.blobs.length]!);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });

    // Subtle precision hairline grid
    const step = Math.round(72 * s);
    ctx.strokeStyle = cfg.grid;
    ctx.lineWidth = Math.max(1, s * 0.9);
    ctx.beginPath();
    for (let gx = step; gx < w; gx += step) {
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
    }
    for (let gy = step; gy < h; gy += step) {
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
    }
    ctx.stroke();

    // Subtle cinematic edge vignette on dark palettes
    if (palette !== "light_studio") {
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.32, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      vig.addColorStop(0, "rgba(0,0,0,0)");
      vig.addColorStop(1, "rgba(0,0,0,0.48)");
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  };

  const stinger: MotionEffectsPrimitives["stinger"] = (style, progress, opts = {}) => {
    const p = clamp(progress, 0, 1);
    if (p <= 0.001 || p >= 0.999) return;
    const col = opts.color || accent;
    const col2 = opts.secondaryColor || "#ffffff";
    const peak = Math.sin(p * Math.PI); // 0 -> 1 at 0.5 -> 0
    const dir = opts.direction === "right" ? 1 : -1;

    ctx.save();
    if (style === "whip_pan") {
      const speedEnv = peak ** 1.3;
      const sweepX = lerp(dir < 0 ? w * 1.25 : -w * 1.25, dir < 0 ? -w * 1.25 : w * 1.25, easeInOut(p));
      // Full-frame directional velocity veil
      ctx.fillStyle = `rgba(10, 12, 18, ${(speedEnv * 0.82).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      // Horizontal motion-blur streaks
      for (let i = 0; i < 28; i++) {
        const y = hash01(i * 17.3 + 1.1) * h;
        const barH = (12 + hash01(i * 9.1) * 48) * s;
        const barW = w * (0.45 + hash01(i * 23.7) * 0.75);
        const offset = (hash01(i * 41.2) - 0.5) * w * 0.9;
        const x = sweepX + offset - barW * 0.5;
        const g = ctx.createLinearGradient(x, 0, x + barW, 0);
        const tint = i % 3 === 0 ? col : i % 3 === 1 ? "rgba(255,255,255,0.85)" : "#1e293b";
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(0.5, tint);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = speedEnv * (0.28 + hash01(i * 5.7) * 0.55);
        ctx.fillStyle = g;
        ctx.fillRect(x, y, barW, barH);
      }
      // Subtle center flash pulse at peak
      ctx.globalAlpha = peak ** 3 * 0.32;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
    } else if (style === "film_burn") {
      // Authentic 35mm organic amber/crimson light-leak burn (rich texture, NEVER flat white blowout!)
      const bloom = peak ** 1.1;
      // Subtle dark burnt-celluloid vignette framing the edges
      const edgeVig = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.25, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      edgeVig.addColorStop(0, "rgba(0,0,0,0)");
      edgeVig.addColorStop(1, `rgba(28, 6, 4, ${(0.52 * bloom).toFixed(3)})`);
      ctx.fillStyle = edgeVig;
      ctx.fillRect(0, 0, w, h);

      ctx.globalCompositeOperation = "screen";
      const spots = [
        [w * (0.14 + 0.68 * p), h * 0.44, Math.max(w, h) * (0.34 + 0.34 * bloom), "rgba(255, 118, 28, 0.86)", "rgba(190, 32, 16, 0.36)"],
        [w * (0.86 - 0.58 * p), h * 0.58, Math.max(w, h) * (0.28 + 0.3 * bloom), "rgba(235, 42, 34, 0.76)", "rgba(120, 14, 18, 0.28)"],
        [w * (0.45 + 0.22 * Math.sin(p * 5)), h * 0.34, Math.max(w, h) * (0.2 + 0.24 * bloom), "rgba(255, 198, 96, 0.74)", "rgba(240, 88, 24, 0.24)"],
      ];
      for (const [cx, cy, r, c0, c1] of spots) {
        const g = ctx.createRadialGradient(cx as number, cy as number, 0, cx as number, cy as number, r as number);
        g.addColorStop(0, c0 as string);
        g.addColorStop(0.5, c1 as string);
        g.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.globalAlpha = bloom * 0.88;
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
      // Crisp localized golden-amber halation streak along right/left gate edge (keeps frame detail visible!)
      const streakX = w * (0.18 + 0.64 * p);
      const sg = ctx.createLinearGradient(streakX - w * 0.14, 0, streakX + w * 0.14, 0);
      sg.addColorStop(0, "rgba(255, 140, 40, 0)");
      sg.addColorStop(0.5, `rgba(255, 224, 150, ${(0.42 * bloom ** 1.4).toFixed(3)})`);
      sg.addColorStop(1, "rgba(255, 140, 40, 0)");
      ctx.globalAlpha = 1;
      ctx.fillStyle = sg;
      ctx.fillRect(0, 0, w, h);
    } else if (style === "paper_tear") {
      // Stop-motion quantized 14fps feel for authentic mixed-media paper rip!
      const qP = Math.round(p * 14) / 14;
      const sweep = easeInOut(qP);
      const edgeX = lerp(-w * 0.22, w * 1.24, sweep);
      const ribbonW = w * 0.52;
      const pts = 26;

      // Cast shadow behind torn paper strip
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.52)";
      ctx.shadowBlur = 32 * s;
      ctx.shadowOffsetX = 12 * s;

      // Dark craft paper body
      ctx.beginPath();
      for (let i = 0; i <= pts; i++) {
        const py = (i / pts) * h;
        const jag = (hash01(i * 19.3 + 4.2) - 0.5) * 34 * s;
        if (i === 0) ctx.moveTo(edgeX + jag, py);
        else ctx.lineTo(edgeX + jag, py);
      }
      for (let i = pts; i >= 0; i--) {
        const py = (i / pts) * h;
        const jag = (hash01(i * 31.7 + 9.8) - 0.5) * 34 * s;
        ctx.lineTo(edgeX - ribbonW + jag, py);
      }
      ctx.closePath();
      ctx.fillStyle = "#f1ece1";
      ctx.fill();
      ctx.restore();

      // Inner colored editorial strip inside the torn paper
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= pts; i++) {
        const py = (i / pts) * h;
        const jag = (hash01(i * 19.3 + 4.2) - 0.5) * 28 * s;
        if (i === 0) ctx.moveTo(edgeX - 18 * s + jag, py);
        else ctx.lineTo(edgeX - 18 * s + jag, py);
      }
      for (let i = pts; i >= 0; i--) {
        const py = (i / pts) * h;
        const jag = (hash01(i * 31.7 + 9.8) - 0.5) * 28 * s;
        ctx.lineTo(edgeX - ribbonW + 18 * s + jag, py);
      }
      ctx.closePath();
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.92;
      ctx.fill();
      ctx.restore();
    } else if (style === "shutter_wipe") {
      const blades = 7;
      const angle = -0.22;
      ctx.translate(w / 2, h / 2);
      ctx.rotate(angle);
      const spanW = w * 1.45;
      const spanH = h * 1.45;
      const slotW = spanW / blades;
      for (let i = 0; i < blades; i++) {
        const stagger = i * 0.032;
        const localP = clamp((p - stagger) / (1 - stagger * 2), 0, 1);
        const bladeOpen = Math.sin(localP * Math.PI) ** 0.72;
        const bw = slotW * 1.04 * bladeOpen;
        const bx = -spanW / 2 + i * slotW + (slotW - bw) / 2;
        ctx.fillStyle = i % 2 === 0 ? "#0c0f18" : "#151a28";
        ctx.fillRect(bx, -spanH / 2, bw, spanH);
        if (bw > 6 * s) {
          ctx.fillStyle = col;
          ctx.fillRect(bx, -spanH / 2, Math.min(4 * s, bw * 0.2), spanH);
        }
      }
    } else if (style === "glitch_slice") {
      const env = peak ** 0.85;
      const bands = 16;
      const bandH = h / bands;
      const qStep = Math.floor(p * 18);
      for (let i = 0; i < bands; i++) {
        const r = hash01(i * 13.7 + qStep * 7.3);
        if (r < 0.25) continue;
        const shift = (hash01(i * 29.1 + qStep * 3.1) - 0.5) * w * 0.38 * env;
        const y = i * bandH;
        const bh = bandH * (0.45 + hash01(i * 5.9 + qStep) * 0.75);
        ctx.globalAlpha = env * 0.78;
        ctx.fillStyle = i % 3 === 0 ? "#00f0ff" : i % 3 === 1 ? "#ff2a6d" : "#0b0e17";
        ctx.fillRect(shift, y, w, bh);
        if (r > 0.72) {
          ctx.fillStyle = "rgba(255,255,255,0.85)";
          ctx.fillRect(shift * 0.5, y + bh * 0.35, w * 0.75, Math.max(2, 3 * s));
        }
      }
    } else if (style === "iris_portal") {
      const maxR = Math.hypot(w, h) * 0.56;
      const r = lerp(maxR, 0, peak ** 0.85);
      // Outer matte ring closing toward center then reopening
      ctx.fillStyle = "#080a12";
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.arc(w / 2, h / 2, Math.max(1, r), 0, Math.PI * 2, true);
      ctx.fill("evenodd");

      ctx.strokeStyle = col;
      ctx.lineWidth = 6 * s * peak;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, Math.max(2, r + 3 * s), 0, Math.PI * 2);
      ctx.stroke();
    } else if (style === "ink_sweep") {
      const strokes = 5;
      const sweep = easeInOut(p);
      for (let i = 0; i < strokes; i++) {
        const y = (h / strokes) * (i + 0.5);
        const delay = i * 0.04;
        const lp = clamp((sweep - delay) / (1 - strokes * 0.04), 0, 1);
        const sx = lerp(-w * 0.35, w * 1.35, lp);
        const sw = w * (0.55 + 0.3 * Math.sin(lp * Math.PI));
        const sh = (h / strokes) * 1.48;
        ctx.fillStyle = i === 2 ? col : "#0d0f14";
        ctx.beginPath();
        ctx.ellipse(sx, y, sw * 0.5, sh * 0.5, -0.08, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Optional centered stinger bridge text at peak
    if (opts.label && peak > 0.45) {
      const ta = clamp((peak - 0.45) / 0.35, 0, 1);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = ta;
      ctx.font = `800 ${Math.round(58 * s)}px ${CJK_SANS}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = col2;
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 18 * s;
      ctx.fillText(opts.label, w / 2, h / 2);
    }
    ctx.restore();
  };

  const vfx: MotionEffectsPrimitives["vfx"] = (kind, t, opts = {}) => {
    const intensity = clamp(opts.intensity ?? 0.65, 0, 1);
    const col = opts.color || accent;
    ctx.save();

    if (kind === "light_leak") {
      ctx.globalCompositeOperation = "lighter";
      const leaks = [
        {
          cx: w * (0.14 + 0.18 * Math.sin(t * 0.72)),
          cy: h * (0.24 + 0.14 * Math.cos(t * 0.54)),
          r: w * 0.44,
          c0: "rgba(255, 168, 76, 0.55)",
          c1: "rgba(255, 78, 92, 0.22)",
        },
        {
          cx: w * (0.86 + 0.12 * Math.cos(t * 0.61)),
          cy: h * (0.76 + 0.12 * Math.sin(t * 0.48)),
          r: w * 0.38,
          c0: "rgba(255, 210, 125, 0.42)",
          c1: "rgba(244, 114, 182, 0.18)",
        },
      ];
      for (const l of leaks) {
        const pulse = 0.65 + 0.35 * Math.sin(t * 1.4 + l.cx);
        const g = ctx.createRadialGradient(l.cx, l.cy, 0, l.cx, l.cy, l.r);
        g.addColorStop(0, l.c0);
        g.addColorStop(0.5, l.c1);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = intensity * 0.78 * pulse;
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
    } else if (kind === "particles") {
      const mode = opts.mode || "dust";
      const count = Math.min(90, Math.max(12, opts.count ?? 42));
      ctx.globalCompositeOperation = mode === "embers" || mode === "sparks" || mode === "bokeh" ? "lighter" : "source-over";
      for (let i = 0; i < count; i++) {
        const depth = 0.35 + hash01(i * 11.7) * 0.85;
        const sx = hash01(i * 23.1);
        const sy = hash01(i * 47.9);
        let px = sx * w;
        let py = sy * h;
        if (mode === "embers" || mode === "sparks") {
          px = ((sx * w + Math.sin(t * 1.4 + i) * 34 * s * depth) % w + w) % w;
          py = (((sy * h - t * (55 + 95 * depth) * s) % h) + h) % h;
        } else if (mode === "snow") {
          px = ((sx * w + Math.sin(t * 1.1 + i * 2) * 42 * s * depth + t * 22 * s) % w + w) % w;
          py = (((sy * h + t * (48 + 70 * depth) * s) % h) + h) % h;
        } else {
          px = ((sx * w + Math.sin(t * 0.45 + i * 1.7) * 48 * s * depth) % w + w) % w;
          py = ((sy * h + Math.cos(t * 0.38 + i * 2.3) * 36 * s * depth) % h + h) % h;
        }
        const twinkle = 0.45 + 0.55 * Math.sin(t * (1.8 + depth * 2) + i * 3.1);
        const rad =
          (mode === "bokeh" ? 18 + depth * 36 : mode === "embers" ? 2.5 + depth * 4.5 : 2 + depth * 4) * s;
        const pCol =
          mode === "embers"
            ? i % 2 === 0
              ? "#ff8c3a"
              : "#ffd166"
            : mode === "snow"
            ? "#ffffff"
            : mode === "bokeh"
            ? i % 2 === 0
              ? col
              : "#f5b642"
            : "#f8fafc";
        const g = ctx.createRadialGradient(px, py, 0, px, py, rad);
        g.addColorStop(0, pCol);
        g.addColorStop(0.55, withAlpha(pCol, mode === "bokeh" ? 0.33 : 0.53));
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = intensity * twinkle * (mode === "bokeh" ? 0.36 : 0.78);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (kind === "film_gate") {
      const padX = Math.round(44 * s);
      const padY = Math.round(36 * s);
      const rad = Math.round(22 * s);
      // Rounded 35mm cinema gate border mask
      ctx.fillStyle = "#060608";
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.roundRect(padX, padY, w - padX * 2, h - padY * 2, rad);
      ctx.fill("evenodd");

      // Subtle sprocket holes along left & right edges
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      const spW = 14 * s;
      const spH = 22 * s;
      const spGap = 72 * s;
      const scrollOff = (t * 24 * s) % spGap;
      for (let sy = -spGap + scrollOff; sy < h + spGap; sy += spGap) {
        drawRoundedRectPath(ctx, 14 * s, sy, spW, spH, 3 * s);
        ctx.fill();
        drawRoundedRectPath(ctx, w - 14 * s - spW, sy, spW, spH, 3 * s);
        ctx.fill();
      }

      // Film stock edge metadata
      ctx.font = `600 ${Math.round(13 * s)}px ${MONO_FONT}`;
      ctx.fillStyle = "rgba(245, 182, 66, 0.78)";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const frameNum = String(Math.floor(t * 24) + 101).padStart(4, "0");
      ctx.fillText(opts.label || `KODAK 5219 · 35MM · FR ${frameNum}`, padX + 12 * s, padY * 0.5);
      ctx.textAlign = "right";
      ctx.fillText("24FPS · OPENVIDEO", w - padX - 12 * s, h - padY * 0.5);
    } else if (kind === "crt_scan") {
      const lineStep = Math.max(3, Math.round(4 * s));
      ctx.fillStyle = `rgba(0, 0, 0, ${(0.24 * intensity).toFixed(3)})`;
      for (let y = 0; y < h; y += lineStep) {
        ctx.fillRect(0, y, w, Math.max(1, lineStep * 0.42));
      }
      // Faint rolling phosphor scan bar
      const scanY = ((t * 140 * s) % (h + 120 * s)) - 60 * s;
      const sg = ctx.createLinearGradient(0, scanY - 40 * s, 0, scanY + 40 * s);
      sg.addColorStop(0, "rgba(56,189,248,0)");
      sg.addColorStop(0.5, `rgba(56,189,248,${(0.11 * intensity).toFixed(3)})`);
      sg.addColorStop(1, "rgba(56,189,248,0)");
      ctx.fillStyle = sg;
      ctx.fillRect(0, scanY - 40 * s, w, 80 * s);
    } else if (kind === "speed_lines") {
      const cx = opts.cx ?? w * 0.5;
      const cy = opts.cy ?? h * 0.5;
      const qStep = Math.floor(t * 15);
      const count = opts.count ?? 44;
      const outerR = Math.hypot(w, h) * 0.78;
      ctx.strokeStyle = col;
      ctx.globalAlpha = intensity * 0.55;
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + (hash01(i * 11.3 + qStep * 5.7) - 0.5) * 0.08;
        const innerR = Math.min(w, h) * (0.28 + hash01(i * 7.1 + qStep * 2.9) * 0.16);
        ctx.lineWidth = (1.5 + hash01(i * 19.7 + qStep) * 3.8) * s;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * innerR, cy + Math.sin(ang) * innerR);
        ctx.lineTo(cx + Math.cos(ang) * outerR, cy + Math.sin(ang) * outerR);
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  const browserWindow: MotionEffectsPrimitives["browserWindow"] = (x, y, cw, ch, opts = {}) => {
    const prog = easeBack(clamp(opts.progress ?? 1, 0, 1));
    if (prog <= 0.01) return;
    const isLight = opts.theme === "light";
    const isPortrait = h > w;
    const radius = 18 * s;
    const barH = 44 * s;
    const pad = 22 * s;
    // When rendering the built-in SaaS preview (no assetId), compact height cleanly to fit hero + metric cards
    // so neither 9:16 portrait nor tall containers leave a dead blank footer strip.
    const naturalFallbackH = barH + pad + 240 * s + 18 * s + 195 * s + pad;
    const effCh = !opts.assetId ? Math.min(ch, Math.max(isPortrait ? 490 * s : 440 * s, naturalFallbackH)) : ch;
    const effY = y + (ch - effCh) / 2;
    const tilt = ((opts.tiltDeg ?? 0) * Math.PI) / 180;
    const ac = opts.accentColor || accent;

    ctx.save();
    ctx.translate(x + cw / 2, effY + effCh / 2 + (1 - prog) * 36 * s);
    ctx.rotate(tilt);
    ctx.scale(lerp(0.92, 1, clamp(prog, 0, 1.06)), lerp(0.92, 1, clamp(prog, 0, 1.06)));
    ctx.globalAlpha = clamp(prog * 1.4, 0, 1);

    const lx = -cw / 2;
    const ly = -effCh / 2;

    // Deep studio elevation shadow
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.62)";
    ctx.shadowBlur = 46 * s;
    ctx.shadowOffsetY = 24 * s;
    drawRoundedRectPath(ctx, lx, ly, cw, effCh, radius);
    ctx.fillStyle = isLight ? "#ffffff" : "#11131b";
    ctx.fill();
    ctx.restore();

    // Clip to rounded window frame
    ctx.save();
    drawRoundedRectPath(ctx, lx, ly, cw, effCh, radius);
    ctx.clip();

    // Window title bar
    ctx.fillStyle = isLight ? "#f1f3f6" : "#191c27";
    ctx.fillRect(lx, ly, cw, barH);
    ctx.fillStyle = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.07)";
    ctx.fillRect(lx, ly + barH - 1, cw, 1);

    // macOS traffic lights
    const dots = ["#ff5f57", "#febc2e", "#28c840"];
    dots.forEach((dc, idx) => {
      ctx.fillStyle = dc;
      ctx.beginPath();
      ctx.arc(lx + (20 + idx * 18) * s, ly + barH / 2, 5.5 * s, 0, Math.PI * 2);
      ctx.fill();
    });

    // URL pill
    const pillW = Math.min(cw * 0.52, 420 * s);
    const pillH = 26 * s;
    drawRoundedRectPath(ctx, -pillW / 2, ly + (barH - pillH) / 2, pillW, pillH, 8 * s);
    ctx.fillStyle = isLight ? "#e5e7eb" : "rgba(255,255,255,0.07)";
    ctx.fill();
    ctx.font = `500 ${Math.round(15 * s)}px ${MONO_FONT}`;
    ctx.fillStyle = isLight ? "#475569" : "#94a3b8";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(opts.url || "app.openvideo.studio", 0, ly + barH / 2, pillW - 20 * s);

    // Viewport body: real screenshot assetId OR sleek responsive SaaS UI preview
    const bodyY = ly + barH;
    const bodyH = effCh - barH;
    const img = opts.assetId ? assetImages?.get(opts.assetId) : undefined;
    if (img && img.complete && img.naturalWidth > 0) {
      drawCoverImage(ctx, img, lx, bodyY, cw, bodyH);
    } else {
      ctx.fillStyle = isLight ? "#f8fafc" : "#0c0e14";
      ctx.fillRect(lx, bodyY, cw, bodyH);
      const showSidebar = !isPortrait && cw >= 620 * s;
      const sideW = showSidebar ? Math.min(cw * 0.22, 220 * s) : 0;
      if (showSidebar) {
        ctx.fillStyle = isLight ? "#eef2f6" : "#121520";
        ctx.fillRect(lx, bodyY, sideW, bodyH);
        ctx.fillStyle = isLight ? "rgba(15,23,42,0.06)" : "rgba(255,255,255,0.06)";
        ctx.fillRect(lx + sideW - 1, bodyY, 1, bodyH);
        const navItems = ["Overview", "Workspace", "Analytics", "Library", "Settings"];
        navItems.forEach((label, i) => {
          const ny = bodyY + (22 + i * 38) * s;
          drawRoundedRectPath(ctx, lx + 14 * s, ny, sideW - 28 * s, 28 * s, 7 * s);
          ctx.fillStyle = i === 1 ? withAlpha(ac, isLight ? 0.14 : 0.22) : "transparent";
          ctx.fill();
          ctx.font = `${i === 1 ? 700 : 500} ${Math.round(14 * s)}px ${CJK_SANS}`;
          ctx.fillStyle = i === 1 ? ac : isLight ? "#64748b" : "#94a3b8";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(label, lx + 26 * s, ny + 14 * s, sideW - 44 * s);
        });
      }
      // Hero workspace card inside mockup
      const mx = lx + sideW + pad;
      const mw = cw - sideW - pad * 2;
      const heroH = Math.min(bodyH * 0.48, 240 * s);
      drawRoundedRectPath(ctx, mx, bodyY + pad, mw, heroH, 14 * s);
      const hg = ctx.createLinearGradient(mx, bodyY + pad, mx + mw, bodyY + pad + heroH);
      hg.addColorStop(0, withAlpha(ac, isLight ? 0.14 : 0.24));
      hg.addColorStop(1, isLight ? "#eef2ff" : "rgba(18, 22, 36, 0.92)");
      ctx.fillStyle = hg;
      ctx.fill();
      ctx.strokeStyle = withAlpha(ac, 0.35);
      ctx.lineWidth = 1.2 * s;
      ctx.stroke();

      const heroTitle = opts.title || "Workspace";
      ctx.font = `800 ${Math.round(28 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#0f172a" : "#f8fafc";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(heroTitle, mx + 24 * s, bodyY + pad + 26 * s, mw - 48 * s);

      ctx.font = `500 ${Math.round(16 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#475569" : "#94a3b8";
      ctx.fillText(opts.url || "Live production environment", mx + 24 * s, bodyY + pad + 64 * s, mw - 48 * s);

      // Subtle primary CTA pill inside hero card
      const ctaW = Math.min(138 * s, mw * 0.45);
      const ctaH = 34 * s;
      const ctaY = bodyY + pad + heroH - ctaH - 22 * s;
      if (ctaY > bodyY + pad + 90 * s) {
        drawRoundedRectPath(ctx, mx + 24 * s, ctaY, ctaW, ctaH, 9 * s);
        ctx.fillStyle = ac;
        ctx.fill();
        ctx.font = `700 ${Math.round(14 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("Get Started →", mx + 24 * s + ctaW / 2, ctaY + ctaH / 2);
      }

      // Bottom responsive metric cards (2 cols on narrow portrait, 3 cols on landscape)
      const cardY = bodyY + pad + heroH + 18 * s;
      const cardH = Math.min(bodyH - heroH - pad * 2 - 18 * s, 210 * s);
      if (cardH > 72 * s) {
        const metricCols = mw < 420 * s ? 2 : 3;
        const cardGap = 14 * s;
        const cardW = (mw - cardGap * (metricCols - 1)) / metricCols;
        const cardSpecs = [
          { k: "Velocity", v: "99.4%", bars: [0.35, 0.55, 0.48, 0.72, 0.94] },
          { k: "Latency", v: "12ms", bars: [0.62, 0.45, 0.52, 0.38, 0.86] },
          { k: "Uptime", v: "60fps", bars: [0.42, 0.64, 0.78, 0.82, 0.96] },
        ];
        for (let c = 0; c < metricCols; c++) {
          const spec = cardSpecs[c]!;
          const cx = mx + c * (cardW + cardGap);
          drawRoundedRectPath(ctx, cx, cardY, cardW, cardH, 12 * s);
          ctx.fillStyle = isLight ? "#ffffff" : "rgba(255,255,255,0.045)";
          ctx.fill();
          ctx.strokeStyle = isLight ? "rgba(15,23,42,0.09)" : "rgba(255,255,255,0.09)";
          ctx.lineWidth = 1.1 * s;
          ctx.stroke();

          ctx.textAlign = "left";
          ctx.textBaseline = "top";
          ctx.font = `600 ${Math.round(13 * s)}px ${CJK_SANS}`;
          ctx.fillStyle = isLight ? "#64748b" : "#94a3b8";
          ctx.fillText(spec.k, cx + 16 * s, cardY + 14 * s, cardW - 32 * s);
          ctx.font = `800 ${Math.round(24 * s)}px ${CJK_SANS}`;
          ctx.fillStyle = c === 0 ? ac : isLight ? "#0f172a" : "#f8fafc";
          ctx.fillText(spec.v, cx + 16 * s, cardY + 34 * s, cardW - 32 * s);

          // Proportional sparkbars filling card width cleanly
          const barAreaW = cardW - 32 * s;
          const barSlot = barAreaW / spec.bars.length;
          const bw = Math.max(6 * s, barSlot * 0.58);
          const maxBarH = Math.max(16 * s, cardH - 86 * s);
          spec.bars.forEach((frac, b) => {
            const bh = Math.max(8 * s, maxBarH * frac);
            ctx.fillStyle = b === spec.bars.length - 1 ? ac : withAlpha(ac, isLight ? 0.25 : 0.34);
            drawRoundedRectPath(
              ctx,
              cx + 16 * s + b * barSlot + (barSlot - bw) / 2,
              cardY + cardH - 14 * s - bh,
              bw,
              bh,
              3 * s
            );
            ctx.fill();
          });
        }
      }
    }
    ctx.restore();

    // Specular 1px outer glass rim
    drawRoundedRectPath(ctx, lx, ly, cw, effCh, radius);
    ctx.strokeStyle = isLight ? "rgba(15,23,42,0.12)" : "rgba(255,255,255,0.16)";
    ctx.lineWidth = 1.4 * s;
    ctx.stroke();

    // Optional corner pill badge
    if (opts.badge) {
      ctx.font = `700 ${Math.round(13 * s)}px ${CJK_SANS}`;
      const bw = ctx.measureText(opts.badge).width + 24 * s;
      const bh = 28 * s;
      drawRoundedRectPath(ctx, lx + cw - bw - 14 * s, ly + 8 * s, bw, bh, 14 * s);
      ctx.fillStyle = ac;
      ctx.fill();
      ctx.fillStyle = "#080b12";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(opts.badge, lx + cw - bw / 2 - 14 * s, ly + 8 * s + bh / 2);
    }

    ctx.restore();
  };

  const terminalCard: MotionEffectsPrimitives["terminalCard"] = (
    x,
    y,
    cw,
    ch,
    lines,
    t,
    opts = {}
  ) => {
    const prog = easeOut(clamp(opts.progress ?? 1, 0, 1));
    if (prog <= 0.01) return;
    const cps = opts.charsPerSec ?? 34;
    const ac = opts.accentColor || "#38bdf8";
    const rad = 16 * s;
    const barH = 44 * s;
    const fontSize = Math.round(26 * s);
    const lineH = Math.round(42 * s);
    // Compact window height cleanly around actual lines so short terminal sessions never sit in a giant hollow void
    const idealH = barH + 56 * s + Math.max(2, lines.length) * lineH + 26 * s;
    const effH = Math.min(ch, Math.max(230 * s, idealH));
    const effY = y + (ch - effH) / 2;

    ctx.save();
    ctx.globalAlpha = prog;
    ctx.translate(0, (1 - prog) * 20 * s);

    // Shadow & dark obsidian shell
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.58)";
    ctx.shadowBlur = 38 * s;
    ctx.shadowOffsetY = 18 * s;
    drawRoundedRectPath(ctx, x, effY, cw, effH, rad);
    ctx.fillStyle = "rgba(11, 14, 22, 0.96)";
    ctx.fill();
    ctx.restore();

    drawRoundedRectPath(ctx, x, effY, cw, effH, rad);
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();

    // Title bar
    ctx.save();
    drawRoundedRectPath(ctx, x, effY, cw, effH, rad);
    ctx.clip();
    ctx.fillStyle = "#171b27";
    ctx.fillRect(x, effY, cw, barH);
    ["#ff5f57", "#febc2e", "#28c840"].forEach((dc, i) => {
      ctx.fillStyle = dc;
      ctx.beginPath();
      ctx.arc(x + (22 + i * 18) * s, effY + barH / 2, 5.5 * s, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.font = `600 ${Math.round(15 * s)}px ${MONO_FONT}`;
    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(opts.title || "zsh — studio", x + cw / 2, effY + barH / 2);

    // Typed terminal lines
    ctx.font = `500 ${fontSize}px ${MONO_FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";

    const padL = 28 * s;
    const maxLineW = cw - padL * 2 - 14 * s;
    let remainingChars = Math.max(0, Math.floor(t * cps));
    let cursorX = x + padL;
    let cursorY = effY + barH + 26 * s;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i]!;
      const ly = effY + barH + 26 * s + i * lineH;
      if (ly > effY + effH - 26 * s) break;
      if (remainingChars <= 0) break;

      const shown = rawLine.slice(0, remainingChars);
      remainingChars -= rawLine.length + 6; // natural pause between lines

      if (rawLine.startsWith("$ ")) {
        const promptW = ctx.measureText("$ ").width;
        ctx.fillStyle = ac;
        ctx.fillText("$ ", x + padL, ly);
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(shown.slice(2), x + padL + promptW, ly, Math.max(40, maxLineW - promptW));
      } else if (rawLine.startsWith("✓")) {
        ctx.fillStyle = "#30d188";
        ctx.fillText(shown, x + padL, ly, maxLineW);
      } else if (rawLine.startsWith("▸")) {
        ctx.fillStyle = "#a5b4fc";
        ctx.fillText(shown, x + padL, ly, maxLineW);
      } else {
        ctx.fillStyle = "#cbd5e1";
        ctx.fillText(shown, x + padL, ly, maxLineW);
      }
      cursorX = Math.min(x + cw - 24 * s, x + padL + ctx.measureText(shown).width + 4 * s);
      cursorY = ly;
    }

    // Blinking terminal cursor
    if (Math.floor(t * 2.5) % 2 === 0) {
      ctx.fillStyle = ac;
      ctx.fillRect(cursorX, cursorY + 3 * s, 11 * s, fontSize);
    }
    ctx.restore();
    ctx.restore();
  };

  const cursor: MotionEffectsPrimitives["cursor"] = (x0, y0, x1, y1, progress, opts = {}) => {
    const p = easeInOut(clamp(progress, 0, 1));
    const cp = clamp(opts.clickProgress ?? 0, 0, 1);
    const col = opts.color || accent;
    const sc = (opts.scale ?? 1) * s * (cp > 0 && cp < 0.35 ? 0.86 : 1);

    // Natural quadratic human curve
    const mx = (x0 + x1) / 2 + 24 * s;
    const my = (y0 + y1) / 2 - 28 * s;
    const omt = 1 - p;
    const cx = omt * omt * x0 + 2 * omt * p * mx + p * p * x1;
    const cy = omt * omt * y0 + 2 * omt * p * my + p * p * y1;

    ctx.save();
    // Click ripple ring
    if (cp > 0.01 && cp < 0.99) {
      const rp = easeOut(cp);
      ctx.strokeStyle = col;
      ctx.lineWidth = 3 * s * (1 - rp);
      ctx.globalAlpha = (1 - rp) * 0.9;
      ctx.beginPath();
      ctx.arc(cx, cy, lerp(6 * s, 44 * s, rp), 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = (1 - rp) * 0.25;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(cx, cy, lerp(4 * s, 26 * s, rp), 0, Math.PI * 2);
      ctx.fill();
    }

    // macOS pointer arrow
    ctx.globalAlpha = 1;
    ctx.translate(cx, cy);
    ctx.scale(sc, sc);
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 26);
    ctx.lineTo(7, 20);
    ctx.lineTo(12, 30);
    ctx.lineTo(16, 28);
    ctx.lineTo(11, 18);
    ctx.lineTo(19, 18);
    ctx.closePath();
    ctx.fillStyle = "#0b0d14";
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.restore();
  };

  const bentoGrid: MotionEffectsPrimitives["bentoGrid"] = (
    x,
    y,
    cw,
    ch,
    cards,
    progress,
    opts = {}
  ) => {
    if (!cards.length) return;
    const isPortrait = h > w;
    // Automatically stack neatly on 9:16 portrait instead of crushing 3 tall skinny columns
    const defaultCols = cards.length <= 3 ? cards.length : cards.length === 4 ? 2 : 3;
    const requestedCols =
      typeof opts.cols === "number" && Number.isFinite(opts.cols) && opts.cols >= 1
        ? Math.round(opts.cols)
        : defaultCols;
    const cols = Math.max(1, Math.min(6, isPortrait ? (cards.length >= 4 ? 2 : 1) : requestedCols));
    const rows = Math.ceil(cards.length / cols);
    const gap = (isPortrait ? 18 : 22) * s;
    const cellW = Math.max(20 * s, (cw - gap * (cols - 1)) / cols);
    const rawCellH = (ch - gap * (rows - 1)) / rows;
    // Cap card height proportionally so 1-row grids never stretch into 70% hollow empty boxes
    const maxRowH = isPortrait ? (rows >= 3 ? 250 : 320) * s : (rows === 1 ? 330 : 280) * s;
    const cellH = Math.max(24 * s, Math.min(rawCellH, maxRowH));
    const totalGridH = cellH * rows + gap * (rows - 1);
    const startY = y + Math.max(0, (ch - totalGridH) / 2);
    const isLight = opts.theme === "light";

    ctx.save();
    cards.forEach((card, idx) => {
      const colIdx = idx % cols;
      const rowIdx = Math.floor(idx / cols);
      const localP = clamp((progress - idx * 0.08) / 0.55, 0, 1);
      const e = easeBack(localP);
      if (localP <= 0.01) return;

      const cx = x + colIdx * (cellW + gap);
      const cy = startY + rowIdx * (cellH + gap) + (1 - clamp(e, 0, 1)) * 28 * s;
      const cardAccent = card.accent || accent;

      ctx.save();
      ctx.globalAlpha = clamp(localP * 1.6, 0, 1);
      ctx.save();
      ctx.shadowColor = isLight ? "rgba(15, 23, 42, 0.09)" : "rgba(0, 0, 0, 0.36)";
      ctx.shadowBlur = 28 * s;
      ctx.shadowOffsetY = 12 * s;
      drawRoundedRectPath(ctx, cx, cy, cellW, cellH, 20 * s);
      if (card.highlight) {
        if (isLight) {
          const g = ctx.createLinearGradient(cx, cy, cx + cellW, cy + cellH);
          g.addColorStop(0, "#eef2ff");
          g.addColorStop(1, "#ffffff");
          ctx.fillStyle = g;
          ctx.fill();
        } else {
          // Solid dark frosted base first so bright underlying video never bleeds through highlighted cards
          ctx.fillStyle = "rgba(15, 19, 30, 0.92)";
          ctx.fill();
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;
          const g = ctx.createLinearGradient(cx, cy, cx + cellW, cy + cellH);
          g.addColorStop(0, withAlpha(cardAccent, 0.24));
          g.addColorStop(1, withAlpha(cardAccent, 0.04));
          ctx.fillStyle = g;
          ctx.fill();
        }
      } else {
        ctx.fillStyle = isLight ? "rgba(255,255,255,0.94)" : "rgba(18, 21, 32, 0.90)";
        ctx.fill();
      }
      ctx.restore();

      drawRoundedRectPath(ctx, cx, cy, cellW, cellH, 20 * s);
      ctx.strokeStyle = card.highlight
        ? withAlpha(cardAccent, 0.65)
        : isLight
        ? "rgba(15,23,42,0.09)"
        : "rgba(255,255,255,0.12)";
      ctx.lineWidth = (card.highlight ? 1.8 : 1.1) * s;
      ctx.stroke();

      const pad = (isPortrait ? 24 : 30) * s;
      const textMaxW = Math.max(80 * s, cellW - pad * 2);

      const cardAny = card as unknown as Record<string, unknown>;
      const cardBadge = String(card.badge ?? cardAny.tag ?? cardAny.eyebrow ?? "").trim();
      const cardMetric = String(card.metric ?? cardAny.value ?? cardAny.stat ?? "").trim();
      const cardTitle = String(card.title ?? cardAny.label ?? cardAny.name ?? cardAny.heading ?? "").trim();
      const cardSubtitle = String(card.subtitle ?? cardAny.subtext ?? cardAny.desc ?? cardAny.description ?? "").trim();

      // Vertically balance content cleanly inside the card
      const estH =
        (cardBadge ? 44 * s : 0) +
        (cardMetric ? 68 * s : 0) +
        (cardTitle ? 42 * s : 0) +
        (cardSubtitle ? 30 * s : 0);
      let cursorY = cy + Math.max(pad, (cellH - estH) / 2);

      if (cardBadge) {
        ctx.font = `700 ${Math.round(16 * s)}px ${CJK_SANS}`;
        const bw = Math.min(textMaxW, ctx.measureText(cardBadge).width + 22 * s);
        drawRoundedRectPath(ctx, cx + pad, cursorY, bw, 28 * s, 12 * s);
        ctx.fillStyle = withAlpha(cardAccent, 0.16);
        ctx.fill();
        ctx.fillStyle = cardAccent;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(cardBadge, cx + pad + 11 * s, cursorY + 14 * s, bw - 18 * s);
        cursorY += 44 * s;
      }

      if (cardMetric) {
        ctx.font = `800 ${Math.round(52 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = card.highlight ? cardAccent : isLight ? "#0f172a" : "#ffffff";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(cardMetric, cx + pad, cursorY, textMaxW);
        cursorY += 68 * s;
      }

      if (cardTitle) {
        ctx.font = `700 ${Math.round(28 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isLight ? "#0f172a" : "#f8fafc";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(cardTitle, cx + pad, cursorY, textMaxW);
        cursorY += 40 * s;
      }

      if (cardSubtitle) {
        ctx.font = `500 ${Math.round(21 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isLight ? "#475569" : "#cbd5e1";
        ctx.fillText(cardSubtitle, cx + pad, cursorY, textMaxW);
      }
      ctx.restore();
    });
    ctx.restore();
  };

  const kineticTitle: MotionEffectsPrimitives["kineticTitle"] = (lines, x, y, t, opts = {}) => {
    const align = opts.align || "left";
    const gap = (opts.lineGap ?? 14) * s;
    const ruleCol = opts.accentColor || accent;

    ctx.save();
    let curY = y;
    lines.forEach((rawLine, idx) => {
      const line =
        typeof rawLine === "string"
          ? { text: rawLine }
          : (rawLine as typeof lines[number] | null | undefined) ?? { text: "" };
      const lineText = String(
        line.text ?? (line as unknown as Record<string, unknown>).title ?? (line as unknown as Record<string, unknown>).label ?? ""
      );
      if (!lineText) return;
      const delay = line.delay ?? idx * 0.18;
      const lp = easeOut(stage(t, delay, 0.55));
      const size = Math.round((line.size ?? (idx === 0 ? 64 : 36)) * s);
      const weight = line.weight ?? (idx === 0 ? 800 : 600);
      const boxH = Math.round(size * 1.28);

      if (lp > 0.005) {
        ctx.save();
        // Horizontal clip mask so text rises cleanly out of an invisible baseline!
        ctx.beginPath();
        ctx.rect(0, curY - size * 0.14, w, boxH + size * 0.24);
        ctx.clip();

        ctx.font = `${weight} ${size}px ${CJK_SANS}`;
        ctx.textAlign = align;
        ctx.textBaseline = "top";
        const ty = curY + (1 - lp) * (boxH * 0.95);

        // Optional highlighter pen sweep behind a keyword
        if (line.highlightWord && lineText.includes(line.highlightWord)) {
          const hp = easeOut(stage(t, delay + 0.28, 0.42));
          if (hp > 0.01) {
            const fullW = ctx.measureText(lineText).width;
            const beforeStr = lineText.slice(0, lineText.indexOf(line.highlightWord));
            const beforeW = ctx.measureText(beforeStr).width;
            const wordW = ctx.measureText(line.highlightWord).width;
            const startX =
              align === "center" ? x - fullW / 2 : align === "right" ? x - fullW : x;
            ctx.fillStyle = line.highlightColor || withAlpha(ruleCol, 0.33);
            drawRoundedRectPath(
              ctx,
              startX + beforeW - 6 * s,
              ty + size * 0.08,
              (wordW + 12 * s) * hp,
              size * 1.04,
              8 * s
            );
            ctx.fill();
          }
        }

        ctx.globalAlpha = clamp(lp * 1.4, 0, 1);
        ctx.shadowColor = "rgba(0,0,0,0.45)";
        ctx.shadowBlur = 16 * s;
        ctx.fillStyle = line.color || "#ffffff";
        ctx.fillText(lineText, x, ty);
        ctx.restore();
      }
      curY += boxH + gap;
    });

    if (opts.accentRule) {
      const rp = easeOut(stage(t, 0.25, 0.55));
      const rw = 96 * s * rp;
      const rx = align === "center" ? x - rw / 2 : align === "right" ? x - rw : x;
      ctx.fillStyle = ruleCol;
      drawRoundedRectPath(ctx, rx, curY + 4 * s, rw, 5 * s, 3 * s);
      ctx.fill();
    }
    ctx.restore();
  };

  const wordPop: MotionEffectsPrimitives["wordPop"] = (words, x, y, t, opts = {}) => {
    if (!words.length) return;
    const wordDur = opts.wordDur ?? 0.34;
    const fontSize = Math.round((opts.fontSize ?? 46) * s);
    const ac = opts.accentColor || accent;
    const tc = opts.textColor || "#ffffff";
    const activeIdx = Math.min(words.length - 1, Math.max(0, Math.floor(t / wordDur)));
    const wordLocal = (t - activeIdx * wordDur) / wordDur;
    const popScale = lerp(1.18, 1.04, easeOut(clamp(wordLocal * 2.4, 0, 1)));

    ctx.save();
    ctx.font = `900 ${fontSize}px ${CJK_SANS}`;
    const sp = 28 * s;
    const widths = words.map((wd) => ctx.measureText(wd).width);
    const totalW = widths.reduce((a, b) => a + b, 0) + sp * (words.length - 1);
    let cx = x - totalW / 2;

    words.forEach((wd, i) => {
      const ww = widths[i]!;
      const isAct = i === activeIdx;
      ctx.save();
      ctx.translate(cx + ww / 2, y);
      if (isAct) {
        ctx.scale(popScale, popScale);
        const padX = 12 * s;
        const padY = 7 * s;
        ctx.save();
        drawRoundedRectPath(ctx, -ww / 2 - padX, -fontSize / 2 - padY, ww + padX * 2, fontSize + padY * 2, 11 * s);
        ctx.fillStyle = ac;
        ctx.shadowColor = withAlpha(ac, 0.53);
        ctx.shadowBlur = 18 * s;
        ctx.fill();
        ctx.restore();
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 6 * s;
      ctx.strokeStyle = "rgba(8,10,16,0.88)";
      if (!isAct) ctx.strokeText(wd, 0, 0);
      ctx.fillStyle = isAct ? "#090c14" : tc;
      ctx.globalAlpha = i <= activeIdx ? 1 : 0.42;
      ctx.fillText(wd, 0, 0);
      ctx.restore();
      cx += ww + sp;
    });
    ctx.restore();
  };

  const photoStack: MotionEffectsPrimitives["photoStack"] = (
    items,
    cx,
    cy,
    progress,
    opts = {}
  ) => {
    if (!items.length) return;
    const n = items.length;
    const isPortrait = h > w;
    const rawCardW =
      typeof opts.cardW === "number" && Number.isFinite(opts.cardW) ? opts.cardW : undefined;
    const rawCardH =
      typeof opts.cardH === "number" && Number.isFinite(opts.cardH) ? opts.cardH : undefined;
    const cw = Math.max(100, rawCardW ?? (isPortrait ? 228 : 340)) * s;
    const ch = Math.max(120, rawCardH ?? (isPortrait ? 286 : 410)) * s;
    // Use generous aspect-aware fan defaults when omitted, while respecting explicit caller spread >= 40
    const rawSpread =
      opts.spread !== undefined && opts.spread >= 40
        ? opts.spread
        : isPortrait
        ? 196
        : 320;
    const spread = Math.min(rawSpread * s, n > 1 ? (w * (isPortrait ? 0.66 : 0.72)) / (n - 1) : rawSpread * s);

    ctx.save();
    items.forEach((item, idx) => {
      const lp = clamp((progress - idx * 0.08) / 0.36, 0, 1);
      const e = easeBack(lp);
      if (lp <= 0.01) return;

      const rel = n === 1 ? 0 : idx - (n - 1) / 2;
      const targetX = cx + rel * spread * clamp(e, 0, 1.05);
      const targetY = cy + Math.abs(rel) * (isPortrait ? 34 : 18) * s + (1 - clamp(e, 0, 1)) * 90 * s;
      const deg = item.angleDeg ?? rel * (isPortrait ? 6.5 : 7.5);

      ctx.save();
      ctx.translate(targetX, targetY);
      ctx.rotate((deg * Math.PI) / 180);
      ctx.globalAlpha = clamp(lp * 1.5, 0, 1);

      const framePad = 14 * s;
      const bottomPad = 56 * s;
      const lx = -cw / 2;
      const ly = -ch / 2;

      // Polaroid paper card + cast shadow
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.52)";
      ctx.shadowBlur = 32 * s;
      ctx.shadowOffsetY = 16 * s;
      drawRoundedRectPath(ctx, lx, ly, cw, ch, 6 * s);
      ctx.fillStyle = "#f4f1ea";
      ctx.fill();
      ctx.restore();

      // Photo viewport
      const px = lx + framePad;
      const py = ly + framePad;
      const pw = cw - framePad * 2;
      const ph = ch - framePad - bottomPad;
      const img = item.assetId ? assetImages?.get(item.assetId) : undefined;
      ctx.save();
      ctx.beginPath();
      ctx.rect(px, py, pw, ph);
      ctx.clip();
      if (img && img.complete && img.naturalWidth > 0) {
        drawCoverImage(ctx, img, px, py, pw, ph);
      } else {
        // Warm curated tonal gradient placeholder (never a flat dead grey square)
        const palettes: Array<[string, string]> = [
          ["#1e293b", "#334155"],
          ["#272038", "#3b2c4e"],
          ["#1a2e2c", "#2c4a46"],
          ["#2f241f", "#4c382c"],
        ];
        const pal = palettes[idx % palettes.length]!;
        const pg = ctx.createLinearGradient(px, py, px + pw, py + ph);
        pg.addColorStop(0, withAlpha(item.bg || pal[0], 1, pal[0]));
        pg.addColorStop(1, pal[1]);
        ctx.fillStyle = pg;
        ctx.fillRect(px, py, pw, ph);
        // Subtle editorial frame cross-hair mark in center
        const markR = Math.min(pw, ph) * 0.16;
        if (markR > 1) {
          ctx.strokeStyle = "rgba(255,255,255,0.12)";
          ctx.lineWidth = 1.4 * s;
          ctx.beginPath();
          ctx.arc(px + pw / 2, py + ph / 2, markR, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();

      // Subtle translucent masking tape at top
      if (opts.showTape !== false) {
        ctx.save();
        ctx.translate(0, ly - 2 * s);
        ctx.rotate(-0.06);
        ctx.fillStyle = "rgba(236, 224, 192, 0.72)";
        ctx.fillRect(-38 * s, -10 * s, 76 * s, 20 * s);
        ctx.restore();
      }

      // Handwritten-style bottom polaroid caption
      if (item.title || item.caption) {
        ctx.fillStyle = "#1f2430";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${Math.round(17 * s)}px ${CJK_SANS}`;
        ctx.fillText(item.title || item.caption || "", 0, ly + ch - bottomPad * 0.56);
        if (item.title && item.caption) {
          ctx.font = `500 ${Math.round(12 * s)}px ${MONO_FONT}`;
          ctx.fillStyle = "#64748b";
          ctx.fillText(item.caption, 0, ly + ch - bottomPad * 0.24);
        }
      }

      ctx.restore();
    });
    ctx.restore();
  };

  const mapRoute: MotionEffectsPrimitives["mapRoute"] = (
    stops,
    x,
    y,
    cw,
    ch,
    progress,
    opts = {}
  ) => {
    if (stops.length < 2) return;
    const isPaper = opts.theme === "paper";
    const ac = opts.accentColor || "#f5b642";
    const prog = easeInOut(clamp(progress, 0, 1));
    const rad = 18 * s;

    ctx.save();
    // Map board shell
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 32 * s;
    ctx.shadowOffsetY = 14 * s;
    drawRoundedRectPath(ctx, x, y, cw, ch, rad);
    ctx.fillStyle = isPaper ? "#ebe4d4" : "#0e1522";
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, x, y, cw, ch, rad);
    ctx.clip();

    // Optional real map tile backdrop when `geo: { lat, lon, zoom, style }` is provided
    let drewGeoMap = false;
    if (opts.geo && assetImages) {
      const gLat = clamp(Number.isFinite(Number(opts.geo.lat)) ? Number(opts.geo.lat) : 0, -80, 80);
      const gLon = clamp(Number.isFinite(Number(opts.geo.lon)) ? Number(opts.geo.lon) : 0, -180, 180);
      const gZ = Math.round(clamp(Number(opts.geo.zoom ?? 11), 3, 15));
      const gSt =
        opts.geo.style === "dark" || opts.geo.style === "light" || opts.geo.style === "terrain"
          ? opts.geo.style
          : "voyager";
      const gImg = assetImages.get(`__map_${gLat.toFixed(2)}_${gLon.toFixed(2)}_z${gZ}_${gSt}`);
      if (gImg && gImg.complete && gImg.naturalWidth > 0) {
        drawCoverImage(ctx, gImg, x, y, cw, ch);
        ctx.fillStyle = isPaper ? "rgba(235,228,212,0.16)" : "rgba(8,12,22,0.22)";
        ctx.fillRect(x, y, cw, ch);
        drewGeoMap = true;
      }
    }

    // Stylized topographic contour ellipses (fallback when no real geo backdrop is loaded)
    if (!drewGeoMap) {
      ctx.strokeStyle = isPaper ? "rgba(92,78,56,0.12)" : "rgba(148,163,184,0.09)";
      ctx.lineWidth = 1.3 * s;
      for (let i = 0; i < 6; i++) {
        ctx.beginPath();
        ctx.ellipse(
          x + cw * (0.22 + i * 0.13),
          y + ch * (0.35 + ((i * 37) % 30) / 100),
          cw * (0.18 + (i % 3) * 0.08),
          ch * (0.14 + (i % 2) * 0.09),
          0.3 * i,
          0,
          Math.PI * 2
        );
        ctx.stroke();
      }
    }

    // Lat/Lon cartographic graticule
    const step = 64 * s;
    ctx.strokeStyle = isPaper ? "rgba(60,50,35,0.08)" : "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = x + step; gx < x + cw; gx += step) {
      ctx.moveTo(gx, y);
      ctx.lineTo(gx, y + ch);
    }
    for (let gy = y + step; gy < y + ch; gy += step) {
      ctx.moveTo(x, gy);
      ctx.lineTo(x + cw, gy);
    }
    ctx.stroke();

    // Header badge
    if (opts.title || opts.routeTag) {
      ctx.font = `700 ${Math.round(18 * s)}px ${MONO_FONT}`;
      ctx.fillStyle = isPaper ? "#332b20" : "#e2e8f0";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText((opts.title || opts.routeTag || "").toUpperCase(), x + 22 * s, y + 18 * s);
    }

    const pts = stops.map((st) => ({
      px: x + clamp(st.x, 0.08, 0.92) * cw,
      py: y + clamp(st.y, 0.16, 0.86) * ch,
      label: st.label,
      sublabel: st.sublabel,
    }));

    // Draw dashed full planned route softly underneath
    ctx.save();
    ctx.setLineDash([8 * s, 8 * s]);
    ctx.strokeStyle = isPaper ? "rgba(60,50,35,0.22)" : "rgba(255,255,255,0.18)";
    ctx.lineWidth = 2.5 * s;
    ctx.beginPath();
    pts.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.px, pt.py);
      else {
        const prev = pts[idx - 1]!;
        const mx = (prev.px + pt.px) / 2;
        const my = (prev.py + pt.py) / 2 - 42 * s;
        ctx.quadraticCurveTo(mx, my, pt.px, pt.py);
      }
    });
    ctx.stroke();
    ctx.restore();

    // Draw glowing animated active route legs
    const legs = pts.length - 1;
    const totalLegP = prog * legs;
    let headX = pts[0]!.px;
    let headY = pts[0]!.py;

    ctx.save();
    ctx.strokeStyle = ac;
    ctx.lineWidth = 4.2 * s;
    ctx.lineCap = "round";
    ctx.shadowColor = ac;
    ctx.shadowBlur = 12 * s;
    for (let leg = 0; leg < legs; leg++) {
      const lp = clamp(totalLegP - leg, 0, 1);
      if (lp <= 0.001) break;
      const a = pts[leg]!;
      const b = pts[leg + 1]!;
      const mx = (a.px + b.px) / 2;
      const my = (a.py + b.py) / 2 - 42 * s;
      const segs = 24;
      const maxSeg = Math.max(1, Math.round(segs * lp));
      ctx.beginPath();
      ctx.moveTo(a.px, a.py);
      for (let k = 1; k <= maxSeg; k++) {
        const u = k / segs;
        const omt = 1 - u;
        headX = omt * omt * a.px + 2 * omt * u * mx + u * u * b.px;
        headY = omt * omt * a.py + 2 * omt * u * my + u * u * b.py;
        ctx.lineTo(headX, headY);
      }
      ctx.stroke();
    }
    ctx.restore();

    // Animated moving traveler beacon at head of route
    ctx.save();
    ctx.fillStyle = withAlpha(ac, 0.22);
    ctx.beginPath();
    ctx.arc(headX, headY, 16 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(headX, headY, 6 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Draw city stop pins & crisp label pills
    pts.forEach((pt, idx) => {
      const reached = idx === 0 || totalLegP >= idx - 0.05;
      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.px, pt.py, reached ? 7.5 * s : 5.5 * s, 0, Math.PI * 2);
      ctx.fillStyle = reached ? ac : isPaper ? "#9c917e" : "#475569";
      ctx.fill();
      ctx.strokeStyle = isPaper ? "#ebe4d4" : "#0e1522";
      ctx.lineWidth = 2.5 * s;
      ctx.stroke();

      // Pill badge above pin (only when non-empty, broadcast-legible 20px at 1080p)
      if (pt.label && pt.label.trim()) {
        ctx.font = `700 ${Math.round(20 * s)}px ${CJK_SANS}`;
        const tw = ctx.measureText(pt.label).width + 26 * s;
        const th = 34 * s;
        const bx = clamp(pt.px - tw / 2, x + 12 * s, x + cw - tw - 12 * s);
        const by = clamp(pt.py - th - 16 * s, y + 46 * s, y + ch - th - 12 * s);
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.35)";
        ctx.shadowBlur = 10 * s;
        ctx.shadowOffsetY = 3 * s;
        drawRoundedRectPath(ctx, bx, by, tw, th, 9 * s);
        ctx.fillStyle = reached
          ? isPaper
            ? "#1e1b18"
            : "rgba(15, 23, 42, 0.94)"
          : isPaper
          ? "rgba(255,255,255,0.72)"
          : "rgba(15, 23, 42, 0.62)";
        ctx.fill();
        ctx.restore();
        drawRoundedRectPath(ctx, bx, by, tw, th, 9 * s);
        ctx.strokeStyle = reached ? ac : "rgba(255,255,255,0.18)";
        ctx.lineWidth = 1.4 * s;
        ctx.stroke();
        ctx.fillStyle = reached ? "#ffffff" : isPaper ? "#574d3d" : "#94a3b8";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(pt.label, bx + tw / 2, by + th / 2);
      }
      ctx.restore();
    });

    ctx.restore();

    // Crisp border
    drawRoundedRectPath(ctx, x, y, cw, ch, rad);
    ctx.strokeStyle = isPaper ? "rgba(60,50,35,0.2)" : "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1.4 * s;
    ctx.stroke();
    ctx.restore();
  };

  return {
    auroraBg,
    stinger,
    vfx,
    browserWindow,
    terminalCard,
    cursor,
    bentoGrid,
    kineticTitle,
    wordPop,
    photoStack,
    mapRoute,
  };
}
