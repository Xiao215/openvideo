import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseSafeBaseUrl, safeFetch } from "./safeFetch.mjs";
import { loadUserSettingsRaw } from "./settingsStore.mjs";

const STANDARD_LOCAL_ASR_PORTS = new Set([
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

function collectConfiguredAsrLocalOrigins() {
  const origins = new Set();
  try {
    const settings = loadUserSettingsRaw();
    const candidates = [
      settings?.ai?.baseUrl,
      settings?.audio?.asrBaseUrl,
      settings?.audio?.ttsBaseUrl,
      process.env.OPENAI_BASE_URL,
    ];
    for (const c of candidates) {
      if (typeof c !== "string" || !c.trim()) continue;
      try {
        origins.add(new URL(c.trim()).origin.toLowerCase());
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return origins;
}

export function buildWhisperTranscriptionUrl(openaiBaseUrl) {
  const info = parseSafeBaseUrl(openaiBaseUrl);
  if (!info) {
    const err = new Error("Missing OpenAI base URL");
    err.statusCode = 400;
    err.code = "INVALID_BASE_URL";
    throw err;
  }
  if (info.pathname.endsWith("/audio/transcriptions")) return info.base;
  if (info.pathname.endsWith("/v1")) return `${info.base}/audio/transcriptions`;
  return `${info.base}/v1/audio/transcriptions`;
}

const execFileAsync = promisify(execFile);

const FILLER_SET = new Set([
  "um",
  "umm",
  "uh",
  "uhh",
  "er",
  "erm",
  "ah",
  "ahh",
  "hmm",
  "hm",
  "basically",
  "literally",
  "嗯",
  "呃",
  "啊",
  "那个",
]);

function round2(n) {
  return Math.round(n * 100) / 100;
}

function isFiller(word) {
  const clean = String(word || "")
    .toLowerCase()
    .replace(/^[^a-z0-9\u4e00-\u9fff]+|[^a-z0-9\u4e00-\u9fff]+$/gi, "");
  return FILLER_SET.has(clean);
}

export function alignWordsToWindows(text, windows, fallbackDurationSec = 4) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return [];
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  let tokens = [];
  if (hasCjk && !/\s+/.test(trimmed)) {
    let buf = "";
    for (const ch of Array.from(trimmed)) {
      buf += ch;
      if (/[，。！？、；：,.!?;:]/.test(ch) || buf.length >= 2) {
        tokens.push(buf);
        buf = "";
      }
    }
    if (buf) tokens.push(buf);
  } else {
    tokens = trimmed.split(/\s+/).filter(Boolean);
  }
  if (tokens.length === 0) return [];

  const safeFallbackDur =
    Number.isFinite(Number(fallbackDurationSec)) && Number(fallbackDurationSec) > 0
      ? Number(fallbackDurationSec)
      : 4;
  const filteredWins = Array.isArray(windows)
    ? windows
        .filter((w) => w && typeof w === "object")
        .map((w) => ({ start: Number(w.start), end: Number(w.end) }))
        .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start + 0.04)
        .sort((a, b) => a.start - b.start)
    : [];
  const validWins =
    filteredWins.length > 0
      ? filteredWins
      : [{ start: 0, end: Math.max(0.6, safeFallbackDur) }];

  const totalSpeech = validWins.reduce((s, w) => s + Math.max(0.05, w.end - w.start), 0);
  const weights = tokens.map((w) => Math.max(1.5, w.replace(/[^a-z0-9\u4e00-\u9fff]/gi, "").length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  const mapPos = (pos) => {
    let acc = 0;
    for (const w of validWins) {
      const len = Math.max(0.05, w.end - w.start);
      if (pos <= acc + len) return w.start + (pos - acc);
      acc += len;
    }
    return validWins[validWins.length - 1].end;
  };

  let accW = 0;
  return tokens.map((word, idx) => {
    const p0 = (accW / totalWeight) * totalSpeech;
    accW += weights[idx];
    const p1 = (accW / totalWeight) * totalSpeech;
    const start = round2(mapPos(p0));
    const end = round2(Math.max(start + 0.08, mapPos(p1)));
    return {
      word,
      start,
      end,
      filler: isFiller(word),
    };
  });
}

async function detectSpeechSegmentsFfmpeg(mediaPath, durationSec) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      [
        "-i",
        mediaPath,
        "-af",
        "silencedetect=noise=-34dB:d=0.35",
        "-f",
        "null",
        "-",
      ],
      { timeout: 25000, maxBuffer: 8 * 1024 * 1024 }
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
    if (curStart !== null) {
      silences.push({ start: curStart, end: durationSec });
    }
    const speech = [];
    let cursor = 0;
    for (const s of silences) {
      if (s.start > cursor + 0.12) {
        speech.push({ start: round2(cursor), end: round2(s.start) });
      }
      cursor = Math.max(cursor, s.end);
    }
    if (durationSec > cursor + 0.12) {
      speech.push({ start: round2(cursor), end: round2(durationSec) });
    }
    return speech;
  } catch {
    return durationSec > 0 ? [{ start: 0, end: round2(durationSec) }] : [];
  }
}

export function hasUsableWhisperEndpoint({ openaiBaseUrl, openaiApiKey } = {}) {
  const base = String(openaiBaseUrl || "").trim();
  const key = String(openaiApiKey || "").trim();
  if (!base || !key) return false;
  let info;
  try {
    info = parseSafeBaseUrl(base);
  } catch {
    return false;
  }
  if (!info) return false;
  const host = info.parsed.hostname.toLowerCase();
  const port = String(info.parsed.port || (info.parsed.protocol === "https:" ? 443 : 80));
  if ((host === "127.0.0.1" || host === "localhost" || host === "[::1]") && port === "8787") {
    return false;
  }
  // Google's OpenAI-compat endpoint does not serve /audio/transcriptions; route it to Gemini native audio instead
  if (/generativelanguage\.googleapis\.com/i.test(host)) return false;
  return true;
}

export function resolveGeminiTranscribeConfig({ geminiApiKey, openaiBaseUrl, openaiApiKey, model } = {}) {
  const explicitKey = String(geminiApiKey || "").trim();
  const base = String(openaiBaseUrl || "").trim();
  const fallbackKey = /generativelanguage\.googleapis\.com/i.test(base) ? String(openaiApiKey || "").trim() : "";
  const apiKey = explicitKey || fallbackKey;
  if (!apiKey) return null;
  const rawModel = String(model || "").trim();
  const geminiModel = /^gemini-/i.test(rawModel) ? rawModel : "gemini-2.5-flash";
  return { apiKey, model: geminiModel };
}

export function parseGeminiTranscriptJson(rawText, speechSegments, durationSec) {
  const cleaned = String(rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned);
    const fullText = String(parsed?.text || "").trim();
    const rawSegs = Array.isArray(parsed?.segments) ? parsed.segments : [];
    const words = [];
    for (const seg of rawSegs) {
      const segText = String(seg?.text || "").trim();
      const s = Number(seg?.start);
      const e = Number(seg?.end);
      if (!segText || !Number.isFinite(s) || !Number.isFinite(e) || e <= s + 0.04) continue;
      words.push(...alignWordsToWindows(segText, [{ start: Math.max(0, s), end: e }], e - s));
    }
    const mergedText = fullText || rawSegs.map((s) => String(s?.text || "").trim()).filter(Boolean).join(" ").trim();
    if (!mergedText) return null;
    return {
      text: mergedText,
      words: words.length > 0 ? words : alignWordsToWindows(mergedText, speechSegments, durationSec || 5),
    };
  } catch {
    // Plain-text fallback if model replied without JSON wrapper
    const plain = cleaned.replace(/^["']|["']$/g, "").trim();
    if (!plain) return null;
    return {
      text: plain,
      words: alignWordsToWindows(plain, speechSegments, durationSec || 5),
    };
  }
}

async function tryGeminiAudioTranscribe(audioMp3Path, speechSegments, durationSec, cfg) {
  if (!cfg?.apiKey) return null;
  try {
    const stat = fs.statSync(audioMp3Path);
    // Keep inline audio payload safely bounded (~8MB)
    if (!stat.size || stat.size > 8 * 1024 * 1024) return null;
    const base64Audio = fs.readFileSync(audioMp3Path).toString("base64");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const body = {
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: "audio/mpeg",
                data: base64Audio,
              },
            },
            {
              text: 'Transcribe the spoken audio verbatim in its original language (preserving filler words like um/uh/嗯/呃 if spoken). Return ONLY strict JSON with no markdown: {"text":"full verbatim transcript","segments":[{"start":0.0,"end":2.4,"text":"phrase spoken in this time range"}]}.',
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.0,
        responseMimeType: "application/json",
      },
    };
    const res = await safeFetch(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      { allowLocalhost: false, timeoutMs: 45_000, maxBytes: 4 * 1024 * 1024 }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const parts = json?.candidates?.[0]?.content?.parts;
    const rawText = Array.isArray(parts)
      ? parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n").trim()
      : "";
    const parsed = parseGeminiTranscriptJson(rawText, speechSegments, durationSec);
    if (!parsed || !parsed.text) return null;
    return { text: parsed.text, words: parsed.words, engine: `gemini-audio (${cfg.model})` };
  } catch {
    return null;
  }
}

export function normalizeWhisperWords(rawWords) {
  if (!Array.isArray(rawWords)) return [];
  return rawWords
    .filter((w) => w && typeof w === "object")
    .map((w) => {
      const startNum =
        w.start !== null && w.start !== undefined && String(w.start).trim() !== ""
          ? Number(w.start)
          : NaN;
      const start = Number.isFinite(startNum) ? startNum : 0;
      const endNum =
        w.end !== null && w.end !== undefined && String(w.end).trim() !== ""
          ? Number(w.end)
          : NaN;
      const end = Math.max(start + 0.08, Number.isFinite(endNum) ? endNum : 0);
      return {
        word: String(w.word || "").trim(),
        start: round2(start),
        end: round2(end),
        filler: isFiller(w.word),
      };
    })
    .filter((w) => w.word.length > 0);
}

async function tryOpenAiWhisper(audioMp3Path, { openaiBaseUrl, openaiApiKey }) {
  if (!hasUsableWhisperEndpoint({ openaiBaseUrl, openaiApiKey })) return null;
  try {
    const url = buildWhisperTranscriptionUrl(openaiBaseUrl);
    const configuredOrigins = collectConfiguredAsrLocalOrigins();
    const serverPort = Number(process.env.STUDIO_API_PORT || 4242);
    const fileBuf = fs.readFileSync(audioMp3Path);
    const form = new FormData();
    form.append("file", new Blob([fileBuf], { type: "audio/mpeg" }), "clip.mp3");
    form.append("model", "whisper-1");
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");
    const res = await safeFetch(
      url,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${openaiApiKey}` },
        body: form,
      },
      {
        allowLocalhost: true,
        serverPort,
        timeoutMs: 45_000,
        maxBytes: 10 * 1024 * 1024,
        validateHop: (hopCheck) => {
          if (hopCheck.isLoopback) {
            const isStdPort = STANDARD_LOCAL_ASR_PORTS.has(String(hopCheck.port));
            if (!configuredOrigins.has(hopCheck.parsed.origin.toLowerCase()) && !isStdPort) {
              const err = new Error(
                `Blocked loopback ASR target on non-standard port ${hopCheck.port}`
              );
              err.statusCode = 403;
              err.code = "SSRF_LOOPBACK_PORT";
              throw err;
            }
          }
        },
      }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const text = String(json.text || "").trim();
    const words = normalizeWhisperWords(json.words);
    return { text, words, engine: "openai-whisper" };
  } catch {
    return null;
  }
}

export async function transcribeMediaAsset({
  mediaPath,
  durationSec,
  existingSpeechSegments = [],
  scriptText,
  openaiBaseUrl,
  openaiApiKey,
  geminiApiKey,
  model,
}) {
  const speechSegments =
    Array.isArray(existingSpeechSegments) && existingSpeechSegments.length > 0
      ? existingSpeechSegments
      : await detectSpeechSegmentsFfmpeg(mediaPath, durationSec || 5);

  if (scriptText && String(scriptText).trim()) {
    const cleanText = String(scriptText).trim();
    const words = alignWordsToWindows(cleanText, speechSegments, durationSec || 5);
    return {
      ok: true,
      engine: "aligned-script",
      text: cleanText,
      words,
      speechSegments,
    };
  }

  const canWhisper = hasUsableWhisperEndpoint({ openaiBaseUrl, openaiApiKey });
  const geminiCfg = resolveGeminiTranscribeConfig({ geminiApiKey, openaiBaseUrl, openaiApiKey, model });

  // Skip temp dir creation & FFmpeg transcode when no usable STT provider is configured
  if (!canWhisper && !geminiCfg) {
    return {
      ok: true,
      needsScript: true,
      engine: "speech-segments",
      text: "",
      words: [],
      speechSegments,
    };
  }

  // Extract compact 16kHz mono MP3 for Whisper or Gemini multimodal audio transcription
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-stt-"));
  const mp3Path = path.join(tmpDir, "speech.mp3");
  try {
    await execFileAsync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-i", mediaPath, "-vn", "-ar", "16000", "-ac", "1", "-b:a", "48k", mp3Path],
      { timeout: 30000 }
    );
    if (canWhisper) {
      const whisperRes = await tryOpenAiWhisper(mp3Path, { openaiBaseUrl, openaiApiKey });
      if (whisperRes && whisperRes.text) {
        const words =
          whisperRes.words.length > 0
            ? whisperRes.words
            : alignWordsToWindows(whisperRes.text, speechSegments, durationSec || 5);
        return {
          ok: true,
          engine: whisperRes.engine,
          text: whisperRes.text,
          words,
          speechSegments,
        };
      }
    }
    if (geminiCfg) {
      const geminiRes = await tryGeminiAudioTranscribe(mp3Path, speechSegments, durationSec, geminiCfg);
      if (geminiRes && geminiRes.text) {
        return {
          ok: true,
          engine: geminiRes.engine,
          text: geminiRes.text,
          words: geminiRes.words,
          speechSegments,
        };
      }
    }
  } catch {
    // Fall through cleanly
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    ok: true,
    needsScript: true,
    engine: "speech-segments",
    text: "",
    words: [],
    speechSegments,
  };
}
