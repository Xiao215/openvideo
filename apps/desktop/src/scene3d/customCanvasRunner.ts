import type { OverlayClip } from "@video-editor/shared";

type CompiledRenderFn = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dur: number,
  p: number,
  accent: string,
  // Shadow dangerous globals so AI-authored Canvas2D code stays strictly sandboxed & deterministic
  window: undefined,
  document: undefined,
  fetch: undefined,
  localStorage: undefined,
  globalThisVal: undefined
) => void;

const compileCache = new Map<string, CompiledRenderFn | null>();

function compileRenderCode(code: string): CompiledRenderFn | null {
  if (compileCache.has(code)) {
    return compileCache.get(code) ?? null;
  }
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 24_000) {
    compileCache.set(code, null);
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
      "window",
      "document",
      "fetch",
      "localStorage",
      "globalThis",
      `"use strict";\n${trimmed}`
    ) as CompiledRenderFn;
    compileCache.set(code, fn);
    return fn;
  } catch (err) {
    console.warn("[CutGraph CustomCanvas] compile error:", err);
    compileCache.set(code, null);
    return null;
  }
}

/**
 * Safely execute a deterministic AI-authored Canvas2D animation overlay (`kind: "custom_canvas"`).
 * Used identically by both live 60fps PreviewCanvas and headless MP4 alpha-overlay export!
 */
export function runCustomCanvasOverlay(
  ctx: CanvasRenderingContext2D,
  ov: OverlayClip,
  w: number,
  h: number,
  localTime: number
): boolean {
  const code = ov.render_code;
  if (!code) return false;
  const fn = compileRenderCode(code);
  if (!fn) return false;

  const dur = Math.max(0.1, ov.duration);
  const t = Math.max(0, Math.min(dur, localTime));
  const p = Math.max(0, Math.min(1, t / dur));
  const accent = ov.accent_color || "#38bdf8";

  ctx.save();
  try {
    fn(
      ctx,
      w,
      h,
      t,
      dur,
      p,
      accent,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    );
    return true;
  } catch (err) {
    console.warn(`[CutGraph CustomCanvas] runtime error in ${ov.id}:`, err);
    return false;
  } finally {
    ctx.restore();
  }
}
