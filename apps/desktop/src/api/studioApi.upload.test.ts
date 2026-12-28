import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadProjectFileRaw } from "./studioApi";

describe("uploadProjectFileRaw", () => {
  const origFetch = globalThis.fetch;
  const origFileReader = globalThis.FileReader;

  afterEach(() => {
    globalThis.fetch = origFetch;
    globalThis.FileReader = origFileReader;
    vi.restoreAllMocks();
  });

  it("streams raw File bytes to /api/project/upload-raw with required headers", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({ ok: true, asset: { id: "a_raw" }, project: { project_dir: "/tmp/p" } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const file = new File([new Uint8Array([1, 2, 3, 4])], "clip.mp4", { type: "video/mp4" });
    const res = await uploadProjectFileRaw("/tmp/p", file);

    expect(res.ok).toBe(true);
    expect(res.asset.id).toBe("a_raw");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/api/project/upload-raw?");
    expect(String(url)).toContain("projectDir=%2Ftmp%2Fp");
    expect(String(url)).toContain("fileName=clip.mp4");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(file);
    expect((init?.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/octet-stream"
    );
    expect((init?.headers as Record<string, string>)["X-OpenVideo-Upload"]).toBe("1");
  });

  it("falls back transparently to /api/project/upload when server returns 404", async () => {
    class MockFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = "data:video/mp4;base64,AQIDBA==";
        this.onload?.();
      }
    }
    globalThis.FileReader = MockFileReader as unknown as typeof FileReader;

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, asset: { id: "a_fallback" }, project: { project_dir: "/tmp/p" } }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const file = new File([new Uint8Array([1, 2, 3, 4])], "clip.mp4", { type: "video/mp4" });
    const res = await uploadProjectFileRaw("/tmp/p", file);

    expect(res.ok).toBe(true);
    expect(res.asset.id).toBe("a_fallback");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]![0])).toBe("/api/project/upload");
    const fallbackBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body));
    expect(fallbackBody).toMatchObject({
      projectDir: "/tmp/p",
      filename: "clip.mp4",
      mimeType: "video/mp4",
      base64: "AQIDBA==",
    });
  });
});
