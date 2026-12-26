import type {
  AutonomyMode,
  CaptionStyle,
  OpenAiConfig,
  SkillId,
} from "./types";

export type VisionDetailMode = "low" | "high";
export type EditApprovalPolicy = "review_diffs" | "auto_apply";
export type OnlineSourcingPolicy = "auto" | "ask" | "local_only";
export type AutoReviewMode = "off" | "report_only" | "auto_fix";
export type AudioDuckingStrength = "subtle" | "balanced" | "broadcast";
export type CanvasPresetId = "16:9_1080p" | "9:16_1080p" | "16:9_4k" | "1:1_1080p";
export type DefaultTransitionKind = "cut" | "crossfade" | "dip_black";
export type UpdateChannel = "stable" | "beta";
export type SettingsTabId = "ai" | "director" | "audio" | "studio" | "integrations";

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
    globalStyleRules: string;
  };
  audio: {
    ttsVoice: string;
    ttsSpeed: number;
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

export const TTS_VOICE_OPTIONS: Array<{ value: string; label: string; meta: string }> = [
  { value: "auto", label: "Auto (Best Available)", meta: "Free Neural / OpenAI" },
  { value: "en-US-AvaMultilingualNeural", label: "Ava (Multilingual)", meta: "Free Neural · EN/ZH" },
  { value: "en-US-AndrewMultilingualNeural", label: "Andrew (Multilingual)", meta: "Free Neural · EN/ZH" },
  { value: "en-US-BrianMultilingualNeural", label: "Brian (Narrator)", meta: "Free Neural · Warm" },
  { value: "en-GB-SoniaNeural", label: "Sonia (UK)", meta: "Free Neural · Crisp" },
  { value: "zh-CN-XiaoxiaoNeural", label: "Xiaoxiao (晓晓)", meta: "Free Neural · ZH Female" },
  { value: "zh-CN-YunxiNeural", label: "Yunxi (云希)", meta: "Free Neural · ZH Male" },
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
    autoReview: "auto_fix",
    autoReviewThreshold: 78,
    globalStyleRules: "",
  },
  audio: {
    ttsVoice: "auto",
    ttsSpeed: 1.0,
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
    channel: "stable",
    autoCheck: true,
    autoDownload: true,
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
const VALID_REVIEW = new Set<AutoReviewMode>(["off", "report_only", "auto_fix"]);
const VALID_CAPTIONS = new Set<CaptionStyle>(["clean", "pop", "cinema", "bilingual"]);
const VALID_DUCKING = new Set<AudioDuckingStrength>(["subtle", "balanced", "broadcast"]);
const VALID_CANVAS = new Set<CanvasPresetId>(["16:9_1080p", "9:16_1080p", "16:9_4k", "1:1_1080p"]);
const VALID_TRANSITION = new Set<DefaultTransitionKind>(["cut", "crossfade", "dip_black"]);
const VALID_UPDATE_CHANNEL = new Set<UpdateChannel>(["stable", "beta"]);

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
      globalStyleRules:
        typeof director.globalStyleRules === "string"
          ? director.globalStyleRules
          : DEFAULT_APP_SETTINGS.director.globalStyleRules,
    },
    audio: {
      ttsVoice:
        typeof audio.ttsVoice === "string" && audio.ttsVoice.trim()
          ? audio.ttsVoice.trim()
          : DEFAULT_APP_SETTINGS.audio.ttsVoice,
      ttsSpeed: Math.round(clampNum(audio.ttsSpeed, 0.75, 1.4, DEFAULT_APP_SETTINGS.audio.ttsSpeed) * 100) / 100,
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
    },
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
    if (Object.keys(cleanDir).length > 0) out.director = cleanDir;
  }
  const aud = asRec(root.audio);
  if (Object.keys(aud).length > 0) {
    const cleanAud: NonNullable<ProjectSettingsOverride["audio"]> = {};
    if (typeof aud.ttsVoice === "string" && aud.ttsVoice.trim()) {
      cleanAud.ttsVoice = aud.ttsVoice.trim();
    }
    if (aud.ttsSpeed !== undefined) {
      cleanAud.ttsSpeed = Math.round(clampNum(aud.ttsSpeed, 0.75, 1.4, 1.0) * 100) / 100;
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

export function resolveEffectiveSettings(
  user: AppSettings,
  project?: ProjectSettingsOverride | null
): EffectiveSettings {
  const p = project ?? {};
  const globalRules = user.director.globalStyleRules.trim();
  const projectRules = (p.projectStyleRules ?? "").trim();
  const effectiveStyleRules = [
    globalRules ? `GLOBAL STUDIO RULES:\n${globalRules}` : "",
    projectRules ? `PROJECT-SPECIFIC RULES:\n${projectRules}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    version: 1,
    ai: { ...user.ai },
    director: {
      ...user.director,
      ...(p.director ?? {}),
    },
    audio: {
      ...user.audio,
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
