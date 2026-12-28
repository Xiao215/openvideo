import { describe, expect, it } from "vitest";
import { isMajorVisualEdit } from "./critic";
import type { Timeline, TimelineDiff } from "./types";
import {
  DEFAULT_APP_SETTINGS,
  canvasDimensionsForPreset,
  duckingMultiplierForStrength,
  getActiveTtsConfig,
  resolveEffectiveSettings,
  sanitizeAppSettings,
  sanitizeProjectSettingsOverride,
  settingsToOpenAiConfig,
} from "./settings";

describe("AppSettings schema & helpers", () => {
  it("sanitizes partial/malformed settings safely with clamping & defaults", () => {
    const clean = sanitizeAppSettings({
      ai: { baseUrl: "  https://api.example.com/v1 ", visionDetail: "high" },
      director: {
        defaultMode: "autopilot",
        editApproval: "auto_apply",
        onlineSourcing: "local_only",
        autoReview: "report_only",
        autoReviewThreshold: 999,
        globalStyleRules: "Calm documentary pacing",
      },
      audio: {
        ttsVoice: "nova",
        ttsSpeed: 0.2,
        defaultCaptionStyle: "pop",
        autoRemoveFillers: true,
        duckingStrength: "broadcast",
      },
      studio: {
        defaultCanvasPreset: "9:16_1080p",
        defaultFps: 60,
        defaultExportCrf: 17,
        defaultExportDir: " ~/Movies/OpenVideo ",
        snapByDefault: false,
        defaultPhotoDurationSec: 42,
        defaultTransition: "crossfade",
      },
      integrations: {
        pexelsApiKey: " px_123 ",
      },
      updates: {
        channel: "beta",
        autoCheck: false,
        autoDownload: false,
      },
    });

    expect(clean.ai.baseUrl).toBe("https://api.example.com/v1");
    expect(clean.ai.visionDetail).toBe("high");
    expect(clean.ai.model).toBe(DEFAULT_APP_SETTINGS.ai.model);
    expect(clean.director.defaultMode).toBe("autopilot");
    expect(clean.director.editApproval).toBe("auto_apply");
    expect(clean.director.onlineSourcing).toBe("local_only");
    expect(clean.director.autoReview).toBe("report_only");
    expect(clean.director.autoReviewThreshold).toBe(95);
    expect(clean.audio.ttsSpeed).toBe(0.75);
    expect(clean.audio.defaultCaptionStyle).toBe("pop");
    expect(clean.audio.autoRemoveFillers).toBe(true);
    expect(clean.studio.defaultCanvasPreset).toBe("9:16_1080p");
    expect(clean.studio.defaultFps).toBe(60);
    expect(clean.studio.defaultExportCrf).toBe(17);
    expect(clean.studio.defaultExportDir).toBe("~/Movies/OpenVideo");
    expect(clean.studio.snapByDefault).toBe(false);
    expect(clean.studio.defaultPhotoDurationSec).toBe(10);
    expect(clean.studio.defaultTransition).toBe("crossfade");
    expect(clean.integrations.pexelsApiKey).toBe("px_123");
    expect(clean.updates.channel).toBe("beta");
    expect(clean.updates.autoCheck).toBe(false);
    expect(clean.updates.autoDownload).toBe(false);
  });

  it("falls back to defaults on invalid enum values", () => {
    const clean = sanitizeAppSettings({
      director: {
        defaultMode: "bogus",
        editApproval: "bogus",
        onlineSourcing: "bogus",
      },
      studio: {
        defaultFps: 144,
        defaultExportCrf: 5,
      },
      updates: {
        channel: "nightly",
      },
    });
    expect(clean.director.defaultMode).toBe(DEFAULT_APP_SETTINGS.director.defaultMode);
    expect(clean.director.editApproval).toBe(DEFAULT_APP_SETTINGS.director.editApproval);
    expect(clean.director.onlineSourcing).toBe(DEFAULT_APP_SETTINGS.director.onlineSourcing);
    expect(clean.studio.defaultFps).toBe(30);
    expect(clean.studio.defaultExportCrf).toBe(19);
    expect(clean.updates.channel).toBe("beta");
  });

  it("merges user settings and project overrides cleanly, combining style rules", () => {
    const user = sanitizeAppSettings({
      director: {
        globalStyleRules: "Minimal serif titles",
        onlineSourcing: "auto",
      },
      audio: {
        ttsVoice: "nova",
      },
    });
    const proj = sanitizeProjectSettingsOverride({
      projectStyleRules: "Brand accent #22c55e",
      director: { onlineSourcing: "local_only" },
      audio: { ttsVoice: "Tingting" },
    });

    const eff = resolveEffectiveSettings(user, proj);
    expect(eff.director.onlineSourcing).toBe("local_only");
    expect(eff.audio.ttsVoice).toBe("Tingting");
    expect(eff.effectiveStyleRules).toContain("GLOBAL STUDIO RULES:\nMinimal serif titles");
    expect(eff.effectiveStyleRules).toContain("PROJECT-SPECIFIC RULES:\nBrand accent #22c55e");
  });

  it("maps settings to OpenAiConfig, ducking multipliers, and canvas dimensions", () => {
    const user = sanitizeAppSettings({
      ai: {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-4o",
        visionModel: "gpt-4o-mini",
        visionDetail: "high",
      },
    });
    expect(settingsToOpenAiConfig(user)).toEqual({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
      model: "gpt-4o",
      visionModel: "gpt-4o-mini",
      visionDetail: "high",
    });

    expect(duckingMultiplierForStrength("subtle")).toBeGreaterThan(
      duckingMultiplierForStrength("balanced")
    );
    expect(duckingMultiplierForStrength("balanced")).toBeGreaterThan(
      duckingMultiplierForStrength("broadcast")
    );

    expect(canvasDimensionsForPreset("16:9_1080p")).toEqual({ width: 1920, height: 1080 });
    expect(canvasDimensionsForPreset("9:16_1080p")).toEqual({ width: 1080, height: 1920 });
    expect(canvasDimensionsForPreset("16:9_4k")).toEqual({ width: 3840, height: 2160 });
    expect(canvasDimensionsForPreset("1:1_1080p")).toEqual({ width: 1080, height: 1080 });
  });

  it("sanitizes pluggable TTS provider configs and migrates legacy ttsVoice settings", () => {
    const migratedEdge = sanitizeAppSettings({ audio: { ttsVoice: "auto" } });
    expect(migratedEdge.audio.ttsProvider).toBe("edge");
    expect(migratedEdge.audio.ttsVoice).toBe("en-US-AvaMultilingualNeural");

    const migratedOpenAi = sanitizeAppSettings({ audio: { ttsVoice: "nova" } });
    expect(migratedOpenAi.audio.ttsProvider).toBe("openai_compat");
    expect(migratedOpenAi.audio.ttsVoice).toBe("nova");

    const migratedMac = sanitizeAppSettings({ audio: { ttsVoice: "Tingting" } });
    expect(migratedMac.audio.ttsProvider).toBe("macos");
    expect(migratedMac.audio.ttsVoice).toBe("Tingting");

    const gemini = sanitizeAppSettings({
      audio: {
        ttsProvider: "gemini",
        ttsStyle: "Calm documentary narrator",
        ttsProviders: {
          gemini: {
            baseUrl: "https://generativelanguage.googleapis.com/v1beta",
            apiKey: "AIza-test",
            model: "gemini-2.5-flash-preview-tts",
            voice: "Charon",
            style: "Calm documentary narrator",
          },
          elevenlabs: {
            baseUrl: "https://api.elevenlabs.io/v1",
            apiKey: "sk_el_123",
            model: "eleven_multilingual_v2",
            voice: "JBFqnCBsd6RMkjVDRZzb",
          },
        },
      },
    });
    expect(gemini.audio.ttsProvider).toBe("gemini");
    expect(gemini.audio.ttsVoice).toBe("Charon");
    expect(gemini.audio.ttsProviders.elevenlabs.apiKey).toBe("sk_el_123");
    expect(getActiveTtsConfig(gemini.audio)).toEqual({
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "AIza-test",
      model: "gemini-2.5-flash-preview-tts",
      voice: "Charon",
      style: "Calm documentary narrator",
      speed: 1,
    });
  });

  it("sanitizes Channel Brand Kit and autoIndexUploads, injecting active Brand Kit rules into effectiveStyleRules", () => {
    const user = sanitizeAppSettings({
      director: { autoIndexUploads: false, globalStyleRules: "Calm 4s cuts" },
      brandKit: {
        enabled: true,
        channelName: "OpenVideo Lab",
        accentColor: "#22c55e",
        defaultLut: "kodak_2383",
        defaultCaptionStyle: "cinema",
        brandNotes: "Geometric sans headlines with generous margin.",
      },
    });
    expect(user.director.autoIndexUploads).toBe(false);
    expect(user.brandKit.enabled).toBe(true);
    expect(user.brandKit.accentColor).toBe("#22c55e");

    const eff = resolveEffectiveSettings(user, null);
    expect(eff.effectiveStyleRules).toContain("CHANNEL BRAND KIT");
    expect(eff.effectiveStyleRules).toContain("OpenVideo Lab");
    expect(eff.effectiveStyleRules).toContain("#22c55e");
    expect(eff.effectiveStyleRules).toContain("kodak_2383");
    expect(eff.effectiveStyleRules).toContain("Calm 4s cuts");

    // Invalid hex falls back safely
    const badHex = sanitizeAppSettings({ brandKit: { enabled: false, accentColor: "not-a-hex" } });
    expect(badHex.brandKit.accentColor).toBe(DEFAULT_APP_SETTINGS.brandKit.accentColor);
    expect(resolveEffectiveSettings(badHex, null).effectiveStyleRules).not.toContain("CHANNEL BRAND KIT");
  });

  it("defaults autoReview to off (opt-in) and classifies fresh/major visual edits vs small tweaks", () => {
    expect(DEFAULT_APP_SETTINGS.director.autoReview).toBe("off");
    expect(sanitizeAppSettings({ director: { autoReview: "major_only" } }).director.autoReview).toBe("major_only");

    const emptyTl: Timeline = {
      id: "tl-0",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [],
      audio_clips: [],
      overlays: [],
      markers: [],
    };
    const singleAddDiff: TimelineDiff = {
      id: "d1",
      prompt: "Create opener",
      base_branch: "main",
      hunks: [
        {
          id: "h1",
          kind: "add_overlay",
          summary: "Add title",
          reason: "opener",
          time_range: { start: 0, end: 3 },
          status: "pending",
          after_overlay: {
            id: "ov1",
            kind: "custom_canvas",
            timeline_start: 0,
            duration: 3,
            text: "Intro",
            x: 0.5,
            y: 0.5,
            font_size: 48,
            color: "#fff",
            bg_color: "transparent",
            render_code: "// intro",
          },
        },
      ],
    };
    // Fresh assembly on empty timeline -> major!
    expect(isMajorVisualEdit(emptyTl, singleAddDiff)).toBe(true);

    // Small 1-overlay tweak on an existing 4-scene timeline -> NOT major!
    const populatedTl: Timeline = {
      ...emptyTl,
      overlays: [1, 2, 3, 4].map((i) => ({
        id: `ov${i}`,
        kind: "custom_canvas",
        timeline_start: (i - 1) * 3,
        duration: 3,
        text: `Scene ${i}`,
        x: 0.5,
        y: 0.5,
        font_size: 48,
        color: "#fff",
        bg_color: "transparent",
        render_code: `// s${i}`,
      })),
    };
    expect(isMajorVisualEdit(populatedTl, singleAddDiff)).toBe(false);

    // 3+ visual hunks on an existing timeline -> major!
    const multiHunkDiff: TimelineDiff = {
      ...singleAddDiff,
      hunks: [singleAddDiff.hunks[0]!, singleAddDiff.hunks[0]!, singleAddDiff.hunks[0]!],
    };
    expect(isMajorVisualEdit(populatedTl, multiHunkDiff)).toBe(true);
  });

  it("does not leak a previous TTS provider voice when project override switches ttsProvider only", () => {
    const user = sanitizeAppSettings({
      audio: {
        ttsProvider: "edge",
        ttsVoice: "en-US-AvaMultilingualNeural",
      },
    });
    const effective = resolveEffectiveSettings(user, {
      audio: { ttsProvider: "openai_compat" },
    });
    const activeTts = getActiveTtsConfig(effective.audio);
    expect(activeTts.provider).toBe("openai_compat");
    expect(activeTts.voice).not.toBe("en-US-AvaMultilingualNeural");
    expect(activeTts.voice).toBe("nova");

    // Explicit voice override on the new provider is preserved
    const explicit = resolveEffectiveSettings(user, {
      audio: { ttsProvider: "openai_compat", ttsVoice: "alloy" },
    });
    expect(getActiveTtsConfig(explicit.audio).voice).toBe("alloy");
  });
});

