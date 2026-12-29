import { withAlpha } from "./motionPhysicsToolkit";

const CJK_SANS =
  '"Google Sans Flex Variable", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
const EDITORIAL_SERIF =
  '"Songti SC", "Noto Serif CJK SC", Georgia, "Times New Roman", serif';
const MONO_FONT =
  '"JetBrains Mono", "SF Mono", "Fira Code", ui-monospace, Menlo, monospace';

export interface NarrativePrimitives {
  docHeader: (
    dateStr: string,
    subtitle?: string,
    chapterPill?: string,
    opts?: { theme?: "dark" | "paper"; accentColor?: string; pillColor?: string }
  ) => void;
  tacticalMap: (
    config: {
      routes?: Array<{
        points: Array<[number, number]>;
        color?: string;
        dashed?: boolean;
        arrow?: boolean;
        label?: string;
        width?: number;
      }>;
      border?: {
        points: Array<[number, number]>;
        labelLeft?: string;
        labelRight?: string;
        color?: string;
      };
      markers?: Array<{
        x: number;
        y: number;
        label: string;
        kind?: "city" | "battle" | "blockade" | "capital";
        color?: string;
      }>;
    },
    x: number,
    y: number,
    cw: number,
    ch: number,
    progress: number,
    opts?: {
      style?: "parchment" | "transit" | "dark";
      title?: string;
      geo?: { lat: number; lon: number; zoom?: number; style?: "dark" | "voyager" | "light" | "terrain" };
    }
  ) => void;
  pictogramCard: (
    x: number,
    y: number,
    cw: number,
    ch: number,
    config: {
      title: string;
      totalIcons?: number;
      activeIcons?: number;
      valueText: string;
      sublabel?: string;
      iconColor?: string;
      lostColor?: string;
    },
    progress: number,
    opts?: { theme?: "paper" | "dark" }
  ) => void;
  flowDiagram: (
    nodes: Array<{ title: string; subtitle?: string; badge?: string; accent?: string }>,
    x: number,
    y: number,
    cw: number,
    ch: number,
    progress: number,
    opts?: { theme?: "paper" | "dark"; arrowColor?: string }
  ) => void;
  chapterPanel: (
    chapterNum: string,
    title: string,
    bodyLines: string[],
    progress: number,
    opts?: {
      quote?: string;
      speaker?: string;
      theme?: "paper" | "dark";
      accentColor?: string;
      assetId?: string;
    }
  ) => void;
  scaleCompare: (
    items: Array<{ label: string; value: number; unit?: string; color?: string; highlight?: boolean }>,
    x: number,
    y: number,
    cw: number,
    ch: number,
    progress: number,
    opts?: { title?: string; theme?: "dark" | "paper" }
  ) => void;
  subtitleBar: (
    primary: string,
    secondary?: string,
    opts?: { style?: "clean" | "capsule" | "bilingual" | "broadcast"; accentColor?: string; yRatio?: number }
  ) => void;
  badgePop: (
    title: string,
    subtitle: string | undefined,
    cx: number,
    cy: number,
    progress: number,
    opts?: { kind?: "medallion" | "stamp" | "thumbs_up"; color?: string; dimBackdrop?: boolean }
  ) => void;
  chapterCard: (
    num: string,
    title: string,
    eyebrow: string | undefined,
    t: number,
    dur: number,
    opts?: {
      backdropDim?: number;
      accentColor?: string;
      theme?: "dark" | "light";
      font?: "sans" | "serif";
      showRadar?: boolean;
      showBaseline?: boolean;
      subtitle?: string;
      numeralScale?: number;
      eyebrowScale?: number;
      radarOpacity?: number;
    }
  ) => void;
  diagonalSplit: (
    left: {
      title: string;
      eyebrow?: string;
      subtitle?: string;
      assetId?: string;
      bg?: string;
      dim?: number;
    },
    right: {
      title: string;
      eyebrow?: string;
      subtitle?: string;
      assetId?: string;
      bg?: string;
      dim?: number;
    },
    progress: number,
    opts?: {
      angleDeg?: number;
      centerBadge?: string;
      inactiveSide?: "left" | "right" | "none";
      dividerColor?: string;
      kenBurns?: boolean;
      labelScale?: number;
      labelY?: number;
    }
  ) => void;
  comparisonBars: (
    items: Array<{
      label: string;
      value: number;
      unit?: string;
      sublabel?: string;
      highlight?: boolean;
      color?: string;
      accentColor?: string;
    }>,
    x: number,
    y: number,
    cw: number,
    ch: number,
    progress: number,
    opts?: {
      title?: string;
      subtitle?: string;
      source?: string;
      unit?: string;
      theme?: "dark" | "light";
      accentColor?: string;
      font?: "sans" | "serif";
      backdropDim?: number;
      showGrid?: boolean;
      fullFrameBackdrop?: boolean;
      secondaryScale?: number;
    }
  ) => void;
  processFlow: (
    steps: Array<{
      num?: string;
      title: string;
      subtitle?: string;
      connector?: string;
      accent?: string;
      highlight?: boolean;
    }>,
    progress: number,
    opts?: {
      title?: string;
      subtitle?: string;
      source?: string;
      caption?: string;
      theme?: "dark" | "light";
      font?: "sans" | "serif";
      backdropDim?: number;
      showDots?: boolean;
      accentColor?: string;
      yCenter?: number;
      cardScale?: number;
      dotOpacity?: number;
    }
  ) => void;
  sourceCredit: (
    text: string,
    opts?: {
      position?: "top-right" | "bottom-right" | "bottom-left";
      alpha?: number;
    }
  ) => void;
  galleryFrame: (
    progress: number,
    opts?: {
      color?: string;
      startInset?: number;
      endInset?: number;
      expandStart?: number;
      expandEnd?: number;
      innerBorderColor?: string;
      topLabel?: string;
      bottomLabel?: string;
    }
  ) => void;
  editorialNotes: (
    title: string,
    rows: Array<
      | string
      | {
          label?: string;
          title?: string;
          items?: string[];
          lines?: string[];
        }
    >,
    progress: number,
    opts?: {
      backdropDim?: number;
      accentColor?: string;
      typewriter?: boolean;
    }
  ) => void;
}

interface NarrativeDeps {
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
  assetImages?: Map<string, HTMLImageElement>;
}

function rrect(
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

export function createNarrativePrimitives(deps: NarrativeDeps): NarrativePrimitives {
  const { ctx, w, h, s, accent, clamp, lerp, easeOut, easeInOut, easeBack, assetImages } = deps;

  const docHeader: NarrativePrimitives["docHeader"] = (
    dateStr,
    subtitle,
    chapterPill,
    opts = {}
  ) => {
    const isPaper = opts.theme === "paper";
    const ac = opts.accentColor || "#f5b642";
    const pc = opts.pillColor || "#b91c1c";

    ctx.save();
    // Top-left vertical bar + tabular date + context sublabel (ERO_6 / 文化数据库 style)
    const lx = 36 * s;
    const ly = 30 * s;
    ctx.fillStyle = ac;
    rrect(ctx, lx, ly, 5 * s, (subtitle ? 48 : 30) * s, 2.5 * s);
    ctx.fill();

    ctx.font = `800 ${Math.round(26 * s)}px ${MONO_FONT}`;
    ctx.fillStyle = isPaper ? "#1c1917" : "#f8fafc";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(dateStr, lx + 14 * s, ly - 1 * s);

    if (subtitle) {
      ctx.font = `600 ${Math.round(15 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isPaper ? "#57534e" : "#cbd5e1";
      ctx.fillText(subtitle, lx + 14 * s, ly + 29 * s);
    }

    // Optional top-right crimson/accent chapter indicator pill
    if (chapterPill) {
      ctx.font = `700 ${Math.round(17 * s)}px ${CJK_SANS}`;
      const tw = ctx.measureText(chapterPill).width + 28 * s;
      const th = 34 * s;
      const rx = w - tw - 36 * s;
      const ry = 32 * s;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.32)";
      ctx.shadowBlur = 14 * s;
      ctx.shadowOffsetY = 4 * s;
      rrect(ctx, rx, ry, tw, th, 8 * s);
      ctx.fillStyle = pc;
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(chapterPill, rx + tw / 2, ry + th / 2);
    }
    ctx.restore();
  };

  const tacticalMap: NarrativePrimitives["tacticalMap"] = (
    config,
    x,
    y,
    cw,
    ch,
    progress,
    opts = {}
  ) => {
    const style = opts.style || "parchment";
    const prog = easeInOut(clamp(progress, 0, 1));
    const rad = 16 * s;
    const toPx = (nx: number, ny: number): [number, number] => [
      x + clamp(nx, 0.04, 0.96) * cw,
      y + clamp(ny, 0.06, 0.94) * ch,
    ];

    ctx.save();
    // Map surface + elevation shadow
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.36)";
    ctx.shadowBlur = 28 * s;
    ctx.shadowOffsetY = 12 * s;
    rrect(ctx, x, y, cw, ch, rad);
    ctx.fillStyle =
      style === "parchment" ? "#dfd3b8" : style === "transit" ? "#e5e3d8" : "#0e1522";
    ctx.fill();
    ctx.restore();

    ctx.save();
    rrect(ctx, x, y, cw, ch, rad);
    ctx.clip();

    // Optional real map tile backdrop when `geo: { lat, lon, zoom, style }` is provided
    let drewGeoBackdrop = false;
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
        const iw = gImg.naturalWidth || 1;
        const ih = gImg.naturalHeight || 1;
        const srcR = iw / ih;
        const dstR = cw / Math.max(1, ch);
        let sx = 0,
          sy = 0,
          sw = iw,
          sh = ih;
        if (srcR > dstR) {
          sw = ih * dstR;
          sx = (iw - sw) / 2;
        } else {
          sh = iw / dstR;
          sy = (ih - sh) / 2;
        }
        ctx.drawImage(gImg, sx, sy, sw, sh, x, y, cw, ch);
        if (style === "parchment") {
          ctx.fillStyle = "rgba(223, 205, 168, 0.34)";
          ctx.fillRect(x, y, cw, ch);
        } else if (style === "dark") {
          ctx.fillStyle = "rgba(10, 15, 26, 0.24)";
          ctx.fillRect(x, y, cw, ch);
        }
        drewGeoBackdrop = true;
      }
    }

    // Stylized relief terrain / river / street backdrop (fallback when no real geo backdrop is loaded)
    if (drewGeoBackdrop) {
      // Real street/coastline map tiles rendered cleanly underneath
    } else if (style === "parchment") {
      // Soft relief mountain shading & stylized rivers
      for (let i = 0; i < 8; i++) {
        const cx = x + cw * (0.14 + (i * 0.12) % 0.8);
        const cy = y + ch * (0.2 + ((i * 29) % 62) / 100);
        const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, cw * 0.24);
        rg.addColorStop(0, "rgba(139, 114, 78, 0.22)");
        rg.addColorStop(1, "rgba(139, 114, 78, 0)");
        ctx.fillStyle = rg;
        ctx.fillRect(x, y, cw, ch);
      }
      // Subtle contour arcs + river blue vein
      ctx.strokeStyle = "rgba(110, 92, 62, 0.18)";
      ctx.lineWidth = 1.4 * s;
      for (let i = 0; i < 6; i++) {
        ctx.beginPath();
        ctx.ellipse(x + cw * (0.2 + i * 0.14), y + ch * (0.35 + (i % 3) * 0.16), cw * 0.16, ch * 0.12, 0.4 * i, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(74, 134, 178, 0.48)";
      ctx.lineWidth = 2.6 * s;
      ctx.beginPath();
      ctx.moveTo(x + cw * 0.04, y + ch * 0.44);
      ctx.bezierCurveTo(x + cw * 0.34, y + ch * 0.36, x + cw * 0.62, y + ch * 0.56, x + cw * 0.96, y + ch * 0.42);
      ctx.stroke();
    } else if (style === "transit") {
      // Stylized pastel transit land, parks & river polygons
      ctx.fillStyle = "rgba(182, 206, 176, 0.42)";
      ctx.beginPath();
      ctx.ellipse(x + cw * 0.24, y + ch * 0.62, cw * 0.22, ch * 0.18, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(182, 206, 176, 0.35)";
      ctx.beginPath();
      ctx.ellipse(x + cw * 0.78, y + ch * 0.28, cw * 0.2, ch * 0.16, 0.25, 0, Math.PI * 2);
      ctx.fill();
      // Subtle street grid
      ctx.strokeStyle = "rgba(120, 118, 108, 0.14)";
      ctx.lineWidth = 1;
      for (let gx = x + 48 * s; gx < x + cw; gx += 48 * s) {
        ctx.beginPath();
        ctx.moveTo(gx, y);
        ctx.lineTo(gx, y + ch);
        ctx.stroke();
      }
      for (let gy = y + 48 * s; gy < y + ch; gy += 48 * s) {
        ctx.beginPath();
        ctx.moveTo(x, gy);
        ctx.lineTo(x + cw, gy);
        ctx.stroke();
      }
      // Stylized river ribbon
      ctx.strokeStyle = "rgba(132, 184, 214, 0.72)";
      ctx.lineWidth = 8 * s;
      ctx.beginPath();
      ctx.moveTo(x, y + ch * 0.52);
      ctx.bezierCurveTo(x + cw * 0.35, y + ch * 0.44, x + cw * 0.65, y + ch * 0.62, x + cw, y + ch * 0.48);
      ctx.stroke();
    } else {
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      for (let gx = x + 56 * s; gx < x + cw; gx += 56 * s) {
        ctx.beginPath();
        ctx.moveTo(gx, y);
        ctx.lineTo(gx, y + ch);
        ctx.stroke();
      }
      for (let gy = y + 56 * s; gy < y + ch; gy += 56 * s) {
        ctx.beginPath();
        ctx.moveTo(x, gy);
        ctx.lineTo(x + cw, gy);
        ctx.stroke();
      }
    }

    // Optional border / divide line
    if (config.border && config.border.points.length >= 2) {
      const bpts = config.border.points.map(([nx, ny]) => toPx(nx, ny));
      ctx.save();
      ctx.strokeStyle = config.border.color || (style === "dark" ? "#f87171" : "#b91c1c");
      ctx.lineWidth = 3 * s;
      ctx.setLineDash([10 * s, 7 * s]);
      ctx.beginPath();
      bpts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();
      ctx.restore();

      const textCol = style === "dark" ? "rgba(241,245,249,0.78)" : "rgba(48,40,30,0.82)";
      ctx.save();
      ctx.font = `800 ${Math.round(28 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = textCol;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = style === "dark" ? "rgba(0,0,0,0.55)" : "rgba(255,250,240,0.85)";
      ctx.shadowBlur = 8 * s;
      if (config.border.labelLeft) ctx.fillText(config.border.labelLeft, x + cw * 0.25, y + ch * 0.22);
      if (config.border.labelRight) ctx.fillText(config.border.labelRight, x + cw * 0.77, y + ch * 0.22);
      ctx.restore();
    }

    // Animated multi-routes (transit lines OR tactical military dashed arrows)
    const routes = config.routes ?? [];
    routes.forEach((rt, rIdx) => {
      if (!rt.points || rt.points.length < 2) return;
      const pts = rt.points.map(([nx, ny]) => toPx(nx, ny));
      const rCol = rt.color || accent;
      const localP = clamp((prog - rIdx * 0.08) / Math.max(0.25, 1 - routes.length * 0.06), 0, 1);
      if (localP <= 0.01) return;

      // Interpolate polyline along segments up to localP
      const segCount = pts.length - 1;
      const totalF = localP * segCount;
      const drawPts: Array<[number, number]> = [pts[0]!];
      for (let i = 0; i < segCount; i++) {
        const lp = clamp(totalF - i, 0, 1);
        if (lp <= 0) break;
        const [x0, y0] = pts[i]!;
        const [x1, y1] = pts[i + 1]!;
        drawPts.push([lerp(x0, x1, lp), lerp(y0, y1, lp)]);
      }

      ctx.save();
      ctx.strokeStyle = rCol;
      ctx.lineWidth = (rt.width ?? 5) * s;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (rt.dashed) ctx.setLineDash([12 * s, 9 * s]);
      ctx.beginPath();
      drawPts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();

      // Arrowhead at tip if tactical route
      if (rt.arrow && drawPts.length >= 2) {
        const [tx, ty] = drawPts[drawPts.length - 1]!;
        const [px, py] = drawPts[drawPts.length - 2]!;
        const ang = Math.atan2(ty - py, tx - px);
        const hl = 15 * s;
        ctx.setLineDash([]);
        ctx.fillStyle = rCol;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - hl * Math.cos(ang - 0.45), ty - hl * Math.sin(ang - 0.45));
        ctx.lineTo(tx - hl * Math.cos(ang + 0.45), ty - hl * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Transit line number pill / tactical route label near midpoint
      if (rt.label && drawPts.length >= 2) {
        const mid = drawPts[Math.floor(drawPts.length * 0.55)]!;
        ctx.save();
        ctx.font = `800 ${Math.round(18 * s)}px ${CJK_SANS}`;
        const tw = ctx.measureText(rt.label).width + 22 * s;
        const th = 30 * s;
        rrect(ctx, mid[0] - tw / 2, mid[1] - th / 2, tw, th, 7 * s);
        ctx.fillStyle = rCol;
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(rt.label, mid[0], mid[1]);
        ctx.restore();
      }
    });

    // Markers (cities, battle crossed-swords, red X blockade, capital)
    for (const mk of config.markers ?? []) {
      const [mx, my] = toPx(mk.x, mk.y);
      const kind = mk.kind || "city";
      const mCol =
        mk.color ||
        (kind === "blockade" || kind === "battle"
          ? "#dc2626"
          : style === "dark"
          ? "#f5b642"
          : "#1e293b");

      ctx.save();
      if (kind === "blockade") {
        ctx.fillStyle = "#dc2626";
        ctx.beginPath();
        ctx.arc(mx, my, 11 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2.6 * s;
        ctx.beginPath();
        ctx.moveTo(mx - 4.5 * s, my - 4.5 * s);
        ctx.lineTo(mx + 4.5 * s, my + 4.5 * s);
        ctx.moveTo(mx + 4.5 * s, my - 4.5 * s);
        ctx.lineTo(mx - 4.5 * s, my + 4.5 * s);
        ctx.stroke();
      } else if (kind === "battle") {
        // Pulsing battle halo + crisp crossed swords
        ctx.fillStyle = "rgba(220, 38, 38, 0.22)";
        ctx.beginPath();
        ctx.arc(mx, my, 20 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#b91c1c";
        ctx.lineWidth = 3 * s;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(mx - 9 * s, my - 9 * s);
        ctx.lineTo(mx + 9 * s, my + 9 * s);
        ctx.moveTo(mx + 9 * s, my - 9 * s);
        ctx.lineTo(mx - 9 * s, my + 9 * s);
        ctx.stroke();
      } else {
        ctx.fillStyle = mCol;
        ctx.beginPath();
        ctx.arc(mx, my, (kind === "capital" ? 7.5 : 5.5) * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = style === "dark" ? "#0e1522" : "#ffffff";
        ctx.lineWidth = 2.2 * s;
        ctx.stroke();
      }

      // Crisp pill label clamped safely inside map bounds (broadcast-legible 24px at 1080p)
      if (mk.label && mk.label.trim()) {
        ctx.font = `700 ${Math.round(24 * s)}px ${CJK_SANS}`;
        const tw = ctx.measureText(mk.label).width + 28 * s;
        const th = 38 * s;
        const bx = clamp(mx - tw / 2, x + 10 * s, x + cw - tw - 10 * s);
        const by = clamp(my - th - 14 * s, y + 36 * s, y + ch - th - 10 * s);
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.28)";
        ctx.shadowBlur = 10 * s;
        ctx.shadowOffsetY = 3 * s;
        rrect(ctx, bx, by, tw, th, 9 * s);
        ctx.fillStyle = style === "dark" ? "rgba(11,15,24,0.92)" : "rgba(255,253,246,0.96)";
        ctx.fill();
        ctx.restore();
        rrect(ctx, bx, by, tw, th, 9 * s);
        ctx.strokeStyle = style === "dark" ? "rgba(255,255,255,0.22)" : "rgba(40,32,20,0.26)";
        ctx.lineWidth = 1.3 * s;
        ctx.stroke();
        ctx.fillStyle = style === "dark" ? "#f8fafc" : "#1c1917";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(mk.label, bx + tw / 2, by + th / 2);
      }
      ctx.restore();
    }

    if (opts.title) {
      ctx.font = `700 ${Math.round(13 * s)}px ${MONO_FONT}`;
      ctx.fillStyle = style === "dark" ? "#94a3b8" : "#57534e";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(opts.title, x + 18 * s, y + 14 * s);
    }

    ctx.restore();
    rrect(ctx, x, y, cw, ch, rad);
    ctx.strokeStyle = style === "dark" ? "rgba(255,255,255,0.14)" : "rgba(60,48,32,0.24)";
    ctx.lineWidth = 1.4 * s;
    ctx.stroke();
    ctx.restore();
  };

  const pictogramCard: NarrativePrimitives["pictogramCard"] = (
    x,
    y,
    cw,
    ch,
    config,
    progress,
    opts = {}
  ) => {
    const isDark = opts.theme === "dark";
    const prog = easeOut(clamp(progress, 0, 1));
    if (prog <= 0.01) return;
    const total = Math.max(2, Math.min(20, config.totalIcons ?? 10));
    const active = clamp(config.activeIcons ?? total, 0, total);
    const activeCol = config.iconColor || "#d97706";
    const lostCol = config.lostColor || (isDark ? "rgba(255,255,255,0.16)" : "rgba(120,113,108,0.28)");

    ctx.save();
    ctx.globalAlpha = prog;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.28)";
    ctx.shadowBlur = 22 * s;
    ctx.shadowOffsetY = 8 * s;
    rrect(ctx, x, y, cw, ch, 14 * s);
    ctx.fillStyle = isDark ? "rgba(16,20,30,0.92)" : "rgba(252,248,238,0.95)";
    ctx.fill();
    ctx.restore();

    rrect(ctx, x, y, cw, ch, 14 * s);
    ctx.strokeStyle = isDark ? "rgba(255,255,255,0.14)" : "rgba(60,48,32,0.18)";
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();

    // Title
    ctx.font = `700 ${Math.round(16 * s)}px ${CJK_SANS}`;
    ctx.fillStyle = isDark ? "#cbd5e1" : "#44403c";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(config.title, x + cw / 2, y + 14 * s);

    // Row of stylized unit silhouettes (e.g. 10 soldiers fading down to 2)
    const cols = Math.min(10, total);
    const iconAreaW = cw - 36 * s;
    const stepX = iconAreaW / cols;
    const startY = y + 46 * s;
    for (let i = 0; i < total; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const ix = x + 18 * s + stepX * (col + 0.5);
      const iy = startY + row * 34 * s;
      const isAlive = i < active;
      ctx.fillStyle = isAlive ? activeCol : lostCol;
      // Head + tapered torso silhouette
      ctx.beginPath();
      ctx.arc(ix, iy + 5 * s, 4.5 * s, 0, Math.PI * 2);
      ctx.fill();
      rrect(ctx, ix - 5.5 * s, iy + 11 * s, 11 * s, 13 * s, 3 * s);
      ctx.fill();
    }

    // Hero value text
    ctx.font = `900 ${Math.round(28 * s)}px ${CJK_SANS}`;
    ctx.fillStyle = isDark ? "#ffffff" : "#1c1917";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(config.valueText, x + cw / 2, y + ch - (config.sublabel ? 28 * s : 12 * s));

    if (config.sublabel) {
      ctx.font = `600 ${Math.round(13 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isDark ? "#94a3b8" : "#78716c";
      ctx.fillText(config.sublabel, x + cw / 2, y + ch - 10 * s);
    }
    ctx.restore();
  };

  const flowDiagram: NarrativePrimitives["flowDiagram"] = (
    nodes,
    x,
    y,
    cw,
    ch,
    progress,
    opts = {}
  ) => {
    if (!nodes.length) return;
    const isDark = opts.theme === "dark";
    const arrCol = opts.arrowColor || (isDark ? "#cbd5e1" : "#44403c");
    const n = nodes.length;
    const isPortrait = h > w;
    const getNodeSub = (nd: typeof nodes[number]) => {
      const a = nd as unknown as Record<string, unknown>;
      return String(nd.subtitle ?? a.sub ?? a.desc ?? a.description ?? "").trim();
    };
    const hasAnySub = nodes.some((nd) => Boolean(getNodeSub(nd)));
    const minBoxW = 40 * s;
    const minBoxH = 24 * s;
    const desiredArrowGap = isPortrait
      ? Math.max(38 * s, Math.min(54 * s, ch * 0.05))
      : Math.max(46 * s, Math.min(66 * s, cw * 0.04));
    const maxArrowGap =
      n > 1
        ? Math.max(
            0,
            isPortrait
              ? (ch - minBoxH * n) / (n - 1)
              : (cw - minBoxW * n) / (n - 1)
          )
        : desiredArrowGap;
    const arrowGap = Math.min(desiredArrowGap, maxArrowGap);
    const boxW = isPortrait
      ? Math.max(minBoxW, cw)
      : Math.max(minBoxW, (cw - arrowGap * (n - 1)) / n);
    // Keep cards compact and proportional — never stretch into giant hollow dark squares!
    const boxH = isPortrait
      ? Math.max(minBoxH, Math.min((ch - arrowGap * (n - 1)) / n, (hasAnySub ? 175 : 140) * s))
      : Math.max(minBoxH, Math.min(ch, (hasAnySub ? 276 : 224) * s));
    const totalStackH = isPortrait ? boxH * n + arrowGap * (n - 1) : boxH;
    const baseY = y + Math.max(0, (ch - totalStackH) / 2);

    ctx.save();
    nodes.forEach((node, i) => {
      const lp = easeBack(clamp((progress - i * 0.16) / 0.55, 0, 1));
      if (lp <= 0.01) return;
      const bx = isPortrait ? x : x + i * (boxW + arrowGap);
      const by = (isPortrait ? baseY + i * (boxH + arrowGap) : baseY) + (1 - clamp(lp, 0, 1)) * 20 * s;
      const ac = node.accent || accent;

      ctx.save();
      ctx.globalAlpha = clamp(lp * 1.4, 0, 1);
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.34)";
      ctx.shadowBlur = 24 * s;
      ctx.shadowOffsetY = 10 * s;
      rrect(ctx, bx, by, boxW, boxH, 14 * s);
      ctx.fillStyle = isDark ? "rgba(18,22,34,0.92)" : "#faf5e8";
      ctx.fill();
      ctx.restore();

      rrect(ctx, bx, by, boxW, boxH, 14 * s);
      ctx.strokeStyle = isDark ? withAlpha(ac, 0.47) : "rgba(60,48,32,0.22)";
      ctx.lineWidth = 1.6 * s;
      ctx.stroke();

      // Top accent strip
      rrect(ctx, bx, by, boxW, 6 * s, 3 * s);
      ctx.fillStyle = ac;
      ctx.fill();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const nodeMaxW = Math.max(80 * s, boxW - 32 * s);
      const centerX = bx + boxW / 2;
      if (node.badge) {
        const rawBadge = String(node.badge).trim();
        const isShortNum = rawBadge.length <= 3;
        const badgeText = /^\d$/.test(rawBadge) ? `0${rawBadge}` : rawBadge;
        const badgeFontPx = Math.round((isShortNum ? 26 : 22) * s);
        ctx.font = `800 ${badgeFontPx}px ${MONO_FONT}`;
        const pillY = by + boxH * (node.subtitle ? 0.24 : 0.30);
        const textW = Math.min(nodeMaxW - 24 * s, ctx.measureText(badgeText).width);
        const pillH = Math.round((isShortNum ? 44 : 38) * s);
        const pillW = Math.max(pillH, textW + 28 * s);
        rrect(ctx, centerX - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2);
        ctx.fillStyle = isDark ? withAlpha(ac, 0.15) : withAlpha(ac, 0.1);
        ctx.fill();
        ctx.strokeStyle = isDark ? withAlpha(ac, 0.53) : withAlpha(ac, 0.4);
        ctx.lineWidth = 1.5 * s;
        ctx.stroke();
        ctx.fillStyle = isDark ? "#f8fafc" : ac;
        ctx.fillText(badgeText, centerX, pillY + 1 * s, pillW - 14 * s);
      }
      const nodeAny = node as unknown as Record<string, unknown>;
      const nodeTitle = String(node.title ?? nodeAny.label ?? nodeAny.name ?? "").trim();
      const nodeSubtitle = getNodeSub(node);
      const titleFontPx = Math.round((isPortrait ? 32 : n >= 5 ? 32 : 36) * s);
      ctx.font = `800 ${titleFontPx}px ${CJK_SANS}`;
      ctx.fillStyle = isDark ? "#ffffff" : "#1c1917";
      const titleY = node.badge
        ? by + boxH * (nodeSubtitle ? 0.56 : 0.67)
        : by + boxH * (nodeSubtitle ? 0.40 : 0.52);
      if (nodeTitle) ctx.fillText(nodeTitle, centerX, titleY, nodeMaxW);
      if (nodeSubtitle) {
        ctx.font = `500 ${Math.round(22 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isDark ? "#cbd5e1" : "#57534e";
        ctx.fillText(nodeSubtitle, centerX, by + boxH * (node.badge ? 0.81 : 0.72), nodeMaxW);
      }
      ctx.restore();

      // Connecting arrow to next node (horizontal on landscape, vertical on portrait)
      if (i < n - 1 && arrowGap > (isPortrait ? 18 : 22) * s) {
        const ap = easeOut(clamp((progress - i * 0.16 - 0.18) / 0.35, 0, 1));
        if (ap > 0.01) {
          ctx.save();
          ctx.strokeStyle = arrCol;
          ctx.fillStyle = arrCol;
          ctx.lineWidth = 3.2 * s;
          ctx.lineCap = "round";
          if (isPortrait) {
            const ay0 = baseY + i * (boxH + arrowGap) + boxH + 7 * s;
            const ay1 = baseY + (i + 1) * (boxH + arrowGap) - 7 * s;
            const curY = lerp(ay0, ay1, ap);
            const ax = x + boxW / 2;
            ctx.beginPath();
            ctx.moveTo(ax, ay0);
            ctx.lineTo(ax, curY - 4 * s);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(ax, curY);
            ctx.lineTo(ax - 8 * s, curY - 11 * s);
            ctx.lineTo(ax + 8 * s, curY - 11 * s);
            ctx.closePath();
            ctx.fill();
          } else {
            const ax0 = bx + boxW + 9 * s;
            const ax1 = bx + boxW + arrowGap - 9 * s;
            const ay = baseY + boxH / 2;
            const curX = lerp(ax0, ax1, ap);
            ctx.beginPath();
            ctx.moveTo(ax0, ay);
            ctx.lineTo(curX - 4 * s, ay);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(curX, ay);
            ctx.lineTo(curX - 11 * s, ay - 7.5 * s);
            ctx.lineTo(curX - 11 * s, ay + 7.5 * s);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }
      }
    });
    ctx.restore();
  };

  const chapterPanel: NarrativePrimitives["chapterPanel"] = (
    chapterNum,
    title,
    bodyLines,
    progress,
    opts = {}
  ) => {
    const isDark = opts.theme === "dark";
    const ac = opts.accentColor || "#b91c1c";
    const prog = easeOut(clamp(progress, 0, 1));
    if (prog <= 0.01) return;

    const panelW = w * 0.76;
    const panelH = h * 0.62;
    const px = (w - panelW) / 2;
    const py = h * 0.17 + (1 - prog) * 28 * s;

    ctx.save();
    ctx.globalAlpha = prog;

    // Left vertical Chinese editorial chapter strip (文化数据库 signature!)
    const stripW = 86 * s;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.3)";
    ctx.shadowBlur = 24 * s;
    ctx.shadowOffsetY = 10 * s;
    rrect(ctx, px, py, stripW, panelH, 12 * s);
    ctx.fillStyle = isDark ? "#171c28" : "#f5efe0";
    ctx.fill();
    ctx.restore();

    rrect(ctx, px, py, stripW, panelH, 12 * s);
    ctx.strokeStyle = isDark ? "rgba(255,255,255,0.14)" : "rgba(60,48,32,0.22)";
    ctx.lineWidth = 1.4 * s;
    ctx.stroke();

    // Red vertical chapter number pill
    rrect(ctx, px + 18 * s, py + 24 * s, stripW - 36 * s, 96 * s, 6 * s);
    ctx.fillStyle = ac;
    ctx.fill();
    ctx.font = `700 ${Math.round(18 * s)}px ${CJK_SANS}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const numChars = Array.from(chapterNum).slice(0, 4);
    numChars.forEach((ch, idx) => {
      ctx.fillText(ch, px + stripW / 2, py + 42 * s + idx * 21 * s);
    });

    // Vertical bold title characters below pill
    ctx.font = `900 ${Math.round(34 * s)}px ${EDITORIAL_SERIF}`;
    ctx.fillStyle = isDark ? "#f8fafc" : "#1c1917";
    const titleChars = Array.from(title).slice(0, 6);
    titleChars.forEach((ch, idx) => {
      ctx.fillText(ch, px + stripW / 2, py + 162 * s + idx * 44 * s);
    });

    // Right main archival storyboard card
    const bx = px + stripW + 22 * s;
    const bw = panelW - stripW - 22 * s;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.32)";
    ctx.shadowBlur = 28 * s;
    ctx.shadowOffsetY = 12 * s;
    rrect(ctx, bx, py, bw, panelH, 14 * s);
    ctx.fillStyle = isDark ? "rgba(15,19,30,0.95)" : "rgba(250,245,232,0.97)";
    ctx.fill();
    ctx.restore();

    rrect(ctx, bx, py, bw, panelH, 14 * s);
    ctx.strokeStyle = isDark ? "rgba(255,255,255,0.14)" : "rgba(60,48,32,0.2)";
    ctx.lineWidth = 1.4 * s;
    ctx.stroke();

    // Optional real photo on right side of card
    const img = opts.assetId ? assetImages?.get(opts.assetId) : undefined;
    const hasImg = Boolean(img && img.complete && img.naturalWidth > 0);
    const textMaxW = hasImg ? bw * 0.56 : bw - 72 * s;

    if (hasImg && img) {
      const ix = bx + bw * 0.6;
      const iy = py + 32 * s;
      const iw = bw * 0.36;
      const ih = panelH - 64 * s;
      ctx.save();
      rrect(ctx, ix, iy, iw, ih, 10 * s);
      ctx.clip();
      ctx.drawImage(img, ix, iy, iw, ih);
      ctx.restore();
    }

    // Progressive editorial body lines
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    bodyLines.forEach((line, idx) => {
      const lp = easeOut(clamp((progress - idx * 0.16) / 0.45, 0, 1));
      if (lp <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = prog * lp;
      ctx.font = `${idx === 0 ? 800 : 500} ${Math.round((idx === 0 ? 32 : 22) * s)}px ${CJK_SANS}`;
      ctx.fillStyle = idx === 0 ? (isDark ? "#ffffff" : "#1c1917") : isDark ? "#cbd5e1" : "#44403c";
      ctx.fillText(line, bx + 38 * s, py + 44 * s + idx * 54 * s, textMaxW);
      ctx.restore();
    });

    // Optional speech callout bubble (like "趁没聚齐，先打！")
    if (opts.quote) {
      const qp = easeBack(clamp((progress - 0.35) / 0.45, 0, 1));
      if (qp > 0.01) {
        const qx = bx + 38 * s;
        const qy = py + panelH - 122 * s;
        ctx.save();
        ctx.globalAlpha = prog * clamp(qp, 0, 1);
        ctx.font = `700 ${Math.round(24 * s)}px ${CJK_SANS}`;
        const qw = Math.min(textMaxW, ctx.measureText(`“${opts.quote}”`).width + 44 * s);
        const qh = 62 * s;
        rrect(ctx, qx, qy, qw, qh, 14 * s);
        ctx.fillStyle = isDark ? withAlpha(ac, 0.16) : "#ffffff";
        ctx.fill();
        ctx.strokeStyle = ac;
        ctx.lineWidth = 2 * s;
        ctx.stroke();
        ctx.fillStyle = isDark ? "#ffffff" : "#1c1917";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(`“${opts.quote}”`, qx + 22 * s, qy + qh / 2);
        if (opts.speaker) {
          ctx.font = `700 ${Math.round(14 * s)}px ${CJK_SANS}`;
          ctx.fillStyle = ac;
          ctx.fillText(`— ${opts.speaker}`, qx + 8 * s, qy + qh + 18 * s);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  };

  const scaleCompare: NarrativePrimitives["scaleCompare"] = (
    items,
    x,
    y,
    cw,
    ch,
    progress,
    opts = {}
  ) => {
    if (!items.length) return;
    const isPaper = opts.theme === "paper";
    const maxVal = Math.max(
      1,
      ...items.map((it) => (typeof it?.value === "number" && Number.isFinite(it.value) ? Math.max(0, it.value) : 0))
    );
    const padX = 28 * s;
    const padTop = opts.title ? 128 * s : 56 * s;
    const padBot = 62 * s;
    const innerX = x + padX;
    const innerW = Math.max(80 * s, cw - padX * 2);
    const chartH = Math.max(40, ch - padTop - padBot);
    const baseY = y + padTop + chartH;

    ctx.save();
    // Frosted card plate so scaleCompare stays crisp & un-cluttered over terrain maps
    ctx.save();
    ctx.shadowColor = isPaper ? "rgba(40,30,18,0.18)" : "rgba(0,0,0,0.36)";
    ctx.shadowBlur = 22 * s;
    ctx.shadowOffsetY = 8 * s;
    rrect(ctx, x, y, cw, ch, 16 * s);
    ctx.fillStyle = isPaper ? "rgba(249,244,232,0.93)" : "rgba(14,19,30,0.88)";
    ctx.fill();
    ctx.restore();
    rrect(ctx, x, y, cw, ch, 16 * s);
    ctx.strokeStyle = isPaper ? "rgba(110,88,58,0.28)" : "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1.4 * s;
    ctx.stroke();

    if (opts.title) {
      ctx.font = `800 ${Math.round(28 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isPaper ? "#1c1917" : "#f8fafc";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(opts.title, innerX, y + 20 * s, innerW);
    }

    // Horizontal reference elevation rules
    ctx.strokeStyle = isPaper ? "rgba(60,48,32,0.12)" : "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const gy = baseY - (chartH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(innerX, gy);
      ctx.lineTo(innerX + innerW, gy);
      ctx.stroke();
    }

    const slotW = innerW / items.length;
    const barW = Math.min(132 * s, slotW * 0.56);

    items.forEach((it, idx) => {
      const safeVal =
        typeof it?.value === "number" && Number.isFinite(it.value) ? Math.max(0, it.value) : 0;
      const lp = easeOut(clamp((progress - idx * 0.14) / 0.55, 0, 1));
      const bh = Math.max(6 * s, (safeVal / maxVal) * chartH * lp);
      const bx = innerX + slotW * (idx + 0.5) - barW / 2;
      const by = baseY - bh;
      const col = it.color || (it.highlight ? "#38bdf8" : isPaper ? "#64748b" : "#475569");

      ctx.save();
      if (it.highlight) {
        const bg = ctx.createLinearGradient(bx, by, bx, baseY);
        bg.addColorStop(0, col);
        bg.addColorStop(1, withAlpha(col, 0.33));
        ctx.fillStyle = bg;
      } else {
        ctx.fillStyle = col;
      }
      rrect(ctx, bx, by, barW, bh, 10 * s);
      ctx.fill();

      // Animated value above bar (guaranteed clear of header title)
      const shownVal = (safeVal * lp).toFixed(safeVal % 1 === 0 ? 0 : 1);
      ctx.font = `900 ${Math.round((it.highlight ? 30 : 24) * s)}px ${MONO_FONT}`;
      ctx.fillStyle = it.highlight ? col : isPaper ? "#1c1917" : "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${shownVal}${it.unit || ""}`, bx + barW / 2, by - 10 * s);

      // Label below baseline
      const itemLabel = String(it.label ?? (it as unknown as Record<string, unknown>).title ?? (it as unknown as Record<string, unknown>).name ?? "");
      ctx.font = `700 ${Math.round(20 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isPaper ? "#3b2f24" : "#cbd5e1";
      ctx.textBaseline = "top";
      if (itemLabel) ctx.fillText(itemLabel, bx + barW / 2, baseY + 14 * s);
      ctx.restore();
    });
    ctx.restore();
  };

  const subtitleBar: NarrativePrimitives["subtitleBar"] = (primary, secondary, opts = {}) => {
    const safePrimary = typeof primary === "string" ? primary : primary == null ? "" : String(primary);
    const safeSecondary =
      typeof secondary === "string" ? secondary : secondary == null ? undefined : String(secondary);
    if (!safePrimary.trim()) return;
    const style = opts.style || (safeSecondary ? "bilingual" : "clean");
    const cy = h * (opts.yRatio ?? 0.91);

    ctx.save();
    if (style === "clean") {
      // Unboxed editorial / documentary cinema subtitle with soft dark readability halo (crisp over both dark space AND bright paper/sky!)
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const mainFont = `600 ${Math.round(34 * s)}px ${CJK_SANS}`;
      ctx.font = mainFont;
      const mainW = Math.min(w * 0.88, ctx.measureText(safePrimary).width);
      // Soft feathered radial-like dark scrim strictly behind text so white letters never vanish on light paper maps
      const padX = 56 * s;
      const padY = safeSecondary ? 46 * s : 28 * s;
      const scrimY = safeSecondary ? cy - 8 * s : cy;
      const grad = ctx.createRadialGradient(w / 2, scrimY, mainW * 0.08, w / 2, scrimY, mainW * 0.56 + padX);
      grad.addColorStop(0, "rgba(8, 10, 16, 0.52)");
      grad.addColorStop(0.75, "rgba(8, 10, 16, 0.24)");
      grad.addColorStop(1, "rgba(8, 10, 16, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(w / 2 - mainW * 0.6 - padX, scrimY - padY, (mainW * 0.6 + padX) * 2, padY * 2);

      ctx.shadowColor = "rgba(0, 0, 0, 0.92)";
      ctx.shadowBlur = 14 * s;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 2 * s;
      if (safeSecondary) {
        ctx.font = `500 ${Math.round(21 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = "rgba(226, 232, 240, 0.95)";
        ctx.fillText(safeSecondary, w / 2, cy - 26 * s, w * 0.86);
      }
      ctx.font = mainFont;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(safePrimary, w / 2, safeSecondary ? cy + 10 * s : cy, w * 0.88);
    } else if (style === "capsule") {
      ctx.font = `700 ${Math.round(30 * s)}px ${CJK_SANS}`;
      const maxTextW = w * 0.86;
      const measuredW = Math.min(maxTextW, ctx.measureText(safePrimary).width);
      const tw = measuredW + 48 * s;
      const th = 54 * s;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = 16 * s;
      ctx.shadowOffsetY = 4 * s;
      rrect(ctx, w / 2 - tw / 2, cy - th / 2, tw, th, 14 * s);
      ctx.fillStyle = "rgba(12, 14, 20, 0.84)";
      ctx.fill();
      ctx.restore();
      rrect(ctx, w / 2 - tw / 2, cy - th / 2, tw, th, 14 * s);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 1.2 * s;
      ctx.stroke();
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(safePrimary, w / 2, cy, maxTextW);
    } else if (style === "bilingual") {
      // Modern cinema bilingual lockup: primary bold on top, secondary translation cleanly below over a soft contrast scrim
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const mainFont = `700 ${Math.round(36 * s)}px ${CJK_SANS}`;
      const subFont = `500 ${Math.round(24 * s)}px ${CJK_SANS}`;
      ctx.font = mainFont;
      const pW = Math.min(w * 0.88, ctx.measureText(safePrimary).width);
      ctx.font = subFont;
      const sW = safeSecondary ? Math.min(w * 0.86, ctx.measureText(safeSecondary).width) : 0;
      const maxW = Math.max(pW, sW);
      const padX = 48 * s;
      const padY = safeSecondary ? 46 * s : 28 * s;
      const scrimY = safeSecondary ? cy - 2 * s : cy;
      const grad = ctx.createRadialGradient(w / 2, scrimY, maxW * 0.08, w / 2, scrimY, maxW * 0.58 + padX);
      grad.addColorStop(0, "rgba(6, 8, 14, 0.62)");
      grad.addColorStop(0.75, "rgba(6, 8, 14, 0.28)");
      grad.addColorStop(1, "rgba(6, 8, 14, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(w / 2 - maxW * 0.62 - padX, scrimY - padY, (maxW * 0.62 + padX) * 2, padY * 2);

      ctx.shadowColor = "rgba(0, 0, 0, 0.88)";
      ctx.shadowBlur = 14 * s;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 2 * s;
      ctx.font = mainFont;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(safePrimary, w / 2, safeSecondary ? cy - 16 * s : cy, w * 0.88);
      if (safeSecondary) {
        ctx.font = subFont;
        ctx.fillStyle = "rgba(226, 232, 240, 0.92)";
        ctx.fillText(safeSecondary, w / 2, cy + 20 * s, w * 0.86);
      }
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    } else {
      // Broadcast lower bar
      const ac = opts.accentColor || "#dc2626";
      ctx.font = `700 ${Math.round(26 * s)}px ${CJK_SANS}`;
      const maxTextW = w * 0.86;
      const tw = Math.min(maxTextW, ctx.measureText(safePrimary).width) + 52 * s;
      const th = 46 * s;
      const bx = w / 2 - tw / 2;
      rrect(ctx, bx, cy - th / 2, tw, th, 6 * s);
      ctx.fillStyle = "rgba(10, 14, 24, 0.88)";
      ctx.fill();
      ctx.fillStyle = ac;
      ctx.fillRect(bx, cy - th / 2, 6 * s, th);
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(safePrimary, w / 2 + 3 * s, cy, maxTextW);
    }
    ctx.restore();
  };

  const badgePop: NarrativePrimitives["badgePop"] = (
    title,
    subtitle,
    cx,
    cy,
    progress,
    opts = {}
  ) => {
    const p = clamp(progress, 0, 1);
    const inP = easeBack(clamp(p / 0.35, 0, 1));
    const outP = clamp((1 - p) / 0.2, 0, 1);
    const alpha = Math.min(1, p * 5) * outP;
    if (alpha <= 0.01) return;
    const col = opts.color || "#f5b642";
    const kind = opts.kind || "medallion";

    ctx.save();
    if (opts.dimBackdrop) {
      ctx.fillStyle = `rgba(6, 8, 14, ${(0.58 * alpha).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.translate(cx, cy);
    ctx.scale(lerp(0.6, 1, inP), lerp(0.6, 1, inP));
    ctx.globalAlpha = alpha;

    if (kind === "medallion") {
      const r = 138 * s;
      // Soft golden halo
      const hg = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r * 1.45);
      hg.addColorStop(0, withAlpha(col, 0.27));
      hg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.45, 0, Math.PI * 2);
      ctx.fill();

      // Obsidian medallion plate + double gold ring
      ctx.fillStyle = "#0e1017";
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 5 * s;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r - 12 * s, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(col, 0.53);
      ctx.lineWidth = 1.6 * s;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `900 ${Math.round(56 * s)}px ${EDITORIAL_SERIF}`;
      ctx.fillStyle = col;
      ctx.fillText(title, 0, subtitle ? -14 * s : 0);
      if (subtitle) {
        ctx.font = `700 ${Math.round(18 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(subtitle, 0, 44 * s);
      }
    } else {
      // Bold pill badge / reaction pop
      ctx.font = `900 ${Math.round(48 * s)}px ${CJK_SANS}`;
      const tw = ctx.measureText(title).width + 64 * s;
      const th = 86 * s;
      rrect(ctx, -tw / 2, -th / 2, tw, th, 20 * s);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.fillStyle = "#0b0d14";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(title, 0, 0);
    }
    ctx.restore();
  };

  const drawCoverImg = (
    img: HTMLImageElement,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    scale = 1
  ) => {
    const iw = img.naturalWidth || 1;
    const ih = img.naturalHeight || 1;
    const srcR = iw / ih;
    const dstR = dw / Math.max(1, dh);
    let sx = 0;
    let sy = 0;
    let sw = iw;
    let sh = ih;
    if (srcR > dstR) {
      sw = ih * dstR;
      sx = (iw - sw) / 2;
    } else {
      sh = iw / dstR;
      sy = (ih - sh) / 2;
    }
    if (scale !== 1) {
      const zSw = sw / scale;
      const zSh = sh / scale;
      sx += (sw - zSw) / 2;
      sy += (sh - zSh) / 2;
      sw = zSw;
      sh = zSh;
    }
    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  };

  const chapterCard: NarrativePrimitives["chapterCard"] = (
    num,
    title,
    eyebrow,
    t,
    dur,
    opts = {}
  ) => {
    const safeDur = Math.max(0.5, dur);
    const inEnv = clamp(t / 0.42, 0, 1);
    const outEnv = clamp((safeDur - t) / 0.42, 0, 1);
    const masterAlpha = easeOut(inEnv) * easeOut(outEnv);
    if (masterAlpha <= 0.01) return;

    const ac = opts.accentColor || accent || "#6ea8fe";
    const isLight = opts.theme === "light";
    const titleFont = opts.font === "sans" ? CJK_SANS : EDITORIAL_SERIF;
    const dim = opts.backdropDim ?? 0.72;
    const numP = easeOut(clamp((t - 0.08) / 0.75, 0, 1));
    const lineP = easeOut(clamp((t - 0.22) / 0.7, 0, 1));
    const titleP = easeOut(clamp((t - 0.36) / 0.75, 0, 1));
    const hudP = easeOut(clamp((t - 0.25) / 1.15, 0, 1));

    ctx.save();
    ctx.globalAlpha = masterAlpha;

    // Translucent atmospheric veil — keeps real V1 B-roll visibly breathing underneath
    if (dim > 0) {
      if (isLight) {
        ctx.fillStyle = `rgba(248, 250, 252, ${Math.min(0.96, dim + 0.14).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
      } else {
        const veil = ctx.createLinearGradient(0, 0, w, h * 0.25);
        veil.addColorStop(0, `rgba(4, 6, 12, ${Math.min(0.94, dim + 0.14).toFixed(3)})`);
        veil.addColorStop(0.52, `rgba(5, 8, 15, ${dim.toFixed(3)})`);
        veil.addColorStop(1, `rgba(4, 6, 12, ${Math.min(0.9, dim + 0.06).toFixed(3)})`);
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, w, h);

        // Subtle accent-tinted radial depth bloom behind title lockup
        const bloom = ctx.createRadialGradient(w * 0.56, h * 0.52, 0, w * 0.56, h * 0.52, w * 0.34);
        bloom.addColorStop(0, withAlpha(ac, 0.1));
        bloom.addColorStop(0.55, withAlpha(ac, 0.03));
        bloom.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = bloom;
        ctx.fillRect(0, 0, w, h);
      }
    }

    const isPortrait = h > w;
    const numScale = clamp(opts.numeralScale ?? 1, 0.75, 1.45);
    const ebScale = clamp(opts.eyebrowScale ?? 1, 0.75, 1.6);

    if (isPortrait) {
      // Portrait 9:16 A24-poster vertical stack (centered numeral -> horizontal accent rule -> eyebrow -> title -> subtitle)
      const cx = w * 0.5;
      const numY = h * 0.34 + (1 - numP) * 20 * s;
      const numFontPx = Math.round(210 * s * numScale);
      ctx.save();
      ctx.globalAlpha = masterAlpha * numP;
      ctx.font = `700 ${numFontPx}px ${titleFont}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const numGrad = ctx.createLinearGradient(cx - 120 * s, numY - 90 * s, cx + 120 * s, numY + 90 * s);
      if (isLight) {
        numGrad.addColorStop(0, "#0f172a");
        numGrad.addColorStop(1, "#475569");
      } else {
        numGrad.addColorStop(0, "#f5f7fb");
        numGrad.addColorStop(0.55, "#9aa6bc");
        numGrad.addColorStop(1, "#6f7d94");
      }
      ctx.fillStyle = numGrad;
      ctx.fillText(num, cx, numY);
      ctx.restore();

      // Horizontal accent hairline
      const ruleY = h * 0.46;
      const halfRuleW = w * 0.24 * lineP;
      ctx.save();
      const lg = ctx.createLinearGradient(cx - halfRuleW, ruleY, cx + halfRuleW, ruleY);
      lg.addColorStop(0, withAlpha(ac, 0));
      lg.addColorStop(0.2, ac);
      lg.addColorStop(0.8, ac);
      lg.addColorStop(1, withAlpha(ac, 0));
      ctx.strokeStyle = lg;
      ctx.lineWidth = 2.2 * s;
      ctx.beginPath();
      ctx.moveTo(cx - halfRuleW, ruleY);
      ctx.lineTo(cx + halfRuleW, ruleY);
      ctx.stroke();
      ctx.restore();

      // Centered editorial lockup below rule
      const maxW = w * 0.84;
      const slideY = (1 - titleP) * 18 * s;
      ctx.save();
      ctx.globalAlpha = masterAlpha * titleP;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      let curY = ruleY + 46 * s + slideY;
      if (eyebrow) {
        ctx.font = `600 ${Math.round(24 * s * ebScale)}px ${MONO_FONT}`;
        ctx.fillStyle = ac;
        ctx.fillText(eyebrow.toUpperCase(), cx, curY, maxW);
        curY += 54 * s;
      }
      const pTitlePx = Math.round(74 * s);
      ctx.font = `700 ${pTitlePx}px ${titleFont}`;
      ctx.fillStyle = isLight ? "#0f172a" : "#f4f6fa";
      ctx.fillText(title, cx, curY, maxW);
      if (opts.subtitle) {
        ctx.font = `400 ${Math.round(26 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isLight ? "#475569" : "rgba(208, 216, 232, 0.84)";
        ctx.fillText(opts.subtitle, cx, curY + 68 * s, maxW);
      }
      ctx.restore();
    } else {
    // Oversized chapter numeral (left of divider)
    const divX = w * 0.41;
    const midY = h * 0.51;
    ctx.save();
    ctx.globalAlpha = masterAlpha * numP;
    const numY = midY + (1 - numP) * 24 * s;
    const numFontPx = Math.round(328 * s * numScale);
    ctx.font = `700 ${numFontPx}px ${titleFont}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const numRightX = divX - 54 * s;

    // Subtle soft elevation shadow (strictly isolated)
    ctx.save();
    ctx.shadowColor = isLight ? "rgba(15, 23, 42, 0.10)" : "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 28 * s;
    ctx.shadowOffsetY = 10 * s;
    const numGrad = ctx.createLinearGradient(
      numRightX - 300 * s,
      numY - 140 * s,
      numRightX,
      numY + 140 * s
    );
    if (isLight) {
      numGrad.addColorStop(0, "#0f172a");
      numGrad.addColorStop(1, "#475569");
    } else {
      numGrad.addColorStop(0, "#f5f7fb");
      numGrad.addColorStop(0.32, "#cfd7e4");
      numGrad.addColorStop(0.58, "#8e9bb0");
      numGrad.addColorStop(0.84, "#bcc6d6");
      numGrad.addColorStop(1, "#6f7d94");
    }
    ctx.fillStyle = numGrad;
    ctx.fillText(num, numRightX, numY);
    ctx.restore();

    if (!isLight) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 1.2 * s;
      ctx.strokeText(num, numRightX, numY);
    }
    ctx.restore();

    // Vertical accent hairline divider
    const lineHalfH = h * 0.21 * lineP;
    ctx.save();
    const lg = ctx.createLinearGradient(0, midY - h * 0.21, 0, midY + h * 0.21);
    lg.addColorStop(0, withAlpha(ac, 0));
    lg.addColorStop(0.18, ac);
    lg.addColorStop(0.82, ac);
    lg.addColorStop(1, withAlpha(ac, 0));
    if (!isLight) {
      ctx.shadowColor = withAlpha(ac, 0.4);
      ctx.shadowBlur = 8 * s;
    }
    ctx.strokeStyle = lg;
    ctx.lineWidth = 1.8 * s;
    ctx.beginPath();
    ctx.moveTo(divX, midY - lineHalfH);
    ctx.lineTo(divX, midY + lineHalfH);
    ctx.stroke();
    ctx.restore();

    // Right editorial lockup
    const textX = divX + 52 * s;
    const textMaxW = w - textX - 72 * s;
    ctx.save();
    ctx.globalAlpha = masterAlpha * titleP;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const slideY = (1 - titleP) * 18 * s;

    if (eyebrow) {
      ctx.font = `600 ${Math.round(25 * s * ebScale)}px ${MONO_FONT}`;
      ctx.fillStyle = ac;
      try {
        (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${Math.round(6 * s)}px`;
      } catch {
        // unsupported in older engines
      }
      ctx.fillText(eyebrow.toUpperCase(), textX, midY - 68 * s + slideY, textMaxW);
      try {
        (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "0px";
      } catch {
        // ignore
      }
    }

    ctx.save();
    if (!isLight) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.58)";
      ctx.shadowBlur = 22 * s;
      ctx.shadowOffsetY = 6 * s;
    }
    ctx.font = `700 ${Math.round(104 * s)}px ${titleFont}`;
    ctx.fillStyle = isLight ? "#0f172a" : "#f4f6fa";
    ctx.fillText(title, textX, midY + (eyebrow ? 22 * s : 0) + slideY, textMaxW);
    ctx.restore();

    if (opts.subtitle) {
      ctx.font = `400 ${Math.round(24 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#475569" : "rgba(208, 216, 232, 0.82)";
      ctx.fillText(opts.subtitle, textX, midY + (eyebrow ? 120 : 98) * s + slideY, textMaxW);
    }
    ctx.restore();
    }

    // Optional bottom-left blueprint radar arc HUD (opt-in so minimalist/non-HUD styles stay clean)
    if (opts.showRadar === true) {
      const rcx = w * 0.036;
      const rcy = h * 0.935;
      const a0 = -Math.PI / 2;
      const a1 = a0 + (Math.PI / 2) * hudP;
      const rOp = clamp(opts.radarOpacity ?? 0.92, 0.25, 1);
      ctx.save();
      ctx.globalAlpha = masterAlpha * rOp;
      ctx.strokeStyle = "rgba(214, 224, 242, 0.34)";
      ctx.lineWidth = 1.2 * s;
      const radii = [92, 146, 200, 254];
      for (const rr of radii) {
        ctx.beginPath();
        ctx.arc(rcx, rcy, rr * s, a0, a1);
        ctx.stroke();
      }
      const outerR = 254 * s;
      for (let k = 0; k <= 36; k++) {
        const ang = a0 + (k * Math.PI) / 72;
        if (ang > a1) break;
        const major = k % 6 === 0;
        const innerTick = outerR - (major ? 22 : 10) * s;
        ctx.strokeStyle = major ? "rgba(226, 234, 248, 0.52)" : "rgba(208, 218, 236, 0.26)";
        ctx.lineWidth = (major ? 1.5 : 0.9) * s;
        ctx.beginPath();
        ctx.moveTo(rcx + Math.cos(ang) * outerR, rcy + Math.sin(ang) * outerR);
        ctx.lineTo(rcx + Math.cos(ang) * innerTick, rcy + Math.sin(ang) * innerTick);
        ctx.stroke();
      }
      // Subtle animated golden sweep needle
      const sweepAng = a0 + (Math.PI / 2) * clamp(0.18 + 0.62 * (t / safeDur), 0, hudP);
      ctx.strokeStyle = withAlpha(ac, 0.73);
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.moveTo(rcx, rcy);
      ctx.lineTo(rcx + Math.cos(sweepAng) * outerR, rcy + Math.sin(sweepAng) * outerR);
      ctx.stroke();
      ctx.restore();
    }

    // Crisp full-width bottom hairline baseline
    if (opts.showBaseline !== false) {
      const bx0 = w * 0.045;
      const bw = w * 0.91 * lineP;
      const by = h * 0.935;
      ctx.save();
      ctx.strokeStyle = "rgba(210, 220, 238, 0.30)";
      ctx.lineWidth = 1 * s;
      ctx.beginPath();
      ctx.moveTo(bx0, by);
      ctx.lineTo(bx0 + bw, by);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  };

  const diagonalSplit: NarrativePrimitives["diagonalSplit"] = (
    left,
    right,
    progress,
    opts = {}
  ) => {
    const p = clamp(progress, 0, 1);
    const inAlpha = easeOut(clamp(p / 0.08, 0, 1));
    const outAlpha = easeOut(clamp((1 - p) / 0.08, 0, 1));
    const masterAlpha = inAlpha * outAlpha;
    if (masterAlpha <= 0.01) return;

    const enterP = easeOut(clamp(p / 0.24, 0, 1));
    const labelP = easeOut(clamp((p - 0.12) / 0.22, 0, 1));
    const badgeP = easeBack(clamp((p - 0.16) / 0.24, 0, 1));
    const angleRad = (clamp(opts.angleDeg ?? 14, -28, 28) * Math.PI) / 180;
    const dx = h * Math.tan(angleRad);
    const cx = w * 0.5 + (1 - enterP) * 36 * s;
    const xt = cx + dx / 2;
    const xb = cx - dx / 2;
    const inactive = opts.inactiveSide ?? "left";
    const kb = opts.kenBurns !== false;

    ctx.save();
    ctx.globalAlpha = masterAlpha;

    const drawSide = (
      side: { title: string; eyebrow?: string; subtitle?: string; assetId?: string; bg?: string; dim?: number },
      isLeft: boolean
    ) => {
      ctx.save();
      ctx.beginPath();
      if (isLeft) {
        ctx.moveTo(0, 0);
        ctx.lineTo(xt, 0);
        ctx.lineTo(xb, h);
        ctx.lineTo(0, h);
      } else {
        ctx.moveTo(xt, 0);
        ctx.lineTo(w, 0);
        ctx.lineTo(w, h);
        ctx.lineTo(xb, h);
      }
      ctx.closePath();
      ctx.clip();

      const img = side.assetId ? assetImages?.get(side.assetId) : undefined;
      if (img && img.complete && img.naturalWidth > 0) {
        const z = kb ? (isLeft ? 1.04 + p * 0.06 : 1.1 - p * 0.06) : 1;
        drawCoverImg(img, 0, 0, w, h, z);
      } else {
        const bg = ctx.createLinearGradient(isLeft ? 0 : w * 0.5, 0, isLeft ? w * 0.5 : w, h);
        bg.addColorStop(0, side.bg || (isLeft ? "#0c111e" : "#1d1a16"));
        bg.addColorStop(1, isLeft ? "#06080f" : "#101420");
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);
      }

      const isDimmed = (isLeft && inactive === "left") || (!isLeft && inactive === "right");
      const dimAmt = side.dim ?? (isDimmed ? 0.58 : 0.16);
      if (dimAmt > 0) {
        ctx.fillStyle = isDimmed
          ? `rgba(4, 7, 15, ${dimAmt.toFixed(3)})`
          : `rgba(8, 10, 14, ${dimAmt.toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
      }

      // Subtle warm highlight lift on the active side
      if (!isDimmed && inactive !== "none") {
        const glow = ctx.createRadialGradient(
          isLeft ? w * 0.24 : w * 0.76,
          h * 0.44,
          0,
          isLeft ? w * 0.24 : w * 0.76,
          h * 0.44,
          w * 0.45
        );
        glow.addColorStop(0, "rgba(255, 242, 214, 0.10)");
        glow.addColorStop(1, "rgba(255, 242, 214, 0)");
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);
      }

      // Clean lower legibility gradient scrim
      const scrim = ctx.createLinearGradient(0, h * 0.54, 0, h);
      scrim.addColorStop(0, "rgba(4, 6, 12, 0)");
      scrim.addColorStop(1, "rgba(4, 6, 12, 0.84)");
      ctx.fillStyle = scrim;
      ctx.fillRect(0, h * 0.54, w, h * 0.46);
      ctx.restore();
    };

    drawSide(left, true);
    drawSide(right, false);

    // Razor-thin luminous diagonal divider seam
    ctx.save();
    ctx.shadowColor = "rgba(220, 235, 255, 0.75)";
    ctx.shadowBlur = 14 * s;
    ctx.strokeStyle = opts.dividerColor || "rgba(244, 248, 255, 0.94)";
    ctx.lineWidth = 2.2 * s;
    ctx.beginPath();
    ctx.moveTo(xt, 0);
    ctx.lineTo(xb, h);
    ctx.stroke();
    ctx.restore();

    // Side editorial labels (strictly away from diagonal seam!)
    const drawSideLabels = (
      side: { title: string; eyebrow?: string; subtitle?: string },
      isLeft: boolean
    ) => {
      const isDimmed = (isLeft && inactive === "left") || (!isLeft && inactive === "right");
      const lx = isLeft ? w * 0.055 : w * 0.945;
      const maxW = w * 0.36;
      const lScale = clamp(opts.labelScale ?? 1, 0.8, 1.45);
      const baseY = h * clamp(opts.labelY ?? 0.80, 0.55, 0.88) + (1 - labelP) * 14 * s;

      ctx.save();
      ctx.globalAlpha = masterAlpha * labelP * (isDimmed ? 0.86 : 1);
      ctx.textAlign = isLeft ? "left" : "right";
      ctx.textBaseline = "bottom";

      if (side.eyebrow) {
        ctx.font = `600 ${Math.round(21 * s * lScale)}px ${MONO_FONT}`;
        ctx.fillStyle = isDimmed ? "rgba(202, 212, 232, 0.84)" : "#e5c278";
        ctx.fillText(side.eyebrow.toUpperCase(), lx, baseY - 62 * s * lScale, maxW);
      }

      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.80)";
      ctx.shadowBlur = 16 * s;
      ctx.shadowOffsetY = 3 * s;
      ctx.font = `700 ${Math.round(48 * s * lScale)}px ${EDITORIAL_SERIF}`;
      ctx.fillStyle = isDimmed ? "rgba(234, 239, 248, 0.92)" : "#ffffff";
      ctx.fillText(side.title, lx, baseY, maxW);
      ctx.restore();

      if (side.subtitle) {
        ctx.font = `500 ${Math.round(21 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = "rgba(210, 218, 234, 0.78)";
        ctx.textBaseline = "top";
        ctx.fillText(side.subtitle, lx, baseY + 10 * s, maxW);
      }
      ctx.restore();
    };

    drawSideLabels(left, true);
    drawSideLabels(right, false);

    // Optional centered frosted-obsidian pill badge straddling the diagonal slash
    if (opts.centerBadge) {
      const sc = lerp(0.82, 1, clamp(badgeP, 0, 1));
      ctx.save();
      ctx.translate(cx, h * 0.5);
      ctx.scale(sc, sc);
      ctx.globalAlpha = masterAlpha * clamp(badgeP, 0, 1);

      ctx.font = `700 ${Math.round(36 * s)}px ${EDITORIAL_SERIF}`;
      const textW = ctx.measureText(opts.centerBadge).width;
      const pw = Math.max(196 * s, textW + 84 * s);
      const ph = 78 * s;

      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
      ctx.shadowBlur = 28 * s;
      ctx.shadowOffsetY = 8 * s;
      rrect(ctx, -pw / 2, -ph / 2, pw, ph, ph / 2);
      const pg = ctx.createLinearGradient(0, -ph / 2, 0, ph / 2);
      pg.addColorStop(0, "rgba(18, 22, 32, 0.94)");
      pg.addColorStop(1, "rgba(8, 10, 16, 0.96)");
      ctx.fillStyle = pg;
      ctx.fill();
      ctx.restore();

      rrect(ctx, -pw / 2, -ph / 2, pw, ph, ph / 2);
      ctx.strokeStyle = "rgba(232, 238, 250, 0.42)";
      ctx.lineWidth = 1.4 * s;
      ctx.stroke();

      ctx.fillStyle = "#f4f6fa";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(opts.centerBadge, 0, 1 * s);
      ctx.restore();
    }

    ctx.restore();
  };

  const comparisonBars: NarrativePrimitives["comparisonBars"] = (
    items,
    x,
    y,
    cw,
    ch,
    progress,
    opts = {}
  ) => {
    if (!items.length) return;
    const p = clamp(progress, 0, 1);
    const masterAlpha = easeOut(clamp(p / 0.14, 0, 1));
    if (masterAlpha <= 0.01) return;

    const dim = opts.backdropDim ?? 0.74;
    const isLight = opts.theme === "light";
    const chartAccent = opts.accentColor || accent || "#6ea8fe";
    const titleFont = opts.font === "serif" ? EDITORIAL_SERIF : CJK_SANS;
    const headerP = easeOut(clamp(p / 0.22, 0, 1));
    const growP = easeOut(clamp((p - 0.1) / 0.48, 0, 1));

    ctx.save();
    ctx.globalAlpha = masterAlpha;

    // Translucent theme-aware atmospheric scrim keeping live V1 B-roll visible underneath
    if (dim > 0 && opts.fullFrameBackdrop !== false) {
      if (isLight) {
        ctx.fillStyle = `rgba(248, 250, 252, ${Math.min(0.96, dim + 0.14).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
      } else {
        const bg = ctx.createRadialGradient(w * 0.52, h * 0.46, 0, w * 0.52, h * 0.46, w * 0.72);
        bg.addColorStop(0, `rgba(10, 14, 24, ${Math.max(0.45, dim - 0.14).toFixed(3)})`);
        bg.addColorStop(1, `rgba(4, 6, 12, ${Math.min(0.94, dim + 0.12).toFixed(3)})`);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);
      }

      if (opts.showGrid === true) {
        const gStep = Math.round(68 * s);
        ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.045)" : "rgba(215, 226, 245, 0.032)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let gx = gStep; gx < w; gx += gStep) {
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, h);
        }
        for (let gy = gStep; gy < h; gy += gStep) {
          ctx.moveTo(0, gy);
          ctx.lineTo(w, gy);
        }
        ctx.stroke();
      }
    }

    // Top-left title + subtitle
    const secScale = clamp(opts.secondaryScale ?? 1, 0.85, 1.5);
    let plotTop = y + 20 * s;
    if (opts.title || opts.subtitle) {
      ctx.save();
      ctx.globalAlpha = masterAlpha * headerP;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      if (opts.title) {
        ctx.font = `700 ${Math.round(52 * s)}px ${titleFont}`;
        ctx.fillStyle = isLight ? "#0f172a" : "#f4f6fa";
        ctx.fillText(opts.title, x, y, cw * 0.72);
        plotTop = y + 66 * s;
      }
      if (opts.subtitle) {
        ctx.font = `500 ${Math.round(22 * s * secScale)}px ${MONO_FONT}`;
        ctx.fillStyle = isLight ? "#475569" : "rgba(202, 212, 232, 0.82)";
        ctx.fillText(opts.subtitle, x, plotTop, cw * 0.72);
        plotTop += 38 * s * secScale;
      }
      ctx.restore();
    }

    // Top-right micro source citation
    if (opts.source) {
      ctx.save();
      ctx.globalAlpha = masterAlpha * headerP;
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.font = `400 ${Math.round(19 * s * secScale)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight ? "#64748b" : "rgba(196, 208, 228, 0.76)";
      ctx.fillText(opts.source, x + cw, y + 8 * s, cw * 0.44);
      ctx.restore();
    }

    const labelZoneH = 68 * s;
    const valueZoneH = 88 * s;
    const baseY = y + ch - labelZoneH;
    const maxBarH = Math.max(80 * s, baseY - plotTop - valueZoneH);
    const maxVal = Math.max(1e-6, ...items.map((it) => Math.abs(it.value)));

    // Faint horizontal reference rules
    ctx.save();
    ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(210, 222, 242, 0.08)";
    ctx.lineWidth = 1 * s;
    for (let g = 1; g <= 3; g++) {
      const gy = baseY - (maxBarH * g) / 3;
      ctx.beginPath();
      ctx.moveTo(x, gy);
      ctx.lineTo(x + cw, gy);
      ctx.stroke();
    }
    // Crisp hairline baseline drawing smoothly left-to-right
    ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.28)" : "rgba(218, 228, 246, 0.42)";
    ctx.lineWidth = 1.2 * s;
    ctx.beginPath();
    ctx.moveTo(x, baseY);
    ctx.lineTo(x + cw * headerP, baseY);
    ctx.stroke();
    ctx.restore();

    const n = items.length;
    const usableW = cw * (n === 2 ? 0.72 : 0.88);
    const startX = x + (cw - usableW) / 2;
    const slotW = usableW / n;
    const barW = Math.min(n === 2 ? 220 * s : 156 * s, slotW * 0.56);

    items.forEach((it, idx) => {
      const stagger = easeOut(clamp((growP * 1.18 - idx * 0.14) / 0.86, 0, 1));
      const ratio = clamp(Math.abs(it.value) / maxVal, 0.04, 1);
      const bh = Math.max(6 * s, ratio * maxBarH * stagger);
      const bx = startX + slotW * (idx + 0.5) - barW / 2;
      const by = baseY - bh;
      const unit = it.unit ?? opts.unit ?? "";
      const itemCol = it.color || it.accentColor || (it.highlight ? chartAccent : undefined);

      ctx.save();
      if (itemCol) {
        // Clean modern accent-tinted bar honoring caller's palette
        ctx.save();
        if (!isLight) {
          ctx.shadowColor = withAlpha(itemCol, 0.27);
          ctx.shadowBlur = 24 * s;
          ctx.shadowOffsetY = 6 * s;
        }
        const grad = ctx.createLinearGradient(bx, by, bx, baseY);
        grad.addColorStop(0, itemCol);
        grad.addColorStop(1, withAlpha(itemCol, isLight ? 0.8 : 0.6));
        ctx.fillStyle = grad;
        rrect(ctx, bx, by, barW, bh, 8 * s);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
        ctx.fillRect(bx + 6 * s, by, Math.max(0, barW - 12 * s), 2 * s);
      } else {
        // Neutral translucent/slate bar
        const neutral = ctx.createLinearGradient(bx, by, bx, baseY);
        if (isLight) {
          neutral.addColorStop(0, "rgba(100, 116, 139, 0.32)");
          neutral.addColorStop(1, "rgba(100, 116, 139, 0.18)");
        } else {
          neutral.addColorStop(0, "rgba(202, 218, 244, 0.24)");
          neutral.addColorStop(0.55, "rgba(162, 182, 214, 0.12)");
          neutral.addColorStop(1, "rgba(130, 150, 184, 0.06)");
        }
        ctx.fillStyle = neutral;
        rrect(ctx, bx, by, barW, bh, 8 * s);
        ctx.fill();

        ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.16)" : "rgba(218, 230, 250, 0.30)";
        ctx.lineWidth = 1.2 * s;
        ctx.stroke();
      }

      // Live counting hero numeral above bar
      const shownNum =
        it.value % 1 === 0 ? String(Math.round(it.value * stagger)) : (it.value * stagger).toFixed(1);
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.save();
      if (!isLight) {
        ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
        ctx.shadowBlur = 14 * s;
      }
      ctx.font = `700 ${Math.round((it.highlight ? 62 : 50) * s)}px ${titleFont}`;
      ctx.fillStyle = itemCol
        ? isLight
          ? itemCol
          : "#ffffff"
        : isLight
        ? "#0f172a"
        : "rgba(232, 238, 248, 0.90)";
      ctx.fillText(`${shownNum}${unit}`, bx + barW / 2, by - 14 * s, slotW * 0.92);
      ctx.restore();

      // Clean label below baseline
      const barLabel = String(it.label ?? (it as unknown as Record<string, unknown>).title ?? (it as unknown as Record<string, unknown>).name ?? "");
      const barSub = String(it.sublabel ?? (it as unknown as Record<string, unknown>).subtitle ?? "");
      ctx.textBaseline = "top";
      ctx.font = `600 ${Math.round(24 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isLight
        ? it.highlight
          ? "#0f172a"
          : "#334155"
        : it.highlight
        ? "#f4f6fa"
        : "rgba(196, 206, 224, 0.82)";
      if (barLabel) ctx.fillText(barLabel, bx + barW / 2, baseY + 18 * s, slotW * 0.9);
      if (barSub) {
        ctx.font = `400 ${Math.round(16 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isLight ? "#64748b" : "rgba(164, 176, 198, 0.72)";
        ctx.fillText(barSub, bx + barW / 2, baseY + 48 * s, slotW * 0.9);
      }
      ctx.restore();
    });

    ctx.restore();
  };

  const processFlow: NarrativePrimitives["processFlow"] = (steps, progress, opts = {}) => {
    if (!steps.length) return;
    const p = clamp(progress, 0, 1);
    const masterAlpha = easeOut(clamp(p / 0.12, 0, 1));
    if (masterAlpha <= 0.01) return;

    const ac = opts.accentColor || accent || "#6ea8fe";
    const isLight = opts.theme === "light";
    const titleFont = opts.font === "serif" ? EDITORIAL_SERIF : CJK_SANS;
    const dim = opts.backdropDim ?? 0.74;
    const n = Math.min(5, steps.length);
    const list = steps.slice(0, n);

    ctx.save();
    ctx.globalAlpha = masterAlpha;

    // Translucent theme-aware atmospheric scrim over live B-roll
    if (dim > 0) {
      if (isLight) {
        ctx.fillStyle = `rgba(248, 250, 252, ${Math.min(0.96, dim + 0.14).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
      } else {
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.48, 0, w * 0.5, h * 0.48, w * 0.7);
        bg.addColorStop(0, `rgba(10, 14, 24, ${Math.max(0.48, dim - 0.12).toFixed(3)})`);
        bg.addColorStop(1, `rgba(4, 6, 12, ${Math.min(0.94, dim + 0.12).toFixed(3)})`);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);
      }
    }

    // Optional dot-matrix texture (opt-in)
    if (opts.showDots === true) {
      const dotAlpha = clamp((opts.dotOpacity ?? 0.11) * 0.28, 0.04, 0.22);
      ctx.fillStyle = isLight
        ? `rgba(15, 23, 42, ${dotAlpha.toFixed(3)})`
        : `rgba(215, 226, 248, ${dotAlpha.toFixed(3)})`;
      const dotGap = Math.round(44 * s);
      for (let gx = dotGap; gx < w; gx += dotGap) {
        for (let gy = dotGap; gy < h; gy += dotGap) {
          ctx.fillRect(gx, gy, 1.6 * s, 1.6 * s);
        }
      }
    }

    // Optional top header
    if (opts.title) {
      const hp = easeOut(clamp(p / 0.2, 0, 1));
      ctx.save();
      ctx.globalAlpha = masterAlpha * hp;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = `700 ${Math.round(44 * s)}px ${titleFont}`;
      ctx.fillStyle = isLight ? "#0f172a" : "#f2f5fa";
      ctx.fillText(opts.title, w * 0.055, h * 0.09, w * 0.7);
      if (opts.subtitle) {
        ctx.font = `500 ${Math.round(19 * s)}px ${MONO_FONT}`;
        ctx.fillStyle = isLight ? "#475569" : "rgba(186, 198, 220, 0.74)";
        ctx.fillText(opts.subtitle, w * 0.055, h * 0.09 + 56 * s, w * 0.7);
      }
      ctx.restore();
    }

    // Responsive layout: vertical stacked flow on 9:16 portrait, balanced horizontal flow on landscape
    const isPortrait = h > w;
    const cScale = clamp(opts.cardScale ?? 1, 0.85, 1.35);
    const marginX = w * (isPortrait ? 0.08 : 0.048);
    const totalW = w - marginX * 2;
    const gap = isPortrait
      ? Math.max(62 * s, h * 0.055)
      : Math.max(84 * s, totalW * (n <= 3 ? 0.088 : 0.062));
    const cardW = isPortrait ? totalW : (totalW - gap * (n - 1)) / n;
    const cardH = isPortrait
      ? Math.min(220 * s, ((h * (opts.title ? 0.66 : 0.76)) - gap * (n - 1)) / n)
      : Math.min(285 * s, Math.max(196 * s, cardW * 0.68) * cScale);
    const totalStackH = isPortrait ? cardH * n + gap * (n - 1) : cardH;
    const startY = isPortrait
      ? (opts.title ? h * 0.22 : h * 0.12) + Math.max(0, (h * (opts.title ? 0.68 : 0.76) - totalStackH) / 2)
      : h * (opts.yCenter ?? (opts.title ? 0.52 : 0.48)) - cardH / 2;

    list.forEach((step, idx) => {
      const delay = idx * 0.12;
      const sp = easeOut(clamp((p - delay) / 0.26, 0, 1));
      if (sp <= 0.01) return;

      const cx = isPortrait ? marginX : marginX + idx * (cardW + gap);
      const baseCardY = isPortrait ? startY + idx * (cardH + gap) : startY;
      const yy = baseCardY + (1 - sp) * 20 * s;
      const stepAcc = step.accent || ac;

      ctx.save();
      ctx.globalAlpha = masterAlpha * sp;

      // Elevation shadow (isolated)
      ctx.save();
      ctx.shadowColor = isLight ? "rgba(15, 23, 42, 0.10)" : "rgba(0, 0, 0, 0.48)";
      ctx.shadowBlur = 26 * s;
      ctx.shadowOffsetY = 10 * s;
      rrect(ctx, cx, yy, cardW, cardH, 14 * s);
      if (isLight) {
        ctx.fillStyle = step.highlight ? "#ffffff" : "rgba(255, 255, 255, 0.92)";
      } else {
        const cg = ctx.createLinearGradient(cx, yy, cx, yy + cardH);
        cg.addColorStop(0, step.highlight ? "rgba(220, 232, 252, 0.20)" : "rgba(255, 255, 255, 0.12)");
        cg.addColorStop(1, "rgba(18, 24, 38, 0.56)");
        ctx.fillStyle = cg;
      }
      ctx.fill();
      ctx.restore();

      // Crisp border & top accent rule
      rrect(ctx, cx, yy, cardW, cardH, 14 * s);
      ctx.strokeStyle = step.highlight
        ? withAlpha(stepAcc, 0.6)
        : isLight
        ? "rgba(15, 23, 42, 0.10)"
        : "rgba(225, 235, 252, 0.24)";
      ctx.lineWidth = 1.2 * s;
      ctx.stroke();

      ctx.fillStyle = step.highlight
        ? withAlpha(stepAcc, 0.8)
        : isLight
        ? "rgba(15, 23, 42, 0.12)"
        : "rgba(255, 255, 255, 0.32)";
      ctx.fillRect(cx + 18 * s, yy, cardW - 36 * s, 1.8 * s);

      // Step content
      const centerX = cx + cardW / 2;
      const padX = 22 * s;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const stepAny = step as unknown as Record<string, unknown>;
      const stepTitle = String(step.title ?? stepAny.label ?? stepAny.name ?? stepAny.text ?? "").trim();
      const stepSub = String(step.subtitle ?? stepAny.subtext ?? stepAny.desc ?? stepAny.description ?? "").trim();

      const numLabel = String(step.num ?? stepAny.number ?? `0${idx + 1}`);
      const pillFontPx = Math.round(24 * s * cScale);
      ctx.font = `800 ${pillFontPx}px ${MONO_FONT}`;
      const pillY = yy + cardH * (stepSub ? 0.23 : 0.28);
      const pillTextW = ctx.measureText(numLabel).width;
      const pillH = Math.round(40 * s * cScale);
      const pillW = Math.max(pillH, pillTextW + 24 * s * cScale);
      rrect(ctx, centerX - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2);
      ctx.fillStyle = isLight ? withAlpha(stepAcc, 0.1) : withAlpha(stepAcc, 0.15);
      ctx.fill();
      ctx.strokeStyle = withAlpha(stepAcc, 0.53);
      ctx.lineWidth = 1.4 * s;
      ctx.stroke();
      ctx.fillStyle = isLight ? stepAcc : "#f8fafc";
      ctx.fillText(numLabel, centerX, pillY + 1 * s);

      if (stepTitle) {
        ctx.font = `700 ${Math.round((n >= 5 ? 34 : 40) * s * cScale)}px ${titleFont}`;
        ctx.fillStyle = isLight ? "#0f172a" : "#f6f8fc";
        ctx.fillText(stepTitle, centerX, yy + cardH * (stepSub ? 0.56 : 0.65), cardW - padX * 2);
      }

      if (stepSub) {
        ctx.font = `400 ${Math.round(21 * s * cScale)}px ${CJK_SANS}`;
        ctx.fillStyle = isLight ? "#475569" : "rgba(202, 214, 234, 0.84)";
        ctx.fillText(stepSub, centerX, yy + cardH * 0.78, cardW - padX * 2);
      }
      ctx.restore();

      // Precision vector double chevrons + clean pill connector label (never invisible on light themes or colliding with borders)
      if (idx < n - 1) {
        const cp = easeOut(clamp((p - delay - 0.1) / 0.22, 0, 1));
        if (cp > 0.01) {
          const pulse = 0.55 + 0.45 * Math.sin((p * 6 - idx * 0.9) * Math.PI);
          ctx.save();
          ctx.globalAlpha = masterAlpha * cp;

          if (isPortrait) {
            const midX = w * 0.5;
            const midY = baseCardY + cardH + gap / 2;
            const chevSize = 9 * s;
            const chevX = step.connector ? midX - 58 * s : midX;
            [-6 * s, 6 * s].forEach((offY, ci) => {
              const yTip = midY + offY + (1 - cp) * -6 * s;
              const alphaMul = ci === 1 ? 0.72 + 0.28 * pulse : 0.45 + 0.35 * (1 - pulse);
              ctx.strokeStyle = isLight ? withAlpha(ac, alphaMul) : `rgba(220, 232, 250, ${alphaMul.toFixed(3)})`;
              ctx.lineWidth = 2.4 * s;
              ctx.lineCap = "round";
              ctx.lineJoin = "round";
              ctx.beginPath();
              ctx.moveTo(chevX - chevSize, yTip - chevSize * 0.55);
              ctx.lineTo(chevX, yTip + chevSize * 0.45);
              ctx.lineTo(chevX + chevSize, yTip - chevSize * 0.55);
              ctx.stroke();
            });
            if (step.connector) {
              ctx.font = `600 ${Math.round(18 * s)}px ${CJK_SANS}`;
              const tw = Math.min(w * 0.5, ctx.measureText(step.connector).width);
              const bw = tw + 24 * s;
              const bh = 30 * s;
              rrect(ctx, midX - bw / 2 + 12 * s, midY - bh / 2, bw, bh, bh / 2);
              ctx.fillStyle = isLight ? withAlpha(ac, 0.12) : withAlpha(ac, 0.18);
              ctx.fill();
              ctx.fillStyle = isLight ? ac : "#e2e8f0";
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(step.connector, midX + 12 * s, midY, tw);
            }
          } else {
            const midGapX = cx + cardW + gap / 2;
            const midGapY = startY + cardH / 2;
            const chevSize = 10 * s;
            [-7 * s, 7 * s].forEach((offX, ci) => {
              const xTip = midGapX + offX + (1 - cp) * -8 * s;
              const alphaMul = ci === 1 ? 0.75 + 0.25 * pulse : 0.45 + 0.35 * (1 - pulse);
              ctx.strokeStyle = isLight ? withAlpha(ac, alphaMul) : `rgba(220, 232, 250, ${alphaMul.toFixed(3)})`;
              ctx.lineWidth = 2.4 * s;
              ctx.lineCap = "round";
              ctx.lineJoin = "round";
              ctx.beginPath();
              ctx.moveTo(xTip - chevSize * 0.65, midGapY - chevSize);
              ctx.lineTo(xTip + chevSize * 0.45, midGapY);
              ctx.lineTo(xTip - chevSize * 0.65, midGapY + chevSize);
              ctx.stroke();
            });

            if (step.connector) {
              ctx.font = `600 ${Math.round(18 * s)}px ${CJK_SANS}`;
              const maxLblW = Math.max(56 * s, gap - 10 * s);
              const tw = Math.min(maxLblW, ctx.measureText(step.connector).width);
              const bw = tw + 18 * s;
              const bh = 28 * s;
              const pillY = midGapY - 46 * s - (1 - cp) * 6 * s;
              rrect(ctx, midGapX - bw / 2, pillY, bw, bh, bh / 2);
              ctx.fillStyle = isLight ? withAlpha(ac, 0.1) : withAlpha(ac, 0.18);
              ctx.fill();
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillStyle = isLight ? ac : "#e2e8f0";
              ctx.fillText(step.connector, midGapX, pillY + bh / 2, maxLblW);
            }
          }
          ctx.restore();
        }
      }
    });

    // Optional unboxed cinematic bottom subtitle
    if (opts.caption) {
      const capP = easeOut(clamp((p - 0.25) / 0.25, 0, 1));
      ctx.save();
      ctx.globalAlpha = masterAlpha * capP;
      ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
      ctx.shadowBlur = 14 * s;
      ctx.shadowOffsetY = 2 * s;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `500 ${Math.round(32 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = "#f4f6fa";
      ctx.fillText(opts.caption, w * 0.5, h * 0.88, w * 0.86);
      ctx.restore();
    }

    // Optional bottom-right micro source citation
    if (opts.source) {
      ctx.save();
      ctx.globalAlpha = masterAlpha * 0.72;
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.font = `400 ${Math.round(15 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = "rgba(180, 192, 214, 0.62)";
      ctx.fillText(opts.source, w * 0.945, h * 0.955, w * 0.45);
      ctx.restore();
    }

    ctx.restore();
  };

  const sourceCredit: NarrativePrimitives["sourceCredit"] = (text, opts = {}) => {
    const clean = String(text || "").trim();
    if (!clean) return;
    const pos = opts.position || "top-right";
    const alpha = clamp(opts.alpha ?? 0.82, 0.1, 1);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `500 ${Math.round(19 * s)}px ${CJK_SANS}`;
    ctx.fillStyle = "rgba(236, 240, 248, 0.92)";
    ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
    ctx.shadowBlur = 8 * s;
    ctx.shadowOffsetY = 1 * s;
    if (pos === "top-right") {
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText(clean, w * 0.962, h * 0.042, w * 0.48);
    } else if (pos === "bottom-left") {
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(clean, w * 0.038, h * 0.962, w * 0.48);
    } else {
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(clean, w * 0.962, h * 0.962, w * 0.48);
    }
    ctx.restore();
  };

  const galleryFrame: NarrativePrimitives["galleryFrame"] = (progress, opts = {}) => {
    const p = clamp(progress, 0, 1);
    const startInset = clamp(opts.startInset ?? 0.095, 0, 0.28);
    const endInset = clamp(opts.endInset ?? 0.0, 0, 0.28);
    const expandStart = clamp(opts.expandStart ?? 0.72, 0, 0.98);
    const expandEnd = clamp(opts.expandEnd ?? 1.0, expandStart + 0.02, 1.0);
    const rawExpand = clamp((p - expandStart) / Math.max(0.01, expandEnd - expandStart), 0, 1);
    // Smooth cubic easeInOut for cinematic full-bleed matte expansion
    const easedExpand =
      rawExpand < 0.5
        ? 4 * rawExpand * rawExpand * rawExpand
        : 1 - Math.pow(-2 * rawExpand + 2, 3) / 2;
    const inset = lerp(startInset, endInset, easedExpand);
    if (inset <= 0.0008) return;

    // Equal optical matte thickness on all 4 sides (anchored to min(w,h) so 16:9 side bars aren't 1.8x thicker than top/bottom!)
    const baseUnit = Math.min(w, h);
    const padY = Math.round(baseUnit * inset);
    const padX = Math.round(baseUnit * inset * 1.08);
    const frameColor = opts.color || "#d4d8dc";

    ctx.save();
    ctx.fillStyle = frameColor;
    // Top, Bottom, Left, Right museum matte bars (leaves live V1 video 100% crisp inside!)
    ctx.fillRect(0, 0, w, padY);
    ctx.fillRect(0, h - padY, w, padY);
    ctx.fillRect(0, padY, padX, h - padY * 2);
    ctx.fillRect(w - padX, padY, padX, h - padY * 2);

    if (opts.innerBorderColor) {
      ctx.strokeStyle = opts.innerBorderColor;
      ctx.lineWidth = Math.max(1, 1.2 * s);
      ctx.strokeRect(padX, padY, w - padX * 2, h - padY * 2);
    }

    // Subtle museum gallery captions on the matte (gracefully fade out before expansion)
    const labelAlpha = clamp(1 - rawExpand * 3.5, 0, 1) * easeOut(clamp(p / 0.08, 0, 1));
    if (labelAlpha > 0.02 && padY >= 28 * s) {
      const isLightMatte = /^#(?:[c-f]|fff|eee|ddd|e|f)/i.test(frameColor.trim());
      const ink = isLightMatte ? "rgba(20, 24, 32, 0.84)" : "rgba(236, 240, 248, 0.88)";
      ctx.globalAlpha = labelAlpha;
      ctx.fillStyle = ink;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (opts.topLabel) {
        ctx.font = `600 ${Math.round(22 * s)}px ${MONO_FONT}`;
        ctx.fillText(opts.topLabel.toUpperCase(), w * 0.5, padY * 0.52, w - padX * 2);
      }
      if (opts.bottomLabel) {
        ctx.font = `500 ${Math.round(23 * s)}px ${EDITORIAL_SERIF}`;
        ctx.fillText(opts.bottomLabel, w * 0.5, h - padY * 0.48, w - padX * 2);
      }
    }
    ctx.restore();
  };

  const editorialNotes: NarrativePrimitives["editorialNotes"] = (
    title,
    rows,
    progress,
    opts = {}
  ) => {
    const p = clamp(progress, 0, 1);
    const masterAlpha = easeOut(clamp(p / 0.14, 0, 1));
    if (masterAlpha <= 0.01) return;

    const dim = clamp(opts.backdropDim ?? 0.56, 0, 0.85);
    const ac = opts.accentColor || "#e2e8f0";
    const useTypewriter = opts.typewriter !== false;

    ctx.save();
    ctx.globalAlpha = masterAlpha;

    // Smooth atmospheric scrim keeping live footage alive while guaranteeing effortless text legibility
    if (dim > 0) {
      const g = ctx.createRadialGradient(w * 0.5, h * 0.48, 0, w * 0.5, h * 0.48, w * 0.68);
      g.addColorStop(0, `rgba(6, 10, 18, ${(Math.min(0.84, dim * 1.18)).toFixed(3)})`);
      g.addColorStop(0.65, `rgba(8, 12, 22, ${(dim * 0.94).toFixed(3)})`);
      g.addColorStop(1, `rgba(6, 10, 18, ${(Math.min(0.88, dim * 1.12)).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }

    const safeTitle = String(title ?? "");
    const rawRows = Array.isArray(rows) ? rows : [];
    const rowList = rawRows.slice(0, 4).map((entry) => {
      if (typeof entry === "string") {
        return { label: entry.trim(), items: [] as string[] };
      }
      const r = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      const rawLabel = r.label ?? r.title ?? r.heading ?? r.name ?? "";
      const rawItems = r.items ?? r.lines ?? r.points ?? r.bullets;
      const items = Array.isArray(rawItems)
        ? rawItems.map((it) => String(it ?? "").trim()).filter(Boolean)
        : typeof rawItems === "string" && rawItems.trim()
        ? rawItems
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
      return {
        label: String(rawLabel ?? "").trim(),
        items,
      };
    });
    const totalRows = Math.max(1, rowList.length);
    const blockStartY = totalRows === 1 ? h * 0.31 : totalRows === 2 ? h * 0.25 : h * 0.20;

    // Centered luxury serif hero title (unboxed, high-contrast!)
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.82)";
    ctx.shadowBlur = 22 * s;
    ctx.shadowOffsetY = 4 * s;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `600 ${Math.round(68 * s)}px ${EDITORIAL_SERIF}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(safeTitle, w * 0.5, blockStartY, w * 0.84);

    // Subtle hairline rule beneath title
    const ruleP = easeOut(clamp((p - 0.06) / 0.18, 0, 1));
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = withAlpha(ac, 0.53);
    const ruleW = 96 * s * ruleP;
    ctx.fillRect(w * 0.5 - ruleW / 2, blockStartY + 52 * s, ruleW, 2 * s);
    ctx.restore();

    // Unboxed two-column editorial guide rows (Left: Bold Serif Category | Right: Crisp Stacked Details)
    const rowGap = totalRows <= 2 ? 156 * s : 122 * s;
    const rowsTopY = blockStartY + 126 * s;
    const leftColRightX = w * 0.465;
    const dividerX = w * 0.50;
    const rightColLeftX = w * 0.538;

    rowList.forEach((row, rIdx) => {
      const rStart = 0.12 + rIdx * 0.18;
      const rp = clamp((p - rStart) / 0.28, 0, 1);
      if (rp <= 0.01) return;

      const rowY = rowsTopY + rIdx * rowGap;
      const labelChars = Array.from(row.label);
      const labelReveal =
        useTypewriter && labelChars.length > 0
          ? labelChars
              .slice(0, Math.max(1, Math.ceil(labelChars.length * easeOut(clamp(rp / 0.65, 0, 1)))))
              .join("")
          : row.label;

      ctx.save();
      ctx.globalAlpha = masterAlpha * easeOut(clamp(rp / 0.25, 0, 1));
      ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
      ctx.shadowBlur = 16 * s;
      ctx.shadowOffsetY = 3 * s;

      // Left column: bold luxury serif category
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.font = `600 ${Math.round(42 * s)}px ${EDITORIAL_SERIF}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(labelReveal, leftColRightX, rowY, w * 0.42);

      // Subtle vertical divider between category and details
      const itemCount = Math.max(1, row.items.length);
      const lineH = 44 * s;
      const divH = Math.max(54 * s, itemCount * lineH - 4 * s);
      ctx.save();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = withAlpha(ac, 0.4);
      ctx.fillRect(dividerX, rowY + 4 * s, 2 * s, divH * easeOut(rp));
      ctx.restore();

      // Right column: crisp stacked details with staggered typewriter reveal
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = `400 ${Math.round(31 * s)}px ${EDITORIAL_SERIF}`;
      ctx.fillStyle = "rgba(248, 250, 252, 0.96)";
      row.items.slice(0, 4).forEach((item, iIdx) => {
        const ip = clamp((p - (rStart + 0.10 + iIdx * 0.08)) / 0.22, 0, 1);
        if (ip <= 0.01) return;
        const itemChars = Array.from(item);
        const shown = useTypewriter
          ? itemChars.slice(0, Math.max(1, Math.ceil(itemChars.length * easeOut(ip)))).join("")
          : item;
        ctx.save();
        ctx.globalAlpha = masterAlpha * easeOut(clamp(ip * 2.4, 0, 1));
        ctx.fillText(shown, rightColLeftX, rowY + 2 * s + iIdx * lineH, w * 0.42);
        ctx.restore();
      });

      ctx.restore();
    });

    ctx.restore();
  };

  return {
    docHeader,
    tacticalMap,
    pictogramCard,
    flowDiagram,
    chapterPanel,
    scaleCompare,
    subtitleBar,
    badgePop,
    chapterCard,
    diagonalSplit,
    comparisonBars,
    processFlow,
    sourceCredit,
    galleryFrame,
    editorialNotes,
  };
}
