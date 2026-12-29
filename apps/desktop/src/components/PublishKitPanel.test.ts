import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildFallbackPublishCopy,
  formatPublishKitMarkdown,
  type MediaAsset,
  type OverlayClip,
  type Project,
  type Timeline,
  type VideoClip,
} from "@video-editor/shared";
import {
  PublishKitPanel,
  formatChaptersPlainText,
  parseChaptersText,
  renderCoverPosterCanvas,
  type CoverPosterTheme,
} from "./PublishKitPanel";

function createRecordingCanvas(width = 1280, height = 720) {
  const texts: string[] = [];
  const fillRects: Array<[number, number, number, number]> = [];
  let saveCount = 0;
  let restoreCount = 0;

  const grad = { addColorStop: () => {} };
  const raw: Record<string, unknown> = {
    canvas: { width, height },
    globalAlpha: 1,
    fillStyle: "#000",
    strokeStyle: "#000",
    font: "20px sans-serif",
    textAlign: "left",
    textBaseline: "top",
    lineWidth: 1,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: () => {
      saveCount += 1;
    },
    restore: () => {
      restoreCount += 1;
    },
    beginPath: () => {},
    closePath: () => {},
    rect: () => {},
    roundRect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: (x: number, y: number, w: number, h: number) => {
      fillRects.push([x, y, w, h]);
    },
    drawImage: () => {},
    createLinearGradient: () => grad,
    measureText: (txt: string) => ({ width: String(txt).length * 14 }),
    fillText: (txt: string) => {
      texts.push(String(txt));
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    texts,
    fillRects,
    get saveCount() {
      return saveCount;
    },
    get restoreCount() {
      return restoreCount;
    },
  };
}

function makeFixtureProject(): { project: Project; timeline: Timeline } {
  const asset: MediaAsset = {
    id: "v01",
    filename: "workshop_demo.mp4",
    path: "/tmp/workshop_demo.mp4",
    proxy_path: "/tmp/workshop_demo.mp4",
    thumb_path: "/tmp/workshop_demo.jpg",
    kind: "video",
    duration_sec: 30,
    fps: 30,
    width: 1920,
    height: 1080,
    has_audio: true,
    keyframes: [
      { time: 2, thumb_path: "/tmp/k1.jpg", sharpness: 88, brightness: 0.5 },
      { time: 14, thumb_path: "/tmp/k2.jpg", sharpness: 92, brightness: 0.48 },
      { time: 26, thumb_path: "/tmp/k3.jpg", sharpness: 85, brightness: 0.52 },
    ],
    signals: {
      sharpness: 86,
      brightness: 0.5,
      contrast: 0.6,
      saturation: 0.55,
      quality_score: 88,
      orientation: "landscape",
      scene_group: 1,
      culled: false,
      dominant_hex: "#223344",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      tags: ["tutorial", "editing"],
      transcript: "Today we walk through building a responsive studio workflow from start to finish.",
    },
  };

  const clip: VideoClip = {
    id: "c01",
    asset_id: "v01",
    track: 1,
    timeline_start: 0,
    duration: 28,
    source_in: 0,
    speed: 1,
    volume: 1,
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
    label: "Workshop Walkthrough",
    alternatives: [],
  };

  const overlays: OverlayClip[] = [
    {
      id: "ov_title",
      kind: "title",
      timeline_start: 0.2,
      duration: 3,
      text: "Studio Workflow Guide",
      subtext: "Fast Setup",
      x: 0.5,
      y: 0.5,
      font_size: 56,
      color: "#ffffff",
      bg_color: "transparent",
      animation: "fade",
    },
    {
      id: "ov_ch2",
      kind: "chapter_bumper",
      timeline_start: 12,
      duration: 2,
      text: "Timeline Pacing",
      subtext: "Part 2",
      x: 0.5,
      y: 0.5,
      font_size: 48,
      color: "#ffffff",
      bg_color: "transparent",
      animation: "fade",
    },
  ];

  const timeline: Timeline = {
    id: "main",
    name: "Main Cut",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [clip],
    audio_clips: [],
    overlays,
    markers: [{ id: "m1", time: 20, label: "Final Export", kind: "chapter" }],
    color_look: "natural",
    letterbox: false,
    vignette: false,
    film_grain: 0,
    chapter_bar: false,
    sound_fx: false,
    voice_enhance: false,
  };

  const project: Project = {
    version: 1,
    name: "Studio Workflow Guide",
    root_dir: "/tmp",
    project_dir: "/tmp/proj",
    assets: [asset],
    active_branch: "main",
    branches: { main: timeline },
    duel_cards: [],
  };

  return { project, timeline };
}

describe("PublishKitPanel and renderCoverPosterCanvas", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders all 3 cover themes with balanced ctx.save/restore, zero NaN/undefined, and zero debug candidate badges by default", () => {
    const themes: CoverPosterTheme[] = ["contrast_dark", "clean_light", "accent_banner"];
    for (const theme of themes) {
      const rec = createRecordingCanvas(1280, 720);
      renderCoverPosterCanvas(rec.ctx, {
        width: 1280,
        height: 720,
        headline: "Studio Workflow Guide",
        subtitle: "3 Chapters · 00:28",
        theme,
        accentColor: "#5b8cff",
      });
      expect(rec.saveCount, `${theme} save/restore mismatch`).toBe(rec.restoreCount);
      expect(rec.saveCount).toBeGreaterThan(0);
      expect(rec.fillRects.length).toBeGreaterThan(0);
      expect(rec.texts.some((t) => t.includes("Studio Workflow"))).toBe(true);
      for (const drawn of rec.texts) {
        expect(drawn).not.toContain("NaN");
        expect(drawn).not.toContain("undefined");
        expect(drawn).not.toContain("Hook");
        expect(drawn).not.toContain("Mid-Peak");
        expect(drawn).not.toContain("Finale");
      }
    }

    // Explicit user-provided badgeText still renders cleanly when non-empty
    const badgeRec = createRecordingCanvas(1280, 720);
    renderCoverPosterCanvas(badgeRec.ctx, {
      width: 1280,
      height: 720,
      headline: "Studio Workflow Guide",
      theme: "contrast_dark",
      badgeText: "EP 04",
    });
    expect(badgeRec.texts).toContain("EP 04");
    expect(badgeRec.saveCount).toBe(badgeRec.restoreCount);

    // Zero-dimension guard returns early cleanly
    const zeroRec = createRecordingCanvas(0, 0);
    renderCoverPosterCanvas(zeroRec.ctx, {
      width: 0,
      height: 0,
      headline: "Ignored",
      theme: "contrast_dark",
    });
    expect(zeroRec.saveCount).toBe(0);
  });

  it("round-trips editable chapter timestamps and renders PublishKitPanel offline with required testids", () => {
    const { project, timeline } = makeFixtureProject();
    const kit = buildFallbackPublishCopy(project, timeline);
    expect(kit.title_hooks).toHaveLength(3);
    expect(kit.cover_candidates).toHaveLength(3);
    expect(kit.chapters[0]?.timestamp).toBe("00:00");

    const text = formatChaptersPlainText(kit.chapters);
    const reparsed = parseChaptersText(text);
    expect(reparsed.length).toBe(kit.chapters.length);
    expect(reparsed[0]?.timestamp).toBe("00:00");

    const md = formatPublishKitMarkdown(kit);
    expect(md).toContain("# Publish Kit: Studio Workflow Guide");
    expect(md).toContain("## Chapters");

    const html = renderToStaticMarkup(
      createElement(PublishKitPanel, {
        project,
        timeline,
        aiConnected: true,
        aiConfig: { baseUrl: "http://127.0.0.1:11434/v1", apiKey: "k", model: "gpt-4o" },
      })
    );
    expect(html).toContain('data-testid="publish-kit-panel"');
    expect(html).toContain('data-testid="publish-cover-candidate"');
    expect(html).toContain('data-testid="publish-download-cover-btn"');
    expect(html).toContain('data-testid="publish-chapters-list"');
    expect(html).toContain('data-testid="publish-copy-md-btn"');
    expect(html).toContain('data-testid="publish-download-md-btn"');
    expect(html).toContain('data-testid="publish-enhance-ai-btn"');
    expect(html).toContain("Studio Workflow Guide");
    // Enforce zero native OS color emojis in rendered UI chrome
    expect(/\p{Emoji_Presentation}/u.test(html)).toBe(false);
  });
});
