import { MOTION_TEMPLATES } from "../motionTemplates";
import type { ToolDefinition } from "../openaiClient";
import type { DirectorToolContext } from "./types";

const MOTION_TEMPLATE_IDS = Object.keys(MOTION_TEMPLATES);

const EASING_ENUM = [
  "linear",
  "ease_in_out",
  "ease_out",
  "ease_in",
  "expo_out",
  "back_out",
  "hold",
] as const;

const TRANSITION_ENUM = [
  "cut",
  "crossfade",
  "dip_black",
  "slide_left",
  "slide_right",
  "slide_up",
  "slide_down",
  "wipe_right",
  "zoom_in",
  "flash_white",
  "circle_open",
  "radial",
  "pixelize",
  "blur_dissolve",
  "whip_pan",
] as const;

const KEYFRAME_ARRAY_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      time_sec: { type: "number" },
      value: { type: "number" },
      easing: { type: "string", enum: [...EASING_ENUM] },
    },
    required: ["time_sec", "value"],
  },
} as const;

export function mcpSafeToolName(connectorId: string, toolName: string): string {
  const c = connectorId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 20);
  const t = toolName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 36);
  return `mcp__${c}__${t}`;
}

/**
 * Build the complete OpenAI-compatible ToolDefinition catalog for the Director Agent.
 * Designed to be crisp, non-overlapping, and intuitive so the LLM picks the right tool on pass 1.
 */
export function buildDirectorToolDefinitions(ctx: DirectorToolContext): ToolDefinition[] {
  const hasSpeechOrTranscript = ctx.project.assets.some(
    (a) =>
      (a.signals.transcript_words && a.signals.transcript_words.length > 0) ||
      Boolean(a.signals.transcript && a.signals.transcript.trim().length > 0) ||
      a.signals.speech_segments.length > 0 ||
      a.signals.audio_class === "speech"
  );
  const hasVideoAssets = ctx.project.assets.some(
    (a) => a.kind === "video" && !a.signals.culled
  );
  const hasVisualAssets = ctx.project.assets.some(
    (a) => (a.kind === "video" || a.kind === "photo" || a.kind === "scene_3d") && !a.signals.culled
  );
  const hasVisualClipsOrAssets = hasVisualAssets || ctx.timeline.video_clips.length > 0;
  const hasDataAssets = ctx.project.assets.some((a) => a.kind === "data");

  const tools: ToolDefinition[] = [
    // ── 1. INSPECT & VERIFY ─────────────────────────────────────────────────
    {
      type: "function",
      function: {
        name: "get_timeline_overview",
        description:
          "Read a compact summary of the current working timeline (all clip IDs, timestamps, tracks, overlays, audio clips, markers, and global style). Call this anytime you need to confirm current timestamps or IDs after running studio tools.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "inspect_asset_details",
        description:
          "Inspect deep metadata for 1–5 Media Bin assets: video keyframes (with timestamps + visual descriptions for choosing exact source_in sub-clips), spoken transcript words & filler words, speech_segments, BPM, beat timestamps, music_drops_sec, focal_point, photometry, and CSV data previews.",
        parameters: {
          type: "object",
          properties: {
            asset_ids: {
              type: "array",
              items: { type: "string" },
              description: "List of asset IDs (e.g. ['v01', 'a01']) to inspect.",
            },
          },
          required: ["asset_ids"],
          additionalProperties: false,
        },
      },
    },
    ...(ctx.project.assets.length > 6
      ? [
          {
            type: "function" as const,
            function: {
              name: "search_project_media",
              description:
                "Search and filter the project's Media Bin by visual subject, spoken transcript, editorial_role, usability ('hero'/'usable'), shot_scale, audio_class, or minimum camera stability. Essential when working with large bins (25+ clips).",
              parameters: {
                type: "object",
                properties: {
                  query: {
                    type: "string",
                    description: "Keywords to match against visual captions, tags, filenames, keyframe notes, and transcripts.",
                  },
                  kind: {
                    type: "string",
                    enum: ["any", "video", "photo", "audio", "data", "scene_3d"],
                  },
                  usability: {
                    type: "string",
                    enum: ["hero", "usable", "marginal", "reject"],
                  },
                  editorial_role: {
                    type: "string",
                    description: "Filter by role (e.g. 'establishing', 'a_roll', 'action', 'detail', 'cutaway', 'screen').",
                  },
                  shot_scale: {
                    type: "string",
                    description: "Filter by shot scale ('wide', 'medium', 'close_up', 'aerial', 'screen').",
                  },
                  audio_class: {
                    type: "string",
                    enum: ["speech", "music", "ambient", "silent"],
                  },
                  min_stability: {
                    type: "number",
                    description: "Minimum camera stability score (0-100), e.g. 55 to skip shaky clips.",
                  },
                  limit: {
                    type: "number",
                    description: "Max results to return (default 15, max 40).",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
    {
      type: "function",
      function: {
        name: "inspect_item_details",
        description:
          "Inspect the full raw properties of specific timeline items (video clip IDs, overlay IDs including full render_code, or audio clip IDs) before making surgical edits.",
        parameters: {
          type: "object",
          properties: {
            ids: {
              type: "array",
              items: { type: "string" },
              description: "Clip, overlay, or audio IDs (e.g. ['c02', 'ov01']).",
            },
          },
          required: ["ids"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_timeline_linter",
        description:
          "Run OpenVideo's deterministic quality linter + static Canvas2D code auditor (checks black gaps, missing/culled assets, consecutive duplicate scenes, off-beat cuts, overlay collisions, shadow leaks, Math.random, and scene-vs-caption timing drift). Use autofix=true to auto-heal gaps/fades.",
        parameters: {
          type: "object",
          properties: {
            autofix: {
              type: "boolean",
              description: "If true, automatically fix auto-fixable timeline issues (gaps, audio fades).",
            },
          },
          additionalProperties: false,
        },
      },
    },
    // ── 2. CONTEXT-AWARE DETERMINISTIC STUDIO TOOLS ─────────────────────────
    ...(hasSpeechOrTranscript
      ? [
          {
            type: "function" as const,
            function: {
              name: "remove_filler_words",
              description:
                "One-click remove all detected spoken filler words ('um', 'uh', 'er', 'basically', '嗯', '呃', etc.) from V1/A1 clips with frame-accurate ripple and overlay sync. ALWAYS prefer this tool when the user asks to remove filler words or clean up ums/uhs.",
              parameters: {
                type: "object",
                properties: {},
                additionalProperties: false,
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "cut_transcript_or_silences",
              description:
                "Edit talking-head / narrated video by speech: either remove all dead silences automatically (mode='remove_silences', adds subtle punch-in cuts & Studio Voice EQ) OR cut a specific spoken time range [start_sec, end_sec] with frame-accurate ripple across V1, A1, and overlays (mode='delete_range').",
              parameters: {
                type: "object",
                properties: {
                  mode: {
                    type: "string",
                    enum: ["remove_silences", "delete_range"],
                    description:
                      "'remove_silences' tightens pauses automatically; 'delete_range' cuts [start_sec, end_sec].",
                  },
                  start_sec: {
                    type: "number",
                    description: "Required for mode='delete_range': start timeline timestamp in seconds.",
                  },
                  end_sec: {
                    type: "number",
                    description: "Required for mode='delete_range': end timeline timestamp in seconds.",
                  },
                },
                required: ["mode"],
                additionalProperties: false,
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "generate_word_captions",
              description:
                "Generate crisp, word-synced animated captions (versioned fx.wordCaption overlays) directly from the timeline's A1 voiceover or V1 video transcripts. Replaces any prior auto-captions cleanly. ALWAYS prefer this over manually hand-coding word caption overlays.",
              parameters: {
                type: "object",
                properties: {
                  style: {
                    type: "string",
                    enum: ["clean", "pop", "cinema", "bilingual"],
                    description:
                      "Caption visual style: 'clean' (minimal broadcast), 'pop' (energetic creator highlight), 'cinema' (soft editorial), or 'bilingual'.",
                  },
                },
                required: ["style"],
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
    {
      type: "function",
      function: {
        name: "smart_auto_reframe",
        description:
          "Reframe the entire timeline to a new aspect ratio ('9:16' vertical Shorts/Reels, '16:9' widescreen, or '1:1' square) using each asset's detected subject focal_point so faces/subjects stay centered and overlays stay in safe zones. ALWAYS use this when converting between 16:9 and 9:16!",
        parameters: {
          type: "object",
          properties: {
            aspect_ratio: {
              type: "string",
              enum: ["9:16", "16:9", "1:1"],
              description: "Target aspect ratio.",
            },
          },
          required: ["aspect_ratio"],
          additionalProperties: false,
        },
      },
    },
    ...(hasVisualAssets
      ? [
          {
            type: "function" as const,
            function: {
              name: "auto_color_match",
              description:
                "Normalize exposure, contrast, and saturation across all V1 clips using real photometric asset signals so shots cut together cohesively. Optionally anchor to a specific reference_clip_id.",
              parameters: {
                type: "object",
                properties: {
                  reference_clip_id: {
                    type: "string",
                    description:
                      "Optional clip ID whose brightness/contrast/saturation serves as the hero look.",
                  },
                },
                additionalProperties: false,
              },
            },
          },
          ...(hasSpeechOrTranscript
            ? [
                {
                  type: "function" as const,
                  function: {
                    name: "auto_match_broll",
                    description:
                      "Semantically match spoken transcript segments on V1/A1 to visually indexed Media Bin photos/videos and automatically place timed V2 B-roll cutaways (never covering the same asset twice).",
                    parameters: {
                      type: "object",
                      properties: {
                        layout: {
                          type: "string",
                          enum: ["full", "pip"],
                          description: "How V2 B-roll clips display over V1 (default 'full' cutaway).",
                        },
                        max_cutaways: {
                          type: "number",
                          description: "Maximum number of V2 B-roll clips to insert (1..8, default 5).",
                        },
                      },
                      additionalProperties: false,
                    },
                  },
                },
              ]
            : []),
          {
            type: "function" as const,
            function: {
              name: "find_and_fork_highlights",
              description:
                "Analyze the timeline to rank the top 2–3 highlight windows by speech hooks, audio energy peaks, and visual quality. Optionally fork the top (or chosen) highlight immediately into a new timeline branch (e.g., a 9:16 vertical Short).",
              parameters: {
                type: "object",
                properties: {
                  count: {
                    type: "number",
                    description: "Number of highlight candidates to find (1..4, default 3).",
                  },
                  target_duration_sec: {
                    type: "number",
                    description: "Ideal length of each highlight window in seconds (default 15).",
                  },
                  fork_top_as_short: {
                    type: "boolean",
                    description:
                      "If true, immediately fork the #1 ranked highlight into a new branch.",
                  },
                  vertical_9x16: {
                    type: "boolean",
                    description:
                      "When forking, auto-reframe the forked branch to 1080x1920 vertical 9:16 (default true).",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
    ...(hasVisualClipsOrAssets
      ? [
          {
            type: "function" as const,
            function: {
              name: "polish_pacing",
              description:
                "Align V1 cuts to musical drops and beat grids, add subtle J-cut dialogue leads between spoken clips, and smooth pacing rhythm automatically.",
              parameters: {
                type: "object",
                properties: {
                  snap_to_beats: {
                    type: "boolean",
                    description: "Also snap cuts gently to detected music beats (default true).",
                  },
                  add_source_credits: {
                    type: "boolean",
                    description: "Also add subtle corner fx.sourceCredit overlays for externally sourced/CC media (default false).",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
    // ── 3. SURGICAL TIMELINE PATCH TOOLS ────────────────────────────────────
    {
      type: "function",
      function: {
        name: "edit_video_clips",
        description:
          "Surgically add, update, split, reorder, duplicate, detach audio from, or remove video clips WITHOUT rewriting untouched clips. Always keep existing clip IDs when updating. Use this for building cuts, trimming durations, changing source_in, setting transitions, speed, motion, color, layout (V2 PiP/split), j_cut_sec, or dynamic VFX (camera_shake, rgb_glitch, light_leak, zoom_punch, blur, reverse, flip_h, freeze_frame).",
        parameters: {
          type: "object",
          properties: {
            ops: {
              type: "array",
              description: "Ordered list of clip operations to apply.",
              items: {
                type: "object",
                properties: {
                  op: {
                    type: "string",
                    enum: ["add", "update", "batch_update", "remove", "split", "reorder", "duplicate", "detach_audio", "replace_all_v1"],
                  },
                  id: { type: "string", description: "Clip ID (required for update/remove/duplicate/detach_audio; optional for add/split)." },
                  clip_ids: {
                    type: "array",
                    items: { type: "string" },
                    description: "For op='batch_update': optional explicit clip IDs to patch.",
                  },
                  filter: {
                    type: "string",
                    enum: ["all", "sourced_broll", "non_speech"],
                    description: "For op='batch_update': target all clips on track, only sourced stock/YouTube B-roll, or all non-speech clips (e.g. mute all B-roll in 1 call).",
                  },
                  asset_id: { type: "string", description: "Valid Media Bin asset_id (required for add)." },
                  track: { type: "number", description: "Track number: 1 for main V1, 2+ for upper V2/V3/V4 B-roll, PiP, split-screen, or adjustment layers." },
                  timeline_start: { type: "number", description: "Start time in seconds (required for V2+ or split time)." },
                  duration: { type: "number", description: "Clip duration in seconds (0.5..60)." },
                  source_in: { type: "number", description: "Offset into source video in seconds." },
                  label: { type: "string" },
                  motion: {
                    description:
                      "Preset string ('zoom_in'|'zoom_out'|'pan_left'|'pan_right'|'static') OR object {start_scale,end_scale,start_x,start_y,end_x,end_y,easing}.",
                    anyOf: [
                      {
                        type: "string",
                        enum: ["zoom_in", "zoom_out", "pan_left", "pan_right", "static"],
                      },
                      {
                        type: "object",
                        properties: {
                          start_scale: { type: "number" },
                          end_scale: { type: "number" },
                          start_x: { type: "number" },
                          start_y: { type: "number" },
                          end_x: { type: "number" },
                          end_y: { type: "number" },
                          easing: { type: "string", enum: [...EASING_ENUM] },
                        },
                      },
                    ],
                  },
                  transition_in: {
                    type: "string",
                    enum: [...TRANSITION_ENUM],
                  },
                  transition_sec: { type: "number" },
                  speed: { type: "number", description: "Playback speed 0.25..4.0." },
                  smooth_slowmo: {
                    type: "boolean",
                    description: "Enable smooth frame-blended slow motion when speed < 0.85 or using slow speed_ramp.",
                  },
                  volume: { type: "number", description: "Clip audio volume 0..1.5." },
                  j_cut_sec: { type: "number", description: "J-cut dialogue lead-in seconds (0..1.0)." },
                  opacity: { type: "number", description: "Layer opacity 0..1 (default 1.0)." },
                  rotation_deg: { type: "number", description: "Rotation angle in degrees (-360..360)." },
                  blend_mode: {
                    type: "string",
                    enum: ["normal", "screen", "multiply", "overlay", "lighten"],
                  },
                  crop: {
                    type: "object",
                    properties: {
                      top: { type: "number" },
                      right: { type: "number" },
                      bottom: { type: "number" },
                      left: { type: "number" },
                    },
                  },
                  mask: {
                    type: "object",
                    properties: {
                      shape: { type: "string", enum: ["none", "rounded_rect", "circle", "split_feather"] },
                      radius: { type: "number" },
                      feather: { type: "number" },
                    },
                  },
                  chroma_key: {
                    type: "object",
                    properties: {
                      enabled: { type: "boolean" },
                      color_hex: { type: "string", description: "Key hex color, e.g. '#00b140' for green screen." },
                      similarity: { type: "number", description: "Match tolerance 0.05..0.5 (default 0.22)." },
                      blend: { type: "number", description: "Edge feather 0..0.3 (default 0.08)." },
                    },
                  },
                  color: {
                    type: "object",
                    properties: {
                      brightness: { type: "number" },
                      contrast: { type: "number" },
                      saturation: { type: "number" },
                      temperature: { type: "number", description: "Warm (+1) / Cool (-1) white balance." },
                      tint: { type: "number", description: "Magenta (+1) / Green (-1) tint." },
                      exposure: { type: "number", description: "Exposure (-1..+1)." },
                      highlights: { type: "number" },
                      shadows: { type: "number" },
                      lut_preset: {
                        type: "string",
                        enum: ["none", "kodak_2383", "fuji_eternal", "cine_teal", "muted_doc", "pastel_film", "high_contrast_bw"],
                      },
                      lut_path: { type: "string" },
                    },
                  },
                  layout: {
                    type: "string",
                    enum: ["full", "pip", "split_left", "split_right", "split_top", "split_bottom"],
                  },
                  reverse: { type: "boolean" },
                  flip_h: { type: "boolean" },
                  freeze_frame: { type: "boolean" },
                  blur: { type: "number" },
                  camera_shake: { type: "number" },
                  rgb_glitch: { type: "number" },
                  light_leak: { type: "boolean" },
                  zoom_punch: { type: "boolean" },
                  stabilize: { type: "boolean", description: "1-click handheld video stabilization (deshake)." },
                  alternatives: { type: "array", items: { type: "string" } },
                  insert_index: { type: "number", description: "Optional 0-based position in V1 for add/reorder." },
                  split_at_sec: { type: "number", description: "Timeline timestamp (seconds) for op='split'." },
                  order_ids: { type: "array", items: { type: "string" }, description: "For op='reorder': full ordered list of V1 clip IDs." },
                  clips: {
                    type: "array",
                    description: "For op='replace_all_v1': full sequence of new V1 clips when assembling a brand-new cut from scratch.",
                    items: { type: "object" },
                  },
                },
                required: ["op"],
              },
            },
            repack_v1: {
              type: "boolean",
              description: "Contiguously repack V1 clips with zero black gaps after edits (default true).",
            },
          },
          required: ["ops"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "edit_overlays",
        description:
          "Surgically add, update, or remove overlays & programmatic motion graphics (titles, lower thirds, callouts, stingers, VFX, or custom_canvas using built-in fx.* helpers like fx.chapterCard, fx.diagonalSplit, fx.comparisonBars, fx.processFlow, fx.mapRoute, fx.stinger, fx.vfx, fx.photoStack, fx.browserWindow, fx.terminalCard, fx.bentoGrid, fx.kineticTitle, fx.subtitleBar, fx.dataChart). Untouched overlays remain completely intact.",
        parameters: {
          type: "object",
          properties: {
            ops: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  op: {
                    type: "string",
                    enum: ["add", "update", "remove", "duplicate", "clear", "import_subtitles"],
                  },
                  id: { type: "string" },
                  asset_id: {
                    type: "string",
                    description: "For op='import_subtitles': Media Bin data asset ID of an attached .srt/.vtt file.",
                  },
                  cues: {
                    type: "array",
                    description: "For op='import_subtitles': explicit timed subtitle cues [{start, end, text}].",
                    items: {
                      type: "object",
                      properties: {
                        start: { type: "number" },
                        end: { type: "number" },
                        text: { type: "string" },
                      },
                      required: ["start", "end", "text"],
                    },
                  },
                  replace_existing: {
                    type: "boolean",
                    description: "For op='import_subtitles': replace existing subtitle overlays (default true).",
                  },
                  kind: {
                    type: "string",
                    enum: [
                      "title",
                      "subtitle",
                      "lower_third",
                      "callout",
                      "spotlight",
                      "stat_counter",
                      "kinetic_intro",
                      "stinger_wipe",
                      "chapter_bumper",
                      "route_progress",
                      "viewfinder",
                      "custom_canvas",
                      "privacy_blur",
                    ],
                  },
                  timeline_start: { type: "number" },
                  duration: { type: "number" },
                  text: { type: "string" },
                  subtext: { type: "string" },
                  x: { type: "number" },
                  y: { type: "number" },
                  font_size: { type: "number" },
                  color: { type: "string" },
                  bg_color: { type: "string" },
                  accent_color: { type: "string" },
                  animation: { type: "string", enum: ["fade", "slide_up", "pop", "typewriter"] },
                  box_width: { type: "number" },
                  box_height: { type: "number" },
                  privacy_style: {
                    type: "string",
                    enum: ["pixelate", "gaussian", "solid"],
                    description: "Redaction style for kind='privacy_blur' (default 'pixelate').",
                  },
                  blur_strength: {
                    type: "number",
                    description: "Normalized blur/pixelation intensity 0.1..1.0 for kind='privacy_blur' (default 0.65).",
                  },
                  motion_track: {
                    type: "array",
                    description: "Optional clip-local tracking keyframes [{time_sec, x, y, box_width?, box_height?}] for kind='privacy_blur'.",
                    items: {
                      type: "object",
                      properties: {
                        time_sec: { type: "number" },
                        x: { type: "number" },
                        y: { type: "number" },
                        box_width: { type: "number" },
                        box_height: { type: "number" },
                      },
                      required: ["time_sec", "x", "y"],
                    },
                  },
                  render_code: {
                    type: "string",
                    description:
                      "Pure deterministic Canvas2D JS body receiving (ctx,w,h,t,dur,p,accent,fx). Use concise fx.* helpers or author original choreographed motion-design scenes with physics, typography, geometry, data, or UI primitives tailored to the user's brief.",
                  },
                },
                required: ["op"],
              },
            },
          },
          required: ["ops"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "set_keyframes",
        description:
          "Choreograph multi-point keyframed animation over time on a video clip (scale, x, y, rotation_deg, opacity, blur) OR an audio clip (volume_keyframes for music swells). Use this for multi-stop screen-demo zooms, smooth fade-ins/outs, floating PiP movement, or dynamic audio swells.",
        parameters: {
          type: "object",
          properties: {
            clip_id: { type: "string", description: "Target video clip ID (mutually exclusive with audio_id)." },
            audio_id: { type: "string", description: "Target audio clip ID for volume_keyframes automation." },
            scale: KEYFRAME_ARRAY_SCHEMA,
            x: KEYFRAME_ARRAY_SCHEMA,
            y: KEYFRAME_ARRAY_SCHEMA,
            rotation_deg: KEYFRAME_ARRAY_SCHEMA,
            opacity: KEYFRAME_ARRAY_SCHEMA,
            blur: KEYFRAME_ARRAY_SCHEMA,
            volume_keyframes: KEYFRAME_ARRAY_SCHEMA,
            clear: { type: "boolean", description: "If true, clear all keyframes on the target clip." },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "add_or_update_motion_template",
        description:
          "Create or update one or many typed MOGRT-style Motion Graphic Templates (chapter_card, diagonal_split, comparison_bars, process_flow, map_route, bento_grid, browser_window, terminal_card, photo_stack, kinetic_title, or svg_draw_on) in a SINGLE call. Pass either single-template fields OR an `ops` array to batch multiple templates at once!",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "Optional existing overlay ID to update (omit to add a new template)." },
            template_id: {
              type: "string",
              enum: [...MOTION_TEMPLATE_IDS],
            },
            timeline_start: { type: "number" },
            duration: { type: "number" },
            text: { type: "string", description: "Short readable timeline pill label." },
            accent_color: { type: "string" },
            props: {
              type: "object",
              description:
                "Exact template properties by template_id: chapter_card={num, title, eyebrow, subtitle?, theme?, accentColor?, backdropDim?, showRadar?}; diagonal_split={leftTitle, leftEyebrow?, leftSubtitle?, leftAssetId?, rightTitle, rightEyebrow?, rightSubtitle?, rightAssetId?, centerBadge?, angleDeg?, inactiveSide?}; comparison_bars={title, subtitle?, source?, theme?, accentColor?, backdropDim?, items:[{label, value, unit?, sublabel?, highlight?}]}; process_flow={title, subtitle?, theme?, accentColor?, backdropDim?, showDots?, steps:[{num?, title, subtitle?, connector?, highlight?}]}; map_route={title, lat, lon, zoom, mapStyle, accentColor?, theme?, points:[{x, y, label}]}; bento_grid={cols?, theme?, cards:[{badge?, metric?, title, subtitle?, accent?, highlight?}]}; browser_window={title, url, assetId?, badge?, theme?, accentColor?}; terminal_card={title, lines:string[], accentColor?, charsPerSec?}; photo_stack={showTape?, cardW?, cardH?, spread?, cards:[{assetId, title?, caption?, angleDeg?}]}; kinetic_title={headline, subline?, highlightWord?, accentColor?, align?}; svg_draw_on={label, sublabel?, strokeColor?, strokeWidth?, fillResolve?, backdropDim?, paths:string[]}.",
            },
            ops: {
              type: "array",
              description: "Batch mode: create or update multiple motion templates in one tool call.",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  template_id: {
                    type: "string",
                    enum: [...MOTION_TEMPLATE_IDS],
                  },
                  timeline_start: { type: "number" },
                  duration: { type: "number" },
                  text: { type: "string" },
                  accent_color: { type: "string" },
                  props: { type: "object" },
                },
                required: ["template_id"],
              },
            },
          },
          additionalProperties: false,
        },
      },
    },
    ...(hasVisualClipsOrAssets
      ? [
          {
            type: "function" as const,
            function: {
              name: "apply_speed_ramp",
              description:
                "Apply a smooth Premiere/CapCut-style variable Speed Ramp (time remapping) to a video clip — e.g. 'beat_drop' (fast 2.8x slamming into 0.4x slow-mo), 'hero_slowmo' (fast->slow->fast), 'fast_in', 'fast_out', 'none' (clear), or custom control points [{time_sec, value, easing}].",
              parameters: {
                type: "object",
                properties: {
                  clip_id: { type: "string" },
                  preset: {
                    type: "string",
                    enum: ["none", "hero_slowmo", "beat_drop", "fast_in", "fast_out", "custom"],
                  },
                  points: {
                    type: "array",
                    description: "Optional custom speed curve points [{time_sec, value (0.25..4.0), easing}].",
                    items: {
                      type: "object",
                      properties: {
                        time_sec: { type: "number" },
                        value: { type: "number" },
                        easing: { type: "string", enum: [...EASING_ENUM] },
                      },
                      required: ["time_sec", "value"],
                    },
                  },
                  smooth_slowmo: {
                    type: "boolean",
                    description: "Enable frame-blended slow-motion smoothing for smooth slow-mo playback.",
                  },
                },
                required: ["clip_id"],
                additionalProperties: false,
              },
            },
          },
          {
            type: "function" as const,
            function: {
              name: "add_adjustment_layer",
              description:
                "Add a Premiere/After Effects style Adjustment Layer on an upper video track (V2/V3) that applies a color grade, Film LUT, blur, or warm light leak across ALL underlying clips during [timeline_start, timeline_start + duration] — ideal for flashbacks, act mood shifts, or dream sequences.",
              parameters: {
                type: "object",
                properties: {
                  timeline_start: { type: "number" },
                  duration: { type: "number" },
                  track: { type: "number", description: "Upper track number (default 3 so it sits above V2 B-roll)." },
                  label: { type: "string" },
                  opacity: { type: "number", description: "Effect intensity 0..1 (default 1.0)." },
                  blur: { type: "number" },
                  light_leak: { type: "boolean" },
                  color: {
                    type: "object",
                    properties: {
                      brightness: { type: "number" },
                      contrast: { type: "number" },
                      saturation: { type: "number" },
                      temperature: { type: "number" },
                      tint: { type: "number" },
                      exposure: { type: "number" },
                      highlights: { type: "number" },
                      shadows: { type: "number" },
                      lut_preset: {
                        type: "string",
                        enum: ["none", "kodak_2383", "fuji_eternal", "cine_teal", "muted_doc", "pastel_film", "high_contrast_bw"],
                      },
                    },
                  },
                },
                required: ["timeline_start", "duration"],
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
    {
      type: "function",
      function: {
        name: "edit_audio_and_style",
        description:
          "Update audio tracks (A1 VO, A2 BGM, A3+ SFX/Ambience — volume, fades, source_in, duck_under_speech, volume_keyframes), global film finishing (color_look, lut_preset, lut_path, letterbox, vignette, film_grain, chapter_bar, sound_fx, voice_enhance), track mute/lock states, and timeline markers.",
        parameters: {
          type: "object",
          properties: {
            style: {
              type: "object",
              properties: {
                color_look: {
                  type: "string",
                  enum: ["natural", "warm_golden", "cool_cinema", "teal_orange", "noir_bw"],
                },
                lut_preset: {
                  type: "string",
                  enum: ["none", "kodak_2383", "fuji_eternal", "cine_teal", "muted_doc", "pastel_film", "high_contrast_bw"],
                },
                lut_path: { type: "string" },
                letterbox: { type: "boolean" },
                vignette: { type: "boolean" },
                film_grain: { type: "number" },
                chapter_bar: { type: "boolean" },
                sound_fx: { type: "boolean" },
                voice_enhance: { type: "boolean" },
              },
            },
            audio_ops: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  op: { type: "string", enum: ["add", "update", "remove", "split", "duplicate"] },
                  id: { type: "string" },
                  asset_id: { type: "string" },
                  track: { type: "number", description: "1 = Voiceover/Dialogue, 2 = Music/BGM, 3+ = SFX/Ambience." },
                  timeline_start: { type: "number" },
                  split_at_sec: { type: "number", description: "For op='split': timeline timestamp in seconds." },
                  duration: { type: "number" },
                  source_in: { type: "number" },
                  volume: { type: "number" },
                  fade_in: { type: "number" },
                  fade_out: { type: "number" },
                  duck_under_speech: { type: "boolean" },
                },
                required: ["op"],
              },
            },
            marker_ops: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  op: { type: "string", enum: ["add", "update", "remove"] },
                  id: { type: "string" },
                  time: { type: "number" },
                  label: { type: "string" },
                  kind: { type: "string" },
                },
                required: ["op"],
              },
            },
            track_states: {
              type: "object",
              description:
                "Optional map of track keys (e.g. 'V1', 'V2', 'V3', 'A1', 'A2', 'A3') to { muted?: boolean, locked?: boolean } to mute/unmute or lock tracks.",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "manage_branches",
        description:
          "List timeline branches, create a named alternate cut branch (e.g. 'director-cut', 'short-teaser'), or switch the active branch without overwriting 'main'.",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list", "create", "switch"] },
            branch_name: { type: "string", description: "Target branch name (required for create/switch)." },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
    },
  ];

  // Host-backed multimodal / synthesis / scouting tools (only advertised when host provides them!)
  if (ctx.hosts?.captureFrames) {
    tools.push({
      type: "function",
      function: {
        name: "inspect_preview_frames",
        description:
          "Render and visually inspect 1–6 composited frames from the current working timeline at exact timestamps. Call this after creating complex motion graphics or layouts to verify typography legibility, framing, and alignment — or pass a tight 3–4 frame motion burst (e.g. 0.06s apart) across a fast action beat to inspect easing, squash/stretch, and transitions.",
        parameters: {
          type: "object",
          properties: {
            timestamps: {
              type: "array",
              items: { type: "number" },
              description: "1 to 6 timestamps in seconds (e.g. [1.2, 4.5, 9.0] or a motion burst [0.75, 0.81, 0.87, 0.95]).",
            },
          },
          required: ["timestamps"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.synthesizeVoiceover) {
    tools.push({
      type: "function",
      function: {
        name: "synthesize_voiceover",
        description:
          "Synthesize broadcast-EQ spoken voiceover (TTS) onto track A1 VO, automatically duck A2 background music, and sync V1 cuts + subtitles to the exact measured speech cues. Budget ~4.2 Chinese chars/sec or ~2.4 English words/sec.",
        parameters: {
          type: "object",
          properties: {
            voice: { type: "string", description: "Optional voice name or 'auto'." },
            speed: { type: "number", description: "Optional speaking rate (0.8..1.3, default 1.0)." },
            segments: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  start_sec: { type: "number" },
                  text: { type: "string" },
                },
                required: ["start_sec", "text"],
              },
              description: "Ordered narration cues aligned with scene starts.",
            },
          },
          required: ["segments"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.synthesizeSfx) {
    tools.push({
      type: "function",
      function: {
        name: "synthesize_sfx",
        description:
          "Synthesize a crisp 48kHz stereo procedural SFX / Foley audio stem locked to exact timeline timestamps and place it on Track A3 (SFX) so sound punctuation matches your visual beats, transitions, or interactions.",
        parameters: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Short stem name describing the SFX layer.",
            },
            duration_sec: {
              type: "number",
              description: "Optional total stem duration in seconds (auto-extends past last cue if omitted).",
            },
            volume: {
              type: "number",
              description: "Track volume 0.1..1.2 (default 0.85).",
            },
            cues: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  time_sec: { type: "number", description: "Exact timeline timestamp in seconds." },
                  kind: {
                    type: "string",
                    enum: [
                      "bounce",
                      "boing",
                      "thump",
                      "sub_hit",
                      "pop",
                      "morph",
                      "tick",
                      "click",
                      "key_tap",
                      "ui_click",
                      "whoosh",
                      "wipe",
                      "riser",
                      "swell",
                      "chime",
                      "resolve",
                      "glitch",
                      "shutter",
                      "page_turn",
                      "room_tone",
                    ],
                    description:
                      "Acoustic voice: bounce/boing (elastic impact), thump/sub_hit (deep sub impact), pop/morph (soft resonant pop), tick/click (crisp percussive click), key_tap/ui_click (tactile tap/click), whoosh/wipe (air sweep), riser/swell (ascending tension swell), chime/resolve (harmonic resolve chord), glitch (digital micro-burst), shutter (mechanical camera click), page_turn (textured paper/card sweep), room_tone (ultra-soft studio ambience bed).",
                  },
                  pitch: { type: "number", description: "Pitch multiplier 0.5..2.0 (default 1.0; increase slightly on successive smaller bounces)." },
                  gain: { type: "number", description: "Cue loudness 0.1..1.2 (default 0.85; decrease on damped bounces)." },
                  duration_sec: { type: "number", description: "Optional custom cue length in seconds (useful for risers/whooshes)." },
                  pan: { type: "number", description: "Stereo pan -1 (left) to +1 (right), default 0." },
                },
                required: ["time_sec", "kind"],
              },
              description: "Ordered list of frame-accurate SFX cues matching visual impacts and transitions.",
            },
            room_reverb: {
              type: "number",
              description: "Optional stereo room-glue reverb wet mix 0..0.55 (default 0.14; set 0 for bone-dry clicks).",
            },
          },
          required: ["cues"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.indexProjectMedia) {
    tools.push({
      type: "function",
      function: {
        name: "index_project_media",
        description:
          "Visually screen unindexed Media Bin photos & videos using timestamped contact sheets to log Film Dailies (usability verdict: hero/usable/marginal/reject, editorial_role, shot_scale, camera_motion, hook_score, safe_zone, and grounded best_windows sub-clips). ALWAYS call this first whenever unindexed_visual_count > 0 and you are selecting, assembling, or designing cuts from raw media.",
        parameters: {
          type: "object",
          properties: {
            asset_ids: {
              type: "array",
              items: { type: "string" },
              description: "Optional subset of asset_ids to index; omit to index all unindexed media.",
            },
            include_keyframes: {
              type: "boolean",
              description: "Whether to log temporal contact-sheet frames & best sub-clips for videos (default true).",
            },
          },
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.inspectAssetFrames) {
    tools.push({
      type: "function",
      function: {
        name: "inspect_asset_frames",
        description:
          "Source Monitor: visually inspect a raw Media Bin video or photo BEFORE placing it on the timeline. Extracts a crisp labeled contact sheet (2–9 frames) across the full clip or zoomed into a specific [start_sec .. end_sec] window so you can verify focus, watermarks, exact action beats, and precision source_in cut points.",
        parameters: {
          type: "object",
          properties: {
            asset_id: {
              type: "string",
              description: "Media Bin asset ID (e.g. 'v03' or 'p01').",
            },
            start_sec: {
              type: "number",
              description: "Optional start of time window inside the raw video (default 0).",
            },
            end_sec: {
              type: "number",
              description: "Optional end of time window inside the raw video (omit or 0 for full duration).",
            },
            count: {
              type: "integer",
              description: "Number of frames in the contact sheet (2–9, default 6).",
            },
          },
          required: ["asset_id"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.transcribeAssets) {
    tools.push({
      type: "function",
      function: {
        name: "transcribe_assets",
        description:
          "Transcribe spoken dialogue/narration on raw Media Bin clips (auto-targets speech-bearing clips when asset_ids is omitted) and detect repeated takes (take_group) so you know what is said in each take and can pick the cleanest delivery.",
        parameters: {
          type: "object",
          properties: {
            asset_ids: {
              type: "array",
              items: { type: "string" },
              description: "Optional subset of video/audio asset_ids to transcribe; omit to transcribe all untranstcribed speech clips.",
            },
          },
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.readDataAsset && hasDataAssets) {
    tools.push({
      type: "function",
      function: {
        name: "read_data_asset",
        description:
          "Read, paginate, search, or parse subtitle cues from the FULL contents of an attached data/document asset (CSV, JSON, MD, TXT, PDF, DOCX, SRT, VTT) without 4KB truncation.",
        parameters: {
          type: "object",
          properties: {
            asset_id: { type: "string", description: "Data asset ID (e.g. 'd01')." },
            start_line: { type: "integer", description: "1-based start line (default 1)." },
            limit: { type: "integer", description: "Max lines to return (default 120, max 300)." },
            query: { type: "string", description: "Optional case-insensitive filter substring to search matching lines." },
            parse_subtitles: {
              type: "boolean",
              description: "If true (or if file is .srt/.vtt), also parse and return timed subtitle cues [{start, end, text}].",
            },
          },
          required: ["asset_id"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.browseLocalFolder) {
    tools.push({
      type: "function",
      function: {
        name: "browse_local_folder",
        description:
          "List supported media & document files inside a local folder path the user explicitly mentioned (read-only; blocks sensitive OS/key directories). Follow up with import_local_media to bring chosen files into the project.",
        parameters: {
          type: "object",
          properties: {
            dir_path: {
              type: "string",
              description: "Absolute or ~/ folder path (e.g. '~/Movies/ProjectFootage').",
            },
          },
          required: ["dir_path"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.importLocalMedia) {
    tools.push({
      type: "function",
      function: {
        name: "import_local_media",
        description:
          "Import specific local video, photo, audio, or document files (from browse_local_folder or user-given paths) into the active project with full Rust signal & keyframe indexing. Returns the newly created asset IDs.",
        parameters: {
          type: "object",
          properties: {
            paths: {
              type: "array",
              items: { type: "string" },
              description: "Up to 20 local file paths to import into the project.",
            },
          },
          required: ["paths"],
          additionalProperties: false,
        },
      },
    });
  }

  if (ctx.hosts?.scoutMedia) {
    tools.push({
      type: "function",
      function: {
        name: "scout_online_media",
        description:
          "Search and import online video clips, archival/reference photos, background music (BGM), or sound effects (SFX) into the Media Bin when the user asks for media that isn't in their local project yet. Supports BOTH generic scenic B-roll (search_mode='stock_broll') AND specific named subjects such as games, films, shows, software/products, landmarks, or historical events (search_mode='named_subject'). Prefer kind='video' for dynamic scenes or named media subjects (reserve kind='photo' for archival/editorial stills, static portraits, or explicit photo requests). NEVER replace a specific named subject with unrelated generic stock proxies — keep the exact subject name verbatim in query and set search_mode='named_subject'. Returns newly imported asset_ids (with visual_caption and lighting tags) you can immediately place on the timeline.",
        parameters: {
          type: "object",
          properties: {
            tasks: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: ["audio_bgm", "audio_sfx", "video", "photo"] },
                  query: {
                    type: "string",
                    description:
                      "Concise search keywords preserving exact named subjects/proper nouns verbatim when searching specific works, places, or products (e.g. '<Title> <Location> gameplay cutscene' or '<Product> official demo', never generic stock substitutes).",
                  },
                  role: { type: "string", description: "How this asset will be used in the cut (include the exact subject name)." },
                  orientation: { type: "string", enum: ["landscape", "portrait"] },
                  search_mode: {
                    type: "string",
                    enum: ["stock_broll", "named_subject"],
                    description:
                      "Use 'named_subject' for any specific named game, film, anime, show, product, landmark, person, or event; use 'stock_broll' only for generic scenery, lifestyle, or mood footage.",
                  },
                },
                required: ["kind", "query", "role"],
              },
            },
          },
          required: ["tasks"],
          additionalProperties: false,
        },
      },
    });
  }

  // ── AI-NATIVE WORKFLOW TOOLS ──────────────────────────────────────────────
  if (hasVideoAssets) {
    tools.push({
      type: "function",
      function: {
        name: "assemble_best_takes",
        description:
          "Cluster repeated spoken/narrated video takes by transcript similarity or take_group metadata, score each take transparently on filler words, pauses/stutters, speaking pace, and visual clarity, assemble the winning takes onto Track V1 with runner-ups in alternatives, and generate 1-click A/B DuelCards.",
        parameters: {
          type: "object",
          properties: {
            asset_ids: {
              type: "array",
              items: { type: "string" },
              description: "Optional subset of video asset IDs to evaluate (defaults to all video assets in the Media Bin).",
            },
            include_duel_cards: {
              type: "boolean",
              description: "Generate 1-click A/B DuelCards comparing the top two takes per multi-take group (default true).",
            },
          },
          additionalProperties: false,
        },
      },
    });
  }

  tools.push({
    type: "function",
    function: {
      name: "localize_timeline",
      description:
        "Localize and dub the timeline into another language without overwriting the active branch. Call mode='extract' (read-only) first to list all translatable overlays and spoken dialogue segments with duration budgets, then call mode='apply' to fork a clean language branch (e.g. 'dub-en'), apply translated overlay text/template_props, and optionally synthesize localized A1 voiceover and word captions.",
      parameters: {
        type: "object",
        properties: {
          mode: {
            type: "string",
            enum: ["extract", "apply"],
            description: "'extract' (read-only) inspects translatable overlays and spoken segments; 'apply' forks a localized branch and applies translations.",
          },
          language: {
            type: "string",
            description: "Target language code or name for mode='apply' (e.g. 'en', 'ja', 'es', 'zh-CN').",
          },
          branch_name: {
            type: "string",
            description: "Optional custom branch name override for mode='apply' (defaults to 'dub-<language>').",
          },
          overlay_translations: {
            type: "array",
            description: "Translated overlay text patches matching overlay_id values from mode='extract'.",
            items: {
              type: "object",
              properties: {
                overlay_id: { type: "string" },
                text: { type: "string" },
                subtext: { type: "string" },
                template_props: {
                  type: "object",
                  additionalProperties: { type: "string" },
                },
              },
              required: ["overlay_id"],
            },
          },
          voiceover_segments: {
            type: "array",
            description: "Optional translated spoken segments to synthesize onto Track A1 in the localized branch.",
            items: {
              type: "object",
              properties: {
                timeline_start: { type: "number" },
                target_duration_sec: { type: "number" },
                text: { type: "string" },
                voice: { type: "string" },
                speed: { type: "number" },
              },
              required: ["timeline_start", "text"],
            },
          },
          generate_captions: {
            type: "boolean",
            description: "Generate word-synced captions in the localized branch when localized speech exists (default true).",
          },
          caption_style: {
            type: "string",
            enum: ["clean", "pop", "cinema"],
            description: "Caption preset style when generate_captions is true (default 'clean').",
          },
        },
        required: ["mode"],
        additionalProperties: false,
      },
    },
  });

  if (
    ctx.hosts?.analyzeReferenceVideo ||
    ctx.hosts?.listStyleRecipes ||
    ctx.hosts?.saveStyleRecipe
  ) {
    tools.push({
      type: "function",
      function: {
        name: "analyze_reference_video",
        description:
          "Inspect a local reference video's objective pacing, shot lengths, luminance/color profile, audio cadence, and visual contact sheet (read-only), or list/save reusable StyleBlueprint recipes so structural editing rhythms can be transferred onto the user's own footage without copying reference content.",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["analyze", "list_recipes", "save_recipe"],
              description: "'analyze' (default) extracts metrics + contact sheet from file_path; 'list_recipes' lists saved blueprints; 'save_recipe' persists a blueprint.",
            },
            file_path: {
              type: "string",
              description: "Local path to the reference video file (required for action='analyze').",
            },
            max_frames: {
              type: "integer",
              description: "Number of frames to sample into the reference contact sheet (default 9, range 3..12).",
            },
            recipe_name: {
              type: "string",
              description: "Human-readable name for the StyleBlueprint when saving.",
            },
            editorial_notes: {
              type: "object",
              description: "Genre-neutral structural observations extracted from the reference video.",
              properties: {
                pacing_summary: { type: "string" },
                framing_and_layout: { type: "string" },
                typography_style: { type: "string" },
                color_and_lighting: { type: "string" },
                audio_and_rhythm: { type: "string" },
                do_not_copy: { type: "string" },
              },
              additionalProperties: false,
            },
            tags: {
              type: "array",
              items: { type: "string" },
            },
            fingerprint: {
              type: "object",
              description: "Optional explicit ReferenceVideoFingerprint payload for action='save_recipe' (defaults to last analyzed video in this session).",
            },
          },
          additionalProperties: false,
        },
      },
    });
  }

  if (hasVisualClipsOrAssets) {
    tools.push({
      type: "function",
      function: {
        name: "detect_and_redact_privacy",
        description:
          "Two-step visual privacy redaction workflow: call mode='sample' (read-only) to inspect raw asset or composited timeline frames and locate sensitive regions (faces, license plates, emails, API keys, personal screens), then call mode='apply' with normalized 0..1 boxes (and optional motion tracks) to place privacy_blur overlays.",
        parameters: {
          type: "object",
          properties: {
            mode: {
              type: "string",
              enum: ["sample", "apply"],
              description: "'sample' (read-only) captures frames for visual inspection; 'apply' adds privacy_blur overlays to the timeline.",
            },
            asset_id: {
              type: "string",
              description: "Optional Media Bin asset ID to sample directly in mode='sample' (omit to sample the composited timeline).",
            },
            start_sec: { type: "number", description: "Optional start timestamp in seconds for mode='sample'." },
            end_sec: { type: "number", description: "Optional end timestamp in seconds for mode='sample'." },
            count: { type: "integer", description: "Number of frames to sample in mode='sample' (default 4 timeline / 6 asset)." },
            regions: {
              type: "array",
              description: "Normalized redaction regions for mode='apply' (center x/y and box_width/box_height in 0..1).",
              items: {
                type: "object",
                properties: {
                  label: { type: "string" },
                  start_sec: { type: "number" },
                  end_sec: { type: "number" },
                  x: { type: "number" },
                  y: { type: "number" },
                  box_width: { type: "number" },
                  box_height: { type: "number" },
                  style: { type: "string", enum: ["pixelate", "gaussian", "solid"] },
                  strength: { type: "number", description: "Normalized intensity 0.1..1.0 (default 0.65)." },
                  track: {
                    type: "array",
                    description: "Optional clip-local motion tracking keyframes [{time_sec, x, y, box_width?, box_height?}].",
                    items: {
                      type: "object",
                      properties: {
                        time_sec: { type: "number" },
                        x: { type: "number" },
                        y: { type: "number" },
                        box_width: { type: "number" },
                        box_height: { type: "number" },
                      },
                      required: ["time_sec", "x", "y"],
                    },
                  },
                },
                required: ["label", "start_sec", "end_sec", "x", "y", "box_width", "box_height"],
              },
            },
            replace_existing: {
              type: "boolean",
              description: "If true in mode='apply', remove existing privacy_blur overlays before applying new regions (default false).",
            },
          },
          required: ["mode"],
          additionalProperties: false,
        },
      },
    });
  }

  // Co-Pilot dialogue tools (ONLY when autonomy === "copilot" && !forceExecute)
  if (ctx.allowDialogue) {
    tools.push(
      {
        type: "function",
        function: {
          name: "ask_clarification",
          description:
            "Ask the user 1–2 concise visual multiple-choice questions BEFORE editing when their request is genuinely ambiguous (e.g., broad 'add animation' / 'make it cooler' without specifying style/layer). Always put your top recommendation at index 0 with recommended_reason.",
          parameters: {
            type: "object",
            properties: {
              reply: { type: "string", description: "1 friendly sentence in the user's language." },
              questions: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    question: { type: "string" },
                    options: { type: "array", items: { type: "string" } },
                    recommended_index: { type: "number" },
                    recommended_reason: { type: "string" },
                  },
                  required: ["question", "options"],
                },
              },
            },
            required: ["reply", "questions"],
            additionalProperties: false,
          },
        },
      },
      {
        type: "function",
        function: {
          name: "propose_direction",
          description:
            "Present a concrete multi-layer visual & animation blueprint for 1-click user approval before making a major stylistic overhaul or when the user asks to plan first.",
          parameters: {
            type: "object",
            properties: {
              reply: { type: "string", description: "1 friendly sentence in the user's language." },
              title: { type: "string" },
              style_summary: { type: "string" },
              animations: { type: "array", items: { type: "string" } },
              pacing_and_audio: { type: "string" },
              execution_prompt: {
                type: "string",
                description: "Self-contained instruction to execute this exact plan when approved.",
              },
            },
            required: ["reply", "title", "style_summary", "animations", "pacing_and_audio", "execution_prompt"],
            additionalProperties: false,
          },
        },
      }
    );
  }

  // Dynamic MCP tools from connected & enabled MCP connectors!
  const connectors = (ctx.hosts?.mcpConnectors ?? []).filter(
    (c) => c.enabled && c.status === "connected" && c.tools.length > 0
  );
  if (ctx.hosts?.callMcpTool) {
    for (const conn of connectors) {
      for (const t of conn.tools.slice(0, 12)) {
        tools.push({
          type: "function",
          function: {
            name: mcpSafeToolName(conn.id, t.name),
            description: `[MCP: ${conn.name}] ${t.description || t.name}`,
            parameters: {
              type: "object",
              properties: {
                args: {
                  type: "object",
                  description: "Arguments object to pass to the MCP tool.",
                },
              },
              additionalProperties: true,
            },
          },
        });
      }
    }
  }

  return tools;
}

