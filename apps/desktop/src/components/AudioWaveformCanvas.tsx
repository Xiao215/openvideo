import { memo, useEffect, useRef, useState } from "react";
import {
  getCachedWaveform,
  loadAudioWaveform,
  type DecodedWaveform,
} from "../utils/audioWaveformCache";

interface AudioWaveformCanvasProps {
  audioUrl: string;
  widthPx: number;
  heightPx: number;
  sourceIn: number;
  duration: number;
  speed?: number;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  beats?: number[];
  variant?: "music" | "speech";
  selected?: boolean;
  /** Optional fallback coarse energy curve while Web Audio decodes */
  fallbackEnergy?: number[];
}

/**
 * Retina sample-accurate iMovie / Final Cut Pro style audio waveform canvas:
 * - Decodes actual PCM samples (200 buckets/sec) via Web Audio API
 * - Draws dual-layer peak silhouette + rich RMS body
 * - iMovie-style peak level coloring (emerald -> warm amber -> coral red on clipping peaks)
 * - Live dynamic volume baseline + fade-in / fade-out envelope ramps + aligned beat grid
 */
export const AudioWaveformCanvas = memo(function AudioWaveformCanvas({
  audioUrl,
  widthPx,
  heightPx,
  sourceIn,
  duration,
  speed = 1,
  volume = 1,
  fadeIn = 0,
  fadeOut = 0,
  beats,
  variant = "music",
  selected = false,
  fallbackEnergy,
}: AudioWaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [waveform, setWaveform] = useState<DecodedWaveform | null>(() =>
    getCachedWaveform(audioUrl) ?? null
  );

  useEffect(() => {
    let cancelled = false;
    const cached = getCachedWaveform(audioUrl);
    if (cached !== undefined) {
      setWaveform(cached);
      return;
    }
    void loadAudioWaveform(audioUrl).then((decoded) => {
      if (!cancelled) setWaveform(decoded);
    });
    return () => {
      cancelled = true;
    };
  }, [audioUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = Math.max(8, Math.round(widthPx));
    const h = Math.max(8, Math.round(heightPx));
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const isMusic = variant === "music";
    const gain = Math.max(0, Math.min(1.4, volume));
    const safeDur = Math.max(0.05, duration);
    const padBottom = isMusic ? 2 : 1;
    const usableH = Math.max(4, h - padBottom - (isMusic ? 4 : 1));
    const baseY = h - padBottom;

    // Helper: fade envelope multiplier at local clip time (sec)
    const fadeGainAt = (localSec: number): number => {
      let f = 1;
      if (fadeIn > 0.02 && localSec < fadeIn) {
        f *= Math.max(0, localSec / fadeIn);
      }
      if (fadeOut > 0.02 && localSec > safeDur - fadeOut) {
        f *= Math.max(0, (safeDur - localSec) / fadeOut);
      }
      return f;
    };

    if (waveform && waveform.peaks.length > 0) {
      const { peaks, rms, bucketsPerSec, maxPeak } = waveform;
      const totalBuckets = peaks.length;
      // Gentle auto-gain boost only for quiet tracks so quiet acoustic/voice recordings remain readable
      const normGain = maxPeak > 0.02 && maxPeak < 0.55 ? Math.min(1.7, 0.72 / maxPeak) : 1.0;

      // Step every 1.5 CSS pixels for razor-sharp iMovie dense vertical waveform columns
      const colW = 1.5;
      const step = 2;
      const cols = Math.max(1, Math.floor(w / step));

      // 1. Draw subtle continuous filled silhouette + crisp dense peak/RMS columns
      for (let i = 0; i < cols; i++) {
        const x = i * step;
        const frac0 = x / w;
        const frac1 = Math.min(1, (x + step) / w);
        const localT = ((frac0 + frac1) * 0.5) * safeDur;
        const srcT0 = sourceIn + frac0 * safeDur * speed;
        const srcT1 = sourceIn + frac1 * safeDur * speed;

        const b0 = Math.max(0, Math.min(totalBuckets - 1, Math.floor(srcT0 * bucketsPerSec)));
        const b1 = Math.max(b0 + 1, Math.min(totalBuckets, Math.ceil(srcT1 * bucketsPerSec)));

        let maxP = 0;
        let sumRms = 0;
        let count = 0;
        for (let b = b0; b < b1; b++) {
          const p = peaks[b]!;
          if (p > maxP) maxP = p;
          sumRms += rms[b]!;
          count++;
        }
        const avgRms = count > 0 ? sumRms / count : 0;

        const env = fadeGainAt(localT);
        const effectivePeak = Math.min(1, maxP * normGain * gain * env);
        const effectiveRms = Math.min(effectivePeak, avgRms * normGain * gain * env * 1.45);

        const peakH = Math.max(1, effectivePeak * usableH);
        const rmsH = Math.max(1, effectiveRms * usableH);

        // Peak outer layer (iMovie color coding: green normal -> amber hot -> red clipping)
        if (isMusic) {
          ctx.fillStyle =
            effectivePeak > 0.92
              ? "rgba(255, 92, 114, 0.75)"
              : effectivePeak > 0.76
              ? "rgba(245, 182, 66, 0.62)"
              : "rgba(48, 209, 136, 0.44)";
        } else {
          ctx.fillStyle =
            effectivePeak > 0.92
              ? "rgba(245, 182, 66, 0.72)"
              : "rgba(96, 165, 250, 0.45)";
        }
        ctx.fillRect(x, baseY - peakH, colW, peakH);

        // Vivid inner RMS body (gives authentic dense DAW/iMovie visual weight)
        ctx.fillStyle = isMusic
          ? effectivePeak > 0.85
            ? "rgba(245, 182, 66, 0.82)"
            : "rgba(48, 209, 136, 0.86)"
          : "rgba(125, 185, 255, 0.82)";
        ctx.fillRect(x, baseY - rmsH, colW, rmsH);

        // Hot peak tip accent (just like iMovie's yellow/red transient peaks!)
        if (isMusic && effectivePeak > 0.76) {
          const tipH = Math.max(2, (effectivePeak - 0.72) * usableH);
          ctx.fillStyle =
            effectivePeak > 0.92 ? "rgba(255, 92, 114, 0.95)" : "rgba(251, 191, 36, 0.92)";
          ctx.fillRect(x, baseY - peakH, colW, Math.min(peakH, tipH));
        }
      }
    } else if (fallbackEnergy && fallbackEnergy.length > 1) {
      // Smooth interpolated fallback only for the brief instant before Web Audio finishes decoding
      const step = 3;
      const cols = Math.max(1, Math.floor(w / step));
      ctx.fillStyle = isMusic ? "rgba(48, 209, 136, 0.42)" : "rgba(96, 165, 250, 0.42)";
      for (let i = 0; i < cols; i++) {
        const x = i * step;
        const localT = (x / w) * safeDur;
        const srcT = sourceIn + localT * speed;
        const idx = Math.max(0, Math.min(fallbackEnergy.length - 1, srcT));
        const i0 = Math.floor(idx);
        const i1 = Math.min(fallbackEnergy.length - 1, i0 + 1);
        const frac = idx - i0;
        const val =
          (fallbackEnergy[i0]! * (1 - frac) + fallbackEnergy[i1]! * frac) *
          gain *
          fadeGainAt(localT);
        const barH = Math.max(1.5, Math.min(1, val) * usableH);
        ctx.fillRect(x, baseY - barH, 2, barH);
      }
    }

    // 2. Aligned Beat Grid Ticks (properly offset by sourceIn!)
    if (isMusic && beats && beats.length > 0) {
      for (const beatSec of beats) {
        const localT = (beatSec - sourceIn) / Math.max(0.1, speed);
        if (localT < 0 || localT > safeDur) continue;
        const bx = (localT / safeDur) * w;
        ctx.strokeStyle = "rgba(167, 243, 208, 0.24)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(bx) + 0.5, 0);
        ctx.lineTo(Math.round(bx) + 0.5, h);
        ctx.stroke();

        // Crisp subtle beat diamond at bottom edge
        ctx.fillStyle = "rgba(110, 231, 183, 0.65)";
        ctx.beginPath();
        ctx.moveTo(bx, h - 5);
        ctx.lineTo(bx + 2.2, h - 2.5);
        ctx.lineTo(bx, h);
        ctx.lineTo(bx - 2.2, h - 2.5);
        ctx.closePath();
        ctx.fill();
      }
    }

    // 3. iMovie-style Horizontal Volume Line + Fade-In / Fade-Out Envelope Curve (100% = top, 0% = bottom)
    if (isMusic) {
      const topY = 4;
      const spanY = Math.max(1, baseY - topY);
      const volY = baseY - Math.min(1, Math.max(0, gain)) * spanY;
      const fadeInX = Math.min(w * 0.45, (Math.max(0, fadeIn) / safeDur) * w);
      const fadeOutX = Math.max(w * 0.55, w - (Math.max(0, fadeOut) / safeDur) * w);

      // Subtle dark scrim above fade triangles
      if (fadeInX > 2) {
        ctx.fillStyle = "rgba(5, 8, 15, 0.45)";
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(fadeInX, 0);
        ctx.lineTo(fadeInX, volY);
        ctx.lineTo(0, baseY);
        ctx.closePath();
        ctx.fill();
      }
      if (w - fadeOutX > 2) {
        ctx.fillStyle = "rgba(5, 8, 15, 0.45)";
        ctx.beginPath();
        ctx.moveTo(fadeOutX, 0);
        ctx.lineTo(w, 0);
        ctx.lineTo(w, baseY);
        ctx.lineTo(fadeOutX, volY);
        ctx.closePath();
        ctx.fill();
      }

      // Crisp volume + fade curve stroke (brighter when track is selected)
      ctx.strokeStyle = selected
        ? "rgba(255, 255, 255, 0.78)"
        : "rgba(255, 255, 255, 0.32)";
      ctx.lineWidth = selected ? 1.4 : 1;
      ctx.beginPath();
      if (fadeInX > 2) {
        ctx.moveTo(0, baseY);
        ctx.quadraticCurveTo(fadeInX * 0.45, volY + (baseY - volY) * 0.25, fadeInX, volY);
      } else {
        ctx.moveTo(0, volY);
      }
      ctx.lineTo(fadeOutX, volY);
      if (w - fadeOutX > 2) {
        ctx.quadraticCurveTo(
          fadeOutX + (w - fadeOutX) * 0.55,
          volY + (baseY - volY) * 0.25,
          w,
          baseY
        );
      }
      ctx.stroke();
    }

    ctx.restore();
  }, [
    waveform,
    widthPx,
    heightPx,
    sourceIn,
    duration,
    speed,
    volume,
    fadeIn,
    fadeOut,
    beats,
    variant,
    selected,
    fallbackEnergy,
  ]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        display: "block",
      }}
      data-testid={variant === "music" ? "a2-waveform-canvas" : "v1-waveform-canvas"}
      data-decoded={waveform ? "1" : "0"}
    />
  );
});
