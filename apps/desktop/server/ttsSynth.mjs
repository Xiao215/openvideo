import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

const execFileAsync = promisify(execFile);

export const OPENAI_TTS_VOICES = new Set([
  "alloy",
  "echo",
  "fable",
  "onyx",
  "nova",
  "shimmer",
]);

const AUTO_VOICE_ALIASES = new Set(["", "auto", "male", "female", "narrator"]);
const EDGE_NEURAL_VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/;
const CHAT_ONLY_HOST_RE =
  /(?:127\.0\.0\.1|localhost):(?:8787|11434)|openrouter\.ai|generativelanguage\.googleapis\.com|api\.anthropic\.com|api\.deepseek\.com|api\.groq\.com/i;

export function hasCjk(text) {
  return /[\u4e00-\u9fff]/.test(String(text || ""));
}

export function classifyRequestedVoice(requestedVoice = "auto") {
  const v = String(requestedVoice || "auto").trim();
  const lower = v.toLowerCase();
  if (AUTO_VOICE_ALIASES.has(lower)) return "auto";
  if (OPENAI_TTS_VOICES.has(lower)) return "openai";
  if (EDGE_NEURAL_VOICE_RE.test(v)) return "edge-neural";
  return "local";
}

export function canTryOpenAiSpeech(openaiBaseUrl, openaiApiKey) {
  const base = String(openaiBaseUrl || "").trim();
  const key = String(openaiApiKey || "").trim();
  if (!base || !key) return false;
  if (CHAT_ONLY_HOST_RE.test(base)) return false;
  return true;
}

function isMalePreference(requestedVoice) {
  const lower = String(requestedVoice || "").toLowerCase();
  return (
    lower === "male" ||
    lower === "narrator" ||
    lower === "onyx" ||
    lower === "echo" ||
    lower === "fable" ||
    /andrew|brian|ryan|yunxi|yunjian|daniel|reed/i.test(lower)
  );
}

export function pickEdgeVoice(text, requestedVoice = "auto") {
  const v = String(requestedVoice || "auto").trim();
  if (EDGE_NEURAL_VOICE_RE.test(v)) return v;

  const male = isMalePreference(v);
  if (hasCjk(text)) {
    return male ? "zh-CN-YunxiNeural" : "zh-CN-XiaoxiaoNeural";
  }

  const lower = v.toLowerCase();
  if (lower === "fable") return "en-GB-RyanNeural";
  if (lower === "shimmer") return "en-GB-SoniaNeural";
  if (lower === "alloy") return "en-US-BrianMultilingualNeural";
  if (male) return "en-US-AndrewMultilingualNeural";
  return "en-US-AvaMultilingualNeural";
}

export function pickMacVoice(text, requestedVoice = "auto") {
  const v = String(requestedVoice || "auto").trim();
  const kind = classifyRequestedVoice(v);
  // Honor explicit local macOS voice names directly; map auto/cloud/neural names to valid local voices.
  if (kind === "local" && v) {
    return v;
  }

  const male = isMalePreference(v);
  if (hasCjk(text)) {
    return male ? "Reed (Chinese (China mainland))" : "Tingting";
  }
  return male ? "Daniel (English (UK))" : "Samantha";
}

export function speedToEdgeRate(speed = 1.0) {
  const clamped = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  const pct = Math.round((clamped - 1.0) * 100);
  return `${pct >= 0 ? "+" : ""}${pct}%`;
}

export function resolveEngineOrder({ requestedVoice = "auto", openaiBaseUrl = "", openaiApiKey = "" }) {
  const kind = classifyRequestedVoice(requestedVoice);
  const openAiReady = canTryOpenAiSpeech(openaiBaseUrl, openaiApiKey);

  if (kind === "local") {
    return ["local"];
  }
  if (kind === "edge-neural") {
    return ["edge-neural", "local"];
  }
  if (kind === "openai") {
    return openAiReady ? ["openai", "edge-neural", "local"] : ["edge-neural", "local"];
  }
  // "auto": use OpenAI when an OpenAI speech endpoint + key is configured, otherwise Free Edge Neural -> Local
  return openAiReady ? ["openai", "edge-neural", "local"] : ["edge-neural", "local"];
}

export function formatEngineLabel(engine) {
  switch (engine) {
    case "openai":
      return "OpenAI TTS";
    case "edge-neural":
      return "Edge Neural (Free)";
    case "macos-say":
      return "macOS Offline";
    case "espeak":
      return "eSpeak Offline";
    default:
      return engine;
  }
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

async function tryOpenAiSpeech(text, outPath, { openaiBaseUrl, openaiApiKey, voice, speed = 1.0 }) {
  if (!canTryOpenAiSpeech(openaiBaseUrl, openaiApiKey)) return null;
  try {
    const base = String(openaiBaseUrl).trim().replace(/\/+$/, "");
    const url = base.endsWith("/v1") ? `${base}/audio/speech` : `${base}/v1/audio/speech`;
    const lower = String(voice || "").trim().toLowerCase();
    const resolvedVoice = OPENAI_TTS_VOICES.has(lower)
      ? lower
      : isMalePreference(lower)
      ? "onyx"
      : "nova";
    const clampedSpeed = Math.max(0.25, Math.min(4.0, Number(speed) || 1.0));
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${String(openaiApiKey).trim()}`,
      },
      body: JSON.stringify({
        model: "tts-1",
        voice: resolvedVoice,
        speed: clampedSpeed,
        input: text,
        response_format: "mp3",
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 256) return null;
    fs.writeFileSync(outPath, buf);
    return { engine: "openai", voiceUsed: resolvedVoice };
  } catch {
    return null;
  }
}

async function tryEdgeNeuralSpeech(text, outPath, { voice, speed = 1.0 }) {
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
      timeoutId = setTimeout(() => reject(new Error("Edge TTS timed out")), 15000);
    });
    const buf = await Promise.race([synthPromise, timeoutPromise]);
    if (!buf || buf.byteLength < 256) return null;
    fs.writeFileSync(outPath, buf);
    return { engine: "edge-neural", voiceUsed: edgeVoice };
  } catch {
    return null;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}

async function synthesizeLocalSpeech(text, outPath, { voice, speed = 1.0 }) {
  if (process.platform === "darwin") {
    const macVoice = pickMacVoice(text, voice);
    const rateWpm = Math.round(
      Math.max(120, Math.min(260, (hasCjk(text) ? 195 : 180) * (Number(speed) || 1)))
    );
    try {
      await execFileAsync(
        "say",
        ["-v", macVoice, "-r", String(rateWpm), "-o", outPath, "--", text],
        { timeout: 25000 }
      );
      return { engine: "macos-say", voiceUsed: macVoice };
    } catch {
      // If a custom macOS voice isn't installed on this machine, fall back to system default voice
      const safeFallback = hasCjk(text) ? "Tingting" : "Samantha";
      await execFileAsync(
        "say",
        ["-v", safeFallback, "-r", String(rateWpm), "-o", outPath, "--", text],
        { timeout: 25000 }
      );
      return { engine: "macos-say", voiceUsed: safeFallback };
    }
  }
  await execFileAsync("espeak-ng", ["-w", outPath, text], { timeout: 25000 });
  return { engine: "espeak", voiceUsed: "espeak-ng" };
}

async function synthesizeSegmentAudio({
  text,
  voice = "auto",
  speed = 1.0,
  openaiBaseUrl,
  openaiApiKey,
  tmpDir,
  prefix = "seg",
}) {
  const requestedKind = classifyRequestedVoice(voice);
  const order = resolveEngineOrder({ requestedVoice: voice, openaiBaseUrl, openaiApiKey });
  const mp3Path = path.join(tmpDir, `${prefix}_cloud.mp3`);
  const localPath = path.join(tmpDir, `${prefix}_local.aiff`);

  for (const engine of order) {
    if (engine === "openai") {
      const res = await tryOpenAiSpeech(text, mp3Path, {
        openaiBaseUrl,
        openaiApiKey,
        voice,
        speed,
      });
      if (res) {
        return {
          srcPath: mp3Path,
          engine: res.engine,
          engineLabel: formatEngineLabel(res.engine),
          voiceUsed: res.voiceUsed,
          fallback: false,
        };
      }
    } else if (engine === "edge-neural") {
      const res = await tryEdgeNeuralSpeech(text, mp3Path, { voice, speed });
      if (res) {
        return {
          srcPath: mp3Path,
          engine: res.engine,
          engineLabel: formatEngineLabel(res.engine),
          voiceUsed: res.voiceUsed,
          fallback: requestedKind === "openai",
        };
      }
    } else if (engine === "local") {
      const res = await synthesizeLocalSpeech(text, localPath, { voice, speed });
      return {
        srcPath: localPath,
        engine: res.engine,
        engineLabel: formatEngineLabel(res.engine),
        voiceUsed: res.voiceUsed,
        fallback: requestedKind === "openai" || requestedKind === "edge-neural",
      };
    }
  }

  throw new Error("Unable to synthesize speech with any available TTS engine");
}

/**
 * Synthesize a multi-segment narration voiceover track (48kHz stereo MP3) with broadcast vocal EQ
 * and exact measured start/end cues for subtitle & pacing sync.
 */
export async function synthesizeVoiceoverTrack({
  projectDir,
  segments,
  voice = "auto",
  speed = 1.0,
  openaiBaseUrl,
  openaiApiKey,
}) {
  const cleanSegments = (Array.isArray(segments) ? segments : [])
    .map((seg) => ({
      text: String(seg?.text || "").trim(),
      start_sec: Math.max(0, Number(seg?.start_sec ?? seg?.start ?? 0) || 0),
      voice: seg?.voice ? String(seg.voice) : voice,
    }))
    .filter((s) => s.text.length > 0)
    .slice(0, 24);

  if (cleanSegments.length === 0) {
    throw new Error("No narration text segments provided");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-tts-"));
  const audioDir = path.join(projectDir, "audio");
  fs.mkdirSync(audioDir, { recursive: true });
  const filename = `voiceover_${Date.now()}.mp3`;
  const outMp3 = path.join(audioDir, filename);

  try {
    const cues = [];
    const wavFiles = [];
    let cursorEnd = 0;
    let lastEngine = "edge-neural";

    for (let i = 0; i < cleanSegments.length; i++) {
      const seg = cleanSegments[i];
      const normWav = path.join(tmpDir, `seg_${i}.wav`);

      const synth = await synthesizeSegmentAudio({
        text: seg.text,
        voice: seg.voice,
        speed,
        openaiBaseUrl,
        openaiApiKey,
        tmpDir,
        prefix: `seg_${i}`,
      });
      lastEngine = synth.engine;

      // Trim dead leading/trailing TTS silence BEFORE probing duration so voiceover cues & subtitles lock tightly!
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          synth.srcPath,
          "-af",
          "silenceremove=start_periods=1:start_silence=0.03:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.04:start_threshold=-45dB,areverse,highpass=f=85,equalizer=f=210:t=q:w=1.2:g=2.2,equalizer=f=3200:t=q:w=1.4:g=2.0,acompressor=threshold=-18dB:ratio=2.8:attack=6:release=60,alimiter=limit=0.92",
          "-ar",
          "48000",
          "-ac",
          "2",
          normWav,
        ],
        { timeout: 25000 }
      );

      const dur = await probeDurationSec(normWav);
      const startSec =
        i === 0
          ? seg.start_sec
          : Math.max(seg.start_sec, Math.round((cursorEnd + 0.18) * 100) / 100);
      const endSec = Math.round((startSec + dur) * 100) / 100;
      cursorEnd = endSec;

      cues.push({
        text: seg.text,
        start_sec: startSec,
        end_sec: endSec,
        duration_sec: Math.round(dur * 100) / 100,
      });
      wavFiles.push({ wav: normWav, startSec });
    }

    // Mix all positioned voiceover segments cleanly into one 48kHz stereo MP3 track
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

    await execFileAsync("ffmpeg", ffArgs, { timeout: 40000 });
    const totalDurationSec = await probeDurationSec(outMp3);

    return {
      filePath: outMp3,
      filename,
      totalDurationSec: Math.round(totalDurationSec * 100) / 100,
      engine: lastEngine,
      cues,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Synthesize a short one-shot voice preview clip and return it as base64 MP3
 * so the user can audition TTS voices & speeds directly inside Settings.
 */
export async function synthesizeVoicePreviewBase64({
  text = "Welcome to OpenVideo. This is a preview of your default narration voice.",
  voice = "auto",
  speed = 1.0,
  openaiBaseUrl,
  openaiApiKey,
}) {
  const sampleText = String(text || "").trim() || "Welcome to OpenVideo. This is a voiceover preview.";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-tts-prev-"));
  try {
    const outMp3 = path.join(tmpDir, "preview.mp3");
    const synth = await synthesizeSegmentAudio({
      text: sampleText,
      voice,
      speed,
      openaiBaseUrl,
      openaiApiKey,
      tmpDir,
      prefix: "preview",
    });

    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        synth.srcPath,
        "-af",
        "highpass=f=85,equalizer=f=210:t=q:w=1.2:g=2.2,equalizer=f=3200:t=q:w=1.4:g=2.0,acompressor=threshold=-18dB:ratio=2.8:attack=6:release=60,alimiter=limit=0.92",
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
      engineLabel: synth.engineLabel,
      voiceUsed: synth.voiceUsed,
      fallback: synth.fallback,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
