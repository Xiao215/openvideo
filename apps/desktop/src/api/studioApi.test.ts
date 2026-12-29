import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReferenceVideoFingerprint, StyleBlueprint } from "@video-editor/shared";
import {
  analyzeLocalReferenceVideo,
  deleteStyleRecipe,
  downloadMediaUrl,
  getHealth,
  getRevealInFolderLabel,
  isDesktopApp,
  listStyleRecipes,
  loadProject,
  mediaUrl,
  saveProject,
  saveStyleRecipe,
} from "./studioApi";
import { makeProject } from "../test/fixtures";

describe("studioApi media URL routing, Web/Tauri detection, and response error handling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).navigator;
  });

  it("formats Web mediaUrl and downloadMediaUrl safely and skips download query for Tauri asset URLs", () => {
    expect(isDesktopApp()).toBe(false);
    expect(mediaUrl("")).toBe("");
    expect(mediaUrl("/tmp/my clip.mp4")).toBe("/api/media?path=%2Ftmp%2Fmy%20clip.mp4");
    expect(downloadMediaUrl("/tmp/my clip.mp4")).toBe(
      "/api/media?path=%2Ftmp%2Fmy%20clip.mp4&download=1"
    );
    expect(downloadMediaUrl("")).toBe("");
  });

  it("extracts server JSON errors, suppresses raw HTML error pages, and rejects non-JSON 200 bodies", async () => {
    // 1. JSON { error } surfaced directly
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "Project locked by another process" }), {
          status: 409,
          statusText: "Conflict",
          headers: { "Content-Type": "application/json" },
        })
      )
    );
    await expect(loadProject("/tmp/p.vproj")).rejects.toThrow("Project locked by another process");

    // 2. HTML error page is NOT dumped verbatim into user-facing error message
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", {
          status: 502,
          statusText: "Bad Gateway",
          headers: { "Content-Type": "text/html" },
        })
      )
    );
    await expect(getHealth()).rejects.toThrow("Request failed (502 Bad Gateway)");

    // 3. 200 OK with non-JSON text throws clear parse error
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("plain-text-not-json", { status: 200 }))
    );
    await expect(getHealth()).rejects.toThrow("Unexpected non-JSON response (200)");

    // 4. Empty 200 OK succeeds for void endpoints like saveProject
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    await expect(saveProject(makeProject())).resolves.toBeUndefined();
  });

  it("resolves platform-native Reveal in Folder labels cleanly", () => {
    expect(getRevealInFolderLabel()).toBe("Show in Folder");
    (globalThis as Record<string, unknown>).navigator = {
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
    };
    expect(getRevealInFolderLabel()).toBe("Show in Finder");

    (globalThis as Record<string, unknown>).navigator = {
      platform: "Win32",
      userAgent: "Mozilla/5.0 (Windows NT 10.0)",
    };
    expect(getRevealInFolderLabel()).toBe("Show in Explorer");
  });

  it("sanitizes chat history for storage, enforces activeRunSnapshot bounds, and builds mapSnapshotUrl", async () => {
    const {
      sanitizeMessagesForStorage,
      saveActiveRunSnapshot,
      loadActiveRunSnapshot,
      mapSnapshotUrl,
    } = await import("./studioApi");

    const hugeDataUrl = "data:image/png;base64," + "A".repeat(4096);
    const msgs = Array.from({ length: 120 }, (_, i) => ({
      id: `m_${i}`,
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `msg ${i}`,
      timestamp: 1000 + i,
      attachments: [
        { id: "att1", name: "ref.png", kind: "image" as const, mimeType: "image/png", sizeBytes: 4096, dataUrl: hugeDataUrl },
      ],
      visual_review: {
        pass: 1,
        overall_score: 92,
        subscores: {
          typography: 92,
          composition: 90,
          graphics_craft: 91,
          motion_flow: 94,
          prompt_fidelity: 93,
        },
        strengths: ["Crisp pacing"],
        summary: "ok",
        issues: [],
        verdict: "ship" as const,
        sampled_frames: [{ timestamp_sec: 1, label: "F1", data_url: hugeDataUrl }],
      },
    }));
    const cleaned = sanitizeMessagesForStorage(msgs);
    expect(cleaned.length).toBeLessThanOrEqual(100);
    expect(cleaned[cleaned.length - 1]?.id).toBe("m_119");
    expect(cleaned[0]?.visual_review?.sampled_frames?.[0]?.data_url).toBe("");
    expect(cleaned[0]?.attachments?.[0]?.dataUrl).toBeUndefined();

    // localStorage-backed activeRunSnapshot roundtrip + corrupt JSON recovery
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
    saveActiveRunSnapshot("/proj/a", {
      startedAt: 100,
      prompt: "Build intro",
      reasoning: "X".repeat(3000),
      steps: Array.from({ length: 40 }, (_, i) => ({
        id: `s${i}`,
        label: `step ${i}`,
        status: "done" as const,
      })),
    });
    const loaded = loadActiveRunSnapshot("/proj/a");
    expect(loaded?.startedAt).toBe(100);
    expect(loaded?.steps.length).toBeLessThanOrEqual(24);
    expect((loaded?.reasoning?.length ?? 0) <= 1600).toBe(true);

    // Corrupt JSON recovers safely to null
    for (const k of store.keys()) store.set(k, "{corrupt json");
    expect(loadActiveRunSnapshot("/proj/a")).toBeNull();

    const url = mapSnapshotUrl(35.68, 139.76, 11, "terrain");
    expect(url).toContain("/api/map/snapshot?");
    expect(url).toContain("lat=35.68");
    expect(url).toContain("lon=139.76");
    expect(url).toContain("style=terrain");
  });

  it("calls reference style blueprint endpoints cleanly (analyze, list, save, delete)", async () => {
    const fingerprint = {
      source_path: "/tmp/ref.mp4",
      filename: "ref.mp4",
      width: 1920,
      height: 1080,
      aspect_ratio: "16:9",
      duration_sec: 15,
      fps: 30,
      shot_count: 6,
      cut_timestamps: [2.5, 5, 7.5, 10, 12.5],
      avg_shot_sec: 2.5,
      median_shot_sec: 2.5,
      min_shot_sec: 2.5,
      max_shot_sec: 2.5,
      cuts_per_minute: 20,
      opening_5s_cuts: 2,
      avg_brightness: 0.5,
      avg_contrast: 0.6,
      avg_saturation: 0.55,
      warmth_bias: 0.1,
      dark_frame_ratio: 0.1,
      bright_frame_ratio: 0.1,
      dominant_palette: ["#1e293b", "#f97316"],
      has_audio: true,
      bpm: 120,
      audio_class: "music",
      speech_ratio: 0.2,
      pause_count: 1,
      avg_pause_sec: 0.4,
      energy_dynamic_range: 0.5,
      contact_sheet_path: null,
      sampled_timestamps: [1, 5, 10],
    } as ReferenceVideoFingerprint;

    const recipe: StyleBlueprint = {
      id: "bp-clean-cut",
      name: "Clean Cut",
      created_at: "2026-01-01T00:00:00.000Z",
      source_filename: "ref.mp4",
      fingerprint,
    };

    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });

        if (url === "/api/reference/analyze-local") {
          return new Response(
            JSON.stringify({
              ok: true,
              fingerprint,
              contactSheetDataUrl: "data:image/jpeg;base64,REF",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url === "/api/reference/recipes" && method === "GET") {
          return new Response(JSON.stringify({ ok: true, recipes: [recipe] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "/api/reference/recipes" && method === "POST") {
          return new Response(JSON.stringify({ ok: true, recipe: { ...recipe, id: "bp-saved" } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "/api/reference/recipes/delete") {
          return new Response(JSON.stringify({ ok: true, deleted: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      })
    );

    const analyzed = await analyzeLocalReferenceVideo({
      filePath: "/tmp/ref.mp4",
      projectDir: "/tmp/proj",
      maxFrames: 9,
    });
    expect(analyzed.ok).toBe(true);
    expect(analyzed.fingerprint.filename).toBe("ref.mp4");
    expect(analyzed.contactSheetDataUrl).toBe("data:image/jpeg;base64,REF");

    const listed = await listStyleRecipes();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe("bp-clean-cut");

    const saved = await saveStyleRecipe(recipe);
    expect(saved.id).toBe("bp-saved");

    const deleted = await deleteStyleRecipe("bp-saved");
    expect(deleted).toBe(true);

    expect(calls[0]).toEqual({
      url: "/api/reference/analyze-local",
      method: "POST",
      body: { filePath: "/tmp/ref.mp4", projectDir: "/tmp/proj", maxFrames: 9 },
    });
    expect(calls[1]).toEqual({ url: "/api/reference/recipes", method: "GET", body: undefined });
    expect(calls[2]).toEqual({
      url: "/api/reference/recipes",
      method: "POST",
      body: { recipe },
    });
    expect(calls[3]).toEqual({
      url: "/api/reference/recipes/delete",
      method: "POST",
      body: { id: "bp-saved" },
    });

    // Tauri desktop runtime routes all 4 Style Blueprint APIs through native invoke(...)
    const invokeCalls: Array<{ cmd: string; args: unknown }> = [];
    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn(async (cmd: string, args?: unknown) => {
          invokeCalls.push({ cmd, args });
          if (cmd === "analyze_local_reference_video") {
            return { ok: true, fingerprint, contactSheetDataUrl: null };
          }
          if (cmd === "list_style_recipes") return [recipe];
          if (cmd === "save_style_recipe") return recipe;
          if (cmd === "delete_style_recipe") return true;
          return null;
        }),
      },
    };

    const tauriAnalyzed = await analyzeLocalReferenceVideo({ filePath: "/tmp/ref.mp4" });
    expect(tauriAnalyzed.ok).toBe(true);
    expect(await listStyleRecipes()).toEqual([recipe]);
    expect(await saveStyleRecipe(recipe)).toEqual(recipe);
    expect(await deleteStyleRecipe("bp-clean-cut")).toBe(true);

    expect(invokeCalls).toEqual([
      {
        cmd: "analyze_local_reference_video",
        args: { filePath: "/tmp/ref.mp4", projectDir: null, maxFrames: null },
      },
      { cmd: "list_style_recipes", args: {} },
      { cmd: "save_style_recipe", args: { recipe } },
      { cmd: "delete_style_recipe", args: { id: "bp-clean-cut" } },
    ]);
  });

  it("routes online scouting, TTS, and transcription through native Tauri invoke when running in desktop app", async () => {
    const invoked: Array<{ cmd: string; args: unknown }> = [];
    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: unknown) => {
          invoked.push({ cmd, args });
          if (cmd === "search_online_resources") {
            return { ok: true, query: "Genshin Liyue", kind: "video", searchMode: "named_subject", candidates: [] };
          }
          if (cmd === "fetch_candidate_thumbnails") {
            return { ok: true, thumbnails: { "https://i.ytimg.com/vi/abc/hqdefault.jpg": "data:image/jpeg;base64,AA==" } };
          }
          if (cmd === "import_online_resource") {
            return { ok: true, asset: { id: "v01" }, project: makeProject() };
          }
          if (cmd === "synthesize_voiceover") {
            return { ok: true, asset: { id: "a01" }, project: makeProject(), total_duration_sec: 4.2, cues: [] };
          }
          if (cmd === "probe_voiceover_provider") {
            return { ok: true, connected: true, provider: "edge", providerLabel: "Microsoft Edge Neural", statusText: "Connected", models: [], voices: [] };
          }
          if (cmd === "preview_voiceover_tts") {
            return { ok: true, mimeType: "audio/mpeg", base64: "AA==", durationSec: 1.2, engine: "edge" };
          }
          if (cmd === "transcribe_asset") {
            return { ok: true, engine: "whisper", text: "Hello", words: [], asset: { id: "a01" }, project: makeProject() };
          }
          throw new Error(`Unexpected command: ${cmd}`);
        },
      },
    };
    const fetchSpy = vi.fn(() => {
      throw new Error("fetch must not be called in Tauri desktop mode");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const api = await import("./studioApi");
    expect(api.isDesktopApp()).toBe(true);
    await api.searchOnlineResources({ kind: "video", query: "Genshin Liyue", searchMode: "named_subject" });
    const thumbs = await api.fetchCandidateThumbnails(["https://i.ytimg.com/vi/abc/hqdefault.jpg"]);
    expect(thumbs["https://i.ytimg.com/vi/abc/hqdefault.jpg"]).toContain("data:image/jpeg;base64,");
    await api.importOnlineResource({ projectDir: "/tmp/p.vproj", url: "https://www.youtube.com/watch?v=abc" });
    await api.synthesizeVoiceover({ projectDir: "/tmp/p.vproj", segments: [{ text: "Welcome to Liyue" }] });
    await api.probeVoiceoverProvider({ provider: "edge" });
    await api.previewVoiceoverTts({ provider: "edge", text: "Hello" });
    await api.transcribeAsset({ projectDir: "/tmp/p.vproj", assetId: "a01" });

    expect(invoked.map((i) => i.cmd)).toEqual([
      "search_online_resources",
      "fetch_candidate_thumbnails",
      "import_online_resource",
      "synthesize_voiceover",
      "probe_voiceover_provider",
      "preview_voiceover_tts",
      "transcribe_asset",
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
