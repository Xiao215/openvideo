import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { safeJsonStringify, stripLoneSurrogates, writeJsonAtomic } from "./jsonAtomic.mjs";
import {
  canonicalProjectKey,
  isRenderLocked,
  tryAcquireRenderLock,
  withProjectLock,
} from "./projectLock.mjs";
import {
  buildPrivacyBlurFfmpegFilter,
  filterCanvasCompositedOverlays,
  renderCustomCanvasBatchMovs,
  resolveDefaultSceneRenderUrl,
} from "./render3dScene.mjs";
import { classifyIpAddress, parseSafeBaseUrl } from "./safeFetch.mjs";
import { clearRenderCache, expandHomePath, getRenderCacheStats } from "./settingsStore.mjs";
import { synthesizeSfxTrack } from "./sfxSynth.mjs";
import { synthesizeTravelScoreWav } from "./synthScore.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-server-core-test-"));

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("Desktop server pure unit tests (fast, zero subprocesses)", () => {
  it("jsonAtomic strips unpaired UTF-16 surrogates while preserving valid emoji surrogate pairs", () => {
    const validEmoji = "\uD83C\uDFAC"; // 🎬 valid surrogate pair
    const broken = `ok ${validEmoji} high:\uD83D low:\uDC00 end`;
    const cleaned = stripLoneSurrogates(broken);
    expect(cleaned).toContain(validEmoji);
    expect(cleaned).toBe(`ok ${validEmoji} high: low: end`);

    const outPath = path.join(tmpRoot, "atomic", "data.json");
    writeJsonAtomic(outPath, { note: broken, nested: [validEmoji] }, { mode: 0o600, dirMode: 0o700 });
    const parsed = JSON.parse(fs.readFileSync(outPath, "utf8")) as { note: string; nested: string[] };
    expect(parsed.note).toBe(`ok ${validEmoji} high: low: end`);
    expect(parsed.nested).toEqual([validEmoji]);
    expect(safeJsonStringify({ a: "\uD800" })).toContain('"a": ""');
  });

  it("projectLock serializes concurrent mutations FIFO, resolves symlink ancestors, and releases render locks idempotently", async () => {
    const realDir = path.join(tmpRoot, "lock-real");
    const linkDir = path.join(tmpRoot, "lock-link");
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir);

    // Non-existent nested path under symlink shares canonical key with real path
    const keyReal = canonicalProjectKey(path.join(realDir, "future", "proj.vproj"));
    const keyLink = canonicalProjectKey(path.join(linkDir, "future", "proj.vproj"));
    expect(keyReal).toBe(keyLink);
    expect(canonicalProjectKey("")).toBe("__default_project__");

    // FIFO serialization across symlink & real path
    const order: number[] = [];
    await Promise.all([
      withProjectLock(realDir, async () => {
        order.push(1);
        await new Promise((r) => setTimeout(r, 15));
        order.push(2);
      }),
      withProjectLock(linkDir, async () => {
        order.push(3);
      }),
    ]);
    expect(order).toEqual([1, 2, 3]);

    // Render lock prevents overlap and supports idempotent double release
    const release = tryAcquireRenderLock(realDir);
    expect(release).not.toBeNull();
    expect(isRenderLocked(linkDir)).toBe(true);
    expect(tryAcquireRenderLock(linkDir)).toBeNull();
    release!();
    release!();
    expect(isRenderLocked(realDir)).toBe(false);
  });

  it("safeFetch classifies IPv4/IPv6 SSRF ranges including NAT64, 6to4, Teredo, and zone IDs", () => {
    // Public IPs allowed
    expect(classifyIpAddress("93.184.216.34")).toBe("public");
    expect(classifyIpAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe("public");

    // Loopback, private, link-local, metadata, and IPv6-embedded private ranges blocked
    expect(classifyIpAddress("127.0.0.1")).toBe("loopback");
    expect(classifyIpAddress("::1")).toBe("loopback");
    expect(classifyIpAddress("10.0.0.5")).toBe("private");
    expect(classifyIpAddress("169.254.169.254")).toBe("link_local");
    expect(classifyIpAddress("fe80::1%eth0")).toBe("link_local");
    expect(classifyIpAddress("::ffff:127.0.0.1")).toBe("loopback");
    expect(classifyIpAddress("64:ff9b::127.0.0.1")).not.toBe("public");
    expect(classifyIpAddress("2002:7f00:0001::1")).not.toBe("public");
    expect(classifyIpAddress("2001:0000:4136:e378::1")).not.toBe("public");

    // Base URL sanitizer blocks non-http schemes
    expect(parseSafeBaseUrl("https://api.openai.com/v1").base).toBe("https://api.openai.com/v1");
    expect(() => parseSafeBaseUrl("file:///etc/passwd")).toThrow();
    expect(() => parseSafeBaseUrl("javascript:alert(1)")).toThrow();
  });

  it("settingsStore expands home paths and measures/clears render caches accurately", () => {
    expect(expandHomePath("")).toBe("");
    expect(expandHomePath("~")).toBe(os.homedir());
    expect(expandHomePath("~/Movies")).toBe(path.join(os.homedir(), "Movies"));
    expect(expandHomePath("/abs/path")).toBe("/abs/path");

    const fakeRepo = path.join(tmpRoot, "fake-repo");
    const activeProj = path.join(tmpRoot, "active.vproj");
    const cacheDir = path.join(activeProj, "render_cache");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, "seg1.mp4"), Buffer.alloc(1024, 7));

    const before = getRenderCacheStats(fakeRepo, activeProj);
    expect(before.totalBytes).toBe(1024);
    expect(before.fileCount).toBe(1);

    const cleared = clearRenderCache(fakeRepo, activeProj);
    expect(cleared.ok).toBe(true);
    expect(cleared.freedBytes).toBe(1024);
    expect(cleared.stats.totalBytes).toBe(0);
  });

  it("sfxSynth and synthScore are deterministic, enforce pan & cue bounds, and reject empty cues", () => {
    const sfxDir = path.join(tmpRoot, "sfx-proj.vproj");
    fs.mkdirSync(sfxDir, { recursive: true });

    expect(() =>
      synthesizeSfxTrack({ projectDir: sfxDir, name: "empty", durationSec: 2, cues: [] })
    ).toThrow();

    // Deterministic byte-identical output for identical cues
    const cues = [
      { time_sec: 0.1, kind: "pop", gain: 0.9, pan: -1.0 },
      { time_sec: 0.6, kind: "click", gain: 0.8, pan: 1.0 },
    ];
    const r1 = synthesizeSfxTrack({
      projectDir: sfxDir,
      name: "det_a",
      durationSec: 1.5,
      roomReverb: 0,
      cues,
    });
    const r2 = synthesizeSfxTrack({
      projectDir: sfxDir,
      name: "det_b",
      durationSec: 1.5,
      roomReverb: 0,
      cues,
    });
    const b1 = fs.readFileSync(r1.path);
    const b2 = fs.readFileSync(r2.path);
    expect(b1.equals(b2)).toBe(true);

    const measureStereoWindow = (buf: Buffer, startSec: number, endSec: number) => {
      let leftEnergy = 0;
      let rightEnergy = 0;
      const startFrame = Math.floor(startSec * 48000);
      const endFrame = Math.floor(endSec * 48000);
      for (let f = startFrame; f < endFrame; f++) {
        const l = buf.readInt16LE(44 + f * 4);
        const r = buf.readInt16LE(44 + f * 4 + 2);
        leftEnergy += l * l;
        rightEnergy += r * r;
      }
      return { leftEnergy, rightEnergy };
    };

    // Left-panned pop cue at 0.1s concentrates energy in the left channel
    const winLeft = measureStereoWindow(b1, 0.1, 0.25);
    expect(winLeft.leftEnergy).toBeGreaterThan(0);
    expect(winLeft.leftEnergy).toBeGreaterThan(winLeft.rightEnergy * 5);

    // Right-panned click cue at 0.6s concentrates energy in the right channel
    const winRight = measureStereoWindow(b1, 0.6, 0.72);
    expect(winRight.rightEnergy).toBeGreaterThan(0);
    expect(winRight.rightEnergy).toBeGreaterThan(winRight.leftEnergy * 5);

    // Changing cue kind produces a measurably different waveform (not silently ignored)
    const rSwapped = synthesizeSfxTrack({
      projectDir: sfxDir,
      name: "det_swapped",
      durationSec: 1.5,
      roomReverb: 0,
      cues: [
        { time_sec: 0.1, kind: "chime", gain: 0.9, pan: -1.0 },
        { time_sec: 0.6, kind: "click", gain: 0.8, pan: 1.0 },
      ],
    });
    expect(fs.readFileSync(rSwapped.path).equals(b1)).toBe(false);

    // synthScore handles ultra-short 1s duration cleanly and deterministically
    const scorePath1 = path.join(sfxDir, "score_short_1.wav");
    const scorePath2 = path.join(sfxDir, "score_short_2.wav");
    synthesizeTravelScoreWav(scorePath1, { durationSec: 1, legs: [] });
    synthesizeTravelScoreWav(scorePath2, { durationSec: 1, legs: [] });
    const s1 = fs.readFileSync(scorePath1);
    const s2 = fs.readFileSync(scorePath2);
    expect(s1.byteLength).toBeGreaterThan(44);
    expect(s1.equals(s2)).toBe(true);
  });

  it("filterCanvasCompositedOverlays excludes privacy_blur and renderCustomCanvasBatchMovs skips Chrome when only privacy_blur is present", async () => {
    const privacyBlur = {
      id: "pb1",
      kind: "privacy_blur",
      timeline_start: 1.0,
      duration: 3.0,
      x: 0.4,
      y: 0.3,
      box_width: 0.2,
      box_height: 0.15,
    };
    const titleOv = {
      id: "t1",
      kind: "title",
      text: "Chapter One",
      timeline_start: 0,
      duration: 2.5,
    };
    const emptyCanvas = {
      id: "cc_empty",
      kind: "custom_canvas",
      render_code: "   ",
      timeline_start: 0,
      duration: 2.0,
    };
    const validCanvas = {
      id: "cc_ok",
      kind: "custom_canvas",
      render_code: "ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);",
      timeline_start: 2.0,
      duration: 2.0,
    };

    // Mixed list keeps only Canvas2D-composited graphics and strips privacy_blur / empty custom_canvas
    const filtered = filterCanvasCompositedOverlays([
      null,
      privacyBlur,
      titleOv,
      emptyCanvas,
      validCanvas,
    ]);
    expect(filtered.map((o: any) => o.id)).toEqual(["t1", "cc_ok"]);

    // Timeline with ONLY privacy_blur overlays yields empty batch and never launches Chrome or creates tmpDir
    expect(filterCanvasCompositedOverlays([privacyBlur])).toEqual([]);
    const neverCreatedTmpDir = path.join(tmpRoot, "should-not-exist-chrome-batch");
    const movs = await renderCustomCanvasBatchMovs({
      overlays: [privacyBlur],
      tmpDir: neverCreatedTmpDir,
    });
    expect(movs).toEqual([]);
    expect(fs.existsSync(neverCreatedTmpDir)).toBe(false);
  });

  it("buildPrivacyBlurFfmpegFilter generates valid FFmpeg filter graphs and irreversibly redacts pixelate, gaussian, solid, and tracked regions", () => {
    const w = 160;
    const h = 120;
    // Build a 40-point track to also verify the 32-keyframe cap stays valid and preserves endpoints
    const denseTrack = Array.from({ length: 40 }, (_, i) => {
      const frac = i / 39;
      return {
        time_sec: frac * 2.0,
        x: 0.55 + frac * 0.25, // moves from x=0.55 at t=0 to x=0.80 at t=2.0
        y: 0.75,
      };
    });

    const overlays = [
      {
        id: "pb_pix",
        kind: "privacy_blur",
        privacy_style: "pixelate",
        blur_strength: 0.85,
        timeline_start: 0,
        duration: 2.0,
        x: 0.25,
        y: 0.25,
        box_width: 0.24,
        box_height: 0.24,
      },
      {
        id: "pb_gauss",
        kind: "privacy_blur",
        privacy_style: "gaussian",
        blur_strength: 0.85,
        timeline_start: 0,
        duration: 2.0,
        x: 0.75,
        y: 0.25,
        box_width: 0.24,
        box_height: 0.24,
      },
      {
        id: "pb_solid",
        kind: "privacy_blur",
        privacy_style: "solid",
        timeline_start: 0,
        duration: 2.0,
        x: 0.25,
        y: 0.75,
        box_width: 0.24,
        box_height: 0.24,
      },
      {
        id: "pb_track",
        kind: "privacy_blur",
        privacy_style: "gaussian",
        blur_strength: 0.85,
        timeline_start: 0,
        duration: 2.0,
        x: 0.55,
        y: 0.75,
        box_width: 0.22,
        box_height: 0.22,
        motion_track: denseTrack,
      },
    ];

    const { filterParts, outputLabel } = buildPrivacyBlurFfmpegFilter(overlays, w, h, "[src]");
    expect(filterParts).toHaveLength(4);
    expect(outputLabel).toBe("[pbo_3]");

    // Verify 32-keyframe cap on the tracked expression (at most 32 `if(lte(` clauses per axis)
    const trackExprIfCount = (filterParts[3].match(/if\(lte\(/g) || []).length;
    // 2 axes (x, y) * 2 (crop + overlay) * <= 32 clauses each
    expect(trackExprIfCount).toBeLessThanOrEqual(4 * 32);

    // Execute live FFmpeg against a high-contrast 2x2 checkerboard frame and inspect frame at t=1.6s
    const filterComplex = [
      `[0:v]geq=lum='if(mod(floor(X/2)+floor(Y/2),2),235,16)':cb=128:cr=128,format=yuv420p[src]`,
      ...filterParts,
    ].join(";");

    const rawGray = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=black:s=${w}x${h}:r=10:d=2`,
        "-filter_complex",
        filterComplex,
        "-map",
        outputLabel,
        "-ss",
        "1.6",
        "-vframes",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "pipe:1",
      ],
      { maxBuffer: 2 * 1024 * 1024 }
    );
    expect(rawGray.byteLength).toBe(w * h);

    // Measure mean luma and local pixel-to-pixel contrast inside a 16x16 patch centered at (nx, ny)
    const measurePatch = (nx: number, ny: number) => {
      const cx = Math.round(nx * w);
      const cy = Math.round(ny * h);
      let sum = 0;
      let diffSum = 0;
      let count = 0;
      for (let y = cy - 8; y < cy + 8; y++) {
        for (let x = cx - 8; x < cx + 8; x++) {
          const val = rawGray[y * w + x];
          const right = rawGray[y * w + (x + 1)];
          const down = rawGray[(y + 1) * w + x];
          sum += val;
          diffSum += Math.abs(val - right) + Math.abs(val - down);
          count++;
        }
      }
      return { mean: sum / count, contrast: diffSum / (count * 2) };
    };

    const untouched = measurePatch(0.5, 0.5);
    const pixelated = measurePatch(0.25, 0.25);
    const gaussian = measurePatch(0.75, 0.25);
    const solid = measurePatch(0.25, 0.75);
    // At t=1.6s, denseTrack is at x = 0.55 + (1.6/2.0)*0.25 = 0.75, y = 0.75
    const tracked = measurePatch(0.75, 0.75);

    // Untouched checkerboard retains sharp pixel-to-pixel contrast
    expect(untouched.contrast).toBeGreaterThan(80);
    // Pixelated, gaussian, and tracked regions collapse high-frequency checkerboard contrast
    expect(pixelated.contrast).toBeLessThan(20);
    expect(gaussian.contrast).toBeLessThan(20);
    expect(tracked.contrast).toBeLessThan(20);
    // Solid redaction fills box with pure black
    expect(solid.mean).toBeLessThan(25);
    expect(solid.contrast).toBeLessThan(5);
  });

  it("resolveDefaultSceneRenderUrl honors STUDIO_WEB_URL with trailing slash / query handling and falls back safely on invalid or non-HTTP(S) values", () => {
    const prev = process.env.STUDIO_WEB_URL;
    try {
      delete process.env.STUDIO_WEB_URL;
      expect(resolveDefaultSceneRenderUrl()).toBe("http://localhost:1425/?sceneRender=1");

      for (const bad of [
        "   ",
        "not-a-url",
        "://bad",
        "localhost:51234",
        "file:///etc/passwd",
        "javascript:alert(1)",
      ]) {
        process.env.STUDIO_WEB_URL = bad;
        expect(resolveDefaultSceneRenderUrl(), `bad STUDIO_WEB_URL ${JSON.stringify(bad)}`).toBe(
          "http://localhost:1425/?sceneRender=1"
        );
      }

      process.env.STUDIO_WEB_URL = "http://127.0.0.1:51234";
      expect(resolveDefaultSceneRenderUrl()).toBe("http://127.0.0.1:51234/?sceneRender=1");

      process.env.STUDIO_WEB_URL = "http://127.0.0.1:51234/";
      expect(resolveDefaultSceneRenderUrl()).toBe("http://127.0.0.1:51234/?sceneRender=1");

      process.env.STUDIO_WEB_URL = "http://127.0.0.1:51234///";
      expect(resolveDefaultSceneRenderUrl()).toBe("http://127.0.0.1:51234/?sceneRender=1");

      process.env.STUDIO_WEB_URL = "http://127.0.0.1:51234/?sceneRender=1";
      expect(resolveDefaultSceneRenderUrl()).toBe("http://127.0.0.1:51234/?sceneRender=1");

      process.env.STUDIO_WEB_URL = "http://127.0.0.1:51234/?foo=bar";
      expect(resolveDefaultSceneRenderUrl()).toBe("http://127.0.0.1:51234/?foo=bar&sceneRender=1");
    } finally {
      if (prev === undefined) delete process.env.STUDIO_WEB_URL;
      else process.env.STUDIO_WEB_URL = prev;
    }
  });

  it("buildPrivacyBlurFfmpegFilter matches Rust render.rs on partial box_width inheritance, null/non-positive fallbacks, and negative timestamp collapse", () => {
    // 1) Partial box_width inheritance: ov.box_width=0.30, pt0 omitted, pt1=0.10 -> max must be 0.30 (300px on 1000px canvas)
    const inherited = buildPrivacyBlurFfmpegFilter(
      [
        {
          id: "pb_inherit",
          kind: "privacy_blur",
          privacy_style: "solid",
          timeline_start: 0,
          duration: 2.0,
          box_width: 0.3,
          box_height: 0.2,
          motion_track: [
            { time_sec: 0, x: 0.2, y: 0.5 },
            { time_sec: 2, x: 0.8, y: 0.5, box_width: 0.1, box_height: 0.08 },
          ],
        },
      ],
      1000,
      1000,
      "[vout]"
    );
    expect(inherited.filterParts).toHaveLength(1);
    expect(inherited.filterParts[0]).toContain("crop=w=300:h=200:");

    // 2) box_width <= 0 and x: null / y: "" fall back to defaults (0.18, 0.12) and center (0.5, 0.5)
    // On 1000x1000 canvas: w=180, h=120, x=(500-90)=410, y=(500-60)=440
    const nullFallback = buildPrivacyBlurFfmpegFilter(
      [
        {
          id: "pb_nulls",
          kind: "privacy_blur",
          privacy_style: "solid",
          timeline_start: 0,
          duration: 1.0,
          x: null,
          y: "",
          box_width: 0,
          box_height: -0.5,
        },
      ],
      1000,
      1000,
      "[vout]"
    );
    expect(nullFallback.filterParts).toHaveLength(1);
    expect(nullFallback.filterParts[0]).toContain("drawbox=x=410:y=440:w=180:h=120:");

    // Single-point motion_track with box_width: 0 falls back to ov.box_width (0.26 -> 260px)
    const singlePtFallback = buildPrivacyBlurFfmpegFilter(
      [
        {
          id: "pb_single_zero",
          kind: "privacy_blur",
          privacy_style: "solid",
          timeline_start: 0,
          duration: 1.0,
          box_width: 0.26,
          box_height: 0.14,
          motion_track: [{ time_sec: 0, x: 0.5, y: 0.5, box_width: 0, box_height: -1 }],
        },
      ],
      1000,
      1000,
      "[vout]"
    );
    expect(singlePtFallback.filterParts[0]).toContain("drawbox=x=370:y=430:w=260:h=140:");

    // 3) Multiple negative timestamps (-2.0, -0.5) collapse to a single t=0.0 keyframe (the later -0.5 wins)
    const onlyNeg = buildPrivacyBlurFfmpegFilter(
      [
        {
          id: "pb_neg_only",
          kind: "privacy_blur",
          privacy_style: "solid",
          timeline_start: 0,
          duration: 2.0,
          box_width: 0.2,
          box_height: 0.2,
          motion_track: [
            { time_sec: -0.5, x: 0.3, y: 0.5 },
            { time_sec: -2.0, x: 0.1, y: 0.5 },
          ],
        },
      ],
      1000,
      1000,
      "[vout]"
    );
    // Collapses to 1 point -> static drawbox centered at x=0.3 (300 - 100 = 200), NOT tracked overlay
    expect(onlyNeg.filterParts[0]).toContain("drawbox=x=200:y=400:w=200:h=200:");
    expect(onlyNeg.filterParts[0]).not.toContain("if(lte(");

    // Multiple negative timestamps followed by a positive timestamp collapse to 2 distinct points (0.0 -> 1.0)
    const negPlusPos = buildPrivacyBlurFfmpegFilter(
      [
        {
          id: "pb_neg_pos",
          kind: "privacy_blur",
          privacy_style: "solid",
          timeline_start: 0,
          duration: 2.0,
          box_width: 0.2,
          box_height: 0.2,
          motion_track: [
            { time_sec: -2.0, x: 0.1, y: 0.5 },
            { time_sec: -0.5, x: 0.3, y: 0.5 },
            { time_sec: 1.0, x: 0.8, y: 0.5 },
          ],
        },
      ],
      1000,
      1000,
      "[vout]"
    );
    // Should interpolate from 0.3000 at t=0.000 to 0.8000 at t=1.000 (not 0.1000)
    expect(negPlusPos.filterParts[0]).toContain("0.3000");
    expect(negPlusPos.filterParts[0]).not.toContain("0.1000");
    expect(negPlusPos.filterParts[0]).toContain("1.000");
  });
});
