import { describe, expect, it } from "vitest";
import { DEFAULT_APP_SETTINGS } from "@video-editor/shared";
import {
  loadInitialSettingsFromStorage,
  readStorageWithLegacyFallback,
  removeStorageKey,
  STORAGE_KEYS,
  syncSettingsToLocalStorage,
  writeStorageKey,
} from "./settingsStorage";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, String(value));
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

describe("settingsStorage openvideo.* keys with cutgraph.* legacy fallback", () => {
  it("transparently falls back to legacy cutgraph.* key and migrates to openvideo.* on first read", () => {
    const store = createMemoryStorage({
      "cutgraph.lastProjectDir": "/tmp/demo.vproj",
      "cutgraph.timelineHeight": "360",
      "cutgraph.pxPerSec": "48",
      "cutgraph.snapEnabled": "0",
    });

    expect(readStorageWithLegacyFallback("lastProjectDir", store)).toBe("/tmp/demo.vproj");
    expect(store.getItem("openvideo.lastProjectDir")).toBe("/tmp/demo.vproj");

    expect(readStorageWithLegacyFallback("timelineHeight", store)).toBe("360");
    expect(store.getItem("openvideo.timelineHeight")).toBe("360");

    expect(readStorageWithLegacyFallback("pxPerSec", store)).toBe("48");
    expect(store.getItem("openvideo.pxPerSec")).toBe("48");

    expect(readStorageWithLegacyFallback("snapEnabled", store)).toBe("0");
    expect(store.getItem("openvideo.snapEnabled")).toBe("0");
  });

  it("prefers openvideo.* over legacy cutgraph.* when both exist", () => {
    const store = createMemoryStorage({
      "openvideo.pxPerSec": "64",
      "cutgraph.pxPerSec": "22",
    });
    expect(readStorageWithLegacyFallback("pxPerSec", store)).toBe("64");
  });

  it("writes exclusively to openvideo.* keys and never creates new cutgraph.* keys", () => {
    const store = createMemoryStorage();
    writeStorageKey("lastProjectDir", "/tmp/new.vproj", store);
    writeStorageKey("timelineHeight", "340", store);
    writeStorageKey("pxPerSec", "50", store);
    writeStorageKey("snapEnabled", "1", store);

    expect(store.getItem("openvideo.lastProjectDir")).toBe("/tmp/new.vproj");
    expect(store.getItem("openvideo.timelineHeight")).toBe("340");
    expect(store.getItem("openvideo.pxPerSec")).toBe("50");
    expect(store.getItem("openvideo.snapEnabled")).toBe("1");

    for (const { legacy } of Object.values(STORAGE_KEYS)) {
      expect(store.getItem(legacy)).toBeNull();
    }
  });

  it("removes both openvideo.* and legacy cutgraph.* keys so deleted state is not resurrected", () => {
    const store = createMemoryStorage({
      "openvideo.lastProjectDir": "/tmp/deleted.vproj",
      "cutgraph.lastProjectDir": "/tmp/deleted.vproj",
    });
    removeStorageKey("lastProjectDir", store);
    expect(store.getItem("openvideo.lastProjectDir")).toBeNull();
    expect(store.getItem("cutgraph.lastProjectDir")).toBeNull();
    expect(readStorageWithLegacyFallback("lastProjectDir", store)).toBeNull();
  });

  it("migrates legacy cutgraph.aiConfig on load and writes openvideo.aiConfig on sync", () => {
    const store = createMemoryStorage({
      "cutgraph.aiConfig": JSON.stringify({
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        model: "gpt-4.1",
      }),
      "cutgraph.autoReview": "0",
      "cutgraph.snapEnabled": "0",
    });

    const loaded = loadInitialSettingsFromStorage(store);
    expect(loaded.ai.baseUrl).toBe("https://api.example.com/v1");
    expect(loaded.ai.apiKey).toBe("sk-test");
    expect(loaded.ai.model).toBe("gpt-4.1");
    expect(loaded.director.autoReview).toBe("off");
    expect(loaded.studio.snapByDefault).toBe(false);
    expect(store.getItem("openvideo.aiConfig")).not.toBeNull();

    const cleanStore = createMemoryStorage();
    syncSettingsToLocalStorage(
      {
        ...DEFAULT_APP_SETTINGS,
        ai: { ...DEFAULT_APP_SETTINGS.ai, model: "gpt-4.1-mini" },
      },
      cleanStore
    );
    expect(cleanStore.getItem("openvideo.settings")).not.toBeNull();
    expect(cleanStore.getItem("openvideo.aiConfig")).not.toBeNull();
    expect(cleanStore.getItem("openvideo.autoReview")).toBe("0");
    expect(cleanStore.getItem("cutgraph.aiConfig")).toBeNull();
    expect(cleanStore.getItem("cutgraph.autoReview")).toBeNull();
  });

  it("migrates legacy auto_fix default once to off while preserving explicit future opt-ins", () => {
    const legacyStore = createMemoryStorage({
      "openvideo.settings": JSON.stringify({
        ...DEFAULT_APP_SETTINGS,
        director: { ...DEFAULT_APP_SETTINGS.director, autoReview: "auto_fix" },
      }),
    });
    const firstLoad = loadInitialSettingsFromStorage(legacyStore);
    expect(firstLoad.director.autoReview).toBe("off");
    expect(legacyStore.getItem("openvideo.migratedAutoReviewOptIn")).toBe("1");

    // If user explicitly turns it back on afterward, preserve their choice!
    syncSettingsToLocalStorage(
      { ...firstLoad, director: { ...firstLoad.director, autoReview: "auto_fix" } },
      legacyStore
    );
    const secondLoad = loadInitialSettingsFromStorage(legacyStore);
    expect(secondLoad.director.autoReview).toBe("auto_fix");
  });
});
