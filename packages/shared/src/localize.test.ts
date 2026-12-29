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
    expect(content.overlays[0]!.template_id).toBeUndefined();
    expect(content.overlays[0]!.text).toBe("Release Highlights");
    expect(content.overlays[0]!.subtext).toBe("Version 2.0");

    expect(content.overlays[1]!.overlay_id).toBe("ov_tpl");
    expect(content.overlays[1]!.template_id).toBe("chapter_card");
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

  it("extracts template_id and full translatable props for kinetic_title, diagonal_split, and svg_draw_on and recompiles render_code on localized branch", () => {
    const project = makeSampleProject();
    const kineticProps = {
      headline: "BUILT FOR CREATORS",
      subline: "ZERO COMPROMISE",
      highlightWord: "CREATORS",
      accentColor: "#6ea8fe",
      align: "center",
    };
    const splitProps = {
      leftTitle: "BEFORE",
      rightTitle: "AFTER",
      leftEyebrow: "OPTION A",
      rightEyebrow: "OPTION B",
      leftSubtitle: "Manual Workflow",
      rightSubtitle: "Automated Cut",
      centerBadge: "VS",
      angleDeg: 14,
    };
    const svgProps = {
      label: "OPENVIDEO",
      sublabel: "VECTOR MOTION",
      strokeColor: "#6ea8fe",
    };

    project.branches.main!.overlays = [
      {
        id: "ov_kinetic",
        kind: "custom_canvas",
        timeline_start: 0,
        duration: 3.5,
        text: "BUILT FOR CREATORS",
        x: 0.5,
        y: 0.5,
        font_size: 48,
        color: "#ffffff",
        bg_color: "transparent",
        template_id: "kinetic_title",
        template_props: kineticProps,
        render_code: compileMotionTemplateToCode("kinetic_title", kineticProps),
      },
      {
        id: "ov_split",
        kind: "custom_canvas",
        timeline_start: 3.5,
        duration: 4.5,
        text: "BEFORE vs AFTER",
        x: 0.5,
        y: 0.5,
        font_size: 36,
        color: "#ffffff",
        bg_color: "transparent",
        template_id: "diagonal_split",
        template_props: splitProps,
        render_code: compileMotionTemplateToCode("diagonal_split", splitProps),
      },
      {
        id: "ov_svg",
        kind: "custom_canvas",
        timeline_start: 8,
        duration: 3.6,
        text: "OPENVIDEO",
        x: 0.5,
        y: 0.5,
        font_size: 36,
        color: "#ffffff",
        bg_color: "transparent",
        template_id: "svg_draw_on",
        template_props: svgProps,
        render_code: compileMotionTemplateToCode("svg_draw_on", svgProps),
      },
    ];

    const extracted = extractLocalizableContent(project.branches.main!, project.assets);
    expect(extracted.overlays).toHaveLength(3);

    expect(extracted.overlays[0]).toMatchObject({
      overlay_id: "ov_kinetic",
      kind: "custom_canvas",
      template_id: "kinetic_title",
      template_props_text: {
        headline: "BUILT FOR CREATORS",
        subline: "ZERO COMPROMISE",
        highlightWord: "CREATORS",
      },
    });

    expect(extracted.overlays[1]).toMatchObject({
      overlay_id: "ov_split",
      kind: "custom_canvas",
      template_id: "diagonal_split",
      template_props_text: {
        leftTitle: "BEFORE",
        rightTitle: "AFTER",
        leftEyebrow: "OPTION A",
        rightEyebrow: "OPTION B",
        leftSubtitle: "Manual Workflow",
        rightSubtitle: "Automated Cut",
        centerBadge: "VS",
      },
    });

    expect(extracted.overlays[2]).toMatchObject({
      overlay_id: "ov_svg",
      kind: "custom_canvas",
      template_id: "svg_draw_on",
      template_props_text: {
        label: "OPENVIDEO",
        sublabel: "VECTOR MOTION",
      },
    });

    const applied = applyLocalizedBranch(project, {
      targetLanguage: "zh-CN",
      overlayTranslations: [
        {
          overlay_id: "ov_kinetic",
          template_props: {
            headline: "为创作者而生",
            subline: "绝不妥协",
            highlightWord: "创作者",
          },
        },
        {
          overlay_id: "ov_split",
          template_props: {
            leftTitle: "优化前",
            rightTitle: "优化后",
            leftEyebrow: "方案甲",
            rightEyebrow: "方案乙",
            leftSubtitle: "手工剪辑流程",
            rightSubtitle: "智能自动成片",
            centerBadge: "对比",
          },
        },
        {
          overlay_id: "ov_svg",
          template_props: {
            label: "开放视频",
            sublabel: "矢量动效",
          },
        },
      ],
    });

    expect(applied.branchName).toBe("dub-zh-cn");
    expect(applied.updatedOverlays).toBe(3);

    const localizedTl = applied.nextProject.branches["dub-zh-cn"]!;
    const localizedKinetic = localizedTl.overlays.find((o) => o.id === "ov_kinetic")!;
    expect(localizedKinetic.render_code).toContain("为创作者而生");
    expect(localizedKinetic.render_code).toContain("绝不妥协");
    expect(localizedKinetic.render_code).toContain("创作者");
    expect(localizedKinetic.render_code).not.toContain("BUILT FOR CREATORS");
    expect(localizedKinetic.render_code).not.toContain("ZERO COMPROMISE");
    expect(localizedKinetic.text).toBe("为创作者而生");

    const localizedSplit = localizedTl.overlays.find((o) => o.id === "ov_split")!;
    expect(localizedSplit.render_code).toContain("优化前");
    expect(localizedSplit.render_code).toContain("优化后");
    expect(localizedSplit.render_code).toContain("方案甲");
    expect(localizedSplit.render_code).toContain("方案乙");
    expect(localizedSplit.render_code).toContain("手工剪辑流程");
    expect(localizedSplit.render_code).toContain("智能自动成片");
    expect(localizedSplit.render_code).toContain("对比");
    expect(localizedSplit.render_code).not.toContain("BEFORE");
    expect(localizedSplit.render_code).not.toContain("AFTER");
    expect(localizedSplit.text).toBe("优化前 vs 优化后");

    const localizedSvg = localizedTl.overlays.find((o) => o.id === "ov_svg")!;
    expect(localizedSvg.render_code).toContain("开放视频");
    expect(localizedSvg.render_code).toContain("矢量动效");
    expect(localizedSvg.render_code).not.toContain("VECTOR MOTION");

    // Original main branch remains strictly untouched
    const origKinetic = project.branches.main!.overlays.find((o) => o.id === "ov_kinetic")!;
    const origSplit = project.branches.main!.overlays.find((o) => o.id === "ov_split")!;
    const origSvg = project.branches.main!.overlays.find((o) => o.id === "ov_svg")!;
    expect(origKinetic.template_props).toEqual(kineticProps);
    expect(origKinetic.render_code).toContain("BUILT FOR CREATORS");
    expect(origKinetic.render_code).toContain("ZERO COMPROMISE");
    expect(origSplit.template_props).toEqual(splitProps);
    expect(origSplit.render_code).toContain("BEFORE");
    expect(origSplit.render_code).toContain("AFTER");
    expect(origSplit.text).toBe("BEFORE vs AFTER");
    expect(origSvg.template_props).toEqual(svgProps);
    expect(origSvg.render_code).toContain("VECTOR MOTION");
  });

  it("extracts comparison_bars source prop and falls back to single-sided diagonal_split title when only one side is present", () => {
    const project = makeSampleProject();
    const barsProps = {
      title: "KEY METRICS",
      subtitle: "Annual Summary",
      source: "Internal Benchmark 2026",
      items: [
        { label: "Option A", value: 24, unit: "%" },
        { label: "Option B", value: 48, unit: "%" },
      ],
    };
    const oneSidedSplitProps = {
      leftTitle: "BEFORE",
      rightTitle: "",
    };

    project.branches.main!.overlays = [
      {
        id: "ov_bars",
        kind: "custom_canvas",
        timeline_start: 0,
        duration: 4.8,
        text: "KEY METRICS",
        x: 0.5,
        y: 0.5,
        font_size: 32,
        color: "#ffffff",
        bg_color: "transparent",
        template_id: "comparison_bars",
        template_props: barsProps,
        render_code: compileMotionTemplateToCode("comparison_bars", barsProps),
      },
      {
        id: "ov_split_one_side",
        kind: "custom_canvas",
        timeline_start: 5,
        duration: 4.5,
        text: "BEFORE",
        x: 0.5,
        y: 0.5,
        font_size: 32,
        color: "#ffffff",
        bg_color: "transparent",
        template_id: "diagonal_split",
        template_props: oneSidedSplitProps,
        render_code: compileMotionTemplateToCode("diagonal_split", oneSidedSplitProps),
      },
    ];

    const extracted = extractLocalizableContent(project.branches.main!, project.assets);
    expect(extracted.overlays).toHaveLength(2);
    expect(extracted.overlays[0]).toMatchObject({
      overlay_id: "ov_bars",
      template_id: "comparison_bars",
      template_props_text: {
        title: "KEY METRICS",
        subtitle: "Annual Summary",
        source: "Internal Benchmark 2026",
      },
    });

    const applied = applyLocalizedBranch(project, {
      targetLanguage: "zh-CN",
      overlayTranslations: [
        {
          overlay_id: "ov_bars",
          template_props: {
            title: "核心指标",
            subtitle: "年度汇总",
            source: "内部基准测试 2026",
          },
        },
        {
          overlay_id: "ov_split_one_side",
          template_props: {
            leftTitle: "优化前",
            rightTitle: "",
          },
        },
      ],
    });

    const localizedTl = applied.nextProject.branches["dub-zh-cn"]!;
    const localizedBars = localizedTl.overlays.find((o) => o.id === "ov_bars")!;
    expect(localizedBars.render_code).toContain("内部基准测试 2026");
    expect(localizedBars.render_code).not.toContain("Internal Benchmark 2026");
    expect(localizedBars.text).toBe("核心指标");

    const localizedOneSide = localizedTl.overlays.find((o) => o.id === "ov_split_one_side")!;
    expect(localizedOneSide.text).toBe("优化前");
    expect(localizedOneSide.render_code).toContain("优化前");
  });
});
