import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error ESM server module tested directly by Vitest
import {
  BGM_AUDIO_CAP_SEC,
  chooseSmartClipWindow,
  chooseSmartClipWindows,
  concatSectionFiles,
  fetchCandidateThumbnailsDataUrls,
  inferResourceSearchMode,
  LONG_SOURCE_WINDOW_SEC,
  normalizeVideoToH264,
  resolveYtDlpVideoWindow,
  scoreYouTubeCandidate,
  tokenizeQuery,
  ESTIMATED_SIGNALS_TAG as SERVER_ESTIMATED_SIGNALS_TAG,
} from "./resourceScout.mjs";
import { ESTIMATED_SIGNALS_TAG } from "@video-editor/shared";

describe("Server Resource Scout search mode inference & smart clip slicing", () => {
  it("distinguishes named_subject vs stock_broll cleanly across genres and respects explicit overrides", () => {
    expect(inferResourceSearchMode("sunset ocean waves", "video", "named_subject")).toBe("named_subject");
    expect(inferResourceSearchMode("Apollo 11 launch", "video", "stock_broll")).toBe("stock_broll");

    // Named subjects (games, films, products, specific landmarks, soundtracks)
    expect(inferResourceSearchMode("Hollow Knight Greenpath gameplay", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Interstellar docking scene trailer", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Apple WWDC Keynote demo", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Kyoto Fushimi Inari", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Zelda Breath of the Wild OST", "audio_bgm")).toBe("named_subject");
    expect(inferResourceSearchMode("genshin liyue", "video")).toBe("named_subject");

    // Generic scenic/lifestyle stock B-roll & SFX
    expect(inferResourceSearchMode("sunset ocean waves", "video")).toBe("stock_broll");
    expect(inferResourceSearchMode("city street night rain", "video")).toBe("stock_broll");
    expect(inferResourceSearchMode("warm acoustic instrumental", "audio_bgm")).toBe("stock_broll");
    expect(inferResourceSearchMode("rain on window", "audio_sfx")).toBe("stock_broll");
  });

  it("picks exact chapter match, Most-Replayed heatmap peak, or golden-third window cleanly", () => {
    // 1. Chapter match skips 2s fade-in and ignores intro chapters
    const chapWin = chooseSmartClipWindow(
      {
        duration: 600,
        chapters: [
          { title: "Intro", start_time: 0, end_time: 20 },
          { title: "Liyue Harbor Night Market", start_time: 140, end_time: 240 },
          { title: "Credits", start_time: 580, end_time: 600 },
        ],
      },
      "Liyue Harbor scenery",
      16
    );
    expect(chapWin.startSec).toBe(142);
    expect(chapWin.endSec).toBe(158);
    expect(chapWin.reason).toContain("chapter:");

    // 2. Heatmap peak skips opening 8% intro & closing 10% outro
    const heatWin = chooseSmartClipWindow(
      {
        duration: 200,
        heatmap: [
          { start_time: 0, end_time: 10, value: 1.0 }, // intro spike ignored (< 8%)
          { start_time: 40, end_time: 50, value: 0.3 },
          { start_time: 110, end_time: 120, value: 0.92 }, // real peak!
          { start_time: 190, end_time: 200, value: 0.99 }, // outro ignored (> 88%)
        ],
      },
      "unmatched query",
      16
    );
    expect(heatWin.reason).toBe("heatmap_peak");
    expect(heatWin.startSec).toBeGreaterThanOrEqual(105);
    expect(heatWin.endSec - heatWin.startSec).toBeCloseTo(16, 1);

    // 3. Golden-third fallback skips intros/logos when no chapters/heatmap exist
    const goldWin = chooseSmartClipWindow({ duration: 120 }, "", 16);
    expect(goldWin.reason).toBe("golden_third");
    expect(goldWin.startSec).toBeGreaterThanOrEqual(20);
    expect(goldWin.endSec - goldWin.startSec).toBeCloseTo(16, 1);

    // 4. Short videos keep full duration
    const shortWin = chooseSmartClipWindow({ duration: 15 }, "", 16);
    expect(shortWin.startSec).toBe(0);
    expect(shortWin.endSec).toBe(15);

    // 5. Long sources get a wider window so several distinct shots can be cut from one import
    const longWin = chooseSmartClipWindow({ duration: 1800 }, "", LONG_SOURCE_WINDOW_SEC);
    expect(longWin.endSec - longWin.startSec).toBeCloseTo(LONG_SOURCE_WINDOW_SEC, 1);
  });

  it("caps BGM audio at 150s and scores YouTube candidates with orientation awareness", () => {
    expect(BGM_AUDIO_CAP_SEC).toBe(150);

    const shortsEntry = {
      title: "Neon Tokyo Rain Walk #shorts",
      uploader: "StreetWalker",
      url: "https://www.youtube.com/shorts/abc123",
      view_count: 150_000,
      duration: 30,
    };
    const wideEntry = {
      title: "Neon Tokyo Rain Walk 4K Cinematic",
      uploader: "StreetWalker",
      url: "https://www.youtube.com/watch?v=xyz789",
      view_count: 150_000,
      duration: 180,
    };
    const optsBase = { qTokens: ["tokyo", "rain"], isNamedSubject: false };

    // Landscape heavily penalizes vertical Shorts
    const landShorts = scoreYouTubeCandidate(shortsEntry, { ...optsBase, orientation: "landscape" });
    const landWide = scoreYouTubeCandidate(wideEntry, { ...optsBase, orientation: "landscape" });
    expect(landWide).toBeGreaterThan(landShorts + 60);

    // Portrait welcomes vertical/Shorts instead of penalizing them
    const portShorts = scoreYouTubeCandidate(shortsEntry, { ...optsBase, orientation: "portrait" });
    expect(portShorts).toBeGreaterThan(landShorts + 80);

    // "short film" is a craft term, not a YouTube Short — it must not be penalized in landscape
    const shortFilm = { ...wideEntry, title: "Neon Tokyo Rain short film 4K Cinematic" };
    expect(scoreYouTubeCandidate(shortFilm, { ...optsBase, orientation: "landscape" })).toBe(landWide);
  });

  it("tokenizes queries with shared stopword handling and keeps the estimated-signals tag in sync with shared", () => {
    expect(tokenizeQuery("Kyoto temple 4K cinematic footage", new Set(["cinematic", "footage"]))).toEqual([
      "kyoto",
      "temple",
    ]);
    expect(tokenizeQuery("拉萨 布达拉宫 drone", new Set(["drone"]))).toEqual(["布达拉宫"]);
    expect(SERVER_ESTIMATED_SIGNALS_TAG).toBe(ESTIMATED_SIGNALS_TAG);
  });

  it("falls back to bounded 6s..22s clip window when yt-dlp --dump-json fails for unsliced videos", async () => {
    const failingExec = vi.fn().mockRejectedValueOnce(new Error("yt-dlp metadata timeout"));
    const win = await resolveYtDlpVideoWindow({
      url: "https://www.youtube.com/watch?v=long1hour",
      clipStart: null,
      clipEnd: null,
      execFileImpl: failingExec,
    });
    expect(failingExec).toHaveBeenCalledTimes(1);
    expect(win.startSec).toBe(6);
    expect(win.endSec).toBe(22);

    // Explicit caller range bypasses --dump-json
    const explicitExec = vi.fn();
    const explicitWin = await resolveYtDlpVideoWindow({
      url: "https://www.youtube.com/watch?v=long1hour",
      clipStart: 30,
      clipEnd: 45,
      execFileImpl: explicitExec,
    });
    expect(explicitExec).not.toHaveBeenCalled();
    expect(explicitWin.startSec).toBe(30);
    expect(explicitWin.endSec).toBe(45);
  });

  it("bounds ffprobe/ffmpeg normalization processes and cleans up partial _h264.mp4 temp files on failure", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-norm-test-"));
    try {
      const videoPath = path.join(tmpDir, "clip.mp4");
      const normPath = path.join(tmpDir, "clip_h264.mp4");
      fs.writeFileSync(videoPath, Buffer.alloc(2048, 1));

      const calls: Array<{ bin: string; opts: Record<string, unknown> }> = [];
      const mockExecFail = vi.fn(async (bin: string, _args: string[], opts: Record<string, unknown>) => {
        calls.push({ bin, opts });
        if (bin === "ffprobe") {
          return { stdout: "vp9,yuv420p\n" };
        }
        // Simulate partial output written before ffmpeg times out/errors
        fs.writeFileSync(normPath, Buffer.alloc(4096, 2));
        throw new Error("ffmpeg timed out");
      });

      const ok = await normalizeVideoToH264(videoPath, mockExecFail);
      expect(ok).toBe(false);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.bin).toBe("ffprobe");
      expect(calls[0]?.opts).toEqual({ timeout: 10000, maxBuffer: 2 * 1024 * 1024 });
      expect(calls[1]?.bin).toBe("ffmpeg");
      expect(calls[1]?.opts).toEqual({ timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
      expect(fs.existsSync(normPath)).toBe(false);
      expect(fs.existsSync(videoPath)).toBe(true);

      // Tiny/corrupt output (<= 1024 bytes) must also be cleaned up without replacing original
      const mockExecTiny = vi.fn(async (bin: string) => {
        if (bin === "ffprobe") return { stdout: "av1,yuv420p\n" };
        fs.writeFileSync(normPath, Buffer.alloc(128, 3));
        return { stdout: "" };
      });
      const okTiny = await normalizeVideoToH264(videoPath, mockExecTiny);
      expect(okTiny).toBe(false);
      expect(fs.existsSync(normPath)).toBe(false);
      expect(fs.statSync(videoPath).size).toBe(2048);

      // Valid normalized output replaces original cleanly
      const mockExecOk = vi.fn(async (bin: string) => {
        if (bin === "ffprobe") return { stdout: "vp9,yuv420p10le\n" };
        fs.writeFileSync(normPath, Buffer.alloc(8192, 4));
        return { stdout: "" };
      });
      const okGood = await normalizeVideoToH264(videoPath, mockExecOk);
      expect(okGood).toBe(true);
      expect(fs.existsSync(normPath)).toBe(false);
      expect(fs.statSync(videoPath).size).toBe(8192);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fetchCandidateThumbnailsDataUrls cancels rejected body streams, requires explicit image MIME, and verifies magic bytes", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    const cancelCount: Record<string, number> = {};

    const makeStreamedResponse = (
      urlKey: string,
      status: number,
      headers: Record<string, string>,
      payload: Buffer,
      { keepOpen = false } = {}
    ) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(payload));
          if (!keepOpen) controller.close();
        },
        cancel() {
          cancelCount[urlKey] = (cancelCount[urlKey] || 0) + 1;
        },
      });
      return new Response(stream, { status, headers });
    };

    const jpegBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 0x11)]);
    const pngBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(600, 0x22)]);
    const webpBuf = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x00, 0x02, 0x00, 0x00]), Buffer.from("WEBP"), Buffer.alloc(600, 0x33)]);
    const fakeHtmlBuf = Buffer.from(`<!DOCTYPE html><html><body>${"x".repeat(700)}</body></html>`, "utf8");

    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes("not-found")) {
        return makeStreamedResponse("not-found", 404, { "content-type": "image/jpeg" }, jpegBuf, { keepOpen: true });
      }
      if (url.includes("no-ct")) {
        return makeStreamedResponse("no-ct", 200, {}, jpegBuf, { keepOpen: true });
      }
      if (url.includes("bad-ct")) {
        return makeStreamedResponse("bad-ct", 200, { "content-type": "text/html" }, fakeHtmlBuf, { keepOpen: true });
      }
      if (url.includes("spoofed")) {
        return makeStreamedResponse("spoofed", 200, { "content-type": "image/jpeg" }, fakeHtmlBuf);
      }
      if (url.includes("valid.jpg")) {
        return makeStreamedResponse("valid.jpg", 200, { "content-type": "image/jpg; charset=binary" }, jpegBuf);
      }
      if (url.includes("valid.png")) {
        return makeStreamedResponse("valid.png", 200, { "content-type": "image/png" }, pngBuf);
      }
      return makeStreamedResponse("valid.webp", 200, { "content-type": "image/webp" }, webpBuf);
    });

    // Test rejected responses first (all 4 rejected; stream cancelled for non-ok / missing CT / bad CT)
    const rejectedOut = await fetchCandidateThumbnailsDataUrls(
      [
        "https://example.com/not-found.jpg",
        "https://example.com/no-ct.jpg",
        "https://example.com/bad-ct.html",
        "https://example.com/spoofed.jpg",
      ],
      { fetchImpl: mockFetch, lookupFn: publicLookup }
    );
    expect(Object.keys(rejectedOut)).toEqual([]);
    expect(cancelCount["not-found"]).toBe(1);
    expect(cancelCount["no-ct"]).toBe(1);
    expect(cancelCount["bad-ct"]).toBe(1);

    // Test valid JPEG, PNG, WebP magic-byte payloads
    const validOut = await fetchCandidateThumbnailsDataUrls(
      [
        "https://example.com/valid.jpg",
        "https://example.com/valid.png",
        "https://example.com/valid.webp",
      ],
      { fetchImpl: mockFetch, lookupFn: publicLookup }
    );
    expect(validOut["https://example.com/valid.jpg"]).toMatch(/^data:image\/jpeg;base64,/);
    expect(validOut["https://example.com/valid.png"]).toMatch(/^data:image\/png;base64,/);
    expect(validOut["https://example.com/valid.webp"]).toMatch(/^data:image\/webp;base64,/);
  });

  it("splits long sources (>=4min) into two well-separated highlight windows and cleans up section files", async () => {
    const wins = chooseSmartClipWindows(
      {
        duration: 600,
        heatmap: [
          { start_time: 100, end_time: 110, value: 0.9 },
          { start_time: 400, end_time: 410, value: 0.72 },
        ],
      },
      "",
      30
    );
    expect(wins).toHaveLength(2);
    expect(wins[1]!.startSec - wins[0]!.endSec!).toBeGreaterThanOrEqual(20);
    expect(wins[0]!.endSec! - wins[0]!.startSec).toBeCloseTo(15, 1);
    expect(wins[1]!.endSec! - wins[1]!.startSec).toBeCloseTo(15, 1);

    // Sources under 4 minutes remain a single contiguous window
    const single = chooseSmartClipWindows({ duration: 150 }, "", 30);
    expect(single).toHaveLength(1);

    // concatSectionFiles joins two parts and deletes intermediate section files & list.txt
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ov-concat-test-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "clip.sec1.mp4"), "part1");
      fs.writeFileSync(path.join(tmpDir, "clip.sec2.mp4"), "part2");
      const outPath = path.join(tmpDir, "clip.mp4");
      const fakeExec = vi.fn(async (_bin: string, args: string[]) => {
        const dest = args[args.length - 1]!;
        fs.writeFileSync(dest, "joined");
        return { stdout: "", stderr: "" };
      });
      await concatSectionFiles(tmpDir, "clip.sec", outPath, fakeExec);
      expect(fakeExec).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(outPath, "utf8")).toBe("joined");
      expect(fs.readdirSync(tmpDir)).toEqual(["clip.mp4"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
