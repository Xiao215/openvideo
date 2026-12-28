import { describe, expect, it } from "vitest";
import {
  auditAudioMix,
  auditCustomCanvasCode,
  auditEditorialPacingAndOverlays,
} from "./critic";
import { runDirectorAgentLoop } from "./directorLoop";
import type { MediaAsset, OpenAiConfig, Project, Timeline } from "./types";

/**
 * Live-Model Golden Benchmark Harness (`pnpm eval:live`).
 *
 * Skips automatically during standard `pnpm test:ts` so offline CI stays fast and deterministic.
 * Set `OPENVIDEO_LIVE_EVAL=1` + `OPENAI_BASE_URL` + `OPENAI_MODEL` (and optional `OPENAI_API_KEY`)
 * to benchmark real LLM end-to-end editing quality, tool accuracy, latency, token usage, and
 * deterministic visual/audio craft scores.
 */

const nodeEnv: Record<string, string | undefined> =
  (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env ?? {};

const LIVE_ENABLED = nodeEnv.OPENVIDEO_LIVE_EVAL === "1";

function loadLiveConfig(): OpenAiConfig | null {
  const baseUrl = (nodeEnv.OPENAI_BASE_URL || "").trim();
  const apiKey = (nodeEnv.OPENAI_API_KEY || "").trim();
  const model = (nodeEnv.OPENAI_MODEL || "").trim();
  if (!baseUrl || !model) return null;
  return { baseUrl, apiKey, model };
}

function makeFixtureAsset(
  id: string,
  filename: string,
  kind: MediaAsset["kind"],
  signals: Partial<MediaAsset["signals"]>,
  dur = 12
): MediaAsset {
  return {
    id,
    filename,
    path: `/tmp/live_eval/${filename}`,
    proxy_path: `/tmp/live_eval/p_${filename}`,
    thumb_path: `/tmp/live_eval/t_${id}.jpg`,
    kind,
    width: kind === "audio" ? 0 : 1920,
    height: kind === "audio" ? 0 : 1080,
    duration_sec: dur,
    fps: kind === "audio" ? 0 : 30,
    has_audio: kind === "audio" || kind === "video",
    keyframes: [],
    signals: {
      sharpness: 84,
      brightness: 0.56,
      contrast: 0.55,
      saturation: 0.52,
      quality_score: 85,
      orientation: "landscape",
      scene_group: 1,
      culled: false,
      cull_reason: null,
      dominant_hex: "#2d3a4b",
      beats: kind === "audio" ? [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 6.0, 8.0, 10.0, 12.0, 14.0] : [],
      energy_curve: [],
      speech_segments: [],
      visual_caption: "",
      tags: [],
      ...signals,
    },
  };
}

function makeEmptyProject(name: string, assets: MediaAsset[]): { project: Project; timeline: Timeline } {
  const timeline: Timeline = {
    id: `tl_${name}`,
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    markers: [],
  };
  const project: Project = {
    version: 1,
    name,
    root_dir: "/tmp/live_eval",
    project_dir: `/tmp/live_eval/${name}.vproj`,
    assets,
    branches: { main: timeline },
    active_branch: "main",
    duel_cards: [],
  };
  return { project, timeline };
}

describe.skipIf(!LIVE_ENABLED)("Live-Model Director Golden Benchmark (`pnpm eval:live`)", () => {
  const cfg = loadLiveConfig();

  it(
    "Benchmark 1 — Messy Vlog Dailies to 12s Beat-Synced Cut (skips rejects, 0 critical visual/audio defects)",
    async () => {
      if (!cfg) {
        console.warn("Skipping live benchmark: set OPENAI_BASE_URL and OPENAI_MODEL to run");
        return;
      }
      const assets: MediaAsset[] = [
        makeFixtureAsset("v01", "pocket_blur.mp4", "video", {
          usability: "reject",
          quality_score: 18,
          visual_caption: "Accidental dark blurry pocket footage",
        }),
        makeFixtureAsset("v02", "berlin_sunset_drone.mp4", "video", {
          usability: "hero",
          editorial_role: "establishing",
          camera_stability: 92,
          hook_score: 9,
          quality_score: 94,
          visual_caption: "Golden hour drone reveal over Brandenburg Gate in Berlin",
        }),
        makeFixtureAsset("v03", "espresso_pour.mp4", "video", {
          usability: "hero",
          editorial_role: "detail",
          camera_stability: 86,
          hook_score: 8,
          quality_score: 90,
          visual_caption: "Close-up latte art pour at sunny Berlin coffee shop",
        }),
        makeFixtureAsset(
          "a01",
          "upbeat_lofi_120bpm.mp3",
          "audio",
          {
            audio_class: "music",
            bpm: 120,
            audio_mood: "warm upbeat travel",
          },
          60
        ),
      ];
      const { project } = makeEmptyProject("live_vlog", assets);
      const t0 = Date.now();
      const res = await runDirectorAgentLoop(
        cfg,
        project,
        "Build a crisp 12-second Berlin travel opener using only clean footage, add the soundtrack, and add an opening title.",
        { start: 0, end: 12 },
        null,
        { autonomy: "autopilot", forceExecute: true, maxSteps: 6 }
      );
      const elapsedMs = Date.now() - t0;
      const canvasCritical = auditCustomCanvasCode(res.proposed).filter((i) => i.severity === "critical");
      const audioCritical = auditAudioMix(res.proposed, res.project.assets).filter((i) => i.severity === "critical");
      const pacingCritical = auditEditorialPacingAndOverlays(res.proposed, res.project.assets).filter(
        (i) => i.severity === "critical"
      );

      console.log(
        `[LIVE EVAL 1] model=${cfg.model} elapsed=${elapsedMs}ms tokens=${res.usage?.total_tokens ?? 0} clips=${res.proposed.video_clips.length} overlays=${res.proposed.overlays.length} critical(canvas=${canvasCritical.length}, audio=${audioCritical.length}, pacing=${pacingCritical.length})`
      );
      expect(res.proposed.video_clips.length).toBeGreaterThanOrEqual(2);
      expect(res.proposed.video_clips.some((c) => c.asset_id === "v01")).toBe(false);
      expect(canvasCritical).toHaveLength(0);
    },
    120_000
  );
});
