const CJK_SANS =
  '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif';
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
    opts?: { style?: "capsule" | "bilingual" | "broadcast"; accentColor?: string; yRatio?: number }
  ) => void;
  badgePop: (
    title: string,
    subtitle: string | undefined,
    cx: number,
    cy: number,
    progress: number,
    opts?: { kind?: "medallion" | "stamp" | "thumbs_up"; color?: string; dimBackdrop?: boolean }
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
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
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

      const textCol = style === "dark" ? "rgba(241,245,249,0.72)" : "rgba(48,40,30,0.75)";
      ctx.font = `800 ${Math.round(22 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = textCol;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (config.border.labelLeft) ctx.fillText(config.border.labelLeft, x + cw * 0.25, y + ch * 0.22);
      if (config.border.labelRight) ctx.fillText(config.border.labelRight, x + cw * 0.77, y + ch * 0.22);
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
        ctx.font = `800 ${Math.round(14 * s)}px ${CJK_SANS}`;
        const tw = ctx.measureText(rt.label).width + 16 * s;
        const th = 24 * s;
        rrect(ctx, mid[0] - tw / 2, mid[1] - th / 2, tw, th, 6 * s);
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

      // Crisp pill label clamped safely inside map bounds
      if (mk.label) {
        ctx.font = `700 ${Math.round(14 * s)}px ${CJK_SANS}`;
        const tw = ctx.measureText(mk.label).width + 16 * s;
        const th = 24 * s;
        const bx = clamp(mx - tw / 2, x + 10 * s, x + cw - tw - 10 * s);
        const by = clamp(my - th - 12 * s, y + 34 * s, y + ch - th - 10 * s);
        rrect(ctx, bx, by, tw, th, 6 * s);
        ctx.fillStyle = style === "dark" ? "rgba(11,15,24,0.9)" : "rgba(255,253,246,0.92)";
        ctx.fill();
        ctx.strokeStyle = style === "dark" ? "rgba(255,255,255,0.16)" : "rgba(40,32,20,0.2)";
        ctx.lineWidth = 1;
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
    const arrCol = opts.arrowColor || (isDark ? "#94a3b8" : "#44403c");
    const n = nodes.length;
    const arrowGap = 48 * s;
    const boxW = (cw - arrowGap * (n - 1)) / n;

    ctx.save();
    nodes.forEach((node, i) => {
      const lp = easeBack(clamp((progress - i * 0.16) / 0.55, 0, 1));
      if (lp <= 0.01) return;
      const bx = x + i * (boxW + arrowGap);
      const by = y + (1 - clamp(lp, 0, 1)) * 20 * s;
      const ac = node.accent || accent;

      ctx.save();
      ctx.globalAlpha = clamp(lp * 1.4, 0, 1);
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.25)";
      ctx.shadowBlur = 20 * s;
      ctx.shadowOffsetY = 8 * s;
      rrect(ctx, bx, by, boxW, ch, 12 * s);
      ctx.fillStyle = isDark ? "rgba(18,22,34,0.94)" : "#faf5e8";
      ctx.fill();
      ctx.restore();

      rrect(ctx, bx, by, boxW, ch, 12 * s);
      ctx.strokeStyle = isDark ? `${ac}66` : "rgba(60,48,32,0.22)";
      ctx.lineWidth = 1.4 * s;
      ctx.stroke();

      // Top accent strip
      rrect(ctx, bx, by, boxW, 6 * s, 3 * s);
      ctx.fillStyle = ac;
      ctx.fill();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (node.badge) {
        ctx.font = `700 ${Math.round(13 * s)}px ${MONO_FONT}`;
        ctx.fillStyle = ac;
        ctx.fillText(node.badge, bx + boxW / 2, by + ch * 0.25);
      }
      ctx.font = `800 ${Math.round(24 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isDark ? "#ffffff" : "#1c1917";
      ctx.fillText(node.title, bx + boxW / 2, by + ch * (node.subtitle ? 0.52 : 0.56));
      if (node.subtitle) {
        ctx.font = `500 ${Math.round(15 * s)}px ${CJK_SANS}`;
        ctx.fillStyle = isDark ? "#94a3b8" : "#57534e";
        ctx.fillText(node.subtitle, bx + boxW / 2, by + ch * 0.76);
      }
      ctx.restore();

      // Connecting arrow to next node
      if (i < n - 1) {
        const ap = easeOut(clamp((progress - i * 0.16 - 0.18) / 0.35, 0, 1));
        if (ap > 0.01) {
          const ax0 = bx + boxW + 6 * s;
          const ax1 = bx + boxW + arrowGap - 6 * s;
          const ay = y + ch / 2;
          const curX = lerp(ax0, ax1, ap);
          ctx.save();
          ctx.strokeStyle = arrCol;
          ctx.fillStyle = arrCol;
          ctx.lineWidth = 3 * s;
          ctx.beginPath();
          ctx.moveTo(ax0, ay);
          ctx.lineTo(curX, ay);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(curX, ay);
          ctx.lineTo(curX - 9 * s, ay - 6 * s);
          ctx.lineTo(curX - 9 * s, ay + 6 * s);
          ctx.closePath();
          ctx.fill();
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
        ctx.fillStyle = isDark ? `${ac}28` : "#ffffff";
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
    const maxVal = Math.max(1, ...items.map((it) => it.value));
    const padTop = opts.title ? 68 * s : 28 * s;
    const padBot = 58 * s;
    const chartH = Math.max(40, ch - padTop - padBot);
    const baseY = y + padTop + chartH;

    ctx.save();
    if (opts.title) {
      ctx.font = `800 ${Math.round(28 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isPaper ? "#1c1917" : "#f8fafc";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(opts.title, x, y);
    }

    // Horizontal reference elevation rules
    ctx.strokeStyle = isPaper ? "rgba(60,48,32,0.12)" : "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const gy = baseY - (chartH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(x, gy);
      ctx.lineTo(x + cw, gy);
      ctx.stroke();
    }

    const slotW = cw / items.length;
    const barW = Math.min(110 * s, slotW * 0.52);

    items.forEach((it, idx) => {
      const lp = easeOut(clamp((progress - idx * 0.14) / 0.55, 0, 1));
      const bh = Math.max(6 * s, (it.value / maxVal) * chartH * lp);
      const bx = x + slotW * (idx + 0.5) - barW / 2;
      const by = baseY - bh;
      const col = it.color || (it.highlight ? "#38bdf8" : isPaper ? "#64748b" : "#475569");

      ctx.save();
      if (it.highlight) {
        const bg = ctx.createLinearGradient(bx, by, bx, baseY);
        bg.addColorStop(0, col);
        bg.addColorStop(1, `${col}55`);
        ctx.fillStyle = bg;
      } else {
        ctx.fillStyle = col;
      }
      rrect(ctx, bx, by, barW, bh, 10 * s);
      ctx.fill();

      // Animated value above bar
      const shownVal = (it.value * lp).toFixed(it.value % 1 === 0 ? 0 : 1);
      ctx.font = `900 ${Math.round((it.highlight ? 32 : 24) * s)}px ${MONO_FONT}`;
      ctx.fillStyle = it.highlight ? col : isPaper ? "#1c1917" : "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${shownVal}${it.unit || ""}`, bx + barW / 2, by - 10 * s);

      // Label below baseline
      ctx.font = `700 ${Math.round(18 * s)}px ${CJK_SANS}`;
      ctx.fillStyle = isPaper ? "#44403c" : "#cbd5e1";
      ctx.textBaseline = "top";
      ctx.fillText(it.label, bx + barW / 2, baseY + 14 * s);
      ctx.restore();
    });
    ctx.restore();
  };

  const subtitleBar: NarrativePrimitives["subtitleBar"] = (primary, secondary, opts = {}) => {
    if (!primary.trim()) return;
    const style = opts.style || (secondary ? "bilingual" : "capsule");
    const cy = h * (opts.yRatio ?? 0.91);

    ctx.save();
    if (style === "capsule") {
      ctx.font = `700 ${Math.round(30 * s)}px ${CJK_SANS}`;
      const tw = ctx.measureText(primary).width + 44 * s;
      const th = 50 * s;
      rrect(ctx, w / 2 - tw / 2, cy - th / 2, tw, th, 10 * s);
      ctx.fillStyle = "rgba(12, 13, 18, 0.86)";
      ctx.fill();
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(primary, w / 2, cy);
    } else if (style === "bilingual") {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (secondary) {
        ctx.font = `600 ${Math.round(20 * s)}px ${CJK_SANS}`;
        ctx.lineWidth = 4 * s;
        ctx.strokeStyle = "rgba(0,0,0,0.85)";
        ctx.strokeText(secondary, w / 2, cy - 22 * s);
        ctx.fillStyle = "#e2e8f0";
        ctx.fillText(secondary, w / 2, cy - 22 * s);
      }
      ctx.font = `800 ${Math.round(32 * s)}px ${CJK_SANS}`;
      ctx.lineWidth = 5.5 * s;
      ctx.strokeStyle = "rgba(0,0,0,0.9)";
      ctx.strokeText(primary, w / 2, cy + 12 * s);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(primary, w / 2, cy + 12 * s);
    } else {
      // Broadcast lower bar
      const ac = opts.accentColor || "#dc2626";
      ctx.font = `700 ${Math.round(26 * s)}px ${CJK_SANS}`;
      const tw = ctx.measureText(primary).width + 52 * s;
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
      ctx.fillText(primary, w / 2 + 3 * s, cy);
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
      hg.addColorStop(0, `${col}44`);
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
      ctx.strokeStyle = `${col}88`;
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

  return {
    docHeader,
    tacticalMap,
    pictogramCard,
    flowDiagram,
    chapterPanel,
    scaleCompare,
    subtitleBar,
    badgePop,
  };
}
