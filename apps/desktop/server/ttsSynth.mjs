import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { parseSafeBaseUrl, safeFetch } from "./safeFetch.mjs";
import { loadUserSettingsRaw } from "./settingsStore.mjs";

const STANDARD_LOCAL_TTS_PORTS = new Set([
  "11434",
  "1234",
  "8317",
  "8000",
  "8080",
  "8787",
  "8880",
  "11435",
  "5002",
  "9000",
]);

function collectConfiguredTtsLocalOrigins(provider) {
  const origins = new Set();
  try {
    const settings = loadUserSettingsRaw();
    const candidates = [
      settings?.audio?.ttsBaseUrl,
      settings?.audio?.ttsProviders?.[provider]?.baseUrl,
    ];
    if (provider === "openai_compat") {
      candidates.push(settings?.ai?.baseUrl, process.env.OPENAI_BASE_URL);
    }
    for (const c of candidates) {
      if (typeof c !== "string" || !c.trim()) continue;
      try {
        origins.add(new URL(c.trim()).origin.toLowerCase());
      } catch {
        // ignore invalid configured URL
      }
    }
  } catch {
    // ignore settings read errors
  }
  return origins;
}

export function resolveSafeTtsBaseUrl(rawUrl, defaultUrl) {
  const info = parseSafeBaseUrl(rawUrl, defaultUrl);
  if (!info) return null;
  return info;
}

function buildTtsFetchOpts(provider, baseInfo, { timeoutMs, maxBytes }) {
  const serverPort = Number(process.env.STUDIO_API_PORT || 4242);
  const configuredOrigins = collectConfiguredTtsLocalOrigins(provider);

  if (provider === "openai_compat") {
    return {
      allowLocalhost: true,
      serverPort,
      timeoutMs,
      maxBytes,
      validateHop: (hopCheck) => {
        if (hopCheck.isLoopback) {
          const isStdPort = STANDARD_LOCAL_TTS_PORTS.has(String(hopCheck.port));
          if (!configuredOrigins.has(hopCheck.parsed.origin.toLowerCase()) && !isStdPort) {
            const err = new Error(
              `Blocked loopback target on non-standard port ${hopCheck.port} (configure this origin in Settings to allow it)`
            );
            err.statusCode = 403;
            err.code = "SSRF_LOOPBACK_PORT";
            throw err;
          }
        }
      },
    };
  }

  // Cloud-only providers (gemini, elevenlabs, fish_audio): disallow loopback unless the origin
  // explicitly matches a user-configured local origin in settings.json.
  const allowConfiguredLocal = configuredOrigins.has(baseInfo.origin);
  return {
    allowLocalhost: allowConfiguredLocal,
    serverPort,
    timeoutMs,
    maxBytes,
    validateHop: (hopCheck) => {
      if (hopCheck.isLoopback && !configuredOrigins.has(hopCheck.parsed.origin.toLowerCase())) {
        const err = new Error(
          `Blocked loopback outbound target for ${provider} (configure this origin in Settings to allow it)`
        );
        err.statusCode = 403;
        err.code = "SSRF_LOOPBACK";
        throw err;
      }
    },
  };
}

const execFileAsync = promisify(execFile);

export const VALID_TTS_PROVIDERS = [
  "gemini",
  "openai_compat",
  "elevenlabs",
  "fish_audio",
  "edge",
  "macos",
];

const VALID_PROVIDER_SET = new Set(VALID_TTS_PROVIDERS);

export const GEMINI_TTS_MODELS = [
  "gemini-2.5-flash-preview-tts",
  "gemini-2.5-pro-preview-tts",
];

export const GEMINI_TTS_VOICES = [
  { value: "Kore", label: "Kore", meta: "Firm · Clear" },
  { value: "Puck", label: "Puck", meta: "Upbeat · Conversational" },
  { value: "Charon", label: "Charon", meta: "Informative · Documentary" },
  { value: "Zephyr", label: "Zephyr", meta: "Bright · Warm" },
  { value: "Fenrir", label: "Fenrir", meta: "Excitable · Energetic" },
  { value: "Aoede", label: "Aoede", meta: "Breezy · Natural" },
  { value: "Leda", label: "Leda", meta: "Youthful · Crisp" },
  { value: "Orus", label: "Orus", meta: "Firm · Authoritative" },
  { value: "Sulafat", label: "Sulafat", meta: "Warm · Storytelling" },
  { value: "Achernar", label: "Achernar", meta: "Soft · Calm" },
  { value: "Algenib", label: "Algenib", meta: "Gravelly · Deep" },
  { value: "Callirrhoe", label: "Callirrhoe", meta: "Easy-going · Vlog" },
  { value: "Enceladus", label: "Enceladus", meta: "Breathy · Intimate" },
  { value: "Gacrux", label: "Gacrux", meta: "Mature · Editorial" },
  { value: "Iapetus", label: "Iapetus", meta: "Clear · Explainer" },
  { value: "Umbriel", label: "Umbriel", meta: "Easy-going · Calm" },
  { value: "Vindemiatrix", label: "Vindemiatrix", meta: "Gentle · Reflective" },
  { value: "Schedar", label: "Schedar", meta: "Even · Balanced" },
];

export const OPENAI_TTS_MODELS = ["gpt-4o-mini-tts", "tts-1-hd", "tts-1"];

export const OPENAI_TTS_VOICES = [
  { value: "nova", label: "Nova", meta: "Warm · Natural" },
  { value: "alloy", label: "Alloy", meta: "Neutral · Balanced" },
  { value: "onyx", label: "Onyx", meta: "Deep · Narrator" },
  { value: "echo", label: "Echo", meta: "Clear · Male" },
  { value: "fable", label: "Fable", meta: "Expressive · Story" },
  { value: "shimmer", label: "Shimmer", meta: "Bright · Crisp" },
  { value: "ash", label: "Ash", meta: "Conversational" },
  { value: "coral", label: "Coral", meta: "Friendly · Warm" },
  { value: "sage", label: "Sage", meta: "Calm · Measured" },
];

export const ELEVENLABS_DEFAULT_MODELS = [
  "eleven_multilingual_v2",
  "eleven_turbo_v2_5",
  "eleven_flash_v2_5",
  "eleven_v3",
];

export const FISH_AUDIO_DEFAULT_MODELS = [
  "s3-pro",
  "s2.1-pro",
  "s1",
  "speech-1.6",
  "speech-1.5",
];

export const EDGE_FEATURED_VOICES = [
  { value: "en-US-AvaMultilingualNeural", label: "Ava (Multilingual)", meta: "EN / ZH · Female" },
  { value: "en-US-AndrewMultilingualNeural", label: "Andrew (Multilingual)", meta: "EN / ZH · Male" },
  { value: "en-US-BrianMultilingualNeural", label: "Brian (Narrator)", meta: "EN / ZH · Warm" },
  { value: "en-US-EmmaMultilingualNeural", label: "Emma (Multilingual)", meta: "EN / ZH · Clear" },
  { value: "en-GB-SoniaNeural", label: "Sonia (UK)", meta: "en-GB · Crisp" },
  { value: "en-GB-RyanNeural", label: "Ryan (UK)", meta: "en-GB · Narrator" },
  { value: "zh-CN-XiaoxiaoNeural", label: "Xiaoxiao (晓晓)", meta: "zh-CN · Female" },
  { value: "zh-CN-YunxiNeural", label: "Yunxi (云希)", meta: "zh-CN · Male" },
  { value: "zh-CN-YunjianNeural", label: "Yunjian (云健)", meta: "zh-CN · Documentary" },
];

const EDGE_NEURAL_VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/;
const OPENAI_VOICE_SET = new Set(OPENAI_TTS_VOICES.map((v) => v.value));

export function hasCjk(text) {
  return /[\u4e00-\u9fff]/.test(String(text || ""));
}

export function formatEngineLabel(provider) {
  switch (provider) {
    case "gemini":
      return "Gemini Native TTS";
    case "openai_compat":
    case "openai":
      return "OpenAI-Compatible TTS";
    case "elevenlabs":
      return "ElevenLabs";
    case "fish_audio":
      return "Fish Audio";
    case "edge":
    case "edge-neural":
      return "Microsoft Edge Neural";
    case "macos":
    case "macos-say":
      return process.platform === "darwin" ? "macOS Offline" : "eSpeak Offline";
    case "espeak":
      return "eSpeak Offline";
    default:
      return String(provider || "TTS");
  }
}

export function normalizeTtsProvider(provider, legacyVoice = "") {
  const raw = String(provider || "").trim().toLowerCase();
  if (raw) {
    if (raw === "openai") return "openai_compat";
    if (raw === "edge-neural") return "edge";
    if (raw === "local" || raw === "macos-say" || raw === "espeak") return "macos";
    if (VALID_PROVIDER_SET.has(raw)) return raw;
    const err = new Error(
      `Unsupported voiceover provider "${provider}". Choose one of: ${VALID_TTS_PROVIDERS.join(", ")}.`
    );
    err.statusCode = 400;
    throw err;
  }
  // Legacy fallback inference ONLY when no explicit provider field was supplied
  const v = String(legacyVoice || "").trim();
  const lower = v.toLowerCase();
  if (!v || lower === "auto" || EDGE_NEURAL_VOICE_RE.test(v)) return "edge";
  if (OPENAI_VOICE_SET.has(lower)) return "openai_compat";
  return "macos";
}

function makeProviderError(provider, message, statusCode = 502) {
  const err = new Error(`${formatEngineLabel(provider)}: ${message}`);
  err.statusCode = statusCode;
  return err;
}

async function readHttpErrorMessage(res) {
  try {
    const raw = await res.text();
    if (!raw) return `HTTP ${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(raw);
      const msg =
        parsed?.error?.message ||
        parsed?.detail?.message ||
        (typeof parsed?.detail === "string" ? parsed.detail : "") ||
        parsed?.message ||
        raw;
      return `HTTP ${res.status}: ${String(msg).slice(0, 260)}`;
    } catch {
      return `HTTP ${res.status}: ${raw.slice(0, 260)}`;
    }
  } catch {
    return `HTTP ${res.status} ${res.statusText}`;
  }
}

export function speedToEdgeRate(speed = 1.0) {
  const clamped = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  const pct = Math.round((clamped - 1.0) * 100);
  return `${pct >= 0 ? "+" : ""}${pct}%`;
}

export function pickEdgeVoice(text, requestedVoice = "") {
  const v = String(requestedVoice || "").trim();
  if (EDGE_NEURAL_VOICE_RE.test(v)) return v;
  const male = /^(male|narrator|onyx|echo|fable)$/i.test(v) || /andrew|brian|ryan|yunxi|yunjian/i.test(v);
  if (hasCjk(text)) {
    return male ? "zh-CN-YunxiNeural" : "zh-CN-XiaoxiaoNeural";
  }
  return male ? "en-US-AndrewMultilingualNeural" : "en-US-AvaMultilingualNeural";
}

export function pickMacVoice(text, requestedVoice = "") {
  const v = String(requestedVoice || "").trim();
  if (v && v.toLowerCase() !== "auto" && !EDGE_NEURAL_VOICE_RE.test(v)) {
    return v;
  }
  if (hasCjk(text)) return "Tingting";
  return "Samantha";
}

/**
 * Wrap raw signed 16-bit little-endian PCM bytes into a standard 44-byte RIFF/WAV buffer.
 */
export function pcm16ToWavBuffer(pcmBuffer, sampleRate = 24000, numChannels = 1) {
  const byteRate = sampleRate * numChannels * 2;
  const blockAlign = numChannels * 2;
  const dataSize = pcmBuffer.byteLength;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // BitsPerSample
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function isLocalhostUrl(url) {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(url || "").trim());
}

/**
 * Group ordered narration cues into natural scene/paragraph chunks so TTS models
 * preserve natural prosody across sentences instead of resetting cadence on every line.
 */
export function groupSegmentsIntoSceneChunks(
  segments,
  { maxCharsPerChunk = 420, maxSegmentsPerChunk = 6, sceneGapThresholdSec = 0.85 } = {}
) {
  const clean = (Array.isArray(segments) ? segments : [])
    .map((seg, idx) => ({
      index: idx,
      text: String(seg?.text || "").trim(),
      start_sec: Math.max(0, Number(seg?.start_sec ?? seg?.start ?? 0) || 0),
      voice: seg?.voice ? String(seg.voice).trim() : "",
    }))
    .filter((s) => s.text.length > 0);

  if (clean.length === 0) return [];

  const chunks = [];
  let current = [clean[0]];
  let currentChars = clean[0].text.length;

  const estimateSec = (txt) => {
    const cjk = hasCjk(txt);
    return Math.max(0.8, cjk ? txt.length / 4.2 : txt.split(/\s+/).length / 2.6);
  };

  for (let i = 1; i < clean.length; i++) {
    const prev = current[current.length - 1];
    const next = clean[i];
    const sameVoice = prev.voice === next.voice;
    const prevEstEnd = prev.start_sec + estimateSec(prev.text);
    const explicitSceneGap =
      next.start_sec > 0 && prev.start_sec >= 0 && next.start_sec - prevEstEnd > sceneGapThresholdSec;
    const wouldExceed =
      current.length >= maxSegmentsPerChunk || currentChars + next.text.length + 1 > maxCharsPerChunk;

    if (!sameVoice || explicitSceneGap || wouldExceed) {
      chunks.push({
        start_sec: current[0].start_sec,
        voice: current[0].voice,
        segments: current,
        text: joinChunkTexts(current.map((s) => s.text)),
      });
      current = [next];
      currentChars = next.text.length;
    } else {
      current.push(next);
      currentChars += next.text.length + 1;
    }
  }

  chunks.push({
    start_sec: current[0].start_sec,
    voice: current[0].voice,
    segments: current,
    text: joinChunkTexts(current.map((s) => s.text)),
  });

  return chunks;
}

function joinChunkTexts(parts) {
  let out = "";
  for (const part of parts) {
    const p = String(part || "").trim();
    if (!p) continue;
    if (!out) {
      out = p;
      continue;
    }
    const endsWithPunct = /[.!?。！？…:;；：]$/.test(out);
    if (hasCjk(out) && hasCjk(p)) {
      out += endsWithPunct ? p : `，${p}`;
    } else {
      out += endsWithPunct ? ` ${p}` : `. ${p}`;
    }
  }
  return out;
}

/**
 * Map a single synthesized scene chunk's audio duration & silence pauses back onto
 * each original cue's exact [start_sec, end_sec] window for subtitle & cut alignment.
 */
export function alignChunkCues(chunkSegments, chunkDurationSec, speechWindows, chunkStartSec = 0) {
  const dur = Math.max(0.2, Number(chunkDurationSec) || 1.0);
  if (chunkSegments.length === 1) {
    const startSec = Math.round(chunkStartSec * 100) / 100;
    const endSec = Math.round((chunkStartSec + dur) * 100) / 100;
    return [
      {
        text: chunkSegments[0].text,
        start_sec: startSec,
        end_sec: endSec,
        duration_sec: Math.round(dur * 100) / 100,
      },
    ];
  }

  const validWins =
    Array.isArray(speechWindows) && speechWindows.length > 0
      ? speechWindows
          .filter((w) => Number(w.end) > Number(w.start) + 0.05)
          .sort((a, b) => a.start - b.start)
      : [{ start: 0, end: dur }];

  // Collect candidate pause midpoints between speech windows
  const pauseMidpoints = [];
  for (let i = 0; i < validWins.length - 1; i++) {
    pauseMidpoints.push((validWins[i].end + validWins[i + 1].start) / 2);
  }

  const weightOf = (text) => {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return 1;
    // Weight CJK characters higher (~2.3x an English char) + add small breath weight for sentence punctuation
    let w = 0;
    for (const ch of Array.from(clean)) {
      if (/[\u4e00-\u9fff]/.test(ch)) w += 2.3;
      else if (/[.!?。！？]/.test(ch)) w += 2.8;
      else if (/[,;，；、:]/.test(ch)) w += 1.4;
      else if (/\S/.test(ch)) w += 1.0;
    }
    return Math.max(2, w);
  };

  const weights = chunkSegments.map((s) => weightOf(s.text));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  const boundaries = [0];
  let acc = 0;
  for (let i = 0; i < chunkSegments.length - 1; i++) {
    acc += weights[i];
    const target = (acc / totalWeight) * dur;
    // Snap boundary to a real acoustic silence pause if one is close to the weighted target
    const prevBound = boundaries[boundaries.length - 1];
    const snapRadius = Math.min(0.85, (weights[i] / totalWeight) * dur * 0.45);
    let chosen = target;
    let bestDist = Infinity;
    for (const mid of pauseMidpoints) {
      if (mid <= prevBound + 0.25 || mid >= dur - 0.25) continue;
      const dist = Math.abs(mid - target);
      if (dist <= snapRadius && dist < bestDist) {
        bestDist = dist;
        chosen = mid;
      }
    }
    boundaries.push(Math.max(prevBound + 0.15, Math.min(dur - 0.15, chosen)));
  }
  boundaries.push(dur);

  return chunkSegments.map((seg, idx) => {
    const startSec = Math.round((chunkStartSec + boundaries[idx]) * 100) / 100;
    const endSec = Math.round((chunkStartSec + boundaries[idx + 1]) * 100) / 100;
    return {
      text: seg.text,
      start_sec: startSec,
      end_sec: Math.max(startSec + 0.1, endSec),
      duration_sec: Math.round(Math.max(0.1, endSec - startSec) * 100) / 100,
    };
  });
}

async function probeDurationSec(filePath) {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      filePath,
    ]);
    const val = Number(String(stdout).trim());
    return Number.isFinite(val) && val > 0 ? val : 1.5;
  } catch {
    return 1.5;
  }
}

async function detectSpeechWindowsFfmpeg(mediaPath, durationSec) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      ["-i", mediaPath, "-af", "silencedetect=noise=-36dB:d=0.18", "-f", "null", "-"],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }
    );
    const silences = [];
    let curStart = null;
    for (const line of String(stderr || "").split("\n")) {
      const mStart = line.match(/silence_start:\s*([0-9.]+)/);
      if (mStart) curStart = Number(mStart[1]);
      const mEnd = line.match(/silence_end:\s*([0-9.]+)/);
      if (mEnd && curStart !== null) {
        silences.push({ start: curStart, end: Number(mEnd[1]) });
        curStart = null;
      }
    }
    if (curStart !== null) silences.push({ start: curStart, end: durationSec });
    const wins = [];
    let cursor = 0;
    for (const s of silences) {
      if (s.start > cursor + 0.08) wins.push({ start: cursor, end: s.start });
      cursor = Math.max(cursor, s.end);
    }
    if (durationSec > cursor + 0.08) wins.push({ start: cursor, end: durationSec });
    return wins.length > 0 ? wins : [{ start: 0, end: durationSec }];
  } catch {
    return [{ start: 0, end: durationSec }];
  }
}

/* ─────────────────────────── Provider Synthesizers ─────────────────────────── */

async function synthGemini(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, style }) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw makeProviderError(
      "gemini",
      "API key is required. Add your Google AI Studio key in Settings → Voice & Captions.",
      400
    );
  }
  const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  const modelId = String(model || "gemini-2.5-flash-preview-tts").trim().replace(/^models\//, "");
  const voiceName = String(voice || "Kore").trim() || "Kore";
  const cleanStyle = String(style || "").trim();
  const promptText = cleanStyle
    ? `Speak in the following style (${cleanStyle}). Read the exact text below aloud naturally:\n${text}`
    : text;

  const url = `${baseInfo.base}/models/${encodeURIComponent(modelId)}:generateContent`;
  let res;
  try {
    res = await safeFetch(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: promptText }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        }),
      },
      buildTtsFetchOpts("gemini", baseInfo, { timeoutMs: 45_000, maxBytes: 50 * 1024 * 1024 })
    );
  } catch (err) {
    throw makeProviderError(
      "gemini",
      `Request failed (${err instanceof Error ? err.message : String(err)})`,
      err?.statusCode === 403 || err?.statusCode === 400 ? err.statusCode : 502
    );
  }

  if (!res.ok) {
    const detail = await readHttpErrorMessage(res);
    throw makeProviderError("gemini", detail, res.status);
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const audioPart = parts.find((p) => p?.inlineData?.data);
  if (!audioPart?.inlineData?.data) {
    const blockReason =
      data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || "empty audio response";
    throw makeProviderError("gemini", `Model returned no audio (${blockReason})`, 502);
  }

  const mimeType = String(audioPart.inlineData.mimeType || "audio/L16;codec=pcm;rate=24000");
  const rawBuf = Buffer.from(audioPart.inlineData.data, "base64");
  if (rawBuf.byteLength < 64) {
    throw makeProviderError("gemini", "Returned audio payload was empty", 502);
  }

  if (/pcm|L16/i.test(mimeType)) {
    const rateMatch = mimeType.match(/rate=(\d+)/i);
    const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
    const wavPath = path.join(tmpDir, `${prefix}_gemini.wav`);
    fs.writeFileSync(wavPath, pcm16ToWavBuffer(rawBuf, sampleRate, 1));
    return { srcPath: wavPath, engine: "gemini", voiceUsed: voiceName, needsAtempo: true };
  }

  const ext = /wav/i.test(mimeType) ? "wav" : "mp3";
  const outPath = path.join(tmpDir, `${prefix}_gemini.${ext}`);
  fs.writeFileSync(outPath, rawBuf);
  return { srcPath: outPath, engine: "gemini", voiceUsed: voiceName, needsAtempo: true };
}

async function synthOpenAiCompat(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, speed, style }) {
  const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://api.openai.com/v1");
  if (!baseInfo) {
    throw makeProviderError(
      "openai_compat",
      "Base URL is required (e.g. https://api.openai.com/v1 or http://127.0.0.1:8880/v1).",
      400
    );
  }
  const base = baseInfo.base;
  const key = String(apiKey || "").trim();
  if (/api\.openai\.com/i.test(baseInfo.parsed.hostname) && !key) {
    throw makeProviderError(
      "openai_compat",
      "API key is required for api.openai.com. Add it in Settings → Voice & Captions.",
      400
    );
  }
  const url = baseInfo.pathname.endsWith("/audio/speech")
    ? base
    : baseInfo.pathname.endsWith("/v1")
    ? `${base}/audio/speech`
    : `${base}/v1/audio/speech`;
  const modelId = String(model || "gpt-4o-mini-tts").trim() || "gpt-4o-mini-tts";
  const voiceId = String(voice || "nova").trim() || "nova";
  const clampedSpeed = Math.max(0.25, Math.min(4.0, Number(speed) || 1.0));
  const payload = {
    model: modelId,
    voice: voiceId,
    input: text,
    speed: clampedSpeed,
    response_format: "mp3",
  };
  const cleanStyle = String(style || "").trim();
  if (cleanStyle && /gpt-4o-mini-tts/i.test(modelId)) {
    payload.instructions = cleanStyle;
  }

  const headers = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;

  let res;
  try {
    res = await safeFetch(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      },
      buildTtsFetchOpts("openai_compat", baseInfo, { timeoutMs: 45_000, maxBytes: 50 * 1024 * 1024 })
    );
  } catch (err) {
    throw makeProviderError(
      "openai_compat",
      `Could not reach ${url} (${err instanceof Error ? err.message : String(err)})`,
      err?.statusCode === 403 || err?.statusCode === 400 ? err.statusCode : 502
    );
  }

  if (!res.ok) {
    const detail = await readHttpErrorMessage(res);
    throw makeProviderError("openai_compat", detail, res.status);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength < 128) {
    throw makeProviderError("openai_compat", "Endpoint returned empty audio", 502);
  }
  const ct = String(res.headers.get("content-type") || "");
  const ext = /wav/i.test(ct) ? "wav" : "mp3";
  const outPath = path.join(tmpDir, `${prefix}_openai.${ext}`);
  fs.writeFileSync(outPath, buf);
  return { srcPath: outPath, engine: "openai_compat", voiceUsed: voiceId, needsAtempo: false };
}

async function synthElevenLabs(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, speed }) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw makeProviderError(
      "elevenlabs",
      "API key is required. Add your ElevenLabs key in Settings → Voice & Captions.",
      400
    );
  }
  const voiceId = String(voice || "JBFqnCBsd6RMkjVDRZzb").trim();
  if (!voiceId) {
    throw makeProviderError("elevenlabs", "Select or enter an ElevenLabs Voice ID.", 400);
  }
  const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://api.elevenlabs.io/v1");
  const modelId = String(model || "eleven_multilingual_v2").trim() || "eleven_multilingual_v2";
  const clampedSpeed = Math.max(0.7, Math.min(1.2, Number(speed) || 1.0));
  const url = `${baseInfo.base}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;

  let res;
  try {
    res = await safeFetch(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "xi-api-key": key,
        },
        body: JSON.stringify({
          text,
          model_id: modelId,
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.75,
            speed: clampedSpeed,
          },
        }),
      },
      buildTtsFetchOpts("elevenlabs", baseInfo, { timeoutMs: 45_000, maxBytes: 50 * 1024 * 1024 })
    );
  } catch (err) {
    throw makeProviderError(
      "elevenlabs",
      `Request failed (${err instanceof Error ? err.message : String(err)})`,
      err?.statusCode === 403 || err?.statusCode === 400 ? err.statusCode : 502
    );
  }

  if (!res.ok) {
    const detail = await readHttpErrorMessage(res);
    throw makeProviderError("elevenlabs", detail, res.status);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength < 128) {
    throw makeProviderError("elevenlabs", "Returned empty audio", 502);
  }
  const outPath = path.join(tmpDir, `${prefix}_elevenlabs.mp3`);
  fs.writeFileSync(outPath, buf);
  return { srcPath: outPath, engine: "elevenlabs", voiceUsed: voiceId, needsAtempo: false };
}

async function synthFishAudio(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, speed }) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw makeProviderError(
      "fish_audio",
      "API key is required. Add your Fish Audio key in Settings → Voice & Captions.",
      400
    );
  }
  const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://api.fish.audio");
  const base = baseInfo.base;
  const url = baseInfo.pathname.endsWith("/v1/tts")
    ? base
    : baseInfo.pathname.endsWith("/v1")
    ? `${base}/tts`
    : `${base}/v1/tts`;
  const modelId = String(model || "s3-pro").trim() || "s3-pro";
  const voiceId = String(voice || "").trim();
  const clampedSpeed = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));

  const body = {
    text,
    format: "mp3",
  };
  if (voiceId) body.reference_id = voiceId;
  if (Math.abs(clampedSpeed - 1.0) > 0.01) {
    body.prosody = { speed: clampedSpeed, volume: 0 };
  }

  let res;
  try {
    res = await safeFetch(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
          model: modelId,
        },
        body: JSON.stringify(body),
      },
      buildTtsFetchOpts("fish_audio", baseInfo, { timeoutMs: 45_000, maxBytes: 50 * 1024 * 1024 })
    );
  } catch (err) {
    throw makeProviderError(
      "fish_audio",
      `Request failed (${err instanceof Error ? err.message : String(err)})`,
      err?.statusCode === 403 || err?.statusCode === 400 ? err.statusCode : 502
    );
  }

  if (!res.ok) {
    const detail = await readHttpErrorMessage(res);
    throw makeProviderError("fish_audio", detail, res.status);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength < 128) {
    throw makeProviderError("fish_audio", "Returned empty audio", 502);
  }
  const outPath = path.join(tmpDir, `${prefix}_fish.mp3`);
  fs.writeFileSync(outPath, buf);
  return { srcPath: outPath, engine: "fish_audio", voiceUsed: voiceId || modelId, needsAtempo: false };
}

async function synthEdgeNeural(text, tmpDir, prefix, { voice, speed }) {
  const edgeVoice = pickEdgeVoice(text, voice);
  const rate = speedToEdgeRate(speed);
  const tts = new MsEdgeTTS();
  let timeoutId;
  try {
    const synthPromise = (async () => {
      await tts.setMetadata(edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(text, { rate });
      const chunks = [];
      for await (const chunk of audioStream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    })();
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error("Edge TTS timed out after 20s")), 20000);
    });
    const buf = await Promise.race([synthPromise, timeoutPromise]);
    if (!buf || buf.byteLength < 128) {
      throw makeProviderError("edge", "Microsoft Edge TTS returned empty audio", 502);
    }
    const outPath = path.join(tmpDir, `${prefix}_edge.mp3`);
    fs.writeFileSync(outPath, buf);
    return { srcPath: outPath, engine: "edge", voiceUsed: edgeVoice, needsAtempo: false };
  } catch (err) {
    if (err?.statusCode) throw err;
    throw makeProviderError(
      "edge",
      err instanceof Error ? err.message : String(err),
      502
    );
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}

async function synthLocalOs(text, tmpDir, prefix, { voice, speed }) {
  const outPath = path.join(tmpDir, `${prefix}_local.aiff`);
  if (process.platform === "darwin") {
    const macVoice = pickMacVoice(text, voice);
    const rateWpm = Math.round(
      Math.max(120, Math.min(260, (hasCjk(text) ? 195 : 180) * (Number(speed) || 1)))
    );
    try {
      await execFileAsync(
        "say",
        ["-v", macVoice, "-r", String(rateWpm), "-o", outPath, "--", text],
        { timeout: 30000 }
      );
      return { srcPath: outPath, engine: "macos", voiceUsed: macVoice, needsAtempo: false };
    } catch (err) {
      throw makeProviderError(
        "macos",
        `macOS say failed for voice "${macVoice}" (${err instanceof Error ? err.message : String(err)})`,
        500
      );
    }
  }
  const wavPath = path.join(tmpDir, `${prefix}_local.wav`);
  try {
    await execFileAsync("espeak-ng", ["-w", wavPath, "--", text], { timeout: 30000 });
    return { srcPath: wavPath, engine: "macos", voiceUsed: "espeak-ng", needsAtempo: false };
  } catch (err) {
    throw makeProviderError(
      "macos",
      `Local TTS command failed (${err instanceof Error ? err.message : String(err)})`,
      500
    );
  }
}

/**
 * Strictly synthesize audio with ONLY the selected provider. Never silently falls back.
 */
async function synthesizeChunkStrict({
  provider,
  baseUrl,
  apiKey,
  model,
  voice,
  style,
  speed = 1.0,
  text,
  tmpDir,
  prefix = "chunk",
}) {
  const resolvedProvider = normalizeTtsProvider(provider, voice);
  switch (resolvedProvider) {
    case "gemini":
      return synthGemini(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, style });
    case "openai_compat":
      return synthOpenAiCompat(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, speed, style });
    case "elevenlabs":
      return synthElevenLabs(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, speed });
    case "fish_audio":
      return synthFishAudio(text, tmpDir, prefix, { baseUrl, apiKey, model, voice, speed });
    case "edge":
      return synthEdgeNeural(text, tmpDir, prefix, { voice, speed });
    case "macos":
      return synthLocalOs(text, tmpDir, prefix, { voice, speed });
    default:
      throw makeProviderError(resolvedProvider, "Unsupported TTS provider", 400);
  }
}

async function normalizeToBroadcastWav(srcPath, destWav, { speed = 1.0, needsAtempo = false, trimEdges = true } = {}) {
  const filters = [];
  if (trimEdges) {
    // Trim only dead leading/trailing silence while keeping natural breaths inside the chunk
    filters.push(
      "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-48dB",
      "areverse",
      "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-48dB",
      "areverse"
    );
  }
  if (needsAtempo && Math.abs((Number(speed) || 1.0) - 1.0) > 0.02) {
    const clamped = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
    filters.push(`atempo=${clamped.toFixed(3)}`);
  }
  filters.push(
    "highpass=f=80",
    "equalizer=f=210:t=q:w=1.2:g=1.8",
    "equalizer=f=3200:t=q:w=1.4:g=1.6",
    "acompressor=threshold=-18dB:ratio=2.4:attack=6:release=65",
    "alimiter=limit=0.92"
  );

  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-i",
      srcPath,
      "-af",
      filters.join(","),
      "-ar",
      "48000",
      "-ac",
      "2",
      destWav,
    ],
    { timeout: 30000 }
  );
}

/* ─────────────────────────── Live Provider Probe ─────────────────────────── */

let cachedMacVoices = null;

async function listMacOsVoices() {
  if (process.platform === "darwin") {
    if (Array.isArray(cachedMacVoices) && cachedMacVoices.length > 0) {
      return cachedMacVoices;
    }
    const { stdout } = await execFileAsync("say", ["-v", "?"], {
      timeout: 20000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const voices = [];
    for (const line of String(stdout || "").split("\n")) {
      const m = line.match(/^(.+?)\s{2,}([a-z]{2}[_-][A-Z]{2})\s+#\s*(.*)$/);
      if (!m) continue;
      const name = m[1].trim();
      const locale = m[2].trim();
      voices.push({ value: name, label: name, meta: locale });
    }
    // Prioritize common natural English/Chinese narration voices first
    const featuredOrder = [
      "Samantha",
      "Daniel",
      "Daniel (English (UK))",
      "Karen",
      "Moira",
      "Tessa",
      "Rishi",
      "Tingting",
      "Meijia",
      "Sinji",
      "Reed (Chinese (China mainland))",
    ];
    const priority = (v) => {
      const idx = featuredOrder.indexOf(v.value);
      if (idx >= 0) return idx;
      if (/^en[_-]/i.test(v.meta)) return 100;
      if (/^zh[_-]/i.test(v.meta)) return 101;
      return 102;
    };
    voices.sort((a, b) => priority(a) - priority(b) || a.label.localeCompare(b.label));
    if (voices.length > 0) cachedMacVoices = voices;
    return voices;
  }
  await execFileAsync("espeak-ng", ["--version"], { timeout: 5000 });
  return [{ value: "espeak-ng", label: "eSpeak NG Default", meta: "Offline" }];
}

/**
 * Actively verify connection to the selected TTS provider and return available models & voices.
 * Never fakes success: returns { connected: false, error } on auth/network failure.
 */
export async function probeTtsProvider({ provider, baseUrl = "", apiKey = "" }) {
  const resolved = normalizeTtsProvider(provider);
  const label = formatEngineLabel(resolved);

  try {
    if (resolved === "gemini") {
      const key = String(apiKey || "").trim();
      if (!key) {
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: "Add your Google AI Studio API key to connect Gemini Native TTS",
          models: GEMINI_TTS_MODELS,
          voices: GEMINI_TTS_VOICES,
        };
      }
      const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://generativelanguage.googleapis.com/v1beta");
      const res = await safeFetch(
        `${baseInfo.base}/models?pageSize=100`,
        { headers: { "x-goog-api-key": key } },
        buildTtsFetchOpts("gemini", baseInfo, { timeoutMs: 12_000, maxBytes: 10 * 1024 * 1024 })
      );
      if (!res.ok) {
        const detail = await readHttpErrorMessage(res);
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: `Connection failed (${detail})`,
          models: GEMINI_TTS_MODELS,
          voices: GEMINI_TTS_VOICES,
          error: detail,
        };
      }
      const data = await res.json();
      const discovered = (Array.isArray(data?.models) ? data.models : [])
        .map((m) => String(m?.name || "").replace(/^models\//, ""))
        .filter((id) => /tts/i.test(id));
      const mergedModels = Array.from(new Set([...discovered, ...GEMINI_TTS_MODELS]));
      return {
        ok: true,
        connected: true,
        provider: resolved,
        providerLabel: label,
        statusText: `Connected · ${mergedModels.length} TTS ${mergedModels.length === 1 ? "model" : "models"} · ${GEMINI_TTS_VOICES.length} voices available`,
        models: mergedModels,
        voices: GEMINI_TTS_VOICES,
      };
    }

    if (resolved === "openai_compat") {
      const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://api.openai.com/v1");
      if (!baseInfo) {
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: "Enter a Base URL (e.g. https://api.openai.com/v1 or http://127.0.0.1:8880/v1)",
          models: OPENAI_TTS_MODELS,
          voices: OPENAI_TTS_VOICES,
        };
      }
      const base = baseInfo.base;
      const key = String(apiKey || "").trim();
      if (!isLocalhostUrl(base) && !key) {
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: "Add your API key to verify connection",
          models: OPENAI_TTS_MODELS,
          voices: OPENAI_TTS_VOICES,
        };
      }
      const headers = {};
      if (key) headers.Authorization = `Bearer ${key}`;
      const modelsUrl = baseInfo.pathname.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
      const res = await safeFetch(
        modelsUrl,
        { headers },
        buildTtsFetchOpts("openai_compat", baseInfo, { timeoutMs: 12_000, maxBytes: 10 * 1024 * 1024 })
      );
      if (!res.ok) {
        const detail = await readHttpErrorMessage(res);
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: `Could not connect (${detail})`,
          models: OPENAI_TTS_MODELS,
          voices: OPENAI_TTS_VOICES,
          error: detail,
        };
      }
      const data = await res.json();
      const rawModels = (Array.isArray(data?.data) ? data.data : [])
        .map((m) => String(m?.id || "").trim())
        .filter(Boolean);
      const ttsModels = rawModels.filter((id) =>
        /(tts|speech|kokoro|qwen|orpheus|chatterbox|voice|audio)/i.test(id)
      );
      const finalModels =
        ttsModels.length > 0
          ? Array.from(new Set([...ttsModels, ...(/api\.openai\.com/i.test(base) ? OPENAI_TTS_MODELS : [])]))
          : rawModels.length > 0
          ? rawModels.slice(0, 40)
          : OPENAI_TTS_MODELS;

      // Best-effort discovery of /audio/voices (supported by Kokoro-FastAPI & mlx-audio servers)
      let voices = OPENAI_TTS_VOICES;
      try {
        const voicesUrl = baseInfo.pathname.endsWith("/v1")
          ? `${base}/audio/voices`
          : `${base}/v1/audio/voices`;
        const vRes = await safeFetch(
          voicesUrl,
          { headers },
          buildTtsFetchOpts("openai_compat", baseInfo, { timeoutMs: 5_000, maxBytes: 5 * 1024 * 1024 })
        );
        if (vRes.ok) {
          const vData = await vRes.json();
          const list = Array.isArray(vData?.voices)
            ? vData.voices
            : Array.isArray(vData)
            ? vData
            : [];
          const mapped = list
            .map((item) => {
              if (typeof item === "string") return { value: item, label: item, meta: "Server Voice" };
              const val = String(item?.id || item?.voice_id || item?.name || "").trim();
              if (!val) return null;
              return {
                value: val,
                label: String(item?.name || val),
                meta: String(item?.language || item?.meta || "Server Voice"),
              };
            })
            .filter(Boolean);
          if (mapped.length > 0) voices = mapped;
        }
      } catch {
        // Optional endpoint; keep standard voice list
      }

      return {
        ok: true,
        connected: true,
        provider: resolved,
        providerLabel: label,
        statusText: `Connected · ${finalModels.length} ${finalModels.length === 1 ? "model" : "models"} · ${voices.length} voices available`,
        models: finalModels,
        voices,
      };
    }

    if (resolved === "elevenlabs") {
      const key = String(apiKey || "").trim();
      if (!key) {
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: "Add your ElevenLabs API key to load your voices",
          models: ELEVENLABS_DEFAULT_MODELS,
          voices: [],
        };
      }
      const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://api.elevenlabs.io/v1");
      const res = await safeFetch(
        `${baseInfo.base}/voices`,
        { headers: { "xi-api-key": key } },
        buildTtsFetchOpts("elevenlabs", baseInfo, { timeoutMs: 12_000, maxBytes: 10 * 1024 * 1024 })
      );
      if (!res.ok) {
        const detail = await readHttpErrorMessage(res);
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: `Connection failed (${detail})`,
          models: ELEVENLABS_DEFAULT_MODELS,
          voices: [],
          error: detail,
        };
      }
      const data = await res.json();
      const voices = (Array.isArray(data?.voices) ? data.voices : [])
        .map((v) => ({
          value: String(v?.voice_id || "").trim(),
          label: String(v?.name || v?.voice_id || "").trim(),
          meta: [v?.category, v?.labels?.accent, v?.labels?.gender].filter(Boolean).join(" · "),
        }))
        .filter((v) => v.value);

      let models = ELEVENLABS_DEFAULT_MODELS;
      try {
        const mRes = await safeFetch(
          `${baseInfo.base}/models`,
          { headers: { "xi-api-key": key } },
          buildTtsFetchOpts("elevenlabs", baseInfo, { timeoutMs: 8_000, maxBytes: 5 * 1024 * 1024 })
        );
        if (mRes.ok) {
          const mData = await mRes.json();
          const fetched = (Array.isArray(mData) ? mData : [])
            .filter((m) => m?.can_do_text_to_speech !== false && m?.model_id)
            .map((m) => String(m.model_id));
          if (fetched.length > 0) models = Array.from(new Set([...fetched, ...ELEVENLABS_DEFAULT_MODELS]));
        }
      } catch {
        // optional
      }

      return {
        ok: true,
        connected: true,
        provider: resolved,
        providerLabel: label,
        statusText: `Connected · ${voices.length} ${voices.length === 1 ? "voice" : "voices"} available`,
        models,
        voices,
      };
    }

    if (resolved === "fish_audio") {
      const key = String(apiKey || "").trim();
      if (!key) {
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: "Add your Fish Audio API key to connect",
          models: FISH_AUDIO_DEFAULT_MODELS,
          voices: [],
        };
      }
      const baseInfo = resolveSafeTtsBaseUrl(baseUrl, "https://api.fish.audio");
      const res = await safeFetch(
        `${baseInfo.base}/model?page_size=24&sort_by=score`,
        { headers: { Authorization: `Bearer ${key}` } },
        buildTtsFetchOpts("fish_audio", baseInfo, { timeoutMs: 12_000, maxBytes: 10 * 1024 * 1024 })
      );
      if (!res.ok) {
        const detail = await readHttpErrorMessage(res);
        return {
          ok: true,
          connected: false,
          provider: resolved,
          providerLabel: label,
          statusText: `Connection failed (${detail})`,
          models: FISH_AUDIO_DEFAULT_MODELS,
          voices: [],
          error: detail,
        };
      }
      const data = await res.json();
      const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      const voices = items
        .map((m) => ({
          value: String(m?._id || m?.id || "").trim(),
          label: String(m?.title || m?.name || m?._id || "").trim(),
          meta: Array.isArray(m?.languages) && m.languages.length > 0 ? m.languages.join("/") : "Fish Voice",
        }))
        .filter((v) => v.value);

      return {
        ok: true,
        connected: true,
        provider: resolved,
        providerLabel: label,
        statusText: `Connected · ${voices.length} featured voices loaded (or paste any Reference ID)`,
        models: FISH_AUDIO_DEFAULT_MODELS,
        voices,
      };
    }

    if (resolved === "edge") {
      const tts = new MsEdgeTTS();
      let timeoutId;
      try {
        const listPromise = tts.getVoices();
        const timeoutPromise = new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error("Edge TTS probe timed out")), 10000);
        });
        const allVoices = await Promise.race([listPromise, timeoutPromise]);
        const liveList = Array.isArray(allVoices) ? allVoices : [];
        if (liveList.length === 0) {
          return {
            ok: true,
            connected: false,
            provider: resolved,
            providerLabel: label,
            statusText: "Microsoft Edge TTS endpoint returned no voices",
            models: [],
            voices: EDGE_FEATURED_VOICES,
          };
        }
        const featuredSet = new Set(EDGE_FEATURED_VOICES.map((v) => v.value));
        const extra = liveList
          .filter(
            (v) =>
              v?.ShortName &&
              !featuredSet.has(v.ShortName) &&
              /^(en|zh|ja|ko|es|fr|de)-/i.test(String(v.Locale || v.ShortName))
          )
          .slice(0, 60)
          .map((v) => ({
            value: String(v.ShortName),
            label: String(v.FriendlyName || v.ShortName)
              .replace(/^Microsoft\s+/i, "")
              .replace(/\s+Online\s+\(Natural\).*$/i, ""),
            meta: `${v.Locale || ""} · ${v.Gender || ""}`.replace(/^\s*·\s*|\s*·\s*$/g, ""),
          }));
        const voices = [...EDGE_FEATURED_VOICES, ...extra];
        return {
          ok: true,
          connected: true,
          provider: resolved,
          providerLabel: label,
          statusText: `Connected · ${liveList.length} Edge Neural voices available (free)`,
          models: [],
          voices,
        };
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        try {
          tts.close();
        } catch {
          // ignore
        }
      }
    }

    if (resolved === "macos") {
      const voices = await listMacOsVoices();
      return {
        ok: true,
        connected: voices.length > 0,
        provider: resolved,
        providerLabel: label,
        statusText:
          voices.length > 0
            ? `Available offline · ${voices.length} local system ${voices.length === 1 ? "voice" : "voices"}`
            : "No local offline voices found",
        models: [],
        voices,
      };
    }

    return {
      ok: true,
      connected: false,
      provider: resolved,
      providerLabel: label,
      statusText: `Unsupported provider "${provider}"`,
      models: [],
      voices: [],
    };
  } catch (err) {
    if (
      err?.statusCode === 400 ||
      err?.statusCode === 403 ||
      String(err?.code || "").startsWith("SSRF_") ||
      err?.code === "INVALID_BASE_URL" ||
      err?.code === "INVALID_URL"
    ) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: true,
      connected: false,
      provider: resolved,
      providerLabel: label,
      statusText: `Unavailable (${msg})`,
      models: [],
      voices: [],
      error: msg,
    };
  }
}

/* ─────────────────────────── Track Synthesis ─────────────────────────── */

/**
 * Synthesize a multi-segment narration voiceover track (48kHz stereo MP3) using ONLY
 * the configured TTS provider (no silent fallback), with scene-level chunking,
 * content-hash caching, and exact cue timing alignment for subtitle & cut sync.
 */
export async function synthesizeVoiceoverTrack({
  projectDir,
  segments,
  provider,
  baseUrl = "",
  apiKey = "",
  model = "",
  voice = "",
  style = "",
  speed = 1.0,
  // Legacy callers may still pass openaiBaseUrl / openaiApiKey
  openaiBaseUrl = "",
  openaiApiKey = "",
}) {
  const cleanSegments = (Array.isArray(segments) ? segments : [])
    .map((seg) => ({
      text: String(seg?.text || "").trim(),
      start_sec: Math.max(0, Number(seg?.start_sec ?? seg?.start ?? 0) || 0),
      voice: seg?.voice ? String(seg.voice).trim() : "",
    }))
    .filter((s) => s.text.length > 0)
    .slice(0, 48);

  if (cleanSegments.length === 0) {
    const err = new Error("No narration text segments provided");
    err.statusCode = 400;
    throw err;
  }

  const resolvedProvider = normalizeTtsProvider(provider, voice);
  const resolvedBaseUrl = baseUrl || (resolvedProvider === "openai_compat" ? openaiBaseUrl : "");
  const resolvedApiKey = apiKey || (resolvedProvider === "openai_compat" ? openaiApiKey : "");

  const chunks = groupSegmentsIntoSceneChunks(cleanSegments);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-tts-"));
  const audioDir = path.join(projectDir, "audio");
  const cacheDir = path.join(audioDir, ".tts-cache");
  fs.mkdirSync(cacheDir, { recursive: true });

  const filename = `voiceover_${Date.now()}.mp3`;
  const outMp3 = path.join(audioDir, filename);

  try {
    const cues = [];
    const wavFiles = [];
    let cursorEnd = 0;
    let voiceUsed = voice;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const chunkVoice = chunk.voice || voice;
      const cacheKey = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            v: 2,
            provider: resolvedProvider,
            baseUrl: resolvedBaseUrl,
            model,
            voice: chunkVoice,
            style,
            speed: Number(speed) || 1.0,
            text: chunk.text,
          })
        )
        .digest("hex")
        .slice(0, 24);
      const cachedWav = path.join(cacheDir, `${cacheKey}.wav`);
      const normWav = path.join(tmpDir, `chunk_${i}.wav`);

      if (fs.existsSync(cachedWav) && fs.statSync(cachedWav).size > 2048) {
        fs.copyFileSync(cachedWav, normWav);
      } else {
        const synth = await synthesizeChunkStrict({
          provider: resolvedProvider,
          baseUrl: resolvedBaseUrl,
          apiKey: resolvedApiKey,
          model,
          voice: chunkVoice,
          style,
          speed,
          text: chunk.text,
          tmpDir,
          prefix: `chunk_${i}`,
        });
        voiceUsed = synth.voiceUsed || voiceUsed;
        await normalizeToBroadcastWav(synth.srcPath, normWav, {
          speed,
          needsAtempo: synth.needsAtempo,
          trimEdges: true,
        });
        try {
          fs.copyFileSync(normWav, cachedWav);
        } catch {
          // non-fatal cache write error
        }
      }

      const dur = await probeDurationSec(normWav);
      const startSec =
        i === 0
          ? chunk.start_sec
          : Math.max(chunk.start_sec, Math.round((cursorEnd + 0.28) * 100) / 100);
      const endSec = Math.round((startSec + dur) * 100) / 100;
      cursorEnd = endSec;

      const speechWindows =
        chunk.segments.length > 1
          ? await detectSpeechWindowsFfmpeg(normWav, dur)
          : [{ start: 0, end: dur }];
      const aligned = alignChunkCues(chunk.segments, dur, speechWindows, startSec);
      cues.push(...aligned);
      wavFiles.push({ wav: normWav, startSec });
    }

    // Mix all positioned scene chunks cleanly into one 48kHz stereo MP3 track
    const ffArgs = ["-y", "-loglevel", "error"];
    const filterParts = [];
    const mixInputs = [];
    wavFiles.forEach(({ wav, startSec }, idx) => {
      ffArgs.push("-i", wav);
      const delayMs = Math.max(0, Math.round(startSec * 1000));
      filterParts.push(`[${idx}:a]adelay=${delayMs}|${delayMs}[s${idx}]`);
      mixInputs.push(`[s${idx}]`);
    });

    const filterComplex =
      wavFiles.length === 1
        ? `${filterParts[0]};[s0]apad=pad_dur=0.25[aout]`
        : `${filterParts.join(";")};${mixInputs.join("")}amix=inputs=${wavFiles.length}:duration=longest:normalize=0,alimiter=limit=0.95[aout]`;

    ffArgs.push(
      "-filter_complex",
      filterComplex,
      "-map",
      "[aout]",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      outMp3
    );

    await execFileAsync("ffmpeg", ffArgs, { timeout: 45000 });
    const totalDurationSec = await probeDurationSec(outMp3);

    return {
      filePath: outMp3,
      filename,
      totalDurationSec: Math.round(totalDurationSec * 100) / 100,
      engine: resolvedProvider,
      engineLabel: formatEngineLabel(resolvedProvider),
      voiceUsed,
      chunkCount: chunks.length,
      cues,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Synthesize a short one-shot voice preview clip and return it as base64 MP3
 * using strictly the selected TTS provider (no silent fallback).
 */
export async function synthesizeVoicePreviewBase64({
  text = "Welcome to OpenVideo. This is a preview of your narration voice.",
  provider,
  baseUrl = "",
  apiKey = "",
  model = "",
  voice = "",
  style = "",
  speed = 1.0,
  openaiBaseUrl = "",
  openaiApiKey = "",
}) {
  const sampleText =
    String(text || "").trim() || "Welcome to OpenVideo. This is a voiceover preview.";
  const resolvedProvider = normalizeTtsProvider(provider, voice);
  const resolvedBaseUrl = baseUrl || (resolvedProvider === "openai_compat" ? openaiBaseUrl : "");
  const resolvedApiKey = apiKey || (resolvedProvider === "openai_compat" ? openaiApiKey : "");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-tts-prev-"));
  try {
    const outWav = path.join(tmpDir, "preview.wav");
    const outMp3 = path.join(tmpDir, "preview.mp3");
    const synth = await synthesizeChunkStrict({
      provider: resolvedProvider,
      baseUrl: resolvedBaseUrl,
      apiKey: resolvedApiKey,
      model,
      voice,
      style,
      speed,
      text: sampleText,
      tmpDir,
      prefix: "preview",
    });

    await normalizeToBroadcastWav(synth.srcPath, outWav, {
      speed,
      needsAtempo: synth.needsAtempo,
      trimEdges: false,
    });

    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        outWav,
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "160k",
        outMp3,
      ],
      { timeout: 20000 }
    );

    const dur = await probeDurationSec(outMp3);
    const buf = fs.readFileSync(outMp3);
    return {
      ok: true,
      mimeType: "audio/mpeg",
      base64: buf.toString("base64"),
      durationSec: Math.round(dur * 100) / 100,
      engine: synth.engine,
      engineLabel: formatEngineLabel(synth.engine),
      voiceUsed: synth.voiceUsed,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
