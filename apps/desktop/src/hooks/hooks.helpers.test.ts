import { describe, expect, it } from "vitest";
import { applyClipAttributesToTimeline, extractClipAttributes } from "./useClipAttributes";
import { sanitizeStepDetail } from "./useThinkingTrace";
import { makeTimeline, makeVideoClip } from "../test/fixtures";

describe("useClipAttributes pure helpers", () => {
  it("copies clip attributes deeply and respects locked video tracks when pasting", () => {
    const source = makeVideoClip({
      id: "c1",
      asset_id: "v01",
      label: "Hero Shot",
      color: { brightness: 0.1, contrast: 1.15, saturation: 1.2, lut_preset: "kodak_2383" },
      opacity: 0.85,
      blend_mode: "screen",
      stabilize: true,
      blur: 0.2,
      light_leak: true,
      volume: 0.65,
    });
    const copied = extractClipAttributes(source);
    expect(copied.sourceLabel).toBe("Hero Shot");

    // Mutating source color afterwards must not mutate copied snapshot
    source.color.brightness = -0.3;
    expect(copied.color.brightness).toBe(0.1);

    const tl = makeTimeline({
      track_states: { V1: { locked: true }, V2: { locked: false } },
      video_clips: [
        makeVideoClip({ id: "target_locked", asset_id: "v02", track: 1, volume: 1.0 }),
        makeVideoClip({ id: "target_open", asset_id: "v03", track: 2, volume: 1.0 }),
      ],
    });

    const applied = applyClipAttributesToTimeline(tl, copied, ["target_locked", "target_open"]);
    expect(applied).not.toBeNull();
    expect(applied!.count).toBe(1);
    expect(applied!.skippedLocked).toBe(1);
    expect(applied!.next.video_clips[0]!.volume).toBe(1.0); // Locked V1 untouched
    expect(applied!.next.video_clips[1]!.volume).toBe(0.65); // Unlocked V2 updated
    expect(applied!.next.video_clips[1]!.color.lut_preset).toBe("kodak_2383");

    // All targets locked or empty -> returns null
    expect(applyClipAttributesToTimeline(tl, copied, ["target_locked"])).toBeNull();
    expect(applyClipAttributesToTimeline(tl, null, ["target_open"])).toBeNull();
  });
});

describe("useThinkingTrace sanitizeStepDetail", () => {
  it("redacts macOS, Linux, and Windows home paths, strips noisy command errors, and truncates cleanly", () => {
    expect(sanitizeStepDetail(undefined)).toBeUndefined();
    expect(sanitizeStepDetail("   ")).toBeUndefined();
    expect(sanitizeStepDetail("Loaded /Users/alice/Movies/clip.mp4")).toBe("Loaded …");
    expect(sanitizeStepDetail("Loaded /home/bob/videos/clip.mp4")).toBe("Loaded …");
    expect(sanitizeStepDetail("Loaded C:\\Users\\carol\\Videos\\clip.mp4")).toBe("Loaded …");
    expect(sanitizeStepDetail("Command failed: /usr/bin/ffmpeg -i foo.mp4")).toBe("Command failed");

    const longStr = "A".repeat(140);
    const trimmed = sanitizeStepDetail(longStr)!;
    expect(trimmed.length).toBe(94);
    expect(trimmed.endsWith("…")).toBe(true);
  });
});
