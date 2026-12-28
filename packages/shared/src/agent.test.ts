import { describe, expect, it } from "vitest";
import {
  applyVisualDailiesToAsset,
  detectRepeatedTakeGroups,
  isPlaceholderVisualCaption,
  needsVisualDailiesIndex,
  parseSubtitleCues,
  searchProjectMedia,
} from "./agent";
import { makeAsset } from "./test/fixtures";

describe("agent media logging, repeated takes, subtitle parsing, and search", () => {
  it("groups both English and space-free Chinese repeated spoken takes accurately", () => {
    const en1 = makeAsset({
      id: "en1",
      signals: {
        transcript: "Welcome back to OpenVideo studio where we edit faster with local tools",
      },
    });
    const en2 = makeAsset({
      id: "en2",
      signals: {
        transcript: "Welcome back to OpenVideo studio where we edit faster with local AI tools",
      },
    });
    const enDifferent = makeAsset({
      id: "en3",
      signals: {
        transcript: "Finally export your project in four K resolution with broadcast loudness",
      },
    });
    const zh1 = makeAsset({
      id: "zh1",
      signals: {
        transcript: "今天我们来看看这款本地视频剪辑工具如何快速完成智能粗剪和字幕对齐",
      },
    });
    const zh2 = makeAsset({
      id: "zh2",
      signals: {
        transcript: "今天我们来看看这款本地视频剪辑工具如何快速完成智能粗剪和字幕制作",
      },
    });
    const zhDifferent = makeAsset({
      id: "zh3",
      signals: {
        transcript: "片尾音乐记得加上两秒淡出效果并检查全局响度标准",
      },
    });

    const groups = detectRepeatedTakeGroups([en1, en2, enDifferent, zh1, zh2, zhDifferent]);
    expect(groups.get("en1")).toBeDefined();
    expect(groups.get("en1")).toBe(groups.get("en2"));
    expect(groups.has("en3")).toBe(false);

    expect(groups.get("zh1")).toBeDefined();
    expect(groups.get("zh1")).toBe(groups.get("zh2"));
    expect(groups.has("zh3")).toBe(false);
  });

  it("identifies placeholder captions, indexing needs, and merges visual dailies non-destructively", () => {
    expect(isPlaceholderVisualCaption("")).toBe(true);
    expect(isPlaceholderVisualCaption("   ")).toBe(true);
    expect(isPlaceholderVisualCaption("Wide establishing shot of harbor at dusk")).toBe(false);

    const raw = makeAsset({
      id: "v01",
      keyframes: [{ time: 1.0, thumb_path: "/thumb/kf1.jpg" }],
      signals: { transcript: "Keep this transcript" },
    });
    expect(needsVisualDailiesIndex(raw)).toBe(true);

    const merged = applyVisualDailiesToAsset(raw, {
      id: "v01",
      caption: "Aerial tracking shot over coastal bridge",
      tags: ["aerial", "bridge"],
      hookScore: 0.91,
      usability: "hero",
      editorialRole: "establishing",
      shotScale: "aerial",
      cameraMotion: "smooth",
      frameCaptions: [{ time: 1.0, caption: "Bridge towers in morning fog" }],
    });
    expect(merged.signals.visual_indexed).toBe(true);
    expect(merged.signals.transcript).toBe("Keep this transcript");
    expect(merged.keyframes?.[0]?.caption).toBe("Bridge towers in morning fog");
    expect(needsVisualDailiesIndex(merged)).toBe(false);
  });

  it("parses SRT and WebVTT subtitles cleanly across BOM, CRLF, NOTE blocks, and cue settings", () => {
    const srt =
      "\uFEFF1\r\n00:00:01,200 --> 00:00:03,500\r\nHello world\r\nSecond line\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,250\r\n<i>Clean cue</i>\r\n";
    const srtCues = parseSubtitleCues(srt);
    expect(srtCues).toHaveLength(2);
    expect(srtCues[0]).toMatchObject({ start: 1.2, end: 3.5 });
    expect(srtCues[0]!.text).toContain("Hello world");

    const vtt =
      "WEBVTT\n\nNOTE translator comment\n\n00:01.000 --> 00:03.250 align:center position:50%\nOpening line\n";
    const vttCues = parseSubtitleCues(vtt);
    expect(vttCues).toHaveLength(1);
    expect(vttCues[0]).toMatchObject({ start: 1.0, end: 3.25, text: "Opening line" });
  });

  it("filters Media Bin assets by query, kind, usability, stability, and excludes culled clips", () => {
    const assets = [
      makeAsset({
        id: "v01",
        kind: "video",
        signals: {
          visual_caption: "Harbor sunset boat",
          usability: "hero",
          editorial_role: "establishing",
          camera_stability: 88,
        },
      }),
      makeAsset({
        id: "v02",
        kind: "video",
        signals: {
          visual_caption: "Harbor shaky handheld",
          usability: "usable",
          camera_stability: 32,
        },
      }),
      makeAsset({
        id: "v03",
        kind: "video",
        signals: {
          visual_caption: "Harbor culled frame",
          culled: true,
        },
      }),
    ];

    const hits = searchProjectMedia(assets, {
      query: "harbor",
      min_stability: 60,
    });
    expect(hits.total_matches).toBe(1);
    expect(hits.matches.map((h) => h.id)).toEqual(["v01"]);
  });
});
