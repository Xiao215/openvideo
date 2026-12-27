import { describe, expect, it } from "vitest";
import {
  alignChunkCues,
  formatEngineLabel,
  groupSegmentsIntoSceneChunks,
  normalizeTtsProvider,
  pcm16ToWavBuffer,
  pickEdgeVoice,
  pickMacVoice,
  probeTtsProvider,
  speedToEdgeRate,
  synthesizeVoicePreviewBase64,
} from "./ttsSynth.mjs";

describe("ttsSynth strict providers, chunking, alignment & probes", () => {
  it("normalizes explicit provider IDs and rejects unknown providers", () => {
    expect(normalizeTtsProvider("gemini")).toBe("gemini");
    expect(normalizeTtsProvider("openai_compat")).toBe("openai_compat");
    expect(normalizeTtsProvider("openai")).toBe("openai_compat");
    expect(normalizeTtsProvider("elevenlabs")).toBe("elevenlabs");
    expect(normalizeTtsProvider("fish_audio")).toBe("fish_audio");
    expect(normalizeTtsProvider("edge")).toBe("edge");
    expect(normalizeTtsProvider("macos")).toBe("macos");

    // Legacy inference only when provider is omitted
    expect(normalizeTtsProvider("", "nova")).toBe("openai_compat");
    expect(normalizeTtsProvider("", "en-US-AvaMultilingualNeural")).toBe("edge");
    expect(normalizeTtsProvider("", "auto")).toBe("edge");
    expect(normalizeTtsProvider("", "Samantha")).toBe("macos");

    // Unknown explicit provider throws strictly
    expect(() => normalizeTtsProvider("bogus_provider")).toThrow(/Unsupported voiceover provider/);
  });

  it("never silently falls back when a configured provider is missing credentials", async () => {
    await expect(
      synthesizeVoicePreviewBase64({
        provider: "gemini",
        apiKey: "",
        voice: "Kore",
        text: "Hello test",
      })
    ).rejects.toThrow(/Gemini Native TTS: API key is required/);

    await expect(
      synthesizeVoicePreviewBase64({
        provider: "elevenlabs",
        apiKey: "",
        voice: "JBFqnCBsd6RMkjVDRZzb",
        text: "Hello test",
      })
    ).rejects.toThrow(/ElevenLabs: API key is required/);

    await expect(
      synthesizeVoicePreviewBase64({
        provider: "fish_audio",
        apiKey: "",
        text: "Hello test",
      })
    ).rejects.toThrow(/Fish Audio: API key is required/);

    await expect(
      synthesizeVoicePreviewBase64({
        provider: "openai_compat",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "",
        voice: "nova",
        text: "Hello test",
      })
    ).rejects.toThrow(/OpenAI-Compatible TTS: API key is required/);
  });

  it("probes provider readiness accurately without faking connection", async () => {
    const gemNoKey = await probeTtsProvider({ provider: "gemini", apiKey: "" });
    expect(gemNoKey.connected).toBe(false);
    expect(gemNoKey.voices.length).toBeGreaterThan(5);

    const elevenNoKey = await probeTtsProvider({ provider: "elevenlabs", apiKey: "" });
    expect(elevenNoKey.connected).toBe(false);

    const fishNoKey = await probeTtsProvider({ provider: "fish_audio", apiKey: "" });
    expect(fishNoKey.connected).toBe(false);

    const openaiNoKey = await probeTtsProvider({
      provider: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
    });
    expect(openaiNoKey.connected).toBe(false);

    if (process.platform === "darwin") {
      const mac = await probeTtsProvider({ provider: "macos" });
      expect(mac.connected).toBe(true);
      expect(mac.voices.length).toBeGreaterThan(0);
    }
  }, 25000);

  it("groups adjacent cues into scene chunks and splits on scene gaps, voice changes, or char budget", () => {
    const chunks = groupSegmentsIntoSceneChunks(
      [
        { start_sec: 0, text: "Welcome to Norway." },
        { start_sec: 1.5, text: "A land of dramatic fjords." },
        { start_sec: 9.0, text: "Now let's head south to Oslo." },
        { start_sec: 11.0, text: "Different narrator line.", voice: "Puck" },
      ],
      { maxCharsPerChunk: 420, maxSegmentsPerChunk: 6, sceneGapThresholdSec: 0.85 }
    );

    expect(chunks.length).toBe(3);
    expect(chunks[0]!.segments.length).toBe(2);
    expect(chunks[0]!.text).toBe("Welcome to Norway. A land of dramatic fjords.");
    expect(chunks[1]!.segments.length).toBe(1);
    expect(chunks[1]!.start_sec).toBe(9.0);
    expect(chunks[2]!.voice).toBe("Puck");
  });

  it("aligns multi-cue chunk timings to real acoustic pauses monotonically", () => {
    const aligned = alignChunkCues(
      [
        { text: "First sentence of the opening scene." },
        { text: "Second sentence right after the breath." },
      ],
      6.0,
      [
        { start: 0.0, end: 2.85 },
        { start: 3.15, end: 6.0 },
      ],
      1.0
    );

    expect(aligned.length).toBe(2);
    expect(aligned[0]!.start_sec).toBe(1.0);
    expect(aligned[0]!.end_sec).toBe(4.0); // snapped to 3.0s pause midpoint + 1.0s offset
    expect(aligned[1]!.start_sec).toBe(4.0);
    expect(aligned[1]!.end_sec).toBe(7.0);
  });

  it("wraps raw 16-bit PCM into a valid RIFF/WAVE header", () => {
    const pcm = Buffer.alloc(4800, 0);
    const wav = pcm16ToWavBuffer(pcm, 24000, 1);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(40)).toBe(4800);
    expect(wav.byteLength).toBe(44 + 4800);
  });

  it("formats provider labels, picks language voices, and converts Edge speed rates", () => {
    expect(formatEngineLabel("gemini")).toBe("Gemini Native TTS");
    expect(formatEngineLabel("elevenlabs")).toBe("ElevenLabs");
    expect(formatEngineLabel("fish_audio")).toBe("Fish Audio");
    expect(formatEngineLabel("edge")).toBe("Microsoft Edge Neural");

    expect(pickEdgeVoice("Hello world", "auto")).toBe("en-US-AvaMultilingualNeural");
    expect(pickEdgeVoice("欢迎来到视频剪辑", "auto")).toBe("zh-CN-XiaoxiaoNeural");
    expect(pickEdgeVoice("Hello world", "en-GB-SoniaNeural")).toBe("en-GB-SoniaNeural");
    expect(pickMacVoice("Hello world", "Samantha")).toBe("Samantha");
    expect(pickMacVoice("你好世界", "auto")).toBe("Tingting");

    expect(speedToEdgeRate(1.0)).toBe("+0%");
    expect(speedToEdgeRate(1.15)).toBe("+15%");
    expect(speedToEdgeRate(0.85)).toBe("-15%");
  });
});
