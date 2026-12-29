/**
 * Self-contained Playwright UI E2E regression suite for OpenVideo Studio.
 * Run via `pnpm test:e2e`:
 *  - Reuses a running local Studio (`http://localhost:1425/` + `http://127.0.0.1:4242`) if present.
 *  - Otherwise automatically spawns `apps/desktop/scripts/dev-full.mjs`, runs all assertions,
 *    and tears down the child server cleanly (CI-ready out of the box).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const STUDIO_URL = process.env.OPENVIDEO_E2E_URL || "http://localhost:1425/";
const API_BASE = process.env.OPENVIDEO_API_URL || "http://127.0.0.1:4242";

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function isReachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForUrl(url, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isReachable(url)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function fetchHealthJson(apiBase) {
  try {
    const res = await fetch(`${apiBase}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function isHealthFromDifferentRepo(health) {
  if (!health || typeof health !== "object") return false;
  const normalizedRoot = path.resolve(REPO_ROOT).toLowerCase();
  const samplePaths = [
    health.cli,
    health.defaultProjectDir,
    ...(Array.isArray(health.projects) ? health.projects.slice(0, 3).map((p) => p?.projectDir) : []),
  ].filter((p) => typeof p === "string" && p.length > 0);
  if (samplePaths.length === 0) return false;
  return samplePaths.every((p) => !path.resolve(p).toLowerCase().startsWith(normalizedRoot));
}

async function spawnIsolatedStudio() {
  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const webPort = await getFreePort();
  const desktopDir = path.join(REPO_ROOT, "apps/desktop");
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const studioUrl = `http://127.0.0.1:${webPort}/`;
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-e2e-home-"));

  const apiChild = spawn(process.execPath, [path.join(desktopDir, "server/devServer.mjs")], {
    cwd: desktopDir,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      STUDIO_API_PORT: String(apiPort),
    },
  });

  const viteBin = path.join(desktopDir, "node_modules/vite/bin/vite.js");
  const viteArgs = ["--host", "127.0.0.1", "--port", String(vitePort), "--strictPort", "--configLoader", "native"];
  const viteChild = fs.existsSync(viteBin)
    ? spawn(process.execPath, [viteBin, ...viteArgs], {
        cwd: desktopDir,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        env: { ...process.env },
      })
    : spawn(
        process.platform === "win32" ? "pnpm.cmd" : "pnpm",
        ["exec", "vite", ...viteArgs],
        {
          cwd: desktopDir,
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
          env: { ...process.env },
        }
      );

  let stderrTail = "";
  apiChild.stderr?.on("data", (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-1200);
  });
  viteChild.stderr?.on("data", (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-1200);
  });

  const proxyServer = http.createServer((req, res) => {
    const isApi = (req.url || "").startsWith("/api/");
    const targetPort = isApi ? apiPort : vitePort;
    const headers = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    const upstream = http.request(
      { hostname: "127.0.0.1", port: targetPort, path: req.url, method: req.method, headers },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      }
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end("Bad Gateway");
    });
    req.pipe(upstream);
  });
  proxyServer.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(vitePort, "127.0.0.1", () => {
      const headerLines = Object.entries(req.headers)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`)
        .join("\r\n");
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headerLines}\r\n\r\n`);
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(webPort, "127.0.0.1", resolve);
  });

  const cleanup = async () => {
    await new Promise((resolve) => proxyServer.close(() => resolve()));
    await Promise.all([stopChildServer(apiChild), stopChildServer(viteChild)]);
    fs.rmSync(isolatedHome, { recursive: true, force: true });
  };

  const readyApi = await waitForUrl(`${apiBase}/api/health`, 25_000);
  const readyWeb = await waitForUrl(studioUrl, 25_000);
  if (!readyApi || !readyWeb) {
    await cleanup();
    throw new Error(
      `Isolated Studio server did not become ready (api=${readyApi}, web=${readyWeb}). stderr:\n${stderrTail}`
    );
  }
  return { studioUrl, apiBase, cleanup };
}

async function ensureStudioRunning() {
  const customEnv = Boolean(process.env.OPENVIDEO_E2E_URL || process.env.OPENVIDEO_API_URL);
  const health = await fetchHealthJson(API_BASE);
  const apiUp = Boolean(health);
  const webUp = await isReachable(STUDIO_URL);

  if (apiUp && webUp && (customEnv || !isHealthFromDifferentRepo(health))) {
    return { studioUrl: STUDIO_URL, apiBase: API_BASE, cleanup: null };
  }

  if (!customEnv && (apiUp || webUp)) {
    console.log(
      "ℹ Default Studio ports are occupied by another checkout — spawning isolated ephemeral Studio for E2E…"
    );
    return await spawnIsolatedStudio();
  }

  console.log("ℹ Studio dev server not running — auto-spawning ephemeral dev:full server for E2E…");
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-e2e-home-"));
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "apps/desktop/scripts/dev-full.mjs")], {
    cwd: path.join(REPO_ROOT, "apps/desktop"),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome },
  });
  let stderrTail = "";
  child.stderr?.on("data", (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-1200);
  });

  const readyApi = await waitForUrl(`${API_BASE}/api/health`, 25_000);
  const readyWeb = await waitForUrl(STUDIO_URL, 25_000);
  if (!readyApi || !readyWeb) {
    await stopChildServer(child);
    fs.rmSync(isolatedHome, { recursive: true, force: true });
    throw new Error(
      `Auto-spawned Studio server did not become ready (api=${readyApi}, web=${readyWeb}). stderr:\n${stderrTail}`
    );
  }
  return {
    studioUrl: STUDIO_URL,
    apiBase: API_BASE,
    cleanup: async () => {
      await stopChildServer(child);
      fs.rmSync(isolatedHome, { recursive: true, force: true });
    },
  };
}

async function stopChildServer(child) {
  if (!child || child.exitCode !== null) return;
  const exitPromise = new Promise((resolve) => {
    child.once("exit", resolve);
    setTimeout(resolve, 3000);
  });
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
  await exitPromise;
}

const TINY_PNG_BUFFER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=",
  "base64"
);

function createSineWavBuffer(durationSec = 2.0, sampleRate = 22050, freqHz = 440) {
  const numSamples = Math.max(1, Math.floor(durationSec * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

async function deleteProjectQuietly(apiBase, projectDir) {
  if (!projectDir) return;
  try {
    await fetch(`${apiBase}/api/project/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectDir }),
    });
  } catch {
    // Best-effort cleanup
  }
}

async function seedSelfContainedE2eProject(apiBase, name) {
  const createRes = await fetch(`${apiBase}/api/project/create-blank`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, width: 1280, height: 720, fps: 30 }),
  });
  assert.equal(createRes.status, 200, `Expected 200 creating E2E seed project, got ${createRes.status}`);
  let project = await createRes.json();
  const projectDir = project.project_dir;
  assert.ok(projectDir, "Expected project_dir on created seed project");

  const uploadFile = async (fileName, contentType, body) => {
    const qs = new URLSearchParams({ projectDir, fileName });
    const res = await fetch(`${apiBase}/api/project/upload-raw?${qs.toString()}`, {
      method: "POST",
      headers: {
        "Content-Type": contentType,
        "X-OpenVideo-Upload": "1",
      },
      body,
    });
    assert.equal(res.status, 200, `Expected 200 uploading ${fileName}, got ${res.status}`);
    const payload = await res.json();
    assert.ok(payload?.asset?.id, `Expected uploaded asset id for ${fileName}`);
    if (payload.project) project = payload.project;
    return payload.asset;
  };

  const photo1 = await uploadFile("e2e_shot_1.png", "image/png", TINY_PNG_BUFFER);
  const photo2 = await uploadFile("e2e_shot_2.png", "image/png", TINY_PNG_BUFFER);
  const audio1 = await uploadFile("e2e_score.wav", "audio/wav", createSineWavBuffer(4.0));

  const mainBranch = project.branches?.[project.active_branch || "main"];
  assert.ok(mainBranch, "Expected active branch on seed project");
  mainBranch.video_clips = [
    {
      id: "e2e_c1",
      asset_id: photo1.id,
      track: 1,
      timeline_start: 0,
      duration: 2.0,
      source_in: 0,
      motion: { start_scale: 1, end_scale: 1.05, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
      transition_in: "cut",
      transition_sec: 0,
      color: { brightness: 0, contrast: 1, saturation: 1 },
      speed: 1,
      volume: 1,
      label: "Opening Shot",
      alternatives: [],
    },
    {
      id: "e2e_c2",
      asset_id: photo2.id,
      track: 1,
      timeline_start: 2.0,
      duration: 2.0,
      source_in: 0,
      motion: { start_scale: 1, end_scale: 1.05, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
      transition_in: "crossfade",
      transition_sec: 0.3,
      color: { brightness: 0, contrast: 1, saturation: 1 },
      speed: 1,
      volume: 1,
      label: "Second Shot",
      alternatives: [],
    },
  ];
  mainBranch.audio_clips = [
    {
      id: "e2e_a1",
      asset_id: audio1.id,
      track: 2,
      timeline_start: 0,
      duration: 4.0,
      source_in: 0,
      volume: 0.75,
      fade_in: 0.3,
      fade_out: 0.5,
      duck_under_speech: true,
    },
  ];

  const saveRes = await fetch(`${apiBase}/api/project/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project }),
  });
  assert.equal(saveRes.status, 200, `Expected 200 saving E2E seed project, got ${saveRes.status}`);
  return { projectDir, name };
}

async function waitForUndoEnabled(page, timeout = 10_000) {
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="topbar-undo-btn"]');
      return Boolean(el && !el.hasAttribute("disabled"));
    },
    undefined,
    { timeout }
  );
}

async function run() {
  const { studioUrl, apiBase, cleanup } = await ensureStudioRunning();
  const apiPort = new URL(apiBase).port || "4242";
  const createdProjectDirs = new Set();

  try {
    // 1. Verify modular API endpoints, Tauri CORS headers, and security guards directly
    for (const ep of ["/api/health", "/api/settings", "/api/connectors"]) {
      const res = await fetch(`${apiBase}${ep}`, {
        headers: { Origin: "tauri://localhost" },
      });
      assert.equal(res.status, 200, `Expected 200 from ${ep}, got ${res.status}`);
      assert.equal(
        res.headers.get("access-control-allow-origin"),
        "tauri://localhost",
        `Expected Tauri CORS origin echoed on ${ep}`
      );
      const data = await res.json();
      assert.equal(typeof data, "object", `Expected JSON object from ${ep}`);
    }
    const mediaBlocked = await fetch(`${apiBase}/api/media?path=/etc/passwd`);
    assert.equal(mediaBlocked.status, 403, `Expected 403 for /api/media?path=/etc/passwd, got ${mediaBlocked.status}`);
    const thumbBlocked = await fetch(`${apiBase}/api/thumb-base64?path=/etc/passwd`);
    assert.equal(thumbBlocked.status, 403, `Expected 403 for /api/thumb-base64?path=/etc/passwd, got ${thumbBlocked.status}`);
    const ssrfBlocked = await fetch(`${apiBase}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data/", method: "GET" }),
    });
    assert.equal(ssrfBlocked.status, 403, `Expected 403 for metadata SSRF, got ${ssrfBlocked.status}`);
    const selfSsrfBlocked = await fetch(`${apiBase}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: `${apiBase}/api/health`, method: "GET" }),
    });
    assert.equal(selfSsrfBlocked.status, 403, `Expected 403 for loopback devServer SSRF, got ${selfSsrfBlocked.status}`);
    const ipv6MetaBlocked = await fetch(`${apiBase}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://[::ffff:169.254.169.254]/v1/models", method: "GET" }),
    });
    assert.equal(ipv6MetaBlocked.status, 403, `Expected 403 for IPv4-mapped IPv6 metadata SSRF, got ${ipv6MetaBlocked.status}`);
    const ipv6SelfBlocked = await fetch(`${apiBase}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: `http://[::ffff:127.0.0.1]:${apiPort}/v1/models`, method: "GET" }),
    });
    assert.equal(ipv6SelfBlocked.status, 403, `Expected 403 for IPv4-mapped IPv6 loopback SSRF, got ${ipv6SelfBlocked.status}`);

    // Cross-origin CSRF guard on POST /api/settings + Cache Stats contract
    const evilOriginSettings = await fetch(`${apiBase}/api/settings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({}),
    });
    assert.equal(
      evilOriginSettings.status,
      403,
      `Expected 403 for cross-origin POST /api/settings, got ${evilOriginSettings.status}`
    );
    const cacheStatsRes = await fetch(`${apiBase}/api/cache/stats`);
    assert.equal(
      cacheStatsRes.status,
      200,
      `Expected 200 from /api/cache/stats, got ${cacheStatsRes.status}`
    );
    const cacheStats = await cacheStatsRes.json();
    assert.equal(
      typeof cacheStats.totalBytes,
      "number",
      `Expected numeric totalBytes from /api/cache/stats, got ${JSON.stringify(cacheStats)}`
    );
    console.log(
      `✓ API routes, Tauri CORS, CSRF origin 403, cache stats (${cacheStats.totalBytes} B), path-traversal 403, and IPv4/IPv6 SSRF 403 guards verified`
    );

    // Seed a deterministic self-contained 2-clip + A2 audio project so every timeline/drag/menu check
    // runs reliably even on a clean CI checkout with zero pre-existing user projects (cleaned up in finally).
    const seedName = `E2E Seed ${Date.now()}`;
    const seeded = await seedSelfContainedE2eProject(apiBase, seedName);
    createdProjectDirs.add(seeded.projectDir);

    // 2. Launch headless Chromium and test live Studio UI
    const executablePath = findBrowserExecutable();
    const browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });

    const pageErrors = [];
    const consoleErrors = [];
    const failedRequests = [];

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on("pageerror", (err) => pageErrors.push(err.message));
      page.on("response", (res) => {
        if (res.status() >= 400) {
          failedRequests.push(`${res.status()} ${res.url()}`);
          return;
        }
        const url = res.url();
        if (
          res.request().method() === "POST" &&
          (url.includes("/api/project/create-blank") || url.includes("/api/project/duplicate"))
        ) {
          res
            .json()
            .then((body) => {
              const dir = body?.project_dir || body?.project?.project_dir;
              if (typeof dir === "string" && dir.endsWith(".vproj")) {
                createdProjectDirs.add(dir);
              }
            })
            .catch(() => {});
        }
      });
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });

      await page.goto(studioUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForSelector('[data-testid="project-gallery"]', { timeout: 15_000 });
      await page.waitForSelector('[data-testid="gallery-new-project-tile"]', { timeout: 5_000 });

      const galleryCards = page.locator('[data-testid="project-gallery-card"]');
      const seededCard = page
        .locator(`[data-testid="project-gallery-card"][data-project-name="${seedName}"]`)
        .first();
      await seededCard.waitFor({ state: "visible", timeout: 10_000 });
      const cardCount = await galleryCards.count();
      const seededText = (await seededCard.innerText()) || "";
      assert.match(seededText, /\b2\s+clips?\b/i, `Expected seeded card to show 2 clips, got: ${seededText}`);
      await seededCard.click();

      await page.waitForSelector('[data-testid="transport-vu-meter"]', { timeout: 15_000 });
      await page.locator('[data-testid="topbar-projects-btn"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="topbar-project-title"]').waitFor({ state: "visible", timeout: 5_000 });
      console.log(`✓ Projects Gallery start screen loaded (${cardCount} project${cardCount === 1 ? "" : "s"}) and opened seeded 2-clip project`);

      // Check live dBFS audio meter readout, Cover Frame PNG, Export button label, & non-overlapping transport bar
      const dbText = await page.locator('[data-testid="transport-vu-db"]').textContent();
      assert.ok(dbText && (dbText.includes("dB") || dbText.includes("−∞")), `Unexpected dB readout: ${dbText}`);
      await page.locator('[data-testid="grab-cover-frame-btn"]').waitFor({ state: "visible", timeout: 5_000 });
      const exportTopText = await page.locator('[data-testid="export-mp4-btn"]').textContent();
      assert.ok(exportTopText?.includes("Export"), `Expected visible 'Export' label on TopBar button, got: ${exportTopText}`);

      const playBox = await page.locator('[data-testid="play-toggle-btn"]').boundingBox();
      const muteBox = await page.locator('[aria-label="Mute audio"], [aria-label="Unmute audio"]').first().boundingBox();
      assert.ok(playBox && muteBox, "Expected play and mute transport buttons to have bounding boxes");
      assert.ok(
        playBox.x + playBox.width <= muteBox.x + 1,
        `Transport bar collision! Play ends at ${playBox.x + playBox.width}px but Mute starts at ${muteBox.x}px`
      );

      // Verify Preview Canvas strictly preserves its native pixel aspect ratio (no circle -> ellipse stretching!)
      // even when the viewport is short & wide (simulating a tall timeline or compact laptop screen).
      const waitTwoFrames = async () => {
        await page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        );
      };
      const checkCanvasAspect = async (label) => {
        await waitTwoFrames();
        const metrics = await page.evaluate(() => {
          const cv = document.querySelector(".canvas-frame canvas");
          if (!cv) return null;
          const rect = cv.getBoundingClientRect();
          return {
            w: rect.width,
            h: rect.height,
            natW: cv.width,
            natH: cv.height,
          };
        });
        assert.ok(metrics && metrics.w > 100 && metrics.h > 60, `Expected visible canvas in ${label}`);
        const renderedRatio = metrics.w / metrics.h;
        const nativeRatio = metrics.natW / metrics.natH;
        assert.ok(
          Math.abs(renderedRatio - nativeRatio) < 0.03,
          `Canvas aspect distortion in ${label}: rendered ${renderedRatio.toFixed(3)} (${Math.round(metrics.w)}x${Math.round(metrics.h)}) vs native ${nativeRatio.toFixed(3)} (${metrics.natW}x${metrics.natH})`
        );
      };
      await checkCanvasAspect("1440x900");
      await page.setViewportSize({ width: 1440, height: 600 });
      await checkCanvasAspect("1440x600 constrained height");
      await page.setViewportSize({ width: 1440, height: 900 });
      await waitTwoFrames();
      console.log(`✓ Studio loaded cleanly with 1:1 true canvas aspect ratio, non-overlapping transport, Export label, dBFS (${dbText.trim()}) & Cover PNG`);

      // Check TopBar Undo / Redo: press `t` to add animated title -> Undo -> Redo
      const undoBtn = page.locator('[data-testid="topbar-undo-btn"]');
      const redoBtn = page.locator('[data-testid="topbar-redo-btn"]');
      await undoBtn.waitFor({ state: "visible", timeout: 5_000 });
      await redoBtn.waitFor({ state: "visible", timeout: 5_000 });
      await page.keyboard.press("t");
      const undoEnabledAfterKey = await waitForUndoEnabled(page, 1_500)
        .then(() => true)
        .catch(() => false);
      if (!undoEnabledAfterKey) {
        await page.locator('[data-testid="add-graphic-menu-btn"]').click();
        await waitForUndoEnabled(page, 10_000);
      }
      await undoBtn.click();
      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="topbar-redo-btn"]');
          return Boolean(el && !el.hasAttribute("disabled"));
        },
        undefined,
        { timeout: 5_000 }
      );
      await redoBtn.click();
      await waitForUndoEnabled(page, 5_000);
      console.log("✓ TopBar Undo / Redo (add title -> Undo -> Redo) verified");

      // Check Export modal: -14 LUFS mastering switch + Export .srt button
      const exportBtn = page.locator('[data-testid="export-mp4-btn"]');
      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="export-mp4-btn"]');
          return Boolean(el && !el.hasAttribute("disabled"));
        },
        undefined,
        { timeout: 10_000 }
      );
      await exportBtn.click();
      const loudnormToggle = page.locator('[data-testid="export-loudnorm-toggle"]');
      await loudnormToggle.waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await loudnormToggle.getAttribute("aria-checked"), "true");
      await page.locator('[data-testid="export-srt-btn"]').waitFor({ state: "visible", timeout: 5_000 });

      // Switch to Publish Kit tab and verify Cover Studio, Chapters (00:00), and Markdown/PNG actions
      const publishTabBtn = page.locator('[data-testid="export-tab-publish"]');
      const mp4TabBtn = page.locator('[data-testid="export-tab-mp4"]');
      await publishTabBtn.waitFor({ state: "visible", timeout: 5_000 });
      await publishTabBtn.click();
      const coverCandidates = page.locator('[data-testid="publish-cover-candidate"]');
      await coverCandidates.first().waitFor({ state: "visible", timeout: 5_000 });
      assert.ok(
        (await coverCandidates.count()) >= 1,
        "Expected >= 1 cover frame candidate in Publish Kit"
      );
      const chaptersList = page.locator('[data-testid="publish-chapters-list"]');
      await chaptersList.waitFor({ state: "visible", timeout: 5_000 });
      const chaptersVal = await chaptersList.inputValue();
      assert.ok(
        chaptersVal.includes("00:00"),
        `Expected Publish Kit chapters to include 00:00, got: ${chaptersVal}`
      );
      await page.locator('[data-testid="publish-download-cover-btn"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="publish-copy-md-btn"]').waitFor({ state: "visible", timeout: 5_000 });
      await mp4TabBtn.click();
      await loudnormToggle.waitFor({ state: "visible", timeout: 5_000 });

      await page.keyboard.press("Escape");
      await loudnormToggle.waitFor({ state: "hidden", timeout: 5_000 }).catch(async () => {
        await page.getByRole("button", { name: "Close modal" }).click();
      });
      console.log("✓ Export Modal Broadcast Loudness (-14 LUFS), Export .srt & Publish Kit tab verified");

      // Check Canvas Review Pin -> inline note input -> Resolve All Notes (1) -> clean pin removal (no LLM network call)
      const pinBtn = page.locator('[data-testid="transport-pin-btn"]');
      await pinBtn.waitFor({ state: "visible", timeout: 5_000 });
      await pinBtn.click();
      const previewCanvasBox = await page.locator(".canvas-frame canvas").boundingBox();
      assert.ok(previewCanvasBox && previewCanvasBox.width > 100, "Expected visible preview canvas for pinning");
      await page.mouse.click(
        previewCanvasBox.x + previewCanvasBox.width * 0.52,
        previewCanvasBox.y + previewCanvasBox.height * 0.44
      );
      const pinChip1 = page.locator('[data-testid="chat-pin-chip-1"]');
      await pinChip1.waitFor({ state: "visible", timeout: 5_000 });
      const pinNoteInput = pinChip1.locator('[data-testid="review-pin-note-input"]');
      await pinNoteInput.waitFor({ state: "visible", timeout: 5_000 });
      await pinNoteInput.fill("Move title above face");
      assert.equal(await pinNoteInput.inputValue(), "Move title above face");
      const resolveNotesBtn = page.locator('[data-testid="resolve-review-notes-btn"]');
      await resolveNotesBtn.waitFor({ state: "visible", timeout: 5_000 });
      assert.ok(
        ((await resolveNotesBtn.textContent()) || "").includes("(1)"),
        `Expected Resolve All Notes button to show (1), got: ${await resolveNotesBtn.textContent()}`
      );
      await pinChip1.getByRole("button", { name: "Remove Pin 1" }).click();
      await pinChip1.waitFor({ state: "hidden", timeout: 5_000 });
      await resolveNotesBtn.waitFor({ state: "hidden", timeout: 5_000 });
      console.log("✓ Canvas Review Pin -> inline note -> Resolve All Notes (1) -> clear pin verified");

      // Check +Blur auto-opens Inspector, Pin Position + Drag auto-keyframes a 2nd point, then Undo cleans up
      const addBlurBtn = page.locator('[data-testid="add-privacy-blur-btn"]');
      await addBlurBtn.waitFor({ state: "visible", timeout: 5_000 });
      await addBlurBtn.click();
      const privSection = page.locator('[data-testid="inspector-privacy-section"]');
      await privSection.waitFor({ state: "visible", timeout: 5_000 });
      const pinTrackBtn = page.locator('[data-testid="inspector-privacy-pin-btn"]');
      await pinTrackBtn.waitFor({ state: "visible", timeout: 5_000 });
      await pinTrackBtn.click();
      const kfChips = page.locator('[data-testid="privacy-track-kf-chip"]');
      await kfChips.first().waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await kfChips.count(), 1, "Expected 1 keyframe chip after pinning at playhead");

      // Advance playhead ~0.8s via timeline ruler, then drag privacy blur box on canvas -> auto-adds 2nd keyframe
      const blurRuler = await page.locator('[data-testid="timeline-ruler"] .timeline-ruler-track').boundingBox();
      assert.ok(blurRuler && blurRuler.width > 60, "Expected visible ruler track for blur motion tracking");
      await page.mouse.click(
        blurRuler.x + Math.min(90, blurRuler.width * 0.25),
        blurRuler.y + blurRuler.height / 2
      );
      await waitTwoFrames();
      const blurCanvasBox = await page.locator(".canvas-frame canvas").boundingBox();
      assert.ok(blurCanvasBox && blurCanvasBox.width > 100, "Expected visible preview canvas for blur drag");
      const startX = blurCanvasBox.x + blurCanvasBox.width * 0.5;
      const startY = blurCanvasBox.y + blurCanvasBox.height * 0.5;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(
        blurCanvasBox.x + blurCanvasBox.width * 0.85,
        blurCanvasBox.y + blurCanvasBox.height * 0.22,
        { steps: 8 }
      );
      await page.mouse.up();
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="privacy-track-kf-chip"]').length === 2,
        undefined,
        { timeout: 5_000 }
      );
      // Delete the test privacy blur overlay cleanly from Inspector header
      await page.locator('[data-testid="studio-inspector-panel"] [aria-label="Delete overlay"]').click();
      await privSection.waitFor({ state: "hidden", timeout: 5_000 });
      console.log("✓ +Blur auto-Inspector -> Pin Track -> Canvas drag auto-keyframe (2 keyframes) -> delete verified");

      // Check Reference Style Blueprints modal opens from Timeline Blueprint button and closes cleanly on Escape
      const blueprintBtn = page.locator('[data-testid="open-style-blueprints-btn"]');
      await blueprintBtn.waitFor({ state: "visible", timeout: 5_000 });
      await blueprintBtn.click();
      const blueprintModal = page.locator('[data-testid="style-blueprints-modal"]');
      await blueprintModal.waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="blueprint-path-input"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="blueprint-analyze-btn"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.keyboard.press("Escape");
      await blueprintModal.waitFor({ state: "hidden", timeout: 5_000 });
      console.log("✓ Reference Style Blueprints modal open & Escape close verified");

      // Check Settings → Director & Rules → Auto-Index Uploads + Channel Brand Kit + 2-Step Reset Defaults Guard
      const settingsBtn = page.locator('[data-testid="studio-settings-btn"]').first();
      await settingsBtn.waitFor({ state: "visible", timeout: 5_000 });
      await settingsBtn.click();
      await page.getByRole("button", { name: /Director/i }).click();
      const autoIndex = page.locator('[data-testid="settings-auto-index-uploads"]');
      await autoIndex.waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await autoIndex.getAttribute("aria-checked"), "true");

      const brandToggle = page.locator('[data-testid="settings-brandkit-toggle"]');
      await brandToggle.waitFor({ state: "visible", timeout: 5_000 });
      const initiallyOn = (await brandToggle.getAttribute("aria-checked")) === "true";
      if (!initiallyOn) await brandToggle.click();
      await page.locator('[data-testid="settings-brandkit-panel"]').waitFor({ state: "visible", timeout: 5_000 });
      if (!initiallyOn) await brandToggle.click();

      const resetDefaultsBtn = page.locator('[data-testid="settings-reset-defaults-btn"]');
      await resetDefaultsBtn.waitFor({ state: "visible", timeout: 5_000 });
      await resetDefaultsBtn.click();
      const confirmResetText = (await resetDefaultsBtn.textContent())?.trim() || "";
      assert.ok(
        confirmResetText.includes("Confirm Reset?"),
        `Expected 2-step reset button to flip to 'Confirm Reset?', got: ${confirmResetText}`
      );
      await page.locator('[data-testid="settings-close-btn"]').click();
      await resetDefaultsBtn.waitFor({ state: "hidden", timeout: 5_000 });
      console.log("✓ Settings Auto-Index Uploads, Channel Brand Kit & 2-Step Reset Defaults guard verified");

      // Check Keyboard Shortcuts modal (?), Focus Trap, Modal Keyboard Isolation + Ripple Edit toggle + J/K/L shuttle badge
      await page.keyboard.press("?");
      const shortcutsModal = page.locator('[data-testid="shortcuts-modal"]');
      await shortcutsModal.waitFor({ state: "visible", timeout: 5_000 });
      const shortcutsText = await shortcutsModal.textContent();
      assert.ok(shortcutsText?.includes("Shuttle"), "Expected J/K/L shuttle shortcut in Shortcuts modal");
      const vpHeight = page.viewportSize()?.height ?? 900;
      const gotItBox = await shortcutsModal.getByRole("button", { name: "Got it" }).boundingBox();
      assert.ok(gotItBox && gotItBox.y + gotItBox.height <= vpHeight, "Expected 'Got it' button inside viewport without clipping");

      // Verify modal focus trap keeps focus inside [role="dialog"] on open and across Tab presses
      await page.waitForFunction(
        () => {
          const dialog = document.querySelector('[data-testid="shortcuts-modal"][role="dialog"]');
          return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
        },
        undefined,
        { timeout: 5_000 }
      );
      for (let tabStep = 1; tabStep <= 2; tabStep++) {
        await page.keyboard.press("Tab");
        const focusInsideDialog = await page.evaluate(() => {
          const dialog = document.querySelector('[data-testid="shortcuts-modal"][role="dialog"]');
          return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
        });
        assert.equal(
          focusInsideDialog,
          true,
          `Expected Tab #${tabStep} focus to remain trapped inside Shortcuts [role="dialog"]`
        );
      }
      // Verify editor playback hotkeys are isolated while modal is open
      await page.keyboard.press("l");
      await page.keyboard.press("l");
      assert.equal(
        await page.locator('[data-testid="shuttle-rate-badge"]').count(),
        0,
        "Expected shuttle-rate-badge NOT to appear when pressing L inside Shortcuts modal"
      );
      await page.keyboard.press("Escape");
      await shortcutsModal.waitFor({ state: "hidden", timeout: 5_000 });

      // Ripple toggle must be visible and toggle aria-pressed cleanly (no silent skip)
      const rippleBtn = page.locator('[data-testid="timeline-ripple-btn"]');
      await rippleBtn.waitFor({ state: "visible", timeout: 5_000 });
      const rippleBefore = await rippleBtn.getAttribute("aria-pressed");
      await rippleBtn.click();
      assert.notEqual(
        await rippleBtn.getAttribute("aria-pressed"),
        rippleBefore,
        "Ripple toggle should flip aria-pressed"
      );
      await rippleBtn.click();

      // Check J/K/L variable-speed shuttle playback indicator (L -> 1x, L -> 2x, K -> pause) + ruler scrub
      await page.keyboard.press("l");
      await page.keyboard.press("l");
      const shuttleBadge = page.locator('[data-testid="shuttle-rate-badge"]');
      await shuttleBadge.waitFor({ state: "visible", timeout: 5_000 });
      assert.ok((await shuttleBadge.textContent())?.includes("2×"), "Expected 2× shuttle badge on double L");
      await page.keyboard.press("k");
      await shuttleBadge.waitFor({ state: "hidden", timeout: 5_000 });

      // Scrub ruler track near start (0s) and then click forward -> assert timecode actually advances
      const parseTcSec = (raw) => {
        const cur = String(raw || "").split("/")[0].trim();
        const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(cur);
        return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
      };
      const rulerTrack = page.locator('[data-testid="timeline-ruler"] .timeline-ruler-track');
      await rulerTrack.waitFor({ state: "visible", timeout: 5_000 });
      const rulerTrackBox = await rulerTrack.boundingBox();
      assert.ok(rulerTrackBox && rulerTrackBox.width > 60, "Expected visible timeline ruler track");
      await page.mouse.click(rulerTrackBox.x + 1, rulerTrackBox.y + rulerTrackBox.height / 2);
      const timecodeEl = page.locator('[data-testid="transport-timecode"]');
      await timecodeEl.waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(
        () => {
          const cur = (document.querySelector('[data-testid="transport-timecode"]')?.textContent || "")
            .split("/")[0]
            .trim();
          const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(cur);
          return Boolean(m && Number(m[1]) * 60 + Number(m[2]) <= 0.25);
        },
        undefined,
        { timeout: 5_000 }
      );
      const tcStart = ((await timecodeEl.textContent()) || "").split("/")[0].trim();
      const secStart = parseTcSec(tcStart);
      await page.mouse.click(
        rulerTrackBox.x + Math.min(140, rulerTrackBox.width * 0.45),
        rulerTrackBox.y + rulerTrackBox.height / 2
      );
      await page.waitForFunction(
        (prevSec) => {
          const cur = (document.querySelector('[data-testid="transport-timecode"]')?.textContent || "")
            .split("/")[0]
            .trim();
          const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(cur);
          return Boolean(m && Number(m[1]) * 60 + Number(m[2]) > prevSec + 0.4);
        },
        secStart,
        { timeout: 5_000 }
      );
      const tcAfter = ((await timecodeEl.textContent()) || "").split("/")[0].trim();
      assert.ok(
        parseTcSec(tcAfter) > secStart + 0.4,
        `Expected ruler seek to advance timecode past ${tcStart}, got ${tcAfter}`
      );

      // Check Cmd/Ctrl+K focuses the Video Agent chat composer, then blur cleanly
      const cmdKShortcut = process.platform === "darwin" ? "Meta+k" : "Control+k";
      await page.keyboard.press(cmdKShortcut);
      await page.waitForFunction(
        () => {
          const input = document.querySelector('[data-testid="agent-prompt-input"]');
          return Boolean(input && document.activeElement === input);
        },
        undefined,
        { timeout: 5_000 }
      );
      await page.evaluate(() => {
        const active = document.activeElement;
        if (active && typeof active.blur === "function") active.blur();
      });
      console.log(`✓ Shortcuts modal focus trap & key isolation, Ripple toggle, J/K/L shuttle (2×), ruler seek (${tcStart} -> ${tcAfter}) & Cmd/Ctrl+K verified`);

      // Check Timeline Shift+Click multi-clip selection, Split/Delete+Undo, right-click menus, A2 containment, and internal drag overlay guard
      const v1Clips = page.locator(".clip-block.v1-filmstrip");
      await v1Clips.nth(1).waitFor({ state: "visible", timeout: 10_000 });
      const clipCount = await v1Clips.count();
      assert.ok(clipCount >= 2, `Expected >= 2 V1 clips in seeded project, got ${clipCount}`);

      // Regression guard: dragging a track clip or internal asset must NEVER flash native-drop-overlay at any point!
      await page.evaluate(() => {
        window.__e2eSawNativeDropOverlay = false;
        const obs = new MutationObserver(() => {
          if (document.querySelector('[data-testid="native-drop-overlay"]')) {
            window.__e2eSawNativeDropOverlay = true;
          }
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.__e2eDropObserver = obs;
      });
      await v1Clips.nth(0).dragTo(v1Clips.nth(1));

      // Also simulate HTML5 dragenter/dragover/dragleave with internal OpenVideo MIME types (no OS Files)
      await page.evaluate(() => {
        for (const mime of ["application/x-openvideo-asset", "application/x-cutgraph-clip"]) {
          const dt = new DataTransfer();
          dt.setData(mime, "e2e_c1");
          window.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
          window.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
          window.dispatchEvent(new DragEvent("dragleave", { bubbles: true, cancelable: true, dataTransfer: dt }));
          window.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));
        }
      });
      const sawNativeDropOverlay = await page.evaluate(() => {
        window.__e2eDropObserver?.disconnect();
        return Boolean(window.__e2eSawNativeDropOverlay || document.querySelector('[data-testid="native-drop-overlay"]'));
      });
      assert.equal(
        sawNativeDropOverlay,
        false,
        "Dragging an internal timeline clip or asset must NEVER show native-drop-overlay"
      );
      console.log("✓ Internal timeline/asset drag regression guard (0 native-drop-overlay popups) verified");

      // Split clip at playhead ('s') -> count + 1, then Delete Clip via context menu -> count back, then Undo x2 -> original count
      const secondClipBox = await v1Clips.nth(1).boundingBox();
      assert.ok(secondClipBox && secondClipBox.width > 20, "Expected visible second V1 clip");
      const freshRulerTrackBox = await rulerTrack.boundingBox();
      assert.ok(freshRulerTrackBox, "Expected visible timeline ruler track for split");
      await page.mouse.click(
        secondClipBox.x + secondClipBox.width * 0.5,
        freshRulerTrackBox.y + freshRulerTrackBox.height / 2
      );
      await waitTwoFrames();
      const splitTc = ((await timecodeEl.textContent()) || "").trim();
      await page.keyboard.press("s");
      try {
        await page.waitForFunction(
          (expected) => document.querySelectorAll(".clip-block.v1-filmstrip").length === expected,
          clipCount + 1,
          { timeout: 5_000 }
        );
      } catch (err) {
        const curCount = await v1Clips.count();
        const curTc = ((await timecodeEl.textContent()) || "").trim();
        throw new Error(
          `Split ('s') did not increase V1 clips from ${clipCount} to ${clipCount + 1} (got ${curCount}, tc=${splitTc} -> ${curTc}): ${err}`
        );
      }
      await v1Clips.first().click({ button: "right" });
      const v1Ctx = page.locator('[data-testid="timeline-context-menu"]');
      await v1Ctx.waitFor({ state: "visible", timeout: 5_000 });
      const v1CtxText = await v1Ctx.textContent();
      assert.ok(v1CtxText?.includes("Delete Clip"), `Expected Delete Clip in V1 context menu, got: ${v1CtxText}`);
      await v1Ctx.getByRole("button", { name: /Delete Clip/i }).click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll(".clip-block.v1-filmstrip").length === expected,
        clipCount,
        { timeout: 5_000 }
      );
      // Undo delete -> back to clipCount + 1, Undo split -> back to original clipCount
      await undoBtn.click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll(".clip-block.v1-filmstrip").length === expected,
        clipCount + 1,
        { timeout: 5_000 }
      );
      await undoBtn.click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll(".clip-block.v1-filmstrip").length === expected,
        clipCount,
        { timeout: 5_000 }
      );
      console.log("✓ V1 Split ('s') -> Context Menu Delete Clip -> Undo x2 round-trip verified");

      // Shift+Click multi-clip selection & Batch Clip Bar
      await v1Clips.nth(0).click();
      await v1Clips.nth(1).click({ modifiers: ["Shift"] });
      const batchBar = page.locator('[data-testid="batch-clip-inspector-bar"]');
      await batchBar.waitFor({ state: "visible", timeout: 5_000 });
      const barText = await batchBar.textContent();
      assert.ok(barText?.includes("2 clips selected"), `Unexpected batch bar text: ${barText}`);
      await page.keyboard.press("Escape");
      await batchBar.waitFor({ state: "hidden", timeout: 5_000 });
      console.log(`✓ Timeline Shift+Click multi-clip selection + Escape clear verified (${clipCount} V1 clips)`);

      // Verify A2 soundtrack badges never overflow their parent clip bounds & right-click context menu works (no silent skip)
      const a2Clips = page.locator(".a2-waveform-clip");
      await a2Clips.first().waitFor({ state: "visible", timeout: 10_000 });
      const a2Count = await a2Clips.count();
      assert.ok(a2Count >= 1, `Expected >= 1 A2 audio clip in seeded project, got ${a2Count}`);
      for (let i = 0; i < a2Count; i++) {
        const clipBox = await a2Clips.nth(i).boundingBox();
        const badgeBox = await a2Clips.nth(i).locator(".a2-track-badge").boundingBox();
        assert.ok(clipBox && badgeBox, `Expected non-null bounding boxes for A2 clip[${i}] and its track badge`);
        assert.ok(
          badgeBox.x >= clipBox.x - 1 && badgeBox.x + badgeBox.width <= clipBox.x + clipBox.width + 1,
          `A2 badge[${i}] overflows clip bounds: badge=[${badgeBox.x.toFixed(1)}, ${(badgeBox.x + badgeBox.width).toFixed(1)}] clip=[${clipBox.x.toFixed(1)}, ${(clipBox.x + clipBox.width).toFixed(1)}]`
        );
      }
      await a2Clips.first().click({ button: "right" });
      const a2Ctx = page.locator('[data-testid="timeline-context-menu"]');
      await a2Ctx.waitFor({ state: "visible", timeout: 5_000 });
      const a2CtxText = await a2Ctx.textContent();
      assert.ok(a2CtxText?.includes("Remove") || a2CtxText?.includes("Delete"), `Expected Delete/Remove in A2 context menu, got: ${a2CtxText}`);
      await page.keyboard.press("Escape");
      await a2Ctx.waitFor({ state: "hidden", timeout: 5_000 });
      console.log(`✓ A2 soundtrack badge containment (${a2Count} clip${a2Count === 1 ? "" : "s"}) & right-click context menu verified`);

      // Verify '< Projects' back button returns smoothly to the Projects Gallery (named project has no untitled modal)
      await page.locator('[data-testid="topbar-projects-btn"]').click();
      await page.locator('[data-testid="project-gallery"]').waitFor({ state: "visible", timeout: 5_000 });
      console.log("✓ TopBar '< Projects' navigation back to Projects Gallery verified");

      // Gallery Search empty state + Clear search restore
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="project-gallery-card"]').length >= 1,
        undefined,
        { timeout: 10_000 }
      );
      const countBeforeGalleryTest = await galleryCards.count();
      const searchInput = page.locator('[data-testid="project-gallery-search"]');
      await searchInput.fill("__no_match_openvideo_e2e__");
      const emptySearchState = page.locator(".pg-empty");
      await emptySearchState.waitFor({ state: "visible", timeout: 5_000 });
      const emptyText = (await emptySearchState.textContent()) || "";
      assert.ok(emptyText.includes("No projects match"), `Expected 'No projects match' empty state, got: ${emptyText}`);
      await emptySearchState.getByRole("button", { name: "Clear search" }).click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest,
        { timeout: 5_000 }
      );
      console.log("✓ Gallery search empty state ('No projects match') & Clear search restore verified");

      // Gallery Card Duplicate -> Inline Rename -> Delete cleanup
      const dupTitle = `E2E Dup Renamed ${Date.now()}`;
      const deleteDialog = page.locator('[data-testid="pg-delete-dialog"]');
      const seededCardInGallery = page
        .locator(`[data-testid="project-gallery-card"][data-project-name="${seedName}"]`)
        .first();
      await seededCardInGallery.waitFor({ state: "visible", timeout: 5_000 });
      await seededCardInGallery.locator(".pg-card-more-btn").click();
      await seededCardInGallery.getByRole("menuitem", { name: "Duplicate" }).click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest + 1,
        { timeout: 10_000 }
      );
      const dupCard = page
        .locator(`[data-testid="project-gallery-card"][data-project-name="${seedName} Copy"]`)
        .first();
      await dupCard.waitFor({ state: "visible", timeout: 5_000 });
      await dupCard.locator(".pg-card-more-btn").click();
      await dupCard.getByRole("menuitem", { name: "Rename" }).click();
      const inlineRenameInput = dupCard.locator(".pg-rename-input");
      await inlineRenameInput.waitFor({ state: "visible", timeout: 5_000 });
      await inlineRenameInput.fill(dupTitle);
      await inlineRenameInput.press("Enter");
      const dupRenamedCard = page
        .locator(`[data-testid="project-gallery-card"][data-project-name="${dupTitle}"]`)
        .first();
      await dupRenamedCard.waitFor({ state: "visible", timeout: 5_000 });
      await dupRenamedCard.locator(".pg-card-more-btn").click();
      await dupRenamedCard.getByRole("menuitem", { name: "Delete" }).click();
      await deleteDialog.waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="pg-delete-confirm-btn"]').click();
      await deleteDialog.waitFor({ state: "hidden", timeout: 10_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest,
        { timeout: 10_000 }
      );
      console.log("✓ Gallery Card Duplicate -> Inline Rename -> Delete flow verified");

      // Untouched blank project is auto-discarded when returning to Gallery without adding anything
      await page.locator('[data-testid="gallery-new-project-tile"]').click();
      await page.waitForSelector('[data-testid="transport-vu-meter"]', { timeout: 15_000 });
      await page.locator('[data-testid="topbar-projects-btn"]').click();
      await page.locator('[data-testid="project-gallery"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest,
        { timeout: 10_000 }
      );
      console.log("✓ Untouched empty project auto-discarded on '< Projects' verified");

      // Non-empty untitled project -> UntitledExitModal validation (empty/default disabled, Cancel, Rename & Exit) -> Delete dialog (Cancel then Confirm)
      const renamedProjectTitle = `E2E Renamed ${Date.now()}`;
      await page.locator('[data-testid="gallery-new-project-tile"]').click();
      await page.waitForSelector('[data-testid="transport-vu-meter"]', { timeout: 15_000 });
      await page.keyboard.press("t");
      await waitForUndoEnabled(page, 5_000);
      await page.locator('[data-testid="topbar-projects-btn"]').click();
      const untitledExitDialog = page.locator('[data-testid="untitled-exit-dialog"]');
      await untitledExitDialog.waitFor({ state: "visible", timeout: 5_000 });

      const renameInput = page.locator('[data-testid="untitled-exit-name-input"]');
      const renameSubmitBtn = page.locator('[data-testid="untitled-exit-rename-btn"]');
      await renameInput.fill("");
      assert.equal(await renameSubmitBtn.isDisabled(), true, "Rename & Exit must stay disabled when name is empty");
      await renameInput.fill("Untitled");
      assert.equal(await renameSubmitBtn.isDisabled(), true, "Rename & Exit must stay disabled for generic 'Untitled'");

      await page.locator('[data-testid="untitled-exit-cancel-btn"]').click();
      await untitledExitDialog.waitFor({ state: "hidden", timeout: 5_000 });

      await page.locator('[data-testid="topbar-projects-btn"]').click();
      await untitledExitDialog.waitFor({ state: "visible", timeout: 5_000 });
      await renameInput.fill(renamedProjectTitle);
      assert.equal(await renameSubmitBtn.isDisabled(), false, "Rename & Exit must enable for custom project name");
      await renameSubmitBtn.click();
      await page.locator('[data-testid="project-gallery"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest + 1,
        { timeout: 10_000 }
      );

      const renamedCard = page
        .locator(`[data-testid="project-gallery-card"][data-project-name="${renamedProjectTitle}"]`)
        .first();
      await renamedCard.waitFor({ state: "visible", timeout: 5_000 });
      await renamedCard.locator(".pg-poster-img").waitFor({ state: "visible", timeout: 10_000 });

      // First attempt: open menu -> Delete -> verify role="alertdialog" -> Cancel keeps card intact
      await renamedCard.locator(".pg-card-more-btn").click();
      await renamedCard.getByRole("menuitem", { name: "Delete" }).click();
      await deleteDialog.waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(
        await deleteDialog.getAttribute("role"),
        "alertdialog",
        "Expected delete confirmation dialog to have role='alertdialog'"
      );
      await deleteDialog.getByRole("button", { name: "Cancel" }).click();
      await deleteDialog.waitFor({ state: "hidden", timeout: 5_000 });
      assert.equal(
        await galleryCards.count(),
        countBeforeGalleryTest + 1,
        "Expected Cancel to keep renamed project card intact"
      );

      // Second attempt: reopen menu -> Delete -> Confirm permanently deletes renamed project
      await renamedCard.locator(".pg-card-more-btn").click();
      await renamedCard.getByRole("menuitem", { name: "Delete" }).click();
      await deleteDialog.waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="pg-delete-confirm-btn"]').click();
      await deleteDialog.waitFor({ state: "hidden", timeout: 10_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest,
        { timeout: 10_000 }
      );
      console.log("✓ UntitledExitModal (disabled guard + Cancel + Rename & Exit) & Delete dialog (Cancel -> Confirm) verified");

      // Also verify 'Leave as Untitled' path persists with poster and deletes cleanly
      await page.locator('[data-testid="gallery-new-project-tile"]').click();
      await page.waitForSelector('[data-testid="transport-vu-meter"]', { timeout: 15_000 });
      await page.keyboard.press("t");
      await waitForUndoEnabled(page, 5_000);
      await page.locator('[data-testid="topbar-projects-btn"]').click();
      await untitledExitDialog.waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="untitled-exit-keep-btn"]').click();
      await page.locator('[data-testid="project-gallery"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest + 1,
        { timeout: 10_000 }
      );
      const untitledCard = page
        .locator('[data-testid="project-gallery-card"].is-recent-active[data-project-name="Untitled Cut"]')
        .first();
      await untitledCard.waitFor({ state: "visible", timeout: 5_000 });
      await untitledCard.locator(".pg-card-more-btn").click();
      await untitledCard.getByRole("menuitem", { name: "Delete" }).click();
      await deleteDialog.waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="pg-delete-confirm-btn"]').click();
      await deleteDialog.waitFor({ state: "hidden", timeout: 10_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="project-gallery-card"]').length === expected,
        countBeforeGalleryTest,
        { timeout: 10_000 }
      );
      console.log("✓ UntitledExitModal 'Leave as Untitled' persistence & cleanup verified");

      assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join("; ")}`);
      assert.equal(failedRequests.length, 0, `Unexpected HTTP >= 400 responses: ${failedRequests.join("; ")}`);
      assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
      console.log("✓ 0 console errors, 0 uncaught page errors & 0 HTTP >= 400 responses");
      console.log("\nALL E2E CHECKS PASSED!");
    } finally {
      await browser.close();
    }
  } finally {
    for (const dir of createdProjectDirs) {
      await deleteProjectQuietly(apiBase, dir);
    }
    if (cleanup) {
      await cleanup();
    }
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
