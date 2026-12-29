import { describe, expect, it } from "vitest";
import { applyLocalizedBranch, extractLocalizableContent } from "./localize";
import { compileMotionTemplateToCode } from "./motionTemplates";
import type { MediaAsset, Project, Timeline } from "./types";

function makeSampleProject(): Project {
  const assets: MediaAsset[] = [
    {
      id: "v_talk",
      path: "/media/talk.mp4",
      filename: "talk.mp4",
      kind: "video",
      width: 1920,
      height: 1080,
      duration_sec: 10,
      fps: 30,
      has_audio: true,
      proxy_path: "/proxy/talk.mp4",
      thumb_path: "/thumb/talk.jpg",
      signals: {
        sharpness: 80,
        brightness: 0.5,
        contrast: 0.5,
        saturation: 0.5,
        quality_score: 85,
        orientation: "landscape",
        scene_group: 1,
        culled: false,
        dominant_hex: "#334455",
        beats: [],
        energy_curve: [],
        speech_segments: [{ start: 0, end: 5 }],
        transcript: "Hello everyone let us walk through the release highlights.",
        transcript_words: [
          { word: "Hello", start: 0.1, end: 0.5 },
          { word: "everyone", start: 0.55, end: 1.1 },
          { word: "let", start: 1.2, end: 1.4 },
          { word: "us", start: 1.45, end: 1.6 },
          { word: "walk", start: 1.65, end: 2.0 },
          { word: "through", start: 2.05, end: 2.4 },
          { word: "the", start: 2.45, end: 2.6 },
          { word: "release", start: 2.65, end: 3.1 },
          { word: "highlights.", start: 3.15, end: 3.8 },
          { word: "Later", start: 6.2, end: 6.8 },
          { word: "segment", start: 6.9, end: 7.5 },
        ],
        tags: [],
      },
    },
    {
      id: "a_vo_orig",
      path: "/media/vo_orig.wav",
      filename: "vo_orig.wav",
      kind: "audio",
      width: 0,
      height: 0,
      duration_sec: 4,
      fps: 0,
      has_audio: true,
      proxy_path: "",
      thumb_path: "",
      signals: {
        sharpness: 0,
        brightness: 0,
        contrast: 0,
        saturation: 0,
        quality_score: 0,
        orientation: "landscape",
        scene_group: 0,
        culled: false,
        dominant_hex: "#000000",
        beats: [],
        energy_curve: [],
        speech_segments: [{ start: 0, end: 4 }],
        transcript: "Closing summary from voiceover track.",
        tags: [],
      },
    },
    {
      id: "a_bgm",
      path: "/media/bgm.mp3",
      filename: "bgm.mp3",
      kind: "audio",
      width: 0,
      height: 0,
      duration_sec: 30,
      fps: 0,
      has_audio: true,
      proxy_path: "",
      thumb_path: "",
      signals: {
        sharpness: 0,
        brightness: 0,
        contrast: 0,
        saturation: 0,
        quality_score: 0,
        orientation: "landscape",
        scene_group: 0,
        culled: false,
        dominant_hex: "#000000",
        beats: [],
        energy_curve: [],
        speech_segments: [],
        tags: [],
      },
    },
  ];

  const mainTimeline: Timeline = {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [
      {
        id: "c01",
        asset_id: "v_talk",
        track: 1,
        timeline_start: 0,
        duration: 5,
        source_in: 0,
        motion: {
          start_scale: 1,
          end_scale: 1,
          start_x: 0.5,
          start_y: 0.5,
          end_x: 0.5,
          end_y: 0.5,
          easing: "linear",
        },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 1,
        label: "Intro",
        alternatives: [],
      },
    ],
    audio_clips: [
      {
        id: "a1_01",
        asset_id: "a_vo_orig",
        track: 1,
        timeline_start: 5,
        duration: 4,
        source_in: 0,
        volume: 1,
        fade_in: 0.05,
        fade_out: 0.05,
        duck_under_speech: false,
      },
      {
        id: "a2_bgm",
        asset_id: "a_bgm",
        track: 2,
        timeline_start: 0,
        duration: 9,
        source_in: 0,
        volume: 0.3,
        fade_in: 0.3,
        fade_out: 0.5,
        duck_under_speech: true,
      },
    ],
    overlays: [
      {
        id: "ov_title",
        kind: "title",
        timeline_start: 0,
        duration: 3,
        text: "Release Highlights",
        subtext: "Version 2.0",
        x: 0.5,
        y: 0.2,
        font_size: 48,
        color: "#ffffff",
        bg_color: "rgba(0,0,0,0.4)",
      },
      {
        id: "ov_tpl",
        kind: "custom_canvas",
        timeline_start: 3,
        duration: 3,
        text: "Chapter One",
        x: 0.5,
        y: 0.5,
        font_size: 32,
        color: "#ffffff",
        bg_color: "transparent",
        template_id: "chapter_card",
        template_props: {
          title: "Chapter One",
          subtitle: "Faster Rendering",
          accentColor: "#38bdf8",
        },
        render_code: compileMotionTemplateToCode("chapter_card", {
          title: "Chapter One",
          subtitle: "Faster Rendering",
          accentColor: "#38bdf8",
        }),
      },
      {
        id: "ov_priv",
        kind: "privacy_blur",
        timeline_start: 1,
        duration: 2,
        text: "API Key",
        x: 0.3,
        y: 0.6,
        font_size: 16,
        color: "#ffffff",
        bg_color: "#111111",
        box_width: 0.2,
        box_height: 0.08,
      },
    ],
    markers: [],
  };

  return {
    version: 1,
    name: "Release Demo",
    root_dir: "/proj",
    project_dir: "/proj/.openvideo",
    assets,
    branches: { main: mainTimeline },
    active_branch: "main",
    duel_cards: [],
  };
}

describe("localize", () => {
  it("extracts translatable overlays, template_props strings, and A1/V1 spoken dialogue segments", () => {
    const project = makeSampleProject();
    const content = extractLocalizableContent(project.branches.main!, project.assets);

    // Privacy blur excluded; title + custom_canvas with translatable template_props included
    expect(content.overlays).toHaveLength(2);
    expect(content.overlays[0]!.overlay_id).toBe("ov_title");
    expect(content.overlays[0]!.text).toBe("Release Highlights");
    expect(content.overlays[0]!.subtext).toBe("Version 2.0");

    expect(content.overlays[1]!.overlay_id).toBe("ov_tpl");
    expect(content.overlays[1]!.template_props_text).toEqual({
      title: "Chapter One",
      subtitle: "Faster Rendering",
    });

    // Both V1 [0..5s] (sliced words) and A1 [5..9s] extracted with duration budgets
    expect(content.speech_segments).toHaveLength(2);
    expect(content.speech_segments[0]!.track).toBe("v1");
    expect(content.speech_segments[0]!.duration_budget_sec).toBe(5);
    expect(content.speech_segments[0]!.text).toContain("Release".toLowerCase());
    expect(content.speech_segments[0]!.text).not.toContain("Later");

    expect(content.speech_segments[1]!.track).toBe("a1");
    expect(content.speech_segments[1]!.duration_budget_sec).toBe(4);
    expect(content.speech_segments[1]!.text).toBe("Closing summary from voiceover track.");
  });

  it("forks a sanitized language branch with collision handling, updates overlays, and fits localized A1 dub audio", () => {
    const project = makeSampleProject();
    // Pre-populate dub-ja to verify collision suffixing
    project.branches["dub-ja"] = JSON.parse(JSON.stringify(project.branches.main));

    const dubAsset: MediaAsset = {
      id: "a_dub_ja_1",
      path: "/media/dub_ja_1.wav",
      filename: "dub_ja_1.wav",
      kind: "audio",
      width: 0,
      height: 0,
      duration_sec: 8.5, // longer than 5s target budget => should clamp speed ratio to 1.35x
      fps: 0,
      has_audio: true,
      proxy_path: "",
      thumb_path: "",
      signals: {
        sharpness: 0,
        brightness: 0,
        contrast: 0,
        saturation: 0,
        quality_score: 0,
        orientation: "landscape",
        scene_group: 0,
        culled: false,
        dominant_hex: "#000000",
        beats: [],
        energy_curve: [],
        speech_segments: [],
        tags: [],
      },
    };

    const result = applyLocalizedBranch(project, {
      targetLanguage: "JA",
      overlayTranslations: [
        { overlay_id: "ov_title", text: "リリースハイライト", subtext: "バージョン 2.0" },
        {
          overlay_id: "ov_tpl",
          template_props: { title: "第1章", subtitle: "高速レンダリング" },
        },
      ],
      voiceoverClips: [
        {
          asset_id: "a_dub_ja_1",
          timeline_start: 0,
          target_duration_sec: 5,
          audio_duration_sec: 8.5,
        },
      ],
      newAssets: [dubAsset],
    });

    expect(result.branchName).toBe("dub-ja-2");
    expect(result.nextProject.active_branch).toBe("dub-ja-2");
    expect(result.updatedOverlays).toBe(2);
    expect(result.updatedAudioClips).toBe(1);

    // Original main branch untouched
    expect(project.branches.main!.overlays[0]!.text).toBe("Release Highlights");
    expect(project.branches.main!.video_clips[0]!.volume).toBe(1);

    const localizedTl = result.nextProject.branches["dub-ja-2"]!;
    expect(localizedTl.overlays.find((o) => o.id === "ov_title")?.text).toBe("リリースハイライト");

    const updatedTpl = localizedTl.overlays.find((o) => o.id === "ov_tpl")!;
    expect(updatedTpl.template_props).toEqual({
      title: "第1章",
      subtitle: "高速レンダリング",
      accentColor: "#38bdf8",
    });
    // Motion template render_code must be recompiled with translated props and synced display text
    expect(updatedTpl.render_code).toContain("第1章");
    expect(updatedTpl.render_code).toContain("高速レンダリング");
    expect(updatedTpl.render_code).not.toContain("Chapter One");
    expect(updatedTpl.text).toBe("第1章");
    // Original branch render_code stays intact
    expect(project.branches.main!.overlays.find((o) => o.id === "ov_tpl")?.render_code).toContain(
      "Chapter One"
    );

    // BGM on A2 preserved, original A1 replaced by localized dub
    const a1 = localizedTl.audio_clips.filter((a) => a.track === 1);
    const a2 = localizedTl.audio_clips.filter((a) => a.track === 2);
    expect(a1).toHaveLength(1);
    expect(a1[0]!.asset_id).toBe("a_dub_ja_1");
    // Full audio duration preserved on AudioClip so narration is never truncated mid-sentence at 1.0x playback
    expect(a1[0]!.duration).toBe(8.5);
    expect(a2).toHaveLength(1);
    expect(a2[0]!.id).toBe("a2_bgm");

    // Recommended speed ratio still reported (8.5 / 5 = 1.7 => clamped to 1.35) without truncating AudioClip.duration
    expect(result.audioFits[0]!.recommended_speed_ratio).toBe(1.35);
    expect(result.audioFits[0]!.clamped_speed_ratio).toBe(1.35);
    expect(result.audioFits[0]!.duration).toBe(8.5);

    // Original spoken V1 clip muted so it doesn't clash with dub
    expect(localizedTl.video_clips[0]!.volume).toBe(0);
    // New asset registered
    expect(result.nextProject.assets.some((a) => a.id === "a_dub_ja_1")).toBe(true);
  });
});
