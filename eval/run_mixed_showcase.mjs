import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_BIN = path.join(REPO_ROOT, "target/release/video-cli");
const OUT_DIR = path.join(REPO_ROOT, "eval/output");
const STAGE_DIR = path.join(OUT_DIR, "mixed_media_stage");
const PROJECT_DIR = path.join(OUT_DIR, "showcase_mixed.vproj");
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

async function askJson(model, messages, maxTokens = 5500) {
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
    return presets[rawMotion.toLowerCase().replace(/-/g, "_")] || list[idx % list.length];
  }
  if (rawMotion && typeof rawMotion === "object" && typeof rawMotion.start_scale === "number") {
    return rawMotion;
  }
  return list[idx % list.length];
}

function stageMixedMedia() {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  // Symlink sample photos from BENCH_MEDIA_DIR when configured
  const photoDir = process.env.BENCH_MEDIA_DIR || "";
  if (photoDir && fs.existsSync(photoDir)) {
    const picks = fs
      .readdirSync(photoDir)
      .filter((f) => /\.(heic|jpe?g|png)$/i.test(f))
      .slice(0, 14);
    for (const name of picks) {
      const src = path.join(photoDir, name);
      fs.symlinkSync(src, path.join(STAGE_DIR, name));
    }
  }

  // Symlink optional local MP4 videos via BENCH_VIDEO_PATHS (comma-separated)
  const extraVideos = (process.env.BENCH_VIDEO_PATHS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const src of extraVideos) {
    if (fs.existsSync(src)) fs.symlinkSync(src, path.join(STAGE_DIR, path.basename(src)));
  }

  // Symlink soundtrack
  const audioSrc = path.join(REPO_ROOT, "eval/media/soundtrack.mp3");
  if (fs.existsSync(audioSrc)) {
    fs.symlinkSync(audioSrc, path.join(STAGE_DIR, "soundtrack.mp3"));
  }
}

async function main() {
  const t0 = Date.now();
  console.log("[1/5] Staging mixed real media (14 HEIC photos + Toronto Night.mp4 + Eclipse.mp4 + soundtrack)...");
  stageMixedMedia();

  // Re-index fresh with upright EXIF pixel baking!
  fs.rmSync(PROJECT_DIR, { recursive: true, force: true });
  const project = runCli([
    "index",
    "--dir",
    STAGE_DIR,
    "--out",
    PROJECT_DIR,
    "--name",
    "Toronto Day to Night",
  ]);
  const kept = project.assets.filter((a) => a.kind !== "audio" && !a.signals.culled);
  const audioAsset = project.assets.find((a) => a.kind === "audio");
  console.log(
    `   Indexed ${kept.length} visual assets (${kept.filter((a) => a.kind === "video").length} real MP4 videos + ${kept.filter((a) => a.kind === "photo").length} upright HEICs), audio BPM=${audioAsset?.signals.bpm}`
  );

  // Pass 0: Claude Haiku Vision on upright thumbnails!
  console.log("[2/5] Pass 0 (Claude Haiku Vision): Visually captioning upright media...");
  const captionMap = new Map();
  for (let i = 0; i < kept.length; i += 6) {
    const chunk = kept.slice(i, i + 6);
    const content = [
      {
        type: "text",
        text: 'Log these media clips/photos accurately (they are upright). Return ONLY JSON: {"shots":[{"id":"p01","caption":"vivid 1-sentence visual description","tags":["..."],"hookScore":8}]}',
      },
    ];
    for (const a of chunk) {
      const b64 = fs.readFileSync(a.thumb_path).toString("base64");
      content.push({
        type: "text",
        text: `${a.id} (${a.kind}, ${a.filename}, ${a.signals.orientation}${a.kind === "video" ? `, ${a.duration_sec.toFixed(1)}s video` : ""}):`,
      });
      content.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${b64}`, detail: "low" },
      });
    }
    const res = await askJson("haiku", [{ role: "user", content }], 1600);
    for (const s of res.shots || []) captionMap.set(s.id, s);
  }
  for (const a of project.assets) {
    const cap = captionMap.get(a.id);
    if (cap) {
      a.signals.visual_caption = cap.caption;
      a.signals.tags = cap.tags || [];
    }
  }

  // Pass 1 + 2: Claude Sonnet directs a cinematic Day-to-Night showcase using rich transitions, speed changes, color look, letterbox, and procedural animations!
  console.log("[3/5] Pass 1 & 2 (Claude Sonnet Director): Building Day-to-Night Video+Photo+Animation cut...");
  const summary = JSON.stringify({
    visual_assets: kept.map((a) => ({
      id: a.id,
      kind: a.kind,
      file: a.filename,
      dur: a.kind === "video" ? Number(a.duration_sec.toFixed(1)) : undefined,
      orient: a.signals.orientation,
      qual: Math.round(a.signals.quality_score),
      scene: a.signals.scene_group,
      caption: a.signals.visual_caption,
      tags: a.signals.tags,
    })),
    audio: audioAsset
      ? { id: audioAsset.id, bpm: audioAsset.signals.bpm, beats: audioAsset.signals.beats.filter((b) => b <= 36) }
      : null,
  });

  const plan = await askJson(
    "sonnet",
    [
      {
        role: "system",
        content: `You are CutGraph Director Agent. Plan a 30-second cinematic "Day to Night" film blending autumn Toronto waterfront photos, dramatic eclipse sky video, and glowing Toronto Night video.
Return ONLY JSON: {"title":"2-4 words","logline":"1 sentence","skill":"travel_montage","target_duration_sec":30,"aspect_ratio":"16:9","music_asset_id":"a01","beats":[{"id":"b1","title":"...","goal":"...","target_duration_sec":6,"energy":"medium","suggested_asset_ids":["p09","v01"]}]}`,
      },
      { role: "user", content: summary },
    ],
    1800
  );
  project.story_plan = plan;

  const assembly = await askJson(
    "sonnet",
    [
      {
        role: "system",
        content: `You are CutGraph Assembly Agent. Build a 10-12 clip cinematic showcase (~28-32s) that showcases ALL advanced techniques tastefully:
- Mix upright autumn photos (with varied Ken Burns motion presets) AND MULTIPLE distinct highlight slices from the real MP4 videos (vary source_in like 2.0, 10.0, 19.0 and speed like 0.8 slow-mo or 1.4 fast-motion!).
- Use rich transitions at chapter shifts: "crossfade", "slide_left", "zoom_in", "dip_black" (0.4s) + crisp "cut" on beats.
- Set "color_look": "teal_orange" or "warm_golden", and "letterbox": true for a widescreen cinema feel!
- Create 3 procedural animated overlays:
  1. Opening Title (kind:"title", animation:"slide_up", 0.5s..3.8s, concise uppercase title + subtext:"TORONTO · AUTUMN")
  2. Mid-film Chapter LowerThird (kind:"lower_third", animation:"typewriter", text:"AFTER DUSK", subtext:"DOWNTOWN NIGHT LIGHTS")
  3. Subtle Spotlight or Closing LowerThird (kind:"lower_third", animation:"pop", text:"CITY OF LIGHTS", subtext:"CUTGRAPH STUDIO")
- Emit 2 Close-Call Duel Cards.
Return ONLY compact valid JSON:
{
  "color_look": "teal_orange",
  "letterbox": true,
  "video_clips": [{"id":"c01","asset_id":"p09","timeline_start":0,"duration":2.8,"source_in":0,"speed":1.0,"motion":"zoom_in","transition_in":"cut","transition_sec":0,"label":"Hook","alternatives":["p08"]}],
  "overlays": [{"id":"ov01","kind":"title","animation":"slide_up","timeline_start":0.5,"duration":3.2,"text":"DAY TO NIGHT","subtext":"TORONTO WATERFRONT","x":0.5,"y":0.76,"font_size":56}],
  "duel_cards": [{"id":"duel-1","title":"Hook","reason":"...","clip_id":"c01","option_a":{"asset_id":"p09","label":"...","note":"..."},"option_b":{"asset_id":"p08","label":"...","note":"..."}}]
}`,
      },
      { role: "user", content: `PLAN:\n${JSON.stringify(plan)}\n\nMEDIA:\n${summary}` },
    ],
    6000
  );

  const validVisual = new Set(kept.map((a) => a.id));
  const tl = project.branches[project.active_branch];
  tl.color_look = assembly.color_look || "teal_orange";
  tl.letterbox = assembly.letterbox !== false;
  tl.video_clips = (assembly.video_clips || [])
    .filter((c) => validVisual.has(c.asset_id))
    .map((c, i) => {
      const allowedTrans = new Set(["cut", "crossfade", "dip_black", "slide_left", "slide_up", "wipe_right", "zoom_in"]);
      const tKind = allowedTrans.has(c.transition_in) ? c.transition_in : "cut";
      return {
        id: c.id || `c${String(i + 1).padStart(2, "0")}`,
        asset_id: c.asset_id,
        track: 1,
        timeline_start: Math.max(0, Number(c.timeline_start) || 0),
        duration: Math.max(1.4, Math.min(4.5, Number(c.duration) || 2.6)),
        source_in: Math.max(0, Number(c.source_in) || 0),
        motion: resolveMotionPreset(c.motion, i),
        transition_in: tKind,
        transition_sec: tKind === "cut" ? 0 : Math.min(0.6, Math.max(0.25, Number(c.transition_sec) || 0.4)),
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: Math.max(0.5, Math.min(2.5, Number(c.speed) || 1.0)),
        volume: 0,
        label: c.label || c.asset_id,
        alternatives: Array.isArray(c.alternatives)
          ? c.alternatives.filter((id) => validVisual.has(id) && id !== c.asset_id)
          : [],
      };
    });

  tl.overlays = (assembly.overlays || []).map((o, i) => ({
    id: o.id || `ov${String(i + 1).padStart(2, "0")}`,
    kind: ["title", "lower_third", "subtitle", "callout", "spotlight"].includes(o.kind)
      ? o.kind
      : "title",
    animation: ["fade", "slide_up", "pop", "typewriter"].includes(o.animation)
      ? o.animation
      : "slide_up",
    timeline_start: Math.max(0, Number(o.timeline_start) || 0.5),
    duration: Math.max(1.5, Math.min(5, Number(o.duration) || 3.2)),
    text: String(o.text || plan.title),
    subtext: o.subtext ? String(o.subtext) : null,
    x: Number(o.x) || 0.5,
    y: Number(o.y) || 0.76,
    font_size: Number(o.font_size) || 52,
    color: "#FFFFFF",
    bg_color: "rgba(10,12,18,0.65)",
    accent_color: "#6c8cff",
    box_width: o.box_width ? Number(o.box_width) : null,
    box_height: o.box_height ? Number(o.box_height) : null,
  }));

  tl.audio_clips = audioAsset
    ? [{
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
      }]
    : [];

  project.duel_cards = (assembly.duel_cards || [])
    .filter((d) => d && validVisual.has(d.option_a?.asset_id) && validVisual.has(d.option_b?.asset_id))
    .slice(0, 3);

  fs.writeFileSync(path.join(PROJECT_DIR, "project.json"), JSON.stringify(project, null, 2));

  console.log("[4/5] Running Linter & Beat-Snap Auto-Fix...");
  const lint = runCli(["lint", "--project", PROJECT_DIR, "--autofix"]);
  console.log(`   Lint: passed=${lint.passed}, score=${lint.score}/100`);

  const mp4Out = path.join(OUT_DIR, "toronto_day_to_night_showcase.mp4");
  console.log(`[5/5] Rendering 1080p Mixed Video+Photo+Animation MP4 -> ${mp4Out} ...`);
  const renderRes = runCli(["render", "--project", PROJECT_DIR, "--out", mp4Out, "--crf", "19"]);

  const vdir = path.join(OUT_DIR, "showcase_frames");
  fs.mkdirSync(vdir, { recursive: true });
  execFileSync(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-i", mp4Out, "-vf", "fps=1/5.5,scale=720:-2", "-frames:v", "5", path.join(vdir, "s_%02d.jpg")],
    { stdio: "pipe" }
  );

  const mb = (fs.statSync(mp4Out).size / (1024 * 1024)).toFixed(2);
  console.log(`\n=== MIXED SHOWCASE READY (${((Date.now() - t0) / 1000).toFixed(1)}s) ===`);
  console.log(`Title:      ${plan.title}`);
  console.log(`Look/Bars:  ${tl.color_look} | letterbox=${tl.letterbox}`);
  console.log(`Clips:      ${tl.video_clips.length} (${tl.video_clips.filter((c) => c.asset_id.startsWith("v")).length} real video slices + ${tl.video_clips.filter((c) => c.asset_id.startsWith("p")).length} photos)`);
  console.log(`Overlays:   ${tl.overlays.map((o) => `${o.kind}:${o.animation}("${o.text}")`).join(", ")}`);
  console.log(`MP4:        ${mp4Out} (${mb} MB, ${renderRes.duration_sec.toFixed(1)}s)`);
}

main().catch((err) => {
  console.error("SHOWCASE FAILED:", err);
  process.exit(1);
});
