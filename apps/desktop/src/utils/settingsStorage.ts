import {
  DEFAULT_APP_SETTINGS,
  sanitizeAppSettings,
  settingsToOpenAiConfig,
  type AppSettings,
  type OpenAiConfig,
} from "@video-editor/shared";
import { APP_VERSION, defaultUpdateChannelForVersion } from "./appUpdater";

export const STORAGE_KEYS = {
  lastProjectDir: { current: "openvideo.lastProjectDir", legacy: "cutgraph.lastProjectDir" },
  timelineHeight: { current: "openvideo.timelineHeight", legacy: "cutgraph.timelineHeight" },
  pxPerSec: { current: "openvideo.pxPerSec", legacy: "cutgraph.pxPerSec" },
  snapEnabled: { current: "openvideo.snapEnabled", legacy: "cutgraph.snapEnabled" },
  aiConfig: { current: "openvideo.aiConfig", legacy: "cutgraph.aiConfig" },
  autoReview: { current: "openvideo.autoReview", legacy: "cutgraph.autoReview" },
} as const;

export type ManagedStorageKey = keyof typeof STORAGE_KEYS;

/**
 * Read a clean `openvideo.*` localStorage key, transparently falling back to
 * and migrating from the legacy `cutgraph.*` key on first read.
 */
export function readStorageWithLegacyFallback(
  key: ManagedStorageKey,
  storage: Pick<Storage, "getItem" | "setItem"> | null =
    typeof localStorage !== "undefined" ? localStorage : null
): string | null {
  if (!storage) return null;
  const { current, legacy } = STORAGE_KEYS[key];
  try {
    const val = storage.getItem(current);
    if (val !== null) return val;
    const legacyVal = storage.getItem(legacy);
    if (legacyVal !== null) {
      try {
        storage.setItem(current, legacyVal);
      } catch {
        // ignore migration write errors
      }
      return legacyVal;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Write to the clean `openvideo.*` localStorage key.
 */
export function writeStorageKey(
  key: ManagedStorageKey,
  value: string,
  storage: Pick<Storage, "setItem"> | null =
    typeof localStorage !== "undefined" ? localStorage : null
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEYS[key].current, value);
  } catch {
    // ignore storage write errors
  }
}

/**
 * Remove both the clean `openvideo.*` key and its legacy `cutgraph.*` key so
 * deleted values are never resurrected by the one-time legacy fallback.
 */
export function removeStorageKey(
  key: ManagedStorageKey,
  storage: Pick<Storage, "removeItem"> | null =
    typeof localStorage !== "undefined" ? localStorage : null
): void {
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEYS[key].current);
    storage.removeItem(STORAGE_KEYS[key].legacy);
  } catch {
    // ignore storage remove errors
  }
}

export function loadInitialSettingsFromStorage(
  storage: Pick<Storage, "getItem" | "setItem"> | null =
    typeof localStorage !== "undefined" ? localStorage : null
): AppSettings {
  const defaultChannel = defaultUpdateChannelForVersion(APP_VERSION);
  if (!storage) {
    return {
      ...DEFAULT_APP_SETTINGS,
      updates: { ...DEFAULT_APP_SETTINGS.updates, channel: defaultChannel },
    };
  }
  try {
    const unifiedRaw = storage.getItem("openvideo.settings");
    if (unifiedRaw) {
      const parsed = JSON.parse(unifiedRaw) as Record<string, unknown>;
      const hasExplicitChannel =
        parsed &&
        typeof parsed === "object" &&
        parsed.updates &&
        typeof parsed.updates === "object" &&
        "channel" in (parsed.updates as Record<string, unknown>);
      let clean = sanitizeAppSettings(parsed);
      let migratedAutoReview = false;
      // One-time migration: Auto Visual Review is now opt-in ("off" by default, suggested via /review in the composer).
      // Migrate legacy installs that inherited the old "auto_fix" / "major_only" default without overwriting future user choices.
      if (!storage.getItem("openvideo.migratedAutoReviewOptIn")) {
        try {
          storage.setItem("openvideo.migratedAutoReviewOptIn", "1");
          if (clean.director.autoReview === "auto_fix" || clean.director.autoReview === "major_only") {
            clean = { ...clean, director: { ...clean.director, autoReview: "off" } };
            migratedAutoReview = true;
            writeStorageKey("autoReview", "0", storage);
          }
        } catch {
          // ignore storage write errors
        }
      }
      const resolved = hasExplicitChannel
        ? clean
        : { ...clean, updates: { ...clean.updates, channel: defaultChannel } };
      if (migratedAutoReview) {
        try {
          storage.setItem("openvideo.settings", JSON.stringify(resolved));
        } catch {
          // ignore storage write errors
        }
      }
      return resolved;
    }
    // One-time migration from individual openvideo.* / legacy cutgraph.* localStorage keys
    const legacyAiRaw = readStorageWithLegacyFallback("aiConfig", storage);
    const legacyAi = legacyAiRaw ? (JSON.parse(legacyAiRaw) as Partial<OpenAiConfig>) : {};
    const legacyRules = storage.getItem("openvideo.styleRules") ?? "";
    const legacyAutoReview = readStorageWithLegacyFallback("autoReview", storage);
    const legacyPexels = storage.getItem("openvideo.pexelsKey") ?? "";
    const legacyPixabay = storage.getItem("openvideo.pixabayKey") ?? "";
    const legacySnap = readStorageWithLegacyFallback("snapEnabled", storage);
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

export function syncSettingsToLocalStorage(
  next: AppSettings,
  storage: Pick<Storage, "setItem" | "removeItem"> | null =
    typeof localStorage !== "undefined" ? localStorage : null
): void {
  if (!storage) return;
  try {
    storage.setItem("openvideo.settings", JSON.stringify(next));
    writeStorageKey("aiConfig", JSON.stringify(settingsToOpenAiConfig(next)), storage);
    storage.setItem("openvideo.styleRules", next.director.globalStyleRules);
    writeStorageKey("autoReview", next.director.autoReview === "off" ? "0" : "1", storage);
    if (next.integrations.pexelsApiKey) {
      storage.setItem("openvideo.pexelsKey", next.integrations.pexelsApiKey);
    } else {
      storage.removeItem("openvideo.pexelsKey");
    }
    if (next.integrations.pixabayApiKey) {
      storage.setItem("openvideo.pixabayKey", next.integrations.pixabayApiKey);
    } else {
      storage.removeItem("openvideo.pixabayKey");
    }
  } catch {
    // ignore storage errors
  }
}
