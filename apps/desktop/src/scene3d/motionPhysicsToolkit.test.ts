import { describe, expect, it } from "vitest";
import {
  deterministicHash,
  getMorphShapeRadii,
  solveBouncePhysics,
  solveCubicBezier,
  solveKeyframeTrack,
  solveLerpRect,
  solvePulse,
  solveSpring,
  solveStagger,
  withAlpha,
  wrapCjkLatinLines,
} from "./motionPhysicsToolkit";

describe("motionPhysicsToolkit deterministic math, physics solvers, and CJK/Latin typography", () => {
  it("produces deterministic bounded hashes and clean impact pulses", () => {
    const h1 = deterministicHash(42);
    const h2 = deterministicHash(42);
    const hOther = deterministicHash(43);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(hOther);
    expect(h1).toBeGreaterThan(0);
    expect(h1).toBeLessThan(1);

    expect(solvePulse(0.5, 1.0)).toBe(0);
    expect(solvePulse(1.0, 1.0)).toBeCloseTo(1, 3);
    expect(solvePulse(1.14, 1.0, 0.28)).toBeGreaterThan(0);
    expect(solvePulse(5.0, 1.0, 0.28)).toBeLessThan(0.01);
  });

  it("evaluates unsorted keyframes, cubic beziers, rect interpolation, and staggers accurately", () => {
    const kfs = [
      { t: 2.0, v: 100, ease: "linear" as const },
      { t: 0.0, v: 0, ease: "linear" as const },
    ];
    expect(solveKeyframeTrack(-1, kfs)).toBe(0);
    expect(solveKeyframeTrack(1, kfs)).toBeCloseTo(50, 3);
    expect(solveKeyframeTrack(3, kfs)).toBe(100);
    expect(solveKeyframeTrack(1, [])).toBe(0);

    expect(solveCubicBezier(0, 0.25, 0.1, 0.25, 1.0)).toBe(0);
    expect(solveCubicBezier(1, 0.25, 0.1, 0.25, 1.0)).toBe(1);
    expect(solveCubicBezier(0.5, 0.25, 0.1, 0.25, 1.0)).toBeGreaterThan(0.5);

    const rect = solveLerpRect(
      { x: 0, y: 10, w: 100, h: 50 },
      { x: 100, y: 30, w: 200, h: 150 },
      0.5
    );
    expect(rect).toMatchObject({ x: 50, y: 20, w: 150, h: 100, cx: 125, cy: 70 });

    const s0 = solveStagger(0, 5, 0.2, { stepSec: 0.1, duration: 0.4, from: "start" });
    const s3 = solveStagger(3, 5, 0.2, { stepSec: 0.1, duration: 0.4, from: "start" });
    expect(s0).toBeGreaterThan(s3);
    expect(s3).toBe(0);
    const sCenterMid = solveStagger(2, 5, 0.1, { stepSec: 0.1, duration: 0.4, from: "center" });
    const sCenterEdge = solveStagger(0, 5, 0.1, { stepSec: 0.1, duration: 0.4, from: "center" });
    expect(sCenterMid).toBeGreaterThan(sCenterEdge);
  });

  it("converges springs across under/critical/overdamped regimes and preserves bounce volume", () => {
    // Before delay -> stays at from
    expect(solveSpring(0.1, { from: 0, to: 100, delay: 0.2 })).toBe(0);
    // Settled spring converges to target
    expect(solveSpring(3.0, { from: 0, to: 100, stiffness: 200, damping: 20 })).toBeCloseTo(100, 1);
    // Perceptual Apple-style duration/bounce spring settles cleanly
    expect(solveSpring(2.0, { from: 0, to: 1, duration: 0.6, bounce: 0.25 })).toBeCloseTo(1, 2);

    // Bounce physics preserves squashX * squashY === 1 (volume conservation)
    const impact = solveBouncePhysics(0.45, { height: 200, gravity: 1800 });
    expect(impact.squashX * impact.squashY).toBeCloseTo(1, 3);
    expect(impact.y).toBeGreaterThanOrEqual(0);
  });

  it("wraps mixed CJK/Latin lines within maxWidth, enforces maxLines ellipsis, and handles morph shapes & withAlpha", () => {
    const measureWidth = (s: string) =>
      Array.from(s).reduce((acc, ch) => acc + (/[\u4e00-\u9fff]/.test(ch) ? 16 : 9), 0);

    const lines = wrapCjkLatinLines(
      "OpenVideo 本地视频剪辑工具支持实时预览与4K导出",
      120,
      measureWidth,
      2
    );
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines[lines.length - 1]).toContain("…");

    const circleRadii = getMorphShapeRadii("circle");
    const starRadii = getMorphShapeRadii("star");
    expect(circleRadii.length).toBe(starRadii.length);
    expect(circleRadii.length).toBeGreaterThanOrEqual(32);

    expect(withAlpha("#38bdf8", 0.5)).toBe("rgba(56, 189, 248, 0.5)");
    expect(withAlpha("rgb(10, 20, 30)", 0.25)).toBe("rgba(10, 20, 30, 0.25)");
    expect(withAlpha("not-a-color", 0.5, "#ffffff")).toBe("rgba(255, 255, 255, 0.5)");
    expect(withAlpha("#000000", 5)).toBe("rgba(0, 0, 0, 1)");
  });
});
