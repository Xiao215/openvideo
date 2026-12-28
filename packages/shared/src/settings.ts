import type {
  AutonomyMode,
  CaptionStyle,
  OpenAiConfig,
  SkillId,
} from "./types";

export type VisionDetailMode = "low" | "high";
export type EditApprovalPolicy = "review_diffs" | "auto_apply";
export type OnlineSourcingPolicy = "auto" | "ask" | "local_only";
export type AutoReviewMode = "off" | "major_only" | "report_only" | "auto_fix";
export type AudioDuckingStrength = "subtle" | "balanced" | "broadcast";
export type CanvasPresetId = "16:9_1080p" | "9:16_1080p" | "16:9_4k" | "1:1_1080p";
export type DefaultTransitionKind = "cut" | "crossfade" | "dip_black";
export type UpdateChannel = "stable" | "beta";
export type SettingsTabId = "ai" | "director" | "audio" | "studio" | "integrations";
export type TtsProviderId =
  | "gemini"
  | "openai_compat"
  | "elevenlabs"
  | "fish_audio"
  | "edge"
  | "macos";

export interface TtsProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  style?: string;
}

export interface TtsProviderMeta {
  id: TtsProviderId;
  label: string;
  shortLabel: string;
  badge: string;
  description: string;
  needsApiKey: boolean;
  optionalApiKey?: boolean;
  needsBaseUrl: boolean;
  supportsModel: boolean;
  supportsStyle: boolean;
  defaultBaseUrl: string;
  apiKeyPlaceholder: string;
  baseUrlPlaceholder: string;
  defaultModel: string;
  defaultVoice: string;
}

export interface TtsVoiceOption {
  value: string;
  label: string;
  meta?: string;
}

export interface BrandKitSettings {
  enabled: boolean;
  channelName: string;
  accentColor: string;
  defaultLut: string;
  defaultCaptionStyle: CaptionStyle;
  brandNotes: string;
}

export interface AppSettings {
  version: 1;
  ai: {
    baseUrl: string;
    apiKey: string;
    model: string;
    visionModel: string;
    visionDetail: VisionDetailMode;
  };
  director: {
    defaultMode: AutonomyMode;
    defaultSkill: SkillId;
    editApproval: EditApprovalPolicy;
    onlineSourcing: OnlineSourcingPolicy;
    autoReview: AutoReviewMode;
    autoReviewThreshold: number;
    autoIndexUploads: boolean;
    globalStyleRules: string;
  };
  brandKit: BrandKitSettings;
  audio: {
    ttsProvider: TtsProviderId;
    ttsProviders: Record<TtsProviderId, TtsProviderConfig>;
    ttsVoice: string;
    ttsSpeed: number;
    ttsStyle: string;
    defaultCaptionStyle: CaptionStyle;
    autoRemoveFillers: boolean;
    duckingStrength: AudioDuckingStrength;
  };
  studio: {
    defaultCanvasPreset: CanvasPresetId;
    defaultFps: 24 | 30 | 60;
    defaultExportCrf: 17 | 19 | 23;
    defaultExportDir: string;
    snapByDefault: boolean;
    defaultPhotoDurationSec: number;
    defaultTransition: DefaultTransitionKind;
  };
  integrations: {
    pexelsApiKey: string;
    pixabayApiKey: string;
  };
  updates: {
    channel: UpdateChannel;
    autoCheck: boolean;
    autoDownload: boolean;
  };
}

export interface ProjectSettingsOverride {
  projectStyleRules?: string;
  director?: Partial<Omit<AppSettings["director"], "globalStyleRules">>;
  audio?: Partial<AppSettings["audio"]>;
  studio?: Partial<AppSettings["studio"]>;
}

export interface EffectiveSettings extends AppSettings {
  projectStyleRules: string;
  effectiveStyleRules: string;
}

export const CANVAS_PRESETS: Record<
  CanvasPresetId,
  { width: number; height: number; label: string; aspect: string }
> = {
  "16:9_1080p": { width: 1920, height: 1080, label: "16:9 Full HD (1920×1080)", aspect: "16:9" },
  "9:16_1080p": { width: 1080, height: 1920, label: "9:16 Vertical Shorts/Reels (1080×1920)", aspect: "9:16" },
  "16:9_4k": { width: 3840, height: 2160, label: "16:9 Ultra HD 4K (3840×2160)", aspect: "16:9" },
  "1:1_1080p": { width: 1080, height: 1080, label: "1:1 Square Feed (1080×1080)", aspect: "1:1" },
};

export const STYLE_RULE_PRESETS: Array<{ id: string; label: string; rule: string }> = [
  {
    id: "documentary",
    label: "Documentary",
    rule: "Calm 3.5-5s pacing, clean lower-thirds, warm filmic grade, no flash stingers.",
  },
  {
    id: "fast_social",
    label: "Fast Social",
    rule: "Snappy 1.5-2.5s cuts on music beats, bold opening hook within 1.2s, high-contrast pop captions.",
  },
  {
    id: "minimal_serif",
    label: "Minimal Serif",
    rule: "Generous negative space, subtle editorial titles, gentle crossfades, low-saturation refined palette.",
  },
  {
    id: "tech_explainer",
    label: "Tech Explainer",
    rule: "Crisp visual callouts, synchronized data/diagram cards, clear VO breathing room, zero clutter.",
  },
];

export const TTS_PROVIDER_CATALOG: TtsProviderMeta[] = [
  {
    id: "gemini",
    label: "Gemini Native TTS",
    shortLabel: "Gemini TTS",
    badge: "Free Tier · Expressive",
    description:
      "Google AI Studio native speech models with prompt-steerable acting, tone, and pacing. Free API key supported.",
    needsApiKey: true,
    needsBaseUrl: true,
    supportsModel: true,
    supportsStyle: true,
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKeyPlaceholder: "AIza...",
    baseUrlPlaceholder: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash-preview-tts",
    defaultVoice: "Kore",
  },
  {
    id: "openai_compat",
    label: "OpenAI-Compatible TTS",
    shortLabel: "OpenAI / Local",
    badge: "OpenAI · Kokoro · MLX",
    description:
      "Any /v1/audio/speech endpoint — works with OpenAI TTS or local open-source servers (Kokoro-FastAPI, Qwen3-TTS, mlx-audio).",
    needsApiKey: false,
    optionalApiKey: true,
    needsBaseUrl: true,
    supportsModel: true,
    supportsStyle: true,
    defaultBaseUrl: "https://api.openai.com/v1",
    apiKeyPlaceholder: "sk-... (optional for local servers)",
    baseUrlPlaceholder: "https://api.openai.com/v1 or http://127.0.0.1:8880/v1",
    defaultModel: "gpt-4o-mini-tts",
    defaultVoice: "nova",
  },
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    shortLabel: "ElevenLabs",
    badge: "Studio · Voice Cloning",
    description:
      "Studio-grade narration and cloned voices via ElevenLabs REST API. Voices are fetched directly from your account.",
    needsApiKey: true,
    needsBaseUrl: true,
    supportsModel: true,
    supportsStyle: false,
    defaultBaseUrl: "https://api.elevenlabs.io/v1",
    apiKeyPlaceholder: "sk_...",
    baseUrlPlaceholder: "https://api.elevenlabs.io/v1",
    defaultModel: "eleven_multilingual_v2",
    defaultVoice: "JBFqnCBsd6RMkjVDRZzb",
  },
  {
    id: "fish_audio",
    label: "Fish Audio",
    shortLabel: "Fish Audio",
    badge: "Creator · EN / ZH",
    description:
      "Natural creator voices and voice cloning in English & Chinese via Fish Audio API.",
    needsApiKey: true,
    needsBaseUrl: true,
    supportsModel: true,
    supportsStyle: false,
    defaultBaseUrl: "https://api.fish.audio",
    apiKeyPlaceholder: "Fish Audio API key",
    baseUrlPlaceholder: "https://api.fish.audio",
    defaultModel: "s3-pro",
    defaultVoice: "",
  },
  {
    id: "edge",
    label: "Microsoft Edge Neural",
    shortLabel: "Edge Neural",
    badge: "Free · Zero Setup",
    description:
      "Free cloud neural voices via Edge Read Aloud (no API key required). Fast, but more recognizable as standard TTS.",
    needsApiKey: false,
    needsBaseUrl: false,
    supportsModel: false,
    supportsStyle: false,
    defaultBaseUrl: "",
    apiKeyPlaceholder: "",
    baseUrlPlaceholder: "",
    defaultModel: "",
    defaultVoice: "en-US-AvaMultilingualNeural",
  },
  {
    id: "macos",
    label: "System Offline Voice",
    shortLabel: "Offline OS",
    badge: "Offline · Local",
    description:
      "Built-in macOS `say` (or Linux `espeak-ng`) voices. 100% offline with zero external requests.",
    needsApiKey: false,
    needsBaseUrl: false,
    supportsModel: false,
    supportsStyle: false,
    defaultBaseUrl: "",
    apiKeyPlaceholder: "",
    baseUrlPlaceholder: "",
    defaultModel: "",
    defaultVoice: "Samantha",
  },
];

export const DEFAULT_TTS_PROVIDERS: Record<TtsProviderId, TtsProviderConfig> = {
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKey: "",
    model: "gemini-2.5-flash-preview-tts",
    voice: "Kore",
    style: "",
  },
  openai_compat: {
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o-mini-tts",
    voice: "nova",
    style: "",
  },
  elevenlabs: {
    baseUrl: "https://api.elevenlabs.io/v1",
    apiKey: "",
    model: "eleven_multilingual_v2",
    voice: "JBFqnCBsd6RMkjVDRZzb",
    style: "",
  },
  fish_audio: {
    baseUrl: "https://api.fish.audio",
    apiKey: "",
    model: "s3-pro",
    voice: "",
    style: "",
  },
  edge: {
    baseUrl: "",
    apiKey: "",
    model: "",
    voice: "en-US-AvaMultilingualNeural",
    style: "",
  },
  macos: {
    baseUrl: "",
    apiKey: "",
    model: "",
    voice: "Samantha",
    style: "",
  },
};

export const TTS_VOICE_OPTIONS: Array<{ value: string; label: string; meta: string }> = [
  { value: "en-US-AvaMultilingualNeural", label: "Ava (Multilingual)", meta: "Edge Neural · EN/ZH" },
  { value: "en-US-AndrewMultilingualNeural", label: "Andrew (Multilingual)", meta: "Edge Neural · EN/ZH" },
  { value: "en-US-BrianMultilingualNeural", label: "Brian (Narrator)", meta: "Edge Neural · Warm" },
  { value: "en-GB-SoniaNeural", label: "Sonia (UK)", meta: "Edge Neural · Crisp" },
  { value: "zh-CN-XiaoxiaoNeural", label: "Xiaoxiao (晓晓)", meta: "Edge Neural · ZH Female" },
  { value: "zh-CN-YunxiNeural", label: "Yunxi (云希)", meta: "Edge Neural · ZH Male" },
  { value: "nova", label: "Nova", meta: "OpenAI · Warm" },
  { value: "alloy", label: "Alloy", meta: "OpenAI · Neutral" },
  { value: "onyx", label: "Onyx", meta: "OpenAI · Deep" },
  { value: "echo", label: "Echo", meta: "OpenAI · Clear" },
  { value: "fable", label: "Fable", meta: "OpenAI · Expressive" },
  { value: "shimmer", label: "Shimmer", meta: "OpenAI · Bright" },
  { value: "Samantha", label: "Samantha", meta: "macOS · Offline EN" },
  { value: "Daniel (English (UK))", label: "Daniel (UK)", meta: "macOS · Offline EN" },
  { value: "Tingting", label: "Tingting", meta: "macOS · Offline ZH" },
  { value: "Reed (Chinese (China mainland))", label: "Reed (ZH)", meta: "macOS · Offline ZH" },
];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  version: 1,
  ai: {
    baseUrl: "http://127.0.0.1:8787/v1",
    apiKey: "",
    model: "sonnet",
    visionModel: "haiku",
    visionDetail: "low",
  },
  director: {
    defaultMode: "copilot",
    defaultSkill: "custom",
    editApproval: "review_diffs",
    onlineSourcing: "auto",
    autoReview: "off",
    autoReviewThreshold: 78,
    autoIndexUploads: true,
    globalStyleRules: "",
  },
  brandKit: {
    enabled: false,
    channelName: "",
    accentColor: "#6c8cff",
    defaultLut: "none",
    defaultCaptionStyle: "clean",
    brandNotes: "",
  },
  audio: {
    ttsProvider: "edge",
    ttsProviders: {
      gemini: { ...DEFAULT_TTS_PROVIDERS.gemini },
      openai_compat: { ...DEFAULT_TTS_PROVIDERS.openai_compat },
      elevenlabs: { ...DEFAULT_TTS_PROVIDERS.elevenlabs },
      fish_audio: { ...DEFAULT_TTS_PROVIDERS.fish_audio },
      edge: { ...DEFAULT_TTS_PROVIDERS.edge },
      macos: { ...DEFAULT_TTS_PROVIDERS.macos },
    },
    ttsVoice: DEFAULT_TTS_PROVIDERS.edge.voice,
    ttsSpeed: 1.0,
    ttsStyle: "",
    defaultCaptionStyle: "clean",
    autoRemoveFillers: false,
    duckingStrength: "balanced",
  },
  studio: {
    defaultCanvasPreset: "16:9_1080p",
    defaultFps: 30,
    defaultExportCrf: 19,
    defaultExportDir: "",
    snapByDefault: true,
    defaultPhotoDurationSec: 3.0,
    defaultTransition: "cut",
  },
  integrations: {
    pexelsApiKey: "",
    pixabayApiKey: "",
  },
  updates: {
    channel: "beta",
    autoCheck: true,
    autoDownload: false,
  },
};

const VALID_SKILLS = new Set<SkillId>([
  "travel_montage",
  "editorial_explainer",
  "product_launch",
  "talking_head",
  "screen_demo",
  "custom",
]);
const VALID_AUTONOMY = new Set<AutonomyMode>(["autopilot", "copilot", "manual"]);
const VALID_APPROVAL = new Set<EditApprovalPolicy>(["review_diffs", "auto_apply"]);
const VALID_SOURCING = new Set<OnlineSourcingPolicy>(["auto", "ask", "local_only"]);
const VALID_REVIEW = new Set<AutoReviewMode>(["off", "major_only", "report_only", "auto_fix"]);
const VALID_CAPTIONS = new Set<CaptionStyle>(["clean", "pop", "cinema", "bilingual"]);
const VALID_DUCKING = new Set<AudioDuckingStrength>(["subtle", "balanced", "broadcast"]);
const VALID_CANVAS = new Set<CanvasPresetId>(["16:9_1080p", "9:16_1080p", "16:9_4k", "1:1_1080p"]);
const VALID_TRANSITION = new Set<DefaultTransitionKind>(["cut", "crossfade", "dip_black"]);
const VALID_UPDATE_CHANNEL = new Set<UpdateChannel>(["stable", "beta"]);
const VALID_TTS_PROVIDERS = new Set<TtsProviderId>([
  "gemini",
  "openai_compat",
  "elevenlabs",
  "fish_audio",
  "edge",
  "macos",
]);
const LEGACY_OPENAI_VOICES = new Set(["alloy", "echo", "fable", "onyx", "nova", "shimmer", "ash", "coral", "sage"]);
const LEGACY_EDGE_VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/;

function inferLegacyTtsProvider(rawVoice: string): TtsProviderId {
  const v = rawVoice.trim();
  const lower = v.toLowerCase();
  if (!v || lower === "auto" || LEGACY_EDGE_VOICE_RE.test(v)) return "edge";
  if (LEGACY_OPENAI_VOICES.has(lower)) return "openai_compat";
  return "macos";
}

function sanitizeTtsProvidersMap(raw: unknown): Record<TtsProviderId, TtsProviderConfig> {
  const rec = asRec(raw);
  const out = {} as Record<TtsProviderId, TtsProviderConfig>;
  for (const id of VALID_TTS_PROVIDERS) {
    const def = DEFAULT_TTS_PROVIDERS[id];
    const item = asRec(rec[id]);
    out[id] = {
      baseUrl:
        typeof item.baseUrl === "string"
          ? item.baseUrl.trim() || def.baseUrl
          : def.baseUrl,
      apiKey: typeof item.apiKey === "string" ? item.apiKey.trim() : def.apiKey,
      model:
        typeof item.model === "string"
          ? item.model.trim() || def.model
          : def.model,
      voice:
        typeof item.voice === "string"
          ? item.voice.trim()
          : def.voice,
      style: typeof item.style === "string" ? item.style.trim() : def.style,
    };
  }
  return out;
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function asRec(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function sanitizeAppSettings(raw: unknown): AppSettings {
  const root = asRec(raw);
  const ai = asRec(root.ai);
  const director = asRec(root.director);
  const brandKit = asRec(root.brandKit);
  const audio = asRec(root.audio);
  const studio = asRec(root.studio);
  const integrations = asRec(root.integrations);
  const updates = asRec(root.updates);

  const rawFps = Number(studio.defaultFps);
  const defaultFps: 24 | 30 | 60 =
    rawFps === 24 || rawFps === 30 || rawFps === 60
      ? rawFps
      : DEFAULT_APP_SETTINGS.studio.defaultFps;

  const rawCrf = Number(studio.defaultExportCrf);
  const defaultExportCrf: 17 | 19 | 23 =
    rawCrf === 17 || rawCrf === 19 || rawCrf === 23
      ? rawCrf
      : DEFAULT_APP_SETTINGS.studio.defaultExportCrf;

  return {
    version: 1,
    ai: {
      baseUrl:
        typeof ai.baseUrl === "string" && ai.baseUrl.trim()
          ? ai.baseUrl.trim()
          : DEFAULT_APP_SETTINGS.ai.baseUrl,
      apiKey: typeof ai.apiKey === "string" ? ai.apiKey : DEFAULT_APP_SETTINGS.ai.apiKey,
      model:
        typeof ai.model === "string" && ai.model.trim()
          ? ai.model.trim()
          : DEFAULT_APP_SETTINGS.ai.model,
      visionModel:
        typeof ai.visionModel === "string"
          ? ai.visionModel.trim()
          : DEFAULT_APP_SETTINGS.ai.visionModel,
      visionDetail:
        ai.visionDetail === "high" || ai.visionDetail === "low"
          ? ai.visionDetail
          : DEFAULT_APP_SETTINGS.ai.visionDetail,
    },
    director: {
      defaultMode: VALID_AUTONOMY.has(director.defaultMode as AutonomyMode)
        ? (director.defaultMode as AutonomyMode)
        : DEFAULT_APP_SETTINGS.director.defaultMode,
      defaultSkill: VALID_SKILLS.has(director.defaultSkill as SkillId)
        ? (director.defaultSkill as SkillId)
        : DEFAULT_APP_SETTINGS.director.defaultSkill,
      editApproval: VALID_APPROVAL.has(director.editApproval as EditApprovalPolicy)
        ? (director.editApproval as EditApprovalPolicy)
        : DEFAULT_APP_SETTINGS.director.editApproval,
      onlineSourcing: VALID_SOURCING.has(director.onlineSourcing as OnlineSourcingPolicy)
        ? (director.onlineSourcing as OnlineSourcingPolicy)
        : DEFAULT_APP_SETTINGS.director.onlineSourcing,
      autoReview: VALID_REVIEW.has(director.autoReview as AutoReviewMode)
        ? (director.autoReview as AutoReviewMode)
        : DEFAULT_APP_SETTINGS.director.autoReview,
      autoReviewThreshold: Math.round(
        clampNum(director.autoReviewThreshold, 50, 95, DEFAULT_APP_SETTINGS.director.autoReviewThreshold)
      ),
      autoIndexUploads:
        typeof director.autoIndexUploads === "boolean"
          ? director.autoIndexUploads
          : DEFAULT_APP_SETTINGS.director.autoIndexUploads,
      globalStyleRules:
        typeof director.globalStyleRules === "string"
          ? director.globalStyleRules
          : DEFAULT_APP_SETTINGS.director.globalStyleRules,
    },
    brandKit: {
      enabled:
        typeof brandKit.enabled === "boolean"
          ? brandKit.enabled
          : DEFAULT_APP_SETTINGS.brandKit.enabled,
      channelName:
        typeof brandKit.channelName === "string"
          ? brandKit.channelName.trim().slice(0, 64)
          : DEFAULT_APP_SETTINGS.brandKit.channelName,
      accentColor:
        typeof brandKit.accentColor === "string" && /^#[0-9a-fA-F]{6}$/.test(brandKit.accentColor.trim())
          ? brandKit.accentColor.trim()
          : DEFAULT_APP_SETTINGS.brandKit.accentColor,
      defaultLut:
        typeof brandKit.defaultLut === "string" && brandKit.defaultLut.trim()
          ? brandKit.defaultLut.trim()
          : DEFAULT_APP_SETTINGS.brandKit.defaultLut,
      defaultCaptionStyle: VALID_CAPTIONS.has(brandKit.defaultCaptionStyle as CaptionStyle)
        ? (brandKit.defaultCaptionStyle as CaptionStyle)
        : DEFAULT_APP_SETTINGS.brandKit.defaultCaptionStyle,
      brandNotes:
        typeof brandKit.brandNotes === "string"
          ? brandKit.brandNotes.trim().slice(0, 400)
          : DEFAULT_APP_SETTINGS.brandKit.brandNotes,
    },
    audio: (() => {
      const legacyVoice =
        typeof audio.ttsVoice === "string" && audio.ttsVoice.trim() ? audio.ttsVoice.trim() : "";
      const hasExplicitProvider = VALID_TTS_PROVIDERS.has(audio.ttsProvider as TtsProviderId);
      const ttsProvider: TtsProviderId = hasExplicitProvider
        ? (audio.ttsProvider as TtsProviderId)
        : inferLegacyTtsProvider(legacyVoice);
      const ttsProviders = sanitizeTtsProvidersMap(audio.ttsProviders);
      const rawProvMap = asRec(audio.ttsProviders);
      const activeRaw = asRec(rawProvMap[ttsProvider]);
      if (legacyVoice && legacyVoice.toLowerCase() !== "auto" && typeof activeRaw.voice !== "string") {
        ttsProviders[ttsProvider] = {
          ...ttsProviders[ttsProvider],
          voice: legacyVoice,
        };
      }
      const activeCfg = ttsProviders[ttsProvider];
      const resolvedVoice =
        activeCfg.voice ||
        (legacyVoice && legacyVoice.toLowerCase() !== "auto" ? legacyVoice : "") ||
        DEFAULT_TTS_PROVIDERS[ttsProvider].voice;
      const ttsStyle =
        typeof audio.ttsStyle === "string"
          ? audio.ttsStyle.trim()
          : activeCfg.style || "";
      return {
        ttsProvider,
        ttsProviders: {
          ...ttsProviders,
          [ttsProvider]: {
            ...activeCfg,
            voice: resolvedVoice,
            style: ttsStyle,
          },
        },
        ttsVoice: resolvedVoice,
        ttsSpeed:
          Math.round(clampNum(audio.ttsSpeed, 0.75, 1.4, DEFAULT_APP_SETTINGS.audio.ttsSpeed) * 100) /
          100,
        ttsStyle,
        defaultCaptionStyle: VALID_CAPTIONS.has(audio.defaultCaptionStyle as CaptionStyle)
          ? (audio.defaultCaptionStyle as CaptionStyle)
          : DEFAULT_APP_SETTINGS.audio.defaultCaptionStyle,
        autoRemoveFillers:
          typeof audio.autoRemoveFillers === "boolean"
            ? audio.autoRemoveFillers
            : DEFAULT_APP_SETTINGS.audio.autoRemoveFillers,
        duckingStrength: VALID_DUCKING.has(audio.duckingStrength as AudioDuckingStrength)
          ? (audio.duckingStrength as AudioDuckingStrength)
          : DEFAULT_APP_SETTINGS.audio.duckingStrength,
      };
    })(),
    studio: {
      defaultCanvasPreset: VALID_CANVAS.has(studio.defaultCanvasPreset as CanvasPresetId)
        ? (studio.defaultCanvasPreset as CanvasPresetId)
        : DEFAULT_APP_SETTINGS.studio.defaultCanvasPreset,
      defaultFps,
      defaultExportCrf,
      defaultExportDir:
        typeof studio.defaultExportDir === "string"
          ? studio.defaultExportDir.trim()
          : DEFAULT_APP_SETTINGS.studio.defaultExportDir,
      snapByDefault:
        typeof studio.snapByDefault === "boolean"
          ? studio.snapByDefault
          : DEFAULT_APP_SETTINGS.studio.snapByDefault,
      defaultPhotoDurationSec:
        Math.round(
          clampNum(
            studio.defaultPhotoDurationSec,
            1.0,
            10.0,
            DEFAULT_APP_SETTINGS.studio.defaultPhotoDurationSec
          ) * 10
        ) / 10,
      defaultTransition: VALID_TRANSITION.has(studio.defaultTransition as DefaultTransitionKind)
        ? (studio.defaultTransition as DefaultTransitionKind)
        : DEFAULT_APP_SETTINGS.studio.defaultTransition,
    },
    integrations: {
      pexelsApiKey:
        typeof integrations.pexelsApiKey === "string"
          ? integrations.pexelsApiKey.trim()
          : DEFAULT_APP_SETTINGS.integrations.pexelsApiKey,
      pixabayApiKey:
        typeof integrations.pixabayApiKey === "string"
          ? integrations.pixabayApiKey.trim()
          : DEFAULT_APP_SETTINGS.integrations.pixabayApiKey,
    },
    updates: {
      channel: VALID_UPDATE_CHANNEL.has(updates.channel as UpdateChannel)
        ? (updates.channel as UpdateChannel)
        : DEFAULT_APP_SETTINGS.updates.channel,
      autoCheck:
        typeof updates.autoCheck === "boolean"
          ? updates.autoCheck
          : DEFAULT_APP_SETTINGS.updates.autoCheck,
      autoDownload:
        typeof updates.autoDownload === "boolean"
          ? updates.autoDownload
          : DEFAULT_APP_SETTINGS.updates.autoDownload,
    },
  };
}

export function sanitizeProjectSettingsOverride(raw: unknown): ProjectSettingsOverride {
  const root = asRec(raw);
  const out: ProjectSettingsOverride = {};
  if (typeof root.projectStyleRules === "string") {
    out.projectStyleRules = root.projectStyleRules;
  }
  const dir = asRec(root.director);
  if (Object.keys(dir).length > 0) {
    const cleanDir: NonNullable<ProjectSettingsOverride["director"]> = {};
    if (VALID_AUTONOMY.has(dir.defaultMode as AutonomyMode)) {
      cleanDir.defaultMode = dir.defaultMode as AutonomyMode;
    }
    if (VALID_SKILLS.has(dir.defaultSkill as SkillId)) {
      cleanDir.defaultSkill = dir.defaultSkill as SkillId;
    }
    if (VALID_APPROVAL.has(dir.editApproval as EditApprovalPolicy)) {
      cleanDir.editApproval = dir.editApproval as EditApprovalPolicy;
    }
    if (VALID_SOURCING.has(dir.onlineSourcing as OnlineSourcingPolicy)) {
      cleanDir.onlineSourcing = dir.onlineSourcing as OnlineSourcingPolicy;
    }
    if (VALID_REVIEW.has(dir.autoReview as AutoReviewMode)) {
      cleanDir.autoReview = dir.autoReview as AutoReviewMode;
    }
    if (dir.autoReviewThreshold !== undefined) {
      cleanDir.autoReviewThreshold = Math.round(clampNum(dir.autoReviewThreshold, 50, 95, 78));
    }
    if (typeof dir.autoIndexUploads === "boolean") {
      cleanDir.autoIndexUploads = dir.autoIndexUploads;
    }
    if (Object.keys(cleanDir).length > 0) out.director = cleanDir;
  }
  const aud = asRec(root.audio);
  if (Object.keys(aud).length > 0) {
    const cleanAud: NonNullable<ProjectSettingsOverride["audio"]> = {};
    if (VALID_TTS_PROVIDERS.has(aud.ttsProvider as TtsProviderId)) {
      cleanAud.ttsProvider = aud.ttsProvider as TtsProviderId;
    }
    if (typeof aud.ttsVoice === "string" && aud.ttsVoice.trim()) {
      cleanAud.ttsVoice = aud.ttsVoice.trim();
    }
    if (aud.ttsSpeed !== undefined) {
      cleanAud.ttsSpeed = Math.round(clampNum(aud.ttsSpeed, 0.75, 1.4, 1.0) * 100) / 100;
    }
    if (typeof aud.ttsStyle === "string") {
      cleanAud.ttsStyle = aud.ttsStyle.trim();
    }
    if (VALID_CAPTIONS.has(aud.defaultCaptionStyle as CaptionStyle)) {
      cleanAud.defaultCaptionStyle = aud.defaultCaptionStyle as CaptionStyle;
    }
    if (typeof aud.autoRemoveFillers === "boolean") {
      cleanAud.autoRemoveFillers = aud.autoRemoveFillers;
    }
    if (VALID_DUCKING.has(aud.duckingStrength as AudioDuckingStrength)) {
      cleanAud.duckingStrength = aud.duckingStrength as AudioDuckingStrength;
    }
    if (Object.keys(cleanAud).length > 0) out.audio = cleanAud;
  }
  const st = asRec(root.studio);
  if (Object.keys(st).length > 0) {
    const cleanSt: NonNullable<ProjectSettingsOverride["studio"]> = {};
    if (VALID_CANVAS.has(st.defaultCanvasPreset as CanvasPresetId)) {
      cleanSt.defaultCanvasPreset = st.defaultCanvasPreset as CanvasPresetId;
    }
    const fps = Number(st.defaultFps);
    if (fps === 24 || fps === 30 || fps === 60) cleanSt.defaultFps = fps;
    const crf = Number(st.defaultExportCrf);
    if (crf === 17 || crf === 19 || crf === 23) cleanSt.defaultExportCrf = crf;
    if (typeof st.defaultExportDir === "string") cleanSt.defaultExportDir = st.defaultExportDir.trim();
    if (typeof st.snapByDefault === "boolean") cleanSt.snapByDefault = st.snapByDefault;
    if (st.defaultPhotoDurationSec !== undefined) {
      cleanSt.defaultPhotoDurationSec = Math.round(clampNum(st.defaultPhotoDurationSec, 1.0, 10.0, 3.0) * 10) / 10;
    }
    if (VALID_TRANSITION.has(st.defaultTransition as DefaultTransitionKind)) {
      cleanSt.defaultTransition = st.defaultTransition as DefaultTransitionKind;
    }
    if (Object.keys(cleanSt).length > 0) out.studio = cleanSt;
  }
  return out;
}

export function formatBrandKitRules(kit: BrandKitSettings): string {
  if (!kit.enabled) return "";
  const parts: string[] = [];
  if (kit.channelName.trim()) parts.push(`Channel/Brand: ${kit.channelName.trim()}`);
  if (kit.accentColor) parts.push(`Primary Accent Color: ${kit.accentColor} (use for title accents, chart highlights, and motion graphic rules)`);
  if (kit.defaultLut && kit.defaultLut !== "none") {
    parts.push(`Preferred Film LUT: ${kit.defaultLut}`);
  }
  if (kit.defaultCaptionStyle) {
    parts.push(`Preferred Caption Style: ${kit.defaultCaptionStyle}`);
  }
  if (kit.brandNotes.trim()) {
    parts.push(`Brand Tone & Typography Notes: ${kit.brandNotes.trim()}`);
  }
  return parts.length > 0 ? `CHANNEL BRAND KIT (ALWAYS APPLY):\n- ${parts.join("\n- ")}` : "";
}

export function resolveEffectiveSettings(
  user: AppSettings,
  project?: ProjectSettingsOverride | null
): EffectiveSettings {
  const p = project ?? {};
  const globalRules = user.director.globalStyleRules.trim();
  const projectRules = (p.projectStyleRules ?? "").trim();
  const brandRules = formatBrandKitRules(user.brandKit);
  const effectiveStyleRules = [
    brandRules,
    globalRules ? `GLOBAL STUDIO RULES:\n${globalRules}` : "",
    projectRules ? `PROJECT-SPECIFIC RULES:\n${projectRules}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const switchedTtsProvider =
    Boolean(p.audio?.ttsProvider) && p.audio?.ttsProvider !== user.audio.ttsProvider;

  return {
    version: 1,
    ai: { ...user.ai },
    director: {
      ...user.director,
      ...(p.director ?? {}),
    },
    brandKit: { ...user.brandKit },
    audio: {
      ...user.audio,
      ...(switchedTtsProvider ? { ttsVoice: "", ttsStyle: "" } : {}),
      ...(p.audio ?? {}),
    },
    studio: {
      ...user.studio,
      ...(p.studio ?? {}),
    },
    integrations: { ...user.integrations },
    updates: { ...user.updates },
    projectStyleRules: projectRules,
    effectiveStyleRules,
  };
}

export function getActiveTtsConfig(audio: AppSettings["audio"]): {
  provider: TtsProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  style: string;
  speed: number;
} {
  const provider = audio.ttsProvider;
  const provCfg = audio.ttsProviders?.[provider] ?? DEFAULT_TTS_PROVIDERS[provider];
  return {
    provider,
    baseUrl: provCfg.baseUrl || DEFAULT_TTS_PROVIDERS[provider].baseUrl,
    apiKey: provCfg.apiKey || "",
    model: provCfg.model || DEFAULT_TTS_PROVIDERS[provider].model,
    voice: audio.ttsVoice || provCfg.voice || DEFAULT_TTS_PROVIDERS[provider].voice,
    style: audio.ttsStyle || provCfg.style || "",
    speed: audio.ttsSpeed || 1.0,
  };
}

export function settingsToOpenAiConfig(settings: AppSettings): OpenAiConfig {
  return {
    baseUrl: settings.ai.baseUrl,
    apiKey: settings.ai.apiKey,
    model: settings.ai.model,
    visionModel: settings.ai.visionModel || undefined,
    visionDetail: settings.ai.visionDetail,
  };
}

export function duckingMultiplierForStrength(strength: AudioDuckingStrength): number {
  switch (strength) {
    case "subtle":
      return 0.45;
    case "broadcast":
      return 0.14;
    case "balanced":
    default:
      return 0.26;
  }
}

export function canvasDimensionsForPreset(preset: CanvasPresetId): { width: number; height: number } {
  const info = CANVAS_PRESETS[preset] ?? CANVAS_PRESETS["16:9_1080p"];
  return { width: info.width, height: info.height };
}
