import { describe, expect, it } from "vitest";
import {
  canTryOpenAiSpeech,
  classifyRequestedVoice,
  pickEdgeVoice,
  pickMacVoice,
  resolveEngineOrder,
  speedToEdgeRate,
} from "./ttsSynth.mjs";

describe("ttsSynth voice routing & fallbacks", () => {
  it("classifies auto, OpenAI, Edge Neural, and local macOS voices accurately", () => {
    expect(classifyRequestedVoice("auto")).toBe("auto");
    expect(classifyRequestedVoice("nova")).toBe("openai");
    expect(classifyRequestedVoice("onyx")).toBe("openai");
    expect(classifyRequestedVoice("en-US-AvaMultilingualNeural")).toBe("edge-neural");
    expect(classifyRequestedVoice("zh-CN-XiaoxiaoNeural")).toBe("edge-neural");
    expect(classifyRequestedVoice("Samantha")).toBe("local");
    expect(classifyRequestedVoice("Daniel (English (UK))")).toBe("local");
    expect(classifyRequestedVoice("Tingting")).toBe("local");
  });

  it("only enables OpenAI speech endpoint when URL supports /audio/speech and key is present", () => {
    expect(canTryOpenAiSpeech("https://api.openai.com/v1", "sk-test")).toBe(true);
    expect(canTryOpenAiSpeech("https://api.openai.com/v1", "")).toBe(false);
    expect(canTryOpenAiSpeech("http://127.0.0.1:8787/v1", "sk-test")).toBe(false);
    expect(canTryOpenAiSpeech("http://127.0.0.1:11434/v1", "sk-test")).toBe(false);
    expect(canTryOpenAiSpeech("https://openrouter.ai/api/v1", "sk-or-test")).toBe(false);
    expect(
      canTryOpenAiSpeech("https://generativelanguage.googleapis.com/v1beta/openai", "AIza-test")
    ).toBe(false);
  });

  it("honors explicit local macOS voices even when an OpenAI key is configured", () => {
    expect(
      resolveEngineOrder({
        requestedVoice: "Samantha",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiApiKey: "sk-real-key",
      })
    ).toEqual(["local"]);

    expect(
      resolveEngineOrder({
        requestedVoice: "Tingting",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiApiKey: "sk-real-key",
      })
    ).toEqual(["local"]);
  });

  it("falls back from OpenAI voice to Free Edge Neural then Local on CLI Bridge / missing key", () => {
    expect(
      resolveEngineOrder({
        requestedVoice: "nova",
        openaiBaseUrl: "http://127.0.0.1:8787/v1",
        openaiApiKey: "",
      })
    ).toEqual(["edge-neural", "local"]);

    expect(
      resolveEngineOrder({
        requestedVoice: "nova",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiApiKey: "sk-real-key",
      })
    ).toEqual(["openai", "edge-neural", "local"]);
  });

  it("never passes cloud or neural voice IDs directly to macOS say", () => {
    expect(pickMacVoice("Hello world", "nova")).toBe("Samantha");
    expect(pickMacVoice("Hello world", "onyx")).toBe("Daniel (English (UK))");
    expect(pickMacVoice("你好世界", "nova")).toBe("Tingting");
    expect(pickMacVoice("你好世界", "onyx")).toBe("Reed (Chinese (China mainland))");
    expect(pickMacVoice("Hello world", "en-US-AvaMultilingualNeural")).toBe("Samantha");
    expect(pickMacVoice("Hello world", "en-US-AndrewMultilingualNeural")).toBe(
      "Daniel (English (UK))"
    );
    expect(pickMacVoice("Hello world", "Samantha")).toBe("Samantha");
  });

  it("picks language-appropriate Free Edge Neural voices and formats speed rate", () => {
    expect(pickEdgeVoice("Hello world", "auto")).toBe("en-US-AvaMultilingualNeural");
    expect(pickEdgeVoice("欢迎来到视频剪辑", "auto")).toBe("zh-CN-XiaoxiaoNeural");
    expect(pickEdgeVoice("欢迎来到视频剪辑", "onyx")).toBe("zh-CN-YunxiNeural");
    expect(pickEdgeVoice("Hello world", "onyx")).toBe("en-US-AndrewMultilingualNeural");
    expect(pickEdgeVoice("Hello world", "en-GB-SoniaNeural")).toBe("en-GB-SoniaNeural");

    expect(speedToEdgeRate(1.0)).toBe("+0%");
    expect(speedToEdgeRate(1.15)).toBe("+15%");
    expect(speedToEdgeRate(0.85)).toBe("-15%");
  });
});
