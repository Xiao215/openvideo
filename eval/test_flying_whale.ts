import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  applyInlineRangeEdit,
  commitDiffToProject,
  resolveAllHunks,
  type OpenAiConfig,
  type Project,
} from "../packages/shared/src/index.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "eval/output");
const PROJ_DIR = path.join(OUT_DIR, "flying_whale_demo.vproj");
const OUT_MP4 = path.join(OUT_DIR, "flying_whale_showcase.mp4");

const AI_CFG: OpenAiConfig = {
  baseUrl: "http://127.0.0.1:8787/v1",
  apiKey: "",
  model: "sonnet",
  visionModel: "haiku",
  timeoutMs: 120_000,
};

async function main() {
  console.log("\n🐋 CutGraph Wave 8 Wild-Request Test: Glowing Blue Whale Flying Across the Sky!\n");

  const baseProj = JSON.parse(
    fs.readFileSync(path.join(OUT_DIR, "kinetic_fx_showcase.vproj", "project.json"), "utf8")
  ) as Project;
  const baseTl = baseProj.branches[baseProj.active_branch]!;
  // Trim down to a crisp 7-second 2-clip sky/waterfront cut for fast visual verification
  const trimmedTl = {
    ...baseTl,
    overlays: [],
    video_clips: baseTl.video_clips.slice(0, 2).map((c, idx) => ({
      ...c,
      timeline_start: idx === 0 ? 0 : 3.2,
      duration: idx === 0 ? 3.2 : 3.4,
    })),
    audio_clips: baseTl.audio_clips.map((a) => ({ ...a, duration: 6.6 })),
  };
  const workProj: Project = {
    ...baseProj,
    name: "Flying Whale Custom Code Showcase",
    project_dir: PROJ_DIR,
    branches: { ...baseProj.branches, [baseProj.active_branch]: trimmedTl },
    pending_diff: null,
  };

  console.log("▶ Prompting live Claude sonnet to author custom_canvas render_code for a flying whale...");
  const prompt = `Keep the 2 video clips as they are (0..6.6s) and add a full-frame "custom_canvas" overlay from 0.2s to 6.2s (duration: 6.0s, text: "Flying Whale", accent_color: "#38bdf8") with rich deterministic Canvas2D animation code in render_code:
Draw a majestic, highly detailed, glowing bioluminescent blue whale gracefully swimming/flying across the upper sky from left to right across progress p (0..1):
- Large sculpted humpback whale silhouette using smooth bezier curves (rounded head, sleek arched back, tapered undulating peduncle & sweeping horizontal tail flukes driven by Math.sin(t * 4.5), long flowing pectoral flipper, subtle ventral belly grooves, glowing cyan eye & luminous constellation dots along its back)
- Soft cyan/indigo radial bioluminescent halo around the whale
- Stream of 40 deterministic glowing water-mist droplets & tiny golden starlight sparkles drifting behind its tail and fins
- Smooth alpha fade-in over first 0.6s and fade-out over last 0.6s.
Scale everything cleanly using s = Math.min(w, h) / 1080 so it looks awesome at 1920x1080!`;

  const res = await applyInlineRangeEdit(
    AI_CFG,
    workProj,
    prompt,
    { start: 0, end: 6.6 },
    null,
    { skillId: "custom", autonomy: "copilot", forceExecute: true }
  );

  console.log(`  mode=${res.mode}`);
  console.log(`  reply=${res.reply}`);

  const committed = commitDiffToProject({
    ...workProj,
    pending_diff: resolveAllHunks(res.diff, "accepted"),
  });
  const tl = committed.branches[committed.active_branch]!;
  const customOv = tl.overlays.find((o) => o.kind === "custom_canvas" && o.render_code);
  if (!customOv || !customOv.render_code) {
    throw new Error(`Claude did not emit a custom_canvas overlay with render_code! Overlays: ${JSON.stringify(tl.overlays)}`);
  }
  console.log(`  ✅ Claude authored custom_canvas "${customOv.text}" (${customOv.render_code.length} chars of deterministic Canvas2D code)!`);

  // Save live project so it shows up in CutGraph Studio Project Switcher!
  fs.mkdirSync(PROJ_DIR, { recursive: true });
  fs.writeFileSync(path.join(PROJ_DIR, "project.json"), JSON.stringify(committed, null, 2));

  // Export MP4 through CutGraph's REAL POST /api/render endpoint (Rust video-cli + Chrome custom_canvas alpha MOV + FFmpeg composite!)
  console.log("\n▶ Exporting flying_whale_showcase.mp4 via CutGraph POST /api/render...");
  const renderRes = await fetch("http://127.0.0.1:4242/api/render", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectDir: PROJ_DIR,
      outPath: OUT_MP4,
      crf: 19,
    }),
  });
  const renderData = (await renderRes.json()) as { ok?: boolean; output?: string; error?: string };
  if (!renderRes.ok || !renderData.output) {
    throw new Error(`Render API failed: ${JSON.stringify(renderData)}`);
  }

  const sz = (fs.statSync(OUT_MP4).size / (1024 * 1024)).toFixed(2);
  console.log(`  ✅ Exported ${OUT_MP4} (${sz} MB)!`);

  // Extract 3 proof frames across the whale's flight path so we can visually inspect it!
  for (const sec of [1.8, 3.4, 4.8]) {
    const jpg = path.join(OUT_DIR, `verify_whale_${sec.toFixed(1)}s.jpg`);
    execFileSync(
      "ffmpeg",
      ["-y", "-ss", sec.toFixed(2), "-i", OUT_MP4, "-frames:v", "1", "-q:v", "2", jpg],
      { stdio: "pipe" }
    );
    console.log(`  📸 Extracted ${path.basename(jpg)}`);
  }
}

main().catch((err) => {
  console.error("❌ Flying whale test failed:", err);
  process.exit(1);
});
