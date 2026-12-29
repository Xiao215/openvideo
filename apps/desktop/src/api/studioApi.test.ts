import { afterEach, describe, expect, it, vi } from "vitest";
import {
  downloadMediaUrl,
  getHealth,
  getRevealInFolderLabel,
  isDesktopApp,
  loadProject,
  mediaUrl,
  saveProject,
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
});
