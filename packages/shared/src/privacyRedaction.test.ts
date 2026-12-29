import { describe, expect, it } from "vitest";
import {
  buildPrivacyBlurOverlay,
  evaluatePrivacyBoxAtTime,
  parseVlmPrivacyDetections,
} from "./privacyRedaction";

describe("privacyRedaction", () => {
  it("interpolates motion_track piecewise-linearly and clamps endpoints & NaN safely", () => {
    const overlay = buildPrivacyBlurOverlay(
      {
        label: "License Plate",
        start_sec: 2,
        end_sec: 6,
        x: 0.2,
        y: 0.5,
        box_width: 0.16,
        box_height: 0.08,
        style: "pixelate",
        strength: 0.8,
        track: [
          { time_sec: 4, x: 0.8, y: 0.7, box_width: 0.24, box_height: 0.12 },
          { time_sec: 0, x: 0.2, y: 0.5, box_width: 0.16, box_height: 0.08 },
          { time_sec: 2, x: 0.5, y: 0.6, box_width: 0.2, box_height: 0.1 },
        ],
      },
      0
    );

    expect(overlay.kind).toBe("privacy_blur");
    expect(overlay.id).toBe("ov_priv_01");
    expect(overlay.duration).toBe(4);
    expect(overlay.privacy_style).toBe("pixelate");
    expect(overlay.blur_strength).toBe(0.8);

    // Before first point clamps to first point
    expect(evaluatePrivacyBoxAtTime(overlay, -1)).toEqual({
      x: 0.2,
      y: 0.5,
      box_width: 0.16,
      box_height: 0.08,
    });

    // Midpoint between 0s and 2s => t=1s
    expect(evaluatePrivacyBoxAtTime(overlay, 1)).toEqual({
      x: 0.35,
      y: 0.55,
      box_width: 0.18,
      box_height: 0.09,
    });

    // After last point clamps to last point
    expect(evaluatePrivacyBoxAtTime(overlay, 99)).toEqual({
      x: 0.8,
      y: 0.7,
      box_width: 0.24,
      box_height: 0.12,
    });

    // NaN time falls back cleanly to static box without NaN outputs
    const nanEval = evaluatePrivacyBoxAtTime(overlay, Number.NaN);
    expect(Number.isFinite(nanEval.x)).toBe(true);
    expect(Number.isFinite(nanEval.y)).toBe(true);
    expect(nanEval.x).toBe(0.2);
  });

  it("falls back to static box when motion_track is absent or contains invalid numbers", () => {
    const box = evaluatePrivacyBoxAtTime(
      {
        x: 1.5,
        y: -0.2,
        box_width: Number.POSITIVE_INFINITY,
        box_height: 0.0001,
        motion_track: [{ time_sec: Number.NaN, x: 0.5, y: 0.5 }],
      },
      0.5
    );
    expect(box).toEqual({
      x: 1,
      y: 0,
      box_width: 0.18,
      box_height: 0.01,
    });
  });

  it("defensively parses VLM JSON detections, rejects malformed coords, clamps boxes, and merges duplicate boxes", () => {
    const vlmResponse = `\`\`\`json
    {
      "detections": [
        { "label": "API Token", "start_sec": 1.0, "end_sec": 4.0, "x": 0.40, "y": 0.60, "box_width": 0.20, "box_height": 0.08, "style": "gaussian", "confidence": 0.91 },
        { "label": "API Token dup", "start_sec": 1.2, "end_sec": 4.5, "x": 0.41, "y": 0.60, "box_width": 0.21, "box_height": 0.08, "confidence": 0.72 },
        { "label": "Edge Email", "start_sec": 5.0, "end_sec": 25.0, "x": 0.98, "y": 0.02, "box_width": 0.20, "box_height": 0.10, "style": "solid" },
        { "label": "Bad Negative", "start_sec": 0, "end_sec": 2, "x": -0.5, "y": 0.5, "box_width": 0.2, "box_height": 0.1 },
        { "label": "Bad Zero Width", "start_sec": 0, "end_sec": 2, "x": 0.5, "y": 0.5, "box_width": 0, "box_height": 0.1 },
        { "label": "Bad String", "start_sec": 0, "end_sec": 2, "x": "oops", "y": 0.5, "box_width": 0.2, "box_height": 0.1 },
        { "label": "Past End", "start_sec": 15.0, "end_sec": 18.0, "x": 0.5, "y": 0.5, "box_width": 0.1, "box_height": 0.1 }
      ]
    }
    \`\`\``;

    const regions = parseVlmPrivacyDetections(vlmResponse, 10);
    // 2 valid detections after merging the 2 overlapping API Token duplicates and rejecting the 4 invalid ones
    expect(regions).toHaveLength(2);

    // Merged API Token region spans 1.0..4.5s and keeps higher-confidence label/style
    expect(regions[0]!.label).toBe("API Token");
    expect(regions[0]!.start_sec).toBe(1);
    expect(regions[0]!.end_sec).toBe(4.5);
    expect(regions[0]!.style).toBe("gaussian");

    // Edge Email box clamped inside [0, 1] and end_sec clamped to durationSec=10
    expect(regions[1]!.label).toBe("Edge Email");
    expect(regions[1]!.end_sec).toBe(10);
    expect(regions[1]!.x).toBe(0.9);
    expect(regions[1]!.y).toBe(0.05);
    expect(regions[1]!.style).toBe("solid");
  });

  it("returns empty array cleanly on malformed JSON", () => {
    expect(parseVlmPrivacyDetections("not json at all", 10)).toEqual([]);
    expect(parseVlmPrivacyDetections(null, 10)).toEqual([]);
  });
});
