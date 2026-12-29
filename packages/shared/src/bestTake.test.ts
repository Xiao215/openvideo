import { describe, expect, it } from "vitest";
import {
  assembleBestTakesPlan,
  clusterMultiTakes,
  scoreTakeAsset,
} from "./bestTake";
import type { MediaAsset, Timeline, TranscriptWord } from "./types";

function makeWords(text: string, startSec: number, stepSec: number, gapAfterIdx?: { idx: number; gapSec: number }): TranscriptWord[] {
  const parts = text.split(/\s+/).filter(Boolean);
  let t = startSec;
  return parts.map((word, idx) => {
    const start = Math.round(t * 100) / 100;
    const end = Math.round((t + stepSec * 0.85) * 100) / 100;
    t += stepSec;
    if (gapAfterIdx && gapAfterIdx.idx === idx) {
      t += gapAfterIdx.gapSec;
    }
    return { word, start, end };
  });
}

function makeAsset(overrides: Partial<MediaAsset> & { id: string }): MediaAsset {
  return {
    id: overrides.id,
    path: `/media/${overrides.id}.mp4`,
    filename: overrides.filename ?? `${overrides.id}.mp4`,
    kind: overrides.kind ?? "video",
    width: 1920,
    height: 1080,
    duration_sec: overrides.duration_sec ?? 6,
    fps: 30,
    has_audio: overrides.has_audio ?? true,
    proxy_path: `/proxy/${overrides.id}.mp4`,
    thumb_path: `/thumb/${overrides.id}.jpg`,
    captured_at: overrides.captured_at ?? null,
    signals: {
      sharpness: 82,
      brightness: 0.48,
      contrast: 0.55,
      saturation: 0.5,
      quality_score: 86,
      orientation: "landscape",
      scene_group: 1,
      culled: false,
      dominant_hex: "#445566",
      beats: [],
      energy_curve: [],
      speech_segments: [],
      tags: [],
      ...overrides.signals,
    },
  };
}

function makeEmptyTimeline(): Timeline {
  return {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    markers: [],
  };
}

describe("bestTake", () => {
  it("clusters multi-take videos by transcript similarity or take_group and ignores non-video/silent assets", () => {
    const assets: MediaAsset[] = [
      makeAsset({
        id: "t1_a",
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          transcript: "Welcome back everyone today we are testing the new compact camera lens in studio lighting",
        },
      }),
      makeAsset({
        id: "t1_b",
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          transcript: "Um welcome back everyone today we are testing the new compact camera lens under studio lighting",
        },
      }),
      makeAsset({
        id: "t2_a",
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          transcript: "Next let us compare battery endurance during continuous four k recording sessions",
        },
      }),
      makeAsset({
        id: "meta_1",
        signals: { ...makeAsset({ id: "tmp" }).signals, take_group: "Outro-Line" },
      }),
      makeAsset({
        id: "meta_2",
        signals: { ...makeAsset({ id: "tmp" }).signals, take_group: "outro-line" },
      }),
      // Should be strictly ignored: silent video without transcript or take_group
      makeAsset({ id: "silent_broll", has_audio: false }),
      makeAsset({ id: "silent_broll_2", has_audio: false }),
      // Should be strictly ignored: audio/photo assets
      makeAsset({
        id: "audio_vo",
        kind: "audio",
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          transcript: "Welcome back everyone today we are testing the new compact camera lens in studio lighting",
        },
      }),
      makeAsset({ id: "still_photo", kind: "photo" }),
    ];

    const groups = clusterMultiTakes(assets);
    expect(groups).toHaveLength(3);

    const introGroup = groups.find((g) => g.asset_ids.includes("t1_a"));
    expect(introGroup?.asset_ids).toEqual(["t1_a", "t1_b"]);
    expect(introGroup?.source).toBe("transcript_similarity");

    const batteryGroup = groups.find((g) => g.asset_ids.includes("t2_a"));
    expect(batteryGroup?.asset_ids).toEqual(["t2_a"]);

    const outroGroup = groups.find((g) => g.asset_ids.includes("meta_1"));
    expect(outroGroup?.asset_ids).toEqual(["meta_1", "meta_2"]);
    expect(outroGroup?.source).toBe("metadata");

    const allClusteredIds = groups.flatMap((g) => g.asset_ids);
    expect(allClusteredIds).not.toContain("silent_broll");
    expect(allClusteredIds).not.toContain("audio_vo");
    expect(allClusteredIds).not.toContain("still_photo");
  });

  it("scores clean crisp takes higher than filler-heavy, paused, stuttered, or poorly exposed takes", () => {
    const cleanText = "Today we compare three workflow tools that save hours every single week during production";
    const cleanTake = makeAsset({
      id: "clean",
      duration_sec: 6,
      signals: {
        ...makeAsset({ id: "tmp" }).signals,
        sharpness: 90,
        brightness: 0.5,
        quality_score: 92,
        transcript: cleanText,
        // 14 words over ~5.6s => ~150 WPM (dead center of 115..175 optimal band)
        transcript_words: makeWords(cleanText, 0.2, 0.4),
      },
    });

    const roughText = "Um today today uh we compare er three workflow tools basically that save hours";
    const roughTake = makeAsset({
      id: "rough",
      duration_sec: 12,
      signals: {
        ...makeAsset({ id: "tmp" }).signals,
        sharpness: 45,
        brightness: 0.14,
        quality_score: 48,
        transcript: roughText,
        transcript_words: makeWords(roughText, 0.2, 0.75, { idx: 4, gapSec: 2.0 }),
      },
    });

    const cleanRes = scoreTakeAsset(cleanTake);
    const roughRes = scoreTakeAsset(roughTake);

    expect(cleanRes.score).toBeGreaterThan(85);
    expect(cleanRes.breakdown.filler_ratio).toBe(0);
    expect(cleanRes.breakdown.long_pause_count).toBe(0);
    expect(cleanRes.breakdown.stutter_count).toBe(0);
    expect(cleanRes.breakdown.pace_score).toBe(25);

    expect(roughRes.score).toBeLessThan(cleanRes.score - 30);
    expect(roughRes.breakdown.filler_ratio).toBeGreaterThan(0.2);
    expect(roughRes.breakdown.long_pause_count).toBeGreaterThanOrEqual(1);
    expect(roughRes.breakdown.stutter_count).toBeGreaterThanOrEqual(1);
    expect(roughRes.breakdown.visual_score).toBeLessThan(cleanRes.breakdown.visual_score);
  });

  it("assembles best takes onto V1 with alternatives and generates DuelCards for multi-take groups", () => {
    const line1 = "First we inspect the microphone gain level before starting the main session";
    const line1Rough = "Um first uh we inspect inspect the microphone gain level before starting";
    const line2 = "Second we verify camera exposure and focus lock across the frame";

    const assets: MediaAsset[] = [
      makeAsset({
        id: "take1_bad",
        filename: "scene1_take1.mp4",
        duration_sec: 7,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          quality_score: 55,
          sharpness: 50,
          transcript: line1Rough,
          transcript_words: makeWords(line1Rough, 0.1, 0.55, { idx: 3, gapSec: 1.8 }),
        },
      }),
      makeAsset({
        id: "take1_good",
        filename: "scene1_take2.mp4",
        duration_sec: 5,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          quality_score: 94,
          sharpness: 92,
          brightness: 0.49,
          transcript: line1,
          transcript_words: makeWords(line1, 0.1, 0.4),
        },
      }),
      makeAsset({
        id: "take2_solo",
        filename: "scene2_take1.mp4",
        duration_sec: 4.5,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          quality_score: 85,
          transcript: line2,
          transcript_words: makeWords(line2, 0.1, 0.4),
        },
      }),
    ];

    const plan = assembleBestTakesPlan(assets, makeEmptyTimeline());

    expect(plan.groups).toHaveLength(2);
    expect(plan.multi_take_group_count).toBe(1);
    expect(plan.selected_asset_ids).toEqual(["take1_good", "take2_solo"]);

    const v1 = plan.proposed_timeline.video_clips.filter((c) => c.track === 1);
    expect(v1).toHaveLength(2);
    expect(v1[0]!.asset_id).toBe("take1_good");
    expect(v1[0]!.alternatives).toEqual(["take1_bad"]);
    expect(v1[0]!.timeline_start).toBe(0);
    expect(v1[1]!.asset_id).toBe("take2_solo");
    expect(v1[1]!.timeline_start).toBe(5);

    expect(plan.duel_cards).toHaveLength(1);
    expect(plan.duel_cards[0]!.clip_id).toBe(v1[0]!.id);
    expect(plan.duel_cards[0]!.option_a.asset_id).toBe("take1_good");
    expect(plan.duel_cards[0]!.option_b.asset_id).toBe("take1_bad");
  });

  it("derives group.label and V1 clip.label from the winning take's clean transcript instead of an earlier filler-heavy take", () => {
    const roughIntro = "Um uh welcome to OpenVideo Studio";
    const cleanIntro = "Welcome to OpenVideo Studio";

    const assets: MediaAsset[] = [
      makeAsset({
        id: "intro_take1",
        filename: "intro_take1.mp4",
        duration_sec: 4.5,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          quality_score: 68,
          sharpness: 65,
          transcript: roughIntro,
          transcript_words: makeWords(roughIntro, 0.1, 0.6),
        },
      }),
      makeAsset({
        id: "intro_take2",
        filename: "intro_take2.mp4",
        duration_sec: 2.5,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          quality_score: 92,
          sharpness: 90,
          brightness: 0.49,
          transcript: cleanIntro,
          transcript_words: makeWords(cleanIntro, 0.1, 0.4),
        },
      }),
    ];

    const plan = assembleBestTakesPlan(assets, makeEmptyTimeline());

    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.best_asset_id).toBe("intro_take2");
    expect(plan.groups[0]!.label).toBe("Welcome to OpenVideo Studio");
    expect(plan.groups[0]!.label.startsWith("Um")).toBe(false);

    expect(plan.proposed_timeline.video_clips).toHaveLength(1);
    expect(plan.proposed_timeline.video_clips[0]!.asset_id).toBe("intro_take2");
    expect(plan.proposed_timeline.video_clips[0]!.label).toBe("Welcome to OpenVideo Studio");
    expect(plan.proposed_timeline.video_clips[0]!.label.startsWith("Um")).toBe(false);

    expect(plan.duel_cards).toHaveLength(1);
    expect(plan.duel_cards[0]!.title).toBe("Best Take: Welcome to OpenVideo Studio");
  });

  it("strips leading filler words even when the winning take begins with fillers and falls back when all words are fillers", () => {
    const fillerStartText = "Um, uh... welcome to the live studio walkthrough";
    const allFillersText = "Um uh er";

    const assets: MediaAsset[] = [
      makeAsset({
        id: "single_leading_filler",
        filename: "single_leading_filler.mp4",
        duration_sec: 4,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          transcript: fillerStartText,
          transcript_words: makeWords(fillerStartText, 0.1, 0.4),
        },
      }),
      makeAsset({
        id: "all_fillers_meta",
        filename: "all_fillers.mp4",
        duration_sec: 2,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          take_group: "Warmup",
          transcript: allFillersText,
          transcript_words: makeWords(allFillersText, 0.1, 0.4),
        },
      }),
    ];

    const plan = assembleBestTakesPlan(assets, makeEmptyTimeline());

    const leadingGroup = plan.groups.find((g) => g.best_asset_id === "single_leading_filler")!;
    expect(leadingGroup.label).toBe("welcome to the live studio walkthrough");
    expect(
      plan.proposed_timeline.video_clips.find((c) => c.asset_id === "single_leading_filler")?.label
    ).toBe("welcome to the live studio walkthrough");

    const allFillersGroup = plan.groups.find((g) => g.best_asset_id === "all_fillers_meta")!;
    expect(allFillersGroup.label).toBe("Warmup: Um uh er");
  });

  it("converges iteratively when stripping mixed CJK and English leading filler words", () => {
    const mixedCjkFirst = "嗯，uh welcome to OpenVideo";
    const mixedAlternating = "Um, 嗯，uh... 呃，Welcome to OpenVideo Studio";

    const assets: MediaAsset[] = [
      makeAsset({
        id: "mixed_cjk_first",
        filename: "mixed_cjk_first.mp4",
        duration_sec: 3.5,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          take_group: "MixedA",
          transcript: mixedCjkFirst,
          transcript_words: makeWords(mixedCjkFirst, 0.1, 0.4),
        },
      }),
      makeAsset({
        id: "mixed_alternating",
        filename: "mixed_alternating.mp4",
        duration_sec: 4,
        signals: {
          ...makeAsset({ id: "tmp" }).signals,
          take_group: "MixedB",
          transcript: mixedAlternating,
          transcript_words: makeWords(mixedAlternating, 0.1, 0.4),
        },
      }),
    ];

    const plan = assembleBestTakesPlan(assets, makeEmptyTimeline());

    const groupA = plan.groups.find((g) => g.best_asset_id === "mixed_cjk_first")!;
    expect(groupA.label).toBe("MixedA: welcome to OpenVideo");
    expect(
      plan.proposed_timeline.video_clips.find((c) => c.asset_id === "mixed_cjk_first")?.label
    ).toBe("MixedA: welcome to OpenVideo");

    const groupB = plan.groups.find((g) => g.best_asset_id === "mixed_alternating")!;
    expect(groupB.label).toBe("MixedB: Welcome to OpenVideo Studio");
    expect(
      plan.proposed_timeline.video_clips.find((c) => c.asset_id === "mixed_alternating")?.label
    ).toBe("MixedB: Welcome to OpenVideo Studio");
  });
});
