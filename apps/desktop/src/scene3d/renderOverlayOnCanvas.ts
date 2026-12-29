import { evaluatePrivacyBoxAtTime, type OverlayClip } from "@video-editor/shared";
import { runCustomCanvasOverlay } from "./customCanvasRunner";
import {
  solveCubicBezier,
  solveSpring,
  wrapCjkLatinLines,
} from "./motionPhysicsToolkit";

const GOOGLE_SANS =
  '"Google Sans Flex Variable", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
const MONO_FONT =
  '"Google Sans Code Variable", "SF Mono", "JetBrains Mono", ui-monospace, Menlo, Monaco, Consolas, monospace';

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
    if (/fx\.(paperBg|auroraBg|ambientField)\s*\(/.test(ov.render_code)) return 0;
  }
  return 1;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/** Snappy Apple/Editorial quintic-feel ease-out curve. */
function easeEditorial(u: number): number {
  return solveCubicBezier(clamp01(u), 0.16, 1, 0.3, 1);
}

/** Snappy symmetric S-curve for full-frame wipes & curtains. */
function easeCurtain(u: number): number {
  return solveCubicBezier(clamp01(u), 0.76, 0, 0.24, 1);
}

/**
 * Draws a crisp, state-isolated elevated card with 2-pass layered ambient + contact shadow,
 * hairline outer border, and subtle top-edge specular sheen (zero shadow leak).
 */
function drawElevatedCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  bg: string,
  s: number,
  opts?: { borderColor?: string; topHighlight?: boolean }
) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));

  // Pass 1 & 2: broad soft ambient shadow + crisp close contact shadow.
  // Clip both shadow passes strictly to the exterior of (x, y, w, h, r) via evenodd
  // so translucent `bg` fills are never double-painted (no 2× alpha compounding).
  const shadowLayers = [
    { color: "rgba(0, 0, 0, 0.34)", blur: 28 * s, dy: 10 * s },
    { color: "rgba(0, 0, 0, 0.22)", blur: 6 * s, dy: 2 * s },
  ];
  for (const layer of shadowLayers) {
    ctx.save();
    try {
      const padClip = Math.ceil(layer.blur * 2 + Math.abs(layer.dy) + Math.max(16, 16 * s));
      const clipLeft = Math.min(0, x - padClip);
      const clipTop = Math.min(0, y - padClip);
      const clipRight = Math.max(ctx.canvas?.width ?? 0, x + w + padClip);
      const clipBottom = Math.max(ctx.canvas?.height ?? 0, y + h + padClip);
      ctx.beginPath();
      ctx.rect(clipLeft, clipTop, clipRight - clipLeft, clipBottom - clipTop);
      ctx.roundRect(x, y, w, h, r);
      ctx.clip("evenodd");

      ctx.shadowColor = layer.color;
      ctx.shadowBlur = layer.blur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = layer.dy;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    } finally {
      ctx.restore();
    }
  }

  // Pass 3: single unclipped interior fill with zero shadow
  ctx.save();
  try {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  } finally {
    ctx.restore();
  }

  // Subtle top specular highlight
  if (opts?.topHighlight !== false && w > 18 * s) {
    ctx.save();
    try {
      ctx.beginPath();
      ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, Math.max(0, r - 0.5));
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(x + r * 0.6, y + 1);
      ctx.lineTo(x + w - r * 0.6, y + 1);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = Math.max(1, 1.1 * s);
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }

  // Crisp outer hairline border
  ctx.save();
  try {
    ctx.strokeStyle = opts?.borderColor ?? "rgba(255, 255, 255, 0.13)";
    ctx.lineWidth = Math.max(1, 1.0 * s);
    ctx.beginPath();
    ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, Math.max(0, r - 0.5));
    ctx.stroke();
  } finally {
    ctx.restore();
  }
}

/**
 * Masked editorial baseline clip-reveal: text rises cleanly out of an invisible horizontal mask
 * on entry and tucks smoothly on exit instead of flatly fading in like a slide deck.
 */
function drawMaskedLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  drawX: number,
  centerY: number,
  clipLeft: number,
  clipWidth: number,
  fontPx: number,
  enterP: number,
  exitP: number,
  opts?: { riseScale?: number; shadow?: boolean }
) {
  const combined = clamp01(enterP) * clamp01(exitP);
  if (combined <= 0.002 || !text) return;
  const riseAmt = fontPx * (opts?.riseScale ?? 0.85);
  const enterOffset = (1 - clamp01(enterP)) * riseAmt;
  const exitOffset = (1 - clamp01(exitP)) * (riseAmt * 0.45);
  const maskH = fontPx * 1.42;

  ctx.save();
  try {
    ctx.beginPath();
    ctx.rect(clipLeft, centerY - maskH * 0.52, clipWidth, maskH);
    ctx.clip();
    ctx.globalAlpha *= Math.min(1, clamp01(enterP) * 1.35) * clamp01(exitP);
    if (opts?.shadow) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = Math.max(8, fontPx * 0.28);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(2, fontPx * 0.06);
    }
    ctx.fillText(text, drawX, centerY + enterOffset + exitOffset);
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  } finally {
    ctx.restore();
  }
}

let privacyScratchCanvas: HTMLCanvasElement | null = null;

function getPrivacyScratchCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return null;
  }
  if (!privacyScratchCanvas) {
    privacyScratchCanvas = document.createElement("canvas");
  }
  if (privacyScratchCanvas.width !== w) privacyScratchCanvas.width = w;
  if (privacyScratchCanvas.height !== h) privacyScratchCanvas.height = h;
  return privacyScratchCanvas;
}

function isDrawableCanvasSource(canvas: unknown): canvas is HTMLCanvasElement {
  if (!canvas || typeof canvas !== "object") return false;
  if (typeof HTMLCanvasElement !== "undefined" && canvas instanceof HTMLCanvasElement) {
    return canvas.width > 0 && canvas.height > 0;
  }
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    return canvas.width > 0 && canvas.height > 0;
  }
  return false;
}

function resolveOpaquePrivacyColor(bgColor: string | null | undefined): string {
  const raw = typeof bgColor === "string" ? bgColor.trim() : "";
  if (!raw || raw.toLowerCase() === "transparent") return "#0b0e14";
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return raw;
  const rgbaMatch = raw.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9]*\.?[0-9]+))?\s*\)$/i
  );
  if (rgbaMatch) {
    const alpha = rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]);
    if (Number.isFinite(alpha) && alpha >= 0.85) return raw;
  }
  return "#0b0e14";
}

export interface RenderOverlayOptions {
  /** When true (preview selection only), draws a subtle dashed guide + corner pill for privacy_blur. */
  selected?: boolean;
}

/**
 * Single source of truth for rendering ANY OpenVideo overlay (custom_canvas OR built-in
 * title / subtitle / lower_third / spotlight / privacy_blur / stinger_wipe / kinetic_intro /
 * chapter_bumper / route_progress / viewfinder / callout / stat_counter) onto a Canvas2D context.
 * Shared identically by PreviewCanvas (60fps live preview) and SceneRenderHarness (export).
 */
export function renderOverlayOnCanvas(
  ctx: CanvasRenderingContext2D,
  ov: OverlayClip,
  cw: number,
  ch: number,
  elapsed: number,
  timelineTime: number,
  assetImgMap?: Map<string, HTMLImageElement>,
  opts?: RenderOverlayOptions
): RenderedOverlayHitBox | null {
  if (!Number.isFinite(cw) || !Number.isFinite(ch) || cw <= 0 || ch <= 0) {
    return null;
  }
  const safeElapsed = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
  const safeDur = Math.max(0.2, Number.isFinite(ov.duration) && ov.duration > 0 ? ov.duration : 3);
  const remain = Math.max(0, safeDur - safeElapsed);
  const inP = easeEditorial(safeElapsed / 0.42);
  const outP = easeEditorial(remain / 0.26);
  const scaleFactor = Math.min(cw, ch) / 720;
  const accent = ov.accent_color || "#6c8cff";
  const hasCustomAccent = Boolean(
    ov.accent_color && ov.accent_color.toLowerCase() !== "#6c8cff"
  );
  const safeText = typeof ov.text === "string" ? ov.text : ov.text == null ? "" : String(ov.text);
  const rawSub =
    typeof ov.subtext === "string" && ov.subtext.trim()
      ? ov.subtext
      : typeof (ov as unknown as Record<string, unknown>).subtitle === "string"
        ? String((ov as unknown as Record<string, unknown>).subtitle)
        : "";
  const safeSub = rawSub.trim();
  const hasSub = safeSub.length > 0;
  let hitBox: RenderedOverlayHitBox | null = null;

  ctx.save();

  if (ov.kind === "custom_canvas" && Boolean(ov.render_code || ov.template_id)) {
    try {
      ctx.globalAlpha = Math.min(1, inP * outP);
      runCustomCanvasOverlay(ctx, ov, cw, ch, safeElapsed, assetImgMap);
    } finally {
      ctx.restore();
    }
    return null;
  }

  // ── PRIVACY BLUR (Real-time editable & motion-tracked redaction) ───────────
  if (ov.kind === "privacy_blur") {
    try {
      const box = evaluatePrivacyBoxAtTime(ov, safeElapsed);
      const rawW = box.box_width * cw;
      const rawH = box.box_height * ch;
      const x0 = Math.max(0, Math.min(cw, Math.round(box.x * cw - rawW / 2)));
      const y0 = Math.max(0, Math.min(ch, Math.round(box.y * ch - rawH / 2)));
      const x1 = Math.max(0, Math.min(cw, Math.round(box.x * cw + rawW / 2)));
      const y1 = Math.max(0, Math.min(ch, Math.round(box.y * ch + rawH / 2)));
      const rx = x0;
      const ry = y0;
      const rw = x1 - x0;
      const rh = y1 - y0;

      if (rw < 2 || rh < 2) {
        return null;
      }

      hitBox = {
        id: ov.id,
        x0: rx / cw,
        y0: ry / ch,
        x1: (rx + rw) / cw,
        y1: (ry + rh) / ch,
      };

      const style =
        ov.privacy_style === "gaussian" || ov.privacy_style === "solid"
          ? ov.privacy_style
          : "pixelate";
      const strength =
        typeof ov.blur_strength === "number" && Number.isFinite(ov.blur_strength)
          ? Math.max(0.1, Math.min(1, ov.blur_strength))
          : 0.65;
      const normStrength = (strength - 0.1) / 0.9; // 0..1
      const cornerR = Math.min(8 * scaleFactor, rw / 4, rh / 4);

      ctx.save();
      try {
        if (style === "solid") {
          ctx.fillStyle = resolveOpaquePrivacyColor(ov.bg_color);
          ctx.beginPath();
          ctx.roundRect(rx, ry, rw, rh, cornerR);
          ctx.fill();
        } else if (style === "gaussian") {
          const radiusPx = Math.max(
            4,
            Math.round((6 + normStrength * 22) * Math.max(0.5, scaleFactor))
          );
          ctx.beginPath();
          ctx.roundRect(rx, ry, rw, rh, cornerR);
          ctx.clip();

          let drewRealBlur = false;
          if (isDrawableCanvasSource(ctx.canvas) && typeof ctx.drawImage === "function") {
            const prevFilter = typeof ctx.filter === "string" ? ctx.filter : "none";
            try {
              ctx.filter = `blur(${radiusPx}px)`;
              ctx.drawImage(ctx.canvas, rx, ry, rw, rh, rx, ry, rw, rh);
              drewRealBlur = true;
            } catch {
              drewRealBlur = false;
            } finally {
              ctx.filter = prevFilter;
            }
          }

          if (!drewRealBlur) {
            // Graceful frosted-glass fallback for headless / mock 2D contexts
            const frostAlpha = (0.72 + normStrength * 0.2).toFixed(3);
            ctx.fillStyle = `rgba(18, 22, 32, ${frostAlpha})`;
            ctx.fillRect(rx, ry, rw, rh);
            ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
            ctx.fillRect(rx, ry, rw, Math.max(1, Math.round(rh * 0.18)));
          }
        } else {
          // Default: "pixelate"
          const blockSize = Math.max(
            4,
            Math.round((6 + normStrength * 18) * Math.max(0.5, scaleFactor))
          );
          const tinyW = Math.max(1, Math.round(rw / blockSize));
          const tinyH = Math.max(1, Math.round(rh / blockSize));
          ctx.beginPath();
          ctx.roundRect(rx, ry, rw, rh, cornerR);
          ctx.clip();

          let drewRealPixelate = false;
          if (isDrawableCanvasSource(ctx.canvas) && typeof ctx.drawImage === "function") {
            const scratch = getPrivacyScratchCanvas(tinyW, tinyH);
            const sctx = scratch?.getContext("2d") ?? null;
            if (scratch && sctx) {
              try {
                sctx.imageSmoothingEnabled = true;
                sctx.clearRect(0, 0, tinyW, tinyH);
                sctx.drawImage(ctx.canvas, rx, ry, rw, rh, 0, 0, tinyW, tinyH);
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(scratch, 0, 0, tinyW, tinyH, rx, ry, rw, rh);
                drewRealPixelate = true;
              } catch {
                drewRealPixelate = false;
              }
            }
          }

          if (!drewRealPixelate) {
            // Deterministic mosaic grid fallback for unit-test / headless mock contexts
            const cols = Math.min(24, Math.max(2, Math.ceil(rw / blockSize)));
            const rows = Math.min(24, Math.max(2, Math.ceil(rh / blockSize)));
            const cellW = rw / cols;
            const cellH = rh / rows;
            const shades = [
              "rgba(18, 22, 32, 0.90)",
              "rgba(31, 38, 52, 0.88)",
              "rgba(24, 30, 42, 0.90)",
              "rgba(42, 50, 66, 0.86)",
            ];
            for (let row = 0; row < rows; row++) {
              for (let col = 0; col < cols; col++) {
                const shadeIdx = (row * 3 + col * 5) % shades.length;
                ctx.fillStyle = shades[shadeIdx]!;
                ctx.fillRect(
                  rx + col * cellW,
                  ry + row * cellH,
                  Math.ceil(cellW),
                  Math.ceil(cellH)
                );
              }
            }
          }
        }
      } finally {
        ctx.restore();
      }

      // Selection-only editing chrome (dashed guide + compact corner label pill)
      if (opts?.selected === true) {
        ctx.save();
        try {
          ctx.setLineDash([Math.max(4, 6 * scaleFactor), Math.max(3, 4 * scaleFactor)]);
          ctx.strokeStyle = accent;
          ctx.lineWidth = Math.max(1.5, 2 * scaleFactor);
          ctx.beginPath();
          ctx.roundRect(rx + 0.5, ry + 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1), cornerR);
          ctx.stroke();
          ctx.setLineDash([]);

          const pillLabel = safeText.trim() || "Privacy";
          const pillFontPx = Math.max(10, Math.round(12 * scaleFactor));
          ctx.font = `600 ${pillFontPx}px ${GOOGLE_SANS}`;
          const maxPillTextW = Math.max(40, cw * 0.35);
          const rawLabelW = ctx.measureText(pillLabel).width;
          const displayLabel =
            rawLabelW > maxPillTextW ? `${pillLabel.slice(0, 18).trimEnd()}…` : pillLabel;
          const textW = Math.min(maxPillTextW, ctx.measureText(displayLabel).width);
          const padX = Math.max(6, Math.round(8 * scaleFactor));
          const pillW = Math.min(cw - 8, textW + padX * 2);
          const pillH = Math.max(18, Math.round(pillFontPx + 8 * scaleFactor));
          const pillX = Math.max(4, Math.min(cw - pillW - 4, rx));
          const pillY =
            ry >= pillH + 6
              ? ry - pillH - 4
              : Math.max(4, Math.min(ch - pillH - 4, ry + 4));

          ctx.fillStyle = "rgba(11, 14, 20, 0.88)";
          ctx.beginPath();
          ctx.roundRect(pillX, pillY, pillW, pillH, Math.min(6 * scaleFactor, pillH / 2));
          ctx.fill();
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = "#f8fafc";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(displayLabel, pillX + padX, pillY + pillH / 2);
        } finally {
          ctx.restore();
        }
      }

      return hitBox;
    } finally {
      ctx.restore();
    }
  }

  // ── SPOTLIGHT ──────────────────────────────────────────────────────────────
  if (ov.kind === "spotlight") {
    const spotSpring = solveSpring(elapsed, { duration: 0.45, bounce: 0.18, from: 0.92, to: 1 });
    const bw = (ov.box_width ?? 0.3) * cw * spotSpring;
    const bh = (ov.box_height ?? 0.24) * ch * spotSpring;
    const bx = ov.x * cw - bw / 2;
    const by = ov.y * ch - bh / 2;
    hitBox = { id: ov.id, x0: bx / cw, y0: by / ch, x1: (bx + bw) / cw, y1: (by + bh) / ch };

    ctx.globalAlpha = Math.min(1, inP * outP);
    ctx.fillStyle = "rgba(4, 6, 12, 0.42)";
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.roundRect(bx, by, bw, bh, 14 * scaleFactor);
    ctx.fill("evenodd");

    ctx.strokeStyle = accent;
    ctx.lineWidth = 3 * scaleFactor;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 14 * scaleFactor);
    ctx.stroke();

    if (safeText.trim()) {
      const lpx = Math.round(24 * scaleFactor);
      ctx.font = `700 ${lpx}px ${GOOGLE_SANS}`;
      const tw = ctx.measureText(safeText).width;
      const pw = tw + 28 * scaleFactor;
      const ph = lpx + 18 * scaleFactor;
      const px = Math.min(cw - pw - 12, Math.max(12, ov.x * cw - pw / 2));
      const py = by > ph + 16 ? by - ph - 12 * scaleFactor : Math.min(ch - ph - 12, by + bh + 12 * scaleFactor);
      drawElevatedCard(ctx, px, py, pw, ph, 10 * scaleFactor, accent, scaleFactor, {
        borderColor: "rgba(255,255,255,0.22)",
      });
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(safeText, px + pw / 2, py + ph / 2);
    }
    ctx.restore();
    return hitBox;
  }

  // ── KINETIC INTRO (Modern editorial display reveal — zero sci-fi HUD clichés) ──
  if (ov.kind === "kinetic_intro") {
    const bgAlpha = clamp01(elapsed / 0.32) * clamp01(remain / 0.28);
    const scaleSettle = solveSpring(elapsed, { duration: 0.65, bounce: 0.14, from: 0.94, to: 1 });
    const veil = ctx.createRadialGradient(cw / 2, ch / 2, ch * 0.05, cw / 2, ch / 2, cw * 0.72);
    veil.addColorStop(0, `rgba(9, 11, 16, ${(0.56 * bgAlpha).toFixed(3)})`);
    veil.addColorStop(1, `rgba(6, 8, 13, ${(0.84 * bgAlpha).toFixed(3)})`);
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, cw, ch);

    const label = safeText.trim() || "INTRO";
    const fpx = Math.round(Math.max(46, ov.font_size * 1.28) * scaleFactor);
    ctx.font = `800 ${fpx}px ${GOOGLE_SANS}`;
    const maxW = cw * 0.78;
    const lines = wrapCjkLatinLines(label, maxW, (s) => ctx.measureText(s).width, 3);
    const lineH = fpx * 1.18;
    const subPx = Math.round(fpx * 0.34);
    const totalBlockH = lines.length * lineH + (hasSub ? subPx * 2.2 : 0);
    const startY = ch / 2 - totalBlockH / 2 + lineH / 2;

    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.scale(scaleSettle, scaleSettle);
    ctx.translate(-cw / 2, -ch / 2);

    // Subtle expanding hairline accent above title when subtext or custom accent is present
    const ruleP = easeEditorial((elapsed - 0.06) / 0.42) * outP;
    if (ruleP > 0.01) {
      const ruleW = Math.min(cw * 0.14, 140 * scaleFactor) * ruleP;
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.85 * bgAlpha;
      ctx.fillRect(cw / 2 - ruleW / 2, startY - lineH * 0.78, ruleW, Math.max(2, 2.5 * scaleFactor));
    }

    ctx.globalAlpha = 1;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < lines.length; i++) {
      const lp = easeEditorial((elapsed - 0.04 - i * 0.075) / 0.42);
      const ly = startY + i * lineH;
      drawMaskedLine(ctx, lines[i]!, cw / 2, ly, cw * 0.08, cw * 0.84, fpx, lp, outP, {
        riseScale: 0.92,
        shadow: true,
      });
    }

    if (hasSub) {
      const subEnter = easeEditorial((elapsed - 0.16 - lines.length * 0.05) / 0.38);
      ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.76)";
      const subY = startY + lines.length * lineH + subPx * 0.45;
      drawMaskedLine(ctx, safeSub, cw / 2, subY, cw * 0.1, cw * 0.8, subPx, subEnter, outP, {
        riseScale: 0.75,
        shadow: true,
      });
    }
    ctx.restore();
    ctx.restore();
    return null;
  }

  // ── STINGER WIPE (Crisp expo-eased geometric curtain wipe with leading sheen) ──
  if (ov.kind === "stinger_wipe") {
    const p = clamp01(elapsed / Math.max(0.24, safeDur));
    const skew = cw * 0.09;
    const layers: Array<{ color: string; delay: number; span: number; width: number }> = [
      { color: accent, delay: 0.0, span: 0.82, width: 0.24 },
      { color: "#0b0d14", delay: 0.07, span: 0.86, width: 1.12 },
      { color: "rgba(255, 255, 255, 0.14)", delay: 0.11, span: 0.82, width: 0.035 },
    ];
    for (const layer of layers) {
      const lp = clamp01((p - layer.delay) / layer.span);
      if (lp <= 0 || lp >= 1) continue;
      const eased = easeCurtain(lp);
      const rw = cw * layer.width;
      const headX = -skew + eased * (cw + rw + skew * 2);
      const tailX = headX - rw;
      ctx.fillStyle = layer.color;
      ctx.beginPath();
      ctx.moveTo(tailX, 0);
      ctx.lineTo(headX, 0);
      ctx.lineTo(headX - skew, ch);
      ctx.lineTo(tailX - skew, ch);
      ctx.closePath();
      ctx.fill();
    }
    if (safeText.trim() && p > 0.2 && p < 0.8) {
      const midIn = easeEditorial((p - 0.2) / 0.22);
      const midOut = easeEditorial((0.8 - p) / 0.22);
      const fpx = Math.round(Math.max(48, ov.font_size * 1.1) * scaleFactor);
      ctx.font = `800 ${fpx}px ${GOOGLE_SANS}`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      drawMaskedLine(ctx, safeText, cw / 2, ch / 2, cw * 0.1, cw * 0.8, fpx, midIn, midOut, {
        riseScale: 0.7,
      });
    }
    ctx.restore();
    return null;
  }

  // ── CHAPTER BUMPER (Minimalist editorial chapter card — zero neon PowerPoint strips) ──
  if (ov.kind === "chapter_bumper") {
    const veilAlpha = clamp01(elapsed / 0.28) * clamp01(remain / 0.26);
    ctx.fillStyle = `rgba(10, 12, 18, ${(0.84 * veilAlpha).toFixed(3)})`;
    ctx.fillRect(0, 0, cw, ch);

    const fpx = Math.round(Math.max(46, ov.font_size * 1.18) * scaleFactor);
    ctx.font = `800 ${fpx}px ${GOOGLE_SANS}`;
    const maxW = cw * 0.72;
    const lines = wrapCjkLatinLines(safeText.trim() || "CHAPTER", maxW, (s) => ctx.measureText(s).width, 2);
    const lineH = fpx * 1.18;
    const subPx = Math.round(fpx * 0.34);
    const anchorX = cw * 0.14;
    const blockH = lines.length * lineH + (hasSub ? subPx * 2.0 : 0);
    const topY = ch / 2 - blockH / 2;

    // Clean vertical accent hairline on the left
    const barP = easeEditorial(elapsed / 0.34) * outP;
    ctx.fillStyle = accent;
    ctx.globalAlpha = veilAlpha;
    ctx.fillRect(anchorX - 24 * scaleFactor, topY + 4 * scaleFactor, Math.max(3, 3.5 * scaleFactor), blockH * barP);

    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    if (hasSub) {
      const eyEnter = easeEditorial((elapsed - 0.04) / 0.34);
      ctx.font = `600 ${subPx}px ${GOOGLE_SANS}`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
      drawMaskedLine(
        ctx,
        safeSub.toUpperCase(),
        anchorX,
        topY + subPx * 0.65,
        anchorX - 8,
        maxW + 16,
        subPx,
        eyEnter,
        outP,
        { riseScale: 0.7 }
      );
    }

    const titleStartY = topY + (hasSub ? subPx * 2.0 : 0) + lineH * 0.5;
    ctx.font = `800 ${fpx}px ${GOOGLE_SANS}`;
    ctx.fillStyle = ov.color || "#ffffff";
    for (let i = 0; i < lines.length; i++) {
      const lp = easeEditorial((elapsed - 0.1 - i * 0.07) / 0.38);
      drawMaskedLine(
        ctx,
        lines[i]!,
        anchorX,
        titleStartY + i * lineH,
        anchorX - 8,
        maxW + 16,
        fpx,
        lp,
        outP,
        { riseScale: 0.88 }
      );
    }

    // Whisper-thin 2px timeline progress hairline along the bottom safe margin
    const fillP = clamp01(elapsed / Math.max(0.3, safeDur));
    const py = ch - 54 * scaleFactor;
    ctx.globalAlpha = veilAlpha;
    ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
    ctx.fillRect(anchorX, py, cw - anchorX * 2, Math.max(1.5, 2 * scaleFactor));
    ctx.fillStyle = accent;
    ctx.fillRect(anchorX, py, (cw - anchorX * 2) * fillP, Math.max(1.5, 2 * scaleFactor));
    ctx.restore();
    return null;
  }

  // ── ROUTE PROGRESS ─────────────────────────────────────────────────────────
  if (ov.kind === "route_progress") {
    const travelP = easeEditorial((elapsed - 0.12) / Math.max(0.3, safeDur * 0.65));
    const capW = cw * 0.8;
    const capH = 92 * scaleFactor;
    const rx = (cw - capW) / 2;
    const ry = Math.min(ch - capH - 14, Math.max(14, ov.y * ch - capH / 2));
    hitBox = { id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + capW) / cw, y1: (ry + capH) / ch };

    ctx.globalAlpha = Math.min(1, inP * outP);
    drawElevatedCard(ctx, rx, ry, capW, capH, 14 * scaleFactor, "rgba(12, 15, 24, 0.86)", scaleFactor);

    const rawNodes = safeText
      .split(/\||·|→|->/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5);
    const nodes = rawNodes.length >= 2 ? rawNodes : ["START", "JOURNEY", "FINALE"];
    const lx = rx + capW * 0.11;
    const rgt = rx + capW * 0.89;
    const lineY = ry + capH * 0.36;
    ctx.fillStyle = "rgba(255, 255, 255, 0.18)";
    ctx.fillRect(lx, lineY - 1.5 * scaleFactor, rgt - lx, 3 * scaleFactor);
    ctx.fillStyle = accent;
    ctx.fillRect(lx, lineY - 1.5 * scaleFactor, (rgt - lx) * travelP, 3 * scaleFactor);

    const nPx = Math.round(17 * scaleFactor);
    ctx.font = `600 ${nPx}px ${GOOGLE_SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    nodes.forEach((lbl, idx) => {
      const frac = idx / Math.max(1, nodes.length - 1);
      const nx = lx + (rgt - lx) * frac;
      const reached = travelP + 0.02 >= frac;
      ctx.fillStyle = reached ? accent : "#4b5568";
      ctx.beginPath();
      ctx.arc(nx, lineY, 6.5 * scaleFactor, 0, Math.PI * 2);
      ctx.fill();
      if (reached) {
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(nx, lineY, 2.8 * scaleFactor, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = reached ? "#ffffff" : "rgba(255,255,255,0.58)";
      ctx.fillText(lbl, nx, lineY + 26 * scaleFactor);
    });
    ctx.restore();
    return hitBox;
  }

  // ── VIEWFINDER ─────────────────────────────────────────────────────────────
  if (ov.kind === "viewfinder") {
    ctx.globalAlpha = Math.min(1, inP * outP);
    const m = 36 * scaleFactor;
    const arm = 30 * scaleFactor;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
    ctx.lineWidth = 2 * scaleFactor;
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
    ctx.strokeStyle = "rgba(255, 255, 255, 0.42)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cw / 2 - 12 * scaleFactor, ch / 2);
    ctx.lineTo(cw / 2 - 4 * scaleFactor, ch / 2);
    ctx.moveTo(cw / 2 + 4 * scaleFactor, ch / 2);
    ctx.lineTo(cw / 2 + 12 * scaleFactor, ch / 2);
    ctx.moveTo(cw / 2, ch / 2 - 12 * scaleFactor);
    ctx.lineTo(cw / 2, ch / 2 - 4 * scaleFactor);
    ctx.moveTo(cw / 2, ch / 2 + 4 * scaleFactor);
    ctx.lineTo(cw / 2, ch / 2 + 12 * scaleFactor);
    ctx.stroke();

    const pulse = 0.68 + 0.32 * Math.sin(timelineTime * 5.0);
    const hPx = Math.round(17 * scaleFactor);
    ctx.save();
    ctx.globalAlpha *= pulse;
    ctx.fillStyle = "rgba(255, 68, 92, 0.32)";
    ctx.beginPath();
    ctx.arc(m + 18 * scaleFactor, m + 18 * scaleFactor, 10 * scaleFactor, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ff445c";
    ctx.beginPath();
    ctx.arc(m + 18 * scaleFactor, m + 18 * scaleFactor, 5.5 * scaleFactor, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.font = `600 ${hPx}px ${MONO_FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffffff";
    ctx.fillText("REC", m + 32 * scaleFactor, m + 18 * scaleFactor);

    const safeTcSec = Number.isFinite(timelineTime) ? Math.max(0, timelineTime) : 0;
    const totalFrames = Math.floor(safeTcSec * 30);
    const frms = totalFrames % 30;
    const totalWholeSec = Math.floor(totalFrames / 30);
    const secs = totalWholeSec % 60;
    const mins = Math.floor(totalWholeSec / 60) % 60;
    const hrs = Math.floor(totalWholeSec / 3600);
    const tc = `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frms).padStart(2, "0")}`;
    ctx.textAlign = "right";
    ctx.fillStyle = accent;
    ctx.fillText(tc, cw - m - 14 * scaleFactor, m + 18 * scaleFactor);

    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(220, 232, 252, 0.82)";
    ctx.fillText(safeText.trim() || "24MM · F/1.8 · 4K", m + 14 * scaleFactor, ch - m - 16 * scaleFactor);
    ctx.restore();
    return null;
  }

  // ── SHARED TEXT PREPARATION (stat_counter / typewriter / multi-line wrapping) ──
  let visibleText = safeText;
  let showTypeCaret = false;
  if (ov.kind === "stat_counter") {
    const match = safeText.match(/((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/);
    if (match && match.index !== undefined) {
      const rawNum = match[1]!;
      const hasCommas = rawNum.includes(",");
      const target = parseFloat(rawNum.replace(/,/g, ""));
      const dec = rawNum.includes(".") ? rawNum.split(".")[1]!.length : 0;
      const pNum = easeEditorial(safeElapsed / 0.88);
      const val = Number.isFinite(target) ? target * pNum : 0;
      const formatted = hasCommas
        ? val.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })
        : val.toFixed(dec);
      visibleText =
        safeText.slice(0, match.index) +
        formatted +
        safeText.slice(match.index + rawNum.length);
    }
  } else if (ov.animation === "typewriter") {
    const chars = Array.from(safeText);
    const rev = clamp01(safeElapsed / Math.min(1.05, safeDur * 0.45));
    const n = Math.max(1, Math.ceil(chars.length * rev));
    visibleText = chars.slice(0, n).join("");
    showTypeCaret = rev < 1 || Math.floor(safeElapsed * 3.0) % 2 === 0;
  }

  // Perceptual spring transform for "pop" animation mode
  const isPop = ov.animation === "pop";
  const popScale = isPop
    ? solveSpring(elapsed, { duration: 0.46, bounce: 0.28, from: 0.84, to: 1 }) *
      (0.92 + 0.08 * outP)
    : 1;

  // ── TITLE (Editorial unboxed display typography — multi-line + masked baseline rise) ──
  if (ov.kind === "title") {
    const fontPx = Math.round(Math.max(30, ov.font_size) * scaleFactor);
    const subPx = Math.round(fontPx * 0.42);
    const maxW = cw * 0.82;
    ctx.font = `700 ${fontPx}px ${GOOGLE_SANS}`;
    const lines = wrapCjkLatinLines(visibleText, maxW, (s) => ctx.measureText(s).width, 3);
    const lineH = fontPx * 1.18;
    let widest = 0;
    for (const l of lines) widest = Math.max(widest, ctx.measureText(l).width);
    ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
    const subLines = hasSub ? wrapCjkLatinLines(safeSub, maxW, (s) => ctx.measureText(s).width, 2) : [];
    for (const sl of subLines) widest = Math.max(widest, ctx.measureText(sl).width);

    const totalH = lines.length * lineH + (subLines.length > 0 ? subLines.length * subPx * 1.38 + fontPx * 0.28 : 0);
    const cx = Math.min(cw - widest / 2 - 28 * scaleFactor, Math.max(widest / 2 + 28 * scaleFactor, ov.x * cw));
    const topY = Math.min(ch - totalH - 20 * scaleFactor, Math.max(20 * scaleFactor, ov.y * ch - totalH / 2));
    hitBox = {
      id: ov.id,
      x0: (cx - widest / 2 - 20 * scaleFactor) / cw,
      y0: (topY - 12 * scaleFactor) / ch,
      x1: (cx + widest / 2 + 20 * scaleFactor) / cw,
      y1: (topY + totalH + 12 * scaleFactor) / ch,
    };

    // Whisper-soft wide contrast scrim behind unboxed display type (never a harsh dark circle)
    const scrimAlpha = clamp01(elapsed / 0.35) * outP;
    const scrimR = Math.max(widest * 0.62, totalH * 1.6);
    const scrimY = topY + totalH * 0.5;
    const scrim = ctx.createRadialGradient(cx, scrimY, scrimR * 0.08, cx, scrimY, scrimR);
    scrim.addColorStop(0, `rgba(4, 6, 10, ${(0.42 * scrimAlpha).toFixed(3)})`);
    scrim.addColorStop(0.6, `rgba(4, 6, 10, ${(0.14 * scrimAlpha).toFixed(3)})`);
    scrim.addColorStop(1, "rgba(4, 6, 10, 0)");
    ctx.fillStyle = scrim;
    ctx.fillRect(cx - scrimR, scrimY - scrimR, scrimR * 2, scrimR * 2);

    ctx.save();
    if (isPop) {
      ctx.translate(cx, scrimY);
      ctx.scale(popScale, popScale);
      ctx.translate(-cx, -scrimY);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${fontPx}px ${GOOGLE_SANS}`;
    ctx.fillStyle = ov.color || "#ffffff";
    const useMask = ov.animation !== "fade" && ov.animation !== "typewriter";
    for (let i = 0; i < lines.length; i++) {
      const ly = topY + i * lineH + lineH * 0.5;
      if (useMask) {
        const lp = easeEditorial((elapsed - i * 0.075) / 0.42);
        drawMaskedLine(ctx, lines[i]!, cx, ly, cx - maxW / 2 - 12, maxW + 24, fontPx, lp, outP, {
          riseScale: 0.85,
          shadow: true,
        });
      } else {
        ctx.save();
        ctx.globalAlpha = inP * outP;
        ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
        ctx.shadowBlur = 16 * scaleFactor;
        ctx.shadowOffsetY = 3 * scaleFactor;
        ctx.fillText(lines[i]!, cx, ly);
        ctx.restore();
      }
    }

    if (showTypeCaret && lines.length > 0) {
      const lastLine = lines[lines.length - 1]!;
      const lw = ctx.measureText(lastLine).width;
      const ly = topY + (lines.length - 1) * lineH + lineH * 0.5;
      ctx.fillStyle = accent;
      ctx.globalAlpha = outP;
      ctx.fillRect(cx + lw / 2 + 4 * scaleFactor, ly - fontPx * 0.42, Math.max(2, 2.5 * scaleFactor), fontPx * 0.84);
    }

    // Subtle hairline only when explicitly customized with a distinct accent color
    if (hasCustomAccent) {
      const ruleP = easeEditorial((elapsed - 0.14) / 0.36) * outP;
      const ruleW = Math.min(widest * 0.28, 72 * scaleFactor) * ruleP;
      const ruleY = topY + lines.length * lineH + fontPx * 0.08;
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.85 * outP;
      ctx.fillRect(cx - ruleW / 2, ruleY, ruleW, Math.max(2, 2 * scaleFactor));
    }

    if (subLines.length > 0) {
      ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
      const subTop = topY + lines.length * lineH + fontPx * 0.28;
      for (let i = 0; i < subLines.length; i++) {
        const sy = subTop + i * subPx * 1.38 + subPx * 0.6;
        const sp = easeEditorial((elapsed - 0.14 - i * 0.06) / 0.38);
        drawMaskedLine(ctx, subLines[i]!, cx, sy, cx - maxW / 2 - 12, maxW + 24, subPx, sp, outP, {
          riseScale: 0.7,
          shadow: true,
        });
      }
    }
    ctx.restore();
    ctx.restore();
    return hitBox;
  }

  // ── SUBTITLE (Snappy speech-timed multi-line pill — zero 0.45s fade lag) ──
  if (ov.kind === "subtitle") {
    const subIn = easeEditorial(elapsed / 0.14);
    const subOut = easeEditorial(remain / 0.12);
    const fontPx = Math.round(Math.max(22, ov.font_size) * scaleFactor);
    const maxW = cw * 0.78;
    ctx.font = `600 ${fontPx}px ${GOOGLE_SANS}`;
    const lines = wrapCjkLatinLines(visibleText, maxW, (s) => ctx.measureText(s).width, 2);
    const lineH = fontPx * 1.32;
    let widest = 0;
    for (const l of lines) widest = Math.max(widest, ctx.measureText(l).width);
    const padX = 24 * scaleFactor;
    const padY = 12 * scaleFactor;
    const rw = widest + padX * 2;
    const rh = Math.max(1, lines.length) * lineH + padY * 2 - fontPx * 0.16;
    const cx = Math.min(cw - rw / 2 - 16, Math.max(rw / 2 + 16, ov.x * cw));
    const ry = Math.min(ch - rh - 14, Math.max(14, ov.y * ch - rh / 2));
    const rx = cx - rw / 2;
    hitBox = { id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + rw) / cw, y1: (ry + rh) / ch };

    ctx.globalAlpha = Math.min(1, subIn * subOut);
    const bg = ov.bg_color && ov.bg_color !== "transparent" ? ov.bg_color : "rgba(10, 12, 18, 0.74)";
    drawElevatedCard(ctx, rx, ry, rw, rh, Math.min(13 * scaleFactor, rh * 0.34), bg, scaleFactor, {
      topHighlight: false,
      borderColor: "rgba(255, 255, 255, 0.1)",
    });

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = ov.color || "#ffffff";
    for (let i = 0; i < lines.length; i++) {
      const ly = ry + padY + i * lineH + fontPx * 0.55;
      ctx.fillText(lines[i]!, cx, ly);
    }
    ctx.restore();
    return hitBox;
  }

  // ── LOWER THIRD (Broadcast/Editorial masked reveal sliding off a crisp accent rule) ──
  if (ov.kind === "lower_third") {
    const fontPx = Math.round(Math.max(24, ov.font_size) * scaleFactor);
    const subPx = Math.round(fontPx * 0.52);
    const maxW = cw * 0.64;
    ctx.font = `700 ${fontPx}px ${GOOGLE_SANS}`;
    const titleLines = wrapCjkLatinLines(visibleText, maxW, (s) => ctx.measureText(s).width, 2);
    let widest = 0;
    for (const l of titleLines) widest = Math.max(widest, ctx.measureText(l).width);
    ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
    const subLines = hasSub ? wrapCjkLatinLines(safeSub, maxW, (s) => ctx.measureText(s).width, 1) : [];
    for (const sl of subLines) widest = Math.max(widest, ctx.measureText(sl).width);

    const padX = 22 * scaleFactor;
    const padY = 14 * scaleFactor;
    const barW = Math.max(3.5, 4 * scaleFactor);
    const barGap = 16 * scaleFactor;
    const lineH = fontPx * 1.2;
    const subBlockH = subLines.length > 0 ? subPx * 1.55 : 0;
    const rw = widest + padX * 2 + barW + barGap;
    const rh = titleLines.length * lineH + subBlockH + padY * 2;
    const cx = Math.min(cw - rw / 2 - 18, Math.max(rw / 2 + 18, ov.x * cw));
    const ry = Math.min(ch - rh - 18, Math.max(18, ov.y * ch - rh / 2));
    const rx = cx - rw / 2;
    hitBox = { id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + rw) / cw, y1: (ry + rh) / ch };

    const barP = easeEditorial(elapsed / 0.28) * outP;
    const cardP = easeEditorial((elapsed - 0.05) / 0.36) * outP;
    const bg = ov.bg_color || "rgba(12, 15, 23, 0.82)";

    // Card smoothly unfurls horizontally from the vertical accent bar
    if (cardP > 0.01) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx - 20 * scaleFactor, ry - 40 * scaleFactor, (rw + 40 * scaleFactor) * cardP, rh + 80 * scaleFactor);
      ctx.clip();
      ctx.globalAlpha = Math.min(1, cardP * 1.25);
      drawElevatedCard(ctx, rx, ry, rw, rh, 12 * scaleFactor, bg, scaleFactor);
      ctx.restore();
    }

    // Crisp vertical accent rule
    const barH = Math.max(6, (rh - 20 * scaleFactor) * barP);
    ctx.fillStyle = accent;
    ctx.globalAlpha = clamp01(barP * 1.2);
    ctx.beginPath();
    ctx.roundRect(rx + 12 * scaleFactor, ry + (rh - barH) / 2, barW, barH, 2 * scaleFactor);
    ctx.fill();

    // Masked text sliding cleanly rightward out of the accent bar
    const textLeft = rx + 12 * scaleFactor + barW + barGap;
    const slideShift = (1 - easeEditorial((elapsed - 0.08) / 0.38)) * 26 * scaleFactor;
    ctx.save();
    ctx.beginPath();
    ctx.rect(textLeft - 4, ry, rw - (textLeft - rx), rh);
    ctx.clip();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${fontPx}px ${GOOGLE_SANS}`;
    ctx.fillStyle = ov.color || "#ffffff";
    ctx.globalAlpha = easeEditorial((elapsed - 0.08) / 0.32) * outP;
    for (let i = 0; i < titleLines.length; i++) {
      const ly = ry + padY + i * lineH + lineH * 0.48;
      ctx.fillText(titleLines[i]!, textLeft - slideShift, ly);
    }
    if (subLines.length > 0) {
      const subShift = (1 - easeEditorial((elapsed - 0.16) / 0.38)) * 22 * scaleFactor;
      ctx.globalAlpha = easeEditorial((elapsed - 0.16) / 0.32) * outP;
      ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
      const sy = ry + padY + titleLines.length * lineH + subPx * 0.78;
      ctx.fillText(subLines[0]!, textLeft - subShift, sy);
    }
    ctx.restore();
    ctx.restore();
    return hitBox;
  }

  // ── CALLOUT & STAT COUNTER (Elevated glass card + spring/masked choreography) ──
  const fontPx = Math.round(Math.max(24, ov.font_size) * scaleFactor);
  const subPx = Math.round(fontPx * 0.46);
  const padX = 24 * scaleFactor;
  const padY = 14 * scaleFactor;
  const calloutLead = ov.kind === "callout" ? 44 * scaleFactor : 0;
  const maxInnerW = cw * 0.72 - padX * 2 - calloutLead;

  ctx.font = `700 ${fontPx}px ${GOOGLE_SANS}`;
  const mainLines = wrapCjkLatinLines(visibleText, maxInnerW, (s) => ctx.measureText(s).width, 2);
  let widest = 0;
  for (const l of mainLines) widest = Math.max(widest, ctx.measureText(l).width);
  ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
  const subLines = hasSub ? wrapCjkLatinLines(safeSub, maxInnerW, (s) => ctx.measureText(s).width, 1) : [];
  for (const sl of subLines) widest = Math.max(widest, ctx.measureText(sl).width);

  const lineH = fontPx * 1.2;
  const statRuleExtra = ov.kind === "stat_counter" ? 12 * scaleFactor : 0;
  const subH = subLines.length > 0 ? subPx * 1.7 + statRuleExtra : statRuleExtra;
  const rw = widest + padX * 2 + calloutLead;
  const rh = mainLines.length * lineH + subH + padY * 2;
  const cx = Math.min(cw - rw / 2 - 16, Math.max(rw / 2 + 16, ov.x * cw));
  const ry = Math.min(ch - rh - 16, Math.max(16, ov.y * ch - rh / 2));
  const rx = cx - rw / 2;
  hitBox = { id: ov.id, x0: rx / cw, y0: ry / ch, x1: (rx + rw) / cw, y1: (ry + rh) / ch };

  if (ov.kind === "callout") {
    const dotX = rx + 10 * scaleFactor;
    const dotY = ry + rh / 2;
    const pillX = rx + calloutLead;
    const pillW = rw - calloutLead;
    const dotSpring = solveSpring(elapsed, { duration: 0.38, bounce: 0.32, from: 0, to: 1 }) * outP;
    const lineDrawP = easeEditorial((elapsed - 0.06) / 0.24) * outP;
    const cardP = easeEditorial((elapsed - 0.12) / 0.32) * outP;

    // Animated pulse ring + crisp anchor dot
    if (dotSpring > 0.01) {
      ctx.save();
      ctx.globalAlpha = clamp01(outP);
      const ringR = (8 + 6 * clamp01(elapsed / 0.5)) * scaleFactor;
      ctx.strokeStyle = accent;
      ctx.globalAlpha *= (1 - clamp01(elapsed / 0.65)) * 0.6;
      ctx.lineWidth = 1.6 * scaleFactor;
      ctx.beginPath();
      ctx.arc(dotX, dotY, ringR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = clamp01(outP);
      ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
      ctx.beginPath();
      ctx.arc(dotX, dotY, 7.5 * scaleFactor * dotSpring, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(dotX, dotY, 4 * scaleFactor * dotSpring, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Animated leader line drawing cleanly to the card
    if (lineDrawP > 0.01) {
      ctx.save();
      ctx.globalAlpha = clamp01(outP);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.52)";
      ctx.lineWidth = 1.5 * scaleFactor;
      ctx.beginPath();
      ctx.moveTo(dotX + 7.5 * scaleFactor, dotY);
      ctx.lineTo(dotX + 7.5 * scaleFactor + (pillX - dotX - 7.5 * scaleFactor) * lineDrawP, dotY);
      ctx.stroke();
      ctx.restore();
    }

    if (cardP > 0.01) {
      ctx.save();
      ctx.globalAlpha = cardP;
      drawElevatedCard(ctx, pillX, ry, pillW, rh, 12 * scaleFactor, ov.bg_color || "rgba(12, 15, 23, 0.84)", scaleFactor);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = `600 ${fontPx}px ${GOOGLE_SANS}`;
      ctx.fillStyle = ov.color || "#ffffff";
      for (let i = 0; i < mainLines.length; i++) {
        const ly = ry + padY + i * lineH + lineH * 0.48;
        drawMaskedLine(ctx, mainLines[i]!, pillX + 18 * scaleFactor, ly, pillX, pillW, fontPx, cardP, outP, {
          riseScale: 0.65,
        });
      }
      if (subLines.length > 0) {
        ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
        ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
        const sy = ry + padY + mainLines.length * lineH + subPx * 0.78;
        drawMaskedLine(ctx, subLines[0]!, pillX + 18 * scaleFactor, sy, pillX, pillW, subPx, cardP, outP, {
          riseScale: 0.6,
        });
      }
      ctx.restore();
    }
    ctx.restore();
    return hitBox;
  }

  // Default / stat_counter card
  const cardAlpha = inP * outP;
  ctx.save();
  if (isPop) {
    ctx.translate(cx, ry + rh / 2);
    ctx.scale(popScale, popScale);
    ctx.translate(-cx, -(ry + rh / 2));
  }
  ctx.globalAlpha = cardAlpha;
  if (ov.bg_color !== "transparent") {
    drawElevatedCard(
      ctx,
      rx,
      ry,
      rw,
      rh,
      14 * scaleFactor,
      ov.bg_color || "rgba(12, 15, 23, 0.82)",
      scaleFactor
    );
  }
  if (ov.kind === "stat_counter") {
    const ruleP = easeEditorial(elapsed / 0.5) * outP;
    const ruleW = Math.min(widest * 0.44, rw * 0.5) * ruleP;
    const ruleY = ry + padY + mainLines.length * lineH + 5 * scaleFactor;
    ctx.fillStyle = accent;
    ctx.fillRect(cx - ruleW / 2, ruleY, ruleW, Math.max(2, 2.2 * scaleFactor));
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `800 ${fontPx}px ${GOOGLE_SANS}`;
  ctx.fillStyle = ov.color || "#ffffff";
  for (let i = 0; i < mainLines.length; i++) {
    const ly = ry + padY + i * lineH + lineH * 0.48;
    drawMaskedLine(ctx, mainLines[i]!, cx, ly, rx, rw, fontPx, inP, outP, { riseScale: 0.72 });
  }
  if (subLines.length > 0) {
    ctx.font = `500 ${subPx}px ${GOOGLE_SANS}`;
    ctx.fillStyle = "rgba(255, 255, 255, 0.74)";
    const sy = ry + padY + mainLines.length * lineH + statRuleExtra + subPx * 0.82;
    const sp = easeEditorial((elapsed - 0.12) / 0.36);
    drawMaskedLine(ctx, subLines[0]!, cx, sy, rx, rw, subPx, sp, outP, { riseScale: 0.65 });
  }
  ctx.restore();
  ctx.restore();
  return hitBox;
}
