import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function hasCjk(text) {
  return /[\u4e00-\u9fff]/.test(text);
}

function pickMacVoice(text, requestedVoice = "auto") {
  const v = String(requestedVoice || "auto").trim();
  if (v && v !== "auto" && v !== "male" && v !== "female" && v !== "narrator") {
    return v;
  }
  if (hasCjk(text)) {
    if (v === "male" || v === "narrator") return "Reed (Chinese (China mainland))";
    return "Tingting";
  }
  if (v === "male" || v === "narrator") return "Daniel (English (UK))";
  return "Samantha";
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

async function tryOpenAiSpeech(text, outPath, { openaiBaseUrl, openaiApiKey, voice }) {
  if (!openaiBaseUrl || !openaiApiKey) return false;
  // Skip local chat-only CLI bridge
  if (/127\.0\.0\.1:8787|localhost:8787/i.test(openaiBaseUrl)) return false;
  try {
    const base = openaiBaseUrl.replace(/\/+$/, "");
    const url = base.endsWith("/v1") ? `${base}/audio/speech` : `${base}/v1/audio/speech`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openaiApiKey}`,
      },
      body: JSON.stringify({
        model: "tts-1",
        voice: voice && ["alloy", "echo", "fable", "onyx", "nova", "shimmer"].includes(voice) ? voice : "nova",
        input: text,
        response_format: "mp3",
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 256) return false;
    fs.writeFileSync(outPath, buf);
    return true;
  } catch {
    return false;
  }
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

    for (let i = 0; i < cleanSegments.length; i++) {
      const seg = cleanSegments[i];
      const rawOut = path.join(tmpDir, `raw_${i}.aiff`);
      const cloudMp3 = path.join(tmpDir, `cloud_${i}.mp3`);
      const normWav = path.join(tmpDir, `seg_${i}.wav`);

      const usedCloud = await tryOpenAiSpeech(seg.text, cloudMp3, {
        openaiBaseUrl,
        openaiApiKey,
        voice: seg.voice,
      });

      let srcPath = cloudMp3;
      if (!usedCloud) {
        if (process.platform === "darwin") {
          const macVoice = pickMacVoice(seg.text, seg.voice);
          const rateWpm = Math.round(
            Math.max(120, Math.min(260, (hasCjk(seg.text) ? 195 : 180) * (Number(speed) || 1)))
          );
          await execFileAsync(
            "say",
            ["-v", macVoice, "-r", String(rateWpm), "-o", rawOut, "--", seg.text],
            { timeout: 25000 }
          );
          srcPath = rawOut;
        } else {
          // Cross-platform fallback via espeak-ng if installed
          await execFileAsync("espeak-ng", ["-w", rawOut, seg.text], { timeout: 25000 });
          srcPath = rawOut;
        }
      }

      // Apply warm broadcast vocal EQ & normalize cleanly to 48kHz stereo WAV
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          srcPath,
          "-af",
          "highpass=f=85,equalizer=f=210:t=q:w=1.2:g=2.2,equalizer=f=3200:t=q:w=1.4:g=2.0,acompressor=threshold=-18dB:ratio=2.8:attack=6:release=60,alimiter=limit=0.92",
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
    const rawOut = path.join(tmpDir, "raw.aiff");
    const cloudMp3 = path.join(tmpDir, "cloud.mp3");
    const outMp3 = path.join(tmpDir, "preview.mp3");

    const usedCloud = await tryOpenAiSpeech(sampleText, cloudMp3, {
      openaiBaseUrl,
      openaiApiKey,
      voice,
    });

    let srcPath = cloudMp3;
    if (!usedCloud) {
      if (process.platform === "darwin") {
        const macVoice = pickMacVoice(sampleText, voice);
        const rateWpm = Math.round(
          Math.max(120, Math.min(260, (hasCjk(sampleText) ? 195 : 180) * (Number(speed) || 1)))
        );
        await execFileAsync(
          "say",
          ["-v", macVoice, "-r", String(rateWpm), "-o", rawOut, "--", sampleText],
          { timeout: 20000 }
        );
        srcPath = rawOut;
      } else {
        await execFileAsync("espeak-ng", ["-w", rawOut, sampleText], { timeout: 20000 });
        srcPath = rawOut;
      }
    }

    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        srcPath,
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
      engine: usedCloud ? "openai" : process.platform === "darwin" ? "macos-say" : "espeak",
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
