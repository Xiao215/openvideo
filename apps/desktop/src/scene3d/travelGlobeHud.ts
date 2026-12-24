import type {
  TravelGlobeSceneConfig,
  TravelGlobeStyle,
  TravelLeg,
  TravelMode,
} from "@video-editor/shared";

export interface ProjectedCityPin {
  name: string;
  country: string;
  x: number; // pixel x
  y: number; // pixel y
  priority: number; // higher wins collision avoidance
  highlight?: boolean;
  ring?: boolean;
}

const MONTHS_SHORT = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const MONTHS_FULL = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const MODE_HEX: Record<TravelMode, string> = {
  Flight: "#38bdf8",
  Train: "#10b981",
  Bus: "#f59e0b",
  Car: "#a78bfa",
  Unknown: "#94a3b8",
};

interface StylePalette {
  serif: string;
  sans: string;
  script: string;
  accent: string;
  accentWarm: string;
  yearColors?: [string, string, string, string];
  useWrappedLayout?: boolean;
}

function getStylePalette(style: TravelGlobeStyle): StylePalette {
  const jakarta = "'Plus Jakarta Sans', 'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif";
  const caveat = "'Caveat', 'Brush Script MT', 'Segoe Script', 'Georgia', cursive";
  if (style === "wrapped") {
    return {
      serif: jakarta,
      sans: jakarta,
      script: caveat,
      accent: "#7dd3fc",
      accentWarm: "#fde09b",
      yearColors: ["#7dd3fc", "#6ee7b7", "#fcd34d", "#d8b4fe"],
      useWrappedLayout: true,
    };
  }
  if (style === "modern") {
    return {
      serif: jakarta,
      sans: jakarta,
      script: jakarta,
      accent: "#38bdf8",
      accentWarm: "#60a5fa",
    };
  }
  if (style === "journal") {
    return {
      serif: "'Georgia', 'Baskerville', 'Times New Roman', serif",
      sans: jakarta,
      script: caveat,
      accent: "#fbbf24",
      accentWarm: "#fde09b",
      yearColors: ["#7dd3fc", "#6ee7b7", "#fcd34d", "#d8b4fe"],
      useWrappedLayout: true,
    };
  }
  // Editorial (Apple/Condé Nast luxury serif)
  return {
    serif: "'Didot', 'Baskerville', 'Georgia', 'Times New Roman', serif",
    sans: jakarta,
    script: caveat,
    accent: "#60a5fa",
    accentWarm: "#fbbf24",
  };
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

/** Crisp vector-drawn country flags on Canvas2D (no missing/blurry OS emoji!). */
export function drawVectorFlag(
  ctx: CanvasRenderingContext2D,
  country: string,
  x: number,
  y: number,
  w: number,
  h: number
) {
  ctx.save();
  // Rounded flag clip
  const r = Math.max(2, h * 0.16);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();

  const code = country.toUpperCase();
  if (code === "CA") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(x, y, w * 0.27, h);
    ctx.fillRect(x + w * 0.73, y, w * 0.27, h);
    // Stylized maple diamond
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - h * 0.28);
    ctx.lineTo(cx + w * 0.11, cy);
    ctx.lineTo(cx, cy + h * 0.26);
    ctx.lineTo(cx - w * 0.11, cy);
    ctx.closePath();
    ctx.fill();
  } else if (code === "US") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#dc2626";
    for (let i = 0; i < 7; i++) {
      ctx.fillRect(x, y + (i * 2 * h) / 13, w, h / 13);
    }
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(x, y, w * 0.44, h * 0.54);
    ctx.fillStyle = "#ffffff";
    for (let rIdx = 0; rIdx < 3; rIdx++) {
      for (let cIdx = 0; cIdx < 4; cIdx++) {
        ctx.fillRect(
          x + w * (0.07 + cIdx * 0.095),
          y + h * (0.1 + rIdx * 0.16),
          Math.max(1.2, w * 0.04),
          Math.max(1.2, w * 0.04)
        );
      }
    }
  } else if (code === "JP") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#dc2626";
    ctx.beginPath();
    ctx.arc(x + w * 0.5, y + h * 0.5, h * 0.28, 0, Math.PI * 2);
    ctx.fill();
  } else if (code === "CN") {
    ctx.fillStyle = "#de2910";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#ffde00";
    ctx.beginPath();
    ctx.arc(x + w * 0.22, y + h * 0.32, h * 0.15, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 4; i++) {
      const ang = -0.7 + i * 0.46;
      ctx.beginPath();
      ctx.arc(
        x + w * 0.22 + Math.cos(ang) * w * 0.2,
        y + h * 0.32 + Math.sin(ang) * h * 0.28,
        h * 0.055,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  } else if (code === "HK") {
    ctx.fillStyle = "#de2910";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#ffffff";
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * h * 0.16, cy + Math.sin(a) * h * 0.16, h * 0.1, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (code === "KR") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    const tr = h * 0.26;
    ctx.fillStyle = "#cd2e3a";
    ctx.beginPath();
    ctx.arc(cx, cy, tr, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = "#0047a0";
    ctx.beginPath();
    ctx.arc(cx, cy, tr, 0, Math.PI);
    ctx.fill();
    ctx.fillStyle = "#111827";
    ctx.fillRect(x + w * 0.14, y + h * 0.18, w * 0.14, h * 0.08);
    ctx.fillRect(x + w * 0.72, y + h * 0.18, w * 0.14, h * 0.08);
    ctx.fillRect(x + w * 0.14, y + h * 0.74, w * 0.14, h * 0.08);
    ctx.fillRect(x + w * 0.72, y + h * 0.74, w * 0.14, h * 0.08);
  } else if (code === "SG" || code === "ID") {
    ctx.fillStyle = "#ef4444";
    ctx.fillRect(x, y, w, h * 0.5);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y + h * 0.5, w, h * 0.5);
  } else if (code === "FR") {
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(x, y, w / 3, h);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x + w / 3, y, w / 3, h);
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(x + (2 * w) / 3, y, w / 3, h);
  } else if (code === "GB") {
    ctx.fillStyle = "#1e3a8a";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x + w * 0.4, y, w * 0.2, h);
    ctx.fillRect(x, y + h * 0.38, w, h * 0.24);
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(x + w * 0.44, y, w * 0.12, h);
    ctx.fillRect(x, y + h * 0.43, w, h * 0.14);
  } else {
    ctx.fillStyle = "#334155";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(x, y + h * 0.35, w, h * 0.3);
  }
  ctx.restore();

  // Subtle crisp border
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.28)";
  ctx.lineWidth = Math.max(0.8, h * 0.04);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.stroke();
  ctx.restore();
}

function drawModeBadgeIcon(
  ctx: CanvasRenderingContext2D,
  mode: TravelMode,
  cx: number,
  cy: number,
  r: number,
  color: string
) {
  ctx.save();
  ctx.fillStyle = "rgba(10, 16, 28, 0.92)";
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, r * 0.12);
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.translate(cx, cy);
  const s = r * 0.56;
  if (mode === "Flight") {
    // Crisp vector airplane facing right
    ctx.beginPath();
    ctx.moveTo(s, 0);
    ctx.lineTo(s * 0.2, -s * 0.22);
    ctx.lineTo(-s * 0.25, -s * 0.92);
    ctx.lineTo(-s * 0.48, -s * 0.92);
    ctx.lineTo(-s * 0.22, -s * 0.2);
    ctx.lineTo(-s * 0.72, -s * 0.15);
    ctx.lineTo(-s * 0.92, -s * 0.45);
    ctx.lineTo(-s * 1.0, -s * 0.45);
    ctx.lineTo(-s * 0.86, 0);
    ctx.lineTo(-s * 1.0, s * 0.45);
    ctx.lineTo(-s * 0.92, s * 0.45);
    ctx.lineTo(-s * 0.72, s * 0.15);
    ctx.lineTo(-s * 0.22, s * 0.2);
    ctx.lineTo(-s * 0.48, s * 0.92);
    ctx.lineTo(-s * 0.25, s * 0.92);
    ctx.lineTo(s * 0.2, s * 0.22);
    ctx.closePath();
    ctx.fill();
  } else if (mode === "Train") {
    ctx.beginPath();
    ctx.roundRect(-s * 0.75, -s * 0.65, s * 1.5, s * 1.15, s * 0.28);
    ctx.fill();
    ctx.fillStyle = "#0a101c";
    ctx.fillRect(-s * 0.52, -s * 0.42, s * 1.04, s * 0.4);
  } else if (mode === "Bus") {
    ctx.beginPath();
    ctx.roundRect(-s * 0.8, -s * 0.55, s * 1.6, s * 1.0, s * 0.22);
    ctx.fill();
    ctx.fillStyle = "#0a101c";
    ctx.fillRect(-s * 0.58, -s * 0.35, s * 1.16, s * 0.36);
  } else {
    ctx.beginPath();
    ctx.roundRect(-s * 0.82, -s * 0.15, s * 1.64, s * 0.55, s * 0.2);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(-s * 0.48, -s * 0.55, s * 0.96, s * 0.45, s * 0.18);
    ctx.fill();
  }
  ctx.restore();
}

function formatDateReadable(iso: string): string {
  const m = parseInt(iso.slice(5, 7), 10) || 1;
  const d = parseInt(iso.slice(8, 10), 10) || 1;
  return `${MONTHS_FULL[Math.max(0, Math.min(11, m - 1))]} ${d}`;
}

export interface HudFrameState {
  timeSec: number;
  activeLeg: TravelLeg | null;
  legProgress: number; // 0..1
  unlockedCountries: string[];
  projectedPins: ProjectedCityPin[];
}

/**
 * Draw the complete broadcast-grade Travel Wrapped HUD onto a Canvas2D matching output dimensions.
 */
export function drawTravelGlobeHud(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  config: TravelGlobeSceneConfig,
  state: HudFrameState
) {
  ctx.clearRect(0, 0, w, h);
  const scale = Math.min(w, h) / 1080;
  const pal = getStylePalette(config.style);
  const { timeSec, activeLeg, legProgress, unlockedCountries, projectedPins } = state;

  // 1. Floating 3D-Projected City Pins (drawn BEFORE top/bottom scrims with collision avoidance!)
  const placedBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  const sortedPins = [...projectedPins].sort((a, b) => b.priority - a.priority);
  const isOutro = timeSec >= config.outroStartSec;
  const minPinY = h * (isOutro ? 0.06 : 0.21);
  const maxPinY = h * (isOutro ? 0.51 : 0.72);

  for (const pin of sortedPins) {
    if (pin.x < w * 0.06 || pin.x > w * 0.94 || pin.y < minPinY || pin.y > maxPinY) continue;
    const fontPx = Math.round((pin.highlight ? 26 : 22) * scale);
    ctx.font = `600 ${fontPx}px ${pal.sans}`;
    const textW = ctx.measureText(pin.name).width;
    const flagW = Math.round(24 * scale);
    const flagH = Math.round(16 * scale);
    const padX = Math.round(12 * scale);
    const pillW = flagW + textW + padX * 2 + 8 * scale;
    const pillH = Math.round((pin.highlight ? 42 : 36) * scale);

    // Offset label cleanly away from the dot & aircraft so pills never cover the 3D vehicle
    const placeLeft = pin.x + pillW + 28 * scale > w * 0.94;
    const px = placeLeft ? pin.x - pillW - 22 * scale : pin.x + 22 * scale;
    const py = pin.y - pillH / 2 + 12 * scale;
    const box = { x0: px - 6, y0: py - 6, x1: px + pillW + 6, y1: py + pillH + 6 };

    const overlaps = placedBoxes.some(
      (b) => !(box.x1 < b.x0 || box.x0 > b.x1 || box.y1 < b.y0 || box.y0 > b.y1)
    );
    if (overlaps) continue;
    placedBoxes.push(box);

    // Anchor node ring on globe
    if (pin.ring) {
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = Math.max(2, 2.6 * scale);
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, 7 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, 2.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Glass pill
    ctx.save();
    ctx.fillStyle = pin.highlight ? "rgba(10, 16, 28, 0.86)" : "rgba(8, 12, 22, 0.74)";
    ctx.strokeStyle = pin.highlight ? "rgba(147, 197, 253, 0.72)" : "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = Math.max(1, (pin.highlight ? 2.0 : 1.2) * scale);
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.stroke();

    drawVectorFlag(ctx, pin.country, px + padX, py + (pillH - flagH) / 2, flagW, flagH);
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(pin.name, px + padX + flagW + 8 * scale, py + pillH / 2 + 1 * scale);
    ctx.restore();
  }

  // 2. OPENING SEQUENCE (0 .. introEndSec)
  if (timeSec < config.introEndSec) {
    const enter = easeOutCubic(timeSec / 1.15);
    const exit = timeSec > config.introEndSec - 0.9 ? 1 - easeOutCubic((timeSec - (config.introEndSec - 0.9)) / 0.9) : 1;
    const alpha = Math.max(0, Math.min(1, enter * exit));

    ctx.save();
    // Subtle center radial contrast veil so white title always pops cleanly over sunlit clouds
    const rg = ctx.createRadialGradient(w * 0.5, h * 0.47, w * 0.05, w * 0.5, h * 0.47, w * 0.58);
    rg.addColorStop(0, `rgba(4, 8, 18, ${0.46 * alpha})`);
    rg.addColorStop(1, "rgba(4, 8, 18, 0)");
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, w, h);

    ctx.globalAlpha = alpha;
    const lift = (1 - enter) * 28 * scale;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,0,0,0.65)";
    ctx.shadowBlur = 24 * scale;

    // Top name line ("Shirley's" in expressive warm script for Wrapped/Journal, or tracked Editorial)
    if (pal.useWrappedLayout) {
      const topPx = Math.round(132 * scale);
      ctx.font = `700 ${topPx}px ${pal.script}`;
      ctx.fillStyle = pal.accentWarm;
      ctx.fillText(`${config.personName}’s`, w * 0.5, h * 0.275 + lift);

      const mainPx = Math.round(92 * scale);
      ctx.font = `800 ${mainPx}px ${pal.sans}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(config.titleMain, w * 0.5, h * 0.365 + lift);

      // Giant Iconic 4-Color Year ("2026")
      const yearPx = Math.round(296 * scale);
      ctx.font = `800 ${yearPx}px ${pal.sans}`;
      const digits = config.year.split("");
      const totalW = digits.reduce((s, d) => s + ctx.measureText(d).width, 0);
      let dx = w * 0.5 - totalW / 2;
      digits.forEach((d, idx) => {
        const dw = ctx.measureText(d).width;
        ctx.fillStyle = (pal.yearColors ?? ["#7dd3fc", "#6ee7b7", "#fcd34d", "#d8b4fe"])[idx % 4]!;
        ctx.fillText(d, dx + dw / 2, h * 0.495 + lift);
        dx += dw;
      });

      // Gently arched hand-drawn golden brush underline
      ctx.save();
      const uw = 540 * scale * enter;
      const uy = h * 0.578 + lift;
      ctx.strokeStyle = pal.accentWarm;
      ctx.lineWidth = Math.max(4, 7 * scale);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(w * 0.5 - uw * 0.5, uy + 6 * scale);
      ctx.quadraticCurveTo(w * 0.5, uy - 10 * scale, w * 0.5 + uw * 0.5, uy - 2 * scale);
      ctx.stroke();
      ctx.restore();

      const subPx = Math.round(32 * scale);
      ctx.font = `600 ${subPx}px ${pal.sans}`;
      ctx.fillStyle = "rgba(248, 250, 252, 0.94)";
      ctx.fillText(config.subtitle.replace(" · ", ", "), w * 0.5, h * 0.625 + lift);
    } else {
      const topPx = Math.round(34 * scale);
      ctx.font = `600 ${topPx}px ${pal.sans}`;
      ctx.fillStyle = config.style === "editorial" ? "rgba(241, 245, 249, 0.94)" : pal.accent;
      const topText = config.style === "editorial" ? config.titleTop.split("").join(" ") : config.titleTop;
      ctx.fillText(topText, w * 0.5, h * 0.325 + lift);

      const mainPx = Math.round(108 * scale);
      ctx.font = `${config.style === "modern" ? "700" : "400"} ${mainPx}px ${pal.serif}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(config.titleMain, w * 0.5, h * 0.398 + lift);

      const yearPx = Math.round(285 * scale);
      ctx.font = `${config.style === "modern" ? "800" : "400"} ${yearPx}px ${pal.serif}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(config.year, w * 0.5, h * 0.535 + lift);

      const lineW = 120 * scale * enter;
      ctx.fillStyle = pal.accent;
      ctx.fillRect(w * 0.5 - lineW / 2, h * 0.628 + lift, lineW, 2 * scale);

      const subPx = Math.round(33 * scale);
      ctx.font = `500 ${subPx}px ${pal.sans}`;
      ctx.fillStyle = "#f1f5f9";
      ctx.fillText(config.subtitle, w * 0.5, h * 0.665 + lift);
    }
    ctx.restore();
    return;
  }

  // 3. ACTIVE JOURNEY HUD (introEndSec .. outroStartSec)
  if (timeSec < config.outroStartSec && activeLeg) {
    const hudIn = easeOutCubic((timeSec - config.introEndSec) / 0.65);
    const hudOut =
      timeSec > config.outroStartSec - 0.65
        ? 1 - easeOutCubic((timeSec - (config.outroStartSec - 0.65)) / 0.65)
        : 1;
    const alpha = Math.max(0, Math.min(1, hudIn * hudOut));

    ctx.save();
    // Dual cinematic contrast scrims (ensures 100% typography clarity over bright clouds & dark land!)
    const topGrad = ctx.createLinearGradient(0, 0, 0, h * 0.25);
    topGrad.addColorStop(0, `rgba(4, 7, 15, ${0.84 * alpha})`);
    topGrad.addColorStop(0.65, `rgba(4, 7, 15, ${0.42 * alpha})`);
    topGrad.addColorStop(1, "rgba(4, 7, 15, 0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, w, h * 0.25);

    const botGrad = ctx.createLinearGradient(0, h * 0.66, 0, h);
    botGrad.addColorStop(0, "rgba(4, 7, 15, 0)");
    botGrad.addColorStop(0.38, `rgba(4, 7, 15, ${0.58 * alpha})`);
    botGrad.addColorStop(1, `rgba(4, 7, 15, ${0.92 * alpha})`);
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, h * 0.66, w, h * 0.34);

    ctx.globalAlpha = alpha;
    const padX = 76 * scale;

    // TOP HEADER: Year + Readable Date (Left) | Journey # (Right)
    const topY = h * 0.088;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.font = `600 ${Math.round(22 * scale)}px ${pal.sans}`;
    ctx.fillStyle = "rgba(203, 213, 225, 0.80)";
    ctx.fillText(config.year, padX, topY);

    ctx.font = pal.useWrappedLayout
      ? `700 ${Math.round(74 * scale)}px ${pal.script}`
      : `${config.style === "modern" ? "700" : "400"} ${Math.round(62 * scale)}px ${pal.serif}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(formatDateReadable(activeLeg.date), padX, topY + (pal.useWrappedLayout ? 66 : 64) * scale);

    ctx.textAlign = "right";
    ctx.font = `600 ${Math.round(21 * scale)}px ${pal.sans}`;
    ctx.fillStyle = "rgba(203, 213, 225, 0.78)";
    ctx.fillText(pal.useWrappedLayout ? "Journey" : "JOURNEY", w - padX, topY);

    ctx.font = pal.useWrappedLayout
      ? `800 ${Math.round(58 * scale)}px ${pal.sans}`
      : `${config.style === "modern" ? "700" : "400"} ${Math.round(62 * scale)}px ${pal.serif}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(`${Math.max(1, activeLeg.index)}`, w - padX, topY + 64 * scale);

    // 12-Month Calendar Scrubber
    const barY = topY + 94 * scale;
    const barW = w - padX * 2;
    ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
    ctx.fillRect(padX, barY, barW, 2.5 * scale);

    const dayOfYear = activeLeg.monthIndex + ((parseInt(activeLeg.date.slice(8, 10), 10) || 15) / 31);
    const yearFrac = Math.max(0.02, Math.min(1, dayOfYear / 12));
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(padX, barY, barW * yearFrac, 3 * scale);
    ctx.beginPath();
    ctx.arc(padX + barW * yearFrac, barY + 1.5 * scale, 6.5 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Month letters
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.font = `600 ${Math.round(20 * scale)}px ${pal.sans}`;
    MONTHS_SHORT.forEach((mLbl, idx) => {
      const mx = padX + (barW * (idx + 0.5)) / 12;
      ctx.fillStyle = idx <= activeLeg.monthIndex ? "#ffffff" : "rgba(148, 163, 184, 0.55)";
      ctx.fillText(mLbl, mx, barY + 14 * scale);
    });

    // Unlocked Country Flag Strip (shown under top scrubber only in non-wrapped modes; Wrapped displays inline flags in bottom 3-col HUD!)
    if (!pal.useWrappedLayout) {
      const flagY = barY + 48 * scale;
      const fW = 30 * scale;
      const fH = 20 * scale;
      unlockedCountries.slice(0, 14).forEach((cc, i) => {
        drawVectorFlag(ctx, cc, padX + i * (fW + 10 * scale), flagY, fW, fH);
      });
    }

    // BOTTOM FLIGHT / ROUTE CARD (High Contrast Both Cities!)
    const routeY = h * 0.785;
    const modeColor = MODE_HEX[activeLeg.mode] ?? "#38bdf8";
    const cityPx = Math.round((pal.useWrappedLayout ? 46 : 48) * scale);
    const flagBigW = 34 * scale;
    const flagBigH = 23 * scale;

    // Departure city (left)
    drawVectorFlag(ctx, activeLeg.from.country, padX, routeY - flagBigH * 0.52, flagBigW, flagBigH);
    ctx.font = pal.useWrappedLayout
      ? `700 ${cityPx}px ${pal.sans}`
      : `${config.style === "modern" ? "700" : "400"} ${cityPx}px ${pal.serif}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(226, 232, 240, 0.88)";
    const fromName = activeLeg.from.name;
    ctx.fillText(fromName, padX + flagBigW + 14 * scale, routeY);
    const fromEndX = padX + flagBigW + 14 * scale + ctx.measureText(fromName).width + 20 * scale;

    // Arrival city (right)
    ctx.textAlign = "right";
    ctx.fillStyle = "#ffffff";
    const toName = activeLeg.to.name;
    const toW = ctx.measureText(toName).width;
    ctx.fillText(toName, w - padX, routeY);
    const toFlagX = w - padX - toW - 14 * scale - flagBigW;
    drawVectorFlag(ctx, activeLeg.to.country, toFlagX, routeY - flagBigH * 0.52, flagBigW, flagBigH);
    const toStartX = toFlagX - 20 * scale;

    // Progress connector between departure & arrival (dashed for unrecorded transfer!)
    if (toStartX - fromEndX > 48 * scale) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.lineWidth = 2.6 * scale;
      if (activeLeg.isGapConnector) ctx.setLineDash([6 * scale, 8 * scale]);
      ctx.beginPath();
      ctx.moveTo(fromEndX, routeY);
      ctx.lineTo(toStartX, routeY);
      ctx.stroke();

      const curX = fromEndX + (toStartX - fromEndX) * Math.max(0.04, Math.min(0.96, legProgress));
      if (!activeLeg.isGapConnector) {
        ctx.strokeStyle = modeColor;
        ctx.lineWidth = 3.2 * scale;
        ctx.beginPath();
        ctx.moveTo(fromEndX, routeY);
        ctx.lineTo(curX, routeY);
        ctx.stroke();
        drawModeBadgeIcon(ctx, activeLeg.mode, curX, routeY, 17 * scale, modeColor);
      } else {
        ctx.fillStyle = "#f8fafc";
        ctx.beginPath();
        ctx.arc(curX, routeY, 5.5 * scale, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Service & Segment Distance row
    const metaY = routeY + 46 * scale;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `500 ${Math.round(25 * scale)}px ${pal.sans}`;
    ctx.fillStyle = "rgba(203, 213, 225, 0.84)";
    const svcText = activeLeg.isGapConnector
      ? "Unrecorded connection"
      : activeLeg.fromAirport && activeLeg.toAirport
      ? `${activeLeg.service}  ·  ${activeLeg.fromAirport} → ${activeLeg.toAirport}`
      : activeLeg.service;
    ctx.fillText(svcText, padX, metaY);

    ctx.textAlign = "right";
    ctx.font = `600 ${Math.round(26 * scale)}px ${pal.sans}`;
    ctx.fillStyle = activeLeg.isGapConnector ? "rgba(148, 163, 184, 0.7)" : modeColor;
    const segDistStr = activeLeg.isGapConnector
      ? "—"
      : `${Math.round(activeLeg.distanceKm).toLocaleString()} km`;
    ctx.fillText(segDistStr, w - padX, metaY);

    // Live Rolling Stats Footer
    const odoY = metaY + 72 * scale;
    const liveKm = Math.round(
      activeLeg.cumDistanceBeforeKm +
        (activeLeg.cumDistanceAfterKm - activeLeg.cumDistanceBeforeKm) * legProgress
    );

    if (pal.useWrappedLayout) {
      // Crisp 3-Column Live Rolling Stats: kilometres | cities | countries & territories (+ inline unlocked flags!)
      const col1X = w * 0.21;
      const col2X = w * 0.50;
      const col3X = w * 0.79;
      const numPx = Math.round(52 * scale);
      const lblPx = Math.round(21 * scale);

      ctx.textAlign = "center";
      ctx.font = `700 ${numPx}px ${pal.sans}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(liveKm.toLocaleString(), col1X, odoY);
      ctx.font = `500 ${lblPx}px ${pal.sans}`;
      ctx.fillStyle = "rgba(148, 163, 184, 0.88)";
      ctx.fillText("kilometres", col1X, odoY + 40 * scale);

      const cityCount = Math.max(1, activeLeg.cumCitiesAfter ?? 2);
      ctx.font = `700 ${numPx}px ${pal.sans}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(`${cityCount}`, col2X, odoY);
      ctx.font = `500 ${lblPx}px ${pal.sans}`;
      ctx.fillStyle = "rgba(148, 163, 184, 0.88)";
      ctx.fillText(cityCount === 1 ? "city" : "cities", col2X, odoY + 40 * scale);

      const cCount = Math.max(1, unlockedCountries.length);
      const cText = `${cCount}`;
      ctx.font = `700 ${numPx}px ${pal.sans}`;
      const cTextW = ctx.measureText(cText).width;
      const shownFlags = unlockedCountries.slice(0, 3);
      const fW = 26 * scale;
      const fH = 18 * scale;
      const fGap = 6 * scale;
      const flagsBlockW = shownFlags.length > 0 ? 12 * scale + shownFlags.length * (fW + fGap) - fGap : 0;
      const startC3 = col3X - (cTextW + flagsBlockW) / 2;
      ctx.textAlign = "left";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(cText, startC3, odoY);
      shownFlags.forEach((cc, i) => {
        drawVectorFlag(ctx, cc, startC3 + cTextW + 12 * scale + i * (fW + fGap), odoY - fH * 0.52, fW, fH);
      });
      ctx.textAlign = "center";
      ctx.font = `500 ${lblPx}px ${pal.sans}`;
      ctx.fillStyle = "rgba(148, 163, 184, 0.88)";
      ctx.fillText(cCount === 1 ? "country" : "countries & territories", col3X, odoY + 40 * scale);
    } else {
      ctx.textAlign = "left";
      ctx.font = `600 ${Math.round(21 * scale)}px ${pal.sans}`;
      ctx.fillStyle = "rgba(148, 163, 184, 0.85)";
      ctx.fillText("TOTAL DISTANCE", padX, odoY);

      const earthX = (liveKm / 40075).toFixed(1);
      ctx.font = `500 ${Math.round(22 * scale)}px ${pal.sans}`;
      ctx.fillStyle = "rgba(147, 197, 253, 0.85)";
      ctx.fillText(`${earthX}× around Earth`, padX, odoY + 32 * scale);

      ctx.textAlign = "right";
      ctx.font = `${config.style === "modern" ? "700" : "400"} ${Math.round(64 * scale)}px ${pal.serif}`;
      ctx.fillStyle = "#ffffff";
      const kmNum = liveKm.toLocaleString();
      ctx.fillText(kmNum, w - padX - 66 * scale, odoY + 8 * scale);
      ctx.font = `400 ${Math.round(32 * scale)}px ${pal.serif}`;
      ctx.fillStyle = "rgba(203, 213, 225, 0.85)";
      ctx.fillText("km", w - padX, odoY + 14 * scale);
    }

    ctx.restore();
    return;
  }

  // 4. GRAND FINALE YEAR-END SUMMARY CARD (outroStartSec .. durationSec)
  if (timeSec >= config.outroStartSec) {
    const p = Math.max(0, timeSec - config.outroStartSec);
    const fade = easeOutCubic(p / 1.1);
    const countP = easeOutCubic(p / 2.2);
    const s = config.summary;

    ctx.save();
    // Deep velvet backdrop over lower half so summary typography has 100% broadcast contrast (never lost on clouds!)
    const g = ctx.createLinearGradient(0, h * 0.43, 0, h);
    g.addColorStop(0, "rgba(3, 6, 13, 0)");
    g.addColorStop(0.16, `rgba(3, 6, 13, ${0.84 * fade})`);
    g.addColorStop(0.32, `rgba(3, 6, 13, ${0.96 * fade})`);
    g.addColorStop(1, `rgba(3, 6, 13, ${0.99 * fade})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, h * 0.43, w, h * 0.57);

    ctx.globalAlpha = fade;
    const lift = (1 - fade) * 26 * scale;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Eyebrow / Warm Closing Headline
    if (pal.useWrappedLayout) {
      ctx.font = `700 ${Math.round(62 * scale)}px ${pal.script}`;
      ctx.fillStyle = pal.accentWarm;
      ctx.fillText(`What a ${config.year}, ${config.personName}!`, w * 0.5, h * 0.53 + lift);
    } else {
      ctx.font = `600 ${Math.round(24 * scale)}px ${pal.sans}`;
      ctx.fillStyle = "rgba(203, 213, 225, 0.9)";
      ctx.fillText(
        `${config.personName.toUpperCase()}’S ${config.year}  ·  ${s.totalJourneys} JOURNEYS`,
        w * 0.5,
        h * 0.535 + lift
      );
    }

    // Hero Total Distance roll-up
    const animKm = Math.round(s.totalDistanceKm * countP).toLocaleString();
    const heroFont = pal.useWrappedLayout
      ? `800 ${Math.round(112 * scale)}px ${pal.sans}`
      : `${config.style === "modern" ? "800" : "400"} ${Math.round(118 * scale)}px ${pal.serif}`;
    const unitFont = pal.useWrappedLayout
      ? `600 ${Math.round(46 * scale)}px ${pal.sans}`
      : `400 ${Math.round(48 * scale)}px ${pal.serif}`;
    ctx.font = heroFont;
    const numW = ctx.measureText(animKm).width;
    ctx.font = unitFont;
    const unitW = ctx.measureText(" km").width;
    const startX = w * 0.5 - (numW + unitW) / 2;

    ctx.textAlign = "left";
    ctx.font = heroFont;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(animKm, startX, h * 0.605 + lift);
    ctx.font = unitFont;
    ctx.fillStyle = "rgba(203, 213, 225, 0.88)";
    ctx.fillText(" km", startX + numW, h * 0.618 + lift);

    // Journeys + Times around Earth
    ctx.textAlign = "center";
    ctx.font = `500 ${Math.round(28 * scale)}px ${pal.sans}`;
    ctx.fillStyle = pal.useWrappedLayout ? "rgba(203, 213, 225, 0.88)" : pal.accent;
    ctx.fillText(
      pal.useWrappedLayout
        ? `${s.totalJourneys} journeys, ${(s.timesAroundEarth * countP).toFixed(1)} times around the Earth`
        : `${(s.timesAroundEarth * countP).toFixed(1)} times around the Earth`,
      w * 0.5,
      h * 0.656 + lift
    );

    // 4-Column Mode Breakdown
    const modes: Array<{ label: string; count: number; mode: TravelMode }> = [
      { label: "flights", count: s.flights, mode: "Flight" },
      { label: "buses", count: s.buses, mode: "Bus" },
      { label: "trains", count: s.trains, mode: "Train" },
      { label: "car trips", count: s.cars, mode: "Car" },
    ];
    const rowY = h * 0.72;
    const colSpan = w * 0.82;
    modes.forEach((mItem, idx) => {
      const cx = w * 0.09 + (colSpan * (idx + 0.5)) / 4;
      const color = MODE_HEX[mItem.mode];
      drawModeBadgeIcon(ctx, mItem.mode, cx - 34 * scale, rowY + lift, 18 * scale, color);
      ctx.textAlign = "left";
      ctx.font = `${config.style === "modern" ? "700" : "400"} ${Math.round(48 * scale)}px ${pal.serif}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(`${Math.round(mItem.count * countP)}`, cx - 6 * scale, rowY + 2 * scale + lift);

      ctx.textAlign = "center";
      ctx.font = `500 ${Math.round(22 * scale)}px ${pal.sans}`;
      ctx.fillStyle = "rgba(148, 163, 184, 0.88)";
      ctx.fillText(mItem.label, cx, rowY + 42 * scale + lift);
    });

    // Cities & Countries Row
    const cRowY = h * 0.805;
    ctx.textAlign = "center";
    ctx.font = `${config.style === "modern" ? "700" : "400"} ${Math.round(52 * scale)}px ${pal.serif}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(`${Math.round(s.uniqueCities * countP)}`, w * 0.3, cRowY + lift);
    ctx.fillText(`${Math.round(s.countries.length * countP)}`, w * 0.7, cRowY + lift);

    ctx.font = `500 ${Math.round(22 * scale)}px ${pal.sans}`;
    ctx.fillStyle = "rgba(148, 163, 184, 0.88)";
    ctx.fillText("cities", w * 0.3, cRowY + 38 * scale + lift);
    ctx.fillText("countries & territories", w * 0.7, cRowY + 38 * scale + lift);

    // Centered Country Flags Strip
    const flW = 40 * scale;
    const flH = 26 * scale;
    const flGap = 14 * scale;
    const totalFlW = s.countries.length * flW + Math.max(0, s.countries.length - 1) * flGap;
    const flX0 = w * 0.5 - totalFlW / 2;
    const flY = h * 0.858 + lift;
    s.countries.forEach((cc, i) => {
      drawVectorFlag(ctx, cc, flX0 + i * (flW + flGap), flY, flW, flH);
    });

    // Longest Journey + Most Visited City rows
    const padX = 86 * scale;
    const statY1 = h * 0.908 + lift;
    const statY2 = h * 0.94 + lift;
    ctx.font = `500 ${Math.round(24 * scale)}px ${pal.sans}`;
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(148, 163, 184, 0.88)";
    ctx.fillText("Longest journey", padX, statY1);
    ctx.fillText("Most visited city", padX, statY2);

    ctx.fillStyle = "#ffffff";
    ctx.font = `600 ${Math.round(24 * scale)}px ${pal.sans}`;
    ctx.fillText(`${s.longestLeg.from} to ${s.longestLeg.to}`, w * 0.38, statY1);
    ctx.fillText(s.mostVisitedCity.name, w * 0.38, statY2);

    ctx.textAlign = "right";
    ctx.fillStyle = pal.accent;
    ctx.fillText(`${s.longestLeg.distanceKm.toLocaleString()} km`, w - padX, statY1);
    ctx.fillText(`${s.mostVisitedCity.arrivals} arrivals`, w - padX, statY2);

    // Subtle attribution footer
    ctx.textAlign = "center";
    ctx.font = `400 ${Math.round(16 * scale)}px ${pal.sans}`;
    ctx.fillStyle = "rgba(148, 163, 184, 0.55)";
    ctx.fillText(
      "Imagery: NASA Blue/Black Marble & Sentinel-2 Cloudless (EOX) · OpenVideo 3D Engine",
      w * 0.5,
      h * 0.976 + lift
    );
    ctx.restore();
  }
}
