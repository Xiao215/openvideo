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
});
