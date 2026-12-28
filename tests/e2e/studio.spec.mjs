/**
 * Automated Playwright UI E2E regression suite for OpenVideo Studio.
 * Run via `pnpm test:e2e` (uses live http://localhost:1425/ or starts dev server if needed).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright-core";

const STUDIO_URL = process.env.OPENVIDEO_E2E_URL || "http://localhost:1425/";
const API_BASE = process.env.OPENVIDEO_API_URL || "http://127.0.0.1:4242";

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function run() {
  // 1. Verify modular API endpoints directly
  for (const ep of ["/api/health", "/api/settings", "/api/connectors"]) {
    const res = await fetch(`${API_BASE}${ep}`);
    assert.equal(res.status, 200, `Expected 200 from ${ep}, got ${res.status}`);
    const data = await res.json();
    assert.equal(typeof data, "object", `Expected JSON object from ${ep}`);
  }
  console.log("✓ API health, settings, and connectors routes returned 200 JSON");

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
    await page.waitForSelector('[data-testid="transport-vu-meter"]', { timeout: 15_000 });

    // Check live dBFS audio meter readout & Cover Frame PNG button
    const dbText = await page.locator('[data-testid="transport-vu-db"]').textContent();
    assert.ok(dbText && (dbText.includes("dB") || dbText.includes("−∞")), `Unexpected dB readout: ${dbText}`);
    await page.locator('[data-testid="grab-cover-frame-btn"]').waitFor({ state: "visible", timeout: 5_000 });
    console.log(`✓ Studio loaded cleanly with live dBFS meter (${dbText.trim()}) & Cover PNG button`);

    // Check Export modal: -14 LUFS mastering switch + Export .srt button
    const exportBtn = page.getByRole("button", { name: /export/i }).first();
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
      await batchBar.getByRole("button", { name: "Clear" }).click();
      await batchBar.waitFor({ state: "hidden", timeout: 5_000 });
      console.log(`✓ Timeline Shift+Click multi-clip selection verified (${clipCount} V1 clips)`);
    } else {
      console.log(`ℹ Skipped Shift+Click multi-select check (project has ${clipCount} V1 clip)`);
    }

    assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join("; ")}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")} | HTTP>=400: ${failedRequests.join("; ")}`);
    console.log("✓ 0 console errors & 0 uncaught page errors");
    console.log("\nALL E2E CHECKS PASSED!");
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
