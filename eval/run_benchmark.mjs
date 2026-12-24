import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_BIN = path.join(REPO_ROOT, "target/release/video-cli");
const OUT_DIR = path.join(REPO_ROOT, "eval/output");
const PROJECT_DIR = path.join(OUT_DIR, "benchmark.vproj");
const MEDIA_DIR = process.env.BENCH_MEDIA_DIR || "";
const MIN_NAME = process.env.BENCH_MIN_NAME || "";
const MAX_FILES = Number(process.env.BENCH_MAX_FILES || 28);
const AI_BASE_URL = process.env.AI_BASE_URL || "http://127.0.0.1:8787/v1";
const DIRECTOR_MODEL = process.env.AI_MODEL || "sonnet";
const VISION_MODEL = process.env.AI_VISION_MODEL || "haiku";

if (!MEDIA_DIR || !fs.existsSync(MEDIA_DIR)) {
  console.error("Set BENCH_MEDIA_DIR=/path/to/your/media-folder before running pnpm benchmark.");
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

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

async function askJson(model, messages, maxTokens = 5500) {
  const res = await fetch(`${AI_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer local-bridge",
    },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
  });
  if (!res.ok) {
    throw new Error(`AI API ${res.status}: ${(await res.text()).slice(0, 240)}`);
  }
  const body = await res.json();
  const content = body.choices?.[0]?.message?.content || "";
  const slice = extractFirstJsonObject(content);
  if (!slice) throw new Error(`No JSON in response: ${content.slice(0, 240)}`);
  return JSON.parse(slice);
}

function resolveMotionPreset(rawMotion, idx) {
  const presets = {
    zoom_in: { start_scale: 1.0, end_scale: 1.1, start_x: 0.48, start_y: 0.5, end_x: 0.52, end_y: 0.48, easing: "ease_in_out" },
    zoom_out: { start_scale: 1.1, end_scale: 1.0, start_x: 0.52, start_y: 0.48, end_x: 0.48, end_y: 0.52, easing: "ease_in_out" },
    pan_right: { start_scale: 1.06, end_scale: 1.12, start_x: 0.44, start_y: 0.5, end_x: 0.56, end_y: 0.5, easing: "ease_out" },
    pan_left: { start_scale: 1.1, end_scale: 1.04, start_x: 0.56, start_y: 0.5, end_x: 0.44, end_y: 0.5, easing: "ease_in_out" },
  };
  const list = Object.values(presets);
  if (typeof rawMotion === "string") {
    const key = rawMotion.toLowerCase().replace(/-/g, "_");
    return presets[key] || list[idx % list.length];
  }
  if (rawMotion && typeof rawMotion === "object" && typeof rawMotion.start_scale === "number") {
    return rawMotion;
  }
  return list[idx % list.length];
}

function ensureBenchmarkAudio() {
  const audioDir = path.join(REPO_ROOT, "eval/media");
  fs.mkdirSync(audioDir, { recursive: true });
  const existing = fs
    .readdirSync(audioDir)
    .find((f) => f.endsWith(".mp3") || f.endsWith(".m4a"));
  if (existing) {
    return path.join(audioDir, existing);
  }

  console.log("[1/6] Fetching royalty-free chill travel beat via yt-dlp...");
  try {
    const outTpl = path.join(audioDir, "soundtrack.%(ext)s");
    execFileSync(
      "yt-dlp",
      [
        "--no-playlist",
        "-x",
        "--audio-format",
        "mp3",
        "--audio-quality",
        "2",
        "--max-filesize",
        "15M",
        "-o",
        outTpl,
        "ytsearch1:chill lofi travel vlog instrumental no copyright music 2 minutes",
      ],
      { stdio: "pipe", timeout: 45_000 }
    );
    const downloaded = fs.readdirSync(audioDir).find((f) => f.endsWith(".mp3"));
    if (downloaded) return path.join(audioDir, downloaded);
  } catch (err) {
    console.warn("yt-dlp fetch fallback triggered:", err.message);
  }

  const fallback = path.join(audioDir, "fallback_chill_beat.mp3");
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "aevalsrc=0.18*sin(2*PI*220*t)+0.14*sin(2*PI*277.18*t)+0.12*sin(2*PI*329.63*t)+0.25*sin(2*PI*65*t)*exp(-mod(t,0.5)*14):s=44100:d=45",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      fallback,
    ],
    { stdio: "pipe" }
  );
  return fallback;
}

async function main() {
  const t0 = Date.now();
  const audioPath = ensureBenchmarkAudio();
  console.log("   Audio track:", path.basename(audioPath));

  const projectJsonPath = path.join(PROJECT_DIR, "project.json");
  let project;
  if (fs.existsSync(projectJsonPath)) {
    console.log("[2/6] Reusing cached project index at benchmark.vproj...");
    project = JSON.parse(fs.readFileSync(projectJsonPath, "utf8"));
  } else {
    console.log(`[2/6] Indexing ${MAX_FILES} HEIC photos (>= ${MIN_NAME}) + audio signals...`);
    project = runCli([
      "index",
      "--dir",
      MEDIA_DIR,
      "--out",
      PROJECT_DIR,
      "--name",
      "Winter Memories",
      "--min-name",
      MIN_NAME,
      "--max-files",
      String(MAX_FILES),
      "--audio",
      audioPath,
    ]);
  }

  const kept = project.assets.filter((a) => a.kind !== "audio" && !a.signals.culled);
  const culled = project.assets.filter((a) => a.kind !== "audio" && a.signals.culled);
  const audioAsset = project.assets.find((a) => a.kind === "audio");
  console.log(
    `   Assets: ${kept.length} kept, ${culled.length} culled, audio BPM=${audioAsset?.signals.bpm} (${audioAsset?.signals.beats.length} beats)`
  );

  // Pass 0: Multimodal VLM Visual Captioning via Claude Haiku (cached!)
  const uncaptioned = kept.filter((a) => !a.signals.visual_caption);
  if (uncaptioned.length > 0) {
    console.log(`[3/6] Pass 0 (VLM ${VISION_MODEL}): Visually captioning ${uncaptioned.length} shots...`);
    const batchSize = 6;
    const captionMap = new Map();
    for (let i = 0; i < uncaptioned.length; i += batchSize) {
      const chunk = uncaptioned.slice(i, i + batchSize);
      const content = [
        {
          type: "text",
          text: 'Log these shots for a travel/memory montage. Return ONLY JSON: {"shots": [{"id": "p01", "caption": "concise vivid 1-sentence visual description", "tags": ["tag1", "tag2"], "hookScore": 8}]}',
        },
      ];
      for (const a of chunk) {
        const b64 = fs.readFileSync(a.thumb_path).toString("base64");
        content.push({
          type: "text",
          text: `Shot ${a.id} (${a.filename}, ${a.signals.orientation}, quality ${Math.round(a.signals.quality_score)}, scene_group ${a.signals.scene_group}):`,
        });
        content.push({
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${b64}`, detail: "low" },
        });
      }
      const res = await askJson(VISION_MODEL, [{ role: "user", content }], 1800);
      for (const s of res.shots || []) {
        captionMap.set(s.id, s);
      }
    }
    for (const a of project.assets) {
      const cap = captionMap.get(a.id);
      if (cap) {
        a.signals.visual_caption = cap.caption;
        a.signals.tags = cap.tags || [];
      }
    }
    fs.writeFileSync(projectJsonPath, JSON.stringify(project, null, 2));
    console.log(`   Captioned ${captionMap.size} shots (cached to project.json).`);
  } else {
    console.log(`[3/6] Pass 0: Using ${kept.length} cached visual captions.`);
  }

  // Pass 1: Director Story Plan (Claude Sonnet)
  console.log(`[4/6] Pass 1 (Director ${DIRECTOR_MODEL}): Drafting Story Plan...`);
  const brief =
    "Create a cohesive, cinematic 28-34 second travel & memory montage synced to the soundtrack beats. Open with the most striking visual hook, group by mood/setting so it tells a journey without repeating similar shots back-to-back, and finish on a warm memorable closing frame.";

  const mediaSummary = JSON.stringify({
    visual_assets: kept.map((a) => ({
      id: a.id,
      file: a.filename,
      orient: a.signals.orientation,
      qual: Math.round(a.signals.quality_score),
      scene: a.signals.scene_group,
      color: a.signals.dominant_hex,
      caption: a.signals.visual_caption,
      tags: a.signals.tags,
    })),
    audio: audioAsset
      ? {
          id: audioAsset.id,
          file: audioAsset.filename,
          dur: Math.round(audioAsset.duration_sec),
          bpm: audioAsset.signals.bpm,
          beats_first_35s: audioAsset.signals.beats.filter((b) => b <= 36),
        }
      : null,
  });

  const plan = await askJson(
    DIRECTOR_MODEL,
    [
      {
        role: "system",
        content: `You are CutGraph Video Director Agent (Skill: Travel & Memory Montage).
Return ONLY compact valid JSON:
{"title": "2-4 word cinematic title", "logline": "1 sentence", "skill": "travel_montage", "target_duration_sec": 30, "aspect_ratio": "16:9", "music_asset_id": "a01", "beats": [{"id": "b1", "title": "...", "goal": "...", "target_duration_sec": 7, "energy": "medium", "suggested_asset_ids": ["p01", "p05"]}]}`,
      },
      { role: "user", content: `BRIEF: ${brief}\n\nMEDIA:\n${mediaSummary}` },
    ],
    2200
  );
  project.story_plan = plan;
  console.log(`   Story Plan: "${plan.title}" (${plan.beats?.length} beats)`);

  // Pass 2: Timeline Assembly + Runner-Up Alternatives + Duel Cards
  console.log(`[5/6] Pass 2 (Assembly ${DIRECTOR_MODEL}): Building beat-synced Timeline + Duels...`);
  const assembly = await askJson(
    DIRECTOR_MODEL,
    [
      {
        role: "system",
        content: `You are CutGraph Assembly Agent. Build a 10-12 shot montage totaling ~28-34s from the Story Plan and Media Signals.
STRICT COMPACT JSON FORMAT (no extra prose, keep keys exact):
{
  "video_clips": [
    {"id":"c01","asset_id":"p01","timeline_start":0.0,"duration":2.8,"motion":"zoom_in","transition_in":"cut","transition_sec":0,"label":"Hook","alternatives":["p02"]}
  ],
  "overlays": [
    {"id":"ov01","kind":"title","timeline_start":0.5,"duration":3.0,"text":"SHORT TITLE","x":0.5,"y":0.78,"font_size":56}
  ],
  "duel_cards": [
    {"id":"duel-1","title":"Hook Choice","reason":"Two strong openers","clip_id":"c01","option_a":{"asset_id":"p01","label":"Wide","note":"Epic framing"},"option_b":{"asset_id":"p02","label":"Tight","note":"Intimate detail"}}
  ]
}
Rules:
- Use ONLY valid asset_ids from visual_assets. NEVER put two clips from the same scene_group consecutively.
- Alternate motion presets: "zoom_in", "zoom_out", "pan_right", "pan_left".
- Use "cut" on most beats and 2-3 "crossfade" (transition_sec: 0.35) at mood shifts.
- Include 1 clean opening Title overlay + 1 subtle closing LowerThird overlay.
- Emit 2 Close-Call Duel Cards.`,
      },
      {
        role: "user",
        content: `PLAN:\n${JSON.stringify(plan)}\n\nMEDIA:\n${mediaSummary}`,
      },
    ],
    6000
  );

  const validVisual = new Set(kept.map((a) => a.id));
  const tl = project.branches[project.active_branch];
  tl.video_clips = (assembly.video_clips || [])
    .filter((c) => validVisual.has(c.asset_id))
    .map((c, i) => {
      const start = Math.max(0, Number(c.timeline_start ?? c.start ?? 0) || 0);
      const dur =
        c.duration !== undefined
          ? Number(c.duration)
          : c.end !== undefined
          ? Number(c.end) - start
          : 2.6;
      const transObj =
        c.transition_in && typeof c.transition_in === "object" ? c.transition_in : null;
      const transType = transObj ? transObj.type : c.transition_in;
      const transKind = transType === "crossfade" ? "crossfade" : "cut";
      return {
        id: c.id || `c${String(i + 1).padStart(2, "0")}`,
        asset_id: c.asset_id,
        track: 1,
        timeline_start: start,
        duration: Math.max(1.2, Math.min(4.8, dur || 2.6)),
        source_in: 0,
        motion: resolveMotionPreset(c.motion, i),
        transition_in: transKind,
        transition_sec: transKind === "crossfade" ? Number(transObj?.dur ?? c.transition_sec) || 0.35 : 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 0,
        label: c.label || c.asset_id,
        alternatives: Array.isArray(c.alternatives)
          ? c.alternatives.filter((id) => validVisual.has(id) && id !== c.asset_id)
          : [],
      };
    });

  tl.overlays = (assembly.overlays || []).map((o, i) => ({
    id: o.id || `ov${String(i + 1).padStart(2, "0")}`,
    kind: o.kind === "lower_third" ? "lower_third" : "title",
    timeline_start: Math.max(0, Number(o.timeline_start) || 0.4),
    duration: Math.max(1.2, Math.min(5, Number(o.duration) || 3.0)),
    text: String(o.text || plan.title),
    subtext: null,
    x: Number(o.x) || 0.5,
    y: Number(o.y) || 0.78,
    font_size: Number(o.font_size) || 54,
    color: "#FFFFFF",
    bg_color: "rgba(10,12,18,0.55)",
  }));

  tl.audio_clips = audioAsset
    ? [
        {
          id: "au01",
          asset_id: audioAsset.id,
          track: 2,
          timeline_start: 0,
          duration: 36,
          source_in: 0,
          volume: 0.85,
          fade_in: 0.6,
          fade_out: 1.8,
          duck_under_speech: true,
        },
      ]
    : [];

  project.duel_cards = (assembly.duel_cards || [])
    .filter(
      (d) =>
        d &&
        validVisual.has(d.option_a?.asset_id) &&
        validVisual.has(d.option_b?.asset_id)
    )
    .slice(0, 3);

  fs.writeFileSync(projectJsonPath, JSON.stringify(project, null, 2));

  // Pass 3: Deterministic Linter & Beat-Snap Auto-Fix
  const lintReport = runCli(["lint", "--project", PROJECT_DIR, "--autofix"]);
  console.log(
    `   Linter + Beat-Snap: passed=${lintReport.passed}, score=${lintReport.score}/100, issues=${lintReport.issues.length}`
  );
  if (lintReport.issues.length > 0) {
    for (const iss of lintReport.issues) {
      console.log(`     - [${iss.severity}] ${iss.code}: ${iss.message}`);
    }
  }

  // Pass 4: Render final MP4 + FCPXML
  const mp4Out = path.join(OUT_DIR, "benchmark_cut.mp4");
  const xmlOut = path.join(OUT_DIR, "benchmark_cut.fcpxml");
  console.log(`[6/6] Rendering 1080p MP4 -> ${mp4Out} ...`);
  const renderRes = runCli([
    "render",
    "--project",
    PROJECT_DIR,
    "--out",
    mp4Out,
    "--crf",
    "19",
  ]);
  runCli(["export-fcpxml", "--project", PROJECT_DIR, "--out", xmlOut]);

  // Extract 4 verification keyframes from rendered MP4
  const verifyDir = path.join(OUT_DIR, "verify_frames");
  fs.mkdirSync(verifyDir, { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-i",
      mp4Out,
      "-vf",
      "fps=1/7,scale=640:-2",
      "-frames:v",
      "4",
      path.join(verifyDir, "frame_%02d.jpg"),
    ],
    { stdio: "pipe" }
  );

  const sizeMb = (fs.statSync(mp4Out).size / (1024 * 1024)).toFixed(2);
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log("\n=== BENCHMARK COMPLETE ===");
  console.log(`Title:      ${plan.title}`);
  console.log(`Clips:      ${tl.video_clips.length} visual clips + ${tl.overlays.length} overlays`);
  console.log(`Duels:      ${project.duel_cards.length} close-call duels`);
  console.log(`Lint Score: ${lintReport.score}/100`);
  console.log(`MP4 Output: ${mp4Out} (${sizeMb} MB, ${renderRes.duration_sec.toFixed(1)}s)`);
  console.log(`FCPXML:     ${xmlOut}`);
  console.log(`Total Time: ${elapsedSec}s`);
}

main().catch((err) => {
  console.error("BENCHMARK FAILED:", err);
  process.exit(1);
});
