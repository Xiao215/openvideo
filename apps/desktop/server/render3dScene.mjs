import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { synthesizeTravelScoreWav } from "./synthScore.mjs";

const execFileAsync = promisify(execFile);

export function resolveDefaultSceneRenderUrl() {
  const fallback = "http://localhost:1425/?sceneRender=1";
  const raw = String(process.env.STUDIO_WEB_URL || "").trim();
  if (!raw) return fallback;
  try {
    const u = new URL(raw);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) {
      return fallback;
    }
    if (/^\/+$/.test(u.pathname)) u.pathname = "/";
    u.searchParams.set("sceneRender", "1");
    return u.toString();
  } catch {
    return fallback;
  }
}

export function hasChromeExecutable() {
  return Boolean(findChromeExecutable());
}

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
        const done = () => {
          ff.stdin.off("drain", done);
          ff.stdin.off("close", done);
          ff.stdin.off("error", done);
          resolve();
        };
        ff.stdin.once("drain", done);
        ff.stdin.once("close", done);
        ff.stdin.once("error", done);
      }),
      ffDone.catch(() => {}),
    ]);
  }
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err =
      signal.reason instanceof Error
        ? signal.reason
        : new Error(String(signal.reason || "Render cancelled"));
    err.code = err.code || "ABORT_ERR";
    throw err;
  }
}

function formatConcatListPath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/'/g, "'\\''");
}

function trackFfmpegChild(child, childSets = []) {
  for (const s of childSets) {
    if (s) s.add(child);
  }
  const untrack = () => {
    for (const s of childSets) {
      if (s) s.delete(child);
    }
  };
  child.once("close", untrack);
  child.once("error", untrack);
  return untrack;
}

function runCancellableFfmpeg(args, { signal, childSets = [] } = {}) {
  return new Promise((resolve, reject) => {
    try {
      throwIfAborted(signal);
    } catch (abortErr) {
      reject(abortErr);
      return;
    }
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    const untrack = trackFfmpegChild(child, childSets);
    let stderrBuf = "";
    let settled = false;
    const onAbort = () => cleanupFfmpegChild(child);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const finish = (err) => {
      if (settled) return;
      settled = true;
      untrack();
      if (signal) signal.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve();
    };
    child.stderr.on("data", (c) => {
      stderrBuf += c.toString("utf8");
      if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-8192);
    });
    child.on("error", finish);
    child.on("close", (code) => {
      if (signal?.aborted) {
        finish(
          signal.reason instanceof Error
            ? signal.reason
            : new Error(String(signal.reason || "Render cancelled"))
        );
      } else if (code === 0) {
        finish(null);
      } else {
        finish(
          new Error(
            `ffmpeg concat exited with code ${code}${stderrBuf ? `: ${stderrBuf.trim().slice(-300)}` : ""}`
          )
        );
      }
    });
  });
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
  viteUrl = resolveDefaultSceneRenderUrl(),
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
      segPaths.map((p) => `file '${formatConcatListPath(p)}'`).join("\n")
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
  viteUrl = resolveDefaultSceneRenderUrl(),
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

function stripJsComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1 ");
}

function hasUnconditionalOpaqueBackdrop(rawCode) {
  const code = stripJsComments(String(rawCode || "")).trim();
  if (!code) return false;

  // Any alpha, wipe, reveal, mask, clip, or compositing operation requires a true RGBA channel.
  if (
    /\b(?:fx\.(?:circleReveal|steppedWipe|stinger)\s*\(|ctx\.(?:globalAlpha|globalCompositeOperation|clearRect|clip)\b)/.test(
      code
    ) ||
    /['"](?:destination-out|destination-in|source-in|xor)['"]/.test(code)
  ) {
    return false;
  }

  const backdropRe =
    /fx\.(?:paperBg|auroraBg)\s*\(|fx\.(?:tacticalMap|mapRoute)\s*\([\s\S]*?,\s*0\s*,\s*0\s*,\s*w\s*,\s*h\b/g;
  let match;
  while ((match = backdropRe.exec(code)) !== null) {
    const idx = match.index;
    const prefix = code.slice(0, idx);

    // Ensure the backdrop call is at top-level (not nested inside if/else/loops/callbacks/blocks).
    let braceDepth = 0;
    let parenDepth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    for (let i = 0; i < prefix.length; i++) {
      const ch = prefix[i];
      const prev = i > 0 ? prefix[i - 1] : "";
      if (inSingle) {
        if (ch === "'" && prev !== "\\") inSingle = false;
        continue;
      }
      if (inDouble) {
        if (ch === '"' && prev !== "\\") inDouble = false;
        continue;
      }
      if (inTemplate) {
        if (ch === "`" && prev !== "\\") inTemplate = false;
        continue;
      }
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === "`") inTemplate = true;
      else if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    }
    if (braceDepth !== 0 || parenDepth !== 0) continue;

    // Also guard against braceless `if (cond) fx.paperBg(...)`, ternaries, or short-circuit guards.
    const lastStmtIdx = Math.max(prefix.lastIndexOf(";"), prefix.lastIndexOf("}"));
    const stmtHead = prefix.slice(lastStmtIdx + 1);
    if (/\b(?:if|else|switch|case|for|while|try|catch)\b|[?:]|&&|\|\|/.test(stmtHead)) {
      continue;
    }

    return true;
  }

  return false;
}

function overlaysOverlap(a, b) {
  const aStart = Math.max(0, Number(a?.timeline_start) || 0);
  const aEnd = aStart + Math.max(0.5, Number(a?.duration) || 3.0);
  const bStart = Math.max(0, Number(b?.timeline_start) || 0);
  const bEnd = bStart + Math.max(0.5, Number(b?.duration) || 3.0);
  return aStart < bEnd - 0.001 && bStart < aEnd - 0.001;
}

function hasOverlappingVideoClip(overlay, videoClips) {
  if (!Array.isArray(videoClips)) return true;
  const ovStart = Math.max(0, Number(overlay?.timeline_start) || 0);
  const ovEnd = ovStart + Math.max(0.5, Number(overlay?.duration) || 3.0);
  return videoClips.some((clip) => {
    if (!clip || clip.is_adjustment_layer) return false;
    const cStart = Math.max(0, Number(clip.timeline_start) || 0);
    const cEnd = cStart + Math.max(0.1, Number(clip.duration) || 0);
    return cStart < ovEnd - 0.001 && cEnd > ovStart + 0.001;
  });
}

/**
 * Determine whether an animated `custom_canvas` overlay can safely use the opaque JPEG -> H.264
 * fast-path (`yuv420p`, no alpha channel).
 *
 * Because `renderOverlayOnCanvas.ts` applies a 0.45s entry fade and 0.28s exit fade via
 * `ctx.globalAlpha`, encoding semi-transparent fade frames as JPEG blends them against solid black,
 * causing jarring black flashes whenever V1 footage or a lower-Z overlay sits underneath.
 * Therefore we ONLY allow the opaque fast-path when:
 *  1. The caller explicitly proves no underlying video clip overlaps this overlay's window
 *     (`hasUnderlyingVideo === false` or an explicit `videoClips` array with no overlap),
 *  2. No lower-Z overlay overlaps this overlay's window, AND
 *  3. `render_code` unconditionally paints a full-frame opaque backdrop with no alpha/wipes/clips.
 */
export function isOpaqueCanvasOverlay(overlay, opts = {}) {
  const code = String(overlay?.render_code || "").trim();
  if (!code) return false;
  if (opts?.hasLowerOverlay) return false;
  if (opts?.hasUnderlyingVideo === true) return false;

  if (Array.isArray(opts?.videoClips)) {
    if (hasOverlappingVideoClip(overlay, opts.videoClips)) return false;
  } else if (opts?.hasUnderlyingVideo !== false) {
    // Unknown underlying video state: default safely to RGBA alpha (`png`/`qtrle`) to prevent
    // black flashes during `renderOverlayOnCanvas` 0.45s entry / 0.28s exit fades over V1 footage.
    return false;
  }

  return hasUnconditionalOpaqueBackdrop(code);
}

/**
 * Filter timeline overlays eligible for offscreen transparent Canvas2D overlay MOV compositing.
 * - `privacy_blur` is always baked directly into the video stream by Rust FFmpeg (`render.rs`)
 *   for irreversible pixel redaction even when `--skip-overlays` is passed, so it must NEVER
 *   be drawn onto an offscreen Canvas2D overlay MOV (or trigger headless Chrome launch).
 * - `custom_canvas` overlays require non-trivial `render_code`.
 */
export function filterCanvasCompositedOverlays(overlays) {
  if (!Array.isArray(overlays)) return [];
  return overlays.filter((o) => {
    if (!o || typeof o !== "object") return false;
    if (o.kind === "privacy_blur") return false;
    if (o.kind === "custom_canvas") {
      return typeof o.render_code === "string" && o.render_code.trim().length > 10;
    }
    return true;
  });
}

function toFinite(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toPositiveFinite(v) {
  const n = toFinite(v);
  return n !== null && n > 0 ? n : null;
}

// Contract-aligned with `compute_privacy_blur_rect` in `crates/video-core/src/render.rs`.
function computePrivacyBlurRect(x, y, boxWidth, boxHeight, canvasW, canvasH) {
  const cw = Math.max(4, Math.floor(toPositiveFinite(canvasW) ?? 1920) & ~1);
  const ch = Math.max(4, Math.floor(toPositiveFinite(canvasH) ?? 1080) & ~1);
  const rawXNorm = toFinite(x);
  const rawYNorm = toFinite(y);
  const nx = rawXNorm !== null ? Math.max(0, Math.min(1, rawXNorm)) : 0.5;
  const ny = rawYNorm !== null ? Math.max(0, Math.min(1, rawYNorm)) : 0.5;
  const bw = Math.max(0.02, Math.min(1.0, toPositiveFinite(boxWidth) ?? 0.18));
  const bh = Math.max(0.02, Math.min(1.0, toPositiveFinite(boxHeight) ?? 0.12));

  const rw = Math.min(cw, Math.max(4, Math.max(4, Math.min(cw, Math.round(bw * cw))) & ~1));
  const rh = Math.min(ch, Math.max(4, Math.max(4, Math.min(ch, Math.round(bh * ch))) & ~1));
  const maxX = Math.max(0, cw - rw);
  const maxY = Math.max(0, ch - rh);
  const rawX = Math.max(0, Math.min(maxX, Math.round(nx * cw - rw * 0.5)));
  const rawY = Math.max(0, Math.min(maxY, Math.round(ny * ch - rh * 0.5)));
  const rx = Math.min(maxX, rawX & ~1);
  const ry = Math.min(maxY, rawY & ~1);
  return { rx, ry, rw, rh, cw, ch };
}

function buildPrivacyTrackLinearExpr(points, timeVar) {
  if (!points.length) return "0.5000";
  if (points.length === 1) return points[0][1].toFixed(4);
  let expr = points[points.length - 1][1].toFixed(4);
  for (let i = points.length - 2; i >= 0; i--) {
    const [t0, v0] = points[i];
    const [t1, v1] = points[i + 1];
    const span = Math.max(0.001, t1 - t0);
    const dv = v1 - v0;
    const segVal =
      Math.abs(dv) < 1e-5
        ? v0.toFixed(4)
        : `(${v0.toFixed(4)}+(${dv.toFixed(4)})*clip((${timeVar}-${t0.toFixed(3)})/${span.toFixed(3)},0,1))`;
    expr = `if(lte(${timeVar},${t1.toFixed(3)}),${segVal},${expr})`;
  }
  return `if(lte(${timeVar},${points[0][0].toFixed(3)}),${points[0][1].toFixed(4)},${expr})`;
}

/**
 * Build FFmpeg `filter_complex` chain segments applying irreversible pixel redaction
 * (`pixelate`, `gaussian`, or `solid`, static or `motion_track`-interpolated) on top of
 * `inputLabel`. Contract-aligned with `build_privacy_blur_filter` in
 * `crates/video-core/src/render.rs` (defaults `box_width=0.18`, `box_height=0.12`,
 * `blur_strength=0.65`, per-point `box_width`/`box_height` fallback to base overlay dims,
 * 32-keyframe track cap). Used in Pass 2 compositing so `privacy_blur` is never dropped
 * on zero-V1 timelines and always masks overlapping `custom_canvas` overlays.
 */
export function buildPrivacyBlurFfmpegFilter(
  privacyOverlays,
  width,
  height,
  inputLabel = "[vout]"
) {
  const filterParts = [];
  let curIn = inputLabel;
  if (!Array.isArray(privacyOverlays) || privacyOverlays.length === 0) {
    return { filterParts, outputLabel: curIn };
  }

  const cw = Math.max(4, Math.floor(toPositiveFinite(width) ?? 1920) & ~1);
  const ch = Math.max(4, Math.floor(toPositiveFinite(height) ?? 1080) & ~1);

  privacyOverlays.forEach((ov, idx) => {
    if (!ov || ov.kind !== "privacy_blur") return;
    const rawStart = toFinite(ov.timeline_start);
    const rawDur = toPositiveFinite(ov.duration);
    if (rawDur === null) return;
    const st = rawStart !== null ? Math.max(0, rawStart) : 0;
    const dur = Math.max(0.05, rawDur);
    const en = st + dur;

    const rawStyle = String(ov.privacy_style || "pixelate").trim().toLowerCase();
    const style =
      rawStyle === "gaussian" ? "gaussian" : rawStyle === "solid" ? "solid" : "pixelate";
    const rawStrength = toFinite(ov.blur_strength);
    const strength = Math.max(0.1, Math.min(1.0, rawStrength !== null ? rawStrength : 0.65));

    const baseBw = toPositiveFinite(ov.box_width);
    const baseBh = toPositiveFinite(ov.box_height);

    const rawTrack = Array.isArray(ov.motion_track) ? ov.motion_track : [];
    const parsedTrack = [];
    for (const p of rawTrack) {
      if (!p || typeof p !== "object") continue;
      const rawT = toFinite(p.time_sec);
      const px = toFinite(p.x);
      const py = toFinite(p.y);
      if (rawT === null || px === null || py === null) continue;
      parsedTrack.push({
        raw_time_sec: rawT,
        // Clamp negative timestamps to 0 before deduplication so multiple negative
        // timestamps (e.g. -2.0, -0.5) collapse cleanly to a single t=0.0 keyframe.
        time_sec: Math.max(0, rawT),
        x: Math.max(0, Math.min(1, px)),
        y: Math.max(0, Math.min(1, py)),
        box_width: toPositiveFinite(p.box_width),
        box_height: toPositiveFinite(p.box_height),
      });
    }
    // Sort by original timestamp so if multiple negative timestamps collapse to 0.0,
    // the latest one (closest to t=0) deterministically wins during deduplication.
    parsedTrack.sort((a, b) => a.raw_time_sec - b.raw_time_sec);

    let deduped = [];
    for (const pt of parsedTrack) {
      if (deduped.length > 0 && Math.abs(pt.time_sec - deduped[deduped.length - 1].time_sec) < 0.001) {
        deduped[deduped.length - 1] = pt;
      } else {
        deduped.push(pt);
      }
    }
    // Cap piecewise-linear FFmpeg expression complexity at 32 keyframes while keeping start & end.
    if (deduped.length > 32) {
      const sampled = [];
      for (let i = 0; i < 32; i++) {
        const srcIdx = Math.round((i * (deduped.length - 1)) / 31);
        sampled.push(deduped[srcIdx]);
      }
      deduped = sampled;
    }

    const outLabel = `[pbo_${idx}]`;

    if (deduped.length >= 2) {
      let maxTrackBw = null;
      let maxTrackBh = null;
      for (const p of deduped) {
        const effPointBw = p.box_width ?? baseBw;
        const effPointBh = p.box_height ?? baseBh;
        if (effPointBw !== null && (maxTrackBw === null || effPointBw > maxTrackBw)) {
          maxTrackBw = effPointBw;
        }
        if (effPointBh !== null && (maxTrackBh === null || effPointBh > maxTrackBh)) {
          maxTrackBh = effPointBh;
        }
      }
      const bwOpt = maxTrackBw ?? baseBw;
      const bhOpt = maxTrackBh ?? baseBh;
      const { rw, rh } = computePrivacyBlurRect(0.5, 0.5, bwOpt, bhOpt, cw, ch);
      const maxX = Math.max(0, cw - rw);
      const maxY = Math.max(0, ch - rh);

      const localT = `(t-${st.toFixed(3)})`;
      const nxPts = deduped.map((p) => [p.time_sec, p.x]);
      const nyPts = deduped.map((p) => [p.time_sec, p.y]);
      const nxExpr = buildPrivacyTrackLinearExpr(nxPts, localT);
      const nyExpr = buildPrivacyTrackLinearExpr(nyPts, localT);
      const xExpr = `trunc(clip((${nxExpr})*${cw}-${(rw * 0.5).toFixed(1)},0,${maxX})/2)*2`;
      const yExpr = `trunc(clip((${nyExpr})*${ch}-${(rh * 0.5).toFixed(1)},0,${maxY})/2)*2`;

      let patchFilter;
      if (style === "solid") {
        patchFilter = `crop=w=${rw}:h=${rh}:x=0:y=0,drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill`;
      } else if (style === "gaussian") {
        const maxR = Math.max(1, Math.floor(Math.min(rw, rh) / 2) - 1);
        const lr = Math.min(maxR, Math.max(2, Math.min(36, Math.round(strength * 28))));
        patchFilter = `crop=w=${rw}:h=${rh}:x='${xExpr}':y='${yExpr}',format=yuv444p,boxblur=lr=${lr}:lp=2,format=yuv420p`;
      } else {
        const block = Math.max(3, Math.min(24, Math.round(strength * 20)));
        const downW = Math.max(2, Math.min(Math.max(2, Math.floor(rw / 2)), Math.floor(rw / block)));
        const downH = Math.max(2, Math.min(Math.max(2, Math.floor(rh / 2)), Math.floor(rh / block)));
        patchFilter = `crop=w=${rw}:h=${rh}:x='${xExpr}':y='${yExpr}',format=yuv444p,scale=${downW}:${downH}:flags=area,scale=${rw}:${rh}:flags=neighbor,format=yuv420p`;
      }

      filterParts.push(
        `${curIn}split=2[pbb_${idx}][pbs_${idx}];[pbs_${idx}]${patchFilter}[pbf_${idx}];[pbb_${idx}][pbf_${idx}]overlay=x='${xExpr}':y='${yExpr}':enable='between(t,${st.toFixed(3)},${en.toFixed(3)})'${outLabel}`
      );
      curIn = outLabel;
    } else {
      const firstPt = deduped[0] || null;
      const effX = firstPt ? firstPt.x : ov.x;
      const effY = firstPt ? firstPt.y : ov.y;
      const effBw = firstPt ? (firstPt.box_width ?? baseBw) : baseBw;
      const effBh = firstPt ? (firstPt.box_height ?? baseBh) : baseBh;
      const { rx, ry, rw, rh } = computePrivacyBlurRect(effX, effY, effBw, effBh, cw, ch);

      if (style === "solid") {
        filterParts.push(
          `${curIn}drawbox=x=${rx}:y=${ry}:w=${rw}:h=${rh}:color=black@1:t=fill:enable='between(t,${st.toFixed(3)},${en.toFixed(3)})'${outLabel}`
        );
      } else if (style === "gaussian") {
        const maxR = Math.max(1, Math.floor(Math.min(rw, rh) / 2) - 1);
        const lr = Math.min(maxR, Math.max(2, Math.min(36, Math.round(strength * 28))));
        filterParts.push(
          `${curIn}split=2[pbb_${idx}][pbs_${idx}];[pbs_${idx}]crop=w=${rw}:h=${rh}:x=${rx}:y=${ry},format=yuv444p,boxblur=lr=${lr}:lp=2,format=yuv420p[pbf_${idx}];[pbb_${idx}][pbf_${idx}]overlay=x=${rx}:y=${ry}:enable='between(t,${st.toFixed(3)},${en.toFixed(3)})'${outLabel}`
        );
      } else {
        const block = Math.max(3, Math.min(24, Math.round(strength * 20)));
        const downW = Math.max(2, Math.min(Math.max(2, Math.floor(rw / 2)), Math.floor(rw / block)));
        const downH = Math.max(2, Math.min(Math.max(2, Math.floor(rh / 2)), Math.floor(rh / block)));
        filterParts.push(
          `${curIn}split=2[pbb_${idx}][pbs_${idx}];[pbs_${idx}]crop=w=${rw}:h=${rh}:x=${rx}:y=${ry},format=yuv444p,scale=${downW}:${downH}:flags=area,scale=${rw}:${rh}:flags=neighbor,format=yuv420p[pbf_${idx}];[pbb_${idx}][pbf_${idx}]overlay=x=${rx}:y=${ry}:enable='between(t,${st.toFixed(3)},${en.toFixed(3)})'${outLabel}`
        );
      }
      curIn = outLabel;
    }
  });

  return { filterParts, outputLabel: curIn };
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
  signal,
  childSets = [],
}) {
  throwIfAborted(signal);
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  let ff = null;
  let ffDone = null;
  let untrack = null;
  const onAbort = () => {
    cleanupFfmpegChild(ff);
    page.close().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throwIfAborted(signal);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    await page.goto(viteUrl, { waitUntil: "networkidle" });
    throwIfAborted(signal);
    await page.waitForFunction(() => Boolean(window.__cutgraphHarnessMounted), {
      timeout: 30_000,
    });
    throwIfAborted(signal);
    await page.evaluate(
      async ({ ov, w, h, urls }) => await window.__initCutGraphOverlay(ov, w, h, urls),
      { ov: overlay, w: width, h: height, urls: assetUrls }
    );
    throwIfAborted(signal);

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
    untrack = trackFfmpegChild(ff, childSets);
    ff.stdin.on("error", () => {});
    ffDone = new Promise((resolve, reject) => {
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (signal?.aborted) {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error(String(signal.reason || "Render cancelled"))
          );
        } else if (code === 0) {
          resolve();
        } else {
          reject(new Error(`ffmpeg custom overlay exited with code ${code}`));
        }
      });
    });
    ffDone.catch(() => {});
    throwIfAborted(signal);

    let pendingDelta = 0;
    for (let f = startFrame; f < endFrame; f++) {
      throwIfAborted(signal);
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
      throwIfAborted(signal);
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
    if (signal) signal.removeEventListener("abort", onAbort);
    cleanupFfmpegChild(ff);
    if (untrack) untrack();
    await page.close().catch(() => {});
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
  videoClips = null,
  hasUnderlyingVideo,
  hasLowerOverlay = false,
  onFramesDelta,
  signal,
  childSets = [],
}) {
  throwIfAborted(signal);
  fs.mkdirSync(path.dirname(outMov), { recursive: true });
  const dur = Math.max(0.5, Number(overlay.duration) || 3.0);

  // Fast path 1: Static overlays (subtitles, corner credits, static headers) -> 1 crisp PNG!
  if (isStaticCanvasOverlay(overlay)) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const onAbort = () => {
      page.close().catch(() => {});
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    try {
      throwIfAborted(signal);
      await page.goto(viteUrl, { waitUntil: "networkidle" });
      throwIfAborted(signal);
      await page.waitForFunction(() => Boolean(window.__cutgraphHarnessMounted), {
        timeout: 30_000,
      });
      throwIfAborted(signal);
      await page.evaluate(
        async ({ ov, w, h, urls }) => await window.__initCutGraphOverlay(ov, w, h, urls),
        { ov: overlay, w: width, h: height, urls: assetUrls }
      );
      throwIfAborted(signal);
      const b64 = await page.evaluate((ts) => {
        window.__renderCutGraphOverlayFrame(ts);
        const c = document.getElementById("render-canvas");
        const url = c.toDataURL("image/png");
        return url.slice(url.indexOf(",") + 1);
      }, dur * 0.5);
      throwIfAborted(signal);
      const pngPath = outMov.replace(/\.mov$/i, ".png");
      fs.writeFileSync(pngPath, Buffer.from(b64, "base64"));
      if (onFramesDelta) onFramesDelta(1);
      return { outMov: pngPath, isStaticPng: true, totalFrames: 1, durationSec: dur };
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort);
      await page.close().catch(() => {});
    }
  }

  // Fast path 2: Genuinely 100% opaque full-frame backdrops with no underlying V1 clip or lower overlay -> JPEG + libx264
  const opaque = isOpaqueCanvasOverlay(overlay, {
    videoClips,
    hasUnderlyingVideo,
    hasLowerOverlay,
  });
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
      signal,
      childSets,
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
        signal,
        childSets,
      })
    );
  }
  await Promise.all(jobs);
  throwIfAborted(signal);

  const listPath = targetPath.replace(/\.(mov|mp4)$/i, "_concat.txt");
  fs.writeFileSync(
    listPath,
    shardPaths.map((p) => `file '${formatConcatListPath(p)}'`).join("\n")
  );
  try {
    await runCancellableFfmpeg(
      ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", targetPath],
      { signal, childSets }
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
  viteUrl = resolveDefaultSceneRenderUrl(),
  assetUrls = {},
  videoClips = null,
  hasUnderlyingVideo,
  hasLowerOverlay = false,
  signal,
  childSet = null,
  globalChildSet = null,
}) {
  throwIfAborted(signal);
  const localChildren = new Set();
  const childSets = [localChildren, childSet, globalChildSet].filter(Boolean);
  const chromePath = findChromeExecutable();
  const browser = await chromium.launch({
    ...(chromePath ? { executablePath: chromePath } : {}),
    headless: true,
    args: ["--no-sandbox", `--window-size=${width},${height}`],
  });
  const onAbort = () => {
    for (const ch of localChildren) cleanupFfmpegChild(ch);
    browser.close().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throwIfAborted(signal);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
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
      videoClips,
      hasUnderlyingVideo,
      hasLowerOverlay,
      signal,
      childSets,
    });
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    for (const ch of localChildren) cleanupFfmpegChild(ch);
    await browser.close().catch(() => {});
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
  viteUrl = resolveDefaultSceneRenderUrl(),
  assetUrls = {},
  videoClips = null,
  hasUnderlyingVideo,
  concurrency = 4,
  onProgress,
  signal,
  childSet = null,
  globalChildSet = null,
}) {
  const renderableOverlays = filterCanvasCompositedOverlays(overlays);
  if (renderableOverlays.length === 0) return [];
  throwIfAborted(signal);
  fs.mkdirSync(tmpDir, { recursive: true });
  const totalFrames = renderableOverlays.reduce((acc, ov) => {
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
      totalOverlays: renderableOverlays.length,
      currentLabel: activeLabel,
    });
  };
  emitProgress();

  const localChildren = new Set();
  const childSets = [localChildren, childSet, globalChildSet].filter(Boolean);
  const chromePath = findChromeExecutable();
  const browser = await chromium.launch({
    ...(chromePath ? { executablePath: chromePath } : {}),
    headless: true,
    args: ["--no-sandbox", `--window-size=${width},${height}`],
  });
  const onAbort = () => {
    for (const ch of localChildren) cleanupFfmpegChild(ch);
    browser.close().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throwIfAborted(signal);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const results = new Array(renderableOverlays.length);
    let nextIdx = 0;
    const workerCount = Math.max(1, Math.min(concurrency, renderableOverlays.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        throwIfAborted(signal);
        const idx = nextIdx++;
        if (idx >= renderableOverlays.length) break;
        const ov = renderableOverlays[idx];
        const label = String(ov?.text || ov?.id || `Layer ${idx + 1}`).trim().slice(0, 28);
        activeLabel = label;
        const outMov = path.join(tmpDir, `custom_${idx}.mov`);
        const hasLowerOverlay = renderableOverlays
          .slice(0, idx)
          .some((lowerOv) => overlaysOverlap(lowerOv, ov));
        const rendered = await renderOneOverlayOnBrowser({
          browser,
          overlay: ov,
          outMov,
          width,
          height,
          fps,
          viteUrl,
          assetUrls,
          maxShards: renderableOverlays.length <= 4 ? 3 : 2,
          videoClips,
          hasUnderlyingVideo,
          hasLowerOverlay,
          signal,
          childSets,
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
    if (signal) signal.removeEventListener("abort", onAbort);
    for (const ch of localChildren) cleanupFfmpegChild(ch);
    await browser.close().catch(() => {});
  }
}

