import fs from "node:fs";

/**
 * Pure deterministic stereo DSP synthesizer for CutGraph 3D Travel Wrapped films.
 * Generates an uplifting warm ambient-electronic travel score (Cadd9 -> Gmaj9 -> Am11 -> Fmaj9, 108 BPM)
 * with sparkling pentatonic marimba/kalimba plucks, soft felt kick, airy shaker, lush finale swell,
 * and subtle jet-whoosh / arrival-chime accents synced to major journey milestones.
 */
export function synthesizeTravelScoreWav(outWavPath, config) {
  const sr = 48000;
  const dur = Math.max(10, Number(config.durationSec) || 84);
  const totalSamples = Math.ceil(dur * sr);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const bpm = 108;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const introEnd = config.introEndSec ?? 5.0;
  const outroStart = config.outroStartSec ?? dur - 11.0;

  // Uplifting warm film progression: Cmaj9 -> Gmaj9 -> Am9 -> Fmaj9 (Hz)
  const chords = [
    [130.81, 196.0, 246.94, 293.66, 329.63], // Cmaj9
    [98.0, 196.0, 246.94, 293.66, 369.99],   // Gmaj9
    [110.0, 164.81, 220.0, 246.94, 329.63],  // Am9
    [87.31, 174.61, 220.0, 261.63, 329.63],  // Fmaj9
  ];
  const arpScale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66]; // C major pentatonic

  // Deterministic PRNG for silky filtered air/shaker/whoosh noise
  let seed = 918273;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  // 1. Lush warm evolving stereo chord pads + deep sub foundation
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sr;
    const barIdx = Math.floor(t / barSec);
    const barPos = (t % barSec) / barSec;
    const chord = chords[barIdx % chords.length];
    const nextChord = chords[(barIdx + 1) % chords.length];

    // Smooth crossfade at bar boundaries
    const xf = barPos > 0.92 ? (barPos - 0.92) / 0.08 : 0;
    // Emotional energy envelope: soft space opening -> steady travel lift -> grand finale bloom
    const openingSwell = Math.min(1, t / Math.max(1.5, introEnd));
    const finaleBoost =
      t >= outroStart
        ? 1 + 0.34 * Math.sin(Math.min(1, (t - outroStart) / 3.5) * (Math.PI / 2))
        : 1;
    const fadeOut = t > dur - 3.2 ? Math.max(0, (dur - t) / 3.2) : 1;
    const env = (0.45 + 0.55 * openingSwell) * finaleBoost * fadeOut;

    let padL = 0;
    let padR = 0;
    for (let n = 0; n < chord.length; n++) {
      const f = chord[n] * (1 - xf) + nextChord[n] * xf;
      const detune = n % 2 === 0 ? 1.0018 : 0.9982;
      const w = n === 0 ? 0.24 : 0.12;
      const s1 = Math.sin(2 * Math.PI * f * t) + 0.22 * Math.sin(4 * Math.PI * f * t);
      const s2 = Math.sin(2 * Math.PI * f * detune * t + n * 0.7);
      const pan = 0.25 + (n / (chord.length - 1)) * 0.5;
      padL += (s1 * (1 - pan) + s2 * pan) * w;
      padR += (s2 * (1 - pan) + s1 * pan) * w;
    }

    // Subtle shimmer octaves during finale
    if (t >= outroStart - 1.0) {
      const shEnv = Math.min(1, (t - (outroStart - 1.0)) / 2.2) * fadeOut;
      const sh = Math.sin(2 * Math.PI * 1046.5 * t) * 0.03 + Math.sin(2 * Math.PI * 1318.5 * t) * 0.025;
      padL += sh * shEnv;
      padR -= sh * shEnv * 0.7;
    }

    left[i] = padL * env * 0.42;
    right[i] = padR * env * 0.42;
  }

  // 2. Sparkling eighth-note kalimba/marimba arpeggio + soft felt kick + subtle shaker during journeys
  const stepSec = beatSec / 2;
  const totalSteps = Math.floor((dur - 1.5) / stepSec);
  const arpPattern = [0, 2, 3, 4, 2, 5, 3, 1];
  for (let step = 0; step < totalSteps; step++) {
    const t0 = step * stepSec;
    if (t0 < introEnd * 0.55) continue;
    const isFinale = t0 >= outroStart;
    const stepAmp = isFinale ? 0.11 : t0 < introEnd ? 0.09 : 0.18;
    const freq = arpScale[arpPattern[step % arpPattern.length] + (step % 16 >= 12 ? 1 : 0)] ?? 659.25;
    const pan = step % 2 === 0 ? 0.32 : 0.68;
    const noteLen = Math.floor(0.45 * sr);
    const startIdx = Math.floor(t0 * sr);

    for (let k = 0; k < noteLen && startIdx + k < totalSamples; k++) {
      const dt = k / sr;
      const a = Math.min(1, dt / 0.004) * Math.exp(-dt * 9.5);
      const val =
        (Math.sin(2 * Math.PI * freq * dt) + 0.25 * Math.sin(4 * Math.PI * freq * dt) * Math.exp(-dt * 18)) *
        a *
        stepAmp;
      left[startIdx + k] += val * (1 - pan);
      right[startIdx + k] += val * pan;
    }

    // Soft felt kick on beats 1 & 3 during active journeys
    if (!isFinale && t0 >= introEnd && step % 4 === 0) {
      const kickLen = Math.floor(0.18 * sr);
      for (let k = 0; k < kickLen && startIdx + k < totalSamples; k++) {
        const dt = k / sr;
        const f = 52 + 88 * Math.exp(-dt * 34);
        const a = Math.exp(-dt * 18) * 0.24;
        const v = Math.sin(2 * Math.PI * f * dt) * a;
        left[startIdx + k] += v;
        right[startIdx + k] += v;
      }
    }

    // Delicate off-beat air shaker
    if (!isFinale && t0 >= introEnd && step % 2 === 1) {
      const shLen = Math.floor(0.055 * sr);
      let prev = 0;
      for (let k = 0; k < shLen && startIdx + k < totalSamples; k++) {
        const dt = k / sr;
        const n = rand();
        const hp = n - prev * 0.85;
        prev = n;
        const v = hp * Math.exp(-dt * 55) * 0.025;
        left[startIdx + k] += v * 0.7;
        right[startIdx + k] += v * 0.9;
      }
    }
  }

  // 3. Subtle Transport SFX: airy jet swell on long-haul flights + warm bell chime on finale reveal
  const legs = Array.isArray(config.legs) ? config.legs : [];
  for (const leg of legs) {
    if (leg.mode === "Flight" && leg.distanceKm >= 2600 && !leg.isGapConnector) {
      const startIdx = Math.floor(Math.max(0, leg.startSec) * sr);
      const len = Math.floor(0.65 * sr);
      let lp = 0;
      for (let k = 0; k < len && startIdx + k < totalSamples; k++) {
        const dt = k / sr;
        const u = dt / 0.65;
        const env = Math.sin(Math.PI * u) ** 2 * 0.08;
        lp = lp * 0.92 + rand() * 0.08;
        const v = lp * env;
        left[startIdx + k] += v * (1 - u * 0.35);
        right[startIdx + k] += v * (0.65 + u * 0.35);
      }
    }
  }

  // Warm resonant crystalline chord chime at Grand Finale reveal
  const finIdx = Math.floor(outroStart * sr);
  const finNotes = [523.25, 659.25, 783.99, 1046.5];
  for (let ni = 0; ni < finNotes.length; ni++) {
    const f = finNotes[ni];
    const offset = Math.floor(ni * 0.08 * sr);
    const len = Math.floor(2.6 * sr);
    for (let k = 0; k < len && finIdx + offset + k < totalSamples; k++) {
      const dt = k / sr;
      const a = Math.min(1, dt / 0.015) * Math.exp(-dt * 1.9) * 0.095;
      const v = Math.sin(2 * Math.PI * f * dt) * a;
      left[finIdx + offset + k] += v * (ni % 2 === 0 ? 0.75 : 0.45);
      right[finIdx + offset + k] += v * (ni % 2 === 0 ? 0.45 : 0.75);
    }
  }

  // Broadcast-grade RMS makeup + soft-knee bus limiter targeting ~ -16.5 dB mean / -1.2 dB true peak
  let sumSq = 0;
  let peak = 0.001;
  for (let i = 0; i < totalSamples; i++) {
    const al = Math.abs(left[i]);
    const ar = Math.abs(right[i]);
    peak = Math.max(peak, al, ar);
    sumSq += left[i] * left[i] + right[i] * right[i];
  }
  const rms = Math.sqrt(sumSq / (2 * totalSamples)) || 0.01;
  const targetRms = 0.158; // ~ -16.0 dBFS broadcast warmth
  const makeup = Math.min(2.6, Math.max(1.0, targetRms / rms));

  const dataBytes = totalSamples * 4; // 2 channels * 2 bytes
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);

  let pos = 44;
  const ceiling = 0.87; // -1.2 dBFS peak ceiling
  for (let i = 0; i < totalSamples; i++) {
    const l = Math.tanh(left[i] * makeup) * ceiling;
    const r = Math.tanh(right[i] * makeup) * ceiling;
    buf.writeInt16LE(Math.round(l * 32767), pos);
    buf.writeInt16LE(Math.round(r * 32767), pos + 2);
    pos += 4;
  }

  fs.writeFileSync(outWavPath, buf);
  return { wavPath: outWavPath, durationSec: dur };
}
