/**
 * Phase 1–3 AI Tool-Routing & Quality Bug-Bash Eval
 *
 * Tests whether the AI Director selects the expected specialized tools across realistic
 * creator requests (filler removal, captions, 9:16 reframe, color match, B-roll, highlights,
 * pacing, surgical single-clip edits, clarification on ambiguous prompts, etc.).
 *
 * Usage:
 *   npx tsx eval/test_tool_routing.ts                    # Runs against configured live endpoint (default http://127.0.0.1:8787/v1)
 *   AI_BASE_URL=... AI_API_KEY=... AI_MODEL=... npx tsx eval/test_tool_routing.ts
 */
import {
  runDirectorAgentLoop,
  type MediaAsset,
  type OpenAiConfig,
  type Project,
  type Timeline,
} from "../packages/shared/src/index.ts";

const AI_CFG: OpenAiConfig = {
  baseUrl: process.env.AI_BASE_URL || "http://127.0.0.1:8787/v1",
  apiKey: process.env.AI_API_KEY || "",
  model: process.env.AI_MODEL || "sonnet",
  timeoutMs: 90_000,
};

function makeFixtureProject(): Project {
  const assets: MediaAsset[] = [
    {
      id: "v01",
      path: "/tmp/talking_head.mp4",
      filename: "talking_head.mp4",
      kind: "video",
      width: 1920,
      height: 1080,
      duration_sec: 18,
      fps: 30,
      has_audio: true,
      proxy_path: "/tmp/talking_head_proxy.mp4",
      thumb_path: "/tmp/talking_head.jpg",
      keyframes: [
        { time: 1.0, thumb_path: "/tmp/kf1.jpg", caption: "Host speaking directly to camera" },
        { time: 8.0, thumb_path: "/tmp/kf2.jpg", caption: "Host holding coffee cup in Kyoto" },
      ],
      signals: {
        sharpness: 84,
        brightness: 0.44,
        contrast: 0.56,
        saturation: 0.5,
        quality_score: 88,
        orientation: "landscape",
        scene_group: 1,
        culled: false,
        dominant_hex: "#2d3b4e",
        beats: [],
        energy_curve: [0.3, 0.7, 0.85, 0.6],
        speech_segments: [
          { start: 0.2, end: 5.2 },
          { start: 7.4, end: 13.0 },
        ],
        transcript: "Hey everyone um welcome to Kyoto coffee culture where beans are roasted fresh",
        transcript_words: [
          { word: "Hey", start: 0.2, end: 0.5, filler: false },
          { word: "everyone", start: 0.55, end: 1.0, filler: false },
          { word: "um", start: 1.1, end: 1.4, filler: true },
          { word: "welcome", start: 1.45, end: 1.9, filler: false },
          { word: "to", start: 1.95, end: 2.1, filler: false },
          { word: "Kyoto", start: 2.15, end: 2.65, filler: false },
          { word: "coffee", start: 2.7, end: 3.15, filler: false },
          { word: "culture", start: 3.2, end: 3.7, filler: false },
        ],
        focal_point: { x: 0.36, y: 0.42 },
        visual_caption: "Host explaining Kyoto coffee culture",
        tags: ["kyoto", "coffee", "host", "vlog"],
        lighting: "balanced",
        safe_zone: "bottom",
      },
    },
    {
      id: "p02",
      path: "/tmp/kyoto_coffee.jpg",
      filename: "kyoto_coffee.jpg",
      kind: "photo",
      width: 1920,
      height: 1080,
      duration_sec: 4,
      fps: 30,
      has_audio: false,
      proxy_path: "/tmp/kyoto_coffee.jpg",
      thumb_path: "/tmp/kyoto_coffee_t.jpg",
      signals: {
        sharpness: 92,
        brightness: 0.68,
        contrast: 0.64,
        saturation: 0.62,
        quality_score: 93,
        orientation: "landscape",
        scene_group: 2,
        culled: false,
        dominant_hex: "#6a4c36",
        beats: [],
        energy_curve: [],
        speech_segments: [],
        focal_point: { x: 0.55, y: 0.48 },
        visual_caption: "Pour-over coffee brewing in a Kyoto cafe",
        tags: ["kyoto", "coffee", "cafe", "roasting"],
        lighting: "bright",
        safe_zone: "top",
      },
    },
    {
      id: "a01",
      path: "/tmp/lofi_beat.mp3",
      filename: "lofi_beat.mp3",
      kind: "audio",
      width: 0,
      height: 0,
      duration_sec: 45,
      fps: 0,
      has_audio: true,
      proxy_path: "/tmp/lofi_beat.mp3",
      thumb_path: "",
      signals: {
        sharpness: 0,
        brightness: 0,
        contrast: 0,
        saturation: 0,
        quality_score: 90,
        orientation: "landscape",
        scene_group: 99,
        culled: false,
        dominant_hex: "#000000",
        beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0],
        bpm: 120,
        energy_curve: [0.2, 0.25, 0.3, 0.88, 0.92, 0.85, 0.4, 0.3],
        speech_segments: [],
        tags: ["lofi", "chill"],
      },
    },
  ];

  const tl: Timeline = {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    color_look: "natural",
    letterbox: false,
    vignette: false,
    film_grain: 0,
    chapter_bar: false,
    sound_fx: false,
    voice_enhance: false,
    video_clips: [
      {
        id: "c01",
        asset_id: "v01",
        track: 1,
        timeline_start: 0,
        duration: 8.0,
        source_in: 0,
        motion: { start_scale: 1, end_scale: 1.04, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 1,
        label: "Opening Talk",
        alternatives: [],
      },
      {
        id: "c02",
        asset_id: "p02",
        track: 1,
        timeline_start: 8.0,
        duration: 4.0,
        source_in: 0,
        motion: { start_scale: 1, end_scale: 1.08, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 0,
        label: "Coffee Shot",
        alternatives: [],
      },
    ],
    audio_clips: [
      {
        id: "au01",
        asset_id: "a01",
        track: 2,
        timeline_start: 0,
        duration: 12.0,
        source_in: 0,
        volume: 0.8,
        fade_in: 0.5,
        fade_out: 1.2,
        duck_under_speech: true,
      },
    ],
    overlays: [],
    markers: [],
  };

  return {
    version: 1,
    name: "Kyoto Coffee Vlog",
    root_dir: "/tmp",
    project_dir: "/tmp/kyoto.vproj",
    assets,
    branches: { main: tl },
    active_branch: "main",
    duel_cards: [],
  };
}

interface RoutingCase {
  id: string;
  prompt: string;
  autonomy: "autopilot" | "copilot";
  expectedTools: string[];
}

const CASES: RoutingCase[] = [
  {
    id: "r1_fillers_captions_reframe",
    prompt: "Remove all my 'um' filler words, add Pop captions, and convert the video to 9:16 vertical Shorts.",
    autonomy: "autopilot",
    expectedTools: ["remove_filler_words", "generate_word_captions", "smart_auto_reframe"],
  },
  {
    id: "r2_color_match_broll",
    prompt: "Match the color exposure across my clips and automatically drop in matching B-roll cutaways.",
    autonomy: "autopilot",
    expectedTools: ["auto_color_match", "auto_match_broll"],
  },
  {
    id: "r3_pacing_polish",
    prompt: "Sync my cuts to the music drops and add natural J-cuts.",
    autonomy: "autopilot",
    expectedTools: ["polish_pacing"],
  },
  {
    id: "r4_surgical_clip_edit",
    prompt: "Add a 0.4s crossfade transition onto clip c02 and turn on subtle vignette and film grain.",
    autonomy: "autopilot",
    expectedTools: ["edit_video_clips", "edit_audio_and_style"],
  },
  {
    id: "r5_ambiguous_copilot",
    prompt: "add animation",
    autonomy: "copilot",
    expectedTools: ["ask_clarification"],
  },
  {
    id: "r6_phase2_keyframes_lut_adjustment",
    prompt:
      "Animate clip c01 with a multi-stop keyframe zoom (1.0x at 0s -> 1.5x at 3s -> 1.0x at 7s), add a Flashback Adjustment Layer from 4s to 8s using the Kodak 2383 LUT, and put p02 as a circular PiP on track V2.",
    autonomy: "autopilot",
    expectedTools: ["set_keyframes", "add_adjustment_layer", "edit_video_clips"],
  },
  {
    id: "r7_phase3_templates_speedramp_stabilize",
    prompt:
      "Stabilize clip c01, apply a beat-drop speed ramp on c01, add a Chapter Card template '01 KYOTO COFFEE' at 0s, and finish with a vector Trim-Path SVG logo draw-on reveal at 9s.",
    autonomy: "autopilot",
    expectedTools: ["apply_speed_ramp", "add_or_update_motion_template", "edit_video_clips"],
  },
];

async function main() {
  console.log(`Testing AI Tool Routing against ${AI_CFG.baseUrl} (model: ${AI_CFG.model})...\n`);
  let passed = 0;

  for (const tc of CASES) {
    const proj = makeFixtureProject();
    try {
      const res = await runDirectorAgentLoop(
        AI_CFG,
        proj,
        tc.prompt,
        { start: 0, end: 12 },
        null,
        { autonomy: tc.autonomy, forceExecute: tc.autonomy === "autopilot" }
      );
      const called = new Set(res.toolLog.map((t) => t.name));
      const missing = tc.expectedTools.filter((t) => !called.has(t));
      const ok = missing.length === 0;
      if (ok) passed++;
      console.log(
        `${ok ? "PASS" : "FAIL"} [${tc.id}] mode=${res.mode} called=[${Array.from(called).join(", ")}]${
          missing.length > 0 ? ` MISSING=[${missing.join(", ")}]` : ""
        }${res.usedFallbackMode ? ` (fallback=${res.usedFallbackMode})` : ""}`
      );
    } catch (err) {
      console.log(`ERR  [${tc.id}] ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\nTool-Routing Score: ${passed}/${CASES.length}`);
  if (passed < CASES.length) process.exitCode = 1;
}

void main();
