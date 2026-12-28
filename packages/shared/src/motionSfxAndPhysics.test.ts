import { describe, expect, it } from "vitest";
import {
  buildDirectorToolDefinitions,
  executeDirectorTool,
  type DirectorToolContext,
} from "./agentTools";
import type { MediaAsset, Project, Timeline } from "./types";
import {
  deterministicHash,
  solveBouncePhysics,
  solveCubicBezier,
  solveSpring,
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
    expect(onHit.squashX).toBeGreaterThan(1.1);
    expect(onHit.squashY).toBeLessThan(0.9);
    expect(onHit.impactCount).toBe(1);

    const late = solveBouncePhysics(8.0, { height: H, gravity: g, restitution: 0.65, startSec: 0.2 });
    expect(late.grounded).toBe(true);
    expect(late.y).toBe(0);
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
