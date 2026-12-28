import {
  DEFAULT_APP_SETTINGS,
  sanitizeAppSettings,
  settingsToOpenAiConfig,
  type AppSettings,
  type OpenAiConfig,
} from "@video-editor/shared";
import { APP_VERSION, defaultUpdateChannelForVersion } from "./appUpdater";

export function loadInitialSettingsFromStorage(): AppSettings {
  const defaultChannel = defaultUpdateChannelForVersion(APP_VERSION);
  try {
    const unifiedRaw = localStorage.getItem("openvideo.settings");
    if (unifiedRaw) {
      const parsed = JSON.parse(unifiedRaw) as Record<string, unknown>;
      const hasExplicitChannel =
        parsed &&
        typeof parsed === "object" &&
        parsed.updates &&
        typeof parsed.updates === "object" &&
        "channel" in (parsed.updates as Record<string, unknown>);
      const clean = sanitizeAppSettings(parsed);
      return hasExplicitChannel
        ? clean
        : { ...clean, updates: { ...clean.updates, channel: defaultChannel } };
    }
    // One-time migration from legacy individual localStorage keys
    const legacyAiRaw = localStorage.getItem("cutgraph.aiConfig");
    const legacyAi = legacyAiRaw ? (JSON.parse(legacyAiRaw) as Partial<OpenAiConfig>) : {};
    const legacyRules = localStorage.getItem("openvideo.styleRules") ?? "";
    const legacyAutoReview = localStorage.getItem("cutgraph.autoReview");
    const legacyPexels = localStorage.getItem("openvideo.pexelsKey") ?? "";
    const legacyPixabay = localStorage.getItem("openvideo.pixabayKey") ?? "";
    const legacySnap = localStorage.getItem("cutgraph.snapEnabled");
    return sanitizeAppSettings({
      ...DEFAULT_APP_SETTINGS,
      ai: {
        ...DEFAULT_APP_SETTINGS.ai,
        ...(legacyAi.baseUrl ? { baseUrl: legacyAi.baseUrl } : {}),
        ...(typeof legacyAi.apiKey === "string" ? { apiKey: legacyAi.apiKey } : {}),
        ...(legacyAi.model ? { model: legacyAi.model } : {}),
        ...(typeof legacyAi.visionModel === "string" ? { visionModel: legacyAi.visionModel } : {}),
      },
      director: {
        ...DEFAULT_APP_SETTINGS.director,
        autoReview: legacyAutoReview === "0" ? "off" : DEFAULT_APP_SETTINGS.director.autoReview,
        globalStyleRules: legacyRules,
      },
      studio: {
        ...DEFAULT_APP_SETTINGS.studio,
        snapByDefault: legacySnap === "0" ? false : DEFAULT_APP_SETTINGS.studio.snapByDefault,
      },
      integrations: {
        pexelsApiKey: legacyPexels,
        pixabayApiKey: legacyPixabay,
      },
      updates: {
        ...DEFAULT_APP_SETTINGS.updates,
        channel: defaultChannel,
      },
    });
  } catch {
    return {
      ...DEFAULT_APP_SETTINGS,
      updates: { ...DEFAULT_APP_SETTINGS.updates, channel: defaultChannel },
    };
  }
}

export function syncSettingsToLocalStorage(next: AppSettings): void {
  try {
    localStorage.setItem("openvideo.settings", JSON.stringify(next));
    localStorage.setItem("cutgraph.aiConfig", JSON.stringify(settingsToOpenAiConfig(next)));
    localStorage.setItem("openvideo.styleRules", next.director.globalStyleRules);
    localStorage.setItem("cutgraph.autoReview", next.director.autoReview === "off" ? "0" : "1");
    if (next.integrations.pexelsApiKey) {
      localStorage.setItem("openvideo.pexelsKey", next.integrations.pexelsApiKey);
    } else {
      localStorage.removeItem("openvideo.pexelsKey");
    }
    if (next.integrations.pixabayApiKey) {
      localStorage.setItem("openvideo.pixabayKey", next.integrations.pixabayApiKey);
    } else {
      localStorage.removeItem("openvideo.pixabayKey");
    }
  } catch {
    // ignore storage errors
  }
}
