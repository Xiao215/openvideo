import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  applyInlineRangeEdit,
  commitDiffToProject,
  resolveAllHunks,
  timelineDuration,
  type OpenAiConfig,
  type Project,
} from "../packages/shared/src/index.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_BIN = path.join(ROOT, "target/release/video-cli");
const OUT_DIR = path.join(ROOT, "eval/output");

const AI_CFG: OpenAiConfig = {
  baseUrl: "http://127.0.0.1:8787/v1",
  apiKey: "",
  model: "sonnet",
  visionModel: "haiku",
  timeoutMs: 120_000,
};

function loadProj(dir: string): Project {
  return JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8")) as Project;
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function extractFrame(mp4: string, sec: number, outJpg: string) {
  execFileSync(
    "ffmpeg",
    ["-y", "-ss", sec.toFixed(2), "-i", mp4, "-frames:v", "1", "-q:v", "2", outJpg],
    { stdio: "pipe" }
  );
}

async function main() {
  console.log("\n🎬 CutGraph Wave 6 Eval: Collaborative Director + Pure-Code Kinetic Animations & Shader FX\n");
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  const mixedProj = loadProj(path.join(OUT_DIR, "showcase_mixed.vproj"));
  const mixedBase = mixedProj.branches[mixedProj.active_branch]!;
  const fullRange = { start: 0, end: timelineDuration(mixedBase) };

  // ── TEST 1: Chinese open-ended prompt in Co-Pilot mode should clarify or propose in Chinese! ──
  console.log("▶ [Test 1] Chinese Co-Pilot prompt: '帮我做一个开场动画吧，然后叫xiao'");
  const resZh = await applyInlineRangeEdit(
    AI_CFG,
    mixedProj,
    "帮我做一个开场动画吧，然后叫xiao",
    fullRange,
    null,
    { skillId: "travel_vlog", autonomy: "copilot" }
  );
  console.log(`  mode=${resZh.mode}`);
  console.log(`  reply=${resZh.reply}`);
  if (resZh.clarify) {
    console.log("  clarify questions:", JSON.stringify(resZh.clarify, null, 2));
  }
  if (resZh.proposal) {
    console.log("  proposal:", JSON.stringify(resZh.proposal, null, 2));
  }
  const zhInteractive =
    (resZh.mode === "clarify" && (resZh.clarify?.length ?? 0) >= 1) ||
    (resZh.mode === "propose" && Boolean(resZh.proposal?.title));
  const zhLanguageOk = hasCjk(resZh.reply);
  checks.push({
    name: "Chinese Co-Pilot asks clarifying questions or proposes direction",
    ok: zhInteractive && zhLanguageOk,
    detail: `mode=${resZh.mode}, hasCjk=${zhLanguageOk}, questions=${resZh.clarify?.length ?? 0}, proposal=${resZh.proposal?.title ?? "none"}`,
  });

  // ── TEST 2: Explicit Creative Direction Proposal in Co-Pilot mode ──
  console.log("\n▶ [Test 2] Creative Direction Proposal prompt (autonomy: copilot)");
  const resProp = await applyInlineRangeEdit(
    AI_CFG,
    mixedProj,
    "Propose a complete visual, motion graphics, and effects direction for this video and ask for my approval before editing.",
    fullRange,
    null,
    { skillId: "travel_vlog", autonomy: "copilot" }
  );
  console.log(`  mode=${resProp.mode}`);
  console.log(`  reply=${resProp.reply}`);
  if (resProp.proposal) {
    console.log("  proposal:", JSON.stringify(resProp.proposal, null, 2));
  }
  const propOk =
    resProp.mode === "propose" &&
    Boolean(resProp.proposal?.title) &&
    (resProp.proposal?.animations?.length ?? 0) >= 2 &&
    Boolean(resProp.proposal?.execution_prompt) &&
    !hasCjk(resProp.reply);
  checks.push({
    name: "Co-Pilot produces structured English Creative Direction Proposal with approval gate",
    ok: propOk,
    detail: `mode=${resProp.mode}, english=${!hasCjk(resProp.reply)}, title=${resProp.proposal?.title ?? "none"}, animations=${resProp.proposal?.animations?.length ?? 0}`,
  });

  // ── TEST 3: Approved Execution (forceExecute: true) + Full Kinetic Animations & Shader FX Showcase ──
  console.log("\n▶ [Test 3] Executing full Kinetic Animations & Shader FX Showcase (forceExecute: true)...");
  const showcasePrompt = `Build an awesome 12-second kinetic motion-graphics & dynamic FX showcase using 4 clips with sound_fx: true enabled globally. Include ALL 5 new kinetic overlays and ALL 4 per-clip dynamic shader FX:
1. Clip 1 (0.0..3.0s): Toronto Night aerial video (v02, source_in: 2.0) — add a full-frame "kinetic_intro" overlay from 0.0 to 2.7s with text "XIAO · 启程" and subtext "TORONTO DAY TO NIGHT", accent "#38bdf8".
2. Clip 2 (3.0..6.2s): Daytime waterfront photo with zoom_punch: true and light_leak: true — bridge the cut from Clip 1 into Clip 2 with a "stinger_wipe" overlay from 2.65 to 3.45s with text "PART I" and accent "#f43f5e", PLUS add a "viewfinder" HUD overlay from 3.5 to 6.0s with text "24MM · F/1.8 · 4K" and accent "#38bdf8".
3. Clip 3 (6.2..8.8s): Eclipse sky video (v01, source_in: 3.0) with transition_in: "flash_white" (0.35s) — add a "chapter_bumper" overlay from 6.3 to 8.5s with text "CHAPTER 02" and subtext "DUSK TO SKYLINE", accent "#a855f7".
4. Clip 4 (8.8..12.0s): Toronto Night aerial video (v02, source_in: 10.0) with camera_shake: 0.65, rgb_glitch: 0.6, and transition_in: "circle_open" (0.4s) — add a "route_progress" overlay from 8.9 to 11.7s with text "HARBOURFRONT · ECLIPSE · SKYLINE" and accent "#10b981".
Trim A2 soundtrack cleanly to 12.0s with smooth fade-in and fade-out.`;

  const resExec = await applyInlineRangeEdit(
    AI_CFG,
    mixedProj,
    showcasePrompt,
    fullRange,
    null,
    { skillId: "custom", autonomy: "copilot", forceExecute: true }
  );
  console.log(`  mode=${resExec.mode}, reply=${resExec.reply}`);
  if (resExec.mode !== "edit" || !resExec.diff) {
    throw new Error(`Expected edit mode with diff when forceExecute=true, got mode=${resExec.mode}`);
  }

  const committed = commitDiffToProject({
    ...mixedProj,
    pending_diff: resolveAllHunks(resExec.diff, "accepted"),
  });
  const tl = committed.branches[committed.active_branch]!;

  const overlayKinds = new Set(tl.overlays.map((o) => o.kind));
  const hasKineticIntro = overlayKinds.has("kinetic_intro");
  const hasStingerWipe = overlayKinds.has("stinger_wipe");
  const hasChapterBumper = overlayKinds.has("chapter_bumper");
  const hasRouteProgress = overlayKinds.has("route_progress");
  const hasViewfinder = overlayKinds.has("viewfinder");

  const hasZoomPunch = tl.video_clips.some((c) => Boolean(c.zoom_punch));
  const hasLightLeak = tl.video_clips.some((c) => Boolean(c.light_leak));
  const hasCameraShake = tl.video_clips.some((c) => (c.camera_shake ?? 0) > 0.1);
  const hasRgbGlitch = tl.video_clips.some((c) => (c.rgb_glitch ?? 0) > 0.1);
  const hasSoundFx = Boolean(tl.sound_fx);
  const hasCjkOverlay = tl.overlays.some((o) => hasCjk(o.text) || hasCjk(o.subtext ?? ""));

  checks.push({
    name: "All 5 Kinetic Overlay Kinds Generated by Live Claude",
    ok: hasKineticIntro && hasStingerWipe && hasChapterBumper && hasRouteProgress && hasViewfinder,
    detail: `kinds=[${[...overlayKinds].join(", ")}], hasCjkOverlay=${hasCjkOverlay}`,
  });
  checks.push({
    name: "All 4 Per-Clip Shader FX + DSP SFX Generated by Live Claude",
    ok: hasZoomPunch && hasLightLeak && hasCameraShake && hasRgbGlitch && hasSoundFx,
    detail: `zoom_punch=${hasZoomPunch}, light_leak=${hasLightLeak}, camera_shake=${hasCameraShake}, rgb_glitch=${hasRgbGlitch}, sound_fx=${hasSoundFx}`,
  });

  // Save project for UI Project Switcher & render real MP4!
  const projDir = path.join(OUT_DIR, "kinetic_fx_showcase.vproj");
  fs.mkdirSync(projDir, { recursive: true });
  const savedProj: Project = {
    ...committed,
    name: "Kinetic FX & Animations Showcase",
    project_dir: projDir,
    pending_diff: null,
  };
  fs.writeFileSync(path.join(projDir, "project.json"), JSON.stringify(savedProj, null, 2));

  console.log("\n▶ Linting kinetic_fx_showcase.vproj with Rust video-cli...");
  const lintRaw = execFileSync(CLI_BIN, ["lint", "--project", projDir], { encoding: "utf8" });
  const lint = JSON.parse(lintRaw.slice(lintRaw.indexOf("{")));
  console.log(`  Lint Score: ${lint.score}/100 (${lint.issues?.length ?? 0} issues)`);
  if (lint.issues?.length) {
    console.log("  Lint Issues:", JSON.stringify(lint.issues, null, 2));
  }

  console.log("\n▶ Rendering kinetic_fx_showcase.mp4 with Rust video-cli (parallel Rayon kinetic PNGs + FFmpeg shaders + DSP SFX)...");
  const outMp4 = path.join(OUT_DIR, "kinetic_fx_showcase.mp4");
  const renderRaw = execFileSync(
    CLI_BIN,
    ["render", "--project", projDir, "--out", outMp4, "--crf", "19"],
    { encoding: "utf8", maxBuffer: 25 * 1024 * 1024 }
  );
  const rendered = JSON.parse(renderRaw.slice(renderRaw.indexOf("{")));
  const probe = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "compact", outMp4],
    { encoding: "utf8" }
  ).trim();
  console.log(`  Rendered: ${outMp4} (${rendered.duration_sec?.toFixed?.(2) ?? "?"}s)`);
  console.log(`  ffprobe:\n    ${probe.replace(/\n/g, "\n    ")}`);

  checks.push({
    name: "Rust video-cli Renders Kinetic FX Showcase MP4 Cleanly",
    ok: fs.existsSync(outMp4) && fs.statSync(outMp4).size > 200_000 && probe.includes("codec_type=video") && probe.includes("codec_type=audio"),
    detail: `size=${fs.statSync(outMp4).size} bytes, lint=${lint.score}/100`,
  });

  // Extract 5 proof frames right at the peak moment of each kinetic animation!
  const findPeakTime = (kind: string, fallback: number): number => {
    const ov = tl.overlays.find((o) => o.kind === kind);
    if (!ov) return fallback;
    return Math.max(0.1, ov.timeline_start + ov.duration * 0.45);
  };

  const frames = [
    { file: "verify_kinetic_intro_cjk.jpg", sec: findPeakTime("kinetic_intro", 1.3), label: "Kinetic Intro (XIAO · 启程)" },
    { file: "verify_stinger_wipe.jpg", sec: findPeakTime("stinger_wipe", 3.05), label: "Stinger Wipe (PART I)" },
    { file: "verify_viewfinder_leak.jpg", sec: findPeakTime("viewfinder", 4.7), label: "Viewfinder HUD + Light Leak" },
    { file: "verify_chapter_bumper.jpg", sec: findPeakTime("chapter_bumper", 7.4), label: "Chapter Bumper (CHAPTER 02)" },
    { file: "verify_route_glitch.jpg", sec: findPeakTime("route_progress", 10.2), label: "Route Progress + RGB Glitch & Shake" },
  ];

  console.log("\n▶ Extracting 5 visual proof frames from kinetic_fx_showcase.mp4...");
  for (const f of frames) {
    const outJpg = path.join(OUT_DIR, f.file);
    extractFrame(outMp4, f.sec, outJpg);
    console.log(`  ✓ ${f.file} @ ${f.sec.toFixed(2)}s (${f.label})`);
  }

  const report = {
    timestamp: new Date().toISOString(),
    passed: checks.filter((c) => c.ok).length,
    total: checks.length,
    checks,
    zhResponse: resZh,
    proposalResponse: resProp,
    lintScore: lint.score,
    lintIssues: lint.issues,
    overlays: tl.overlays,
    clips: tl.video_clips.map((c) => ({
      id: c.id,
      asset_id: c.asset_id,
      timeline_start: c.timeline_start,
      duration: c.duration,
      transition_in: c.transition_in,
      zoom_punch: c.zoom_punch,
      light_leak: c.light_leak,
      camera_shake: c.camera_shake,
      rgb_glitch: c.rgb_glitch,
    })),
    frames,
  };
  fs.writeFileSync(path.join(OUT_DIR, "kinetic_dialogue_report.json"), JSON.stringify(report, null, 2));

  console.log(`\n📊 Wave 6 Summary: ${report.passed}/${report.total} checks passed`);
  for (const c of checks) {
    console.log(`  ${c.ok ? "✅" : "❌"} ${c.name}: ${c.detail}`);
  }
  if (report.passed < report.total) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("❌ Eval failed:", err);
  process.exit(1);
});
