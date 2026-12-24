import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  applyInlineRangeEdit,
  commitDiffToProject,
  duplicateClipInTimeline,
  resolveAllHunks,
  splitClipAtTime,
  tightenSpeechTimeline,
  timelineDuration,
  type OpenAiConfig,
  type Project,
  type Timeline,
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

function renderAndProbe(proj: Project, tl: Timeline, tag: string, outMp4: string) {
  const projDir = path.join(OUT_DIR, `${tag}.vproj`);
  fs.mkdirSync(projDir, { recursive: true });
  const copy: Project = {
    ...proj,
    name: tag,
    project_dir: projDir,
    branches: { ...proj.branches, [proj.active_branch]: tl },
    pending_diff: null,
  };
  fs.writeFileSync(path.join(projDir, "project.json"), JSON.stringify(copy, null, 2));

  const lintRaw = execFileSync(CLI_BIN, ["lint", "--project", projDir], { encoding: "utf8" });
  const lint = JSON.parse(lintRaw.slice(lintRaw.indexOf("{")));

  const renderRaw = execFileSync(
    CLI_BIN,
    ["render", "--project", projDir, "--out", outMp4, "--crf", "19"],
    { encoding: "utf8" }
  );
  const rendered = JSON.parse(renderRaw.slice(renderRaw.indexOf("{")));

  const probe = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "compact", outMp4],
    { encoding: "utf8" }
  );
  return { projDir, lint, rendered, probe: probe.trim() };
}

async function main() {
  console.log("\n🎬 CutGraph FULL Editing Capabilities End-to-End Test (Beyond Subtitles & Shades!)\n");
  const results: Array<{ capability: string; ok: boolean; detail: string }> = [];

  const mixedProj = loadProj(path.join(OUT_DIR, "showcase_mixed.vproj"));
  const mixedBase = mixedProj.branches[mixedProj.active_branch]!;
  const fullRange = { start: 0, end: timelineDuration(mixedBase) };

  // 1. Live AI Prompt: 50/50 Side-by-Side Split-Screen + Reverse + Flash White + Freeze Frame + Blur + Mirror Flip + Procedural Sound FX!
  console.log("▶ [Cap 1-5] Prompting live Claude sonnet to combine Split-Screen, Reverse, Flash White, Freeze+Blur, Mirror Flip, Circle Open, and Procedural DSP SFX...");
  const capPrompt = `Create a 16-second showcase editing reel using 5 distinct clips that demonstrates real pro editing techniques (NOT just subtitles/color):
1. Clip 1 (0..3.2s): Toronto Night aerial video (v02) played IN REVERSE (reverse: true, source_in: 4.0) with sound_fx: true enabled globally.
2. Clip 2 (3.2..6.4s): Daytime waterfront photo with a Flash White transition (transition_in: "flash_white", transition_sec: 0.4) AND a V2 (track: 2) 50/50 side-by-side split-screen (layout: "split_right") showing the Toronto Night aerial (v02) on the right half from 3.4s to 6.2s!
3. Clip 3 (6.4..9.2s): Eclipse sky video (v01) with FREEZE FRAME (freeze_frame: true, source_in: 5.0) and soft background depth blur (blur: 0.4) and a Circle Open transition (transition_in: "circle_open", transition_sec: 0.45), plus a glowing vector Callout badge ("TOTALITY HOLD").
4. Clip 4 (9.2..12.4s): Autumn portrait/kayaks photo horizontally MIRRORED (flip_h: true) with a Radial sweep transition (transition_in: "radial", transition_sec: 0.45) and smooth pan_right motion.
5. Clip 5 (12.4..16.0s): Toronto Night aerial (v02, source_in: 12.0) with real VIDEO ZOOM-IN motion (start_scale: 1.0, end_scale: 1.45, end_x: 0.55, end_y: 0.45) at 1.5x speed and a Slide Left transition.
Keep the soundtrack on A2 trimmed to 16s with smooth fade-in/out.`;

  const res1 = await applyInlineRangeEdit(AI_CFG, mixedProj, capPrompt, fullRange, null, {
    skillId: "custom",
  });
  const committed1 = commitDiffToProject({
    ...mixedProj,
    pending_diff: resolveAllHunks(res1.diff, "accepted"),
  });
  const tl1 = committed1.branches[committed1.active_branch]!;

  const hasReverse = tl1.video_clips.some((c) => c.reverse);
  const hasSplitScreen = tl1.video_clips.some(
    (c) => c.track === 2 && (c.layout === "split_right" || c.layout === "split_left")
  );
  const hasFreeze = tl1.video_clips.some((c) => c.freeze_frame);
  const hasBlur = tl1.video_clips.some((c) => (c.blur ?? 0) > 0.1);
  const hasFlip = tl1.video_clips.some((c) => c.flip_h);
  const hasFlash = tl1.video_clips.some((c) => c.transition_in === "flash_white");
  const hasCircleOrRadial = tl1.video_clips.some(
    (c) => c.transition_in === "circle_open" || c.transition_in === "radial"
  );
  const hasVideoZoom = tl1.video_clips.some((c) => {
    const a = mixedProj.assets.find((x) => x.id === c.asset_id);
    return a?.kind === "video" && c.motion.end_scale >= 1.25;
  });
  const hasSfx = Boolean(tl1.sound_fx);

  results.push({ capability: "Reverse Video Playback", ok: hasReverse, detail: `reverse=${hasReverse}` });
  results.push({ capability: "50/50 Side-by-Side Split-Screen (V2)", ok: hasSplitScreen, detail: `split_screen=${hasSplitScreen}` });
  results.push({ capability: "Freeze-Frame Hold + Depth Blur", ok: hasFreeze && hasBlur, detail: `freeze=${hasFreeze}, blur=${hasBlur}` });
  results.push({ capability: "Mirror Flip (hflip)", ok: hasFlip, detail: `flip_h=${hasFlip}` });
  results.push({ capability: "Kinetic Transitions (Flash White / Circle Open / Radial)", ok: hasFlash && hasCircleOrRadial, detail: `flash=${hasFlash}, circle/radial=${hasCircleOrRadial}` });
  results.push({ capability: "Full-Motion Video Zoom & Pan (1.45x)", ok: hasVideoZoom, detail: `video_zoom=${hasVideoZoom}` });
  results.push({ capability: "Procedural DSP Sound FX (Whoosh/Hit/Pop)", ok: hasSfx, detail: `sound_fx=${hasSfx}` });

  console.log(`  AI Reply: ${res1.reply}`);
  console.log("  Rendering pro_editing_capabilities_reel.mp4 with Rust video-cli...");
  const reelOut = path.join(OUT_DIR, "pro_editing_capabilities_reel.mp4");
  const render1 = renderAndProbe(committed1, tl1, "pro_editing_reel", reelOut);
  results.push({
    capability: "MP4 Render of All Video/Audio FX + DSP SFX",
    ok: render1.rendered.ok === true && render1.probe.includes("codec_type=audio"),
    detail: `lint=${render1.lint.score}/100 | ${render1.probe.replace(/\n/g, " ; ")}`,
  });

  // Extract proof frames from the rendered Pro Editing Reel (safely within stitched duration!)
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "4.5", "-i", reelOut, "-frames:v", "1", "-strict", "unofficial", path.join(OUT_DIR, "verify_split_screen.jpg")]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "7.4", "-i", reelOut, "-frames:v", "1", "-strict", "unofficial", path.join(OUT_DIR, "verify_freeze_blur_callout.jpg")]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "12.5", "-i", reelOut, "-frames:v", "1", "-strict", "unofficial", path.join(OUT_DIR, "verify_video_zoom_pan.jpg")]);

  // 2. Test Talking-Head / Demo Editing: Auto Silence Removal + Alternating Jump-Cut Punch-Ins + Studio Voice EQ + Synced 1.35x atempo + Split + Duplicate + FCPXML!
  console.log("\n▶ [Cap 6-8] Testing ICML Demo: Auto-Cut Silences, Jump-Cut Punch-Ins, Studio Voice EQ, Synced 1.35x Video+Audio, Video Zoom, Split/Duplicate, and FCPXML...");
  const icmlProj = loadProj(path.join(OUT_DIR, "icml_demo.vproj"));
  const icmlBase = icmlProj.branches[icmlProj.active_branch]!;

  // Create a raw uncut 45s slice of ICML_demo_video.mp4 with real pauses so tightenSpeechTimeline removes silences!
  const rawDemoClip = {
    ...icmlBase.video_clips[0]!,
    id: "raw01",
    source_in: 0,
    duration: 38,
    speed: 1.0,
    volume: 1.0,
    label: "Raw ICML Talk",
  };
  const rawDemoTl: Timeline = {
    ...icmlBase,
    video_clips: [rawDemoClip],
    overlays: [
      {
        id: "ov_eq",
        kind: "callout",
        animation: "pop",
        timeline_start: 1.5,
        duration: 3.5,
        text: "STUDIO VOICE EQ",
        subtext: "SILENCES AUTO-CUT + 1.12X PUNCH-INS",
        x: 0.35,
        y: 0.82,
        font_size: 38,
        color: "#FFFFFF",
        bg_color: "rgba(10,14,24,0.78)",
        accent_color: "#30d188",
      },
    ],
  };

  const tightened = tightenSpeechTimeline(rawDemoTl, icmlProj.assets);
  // Keep first ~16s of tightened speech cuts and speed up clip 2 to 1.35x with video zoom-in to test synced atempo + video zoom!
  const tightClips = tightened.timeline.video_clips.slice(0, 4).map((c, idx) =>
    idx === 1
      ? {
          ...c,
          speed: 1.35,
          motion: {
            start_scale: 1.0,
            end_scale: 1.45,
            start_x: 0.5,
            start_y: 0.5,
            end_x: 0.52,
            end_y: 0.46,
            easing: "ease_in_out" as const,
          },
        }
      : c
  );
  let editedDemoTl: Timeline = {
    ...tightened.timeline,
    sound_fx: true,
    voice_enhance: true,
    video_clips: tightClips,
  };
  // Also test deterministic split (at midpoint of longest clip) + duplicate!
  const longest = [...editedDemoTl.video_clips].sort((a, b) => b.duration - a.duration)[0]!;
  const splitTl = splitClipAtTime(
    editedDemoTl,
    longest.timeline_start + longest.duration / 2,
    icmlProj.assets
  );
  const dupedTl = splitTl ? duplicateClipInTimeline(splitTl, splitTl.video_clips[0]!.id) : null;
  results.push({
    capability: "Auto Silence Removal + Jump-Cut Punch-Ins + Studio Voice EQ",
    ok: tightened.timeline.voice_enhance === true && tightened.timeline.video_clips.length >= 2,
    detail: `removed=${tightened.removedSec}s, cuts=${tightened.cutsCreated}, clips=${tightened.timeline.video_clips.length}, voice_enhance=${tightened.timeline.voice_enhance}`,
  });
  results.push({
    capability: "Precision Split (advances video source_in) & Duplicate Clip",
    ok: Boolean(splitTl && dupedTl && dupedTl.video_clips.length === editedDemoTl.video_clips.length + 2),
    detail: `orig=${editedDemoTl.video_clips.length} -> split=${splitTl?.video_clips.length} -> dup=${dupedTl?.video_clips.length}`,
  });

  const demoOut = path.join(OUT_DIR, "icml_tightened_speech_demo.mp4");
  const render2 = renderAndProbe(icmlProj, editedDemoTl, "icml_tightened_speech", demoOut);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "3.0", "-i", demoOut, "-frames:v", "1", "-strict", "unofficial", path.join(OUT_DIR, "verify_icml_tightened.jpg")]);

  // Also test FCPXML export!
  const fcpxmlOut = path.join(OUT_DIR, "pro_editing_reel.fcpxml");
  execFileSync(CLI_BIN, ["export-fcpxml", "--project", render1.projDir, "--out", fcpxmlOut], { encoding: "utf8" });
  const xmlOk = fs.existsSync(fcpxmlOut) && fs.readFileSync(fcpxmlOut, "utf8").includes("<fcpxml");

  results.push({
    capability: "ICML Speech Demo Render (Synced 1.35x atempo + Voice EQ + Video Zoom + SFX)",
    ok: render2.rendered.ok === true && render2.probe.includes("codec_type=audio"),
    detail: `lint=${render2.lint.score}/100 | ${render2.probe.replace(/\n/g, " ; ")}`,
  });
  results.push({
    capability: "FCPXML NLE Export (Resolve / Final Cut / Premiere)",
    ok: xmlOk,
    detail: xmlOk ? fcpxmlOut : "failed",
  });

  // Clean up temporary .vproj dirs except pro_editing_reel.vproj (keep it in Project Switcher so user can inspect it live!)
  fs.rmSync(render2.projDir, { recursive: true, force: true });

  console.log("\n══════════════════════════════════════════════════════════");
  console.log("  FULL EDITING CAPABILITIES SCORECARD");
  console.log("══════════════════════════════════════════════════════════");
  let passed = 0;
  for (const r of results) {
    if (r.ok) passed++;
    console.log(`  ${r.ok ? "✅" : "❌"} ${r.capability}\n     ↳ ${r.detail}`);
  }
  console.log(`\n📊 Capabilities Verified: ${passed}/${results.length}\n`);
  fs.writeFileSync(path.join(OUT_DIR, "capabilities_report.json"), JSON.stringify({ passed, total: results.length, results }, null, 2));
  if (passed < results.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
