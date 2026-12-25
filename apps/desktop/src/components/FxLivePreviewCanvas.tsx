import { useEffect, useRef } from "react";
import type { MediaAsset, OverlayClip } from "@video-editor/shared";
import { mapSnapshotUrl, mediaUrl } from "../api/studioApi";
import {
  extractGeoMapRequests,
  runCustomCanvasOverlay,
} from "../scene3d/customCanvasRunner";

interface FxLivePreviewCanvasProps {
  overlay: OverlayClip;
  assets: MediaAsset[];
  backdropThumbPath?: string | null;
  accentColor?: string;
}

const PREVIEW_W = 480;
const PREVIEW_H = 270;

function drawBuiltinOverlayPreview(
  ctx: CanvasRenderingContext2D,
  ov: OverlayClip,
  cw: number,
  ch: number,
  elapsed: number
) {
  const dur = Math.max(0.5, ov.duration);
  const s = cw / 1280;
  const inP = Math.min(1, elapsed / Math.min(0.45, dur * 0.35));
  const easeOut = 1 - Math.pow(1 - inP, 3);
  const accent = ov.accent_color || "#6ea8fe";
  const color = ov.color || "#ffffff";
  const text = ov.text || ov.kind.replace(/_/g, " ");
  const sub = ov.subtext || "";

  ctx.save();
  ctx.globalAlpha = Math.max(0.1, Math.min(1, inP * 1.15));

  if (ov.kind === "kinetic_intro") {
    const ringP = 1 - Math.pow(1 - Math.min(1, elapsed / 0.95), 3);
    const rGrad = ctx.createRadialGradient(cw / 2, ch / 2, ch * 0.08, cw / 2, ch / 2, cw * 0.65);
    rGrad.addColorStop(0, "rgba(8,11,18,0.62)");
    rGrad.addColorStop(1, "rgba(6,8,14,0.88)");
    ctx.fillStyle = rGrad;
    ctx.fillRect(0, 0, cw, ch);

    const baseR = ch * 0.24 * (0.45 + 0.7 * ringP);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5 * s;
    ctx.beginPath();
    ctx.arc(cw / 2, ch / 2, baseR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.38)";
    ctx.setLineDash([18 * s, 12 * s]);
    ctx.lineWidth = 1.8 * s;
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate(elapsed * 0.7);
    ctx.beginPath();
    ctx.arc(0, 0, baseR * 1.38, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const fs = Math.round((ov.font_size || 68) * s);
    ctx.font = `800 ${fs}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cw / 2, ch / 2 - (sub ? 14 * s : 0));
    if (sub) {
      ctx.font = `600 ${Math.round(22 * s)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = accent;
      ctx.fillText(sub, cw / 2, ch / 2 + fs * 0.65);
    }
    ctx.restore();
    return;
  }

  if (ov.kind === "stinger_wipe") {
    const p = Math.min(1, elapsed / dur);
    const sweepX = (p * 1.5 - 0.25) * cw;
    ctx.save();
    ctx.translate(sweepX, 0);
    ctx.transform(1, 0, -0.28, 1, 0, 0);
    ctx.fillStyle = accent;
    ctx.fillRect(-cw * 0.22, 0, cw * 0.44, ch);
    ctx.fillStyle = "#ffffff";
    ctx.globalAlpha = 0.85;
    ctx.fillRect(-cw * 0.04, 0, cw * 0.08, ch);
    ctx.restore();
    if (text) {
      ctx.font = `800 ${Math.round(52 * s)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, cw / 2, ch / 2);
    }
    ctx.restore();
    return;
  }

  if (ov.kind === "viewfinder") {
    const pad = 34 * s;
    const arm = 36 * s;
    ctx.strokeStyle = "rgba(255,255,255,0.82)";
    ctx.lineWidth = 2.4 * s;
    const pts: Array<[number, number, number, number]> = [
      [pad, pad, 1, 1],
      [cw - pad, pad, -1, 1],
      [pad, ch - pad, 1, -1],
      [cw - pad, ch - pad, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of pts) {
      ctx.beginPath();
      ctx.moveTo(cx, cy + dy * arm);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + dx * arm, cy);
      ctx.stroke();
    }
    const pulse = Math.sin(elapsed * 6) > -0.2;
    if (pulse) {
      ctx.fillStyle = "#ff3b5c";
      ctx.beginPath();
      ctx.arc(pad + 26 * s, pad + 26 * s, 9 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.font = `700 ${Math.round(24 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text || "REC 4K 24FPS", pad + 44 * s, pad + 26 * s);
    ctx.restore();
    return;
  }

  if (ov.kind === "route_progress") {
    const stops = (text || "START · MID · END")
      .split(/[·•→>|]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const list = stops.length >= 2 ? stops : ["START", "FINISH"];
    const barW = cw * 0.76;
    const barH = 74 * s;
    const bx = (cw - barW) / 2;
    const by = ch * 0.72 - barH / 2;
    ctx.fillStyle = "rgba(10,14,22,0.86)";
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = 1.5 * s;
    ctx.beginPath();
    ctx.roundRect(bx, by, barW, barH, 14 * s);
    ctx.fill();
    ctx.stroke();

    const lineX0 = bx + 48 * s;
    const lineX1 = bx + barW - 48 * s;
    const lineY = by + barH * 0.42;
    const prog = Math.min(1, elapsed / Math.max(0.8, dur * 0.75));
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 4 * s;
    ctx.beginPath();
    ctx.moveTo(lineX0, lineY);
    ctx.lineTo(lineX1, lineY);
    ctx.stroke();

    ctx.strokeStyle = accent;
    ctx.beginPath();
    ctx.moveTo(lineX0, lineY);
    ctx.lineTo(lineX0 + (lineX1 - lineX0) * prog, lineY);
    ctx.stroke();

    ctx.font = `700 ${Math.round(18 * s)}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    list.forEach((lbl, idx) => {
      const f = list.length === 1 ? 0.5 : idx / (list.length - 1);
      const nx = lineX0 + (lineX1 - lineX0) * f;
      ctx.fillStyle = f <= prog + 0.02 ? accent : "rgba(255,255,255,0.4)";
      ctx.beginPath();
      ctx.arc(nx, lineY, 7 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(lbl, nx, lineY + 13 * s);
    });
    ctx.restore();
    return;
  }

  if (ov.kind === "stat_counter") {
    const px = ov.x * cw;
    const py = ov.y * ch;
    const fs = Math.round((ov.font_size || 52) * s);
    ctx.font = `800 ${fs}px -apple-system, BlinkMacSystemFont, sans-serif`;
    const tw = ctx.measureText(text).width;
    const boxW = Math.min(cw * 0.88, tw + 56 * s);
    const boxH = fs + (sub ? 54 * s : 34 * s);
    ctx.fillStyle = "rgba(10,14,22,0.84)";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.roundRect(px - boxW / 2, py - boxH / 2, boxW, boxH, 12 * s);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, px, py - (sub ? 12 * s : 0));
    if (sub) {
      ctx.font = `600 ${Math.round(20 * s)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = accent;
      ctx.fillText(sub, px, py + fs * 0.48);
    }
    ctx.restore();
    return;
  }

  if (ov.kind === "spotlight") {
    const bw = (ov.box_width ?? 0.36) * cw;
    const bh = (ov.box_height ?? 0.34) * ch;
    const bx = ov.x * cw - bw / 2;
    const by = ov.y * ch - bh / 2;
    ctx.fillStyle = "rgba(4,6,12,0.48)";
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.roundRect(bx, by, bw, bh, 12 * s);
    ctx.fill("evenodd");
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4 * s;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 12 * s);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Title, Lower-Third, Chapter Bumper, Callout, Subtitle
  const px = ov.x * cw;
  const py = ov.y * ch + (1 - easeOut) * 18 * s;
  const fs = Math.round(Math.min(72, Math.max(24, ov.font_size || 46)) * s);
  ctx.font = `700 ${fs}px -apple-system, BlinkMacSystemFont, sans-serif`;
  const tw = ctx.measureText(text).width;
  const boxW = Math.min(cw * 0.9, tw + 46 * s);
  const boxH = fs + (sub ? 44 * s : 26 * s);

  if (ov.kind === "chapter_bumper") {
    ctx.fillStyle = "rgba(8,11,18,0.86)";
    ctx.fillRect(0, 0, cw, ch);
  } else {
    ctx.fillStyle = ov.bg_color && ov.bg_color !== "transparent" ? ov.bg_color : "rgba(10,12,18,0.72)";
    ctx.beginPath();
    ctx.roundRect(px - boxW / 2, py - boxH / 2, boxW, boxH, 10 * s);
    ctx.fill();
  }

  if (ov.kind === "lower_third") {
    ctx.fillStyle = accent;
    ctx.fillRect(px - boxW / 2, py - boxH / 2 + 4 * s, 5 * s, boxH - 8 * s);
  }

  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, px, py - (sub ? 10 * s : 0), cw * 0.86);
  if (sub) {
    ctx.font = `500 ${Math.round(20 * s)}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = accent;
    ctx.fillText(sub, px, py + fs * 0.45, cw * 0.86);
  }
  ctx.restore();
}

export function FxLivePreviewCanvas({
  overlay,
  assets,
  backdropThumbPath,
  accentColor = "#6ea8fe",
}: FxLivePreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cancelled = false;
    const imgMap = new Map<string, HTMLImageElement>();

    // Load underlying V1 frame thumbnail (subtly darkened) so transparent overlays preview in real context
    let backdropImg: HTMLImageElement | null = null;
    if (backdropThumbPath) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = mediaUrl(backdropThumbPath);
      backdropImg = img;
    }

    // Preload any assets or real geo maps referenced by custom_canvas render_code
    if (overlay.kind === "custom_canvas" && overlay.render_code) {
      for (const a of assets) {
        if (a.kind !== "photo" && a.kind !== "video") continue;
        if (!overlay.render_code.includes(a.id)) continue;
        const tp = a.kind === "video" ? a.thumb_path : a.proxy_path || a.thumb_path || a.path;
        if (!tp) continue;
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = mediaUrl(tp);
        imgMap.set(a.id, img);
      }
      for (const req of extractGeoMapRequests(overlay.render_code)) {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = mapSnapshotUrl(req.lat, req.lon, req.zoom, req.style);
        imgMap.set(req.key, img);
      }
    }

    const dur = Math.max(0.6, overlay.duration || 3);
    const loopDur = Math.min(dur, 4.5);
    // Start immediately near the hero peak (~35% into effect) so hover frame 1 is instantly recognizable
    const startOffset = loopDur * 0.35;
    const startedAt = performance.now();
    let rafId = 0;

    const renderFrame = (now: number) => {
      if (cancelled) return;
      const elapsedWall = (now - startedAt) / 1000;
      const localT = (startOffset + elapsedWall) % loopDur;

      ctx.save();
      ctx.clearRect(0, 0, PREVIEW_W, PREVIEW_H);

      // Subtle dark studio backdrop (or real dimmed underlying V1 shot)
      if (backdropImg && backdropImg.complete && backdropImg.naturalWidth > 0) {
        const iw = backdropImg.naturalWidth;
        const ih = backdropImg.naturalHeight;
        const sc = Math.max(PREVIEW_W / iw, PREVIEW_H / ih);
        const dw = iw * sc;
        const dh = ih * sc;
        ctx.drawImage(backdropImg, (PREVIEW_W - dw) / 2, (PREVIEW_H - dh) / 2, dw, dh);
        ctx.fillStyle = "rgba(8, 10, 16, 0.42)";
        ctx.fillRect(0, 0, PREVIEW_W, PREVIEW_H);
      } else {
        const bg = ctx.createRadialGradient(
          PREVIEW_W * 0.5,
          PREVIEW_H * 0.45,
          12,
          PREVIEW_W * 0.5,
          PREVIEW_H * 0.5,
          PREVIEW_W * 0.65
        );
        bg.addColorStop(0, "#151926");
        bg.addColorStop(1, "#090b11");
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, PREVIEW_W, PREVIEW_H);
      }

      if (overlay.kind === "custom_canvas" && overlay.render_code) {
        runCustomCanvasOverlay(ctx, overlay, PREVIEW_W, PREVIEW_H, localT, imgMap);
      } else {
        drawBuiltinOverlayPreview(ctx, overlay, PREVIEW_W, PREVIEW_H, localT);
      }

      // Subtle animated progress hairline along bottom edge
      const prog = Math.min(1, localT / Math.max(0.1, loopDur));
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.fillRect(0, PREVIEW_H - 3, PREVIEW_W, 3);
      ctx.fillStyle = accentColor;
      ctx.fillRect(0, PREVIEW_H - 3, PREVIEW_W * prog, 3);

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [overlay, assets, backdropThumbPath, accentColor]);

  return (
    <canvas
      ref={canvasRef}
      width={PREVIEW_W}
      height={PREVIEW_H}
      className="fx-live-preview-canvas"
      data-testid="fx-live-preview-canvas"
    />
  );
}
