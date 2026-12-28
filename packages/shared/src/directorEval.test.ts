import { afterEach, describe, expect, it, vi } from "vitest";
import { detectRepeatedTakeGroups } from "./agent";
import {
  auditAudioMix,
  auditCustomCanvasCode,
  auditEditorialPacingAndOverlays,
  buildEditorialFlowSummary,
  buildSceneCaptionAlignmentSummary,
} from "./critic";
import { resetNativeToolsSupportCache, runDirectorAgentLoop } from "./directorLoop";
import { resolveEffectiveSettings, sanitizeAppSettings } from "./settings";
import type { AssetSignals, MediaAsset, OpenAiConfig, Project, Timeline } from "./types";

function makeBaseTimeline(width = 1920, height = 1080): Timeline {
  return {
    id: "tl_main",
    name: "main",
    width,
    height,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    color_look: "natural",
    lut_preset: "none",
    letterbox: false,
    vignette: false,
    film_grain: 0,
    chapter_bar: false,
    sound_fx: false,
    voice_enhance: false,
    markers: [],
    track_states: {},
  };
}

function makeSignals(overrides: Partial<AssetSignals> = {}): AssetSignals {
  return {
    sharpness: 82,
    brightness: 0.52,
    contrast: 0.55,
    saturation: 0.5,
    quality_score: 84,
    orientation: "landscape",
    scene_group: 1,
    culled: false,
    cull_reason: null,
    dominant_hex: "#445566",
    visual_caption: null,
    tags: [],
    speech_segments: [],
    beats: [],
    energy_curve: [],
    ...overrides,
  };
}

function makeAsset(
  overrides: Partial<Omit<MediaAsset, "signals">> & {
    id: string;
    filename: string;
    kind: MediaAsset["kind"];
    signals?: Partial<AssetSignals>;
  }
): MediaAsset {
  const { signals, ...rest } = overrides;
  return {
    path: `/tmp/eval/${overrides.filename}`,
    proxy_path: `/tmp/eval/proxies/${overrides.filename}`,
    thumb_path: `/tmp/eval/thumbs/${overrides.id}.jpg`,
    width: overrides.kind === "audio" || overrides.kind === "data" ? 0 : 1920,
    height: overrides.kind === "audio" || overrides.kind === "data" ? 0 : 1080,
    duration_sec: overrides.kind === "photo" || overrides.kind === "data" ? 0 : 14,
    fps: overrides.kind === "video" ? 30 : 0,
    has_audio: overrides.kind === "video" || overrides.kind === "audio",
    keyframes: [],
    ...rest,
    signals: makeSignals(signals),
  };
}

function makeSseTurn(chunks: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

const EVAL_CFG: OpenAiConfig = {
  baseUrl: "http://127.0.0.1:9999/v1",
  apiKey: "eval-key",
  model: "eval-director",
};

describe("End-to-End Director + Critic Eval Harness", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetNativeToolsSupportCache();
  });

  it("Scenario 1 — Messy Raw Vlog Dump: screens Film Dailies, skips rejects, picks best_windows, stabilizes shaky handheld, clean BGM mix", async () => {
    const project: Project = {
      version: 1,
      name: "Eval Vlog Dump",
      project_dir: "/tmp/eval_vlog.vproj",
      root_dir: "/tmp/eval_vlog",
      assets: [
        makeAsset({
          id: "v01",
          filename: "DJI_001_sunset_bridge.mp4",
          kind: "video",
          duration_sec: 16,
          signals: {
            sharpness: 92,
            brightness: 0.55,
            quality_score: 91,
            scene_group: 1,
            camera_stability: 89,
            audio_class: "ambient",
          },
        }),
        makeAsset({
          id: "v02",
          filename: "IMG_002_pocket_ground.mp4",
          kind: "video",
          duration_sec: 8,
          signals: {
            sharpness: 25,
            brightness: 0.14,
            quality_score: 28,
            scene_group: 2,
            camera_stability: 18,
            audio_class: "ambient",
          },
        }),
        makeAsset({
          id: "v03",
          filename: "stock_watermarked_city.mp4",
          kind: "video",
          duration_sec: 10,
          signals: {
            sharpness: 84,
            brightness: 0.5,
            quality_score: 82,
            scene_group: 3,
            camera_stability: 85,
            audio_class: "ambient",
          },
        }),
        makeAsset({
          id: "v04",
          filename: "IMG_004_handheld_market.mp4",
          kind: "video",
          duration_sec: 12,
          signals: {
            sharpness: 80,
            brightness: 0.54,
            quality_score: 81,
            scene_group: 4,
            camera_stability: 36,
            audio_class: "ambient",
          },
        }),
        makeAsset({
          id: "a01",
          filename: "warm_lo_fi_instrumental.mp3",
          kind: "audio",
          duration_sec: 65,
          signals: {
            quality_score: 90,
            scene_group: 0,
            beats: [0, 2, 4, 6, 8, 10, 12],
            energy_curve: [0.3, 0.5, 0.7, 0.85, 0.9, 0.7],
            bpm: 96,
            bgm_has_vocals: false,
            audio_mood: "chill_lofi",
          },
        }),
        makeAsset({
          id: "a02",
          filename: "pop_vocal_chorus.mp3",
          kind: "audio",
          duration_sec: 60,
          signals: {
            quality_score: 85,
            scene_group: 0,
            beats: [0, 1.5, 3, 4.5, 6],
            energy_curve: [0.6, 0.8, 0.95],
            bpm: 120,
            bgm_has_vocals: true,
            audio_mood: "vocal_track",
          },
        }),
      ],
      active_branch: "main",
      branches: { main: makeBaseTimeline() },
      duel_cards: [],
    };

    let turn = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      turn++;
      if (turn === 1) {
        return makeSseTurn([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "ev1_1",
                      type: "function",
                      function: { name: "index_project_media", arguments: '{"include_keyframes":true}' },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
          { choices: [], usage: { prompt_tokens: 900, completion_tokens: 30, total_tokens: 930 } },
        ]);
      }
      if (turn === 2) {
        return makeSseTurn([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "ev1_2",
                      type: "function",
                      function: {
                        name: "edit_video_clips",
                        arguments: JSON.stringify({
                          ops: [
                            {
                              op: "add",
                              id: "c01",
                              asset_id: "v01",
                              source_in: 3.5,
                              duration: 4.5,
                              volume: 0,
                              label: "Sunset bridge opener",
                            },
                            {
                              op: "add",
                              id: "c02",
                              asset_id: "v04",
                              source_in: 2.0,
                              duration: 4.5,
                              volume: 0,
                              stabilize: true,
                              transition_in: "crossfade",
                              transition_sec: 0.4,
                              label: "Market walk",
                            },
                          ],
                        }),
                      },
                    },
                    {
                      index: 1,
                      id: "ev1_3",
                      type: "function",
                      function: {
                        name: "edit_audio_and_style",
                        arguments: JSON.stringify({
                          audio_ops: [
                            {
                              op: "add",
                              id: "au_bgm",
                              asset_id: "a01",
                              track: 2,
                              timeline_start: 0,
                              duration: 9.0,
                              volume: 0.72,
                              fade_in: 0.6,
                              fade_out: 1.5,
                              duck_under_speech: true,
                            },
                          ],
                          lut_preset: "kodak_2383",
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
          { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 140, total_tokens: 1340 } },
        ]);
      }
      return makeSseTurn([
        {
          choices: [
            {
              delta: {
                content:
                  "Indexed Film Dailies, skipped shaky pocket clip v02 and watermarked v03, built a stabilized 9s montage from v01 + v04 with instrumental BGM a01.",
              },
              finish_reason: "stop",
            },
          ],
        },
        { choices: [], usage: { prompt_tokens: 1100, completion_tokens: 38, total_tokens: 1138 } },
      ]);
    });

    const res = await runDirectorAgentLoop(
      EVAL_CFG,
      project,
      "Assemble a clean travel montage from my raw footage.",
      { start: 0, end: 15 },
      null,
      {
        autonomy: "autopilot",
        forceExecute: true,
        onTextDelta: () => {},
        hosts: {
          indexProjectMedia: async () => {
            const indexedAssets: MediaAsset[] = project.assets.map((a) => {
              if (a.id === "v01") {
                return {
                  ...a,
                  signals: {
                    ...a.signals,
                    visual_caption: "Golden hour drone sweep over suspension bridge",
                    usability: "hero",
                    editorial_role: "establishing",
                    recommended_subclips: [
                      { start: 3.5, end: 8.5, score: 94, label: "Golden reveal", reason: "Golden light reveal" },
                    ],
                  },
                };
              }
              if (a.id === "v02") {
                return {
                  ...a,
                  signals: {
                    ...a.signals,
                    visual_caption: "Shaky accidental ground shot inside pocket",
                    usability: "reject",
                    usability_reason: "Shaky pocket ground footage",
                  },
                };
              }
              if (a.id === "v03") {
                return {
                  ...a,
                  signals: {
                    ...a.signals,
                    visual_caption: "City skyline with stock watermark",
                    usability: "reject",
                    usability_reason: "Visible stock watermark across center",
                  },
                };
              }
              if (a.id === "v04") {
                return {
                  ...a,
                  signals: {
                    ...a.signals,
                    visual_caption: "Vibrant evening street food market walk",
                    usability: "usable",
                    editorial_role: "action",
                    recommended_subclips: [
                      { start: 2.0, end: 7.0, score: 85, label: "Market reveal", reason: "Steady market reveal" },
                    ],
                  },
                };
              }
              return a;
            });
            return {
              project: { ...project, assets: indexedAssets },
              captionedCount: 4,
              keyframedVideosCount: 4,
              summary: "Logged Film Dailies for 4 videos (1 hero, 1 usable, 2 reject).",
            };
          },
        },
      }
    );

    expect(res.mode).toBe("edit");
    expect(res.toolLog.some((t) => t.name === "index_project_media" && t.ok)).toBe(true);
    expect(res.proposed.video_clips.map((c) => c.asset_id)).toEqual(["v01", "v04"]);
    expect(res.proposed.video_clips[0]!.source_in).toBe(3.5);
    expect(res.proposed.video_clips[1]!.stabilize).toBe(true);
    expect(res.proposed.audio_clips[0]!.asset_id).toBe("a01");

    const audioIssues = auditAudioMix(res.proposed, res.project.assets);
    const pacingIssues = auditEditorialPacingAndOverlays(res.proposed, res.project.assets);
    expect(audioIssues).toHaveLength(0);
    expect(pacingIssues).toHaveLength(0);
    expect(buildEditorialFlowSummary(res.proposed, res.project.assets)).toContain("V1 Rhythm: 2 clips");
    expect(res.usage?.total_tokens).toBe(3408);
  });

  it("Scenario 2 — Multi-Take Talking Head + External .srt: detects repeated takes, selects clean take, imports timed subtitles cleanly", async () => {
    const srtBody = [
      "1",
      "00:00:00,200 --> 00:00:03,800",
      "Welcome back to the studio.",
      "",
      "2",
      "00:00:04,000 --> 00:00:07,600",
      "Today we test our new workflow.",
    ].join("\n");

    const project: Project = {
      version: 1,
      name: "Eval Talking Head",
      project_dir: "/tmp/eval_talk.vproj",
      root_dir: "/tmp/eval_talk",
      assets: [
        makeAsset({
          id: "v01",
          filename: "A_CAM_take1.mp4",
          kind: "video",
          duration_sec: 9,
          signals: {
            sharpness: 85,
            brightness: 0.55,
            quality_score: 82,
            scene_group: 1,
            visual_caption: "Host speaking at studio desk",
            tags: ["talking_head"],
            speech_segments: [{ start: 0.2, end: 8.2 }],
            audio_class: "speech",
            camera_stability: 95,
          },
        }),
        makeAsset({
          id: "v02",
          filename: "A_CAM_take2.mp4",
          kind: "video",
          duration_sec: 8.5,
          signals: {
            sharpness: 88,
            brightness: 0.56,
            quality_score: 90,
            scene_group: 1,
            visual_caption: "Host speaking cleanly at studio desk",
            tags: ["talking_head"],
            speech_segments: [{ start: 0.2, end: 7.8 }],
            audio_class: "speech",
            camera_stability: 96,
          },
        }),
        makeAsset({
          id: "d01",
          filename: "captions.srt",
          kind: "data",
          duration_sec: 0,
          signals: {
            quality_score: 100,
            scene_group: 0,
            visual_caption: "SRT subtitle file (2 cues)",
            tags: ["srt"],
          },
        }),
      ],
      active_branch: "main",
      branches: { main: makeBaseTimeline() },
      duel_cards: [],
    };

    let turn = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      turn++;
      if (turn === 1) {
        return makeSseTurn([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "ev2_1",
                      type: "function",
                      function: { name: "transcribe_assets", arguments: '{"asset_ids":["v01","v02"]}' },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
        ]);
      }
      if (turn === 2) {
        return makeSseTurn([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "ev2_2",
                      type: "function",
                      function: {
                        name: "edit_video_clips",
                        arguments: JSON.stringify({
                          ops: [
                            {
                              op: "add",
                              id: "c01",
                              asset_id: "v02",
                              source_in: 0,
                              duration: 8.0,
                              volume: 1.0,
                              label: "Clean Take 2",
                            },
                          ],
                        }),
                      },
                    },
                    {
                      index: 1,
                      id: "ev2_3",
                      type: "function",
                      function: {
                        name: "edit_overlays",
                        arguments: JSON.stringify({
                          ops: [{ op: "import_subtitles", asset_id: "d01", replace_existing: true }],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
        ]);
      }
      return makeSseTurn([
        {
          choices: [
            {
              delta: {
                content: "Picked the cleaner Take 2 (v02) and imported all timed cues from captions.srt.",
              },
              finish_reason: "stop",
            },
          ],
        },
      ]);
    });

    const res = await runDirectorAgentLoop(
      EVAL_CFG,
      project,
      "Pick the best take and import captions.srt onto the timeline.",
      { start: 0, end: 10 },
      null,
      {
        autonomy: "autopilot",
        forceExecute: true,
        onTextDelta: () => {},
        hosts: {
          transcribeAssets: async () => {
            const withTx: MediaAsset[] = project.assets.map((a) => {
              if (a.id === "v01") {
                return {
                  ...a,
                  signals: {
                    ...a.signals,
                    transcript: "Um welcome back to the studio, today we um test our new workflow.",
                  },
                };
              }
              if (a.id === "v02") {
                return {
                  ...a,
                  signals: {
                    ...a.signals,
                    transcript: "Welcome back to the studio. Today we test our new workflow.",
                  },
                };
              }
              return a;
            });
            const takeGroups = detectRepeatedTakeGroups(withTx);
            expect(takeGroups.size).toBeGreaterThan(0);
            return {
              project: { ...project, assets: withTx },
              transcribedCount: 2,
              summary: "Transcribed 2 speech clips; detected 1 repeated take group (v01, v02).",
            };
          },
          readDataAsset: async () => ({
            ok: true,
            filename: "captions.srt",
            content: srtBody,
            totalLines: 7,
            startLine: 1,
            endLine: 7,
          }),
        },
      }
    );

    expect(res.mode).toBe("edit");
    expect(res.proposed.video_clips.map((c) => c.asset_id)).toEqual(["v02"]);
    expect(res.proposed.overlays.filter((o) => o.kind === "subtitle")).toHaveLength(2);
    expect(auditAudioMix(res.proposed, res.project.assets)).toHaveLength(0);
    expect(auditEditorialPacingAndOverlays(res.proposed, res.project.assets)).toHaveLength(0);
    const alignMap = buildSceneCaptionAlignmentSummary(res.proposed, res.project.assets);
    expect(alignMap).toContain("Welcome back to the studio.");
    expect(alignMap).toContain("Host speaking cleanly at studio desk");
  });

  it("Scenario 3 — Data Explainer with CSV + Brand Kit: reads data asset, batch-builds MOGRTs with Brand accent, 0 static Canvas2D defects", async () => {
    const csvContent = "Metric,2024,2026\nRender Speed,18,64\nExport Accuracy,74,98\n";
    const effSettings = resolveEffectiveSettings(
      sanitizeAppSettings({
        brandKit: {
          enabled: true,
          channelName: "OpenVideo Lab",
          accentColor: "#22c55e",
          defaultLut: "kodak_2383",
          defaultCaptionStyle: "clean",
          brandNotes: "Crisp data cards with generous spacing",
        },
      })
    );

    const project: Project = {
      version: 1,
      name: "Eval Data Explainer",
      project_dir: "/tmp/eval_data.vproj",
      root_dir: "/tmp/eval_data",
      assets: [
        makeAsset({
          id: "d01",
          filename: "benchmarks.csv",
          kind: "data",
          duration_sec: 0,
          signals: {
            quality_score: 100,
            scene_group: 0,
            visual_caption: "CSV benchmarks table (3 rows)",
            tags: ["csv"],
          },
        }),
      ],
      active_branch: "main",
      branches: { main: makeBaseTimeline() },
      duel_cards: [],
    };

    let seenSystemPrompt = "";
    let turn = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      turn++;
      if (turn === 1 && init?.body) {
        const parsed = JSON.parse(String(init.body)) as {
          messages?: Array<{ role: string; content: string }>;
        };
        seenSystemPrompt = parsed.messages?.find((m) => m.role === "system")?.content ?? "";
        return makeSseTurn([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "ev3_1",
                      type: "function",
                      function: { name: "read_data_asset", arguments: '{"asset_id":"d01"}' },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
        ]);
      }
      if (turn === 2) {
        return makeSseTurn([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "ev3_2",
                      type: "function",
                      function: {
                        name: "add_or_update_motion_template",
                        arguments: JSON.stringify({
                          ops: [
                            {
                              op: "add",
                              id: "ov_ch1",
                              template_id: "chapter_card",
                              timeline_start: 0,
                              duration: 3.5,
                              accent_color: "#22c55e",
                              props: { num: "01", title: "OpenVideo Benchmarks", eyebrow: "OPENVIDEO LAB" },
                            },
                            {
                              op: "add",
                              id: "ov_bars",
                              template_id: "comparison_bars",
                              timeline_start: 3.5,
                              duration: 5.0,
                              accent_color: "#22c55e",
                              props: {
                                title: "2024 vs 2026 Performance",
                                source: "benchmarks.csv",
                                items: [
                                  { label: "Render Speed", value: 64, display: "64 fps" },
                                  { label: "Export Accuracy", value: 98, display: "98%" },
                                ],
                              },
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
        ]);
      }
      return makeSseTurn([
        {
          choices: [
            {
              delta: { content: "Built branded 2-card data explainer from benchmarks.csv using #22c55e." },
              finish_reason: "stop",
            },
          ],
        },
      ]);
    });

    const res = await runDirectorAgentLoop(
      EVAL_CFG,
      project,
      "Build a branded 2-card data explainer from benchmarks.csv.",
      { start: 0, end: 10 },
      null,
      {
        autonomy: "autopilot",
        forceExecute: true,
        styleRules: effSettings.effectiveStyleRules,
        onTextDelta: () => {},
        hosts: {
          readDataAsset: async () => ({
            ok: true,
            filename: "benchmarks.csv",
            content: csvContent,
            totalLines: 3,
            startLine: 1,
            endLine: 3,
          }),
        },
      }
    );

    expect(seenSystemPrompt).toContain("CHANNEL BRAND KIT");
    expect(seenSystemPrompt).toContain("#22c55e");
    expect(res.toolLog.some((t) => t.name === "read_data_asset" && t.ok)).toBe(true);
    expect(res.proposed.overlays).toHaveLength(2);
    expect(res.proposed.overlays.every((o) => o.accent_color === "#22c55e")).toBe(true);
    expect(auditCustomCanvasCode(res.proposed)).toHaveLength(0);
    expect(auditEditorialPacingAndOverlays(res.proposed, res.project.assets)).toHaveLength(0);
  });
});
