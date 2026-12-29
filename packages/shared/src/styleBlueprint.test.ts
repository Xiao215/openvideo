import { describe, expect, it } from "vitest";
import {
  buildStyleBlueprintFromFingerprint,
  formatStyleBlueprintForDirector,
  normalizeStyleBlueprint,
  summarizeFingerprintToMarkdown,
} from "./styleBlueprint";
import type { ReferenceVideoFingerprint } from "./types";

function makeFingerprint(
  overrides: Partial<ReferenceVideoFingerprint> = {}
): ReferenceVideoFingerprint {
  return {
    source_path: "/refs/sample_ref.mp4",
    filename: "sample_ref.mp4",
    width: 1920,
    height: 1080,
    aspect_ratio: "16:9",
    duration_sec: 45,
    fps: 30,
    shot_count: 15,
    cut_timestamps: [2.1, 4.4, 8.0, 12.2, 16.5],
    avg_shot_sec: 3.0,
    median_shot_sec: 2.8,
    min_shot_sec: 1.2,
    max_shot_sec: 5.4,
    cuts_per_minute: 20,
    opening_5s_cuts: 2,
    avg_brightness: 0.44,
    avg_contrast: 0.62,
    avg_saturation: 0.48,
    warmth_bias: 0.24,
    dark_frame_ratio: 0.15,
    bright_frame_ratio: 0.1,
    dominant_palette: ["#1e293b", "#f59e0b", "#e2e8f0"],
    has_audio: true,
    bpm: 118,
    audio_class: "speech",
    speech_ratio: 0.72,
    pause_count: 6,
    avg_pause_sec: 0.45,
    energy_dynamic_range: 0.58,
    contact_sheet_path: "/refs/contact_sheet.jpg",
    sampled_timestamps: [1, 5, 10, 20, 35],
    ...overrides,
  };
}

describe("styleBlueprint", () => {
  it("summarizes ReferenceVideoFingerprint into objective Markdown metrics", () => {
    const md = summarizeFingerprintToMarkdown(makeFingerprint());
    expect(md).toContain("sample_ref.mp4");
    expect(md).toContain("1920x1080 (16:9)");
    expect(md).toContain("15 shots, 20 cuts/min");
    expect(md).toContain("avg 3s, median 2.8s");
    expect(md).toContain("warm");
    expect(md).toContain("`#1e293b`");
    expect(md).toContain("~118 BPM");
    expect(md).toContain("speech ratio 72%");
  });

  it("builds a normalized StyleBlueprint and emits strictly genre-neutral Director guidance", () => {
    const bp = buildStyleBlueprintFromFingerprint(makeFingerprint(), {
      name: "Snappy Explainer Cadence",
      createdAt: "2026-05-01T10:00:00Z",
      tags: ["Fast-Paced", "Explainer", "fast-paced"],
      editorial_notes: {
        pacing_summary: "Quick opening hook followed by steady 3s cuts",
        framing_and_layout: "Clean centered subject with occasional 60/40 split diagrams",
        typography_style: "Bold sans-serif titles with high contrast",
        do_not_copy: "Ignore the reference video's specific software UI and brand colors",
      },
    });

    expect(bp.id).toBe("bp-snappy-explainer-cadence");
    expect(bp.created_at).toBe("2026-05-01T10:00:00.000Z");
    expect(bp.tags).toEqual(["fast-paced", "explainer"]);

    const block = formatStyleBlueprintForDirector(bp);
    expect(block).toContain('ACTIVE STYLE BLUEPRINT: "Snappy Explainer Cadence"');
    expect(block).toContain("NEVER copy the reference video's topic, literal text");
    expect(block).toContain("~3s avg / 2.8s median");
    expect(block).toContain("opening 5s hook has 2 cuts");
    expect(block).toContain("tempo ~118 BPM");
    expect(block).toContain("Pacing Notes: Quick opening hook");
    expect(block).toContain("Do Not Copy: Ignore the reference video's specific software UI");
  });

  it("defensively normalizes untrusted JSON blueprints and rejects malformed payloads", () => {
    expect(normalizeStyleBlueprint(null)).toBeNull();
    expect(normalizeStyleBlueprint("{bad json")).toBeNull();
    expect(normalizeStyleBlueprint({ id: "x" })).toBeNull();

    const normalized = normalizeStyleBlueprint(
      JSON.stringify({
        id: "  My Custom / Style! ",
        name: "Custom Look",
        created_at: "not-a-date",
        fingerprint: {
          filename: "clip.mov",
          width: 1080,
          height: 1920,
          duration_sec: 22.4,
          fps: Number.NaN,
          avg_brightness: 2.5,
          warmth_bias: -5,
          dominant_palette: ["#ABC", "not-a-color", "#112233", "#aabbcc"],
          cut_timestamps: [9, -1, 3.2, Number.POSITIVE_INFINITY],
          has_audio: false,
        },
        editorial_notes: {
          pacing_summary: "  Measured cuts  ",
          typography_style: "   ",
        },
      })
    );

    expect(normalized).not.toBeNull();
    expect(normalized!.id).toBe("my-custom-style");
    expect(normalized!.fingerprint.aspect_ratio).toBe("9:16");
    expect(normalized!.fingerprint.fps).toBe(30);
    expect(normalized!.fingerprint.avg_brightness).toBe(1);
    expect(normalized!.fingerprint.warmth_bias).toBe(-1);
    expect(normalized!.fingerprint.dominant_palette).toEqual(["#aabbcc", "#112233"]);
    expect(normalized!.fingerprint.cut_timestamps).toEqual([3.2, 9]);
    expect(normalized!.fingerprint.audio_class).toBe("silent");
    expect(normalized!.editorial_notes).toEqual({ pacing_summary: "Measured cuts" });
  });
});
