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

async function ensureStudioRunning() {
  const apiUp = await isReachable(`${API_BASE}/api/health`);
  const webUp = await isReachable(STUDIO_URL);
  if (apiUp && webUp) return null;

  console.log("ℹ Studio dev server not running — auto-spawning ephemeral dev:full server for E2E…");
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "apps/desktop/scripts/dev-full.mjs")], {
    cwd: path.join(REPO_ROOT, "apps/desktop"),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: { ...process.env },
  });
  let stderrTail = "";
  child.stderr?.on("data", (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-1200);
  });

  const readyApi = await waitForUrl(`${API_BASE}/api/health`, 25_000);
  const readyWeb = await waitForUrl(STUDIO_URL, 25_000);
  if (!readyApi || !readyWeb) {
    await stopChildServer(child);
    throw new Error(
      `Auto-spawned Studio server did not become ready (api=${readyApi}, web=${readyWeb}). stderr:\n${stderrTail}`
    );
  }
  return child;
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

async function run() {
  const spawnedServer = await ensureStudioRunning();

  try {
    // 1. Verify modular API endpoints, Tauri CORS headers, and security guards directly
    for (const ep of ["/api/health", "/api/settings", "/api/connectors"]) {
      const res = await fetch(`${API_BASE}${ep}`, {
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
    const mediaBlocked = await fetch(`${API_BASE}/api/media?path=/etc/passwd`);
    assert.equal(mediaBlocked.status, 403, `Expected 403 for /api/media?path=/etc/passwd, got ${mediaBlocked.status}`);
    const thumbBlocked = await fetch(`${API_BASE}/api/thumb-base64?path=/etc/passwd`);
    assert.equal(thumbBlocked.status, 403, `Expected 403 for /api/thumb-base64?path=/etc/passwd, got ${thumbBlocked.status}`);
    const ssrfBlocked = await fetch(`${API_BASE}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data/", method: "GET" }),
    });
    assert.equal(ssrfBlocked.status, 403, `Expected 403 for metadata SSRF, got ${ssrfBlocked.status}`);
    const selfSsrfBlocked = await fetch(`${API_BASE}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: `${API_BASE}/api/health`, method: "GET" }),
    });
    assert.equal(selfSsrfBlocked.status, 403, `Expected 403 for loopback devServer SSRF, got ${selfSsrfBlocked.status}`);
    const ipv6MetaBlocked = await fetch(`${API_BASE}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://[::ffff:169.254.169.254]/v1/models", method: "GET" }),
    });
    assert.equal(ipv6MetaBlocked.status, 403, `Expected 403 for IPv4-mapped IPv6 metadata SSRF, got ${ipv6MetaBlocked.status}`);
    const ipv6SelfBlocked = await fetch(`${API_BASE}/api/ai/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://[::ffff:127.0.0.1]:4242/v1/models", method: "GET" }),
    });
    assert.equal(ipv6SelfBlocked.status, 403, `Expected 403 for IPv4-mapped IPv6 loopback SSRF, got ${ipv6SelfBlocked.status}`);
    console.log("✓ API routes, Tauri CORS, path-traversal 403, and IPv4/IPv6 SSRF 403 guards verified");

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
        if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
      });
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });

      await page.goto(STUDIO_URL, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForSelector('[data-testid="project-gallery"]', { timeout: 15_000 });
      await page.waitForSelector('[data-testid="gallery-new-project-tile"]', { timeout: 5_000 });

      const galleryCards = page.locator('[data-testid="project-gallery-card"]');
      const cardCount = await galleryCards.count();
      if (cardCount > 0) {
        // Prefer the first project card that already has clips so multi-clip E2E checks run too
        const cardWithClips = galleryCards.filter({ hasText: "clips" }).first();
        if (await cardWithClips.count()) {
          await cardWithClips.click();
        } else {
          await galleryCards.first().click();
        }
      } else {
        // Clean CI runner with zero existing projects: create a blank project straight from the Gallery
        await page.locator('[data-testid="gallery-new-project-tile"]').click();
      }
      await page.waitForSelector('[data-testid="transport-vu-meter"]', { timeout: 15_000 });
      await page.locator('[data-testid="topbar-projects-btn"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('[data-testid="topbar-project-title"]').waitFor({ state: "visible", timeout: 5_000 });
      console.log(`✓ Projects Gallery start screen loaded (${cardCount} existing project${cardCount === 1 ? "" : "s"}) and navigated cleanly into Editor`);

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
      const checkCanvasAspect = async (label) => {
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
      console.log(`✓ Studio loaded cleanly with 1:1 true canvas aspect ratio, non-overlapping transport, Export label, dBFS (${dbText.trim()}) & Cover PNG`);

      // Check Export modal: -14 LUFS mastering switch + Export .srt button
      // On a clean CI runner with an empty project, press T to add a title overlay so Export is enabled
      const exportBtn = page.locator('[data-testid="export-mp4-btn"]');
      if (await exportBtn.isDisabled()) {
        await page.keyboard.press("t");
        await page.waitForFunction(
          () => {
            const el = document.querySelector('[data-testid="export-mp4-btn"]');
            return Boolean(el && !el.hasAttribute("disabled"));
          },
          undefined,
          { timeout: 10_000 }
        );
      }
      await exportBtn.click();
      const loudnormToggle = page.locator('[data-testid="export-loudnorm-toggle"]');
      await loudnormToggle.waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await loudnormToggle.getAttribute("aria-checked"), "true");
      await page.locator('[data-testid="export-srt-btn"]').waitFor({ state: "visible", timeout: 5_000 });
      await page.keyboard.press("Escape");
      await page.locator('[data-testid="export-loudnorm-toggle"]').waitFor({ state: "hidden", timeout: 5_000 }).catch(async () => {
        await page.getByRole("button", { name: "Close modal" }).click();
      });
      console.log("✓ Export Modal Broadcast Loudness (-14 LUFS) switch & Export .srt button verified");

      // Check Settings → Director & Rules → Auto-Index Uploads + Channel Brand Kit
      const settingsBtn = page.locator('[title*="Settings"], [aria-label*="Settings"]').first();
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
      await page.getByRole("button", { name: "Cancel" }).click();
      console.log("✓ Settings Auto-Index Uploads & Channel Brand Kit verified");

      // Check Keyboard Shortcuts modal (?) + Ripple Edit toggle + J/K/L shuttle badge
      await page.keyboard.press("?");
      const shortcutsModal = page.locator('[data-testid="shortcuts-modal"]');
      await shortcutsModal.waitFor({ state: "visible", timeout: 5_000 });
      const shortcutsText = await shortcutsModal.textContent();
      assert.ok(shortcutsText?.includes("Shuttle"), "Expected J/K/L shuttle shortcut in Shortcuts modal");
      const gotItBox = await shortcutsModal.getByRole("button", { name: "Got it" }).boundingBox();
      assert.ok(gotItBox && gotItBox.y + gotItBox.height <= 900, "Expected 'Got it' button inside viewport without clipping");
      await page.keyboard.press("Escape");
      await shortcutsModal.waitFor({ state: "hidden", timeout: 5_000 });

      const rippleBtn = page.locator('[data-testid="timeline-ripple-btn"]');
      if (await rippleBtn.isVisible()) {
        const before = await rippleBtn.getAttribute("aria-pressed");
        await rippleBtn.click();
        assert.notEqual(await rippleBtn.getAttribute("aria-pressed"), before, "Ripple toggle should flip aria-pressed");
        await rippleBtn.click();
      }

      // Check J/K/L variable-speed shuttle playback indicator (L -> 1x, L -> 2x, K -> pause)
      await page.keyboard.press("l");
      await page.keyboard.press("l");
      const shuttleBadge = page.locator('[data-testid="shuttle-rate-badge"]');
      await shuttleBadge.waitFor({ state: "visible", timeout: 5_000 });
      assert.ok((await shuttleBadge.textContent())?.includes("2×"), "Expected 2× shuttle badge on double L");
      await page.keyboard.press("k");
      await shuttleBadge.waitFor({ state: "hidden", timeout: 5_000 });
      console.log("✓ Shortcuts modal (?), Ripple toggle, and J/K/L shuttle (2×) verified");

      // Check Timeline Shift+Click multi-clip selection & Batch Clip Bar (when >= 2 clips exist)
      const v1Clips = page.locator(".clip-block.v1-filmstrip");
      const clipCount = await v1Clips.count();
      if (clipCount >= 2) {
        await v1Clips.nth(0).click();
        await v1Clips.nth(1).click({ modifiers: ["Shift"] });
        const batchBar = page.locator('[data-testid="batch-clip-inspector-bar"]');
        await batchBar.waitFor({ state: "visible", timeout: 5_000 });
        const barText = await batchBar.textContent();
        assert.ok(barText?.includes("2 clips selected"), `Unexpected batch bar text: ${barText}`);
        await page.keyboard.press("Escape");
        await batchBar.waitFor({ state: "hidden", timeout: 5_000 });
        console.log(`✓ Timeline Shift+Click multi-clip selection + Escape clear verified (${clipCount} V1 clips)`);
      } else {
        console.log(`ℹ Skipped Shift+Click multi-select check (project has ${clipCount} V1 clip)`);
      }

      // Verify A2 soundtrack badges never overflow their parent clip bounds
      const a2Clips = page.locator(".a2-waveform-clip");
      const a2Count = await a2Clips.count();
      for (let i = 0; i < a2Count; i++) {
        const clipBox = await a2Clips.nth(i).boundingBox();
        const badgeBox = await a2Clips.nth(i).locator(".a2-track-badge").boundingBox();
        if (clipBox && badgeBox) {
          assert.ok(
            badgeBox.x >= clipBox.x - 1 && badgeBox.x + badgeBox.width <= clipBox.x + clipBox.width + 1,
            `A2 badge[${i}] overflows clip bounds: badge=[${badgeBox.x.toFixed(1)}, ${(badgeBox.x + badgeBox.width).toFixed(1)}] clip=[${clipBox.x.toFixed(1)}, ${(clipBox.x + clipBox.width).toFixed(1)}]`
          );
        }
      }
      if (a2Count > 0) {
        console.log(`✓ A2 soundtrack badge containment verified (${a2Count} clip${a2Count === 1 ? "" : "s"})`);
        // Verify right-clicking the A2 soundtrack bar opens the context menu cleanly (including over volume handle)
        await a2Clips.first().click({ button: "right" });
        const a2Ctx = page.locator('[data-testid="timeline-context-menu"]');
        await a2Ctx.waitFor({ state: "visible", timeout: 5_000 });
        const a2CtxText = await a2Ctx.textContent();
        assert.ok(a2CtxText?.includes("Remove") || a2CtxText?.includes("Delete"), `Expected Delete/Remove in A2 context menu, got: ${a2CtxText}`);
        await page.keyboard.press("Escape");
        await a2Ctx.waitFor({ state: "hidden", timeout: 5_000 });
        console.log("✓ A2 soundtrack right-click context menu verified");
      }

      if (clipCount >= 1) {
        await v1Clips.first().click({ button: "right" });
        const v1Ctx = page.locator('[data-testid="timeline-context-menu"]');
        await v1Ctx.waitFor({ state: "visible", timeout: 5_000 });
        const v1CtxText = await v1Ctx.textContent();
        assert.ok(v1CtxText?.includes("Delete Clip"), `Expected Delete Clip in V1 context menu, got: ${v1CtxText}`);
        await page.keyboard.press("Escape");
        await v1Ctx.waitFor({ state: "hidden", timeout: 5_000 });
        console.log("✓ V1 clip right-click context menu verified");
      }

      // Verify '< Projects' back button returns smoothly to the Projects Gallery
      await page.locator('[data-testid="topbar-projects-btn"]').click();
      await page.locator('[data-testid="project-gallery"]').waitFor({ state: "visible", timeout: 5_000 });
      console.log("✓ TopBar '< Projects' navigation back to Projects Gallery verified");

      assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join("; ")}`);
      assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")} | HTTP>=400: ${failedRequests.join("; ")}`);
      console.log("✓ 0 console errors & 0 uncaught page errors");
      console.log("\nALL E2E CHECKS PASSED!");
    } finally {
      await browser.close();
    }
  } finally {
    if (spawnedServer) {
      await stopChildServer(spawnedServer);
    }
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
