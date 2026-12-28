import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { synthesizeTravelScoreWav } from "./synthScore.mjs";

const execFileAsync = promisify(execFile);

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    ...(process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : process.platform === "win32"
      ? [
          path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
          path.join(
            process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)",
            "Google",
            "Chrome",
            "Application",
            "chrome.exe"
          ),
          path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
          path.join(
            process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)",
            "Microsoft",
            "Edge",
            "Application",
            "msedge.exe"
          ),
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/snap/bin/chromium",
        ]),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function buildGpuArgs(extraArgs = []) {
  const args = ["--enable-webgl", "--ignore-gpu-blocklist", "--no-sandbox"];
  if (process.platform === "darwin") {
    args.unshift("--use-gl=angle", "--use-angle=metal");
  }
  return [...args, ...extraArgs];
}

async function writeFrameToFfmpeg(ff, ffDone, buf) {
  if (ff.exitCode !== null || ff.stdin.destroyed || ff.stdin.writableEnded) {
    await ffDone;
    throw new Error("ffmpeg exited before accepting all frames");
  }
  if (!ff.stdin.write(buf)) {
    await Promise.race([
      new Promise((resolve) => {
        ff.stdin.once("drain", resolve);
        ff.stdin.once("close", resolve);
        ff.stdin.once("error", resolve);
      }),
      ffDone.catch(() => {}),
    ]);
  }
}

function cleanupFfmpegChild(ff) {
  if (!ff) return;
  try {
    if (ff.stdin && !ff.stdin.destroyed) ff.stdin.destroy();
  } catch {
    // ignore
  }
  if (ff.exitCode === null && !ff.killed) {
    try {
      ff.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

async function renderFrameSlice({
  browser,
  config,
  width,
  height,
  fps,
  crf,
  viteUrl,
  startFrame,
  endFrame,
  outSegMp4,
  pendingSnaps,
  snapshotDir,
  workerIdx,
}) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  page.on("pageerror", (err) => console.error(`[3D Worker ${workerIdx}]`, err));
  let ff = null;
  let ffDone = null;
  try {
    await page.goto(viteUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__cutgraphHarnessMounted), {
      timeout: 30_000,
    });
    const initRes = await page.evaluate(
      async ({ cfg, w, h }) => await window.__initCutGraphScene(cfg, w, h),
      { cfg: config, w: width, h: height }
    );
    if (!initRes?.ok) {
      throw new Error(`Worker ${workerIdx} failed to initialize scene`);
    }

    ff = spawn(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-framerate",
        String(fps),
        "-i",
        "pipe:0",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        String(crf),
        "-pix_fmt",
        "yuv420p",
        outSegMp4,
      ],
      { stdio: ["pipe", "inherit", "inherit"] }
    );
    ff.stdin.on("error", () => {});

    ffDone = new Promise((resolve, reject) => {
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg worker ${workerIdx} exited with code ${code}`));
      });
    });
    ffDone.catch(() => {});

    const totalSlice = endFrame - startFrame;
    const t0 = Date.now();
    for (let f = startFrame; f < endFrame; f++) {
      const t = f / fps;
      const b64 = await page.evaluate((ts) => {
        window.__renderCutGraphFrame(ts);
        const c = document.getElementById("render-canvas");
        const url = c.toDataURL("image/jpeg", 0.92);
        return url.slice(url.indexOf(",") + 1);
      }, t);
      const buf = Buffer.from(b64, "base64");

      const snapName = pendingSnaps.get(f);
      if (snapName && snapshotDir) {
        fs.writeFileSync(path.join(snapshotDir, snapName), buf);
      }

      await writeFrameToFfmpeg(ff, ffDone, buf);

      const doneInSlice = f - startFrame + 1;
      if (doneInSlice % 240 === 0 || doneInSlice === totalSlice) {
        const dt = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `  [GPU Worker ${workerIdx}] ${doneInSlice}/${totalSlice} frames (${dt}s)`
        );
      }
    }

    ff.stdin.end();
    await ffDone;
  } finally {
    cleanupFfmpegChild(ff);
    await page.close();
  }
}

/**
 * Parallel Hardware-Accelerated Metal-GPU 3D Scene Renderer for CutGraph.
 * Splits the timeline across `workers` parallel WebGL2 Chrome pages, encodes slices concurrently,
 * losslessly concatenates them, and muxes the synchronized stereo DSP travel soundtrack!
 */
export async function render3dSceneToMp4({
  config,
  outMp4,
  width = 1080,
  height = 1920,
  fps = 60,
  crf = 17,
  workers = 4,
  viteUrl = "http://localhost:1425/?sceneRender=1",
  snapshotTimes = [],
  snapshotDir = null,
}) {
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });
  if (snapshotDir) fs.mkdirSync(snapshotDir, { recursive: true });

  // 1. Synthesize custom stereo ambient-electronic travel score synced to journeys
  const wavPath = outMp4.replace(/\.mp4$/i, "_score.wav");
  synthesizeTravelScoreWav(wavPath, config);

  const totalFrames = Math.ceil(config.durationSec * fps);
  const shardCount = Math.max(1, Math.min(workers, Math.ceil(totalFrames / 120)));
  const tmpDir = path.join(path.dirname(outMp4), `.tmp_3d_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  const pendingSnaps = new Map(
    snapshotTimes.map((s) => [Math.round(s.sec * fps), s.name])
  );

  console.log(
    `[CutGraph 3D] Parallel Metal-GPU Render: ${width}x${height} @ ${fps}fps (${totalFrames} frames across ${shardCount} workers)...`
  );
  const tStart = Date.now();

  const chromePath = findChromeExecutable();
  const browser = await chromium.launch({
    ...(chromePath ? { executablePath: chromePath } : {}),
    headless: true,
    args: buildGpuArgs([`--window-size=${width},${height}`]),
  });

  try {
    const sliceSize = Math.ceil(totalFrames / shardCount);
    const segPaths = [];
    const jobs = [];
    for (let wIdx = 0; wIdx < shardCount; wIdx++) {
      const startFrame = wIdx * sliceSize;
      const endFrame = Math.min(totalFrames, startFrame + sliceSize);
      if (startFrame >= endFrame) break;
      const outSegMp4 = path.join(tmpDir, `seg_${String(wIdx).padStart(2, "0")}.mp4`);
      segPaths.push(outSegMp4);
      jobs.push(
        renderFrameSlice({
          browser,
          config,
          width,
          height,
          fps,
          crf,
          viteUrl,
          startFrame,
          endFrame,
          outSegMp4,
          pendingSnaps,
          snapshotDir,
          workerIdx: wIdx + 1,
        })
      );
    }

    await Promise.all(jobs);

    // Losslessly concat slices + mux synchronized stereo AAC soundtrack
    const listFile = path.join(tmpDir, "concat.txt");
    fs.writeFileSync(
      listFile,
      segPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n")
    );
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-i",
        wavPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "320k",
        "-ar",
        "48000",
        "-shortest",
        "-movflags",
        "+faststart",
        outMp4,
      ],
      { maxBuffer: 10 * 1024 * 1024 }
    );

    const totalSec = ((Date.now() - tStart) / 1000).toFixed(1);
    console.log(
      `[CutGraph 3D] Finished ${totalFrames} frames in ${totalSec}s (${(
        totalFrames / Math.max(0.1, Number(totalSec))
      ).toFixed(1)} effective fps)!`
    );
    return { outMp4, wavPath, totalFrames, durationSec: config.durationSec };
  } finally {
    await browser.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Render crisp 1080x1920 single-frame style previews (Editorial, Modern, Journal) for Style Duels!
 */
export async function renderStylePreviewFrames({
  configsByStyle,
  outDir,
  width = 1080,
  height = 1920,
  viteUrl = "http://localhost:1425/?sceneRender=1",
}) {
  fs.mkdirSync(outDir, { recursive: true });
  const chromePath = findChromeExecutable();
  const browser = await chromium.launch({
    ...(chromePath ? { executablePath: chromePath } : {}),
    headless: true,
    args: buildGpuArgs(),
  });
  const saved = [];
  try {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await page.goto(viteUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__cutgraphHarnessMounted), {
      timeout: 30_000,
    });

    for (const [styleName, { config, sampleTimes }] of Object.entries(configsByStyle)) {
      await page.evaluate(
        async ({ cfg, w, h }) => await window.__initCutGraphScene(cfg, w, h),
        { cfg: config, w: width, h: height }
      );
      for (const st of sampleTimes) {
        const b64 = await page.evaluate((ts) => {
          window.__renderCutGraphFrame(ts);
          const c = document.getElementById("render-canvas");
          const url = c.toDataURL("image/jpeg", 0.94);
          return url.slice(url.indexOf(",") + 1);
        }, st.sec);
        const outPath = path.join(outDir, `${styleName}_${st.label}.jpg`);
        fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
        saved.push(outPath);
      }
    }
  } finally {
    await browser.close();
  }
  return saved;
}

function isStaticCanvasOverlay(overlay) {
  const code = String(overlay?.render_code || "").trim();
  if (!code) return false;
  // Static corner credits, simple broadcast/clean subtitle bars & static docHeaders don't animate per-frame
  const isSimpleStaticHelper =
    /^(?:fx\.(?:subtitleBar|sourceCredit|docHeader)\s*\([\s\S]*?\)\s*;?\s*)+$/.test(code);
  const usesTimeVar = /\b(?:t|p|Math\.sin|Math\.cos)\b/.test(code);
  return isSimpleStaticHelper && !usesTimeVar;
}

function isOpaqueCanvasOverlay(overlay) {
  const code = String(overlay?.render_code || "").trim();
  if (!code) return false;
  if (/fx\.(?:paperBg|auroraBg)\s*\(/.test(code)) return true;
  // Full-bleed maps drawn at (0, 0, w, h) without whole-scene fade are 100% opaque -> 8x faster JPEG->H.264!
  const isFullFrameMap =
    /fx\.(?:tacticalMap|mapRoute)\s*\([\s\S]*?,\s*0\s*,\s*0\s*,\s*w\s*,\s*h\b/.test(code);
  const fadesWholeMap = /ctx\.globalAlpha\s*=[\s\S]{0,120}fx\.(?:tacticalMap|mapRoute)/.test(code);
  return isFullFrameMap && !fadesWholeMap;
}

async function renderOverlayFrameShard({
  browser,
  overlay,
  outPath,
  width,
  height,
  fps,
  viteUrl,
  assetUrls,
  startFrame,
  endFrame,
  opaque,
  onFramesDelta,
}) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  let ff = null;
  let ffDone = null;
  try {
    await page.goto(viteUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__cutgraphHarnessMounted), {
      timeout: 30_000,
    });
    await page.evaluate(
      async ({ ov, w, h, urls }) => await window.__initCutGraphOverlay(ov, w, h, urls),
      { ov: overlay, w: width, h: height, urls: assetUrls }
    );

    const ffArgs = opaque
      ? [
          "-y",
          "-loglevel",
          "error",
          "-f",
          "image2pipe",
          "-vcodec",
          "mjpeg",
          "-framerate",
          String(fps),
          "-i",
          "pipe:0",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "18",
          "-pix_fmt",
          "yuv420p",
          outPath,
        ]
      : [
          "-y",
          "-loglevel",
          "error",
          "-f",
          "image2pipe",
          "-vcodec",
          "png",
          "-framerate",
          String(fps),
          "-i",
          "pipe:0",
          "-c:v",
          "qtrle",
          "-pix_fmt",
          "argb",
          outPath,
        ];

    ff = spawn("ffmpeg", ffArgs, { stdio: ["pipe", "inherit", "inherit"] });
    ff.stdin.on("error", () => {});
    ffDone = new Promise((resolve, reject) => {
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg custom overlay exited with code ${code}`));
      });
    });
    ffDone.catch(() => {});

    let pendingDelta = 0;
    for (let f = startFrame; f < endFrame; f++) {
      const localT = f / fps;
      const b64 = await page.evaluate(
        ({ ts, useJpeg }) => {
          window.__renderCutGraphOverlayFrame(ts);
          const c = document.getElementById("render-canvas");
          const url = useJpeg ? c.toDataURL("image/jpeg", 0.92) : c.toDataURL("image/png");
          return url.slice(url.indexOf(",") + 1);
        },
        { ts: localT, useJpeg: opaque }
      );
      const buf = Buffer.from(b64, "base64");
      await writeFrameToFfmpeg(ff, ffDone, buf);
      pendingDelta++;
      if (onFramesDelta && (pendingDelta >= 8 || f === endFrame - 1)) {
        onFramesDelta(pendingDelta);
        pendingDelta = 0;
      }
    }

    ff.stdin.end();
    await ffDone;
  } finally {
    cleanupFfmpegChild(ff);
    await page.close();
  }
}

async function renderOneOverlayOnBrowser({
  browser,
  overlay,
  outMov,
  width,
  height,
  fps,
  viteUrl,
  assetUrls,
  maxShards = 1,
  onFramesDelta,
}) {
  fs.mkdirSync(path.dirname(outMov), { recursive: true });
  const dur = Math.max(0.5, Number(overlay.duration) || 3.0);

  // Fast path 1: Static overlays (subtitles, corner credits, static headers) -> 1 crisp PNG!
  if (isStaticCanvasOverlay(overlay)) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    try {
      await page.goto(viteUrl, { waitUntil: "networkidle" });
      await page.waitForFunction(() => Boolean(window.__cutgraphHarnessMounted), {
        timeout: 30_000,
      });
      await page.evaluate(
        async ({ ov, w, h, urls }) => await window.__initCutGraphOverlay(ov, w, h, urls),
        { ov: overlay, w: width, h: height, urls: assetUrls }
      );
      const b64 = await page.evaluate((ts) => {
        window.__renderCutGraphOverlayFrame(ts);
        const c = document.getElementById("render-canvas");
        const url = c.toDataURL("image/png");
        return url.slice(url.indexOf(",") + 1);
      }, dur * 0.5);
      const pngPath = outMov.replace(/\.mov$/i, ".png");
      fs.writeFileSync(pngPath, Buffer.from(b64, "base64"));
      if (onFramesDelta) onFramesDelta(1);
      return { outMov: pngPath, isStaticPng: true, totalFrames: 1, durationSec: dur };
    } finally {
      await page.close();
    }
  }

  // Fast path 2: Full-frame opaque scenes (fx.paperBg / fx.auroraBg) -> JPEG + libx264 (8x faster than RGBA PNG)!
  const opaque = isOpaqueCanvasOverlay(overlay);
  const targetPath = opaque ? outMov.replace(/\.mov$/i, ".mp4") : outMov;
  const totalFrames = Math.ceil(dur * fps);
  const shardCount = totalFrames >= 120 && maxShards > 1 ? Math.min(maxShards, Math.ceil(totalFrames / 90)) : 1;

  if (shardCount === 1) {
    await renderOverlayFrameShard({
      browser,
      overlay,
      outPath: targetPath,
      width,
      height,
      fps,
      viteUrl,
      assetUrls,
      startFrame: 0,
      endFrame: totalFrames,
      opaque,
      onFramesDelta,
    });
    return { outMov: targetPath, isStaticPng: false, totalFrames, durationSec: dur };
  }

  // Parallel frame sharding for long animated overlays (>4s)
  const sliceSize = Math.ceil(totalFrames / shardCount);
  const ext = opaque ? ".mp4" : ".mov";
  const shardPaths = [];
  const jobs = [];
  for (let sIdx = 0; sIdx < shardCount; sIdx++) {
    const startFrame = sIdx * sliceSize;
    const endFrame = Math.min(totalFrames, startFrame + sliceSize);
    if (startFrame >= endFrame) break;
    const shardPath = targetPath.replace(/\.(mov|mp4)$/i, `_s${sIdx}${ext}`);
    shardPaths.push(shardPath);
    jobs.push(
      renderOverlayFrameShard({
        browser,
        overlay,
        outPath: shardPath,
        width,
        height,
        fps,
        viteUrl,
        assetUrls,
        startFrame,
        endFrame,
        opaque,
        onFramesDelta,
      })
    );
  }
  await Promise.all(jobs);

  const listPath = targetPath.replace(/\.(mov|mp4)$/i, "_concat.txt");
  fs.writeFileSync(
    listPath,
    shardPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n")
  );
  try {
    await execFileAsync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", targetPath],
      { maxBuffer: 10 * 1024 * 1024 }
    );
  } finally {
    fs.rmSync(listPath, { force: true });
    for (const sp of shardPaths) fs.rmSync(sp, { force: true });
  }
  return { outMov: targetPath, isStaticPng: false, totalFrames, durationSec: dur };
}

/**
 * Render an AI-authored `custom_canvas` overlay (`render_code`) into a transparent RGBA `.mov`
 * using headless Chrome + FFmpeg `qtrle` so it composites cleanly onto any exported MP4!
 */
export async function renderCustomCanvasOverlayMov({
  overlay,
  outMov,
  width = 1920,
  height = 1080,
  fps = 30,
  viteUrl = "http://localhost:1425/?sceneRender=1",
  assetUrls = {},
}) {
  const chromePath = findChromeExecutable();
  const browser = await chromium.launch({
    ...(chromePath ? { executablePath: chromePath } : {}),
    headless: true,
    args: ["--no-sandbox", `--window-size=${width},${height}`],
  });
  try {
    return await renderOneOverlayOnBrowser({
      browser,
      overlay,
      outMov,
      width,
      height,
      fps,
      viteUrl,
      assetUrls,
    });
  } finally {
    await browser.close();
  }
}

/**
 * Batch-render multiple `custom_canvas` overlays using a SINGLE shared headless Chrome browser
 * with parallel worker tabs + 1-frame PNG fast-path for static subtitles & corner credits (10x+ faster!).
 */
export async function renderCustomCanvasBatchMovs({
  overlays,
  tmpDir,
  width = 1920,
  height = 1080,
  fps = 30,
  viteUrl = "http://localhost:1425/?sceneRender=1",
  assetUrls = {},
  concurrency = 4,
  onProgress,
}) {
  if (!Array.isArray(overlays) || overlays.length === 0) return [];
  fs.mkdirSync(tmpDir, { recursive: true });
  const totalFrames = overlays.reduce((acc, ov) => {
    const dur = Math.max(0.5, Number(ov?.duration) || 3.0);
    return acc + (isStaticCanvasOverlay(ov) ? 1 : Math.ceil(dur * fps));
  }, 0);
  let completedFrames = 0;
  let completedOverlays = 0;
  let activeLabel = "";
  const emitProgress = () => {
    if (!onProgress) return;
    onProgress({
      completedFrames: Math.min(totalFrames, completedFrames),
      totalFrames: Math.max(1, totalFrames),
      completedOverlays,
      totalOverlays: overlays.length,
      currentLabel: activeLabel,
    });
  };
  emitProgress();

  const chromePath = findChromeExecutable();
  const browser = await chromium.launch({
    ...(chromePath ? { executablePath: chromePath } : {}),
    headless: true,
    args: ["--no-sandbox", `--window-size=${width},${height}`],
  });
  try {
    const results = new Array(overlays.length);
    let nextIdx = 0;
    const workerCount = Math.max(1, Math.min(concurrency, overlays.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= overlays.length) break;
        const ov = overlays[idx];
        const label = String(ov?.text || ov?.id || `Layer ${idx + 1}`).trim().slice(0, 28);
        activeLabel = label;
        const outMov = path.join(tmpDir, `custom_${idx}.mov`);
        const rendered = await renderOneOverlayOnBrowser({
          browser,
          overlay: ov,
          outMov,
          width,
          height,
          fps,
          viteUrl,
          assetUrls,
          maxShards: overlays.length <= 4 ? 3 : 2,
          onFramesDelta: (delta) => {
            completedFrames += delta;
            activeLabel = label;
            emitProgress();
          },
        });
        completedOverlays++;
        emitProgress();
        results[idx] = { ov, movPath: rendered.outMov, isStaticPng: rendered.isStaticPng };
      }
    });
    await Promise.all(workers);
    return results;
  } finally {
    await browser.close();
  }
}

