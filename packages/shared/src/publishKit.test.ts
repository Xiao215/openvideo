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

  it("never leaks internal privacy_blur, viewfinder, stinger_wipe, or raw custom_canvas labels into PublishKit outputs", () => {
    const timeline: Timeline = {
      id: "tl-leak-guard",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [],
      audio_clips: [],
      overlays: [
        {
          id: "ov_title",
          kind: "title",
          timeline_start: 0,
          duration: 3,
          text: "API Key Leak Demo",
          x: 0.5,
          y: 0.2,
          font_size: 48,
          color: "#fff",
          bg_color: "rgba(0,0,0,0.4)",
        },
        {
          id: "ov_canvas_raw",
          kind: "custom_canvas",
          timeline_start: 1,
          duration: 5,
          text: "Sensitive Card",
          subtext: "Internal Layer",
          x: 0.5,
          y: 0.5,
          font_size: 32,
          color: "#fff",
          bg_color: "transparent",
          render_code: "ctx.fillRect(0, 0, w, h);",
        },
        {
          id: "ov_priv",
          kind: "privacy_blur",
          timeline_start: 1,
          duration: 5,
          text: "Privacy Region 1",
          x: 0.5,
          y: 0.6,
          font_size: 16,
          color: "#fff",
          bg_color: "#000",
          box_width: 0.3,
          box_height: 0.1,
          privacy_style: "pixelate",
          blur_strength: 0.75,
        },
        {
          id: "ov_vf",
          kind: "viewfinder",
          timeline_start: 0,
          duration: 6,
          text: "Camera HUD",
          x: 0.5,
          y: 0.5,
          font_size: 20,
          color: "#fff",
          bg_color: "transparent",
        },
        {
          id: "ov_stinger",
          kind: "stinger_wipe",
          timeline_start: 3,
          duration: 0.6,
          text: "Wipe 1",
          x: 0.5,
          y: 0.5,
          font_size: 20,
          color: "#fff",
          bg_color: "#000",
        },
        {
          id: "ov_spot",
          kind: "spotlight",
          timeline_start: 2,
          duration: 2,
          text: "Spot Focus Ring",
          x: 0.4,
          y: 0.4,
          font_size: 18,
          color: "#fff",
          bg_color: "transparent",
        },
        {
          id: "ov_route",
          kind: "route_progress",
          timeline_start: 0,
          duration: 6,
          text: "Route Progress Bar",
          x: 0.5,
          y: 0.9,
          font_size: 18,
          color: "#fff",
          bg_color: "transparent",
        },
        {
          id: "ov_stat",
          kind: "stat_counter",
          timeline_start: 2,
          duration: 2,
          text: "Counter KPI 42",
          x: 0.7,
          y: 0.3,
          font_size: 28,
          color: "#fff",
          bg_color: "transparent",
        },
      ],
      markers: [],
    };
    const project: Project = {
      version: 1,
      name: "API Key Leak Demo",
      root_dir: "/proj",
      project_dir: "/proj/.openvideo",
      assets: [],
      branches: { main: timeline },
      active_branch: "main",
      duel_cards: [],
    };

    const kit = buildFallbackPublishCopy(project, timeline);
    const allOutput = [
      ...kit.title_hooks.map((h) => h.title),
      kit.description,
      ...kit.chapters.map((c) => c.title),
      ...kit.tags,
    ].join("\n");

    expect(kit.title_hooks[0]!.title).toBe("API Key Leak Demo");
    expect(allOutput).not.toMatch(/Privacy Region/i);
    expect(allOutput).not.toMatch(/Sensitive Card/i);
    expect(allOutput).not.toMatch(/Internal Layer/i);
    expect(allOutput).not.toMatch(/Camera HUD/i);
    expect(allOutput).not.toMatch(/Wipe 1/i);
    expect(allOutput).not.toMatch(/Spot Focus Ring/i);
    expect(allOutput).not.toMatch(/Route Progress Bar/i);
    expect(allOutput).not.toMatch(/Counter KPI 42/i);

    // Typed motion templates with template_id & template_props still contribute human-facing titles cleanly
    timeline.overlays.push({
      id: "ov_chapter_tpl",
      kind: "custom_canvas",
      timeline_start: 6,
      duration: 3,
      text: "Internal Template Label",
      x: 0.5,
      y: 0.5,
      font_size: 36,
      color: "#fff",
      bg_color: "transparent",
      template_id: "chapter_card",
      template_props: { title: "Secret Rotation", subtitle: "Best Practices" },
    });
    const kitWithTemplate = buildFallbackPublishCopy(project, timeline);
    expect(kitWithTemplate.chapters.map((c) => c.title)).toContain("Secret Rotation");
    expect(kitWithTemplate.title_hooks.map((h) => h.title).join("\n")).toContain("Secret Rotation");
    expect(kitWithTemplate.title_hooks.map((h) => h.title).join("\n")).not.toContain(
      "Internal Template Label"
    );

    // kinetic_title template (headline + subline) drives both opening 00:00 chapter fallback and description
    const kineticTl: Timeline = {
      id: "tl-kinetic",
      name: "main",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [],
      audio_clips: [],
      overlays: [
        {
          id: "ov_kt",
          kind: "custom_canvas",
          timeline_start: 0.2,
          duration: 3,
          text: "Internal Kinetic Layer",
          x: 0.5,
          y: 0.5,
          font_size: 48,
          color: "#fff",
          bg_color: "transparent",
          template_id: "kinetic_title",
          template_props: {
            headline: "Zero-Downtime Migrations",
            subline: "Live Schema Walkthrough",
          },
        },
        {
          id: "ov_ch2",
          kind: "chapter_bumper",
          timeline_start: 8,
          duration: 2,
          text: "Rollback Drill",
          x: 0.5,
          y: 0.5,
          font_size: 40,
          color: "#fff",
          bg_color: "#000",
        },
      ],
      markers: [],
    };
    const kineticProj: Project = {
      version: 1,
      name: "DB Ops",
      root_dir: "/proj",
      project_dir: "/proj/.openvideo",
      assets: [],
      branches: { main: kineticTl },
      active_branch: "main",
      duel_cards: [],
    };
    const kineticKit = buildFallbackPublishCopy(kineticProj, kineticTl);
    expect(kineticKit.chapters[0]).toMatchObject({
      timestamp: "00:00",
      title: "Zero-Downtime Migrations",
    });
    expect(kineticKit.title_hooks[0]!.title).toBe("Zero-Downtime Migrations");
    expect(kineticKit.description).toContain("Live Schema Walkthrough");
    expect(kineticKit.description).not.toContain("Internal Kinetic Layer");
  });
});
