import type { OverlayClip } from "@video-editor/shared";
import { runCustomCanvasOverlay } from "./customCanvasRunner";

export interface RenderedOverlayHitBox {
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Canonical Z-order shared across Live PreviewCanvas AND Export compositing:
 * 0: Full-frame paper/aurora custom_canvas backdrops
 * 1: Standard graphics, titles, lower-thirds, callouts, stat counters, MOGRT cards
 * 2: HUD / viewfinder / source credits / doc headers
 * 3: Subtitles, captions, karaoke word bars
 * 4: Full-frame stinger wipes / transition hits
 */
export function overlayZRank(ov: { kind: string; render_code?: string | null }): number {
  if (ov.kind === "stinger_wipe") return 4;
  if (ov.kind === "subtitle") return 3;
  if (ov.kind === "viewfinder") return 2;
  if (ov.kind === "custom_canvas" && typeof ov.render_code === "string") {
    if (/fx\.stinger\s*\(/.test(ov.render_code)) return 4;
    if (/fx\.(subtitleBar|wordCaption|wordPop)\s*\(/.test(ov.render_code)) return 3;
    if (/fx\.(sourceCredit|docHeader|chapterRail)\s*\(/.test(ov.render_code)) return 2;
    if (/fx\.(paperBg|auroraBg)\s*\(/.test(ov.render_code)) return 0;
  }
  return 1;
}

/**
 * Single source of truth for rendering ANY OpenVideo overlay (custom_canvas OR built-in
 * title / subtitle / lower_third / spotlight / stinger_wipe / kinetic_intro / chapter_bumper /
 * route_progress / viewfinder / callout / stat_counter) onto a Canvas2D context.
 * Shared identically by PreviewCanvas (60fps live preview) and SceneRenderHarness (export).
 */
export function renderOverlayOnCanvas(
  ctx: CanvasRenderingContext2D,
  ov: OverlayClip,
  cw: number,
  ch: number,
  elapsed: number,
  timelineTime: number,
  assetImgMap?: Map<string, HTMLImageElement>
): RenderedOverlayHitBox | null {
  const remain = Math.max(0, ov.duration - elapsed);
  const inP = 1 - Math.pow(1 - Math.min(1, Math.max(0, elapsed / 0.45)), 3);
  const outA = 1 - Math.pow(1 - Math.min(1, Math.max(0, remain / 0.28)), 3);
  const alpha = Math.min(1, inP * outA);
  const scaleFactor = cw / 1280;
  const accent = ov.accent_color || "#6c8cff";
  let hitBox: RenderedOverlayHitBox | null = null;

  ctx.save();
  ctx.globalAlpha = Math.max(0, alpha);

  if (ov.kind === "spotlight") {
    const bw = (ov.box_width ?? 0.3) * cw;
    const bh = (ov.box_height ?? 0.24) * ch;
    const bx = ov.x * cw - bw / 2;
    const by = ov.y * ch - bh / 2;
    hitBox = { id: ov.id, x0: bx / cw, y0: by / ch, x1: (bx + bw) / cw, y1: (by + bh) / ch };
    ctx.fillStyle = "rgba(4,6,12,0.38)";
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.roundRect(bx, by, bw, bh, 12 * scaleFactor);
    ctx.fill("evenodd");

    ctx.strokeStyle = accent;
    ctx.lineWidth = 4 * scaleFactor;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 12 * scaleFactor);
    ctx.stroke();

    if (ov.text.trim()) {
      const lpx = Math.round(26 * scaleFactor);
      ctx.font = `700 ${lpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      const tw = ctx.measureText(ov.text).width;
      const pw = tw + 28 * scaleFactor;
      const ph = lpx + 16 * scaleFactor;
      const px = Math.min(cw - pw - 12, Math.max(12, ov.x * cw - pw / 2));
      const py = by > ph + 16 ? by - ph - 10 : Math.min(ch - ph - 10, by + bh + 10);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 8 * scaleFactor);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(ov.text, px + pw / 2, py + ph / 2);
    }
    ctx.restore();
    return hitBox;
  }

  if (ov.kind === "custom_canvas" && Boolean(ov.render_code || ov.template_id)) {
    runCustomCanvasOverlay(ctx, ov, cw, ch, elapsed, assetImgMap);
    ctx.restore();
    return null;
  }

  if (ov.kind === "kinetic_intro") {
    const ringP = 1 - Math.pow(1 - Math.min(1, elapsed / 0.95), 3);
    const springT = Math.min(1, Math.max(0, (elapsed - 0.1) / 0.45));
    const c1 = 1.70158;
    const spring = 1 + (c1 + 1) * Math.pow(springT - 1, 3) + c1 * Math.pow(springT - 1, 2);
    const subP = 1 - Math.pow(1 - Math.min(1, Math.max(0, (elapsed - 0.32) / 0.4)), 3);

    const rGrad = ctx.createRadialGradient(cw / 2, ch / 2, ch * 0.08, cw / 2, ch / 2, cw * 0.65);
    rGrad.addColorStop(0, "rgba(8,11,18,0.68)");
    rGrad.addColorStop(1, "rgba(6,8,14,0.92)");
    ctx.fillStyle = rGrad;
    ctx.fillRect(0, 0, cw, ch);

    const baseR = ch * 0.24 * (0.45 + 0.7 * ringP);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5 * scaleFactor;
    ctx.beginPath();
    ctx.arc(cw / 2, ch / 2, baseR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.38)";
    ctx.setLineDash([18 * scaleFactor, 12 * scaleFactor]);
    ctx.lineWidth = 1.8 * scaleFactor;
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate(elapsed * 0.7);
    ctx.beginPath();
    ctx.arc(0, 0, baseR * 1.38, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const m = (70 + (1 - inP) * 60) * scaleFactor;
    const arm = 34 * scaleFactor;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3 * scaleFactor;
    const corners: Array<[number, number, number, number]> = [
      [m, m, 1, 1],
      [cw - m, m, -1, 1],
      [m, ch - m, 1, -1],
      [cw - m, ch - m, -1, -1],
    ];
    for (const [ox, oy, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(ox + sx * arm, oy);
      ctx.lineTo(ox, oy);
      ctx.lineTo(ox, oy + sy * arm);
      ctx.stroke();
    }

    const label = ov.text.trim() || "INTRO";
    const fpx = Math.round(Math.max(42, ov.font_size * 1.25) * scaleFactor * (0.78 + 0.22 * spring));
    ctx.font = `800 ${fpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const ty = ch / 2 - (1 - spring) * 26 * scaleFactor;
    ctx.fillText(label, cw / 2, ty);

    const ruleP = 1 - Math.pow(1 - Math.min(1, Math.max(0, (elapsed - 0.14) / 0.42)), 3);
    const halfRule = cw * 0.22 * ruleP;
    const ruleY = ch / 2 + fpx * 0.56;
    ctx.fillStyle = accent;
    ctx.fillRect(cw / 2 - halfRule, ruleY, halfRule * 2, 3 * scaleFactor);

    if (ov.subtext && ov.subtext.trim()) {
      ctx.globalAlpha = Math.max(0, alpha * subP);
      ctx.font = `500 ${Math.round(fpx * 0.34)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.74)";
      ctx.fillText(ov.subtext, cw / 2, ruleY + fpx * 0.48 + (1 - subP) * 12);
    }
    ctx.restore();
    return null;
  }

  if (ov.kind === "stinger_wipe") {
    const p = Math.min(1, Math.max(0, elapsed / Math.max(0.25, ov.duration)));
    const skew = cw * 0.16;
    const ribbons: Array<[string, number, number]> = [
      [accent, 0.0, 0.42],
      ["rgba(245,248,255,0.95)", 0.1, 0.16],
      ["rgba(12,16,26,0.98)", 0.16, 0.48],
    ];
    ctx.globalAlpha = 1;
    for (const [col, delay, widthFrac] of ribbons) {
      const lp = Math.min(1, Math.max(0, (p - delay) / Math.max(0.1, 1 - delay)));
      const eased = lp < 0.5 ? 4 * lp * lp * lp : 1 - Math.pow(-2 * lp + 2, 3) / 2;
      const rw = cw * widthFrac;
      const headX = -skew + eased * (cw + rw + skew * 2);
      const tailX = headX - rw;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(tailX, 0);
      ctx.lineTo(headX, 0);
      ctx.lineTo(headX - skew, ch);
      ctx.lineTo(tailX - skew, ch);
      ctx.closePath();
      ctx.fill();
    }
    if (ov.text.trim() && p > 0.22 && p < 0.78) {
      const peak = 1 - Math.min(1, Math.abs(p - 0.5) / 0.28);
      ctx.globalAlpha = 1 - Math.pow(1 - peak, 3);
      const fpx = Math.round(Math.max(46, ov.font_size) * scaleFactor);
      ctx.font = `800 ${fpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(ov.text, cw / 2, ch / 2);
    }
    ctx.restore();
    return null;
  }

  if (ov.kind === "chapter_bumper") {
    const fillP = Math.min(1, Math.max(0, elapsed / Math.max(0.3, ov.duration)));
    const bandH = ch * 0.36;
    const bandY = (ch - bandH) / 2;
    const bandW = cw * inP;
    const bandX = (cw - bandW) / 2;
    ctx.fillStyle = "rgba(10,13,22,0.86)";
    ctx.fillRect(bandX, bandY, bandW, bandH);
    ctx.fillStyle = accent;
    ctx.fillRect(bandX, bandY, bandW, 2);
    ctx.fillRect(bandX, bandY + bandH - 2, bandW, 2);

    const rm = cw * 0.18;
    const rw = cw - rm * 2;
    const ry = bandY + bandH - 24 * scaleFactor;
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fillRect(rm, ry, rw, 4 * scaleFactor);
    ctx.fillStyle = accent;
    ctx.fillRect(rm, ry, rw * fillP, 4 * scaleFactor);

    const fpx = Math.round(Math.max(48, ov.font_size * 1.15) * scaleFactor);
    ctx.font = `800 ${fpx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const ty = ch / 2 - (ov.subtext ? fpx * 0.24 : 0) + (1 - inP) * 18;
    ctx.fillText(ov.text.trim() || "NEXT CHAPTER", cw / 2, ty);
    if (ov.subtext && ov.subtext.trim()) {
      ctx.font = `500 ${Math.round(fpx * 0.38)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.74)";
      ctx.fillText(ov.subtext, cw / 2, ty + fpx * 0.72);
    }
    ctx.restore();
    return null;
  }

  if (ov.kind === "route_progress") {
    const travelP =
      1 - Math.pow(1 - Math.min(1, Math.max(0, (elapsed - 0.15) / Math.max(0.3, ov.duration * 0.65))), 3);
    const capW = cw * 0.82;
    const capH = 92 * scaleFactor;
    const rx = (cw - capW) / 2;
    const ry = Math.min(ch - capH - 12, Math.max(12, ov.y * ch - capH / 2));
    hitBox = { id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + capW) / cw, y1: (ry + capH) / ch };

    ctx.fillStyle = "rgba(10,14,24,0.82)";
    ctx.beginPath();
    ctx.roundRect(rx, ry, capW, capH, 14 * scaleFactor);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const rawNodes = ov.text
      .split(/\||·|→|->/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5);
    const nodes = rawNodes.length >= 2 ? rawNodes : ["START", "JOURNEY", "FINALE"];
    const lx = rx + capW * 0.12;
    const rgt = rx + capW * 0.88;
    const lineY = ry + capH * 0.36;
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fillRect(lx, lineY - 2, rgt - lx, 4);
    ctx.fillStyle = accent;
    ctx.fillRect(lx, lineY - 2, (rgt - lx) * travelP, 4);

    const nPx = Math.round(18 * scaleFactor);
    ctx.font = `700 ${nPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    nodes.forEach((lbl, idx) => {
      const frac = idx / Math.max(1, nodes.length - 1);
      const nx = lx + (rgt - lx) * frac;
      const reached = travelP + 0.02 >= frac;
      ctx.fillStyle = reached ? accent : "#5a6680";
      ctx.beginPath();
      ctx.arc(nx, lineY, 7 * scaleFactor, 0, Math.PI * 2);
      ctx.fill();
      if (reached) {
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(nx, lineY, 3.2 * scaleFactor, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = reached ? "#ffffff" : "#9aa7c0";
      ctx.fillText(lbl, nx, lineY + 26 * scaleFactor);
    });
    ctx.restore();
    return hitBox;
  }

  if (ov.kind === "viewfinder") {
    const m = 36 * scaleFactor;
    const arm = 32 * scaleFactor;
    ctx.strokeStyle = "rgba(255,255,255,0.82)";
    ctx.lineWidth = 2.5 * scaleFactor;
    const corners: Array<[number, number, number, number]> = [
      [m, m, 1, 1],
      [cw - m, m, -1, 1],
      [m, ch - m, 1, -1],
      [cw - m, ch - m, -1, -1],
    ];
    for (const [ox, oy, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(ox + sx * arm, oy);
      ctx.lineTo(ox, oy);
      ctx.lineTo(ox, oy + sy * arm);
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255,255,255,0.48)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cw / 2 - 14 * scaleFactor, ch / 2);
    ctx.lineTo(cw / 2 - 4 * scaleFactor, ch / 2);
    ctx.moveTo(cw / 2 + 4 * scaleFactor, ch / 2);
    ctx.lineTo(cw / 2 + 14 * scaleFactor, ch / 2);
    ctx.moveTo(cw / 2, ch / 2 - 14 * scaleFactor);
    ctx.lineTo(cw / 2, ch / 2 - 4 * scaleFactor);
    ctx.moveTo(cw / 2, ch / 2 + 4 * scaleFactor);
    ctx.lineTo(cw / 2, ch / 2 + 14 * scaleFactor);
    ctx.stroke();

    const pulse = 0.68 + 0.32 * Math.sin(timelineTime * 5.0);
    const hPx = Math.round(18 * scaleFactor);
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.fillStyle = "rgba(255,68,92,0.32)";
    ctx.beginPath();
    ctx.arc(m + 20 * scaleFactor, m + 20 * scaleFactor, 11 * scaleFactor, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ff445c";
    ctx.beginPath();
    ctx.arc(m + 20 * scaleFactor, m + 20 * scaleFactor, 6 * scaleFactor, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.font = `700 ${hPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffffff";
    ctx.fillText("REC", m + 34 * scaleFactor, m + 20 * scaleFactor);

    const mins = Math.floor(timelineTime / 60);
    const secs = Math.floor(timelineTime % 60);
    const frms = Math.floor((timelineTime % 1) * 30);
    const tc = `00:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frms).padStart(2, "0")}`;
    ctx.textAlign = "right";
    ctx.fillStyle = accent;
    ctx.fillText(tc, cw - m - 14 * scaleFactor, m + 20 * scaleFactor);

    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(220,232,252,0.82)";
    ctx.fillText(ov.text.trim() || "24MM · F/1.8 · 4K", m + 14 * scaleFactor, ch - m - 16 * scaleFactor);
    ctx.restore();
    return null;
  }

  let visibleText = ov.text;
  if (ov.kind === "stat_counter") {
    const match = ov.text.match(/(\d+(?:\.\d+)?)/);
    if (match && match.index !== undefined) {
      const target = parseFloat(match[1]!);
      const dec = match[1]!.includes(".") ? match[1]!.split(".")[1]!.length : 0;
      const pNum = 1 - Math.pow(1 - Math.min(1, elapsed / 0.9), 3);
      const cur = (target * pNum).toFixed(dec);
      visibleText =
        ov.text.slice(0, match.index) +
        cur +
        ov.text.slice(match.index + match[1]!.length);
    }
  } else if (ov.animation === "typewriter") {
    const rev = Math.min(1, elapsed / Math.min(1.1, ov.duration * 0.42));
    const n = Math.max(1, Math.ceil(ov.text.length * rev));
    const blink = Math.floor(elapsed * 3.2) % 2 === 0;
    visibleText = ov.text.slice(0, n) + (rev < 1 || blink ? "|" : "");
  }

  const animY =
    ov.animation === "slide_up"
      ? ch * 0.03 * (1 - inP)
      : ov.animation === "pop"
      ? ch * 0.015 * Math.cos((Math.min(1, elapsed / 0.3) * Math.PI) / 2)
      : 0;

  const hasSub = Boolean(ov.subtext && ov.subtext.trim());
  let fontPx = Math.round(ov.font_size * scaleFactor);
  let subPx = Math.round(fontPx * 0.46);
  const padX = 24 * scaleFactor;
  const padY = 14 * scaleFactor;
  const stripeW = ov.kind === "lower_third" ? 7 * scaleFactor : 0;
  const stripeGap = ov.kind === "lower_third" ? 16 * scaleFactor : 0;

  ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
  let titleW = ctx.measureText(visibleText).width;
  ctx.font = `600 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
  let subW = hasSub ? ctx.measureText(ov.subtext!).width : 0;
  const maxInnerW = cw * 0.84 - padX * 2 - stripeW - stripeGap;
  const widest = Math.max(titleW, subW);
  if (widest > maxInnerW && widest > 1) {
    const shrink = maxInnerW / widest;
    fontPx = Math.max(14, Math.round(fontPx * shrink));
    subPx = Math.max(11, Math.round(subPx * shrink));
    ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    titleW = ctx.measureText(visibleText).width;
    ctx.font = `600 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    subW = hasSub ? ctx.measureText(ov.subtext!).width : 0;
  }

  const contentW = Math.max(titleW, subW);
  const subH = hasSub ? subPx * 1.8 : 0;
  const calloutLead = ov.kind === "callout" ? 42 * scaleFactor : 0;
  const rw = contentW + padX * 2 + stripeW + stripeGap + calloutLead;
  const rh = fontPx + subH + padY * 2;
  const cx = Math.min(cw - rw / 2 - 14, Math.max(rw / 2 + 14, ov.x * cw));
  const ty = ov.y * ch + animY;
  const rx = cx - rw / 2;
  const ry = ty - fontPx / 2 - padY;
  hitBox = { id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + rw) / cw, y1: (ry + rh) / ch };

  if (ov.kind === "callout") {
    const dotX = rx + 10 * scaleFactor;
    const dotY = ry + rh / 2;
    const pillX = rx + calloutLead;
    const pillW = rw - calloutLead;

    ctx.save();
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.beginPath();
    ctx.arc(dotX, dotY, 7.5 * scaleFactor, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 4 * scaleFactor, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1.4 * scaleFactor;
    ctx.beginPath();
    ctx.moveTo(dotX + 7.5 * scaleFactor, dotY);
    ctx.lineTo(pillX, dotY);
    ctx.stroke();

    ctx.shadowColor = "rgba(0,0,0,0.42)";
    ctx.shadowBlur = 18 * scaleFactor;
    ctx.shadowOffsetY = 5 * scaleFactor;
    ctx.fillStyle = ov.bg_color || "rgba(10,12,18,0.72)";
    ctx.beginPath();
    ctx.roundRect(pillX, ry, pillW, rh, 10 * scaleFactor);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX + 0.5, ry + 0.5, pillW - 1, rh - 1, 10 * scaleFactor);
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.fillText(visibleText, pillX + 16 * scaleFactor, ty);
    if (hasSub) {
      ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
      ctx.fillText(ov.subtext!, pillX + 16 * scaleFactor, ty + fontPx * 0.85);
    }
    ctx.restore();
    return hitBox;
  }

  if (ov.kind === "subtitle") {
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 20 * scaleFactor;
    ctx.shadowOffsetY = 5 * scaleFactor;
    ctx.fillStyle = "rgba(10,12,16,0.68)";
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, Math.min(14 * scaleFactor, rh * 0.3));
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1, Math.min(14 * scaleFactor, rh * 0.3));
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.fillText(visibleText, cx, ry + rh / 2);
    ctx.restore();
    return hitBox;
  }

  if (ov.kind === "title") {
    const scrimR = Math.max(rw * 0.68, rh * 1.45);
    const scrim = ctx.createRadialGradient(cx, ry + rh * 0.5, scrimR * 0.12, cx, ry + rh * 0.5, scrimR);
    scrim.addColorStop(0, "rgba(6, 8, 12, 0.48)");
    scrim.addColorStop(0.65, "rgba(6, 8, 12, 0.18)");
    scrim.addColorStop(1, "rgba(6, 8, 12, 0)");
    ctx.fillStyle = scrim;
    ctx.fillRect(cx - scrimR, ry + rh * 0.5 - scrimR, scrimR * 2, scrimR * 2);

    const ruleP = 1 - Math.pow(1 - Math.min(1, elapsed / 0.42), 3);
    const halfRule = Math.min(contentW * 0.32, 90 * scaleFactor) * ruleP;
    const ruleY = ty + fontPx * 0.54;
    ctx.fillStyle = accent;
    ctx.globalAlpha *= 0.85;
    ctx.fillRect(cx - halfRule, ruleY, halfRule * 2, Math.max(1.5, 2 * scaleFactor));
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = 18 * scaleFactor;
    ctx.shadowOffsetY = 3 * scaleFactor;
    ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif`;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.fillText(visibleText, cx, ty);

    if (hasSub) {
      ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.76)";
      ctx.fillText(ov.subtext!, cx, ty + fontPx * 0.94);
    }
    ctx.restore();
    ctx.restore();
    return hitBox;
  }

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.42)";
  ctx.shadowBlur = 20 * scaleFactor;
  ctx.shadowOffsetY = 6 * scaleFactor;
  ctx.fillStyle = ov.bg_color || "rgba(10,12,18,0.68)";
  ctx.beginPath();
  ctx.roundRect(rx, ry, rw, rh, 11 * scaleFactor);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1, 11 * scaleFactor);
  ctx.stroke();

  ctx.textBaseline = "middle";
  if (ov.kind === "lower_third") {
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(
      rx + 4 * scaleFactor,
      ry + 8 * scaleFactor,
      Math.max(3, 3.5 * scaleFactor),
      Math.max(8, (rh - 16 * scaleFactor) * Math.min(1, elapsed / 0.28)),
      2
    );
    ctx.fill();

    const textLeft = rx + stripeW + stripeGap;
    ctx.textAlign = "left";
    ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.fillText(visibleText, textLeft, ty);

    if (hasSub) {
      ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
      ctx.fillText(ov.subtext!, textLeft, ty + fontPx * 0.85);
    }
  } else {
    if (ov.kind === "stat_counter") {
      const ruleP = 1 - Math.pow(1 - Math.min(1, elapsed / 0.4), 3);
      const halfRule = contentW * 0.36 * ruleP;
      const ruleY = ty + fontPx * 0.56;
      ctx.fillStyle = accent;
      ctx.fillRect(cx - halfRule, ruleY, halfRule * 2, Math.max(2, 2 * scaleFactor));
    }

    ctx.textAlign = "center";
    ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.fillText(visibleText, cx, ty);

    if (hasSub) {
      ctx.font = `500 ${subPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.74)";
      ctx.fillText(ov.subtext!, cx, ty + fontPx * 0.92);
    }
  }
  ctx.restore();
  return hitBox;
}
