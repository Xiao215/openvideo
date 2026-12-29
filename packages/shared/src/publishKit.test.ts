import { describe, expect, it } from "vitest";
import {
  buildFallbackPublishCopy,
  formatPublishKitMarkdown,
  generateChapterTimestamps,
  selectCoverFrameCandidates,
} from "./publishKit";
import type { MediaAsset, Project, Timeline } from "./types";

function makeAsset(
  id: string,
  opts: Partial<MediaAsset["signals"]> & {
    duration_sec?: number;
    keyframes?: MediaAsset["keyframes"];
    filename?: string;
  } = {}
): MediaAsset {
  return {
    id,
    path: `/media/${id}.mp4`,
    filename: opts.filename ?? `${id}.mp4`,
    kind: "video",
    width: 1920,
    height: 1080,
    duration_sec: opts.duration_sec ?? 8,
    fps: 30,
    has_audio: true,
    proxy_path: `/proxy/${id}.mp4`,
    thumb_path: `/thumb/${id}.jpg`,
    keyframes: opts.keyframes,
    signals: {
      sharpness: opts.sharpness ?? 80,
      brightness: opts.brightness ?? 0.5,
      contrast: opts.contrast ?? 0.55,
      saturation: opts.saturation ?? 0.5,
      quality_score: opts.quality_score ?? 82,
      orientation: "landscape",
      scene_group: opts.scene_group ?? 1,
      culled: opts.culled ?? false,
      dominant_hex: "#223344",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      transcript: opts.transcript ?? null,
      tags: opts.tags ?? [],
      hook_score: opts.hook_score ?? null,
    },
  };
}

function makeClip(
  id: string,
  assetId: string,
  start: number,
  dur: number,
  label: string,
  transitionIn: Timeline["video_clips"][number]["transition_in"] = "cut"
) {
  return {
    id,
    asset_id: assetId,
    track: 1,
    timeline_start: start,
    duration: dur,
    source_in: 0,
    motion: {
      start_scale: 1,
      end_scale: 1,
      start_x: 0.5,
      start_y: 0.5,
      end_x: 0.5,
      end_y: 0.5,
      easing: "linear" as const,
    },
    transition_in: transitionIn,
    transition_sec: transitionIn === "cut" ? 0 : 0.6,
    color: { brightness: 0, contrast: 1, saturation: 1 },
    speed: 1,
    volume: 1,
    label,
    alternatives: [],
  };
}

describe("publishKit", () => {
  it("selects cover frame candidates spread across Hook, Mid-Peak, and Finale while avoiding black fades and stingers", () => {
    const assets: MediaAsset[] = [
      makeAsset("a_hook", {
        sharpness: 92,
        brightness: 0.5,
        quality_score: 94,
        keyframes: [
          { time: 0.2, thumb_path: "/k0.jpg", sharpness: 95, brightness: 0.05 }, // dark fade — should lose
          { time: 3.0, thumb_path: "/k1.jpg", sharpness: 94, brightness: 0.52 }, // crisp balanced — should win
        ],
      }),
      makeAsset("a_mid", {
        sharpness: 88,
        brightness: 0.48,
        quality_score: 90,
        keyframes: [
          { time: 2.0, thumb_path: "/k2.jpg", sharpness: 95, brightness: 0.5 }, // covered by stinger at t=10
          { time: 5.0, thumb_path: "/k3.jpg", sharpness: 86, brightness: 0.47 }, // clean at t=13
        ],
      }),
      makeAsset("a_end", {
        sharpness: 90,
        brightness: 0.51,
        quality_score: 91,
      }),
    ];

    const timeline: Timeline = {
      id: "tl-1",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [
        makeClip("c1", "a_hook", 0, 8, "Opening", "dip_black"),
        makeClip("c2", "a_mid", 8, 8, "Build", "cut"),
        makeClip("c3", "a_end", 16, 8, "Finale", "cut"),
      ],
      audio_clips: [],
      overlays: [
        {
          id: "ov_stinger",
          kind: "stinger_wipe",
          timeline_start: 9.5,
          duration: 1.0,
          text: "",
          x: 0.5,
          y: 0.5,
          font_size: 24,
          color: "#fff",
          bg_color: "#000",
        },
      ],
      markers: [],
    };

    const candidates = selectCoverFrameCandidates(timeline, assets, 3);
    expect(candidates).toHaveLength(3);
    expect(candidates.map((c) => c.label)).toEqual(["Hook", "Mid-Peak", "Finale"]);
    // Hook picks the balanced t=3.0 keyframe rather than dark fade t=0.2
    expect(candidates[0]!.time_sec).toBeCloseTo(3.0, 1);
    // Mid-Peak avoids stinger at t=10.0
    expect(candidates[1]!.time_sec).not.toBeCloseTo(10.0, 1);
    expect(candidates[1]!.clip_id).toBe("c2");
    expect(candidates[2]!.clip_id).toBe("c3");
    // Scores strictly finite in 0..100
    for (const c of candidates) {
      expect(c.score).toBeGreaterThan(50);
      expect(c.score).toBeLessThanOrEqual(100);
    }
  });

  it("generates sorted, deduplicated 00:00 chapter timestamps with min-gap enforcement", () => {
    const assets = [
      makeAsset("a1", { scene_group: 1 }),
      makeAsset("a2", { scene_group: 2 }),
    ];
    const timeline: Timeline = {
      id: "tl-ch",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [
        makeClip("c1", "a1", 0, 10, "Setup"),
        makeClip("c2", "a2", 10, 15, "Benchmark"),
      ],
      audio_clips: [],
      overlays: [
        {
          id: "b1",
          kind: "chapter_bumper",
          timeline_start: 10.0,
          duration: 2,
          text: "Performance Test",
          x: 0.5,
          y: 0.5,
          font_size: 44,
          color: "#fff",
          bg_color: "#000",
        },
        {
          id: "b2",
          kind: "chapter_bumper",
          timeline_start: 20.0,
          duration: 2,
          text: "Verdict",
          x: 0.5,
          y: 0.5,
          font_size: 44,
          color: "#fff",
          bg_color: "#000",
        },
      ],
      markers: [
        // Too close to chapter bumper at 10.0s — bumper should win over marker
        { id: "m1", time: 10.8, label: "Minor Marker", kind: "beat" },
        // Valid separate marker
        { id: "m2", time: 15.0, label: "Thermal Check", kind: "chapter" },
      ],
    };

    const chapters = generateChapterTimestamps(timeline, assets, { minGapSec: 3 });
    expect(chapters[0]!.timestamp).toBe("00:00");
    expect(chapters.map((c) => c.title)).toEqual([
      "Opening",
      "Performance Test",
      "Thermal Check",
      "Verdict",
    ]);
    expect(chapters.map((c) => c.timestamp)).toEqual([
      "00:00",
      "00:10",
      "00:15",
      "00:20",
    ]);
  });

  it("builds deterministic offline publish copy from actual project signals and formats Markdown cleanly", () => {
    const assets = [
      makeAsset("a1", {
        transcript: "In this teardown we calibrate the acoustic microphone capsule and measure noise floor.",
        tags: ["audio", "microphone", "teardown"],
      }),
    ];
    const timeline: Timeline = {
      id: "tl-pub",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [makeClip("c1", "a1", 0, 12, "Capsule Inspection")],
      audio_clips: [],
      overlays: [
        {
          id: "ov1",
          kind: "title",
          timeline_start: 0.5,
          duration: 3,
          text: "Studio Mic Teardown",
          x: 0.5,
          y: 0.2,
          font_size: 48,
          color: "#fff",
          bg_color: "#000",
        },
        {
          id: "ov2",
          kind: "chapter_bumper",
          timeline_start: 6,
          duration: 2,
          text: "Noise Floor Lab Test",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "#000",
        },
      ],
      markers: [],
    };
    const project: Project = {
      version: 1,
      name: "Acoustic Lab",
      root_dir: "/proj",
      project_dir: "/proj/.openvideo",
      assets,
      branches: { main: timeline },
      active_branch: "main",
      duel_cards: [],
    };

    const kit = buildFallbackPublishCopy(project, timeline);
    expect(kit.title_hooks).toHaveLength(3);
    expect(kit.title_hooks.map((h) => h.angle)).toEqual(["direct", "curiosity", "value"]);
    expect(kit.title_hooks[0]!.title).toBe("Studio Mic Teardown");
    expect(kit.description).toContain("acoustic microphone capsule");
    expect(kit.description).toContain("00:00");
    expect(kit.tags).toContain("microphone");
    expect(kit.tags).toContain("teardown");

    const md = formatPublishKitMarkdown(kit);
    expect(md).toContain("# Publish Kit: Acoustic Lab");
    expect(md).toContain("## Title Options");
    expect(md).toContain("## Chapters");
    expect(md).toContain("`00:00`");
    expect(md).toContain("## Cover Frame Candidates");
  });
});
