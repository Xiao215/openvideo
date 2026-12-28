import fs from "node:fs";

/**
 * Pure-DSP Documentary & Motion-Graphic Foley SFX Synthesizer (Zero External Samples).
 * Generates a 48kHz stereo WAV synchronized to timeline overlays/transitions:
 * - Soft editorial air whoosh on stinger_wipe / transitions
 * - Crisp archival paper-card flick on custom_canvas entries
 * - Tactile mechanical detent click & soft sub-thud on kinetic/chapter hits
 * - Subtle dark editorial pulse bed when exporting a silent pure-motion cut
 */
const MIN_DURATION_SEC = 1;
const MAX_DURATION_SEC = 600;

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeSampleToInt16(sample) {
  const safe = Number.isFinite(sample) ? clamp(sample, -1, 1) : 0;
  return Math.max(-32768, Math.min(32767, Math.round(safe * 32767)));
}

export function synthesizeMotionSfxWav(outWavPath, timeline, durationSec, includeAmbientBed = false) {
  const sampleRate = 48000;
  const rawDur = Number(durationSec);
  const totalDur =
    Number.isFinite(rawDur) && rawDur > 0 ? clamp(rawDur, MIN_DURATION_SEC, MAX_DURATION_SEC) : 10;
  const numSamples = Math.ceil(totalDur * sampleRate);
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);

  // Deterministic PRNG (xorshift32) for consistent filtered noise whooshes & paper rustles
  let seed = 0x9e3779b9;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 0xffffffff) * 2 - 1;
  };

  const addWhoosh = (atSec, dur = 0.42, amp = 0.24, pan = 0) => {
    const startIdx = Math.max(0, Math.floor(atSec * sampleRate));
    const len = Math.floor(dur * sampleRate);
    let lp = 0;
    const gL = Math.cos(((pan + 1) * Math.PI) / 4);
    const gR = Math.sin(((pan + 1) * Math.PI) / 4);
    for (let i = 0; i < len && startIdx + i < numSamples; i++) {
      const p = i / len;
      const env = Math.sin(p * Math.PI) ** 1.7;
      // Swept lowpass cutoff from 220Hz -> 2400Hz -> 260Hz
      const cutoff = 0.03 + 0.32 * Math.sin(p * Math.PI);
      lp += cutoff * (rand() - lp);
      const tone = Math.sin(2 * Math.PI * (110 + 90 * p) * (i / sampleRate)) * 0.16;
      const sig = (lp * 1.6 + tone) * env * amp;
      left[startIdx + i] += sig * gL;
      right[startIdx + i] += sig * gR;
    }
  };

  const addPaperFlip = (atSec, amp = 0.22) => {
    const startIdx = Math.max(0, Math.floor(atSec * sampleRate));
    const len = Math.floor(0.16 * sampleRate);
    let lp1 = 0;
    let lp2 = 0;
    for (let i = 0; i < len && startIdx + i < numSamples; i++) {
      const p = i / len;
      const env = Math.exp(-p * 9.5) * Math.min(1, p * 28);
      const n = rand();
      lp1 += 0.35 * (n - lp1);
      lp2 += 0.08 * (n - lp2);
      const bp = lp1 - lp2; // crisp paper bandpass
      const sig = bp * env * amp;
      left[startIdx + i] += sig * 0.92;
      right[startIdx + i] += sig * 1.05;
    }
  };

  const addDetentClick = (atSec, amp = 0.26, freq = 680) => {
    const startIdx = Math.max(0, Math.floor(atSec * sampleRate));
    const len = Math.floor(0.085 * sampleRate);
    for (let i = 0; i < len && startIdx + i < numSamples; i++) {
      const t = i / sampleRate;
      const click = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 95);
      const thud = Math.sin(2 * Math.PI * 82 * t) * Math.exp(-t * 28) * 0.65;
      const sig = (click + thud) * amp;
      left[startIdx + i] += sig;
      right[startIdx + i] += sig;
    }
  };

  const addSubImpact = (atSec, amp = 0.32) => {
    const startIdx = Math.max(0, Math.floor(atSec * sampleRate));
    const len = Math.floor(0.32 * sampleRate);
    for (let i = 0; i < len && startIdx + i < numSamples; i++) {
      const t = i / sampleRate;
      const f = 110 * Math.exp(-t * 7.5) + 42;
      const env = Math.exp(-t * 9.5) * Math.min(1, t * 240);
      const sig = Math.sin(2 * Math.PI * f * t) * env * amp;
      left[startIdx + i] += sig;
      right[startIdx + i] += sig;
    }
  };

  const addGlitchZap = (atSec, dur = 0.24, amp = 0.22) => {
    const startIdx = Math.max(0, Math.floor(atSec * sampleRate));
    const len = Math.floor(dur * sampleRate);
    let hold = 0;
    for (let i = 0; i < len && startIdx + i < numSamples; i++) {
      const p = i / len;
      if (i % 18 === 0) hold = rand();
      const env = Math.sin(p * Math.PI) ** 0.8;
      const fm = Math.sin(2 * Math.PI * (420 + 1800 * p * (i % 64 < 32 ? 1 : 0.4)) * (i / sampleRate));
      const sig = (hold * 0.55 + fm * 0.45) * env * amp;
      left[startIdx + i] += sig * 1.05;
      right[startIdx + i] += sig * 0.85;
    }
  };

  const addUiClick = (atSec, amp = 0.24) => {
    const startIdx = Math.max(0, Math.floor(atSec * sampleRate));
    const len = Math.floor(0.045 * sampleRate);
    for (let i = 0; i < len && startIdx + i < numSamples; i++) {
      const t = i / sampleRate;
      const sig =
        (Math.sin(2 * Math.PI * 1650 * t) * 0.6 + Math.sin(2 * Math.PI * 3100 * t) * 0.4) *
        Math.exp(-t * 180) *
        amp;
      left[startIdx + i] += sig;
      right[startIdx + i] += sig;
    }
  };

  // Detect genre tone from overlays (Apple/Tech launch vs Editorial Documentary)
  const overlays = Array.isArray(timeline?.overlays) ? timeline.overlays : [];
  const isTechLaunch = overlays.some(
    (ov) =>
      typeof ov.render_code === "string" &&
      /fx\.(auroraBg|browserWindow|terminalCard|bentoGrid|cursor)/.test(ov.render_code)
  );

  // Optional subtle ambient pulse bed (warm editorial pad OR sleek Apple/Linear modern synth pulse)
  if (includeAmbientBed) {
    const chord = isTechLaunch
      ? [130.81, 196.0, 246.94, 329.63] // Cmaj9 sleek modern tech pad
      : [110.0, 164.81, 196.0, 261.63]; // Am7 documentary tension
    const beatPeriod = isTechLaunch ? 0.5 : 1.0;
    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const fadeIn = Math.min(1, t / 1.0);
      const fadeOut = Math.min(1, Math.max(0, (totalDur - t) / 1.6));
      const pulse = 0.72 + 0.28 * Math.sin(2 * Math.PI * (isTechLaunch ? 1.0 : 0.5) * t);
      let sL = 0;
      let sR = 0;
      for (let c = 0; c < chord.length; c++) {
        const f = chord[c];
        sL += Math.sin(2 * Math.PI * f * t + c * 0.7) * 0.017;
        sR += Math.sin(2 * Math.PI * (f * 1.0025) * t + c * 1.3) * 0.017;
      }
      const beatFrac = t % beatPeriod;
      const kick =
        Math.sin(2 * Math.PI * ((isTechLaunch ? 78 : 65) - 24 * beatFrac) * beatFrac) *
        Math.exp(-beatFrac * (isTechLaunch ? 18 : 14)) *
        0.045;
      left[i] += (sL * pulse + kick) * fadeIn * fadeOut;
      right[i] += (sR * pulse + kick) * fadeIn * fadeOut;
    }
  }

  // Trigger synced Foley SFX for every overlay & motion-graphic scene
  for (let i = 0; i < overlays.length; i++) {
    const ov = overlays[i];
    if (!ov || typeof ov !== "object") continue;
    const rawSt = Number(ov.timeline_start);
    const st = Number.isFinite(rawSt) && rawSt >= 0 ? Math.min(rawSt, totalDur) : 0;
    const rawOvDur = Number(ov.duration);
    const dur = Number.isFinite(rawOvDur) && rawOvDur > 0 ? clamp(rawOvDur, 0.5, MAX_DURATION_SEC) : 3;
    const code = typeof ov.render_code === "string" ? ov.render_code : "";
    if (ov.kind === "stinger_wipe") {
      addWhoosh(Math.max(0, st - 0.05), Math.min(0.55, dur * 0.7), 0.28, i % 2 === 0 ? -0.25 : 0.25);
    } else if (ov.kind === "kinetic_intro" || ov.kind === "chapter_bumper") {
      addSubImpact(st + 0.06, 0.3);
      addWhoosh(st, 0.38, 0.18, 0);
    } else if (ov.kind === "custom_canvas") {
      if (/fx\.stinger\s*\(\s*["']glitch_slice["']/.test(code)) {
        addGlitchZap(st + dur * 0.25, Math.min(0.35, dur * 0.5), 0.25);
      } else if (/fx\.stinger\s*\(\s*["'](whip_pan|film_burn|shutter_wipe|ink_sweep)["']/.test(code)) {
        addWhoosh(st + 0.02, Math.min(0.52, dur * 0.75), 0.32, i % 2 === 0 ? -0.35 : 0.35);
      } else if (/fx\.stinger\s*\(\s*["']paper_tear["']/.test(code)) {
        addPaperFlip(st + 0.05, 0.32);
        addPaperFlip(st + dur * 0.38, 0.26);
      } else if (/fx\.(terminalCard|cursor)/.test(code)) {
        addUiClick(st + 0.18, 0.22);
        addUiClick(st + dur * 0.45, 0.25);
        addDetentClick(st + dur * 0.72, 0.2, 920);
      } else if (/fx\.(bentoGrid|browserWindow)/.test(code)) {
        addSubImpact(st + 0.05, 0.26);
        addUiClick(st + dur * 0.32, 0.2);
        addUiClick(st + dur * 0.56, 0.2);
      } else {
        addPaperFlip(st + 0.04, 0.24);
        if (dur >= 3.5) {
          addDetentClick(st + dur * 0.35, 0.18, 720);
          addDetentClick(st + dur * 0.64, 0.22, 540);
        }
      }
      if (i > 0 && !/fx\.stinger/.test(code)) {
        addWhoosh(Math.max(0, st - 0.14), 0.34, 0.18, i % 2 === 0 ? -0.2 : 0.2);
      }
    } else {
      addDetentClick(st + 0.03, 0.14, 860);
    }
  }

  // Soft-clip limiter & write standard 16-bit PCM Stereo WAV
  const dataBytes = numSamples * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    const l = Number.isFinite(left[i]) ? Math.tanh(left[i]) : 0;
    const r = Number.isFinite(right[i]) ? Math.tanh(right[i]) : 0;
    buf.writeInt16LE(sanitizeSampleToInt16(l), off);
    buf.writeInt16LE(sanitizeSampleToInt16(r), off + 2);
    off += 4;
  }
  fs.writeFileSync(outWavPath, buf);
  return outWavPath;
}
