import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Deterministic 48 kHz 16-bit stereo Procedural Motion-Design SFX & Foley Synthesizer.
 *
 * Lets the OpenVideo Director Agent score frame-accurate sound effects locked to the
 * exact millisecond of `custom_canvas` physics bounces, shape morphs, stepped wipes,
 * UI cursor clicks, keyboard taps, rhythmic ticks, and particle vortex swells.
 *
 * Zero external dependencies — outputs a real WAV file placed directly on Track A3+
 * so live 60fps Web Audio Preview AND 1080p FFmpeg MP4 Export stay 100% bit-identical.
 */

const SAMPLE_RATE = 48_000;
const MIN_DURATION_SEC = 1;
const MAX_DURATION_SEC = 600;

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function sanitizeSampleToInt16(sample) {
  const safe = Number.isFinite(sample) ? clamp(sample, -1, 1) : 0;
  return Math.max(-32768, Math.min(32767, Math.round(safe * 32767)));
}

/** Deterministic PRNG (Mulberry32) so identical cue sheets synthesize identical waveforms. */
function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Simple 1-pole lowpass/highpass helper over a mono buffer. */
function onePoleLP(buf, cutoffHz) {
  const rc = 1 / (2 * Math.PI * Math.max(20, cutoffHz));
  const dt = 1 / SAMPLE_RATE;
  const alpha = dt / (rc + dt);
  let y = 0;
  for (let i = 0; i < buf.length; i++) {
    y += alpha * (buf[i] - y);
    buf[i] = y;
  }
}

function onePoleHP(buf, cutoffHz) {
  const rc = 1 / (2 * Math.PI * Math.max(20, cutoffHz));
  const dt = 1 / SAMPLE_RATE;
  const alpha = rc / (rc + dt);
  let y = 0;
  let prevX = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    y = alpha * (y + x - prevX);
    prevX = x;
    buf[i] = y;
  }
}

/**
 * Render a single procedural motion SFX cue into a mono Float32Array.
 * Supported kinds:
 * - "bounce" / "boing" : elastic squash-and-stretch floor impact with resonant upward pitch spring
 * - "thump" / "sub_hit": deep punchy cinema sub-bass impact drop
 * - "pop" / "morph"    : crisp liquid/marimba bubble pop for shape morphs & callout appearances
 * - "tick" / "click"   : ultra-clean studio wood/clock transient for frame rulers, timing & rhythm beats
 * - "key_tap" / "ui_click": tactile mechanical keyboard / macOS UI click
 * - "whoosh" / "wipe"  : airy filtered noise sweep for stepped wipes, slides & cuts
 * - "riser" / "swell"  : ascending harmonic shimmer + filtered noise build for particle emergence/vortex
 * - "chime" / "resolve": warm major-9th crystalline studio resolve chord
 * - "glitch"           : crisp micro-stutter digital burst
 */
function renderCueMono(cue, seedIdx) {
  const kind = String(cue.kind || "pop").toLowerCase().trim();
  const pitch = clamp(finiteOr(cue.pitch, 1.0), 0.35, 3.0);
  const gain = clamp(finiteOr(cue.gain, 0.85), 0.05, 1.5);
  const safeTimeSec = clamp(finiteOr(cue.time_sec, 0), 0, MAX_DURATION_SEC);
  const rng = makeRng(1337 + seedIdx * 7919 + Math.round(safeTimeSec * 1000));

  const defaultDur =
    kind === "room_tone"
      ? 3.0
      : kind === "riser" || kind === "swell"
      ? 1.4
      : kind === "chime" || kind === "resolve"
      ? 1.15
      : kind === "whoosh" || kind === "wipe"
      ? 0.38
      : kind === "page_turn"
      ? 0.28
      : kind === "thump" || kind === "sub_hit"
      ? 0.42
      : kind === "bounce" || kind === "boing"
      ? 0.28
      : kind === "shutter"
      ? 0.14
      : kind === "pop" || kind === "morph"
      ? 0.16
      : kind === "glitch"
      ? 0.14
      : 0.075; // tick / click / key_tap / ui_click

  const maxCueDur = kind === "room_tone" ? 30.0 : 4.0;
  const dur = clamp(finiteOr(cue.duration_sec, defaultDur), 0.03, maxCueDur);
  const n = Math.max(1, Math.round(dur * SAMPLE_RATE));
  const out = new Float32Array(n);

  if (kind === "bounce" || kind === "boing") {
    // Physical squash-and-stretch impact: low punch transient + quick upward elastic pitch spring
    let phase = 0;
    let phase2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const u = t / dur;
      // Pitch starts compressed low, snaps upward on rebound, then settles
      const f0 = (115 + 165 * (1 - Math.exp(-t * 28)) * Math.exp(-t * 3.5)) * pitch;
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      phase2 += (2 * Math.PI * f0 * 2.02) / SAMPLE_RATE;
      const env = Math.min(1, t / 0.004) * Math.exp(-t * 14.5) * (1 - u * 0.25);
      const clickNoise = t < 0.012 ? (rng() * 2 - 1) * Math.exp(-t * 260) * 0.28 : 0;
      const body = Math.sin(phase) * 0.78 + Math.sin(phase2) * 0.22 * Math.exp(-t * 22);
      out[i] = (body * env + clickNoise) * gain;
    }
  } else if (kind === "thump" || kind === "sub_hit") {
    // Deep cinematic sub drop + soft air transient
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const f0 = (38 + 130 * Math.exp(-t * 26)) * pitch;
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      const env = Math.min(1, t / 0.004) * Math.exp(-t * 8.5);
      const punch = t < 0.018 ? (rng() * 2 - 1) * Math.exp(-t * 180) * 0.22 : 0;
      out[i] = (Math.tanh(Math.sin(phase) * 1.35) * env * 0.85 + punch) * gain;
    }
  } else if (kind === "pop" || kind === "morph") {
    // Crisp tactile bubble / marimba morph pop
    let phase = 0;
    let phase2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const f0 = (260 + 440 * Math.exp(-t * 42)) * pitch;
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      phase2 += (2 * Math.PI * f0 * 2.756) / SAMPLE_RATE;
      const env = Math.min(1, t / 0.003) * Math.exp(-t * 26);
      out[i] = (Math.sin(phase) * 0.8 + Math.sin(phase2) * 0.2 * Math.exp(-t * 50)) * env * gain;
    }
  } else if (kind === "tick" || kind === "click") {
    // Ultra-crisp studio rhythm tick / frame-ruler click (woodblock-meets-DAW metronome)
    let phase = 0;
    let phase2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const f0 = 980 * pitch;
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      phase2 += (2 * Math.PI * f0 * 2.41) / SAMPLE_RATE;
      const env = Math.min(1, t / 0.0012) * Math.exp(-t * 85);
      const snap = t < 0.005 ? (rng() * 2 - 1) * Math.exp(-t * 520) * 0.35 : 0;
      out[i] = ((Math.sin(phase) * 0.72 + Math.sin(phase2) * 0.28) * env + snap) * gain;
    }
  } else if (kind === "key_tap" || kind === "ui_click") {
    // Tactile macOS / mechanical switch tap
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const f0 = (kind === "key_tap" ? 640 : 1280) * pitch;
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      const env = Math.min(1, t / 0.001) * Math.exp(-t * 115);
      const click = (rng() * 2 - 1) * Math.exp(-t * 320) * 0.55;
      out[i] = (Math.sin(phase) * 0.45 * env + click * 0.55) * gain;
    }
    onePoleHP(out, 220);
  } else if (kind === "whoosh" || kind === "wipe") {
    // Smooth silky bandpass-sculpted noise whoosh peaking near 45% of duration
    const noise = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const env = Math.sin(Math.PI * Math.pow(u, 0.85));
      noise[i] = (rng() * 2 - 1) * env * env;
    }
    onePoleLP(noise, 1800 * pitch);
    onePoleHP(noise, 180 * pitch);
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const f0 = (140 + 280 * Math.sin(Math.PI * u)) * pitch;
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      const env = Math.sin(Math.PI * u);
      out[i] = (noise[i] * 1.45 + Math.sin(phase) * 0.14 * env * env) * gain;
    }
  } else if (kind === "riser" || kind === "swell") {
    // Ascending harmonic vortex shimmer + rising air swell
    const noise = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const env = Math.pow(u, 1.8) * (u > 0.92 ? (1 - u) / 0.08 : 1);
      noise[i] = (rng() * 2 - 1) * env;
    }
    onePoleLP(noise, 2400 * pitch);
    onePoleHP(noise, 260);
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const env = Math.pow(u, 1.5) * (u > 0.93 ? (1 - u) / 0.07 : 1);
      const base = (130 + 390 * u * u) * pitch;
      p1 += (2 * Math.PI * base) / SAMPLE_RATE;
      p2 += (2 * Math.PI * base * 1.5) / SAMPLE_RATE;
      p3 += (2 * Math.PI * base * 2.01) / SAMPLE_RATE;
      const tonal = (Math.sin(p1) * 0.45 + Math.sin(p2) * 0.3 + Math.sin(p3) * 0.2) * env;
      out[i] = (tonal * 0.6 + noise[i] * 0.85) * gain;
    }
  } else if (kind === "chime" || kind === "resolve") {
    // Warm Apple/Linear studio resolve chord (root + fifth + major 9th + octave)
    const freqs = [329.63, 493.88, 659.25, 739.99].map((f) => f * pitch);
    const phases = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const attack = Math.min(1, t / 0.012);
      const decay = Math.exp(-t * 3.1);
      let sum = 0;
      for (let k = 0; k < freqs.length; k++) {
        phases[k] += (2 * Math.PI * freqs[k]) / SAMPLE_RATE;
        const detuneEnv = Math.exp(-t * (2.6 + k * 0.65));
        sum += Math.sin(phases[k]) * (k === 0 ? 0.4 : 0.22) * detuneEnv;
      }
      out[i] = sum * attack * decay * gain;
    }
  } else if (kind === "shutter") {
    // Mechanical DSLR/film camera shutter double-click (curtain open + close ~38ms later)
    const click2T = Math.min(dur * 0.45, 0.038);
    let p1 = 0;
    let p2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      p1 += (2 * Math.PI * 1650 * pitch) / SAMPLE_RATE;
      p2 += (2 * Math.PI * 2280 * pitch) / SAMPLE_RATE;
      const e1 = Math.min(1, t / 0.0008) * Math.exp(-t * 145);
      const t2 = Math.max(0, t - click2T);
      const e2 = t >= click2T ? Math.min(1, t2 / 0.0008) * Math.exp(-t2 * 165) * 0.78 : 0;
      const noise = (rng() * 2 - 1) * (e1 * 0.65 + e2 * 0.55);
      const metal = Math.sin(p1) * e1 * 0.32 + Math.sin(p2) * e2 * 0.28;
      out[i] = (noise + metal) * gain;
    }
    onePoleHP(out, 380);
  } else if (kind === "page_turn") {
    // Organic textured paper / card flip rustle with dual-peak friction envelope
    const noise = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const env = Math.sin(Math.PI * u) * (0.65 + 0.35 * Math.sin(Math.PI * 3 * u));
      noise[i] = (rng() * 2 - 1) * env;
    }
    onePoleLP(noise, 3400 * pitch);
    onePoleHP(noise, 480 * pitch);
    for (let i = 0; i < n; i++) {
      out[i] = noise[i] * 0.92 * gain;
    }
  } else if (kind === "room_tone") {
    // Ultra-subtle warm studio room ambience bed (-34 dBFS nominal) so graphic cuts never sit in sterile silence
    const noise = new Float32Array(n);
    const fadeSec = Math.min(0.45, dur * 0.25);
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const fadeIn = Math.min(1, t / Math.max(0.02, fadeSec));
      const fadeOut = Math.min(1, (dur - t) / Math.max(0.02, fadeSec));
      noise[i] = (rng() * 2 - 1) * fadeIn * fadeOut;
    }
    onePoleLP(noise, 420 * pitch);
    onePoleHP(noise, 55);
    for (let i = 0; i < n; i++) {
      out[i] = noise[i] * 0.032 * gain;
    }
  } else if (kind === "glitch") {
    // Crisp quantized digital micro-burst
    const stepSamples = Math.max(12, Math.round((SAMPLE_RATE / 900) / pitch));
    let held = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      if (i % stepSamples === 0) {
        held = (rng() * 2 - 1) * (rng() > 0.35 ? 1 : 0.15);
      }
      const env = Math.sin(Math.PI * u);
      out[i] = held * env * 0.65 * gain;
    }
    onePoleHP(out, 320);
  } else {
    // Fallback soft pop
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const f0 = (320 + 240 * Math.exp(-t * 35)) * pitch;
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      out[i] = Math.sin(phase) * Math.min(1, t / 0.003) * Math.exp(-t * 24) * gain;
    }
  }

  return out;
}

function encodeWavStereo16(left, right) {
  const numFrames = left.length;
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * numChannels * bytesPerSample, 28);
  buf.writeUInt16LE(numChannels * bytesPerSample, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    // Soft-clip master bus at -0.5 dBFS so layered SFX never harshly clip
    const l = Number.isFinite(left[i]) ? Math.tanh(left[i] * 0.94) : 0;
    const r = Number.isFinite(right[i]) ? Math.tanh(right[i] * 0.94) : 0;
    buf.writeInt16LE(sanitizeSampleToInt16(l), offset);
    buf.writeInt16LE(sanitizeSampleToInt16(r), offset + 2);
    offset += 4;
  }
  return buf;
}

/**
 * Lightweight stereo early-reflection room glue (4 prime-length damped comb taps).
 * Keeps dry transients razor-sharp while placing cues in a cohesive studio space.
 */
function applyStereoRoomGlue(left, right, wetAmount) {
  const wet = clamp(Number(wetAmount) || 0, 0, 0.55);
  if (wet <= 0.005) return;
  const delaysL = [677, 1117, 1699, 2381];
  const delaysR = [733, 1213, 1789, 2503];
  const gains = [0.42, 0.34, 0.26, 0.19];
  const damp = 0.38;
  const len = left.length;
  const wetL = new Float32Array(len);
  const wetR = new Float32Array(len);

  for (let c = 0; c < delaysL.length; c++) {
    const dL = delaysL[c];
    const dR = delaysR[c];
    const g = gains[c];
    let lpL = 0;
    let lpR = 0;
    for (let i = 0; i < len; i++) {
      const srcL = i >= dL ? left[i - dL] + wetL[i - dL] * 0.32 : 0;
      const srcR = i >= dR ? right[i - dR] + wetR[i - dR] * 0.32 : 0;
      lpL += (srcL - lpL) * (1 - damp);
      lpR += (srcR - lpR) * (1 - damp);
      wetL[i] += (lpL * 0.8 + lpR * 0.2) * g;
      wetR[i] += (lpR * 0.8 + lpL * 0.2) * g;
    }
  }

  for (let i = 0; i < len; i++) {
    left[i] += wetL[i] * wet;
    right[i] += wetR[i] * wet;
  }
}

/**
 * Synthesize a timestamped procedural SFX stem WAV into `<projectDir>/audio/`.
 *
 * @param {{ projectDir: string, name?: string, durationSec?: number, roomReverb?: number, cues: Array<{ time_sec: number, kind: string, pitch?: number, gain?: number, duration_sec?: number, pan?: number }> }} opts
 */
export function synthesizeSfxTrack({ projectDir, name, durationSec, roomReverb = 0.14, cues }) {
  if (!Array.isArray(cues) || cues.length === 0) {
    throw new Error("synthesizeSfxTrack requires at least one cue");
  }
  const reverbWet = clamp(finiteOr(roomReverb, 0.14), 0, 0.55);
  const normalizedCues = cues
    .slice(0, 128)
    .map((c) => {
      const kind = String(c?.kind || "pop").toLowerCase().trim();
      const maxDur = kind === "room_tone" ? 30.0 : 4.0;
      return {
        time_sec: clamp(finiteOr(c?.time_sec, 0), 0, MAX_DURATION_SEC),
        kind,
        pitch: clamp(finiteOr(c?.pitch, 1.0), 0.35, 3.0),
        gain: clamp(finiteOr(c?.gain, 0.85), 0.05, 1.5),
        duration_sec:
          c?.duration_sec !== undefined && c?.duration_sec !== null
            ? clamp(finiteOr(c.duration_sec, 0.2), 0.03, maxDur)
            : undefined,
        pan: clamp(finiteOr(c?.pan, 0), -1, 1),
      };
    })
    .sort((a, b) => a.time_sec - b.time_sec);

  const renderedCues = normalizedCues.map((cue, idx) => ({
    cue,
    mono: renderCueMono(cue, idx),
  }));

  const rawDur = Number(durationSec);
  const tailPad = reverbWet > 0.02 ? 0.45 : 0.15;
  let maxEndSec =
    Number.isFinite(rawDur) && rawDur > 0 ? clamp(rawDur, MIN_DURATION_SEC, MAX_DURATION_SEC) : MIN_DURATION_SEC;
  for (const { cue, mono } of renderedCues) {
    const end = cue.time_sec + mono.length / SAMPLE_RATE + tailPad;
    if (Number.isFinite(end) && end > maxEndSec) maxEndSec = end;
  }
  maxEndSec = clamp(Math.ceil(maxEndSec * 10) / 10, MIN_DURATION_SEC, MAX_DURATION_SEC);

  const totalSamples = Math.max(SAMPLE_RATE * MIN_DURATION_SEC, Math.round(maxEndSec * SAMPLE_RATE));
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  for (const { cue, mono } of renderedCues) {
    const startIdx = Math.round(cue.time_sec * SAMPLE_RATE);
    // Equal-power stereo pan (-1 left .. +1 right)
    const angle = ((cue.pan + 1) * Math.PI) / 4;
    const gL = Math.cos(angle);
    const gR = Math.sin(angle);
    for (let i = 0; i < mono.length; i++) {
      const dst = startIdx + i;
      if (dst >= totalSamples) break;
      const sample = mono[i];
      left[dst] += sample * gL;
      right[dst] += sample * gR;
    }
  }

  applyStereoRoomGlue(left, right, reverbWet);

  const audioDir = path.join(projectDir, "audio");
  fs.mkdirSync(audioDir, { recursive: true });
  const slug = String(name || "motion_sfx")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36) || "motion_sfx";
  const filename = `${slug}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.wav`;
  const outPath = path.join(audioDir, filename);
  const wavBuf = encodeWavStereo16(left, right);
  fs.writeFileSync(outPath, wavBuf);

  return {
    path: outPath,
    filename,
    duration_sec: Math.round((totalSamples / SAMPLE_RATE) * 100) / 100,
    cue_count: normalizedCues.length,
    sample_rate: SAMPLE_RATE,
  };
}
