import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_BIN = path.join(REPO_ROOT, "target/release/video-cli");
const OUT_DIR = path.join(REPO_ROOT, "eval/output");
const AI_BASE_URL = "http://127.0.0.1:8787/v1";

function runCli(args) {
  const out = execFileSync(CLI_BIN, args, {
    encoding: "utf8",
    maxBuffer: 25 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function extractFirstJsonObject(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return candidate.slice(start, i + 1);
    }
  }
  return null;
}

async function askJson(model, messages, maxTokens = 3200) {
  const res = await fetch(`${AI_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer local-bridge",
    },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
  });
  if (!res.ok) throw new Error(`AI API ${res.status}: ${(await res.text()).slice(0, 240)}`);
  const body = await res.json();
  const content = body.choices?.[0]?.message?.content || "";
  const slice = extractFirstJsonObject(content);
  if (!slice) throw new Error(`No JSON in response: ${content.slice(0, 220)}`);
  return JSON.parse(slice);
}

async function critiqueRenderedMp4(mp4Path, label) {
  const frameDir = path.join(OUT_DIR, `critique_${label}`);
  fs.rmSync(frameDir, { recursive: true, force: true });
  fs.mkdirSync(frameDir, { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-i",
      mp4Path,
      "-vf",
      "fps=1/5.0,scale=720:-2",
      "-frames:v",
      "5",
      path.join(frameDir, "c_%02d.jpg"),
    ],
    { stdio: "pipe" }
  );
  const files = fs
    .readdirSync(frameDir)
    .filter((f) => f.endsWith(".jpg"))
    .sort();
  const content = [
    {
      type: "text",
      text: `You are a demanding senior film editor critiquing 5 frames sampled across a rendered cut ("${label}").
Grade honestly on 1-10: typography_craft, visual_cohesion, framing_and_composition, pro_polish.
Note any concrete visual flaw (e.g. clipped text, bad framing, boring graphics) and 2 concrete programmatic improvements (NEVER suggest AI-generated images/video).
Return ONLY JSON: {"typography_craft":9,"visual_cohesion":8,"framing_and_composition":8,"pro_polish":8,"verdict":"1 sentence","improvements":["...","..."]}`,
    },
  ];
  for (const f of files) {
    const b64 = fs.readFileSync(path.join(frameDir, f)).toString("base64");
    content.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${b64}`, detail: "low" },
    });
  }
  return askJson("haiku", [{ role: "user", content }], 2000);
}

async function upgradeAndCritiqueTravelShowcase() {
  console.log("\n=== [PART A] Upgrading Toronto Day-to-Night with Programmatic Motion Graphics & Film Finishing ===");
  const pdir = path.join(OUT_DIR, "showcase_mixed.vproj");
  const pfile = path.join(pdir, "project.json");
  const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
  const tl = proj.branches[proj.active_branch];

  // Enable cohesive film finishing (chapter_bar kept OFF for pure cinema travel films!)
  tl.vignette = true;
  tl.film_grain = 0.24;
  tl.chapter_bar = false;
  tl.letterbox = true;

  // Apply subtle progressive Day -> Dusk -> Night exposure continuity ramp across V1 clips
  const totalV1 = tl.video_clips.length;
  tl.video_clips = tl.video_clips.map((c, idx) => {
    const frac = totalV1 > 1 ? idx / (totalV1 - 1) : 0;
    const isNightClip = c.asset_id === "v02";
    return {
      ...c,
      color: {
        brightness: isNightClip ? 0.02 : Number((-0.06 * frac).toFixed(3)),
        contrast: isNightClip ? 1.08 : Number((1.02 + 0.05 * frac).toFixed(3)),
        saturation: isNightClip ? 1.12 : Number((1.04 - 0.04 * frac).toFixed(3)),
      },
    };
  });

  // Upgrade overlays to showcase ALL programmatic graphic types (Split-Reveal Title, Stat Counter, Typewriter Lower-Third)
  tl.overlays = [
    {
      id: "ov01",
      kind: "title",
      animation: "slide_up",
      timeline_start: 0.4,
      duration: 3.3,
      text: "DAY INTO NIGHT",
      subtext: "TORONTO WATERFRONT · AUTUMN",
      x: 0.5,
      y: 0.72,
      font_size: 56,
      color: "#FFFFFF",
      bg_color: "rgba(8,11,18,0.60)",
      accent_color: "#f5b642",
    },
    {
      id: "ov02",
      kind: "stat_counter",
      animation: "pop",
      timeline_start: 10.6,
      duration: 3.0,
      text: "43.6°N · HARBOURFRONT",
      subtext: "LAKE ONTARIO GOLDEN HOUR",
      x: 0.5,
      y: 0.74,
      font_size: 46,
      color: "#FFFFFF",
      bg_color: "rgba(8,11,18,0.62)",
      accent_color: "#6c8cff",
    },
    {
      id: "ov03",
      kind: "lower_third",
      animation: "typewriter",
      timeline_start: 22.8,
      duration: 3.8,
      text: "AFTER DUSK",
      subtext: "DOWNTOWN TORONTO SKYLINE",
      x: 0.32,
      y: 0.75,
      font_size: 38,
      color: "#FFFFFF",
      bg_color: "rgba(10,13,22,0.72)",
      accent_color: "#30d188",
    },
  ];

  fs.writeFileSync(pfile, JSON.stringify(proj, null, 2));

  // Re-run improved beat-snap linter (zero false-positive video slice penalty + tempo-aware beat lock!)
  const lint = runCli(["lint", "--project", pdir, "--autofix"]);
  console.log(`   Upgraded Lint Score: ${lint.score}/100 (passed=${lint.passed}, issues=${lint.issues.length})`);

  const mp4Out = path.join(OUT_DIR, "toronto_day_to_night_showcase.mp4");
  const t0 = Date.now();
  runCli(["render", "--project", pdir, "--out", mp4Out, "--crf", "19"]);
  console.log(`   Rendered upgraded MP4 in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${mp4Out}`);

  const critique = await critiqueRenderedMp4(mp4Out, "day_to_night");
  console.log("   VLM Self-Critique:", JSON.stringify(critique, null, 2));
}

async function buildLaneCScreenDemo() {
  console.log("\n=== [PART B] Lane C Screen Demo Benchmark (Screen Recording + Spotlights + Ducked Speech) ===");
  const demoVideo = process.env.DEMO_VIDEO_PATH || "";
  const musicSrc = path.join(REPO_ROOT, "eval/media/soundtrack.mp3");
  if (!demoVideo || !fs.existsSync(demoVideo)) {
    console.log("   Skipping Lane C: set DEMO_VIDEO_PATH=/path/to/demo.mp4 to run.");
    return;
  }

  const stage = path.join(OUT_DIR, "icml_demo_stage");
  const pdir = path.join(OUT_DIR, "icml_demo.vproj");
  fs.rmSync(stage, { recursive: true, force: true });
  fs.rmSync(pdir, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  fs.symlinkSync(demoVideo, path.join(stage, "ICML_demo_video.mp4"));
  if (fs.existsSync(musicSrc)) {
    fs.symlinkSync(musicSrc, path.join(stage, "soundtrack.mp3"));
  }

  const proj = runCli([
    "index",
    "--dir",
    stage,
    "--out",
    pdir,
    "--name",
    "ICML Product Demo",
  ]);
  const vid = proj.assets.find((a) => a.kind === "video");
  const audio = proj.assets.find((a) => a.kind === "audio");
  console.log(
    `   Indexed ${vid.filename}: ${vid.duration_sec.toFixed(1)}s, ${vid.keyframes?.length || 0} keyframes, ${vid.signals.speech_segments.length} VAD speech segments`
  );

  // Visually inspect all 4 timed keyframes of the 5-minute demo video with Claude Haiku!
  const kfContent = [
    {
      type: "text",
      text: 'Inspect these 4 timed keyframes from a software/research demo video. Return ONLY JSON: {"summary":"1 sentence overview","moments":[{"time":35.0,"label":"short 3-word chapter title","detail":"what is shown on screen","focus_x":0.5,"focus_y":0.5}]}',
    },
  ];
  for (const kf of vid.keyframes || []) {
    const b64 = fs.readFileSync(kf.thumb_path).toString("base64");
    kfContent.push({ type: "text", text: `Keyframe at t=${kf.time}s:` });
    kfContent.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${b64}`, detail: "low" },
    });
  }
  const kfAnalysis = await askJson("haiku", [{ role: "user", content: kfContent }], 1200);
  vid.signals.visual_caption = kfAnalysis.summary || "Technical software walkthrough demo";
  console.log("   Demo Vision Summary:", vid.signals.visual_caption);

  // Pick 4 crisp active-speech / demo highlight slices totaling ~22 seconds with spotlight callouts & chapter bar!
  const moments = Array.isArray(kfAnalysis.moments) && kfAnalysis.moments.length >= 2
    ? kfAnalysis.moments.slice(0, 4)
    : (vid.keyframes || []).map((k, i) => ({
        time: k.time,
        label: `Feature ${i + 1}`,
        detail: "Live walkthrough",
        focus_x: 0.5,
        focus_y: 0.48,
      }));

  const tl = proj.branches[proj.active_branch];
  tl.width = 1280;
  tl.height = 720;
  tl.color_look = "cool_cinema";
  tl.letterbox = false;
  tl.vignette = true;
  tl.chapter_bar = true;

  let cursor = 0;
  tl.video_clips = moments.map((m, i) => {
    const dur = 5.2;
    const srcIn = Math.max(0, Math.min(vid.duration_sec - dur - 1, Number(m.time) || i * 50));
    const clip = {
      id: `c0${i + 1}`,
      asset_id: vid.id,
      track: 1,
      timeline_start: Math.round(cursor * 10) / 10,
      duration: dur,
      source_in: Math.round(srcIn * 10) / 10,
      motion: {
        start_scale: 1.0,
        end_scale: 1.18,
        start_x: 0.5,
        start_y: 0.5,
        end_x: Math.min(0.78, Math.max(0.22, Number(m.focus_x) || 0.5)),
        end_y: Math.min(0.78, Math.max(0.22, Number(m.focus_y) || 0.5)),
        easing: "ease_in_out",
      },
      transition_in: i === 0 ? "cut" : "slide_left",
      transition_sec: i === 0 ? 0 : 0.35,
      color: { brightness: 0, contrast: 1.04, saturation: 1.04 },
      speed: 1.0,
      volume: 1.0, // Keep presenter speech audio!
      label: String(m.label || `Highlight ${i + 1}`).slice(0, 26),
      alternatives: [],
    };
    cursor += dur;
    return clip;
  });

  tl.overlays = [
    {
      id: "ov01",
      kind: "title",
      animation: "slide_up",
      timeline_start: 0.3,
      duration: 3.0,
      text: "PRODUCT WALKTHROUGH",
      subtext: "KEY HIGHLIGHTS · AUTO-CUT",
      x: 0.5,
      y: 0.80,
      font_size: 46,
      color: "#FFFFFF",
      bg_color: "rgba(8,11,18,0.68)",
      accent_color: "#6c8cff",
    },
    {
      id: "ov02",
      kind: "spotlight",
      animation: "pop",
      timeline_start: 6.2,
      duration: 3.2,
      text: String(moments[1]?.label || "KEY INTERACTION").toUpperCase().slice(0, 28),
      subtext: null,
      x: Math.min(0.75, Math.max(0.25, Number(moments[1]?.focus_x) || 0.5)),
      y: Math.min(0.72, Math.max(0.28, Number(moments[1]?.focus_y) || 0.48)),
      font_size: 34,
      color: "#FFFFFF",
      bg_color: "rgba(10,12,18,0.7)",
      accent_color: "#6c8cff",
      box_width: 0.42,
      box_height: 0.32,
    },
    {
      id: "ov03",
      kind: "lower_third",
      animation: "typewriter",
      timeline_start: 11.4,
      duration: 3.4,
      text: "THEOREM 1 · COOPERATION",
      subtext: "SUBGAME PERFECT EQUILIBRIUM",
      x: 0.29,
      y: 0.87,
      font_size: 28,
      color: "#FFFFFF",
      bg_color: "rgba(10,12,18,0.78)",
      accent_color: "#30d188",
    },
  ];

  tl.audio_clips = audio
    ? [{
        id: "au01",
        asset_id: audio.id,
        track: 2,
        timeline_start: 0,
        duration: cursor,
        source_in: 5.0,
        volume: 0.75,
        fade_in: 0.6,
        fade_out: 1.5,
        duck_under_speech: true, // Automatically ducks music under presenter voice!
      }]
    : [];

  proj.story_plan = {
    title: "ICML Product Walkthrough",
    logline: vid.signals.visual_caption,
    skill: "screen_demo",
    target_duration_sec: Math.round(cursor),
    aspect_ratio: "16:9",
    music_asset_id: audio?.id ?? null,
    beats: moments.map((m, i) => ({
      id: `b${i + 1}`,
      title: String(m.label || `Beat ${i + 1}`),
      goal: String(m.detail || "Highlight key demo capability"),
      target_duration_sec: 5,
      energy: i === 1 ? "high" : "medium",
      suggested_asset_ids: [vid.id],
    })),
  };

  fs.writeFileSync(path.join(pdir, "project.json"), JSON.stringify(proj, null, 2));
  const lint = runCli(["lint", "--project", pdir, "--autofix"]);
  console.log(`   Demo Lint Score: ${lint.score}/100 (passed=${lint.passed})`);

  const mp4Out = path.join(OUT_DIR, "icml_demo_highlight.mp4");
  const t0 = Date.now();
  runCli(["render", "--project", pdir, "--out", mp4Out, "--crf", "20"]);
  console.log(`   Rendered Lane C Demo MP4 in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${mp4Out}`);

  const critique = await critiqueRenderedMp4(mp4Out, "icml_demo");
  console.log("   Demo VLM Self-Critique:", JSON.stringify(critique, null, 2));
}

async function main() {
  await upgradeAndCritiqueTravelShowcase();
  await buildLaneCScreenDemo();
}

main().catch((err) => {
  console.error("BENCHMARK/CRITIQUE FAILED:", err);
  process.exit(1);
});
