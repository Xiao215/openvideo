import { describe, expect, it } from "vitest";
import {
  buildDirectorToolDefinitions,
  executeDirectorTool,
  type DirectorToolContext,
} from "./agentTools";
import type { MediaAsset, Project, Timeline } from "./types";
import {
  auditCustomCanvasCode,
  pickInspectionTimestamps,
} from "./critic";
import {
  createMotionPhysicsPrimitives,
  deterministicHash,
  getMorphShapeRadii,
  solveBouncePhysics,
  solveCubicBezier,
  solveKeyframeTrack,
  solveLerpRect,
  solvePulse,
  solveSpring,
  solveStagger,
  wrapCjkLatinLines,
} from "../../../apps/desktop/src/scene3d/motionPhysicsToolkit";

function makeBlankProject(): { project: Project; timeline: Timeline } {
  const timeline: Timeline = {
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
  const project: Project = {
    version: 1,
    name: "Motion Study Test",
    root_dir: "/tmp/motion-test",
    project_dir: "/tmp/motion-test.vproj",
    assets: [],
    branches: { main: timeline },
    active_branch: "main",
    story_plan: null,
    pending_diff: null,
    duel_cards: [],
    lint_report: null,
  };
  return { project, timeline };
}

describe("Motion-Design Physics Solvers (fx.spring / fx.bouncePhysics / fx.cubicBezier)", () => {
  it("solveSpring starts at from, overshoots when underdamped, and settles cleanly to to", () => {
    expect(solveSpring(0, { from: 0, to: 100, stiffness: 220, damping: 14 })).toBe(0);
    let maxVal = 0;
    for (let t = 0.02; t <= 0.8; t += 0.02) {
      maxVal = Math.max(maxVal, solveSpring(t, { from: 0, to: 100, stiffness: 220, damping: 12 }));
    }
    expect(maxVal).toBeGreaterThan(105);
    expect(solveSpring(2.0, { from: 0, to: 100, stiffness: 220, damping: 14 })).toBeCloseTo(100, 1);
  });

  it("solveSpring supports Framer/SwiftUI perceptual duration + bounce parameters", () => {
    // bounce: 0 -> critically damped (monotone approach, zero overshoot, ~98.6% settled at t = duration)
    let maxCrit = 0;
    for (let t = 0.02; t <= 1.2; t += 0.02) {
      maxCrit = Math.max(maxCrit, solveSpring(t, { duration: 0.6, bounce: 0, from: 0, to: 100 }));
    }
    expect(maxCrit).toBeLessThanOrEqual(100.01);
    expect(solveSpring(0.6, { duration: 0.6, bounce: 0, from: 0, to: 100 })).toBeGreaterThan(97);

    // bounce: 0.45 -> lively underdamped overshoot then settles cleanly
    let maxBounce = 0;
    for (let t = 0.02; t <= 1.2; t += 0.02) {
      maxBounce = Math.max(maxBounce, solveSpring(t, { duration: 0.6, bounce: 0.45, from: 0, to: 100 }));
    }
    expect(maxBounce).toBeGreaterThan(108);
    expect(solveSpring(1.8, { duration: 0.6, bounce: 0.45, from: 0, to: 100 })).toBeCloseTo(100, 1);
  });

  it("solveLerpRect morphs layout rects cleanly including spring overshoot and center/scale helpers", () => {
    const a = { x: 100, y: 200, w: 300, h: 150, r: 12, opacity: 0.5 };
    const b = { x: 400, y: 100, w: 600, h: 450, r: 24, opacity: 1 };
    const mid = solveLerpRect(a, b, 0.5);
    expect(mid.x).toBe(250);
    expect(mid.y).toBe(150);
    expect(mid.w).toBe(450);
    expect(mid.h).toBe(300);
    expect(mid.r).toBe(18);
    expect(mid.opacity).toBeCloseTo(0.75, 4);
    expect(mid.cx).toBe(475);
    expect(mid.cy).toBe(300);
    expect(mid.scaleX).toBeCloseTo(1.5, 4);
    expect(mid.scaleY).toBeCloseTo(2.0, 4);
    // Spring overshoot past 1.0 preserves motion overshoot while keeping opacity clamped in [0, 1]
    const over = solveLerpRect(a, b, 1.08);
    expect(over.w).toBeGreaterThan(600);
    expect(over.opacity).toBe(1);
  });

  it("wrapCjkLatinLines wraps mixed CJK/Latin text cleanly and respects maxLines ellipsis", () => {
    const measure = (str: string) =>
      Array.from(str).reduce((sum, ch) => sum + (/[\u3000-\u9fff]/.test(ch) ? 20 : 10), 0);
    const wrapped = wrapCjkLatinLines("OpenVideo 动效引擎 supports CJK and Latin wrapping smoothly", 160, measure);
    expect(wrapped.length).toBeGreaterThanOrEqual(3);
    for (const line of wrapped) {
      expect(measure(line)).toBeLessThanOrEqual(160);
    }
    const capped = wrapCjkLatinLines("Line one that is quite long and keeps going forever into multiple lines", 120, measure, 2);
    expect(capped.length).toBe(2);
    expect(capped[1]?.endsWith("…")).toBe(true);
  });

  it("solveBouncePhysics computes exact gravity impactTimes and volume-preserving squash on contact", () => {
    const H = 320;
    const g = 1600;
    const expectedFirstHit = Math.sqrt((2 * H) / g); // 0.6325s
    const atStart = solveBouncePhysics(0, { height: H, gravity: g, restitution: 0.65, startSec: 0.2 });
    expect(atStart.y).toBe(H);
    expect(atStart.impactTimes.length).toBeGreaterThanOrEqual(4);
    expect(atStart.impactTimes[0]).toBeCloseTo(0.2 + expectedFirstHit, 2);

    const onHit = solveBouncePhysics(atStart.impactTimes[0]! + 0.02, {
      height: H,
      gravity: g,
      restitution: 0.65,
      startSec: 0.2,
    });
    expect(onHit.justHit).toBe(true);
    expect(onHit.y).toBe(0);
    expect(onHit.yNorm).toBe(0);
    expect(onHit.squashX).toBeGreaterThan(1.1);
    expect(onHit.squashY).toBeLessThan(0.9);
    expect(onHit.squashX * onHit.squashY).toBeCloseTo(1, 1);
    expect(onHit.shadowScale).toBeGreaterThan(1);
    expect(onHit.impactCount).toBe(1);

    const late = solveBouncePhysics(8.0, { height: H, gravity: g, restitution: 0.65, startSec: 0.2 });
    expect(late.grounded).toBe(true);
    expect(late.y).toBe(0);
    expect(late.yNorm).toBe(0);
  });

  it("solveBouncePhysics is C1-continuous across contact entry/exit with zero teleport and exact volume preservation", () => {
    const opts = { height: 360, gravity: 1800, restitution: 0.66, startSec: 0.15, maxBounces: 5 };
    const dt = 0.002;
    let prev = solveBouncePhysics(0, opts);
    let maxDy = 0;
    let maxDsy = 0;
    for (let t = dt; t <= 3.2; t += dt) {
      const cur = solveBouncePhysics(t, opts);
      // Strict volume preservation at every single millisecond
      expect(cur.squashX * cur.squashY).toBeCloseTo(1.0, 5);
      maxDy = Math.max(maxDy, Math.abs(cur.y - prev.y));
      maxDsy = Math.max(maxDsy, Math.abs(cur.squashY - prev.squashY));
      prev = cur;
    }
    // Max vertical velocity is sqrt(2*1800*360) ≈ 1138 px/s -> 2.28 px per 2ms step (no teleport!)
    expect(maxDy).toBeLessThan(3.0);
    // Smooth squash/stretch derivative across contact entry & launch (no 1-frame snap!)
    expect(maxDsy).toBeLessThan(0.08);
    // Every reported impact time lands inside the contact window
    for (const hitT of prev.impactTimes) {
      const atHit = solveBouncePhysics(hitT + 0.004, opts);
      expect(atHit.justHit).toBe(true);
      expect(atHit.y).toBe(0);
    }
  });

  it("getMorphShapeRadii produces exact razor-sharp equilateral triangles and geometric 5-point stars", () => {
    const tri = getMorphShapeRadii("triangle");
    expect(tri.length).toBe(240);
    // Exact 3 tips at indices 0, 80, 160 (zero chamfering)
    expect(tri[0]).toBeCloseTo(1.14, 4);
    expect(tri[80]).toBeCloseTo(1.14, 4);
    expect(tri[160]).toBeCloseTo(1.14, 4);
    // Exact straight-edge midpoint at index 40: r * cos(60deg) = 0.57
    expect(tri[40]).toBeCloseTo(0.57, 4);

    const star = getMorphShapeRadii("star");
    expect(star.length).toBe(240);
    // Exact 5 sharp outer tips & 5 crisp inner valleys
    for (let k = 0; k < 5; k++) {
      expect(star[k * 48]).toBeCloseTo(1.12, 4);
      expect(star[k * 48 + 24]).toBeCloseTo(0.44, 4);
    }
    // Straight edge check between outer tip (0) and inner valley (24) — midpoint must NOT bulge like a cosine blob
    expect(star[12]!).toBeLessThan(0.68);
  });

  it("solveStagger supports directional & center-out waves and spring overshoot", () => {
    // Center-out: middle index (2 of 5) starts before outer edges (0 and 4)
    expect(solveStagger(2, 5, 0.05, { from: "center", stepSec: 0.08, duration: 0.3 })).toBeGreaterThan(0);
    expect(solveStagger(0, 5, 0.05, { from: "center", stepSec: 0.08, duration: 0.3 })).toBe(0);
    // End-to-start: last index leads first index
    expect(solveStagger(4, 5, 0.1, { from: "end", stepSec: 0.08, duration: 0.3 })).toBeGreaterThan(
      solveStagger(0, 5, 0.1, { from: "end", stepSec: 0.08, duration: 0.3 })
    );
    // Spring mode settles near 1
    expect(solveStagger(0, 3, 2.0, { ease: "spring", stiffness: 220, damping: 16 })).toBeCloseTo(1, 2);
  });

  it("universal Canvas2D motion primitives (withSquash, motionTrail, kineticType, camera) keep ctx balanced", () => {
    let saves = 0;
    let restores = 0;
    let fillTextCalls = 0;
    const mockCtx = {
      globalAlpha: 1,
      fillStyle: "#fff",
      font: "",
      textAlign: "center",
      textBaseline: "middle",
      save: () => {
        saves++;
      },
      restore: () => {
        restores++;
      },
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      beginPath: () => {},
      rect: () => {},
      clip: () => {},
      measureText: (txt: string) => ({ width: txt.length * 40 }),
      fillText: () => {
        fillTextCalls++;
      },
    } as unknown as CanvasRenderingContext2D;

    const prims = createMotionPhysicsPrimitives({
      ctx: mockCtx,
      w: 1920,
      h: 1080,
      s: 1,
      clamp: (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v)),
      lerp: (a, b, t) => a + (b - a) * t,
      easeInOut: (x) => x,
    });

    let trailDraws = 0;
    prims.camera({ zoom: 1.05, panX: 10, rotateDeg: 1.5, shake: 4, t: 1.2 }, () => {
      prims.withSquash(960, 700, 1.25, 0.8, () => {
        prims.motionTrail(
          1.2,
          () => {
            trailDraws++;
          },
          { samples: 5, shutterSec: 0.03 }
        );
      });
    });
    expect(trailDraws).toBe(5);

    prims.kineticType("MOTION 动效", 960, 540, 0.6, {
      effect: "mask_rise",
      fontSize: 96,
      motionBlur: 0.5,
      maxWidth: 1400,
    });
    expect(fillTextCalls).toBeGreaterThan(0);
    expect(saves).toBe(restores);
  });

  it("solveCubicBezier matches exact S-curve endpoints and symmetry", () => {
    expect(solveCubicBezier(0, 0.65, 0, 0.35, 1)).toBe(0);
    expect(solveCubicBezier(1, 0.65, 0, 0.35, 1)).toBe(1);
    expect(solveCubicBezier(0.5, 0.65, 0, 0.35, 1)).toBeCloseTo(0.5, 2);
    expect(solveCubicBezier(0.2, 0.65, 0, 0.35, 1)).toBeLessThan(0.12);
    expect(solveCubicBezier(0.8, 0.65, 0, 0.35, 1)).toBeGreaterThan(0.88);
  });

  it("deterministicHash is repeatable and bounded in [0, 1)", () => {
    for (let i = 0; i < 50; i++) {
      const a = deterministicHash(i);
      const b = deterministicHash(i);
      expect(a).toBe(b);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThan(1);
    }
  });

  it("solveKeyframeTrack handles multi-keyframe enter/react/exit choreography with easing and hold", () => {
    const keys = [
      { t: 0, v: 0 },
      { t: 0.6, v: 100, ease: "back" as const },
      { t: 1.5, v: 100, ease: "hold" as const },
      { t: 2.0, v: 0, ease: "in" as const },
    ];
    expect(solveKeyframeTrack(-0.5, keys)).toBe(0);
    expect(solveKeyframeTrack(0, keys)).toBe(0);
    // "back" overshoots past 100 before settling at t=0.6
    expect(solveKeyframeTrack(0.42, keys)).toBeGreaterThan(100);
    expect(solveKeyframeTrack(0.6, keys)).toBeCloseTo(100, 3);
    // "hold" keeps value flat until next keyframe
    expect(solveKeyframeTrack(1.1, keys)).toBe(100);
    // "in" starts accelerating slowly from 100 toward 0
    expect(solveKeyframeTrack(1.75, keys)).toBeGreaterThan(50);
    expect(solveKeyframeTrack(2.5, keys)).toBe(0);
    // Single-keyframe / empty edge cases never NaN
    expect(solveKeyframeTrack(1.0, [])).toBe(0);
    expect(solveKeyframeTrack(1.0, [{ t: 0.5, v: 42 }])).toBe(42);
  });

  it("solvePulse returns 0 before hitTime, 1 at hitTime, and smoothly decays afterward", () => {
    expect(solvePulse(0.4, 0.5, 0.25)).toBe(0);
    expect(solvePulse(0.5, 0.5, 0.25)).toBeCloseTo(1, 5);
    const mid = solvePulse(0.625, 0.5, 0.25);
    expect(mid).toBeGreaterThan(0.15);
    expect(mid).toBeLessThan(0.6);
    expect(solvePulse(2.0, 0.5, 0.25)).toBeLessThan(0.01);
  });

  it("living-motion primitives (burst, ambientField, maskRect, maskCircle, camera drift) preserve ctx state", () => {
    let saves = 0;
    let restores = 0;
    let strokeCalls = 0;
    let fillCalls = 0;
    const fakeGrad = { addColorStop: () => {} };
    const mockCtx = {
      globalAlpha: 1,
      fillStyle: "#fff",
      strokeStyle: "#fff",
      lineWidth: 1,
      lineCap: "butt",
      save: () => {
        saves++;
      },
      restore: () => {
        restores++;
      },
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      arcTo: () => {},
      rect: () => {},
      roundRect: () => {},
      clip: () => {},
      stroke: () => {
        strokeCalls++;
      },
      fill: () => {
        fillCalls++;
      },
      fillRect: () => {
        fillCalls++;
      },
      createRadialGradient: () => fakeGrad,
    } as unknown as CanvasRenderingContext2D;

    const prims = createMotionPhysicsPrimitives({
      ctx: mockCtx,
      w: 1920,
      h: 1080,
      s: 1,
      clamp: (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v)),
      lerp: (a, b, t) => a + (b - a) * t,
      easeInOut: (x) => x,
    });

    prims.ambientField(1.4, { style: "mesh", bg: "#090b12", colors: ["rgba(168,85,247,0.28)", "rgba(56,189,248,0.2)"], grain: 0.04 });
    prims.ambientField(1.4, { style: "grid", bg: "#f8fafc", colors: ["#111111"], grain: 0 });
    prims.camera({ drift: 0.6, t: 1.4 }, () => {
      prims.maskRect(200, 200, 600, 300, () => {
        prims.burst(500, 350, 1.4, 1.25, { rays: 8, radius: 140, color: "#38bdf8" });
      }, { radius: 24 });
      prims.maskCircle(960, 540, 220, () => {
        mockCtx.fillRect(740, 320, 440, 440);
      });
    });

    // Elevated surface + auto-wrapping textBox preserve ctx balance & reset shadowColor
    let innerCalled = false;
    const mockCtxWithText = Object.assign(mockCtx, {
      font: "",
      textAlign: "left",
      textBaseline: "top",
      shadowColor: "transparent",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      measureText: (txt: string) => ({ width: txt.length * 16 }),
      fillText: () => {
        fillCalls++;
      },
    });
    void mockCtxWithText;
    prims.surface(100, 100, 480, 260, { theme: "light", elevation: 2, padding: 24 }, (inner) => {
      innerCalled = true;
      const metrics = prims.textBox("Framer-grade 动效卡片 surface with CJK wrapping", inner.x, inner.y, inner.w, {
        fontSize: 28,
        color: "#0f172a",
        reveal: 0.75,
      });
      expect(metrics.lines.length).toBeGreaterThanOrEqual(2);
      expect(metrics.height).toBeGreaterThan(50);
    });
    expect(innerCalled).toBe(true);
    expect(mockCtx.shadowColor).toBe("transparent");

    expect(saves).toBe(restores);
    expect(strokeCalls).toBeGreaterThan(0);
    expect(fillCalls).toBeGreaterThan(0);
  });

  it("normalizes morphShape polygon aliases (hex/tri/sq/pentagon) and appMockup title/subtitle/badge without drawing undefined", () => {
    const hexAlias = getMorphShapeRadii("hex" as unknown as "hexagon");
    const hexagon = getMorphShapeRadii("hexagon");
    expect(Array.from(hexAlias)).toEqual(Array.from(hexagon));
    // Must not collapse to constant-radius circle (1.0 everywhere)
    expect(Math.max(...hexAlias) - Math.min(...hexAlias)).toBeGreaterThan(0.08);

    const triAlias = getMorphShapeRadii("tri" as unknown as "triangle");
    const triangle = getMorphShapeRadii("triangle");
    expect(Array.from(triAlias)).toEqual(Array.from(triangle));

    const drawnTexts: string[] = [];
    const mockCtx = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arcTo: () => {},
      arc: () => {},
      rect: () => {},
      clip: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      measureText: (txt: string) => ({ width: txt.length * 10 }),
      fillText: (txt: string) => {
        drawnTexts.push(String(txt));
      },
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textAlign: "left",
      textBaseline: "middle",
      shadowColor: "transparent",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    } as unknown as CanvasRenderingContext2D;

    const prim = createMotionPhysicsPrimitives({
      ctx: mockCtx,
      w: 1920,
      h: 1080,
      s: 1,
      clamp: (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v)),
      lerp: (a, b, t) => a + (b - a) * t,
      easeInOut: (x) => x,
    });

    prim.appMockup(200, 140, 900, 620, {
      title: "Palette",
      theme: "dark",
      sections: [
        {
          heading: "ACTIONS",
          items: [
            { title: "Render Master", subtitle: "H.264 BT.709", badge: "⌘E" } as unknown as { label: string },
          ],
        },
      ],
    });

    expect(drawnTexts).toContain("Render Master");
    expect(drawnTexts).toContain("H.264 BT.709");
    expect(drawnTexts).toContain("⌘E");
    expect(drawnTexts.some((t) => /undefined|NaN/i.test(t))).toBe(false);
  });
});

describe("Pure-Motion Inspection & Anti-Helper-Overfitting Guards", () => {
  it("auditCustomCanvasCode does not mandate specific fx.* helper names on bespoke Canvas2D scenes", () => {
    const { timeline } = makeBlankProject();
    const bespokeMinimalCode = `
      ctx.fillStyle = '#faf8f5';
      ctx.fillRect(0, 0, w, h);
      const ease = 1 - Math.pow(1 - clamp(t / 0.8, 0, 1), 3);
      ctx.fillStyle = '#111111';
      ctx.font = '700 84px sans-serif';
      ctx.fillText('Editorial Study', w / 2, h / 2 + (1 - ease) * 40);
    `;
    timeline.overlays = [
      { id: "ov1", kind: "custom_canvas", text: "Scene 1", timeline_start: 0, duration: 4.5, x: 0.5, y: 0.5, font_size: 48, color: "#111", bg_color: "transparent", render_code: bespokeMinimalCode },
      { id: "ov2", kind: "custom_canvas", text: "Scene 2", timeline_start: 4.5, duration: 4.5, x: 0.5, y: 0.5, font_size: 48, color: "#111", bg_color: "transparent", render_code: bespokeMinimalCode },
      { id: "ov3", kind: "custom_canvas", text: "Scene 3", timeline_start: 9.0, duration: 4.5, x: 0.5, y: 0.5, font_size: 48, color: "#111", bg_color: "transparent", render_code: bespokeMinimalCode },
    ];
    const alerts = auditCustomCanvasCode(timeline);
    expect(alerts.some((a) => a.axis === "motion_flow")).toBe(false);
  });

  it("pickInspectionTimestamps samples paired early+late frames inside pure-motion hero scenes", () => {
    const { timeline } = makeBlankProject();
    timeline.overlays = [
      { id: "ov1", kind: "custom_canvas", text: "Scene 1", timeline_start: 0, duration: 4.0, x: 0.5, y: 0.5, font_size: 48, color: "#fff", bg_color: "transparent", render_code: "// s1" },
      { id: "ov2", kind: "custom_canvas", text: "Scene 2", timeline_start: 4.0, duration: 4.0, x: 0.5, y: 0.5, font_size: 48, color: "#fff", bg_color: "transparent", render_code: "// s2" },
    ];
    const slots = pickInspectionTimestamps(timeline);
    const s1Slots = slots.filter((s) => s.timeSec > 0.5 && s.timeSec < 3.8);
    expect(s1Slots.length).toBeGreaterThanOrEqual(2);
    expect(s1Slots[1]!.timeSec - s1Slots[0]!.timeSec).toBeGreaterThan(1.0);
  });
});

describe("Director synthesize_sfx tool", () => {
  it("wires synthesize_sfx cleanly onto Track A3 and replaces prior motion_sfx stems", async () => {
    const { project, timeline } = makeBlankProject();
    let calls = 0;
    const ctx: DirectorToolContext = {
      project,
      timeline,
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
      hosts: {
        synthesizeSfx: async (req) => {
          calls++;
          const asset: MediaAsset = {
            id: `a_sfx_0${calls}`,
            path: `/tmp/sfx_${calls}.wav`,
            filename: `sfx_${calls}.wav`,
            kind: "audio",
            width: 0,
            height: 0,
            duration_sec: 12.0,
            fps: 0,
            has_audio: true,
            proxy_path: "",
            thumb_path: "",
            keyframes: [],
            signals: {
              sharpness: 100,
              brightness: 0.5,
              contrast: 0.5,
              saturation: 0.5,
              quality_score: 100,
              orientation: "landscape",
              scene_group: 0,
              culled: false,
              dominant_hex: "#a855f7",
              beats: req.cues.map((c) => c.time_sec),
              energy_curve: [],
              speech_segments: [],
              tags: ["audio", "sfx", "motion_sfx"],
            },
          };
          return {
            project: { ...ctx.project, assets: [...ctx.project.assets, asset] },
            asset,
            duration_sec: 12.0,
            cue_count: req.cues.length,
          };
        },
      },
    };

    const defs = buildDirectorToolDefinitions(ctx);
    expect(defs.some((d) => d.function.name === "synthesize_sfx")).toBe(true);

    const res1 = await executeDirectorTool(ctx, "synthesize_sfx", {
      name: "study_v1",
      cues: [
        { time_sec: 0.8, kind: "bounce" },
        { time_sec: 1.3, kind: "bounce", pitch: 1.2, gain: 0.6 },
      ],
    });
    expect(res1.ok).toBe(true);
    expect(ctx.timeline.audio_clips.length).toBe(1);
    expect(ctx.timeline.audio_clips[0]?.track).toBe(3);
    expect(ctx.timeline.audio_clips[0]?.asset_id).toBe("a_sfx_01");

    // Calling synthesize_sfx again replaces the previous motion_sfx stem cleanly
    const res2 = await executeDirectorTool(ctx, "synthesize_sfx", {
      name: "study_v2",
      cues: [{ time_sec: 0.5, kind: "chime" }],
    });
    expect(res2.ok).toBe(true);
    expect(ctx.timeline.audio_clips.length).toBe(1);
    expect(ctx.timeline.audio_clips[0]?.asset_id).toBe("a_sfx_02");
  });
});
