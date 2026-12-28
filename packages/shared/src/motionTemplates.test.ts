import { describe, expect, it } from "vitest";
import { executeDirectorTool, type DirectorToolContext } from "./agentTools";
import { auditCustomCanvasCode } from "./critic";
import { computeTimelineDiff, materializeDiff } from "./diffUtils";
import { buildSpeedRampSpec, evaluateSpeedRampSourceOffset } from "./keyframes";
import {
  compileMotionTemplateToCode,
  MOTION_TEMPLATES,
} from "./motionTemplates";
import type { MotionTemplateId, Project, Timeline } from "./types";

function makePhase3Project(): Project {
  const tl: Timeline = {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [
      {
        id: "c01",
        asset_id: "v01",
        track: 1,
        timeline_start: 0,
        duration: 6,
        source_in: 0,
        motion: { start_scale: 1, end_scale: 1.04, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" },
        transition_in: "cut",
        transition_sec: 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: 1,
        label: "Handheld Walk",
        alternatives: [],
      },
    ],
    audio_clips: [],
    overlays: [],
    markers: [],
  };
  return {
    version: 1,
    name: "Phase 3 Test",
    root_dir: "/tmp",
    project_dir: "/tmp/p3.vproj",
    assets: [
      {
        id: "v01",
        path: "/tmp/walk.mp4",
        filename: "walk.mp4",
        kind: "video",
        width: 1920,
        height: 1080,
        duration_sec: 15,
        fps: 30,
        has_audio: true,
        proxy_path: "/tmp/walk.mp4",
        thumb_path: "/tmp/walk.jpg",
        signals: {
          sharpness: 78,
          brightness: 0.5,
          contrast: 0.5,
          saturation: 0.5,
          quality_score: 84,
          orientation: "landscape",
          scene_group: 1,
          culled: false,
          dominant_hex: "#334455",
          beats: [],
          energy_curve: [],
          speech_segments: [],
          tags: [],
        },
      },
    ],
    branches: { main: tl },
    active_branch: "main",
    duel_cards: [],
  };
}

describe("Phase 3 — Typed MOGRT Motion Templates, Speed Ramping & Stabilization", () => {
  it("compiles all 11 typed Motion Templates cleanly with ZERO static Canvas2D audit defects", () => {
    const tl: Timeline = {
      id: "tl-audit",
      name: "audit",
      width: 1920,
      height: 1080,
      fps: 30,
      video_clips: [],
      audio_clips: [],
      overlays: [],
      markers: [],
    };
    const allIds = Object.keys(MOTION_TEMPLATES) as MotionTemplateId[];
    expect(allIds.length).toBe(11);

    allIds.forEach((tid, idx) => {
      const code = compileMotionTemplateToCode(tid, MOTION_TEMPLATES[tid].defaultProps);
      expect(code.length).toBeGreaterThan(15);
      expect(code).toContain("fx.");
      if (tid === "map_route") {
        expect(code).toContain("geo: { lat:");
      }
      if (tid === "svg_draw_on") {
        expect(code).toContain("fx.svgDrawOn(");
      }
      tl.overlays.push({
        id: `tpl_${idx}`,
        kind: "custom_canvas",
        timeline_start: idx * 5,
        duration: 4,
        text: MOTION_TEMPLATES[tid].label,
        x: 0.5,
        y: 0.5,
        font_size: 46,
        color: "#FFFFFF",
        bg_color: "rgba(10,12,18,0.58)",
        render_code: code,
        template_id: tid,
        template_props: MOTION_TEMPLATES[tid].defaultProps,
      });
    });

    const auditIssues = auditCustomCanvasCode(tl);
    expect(auditIssues).toEqual([]);
  });

  it("integrates speed ramps monotonically and supports Beat-Drop & Hero Slow-Mo presets", () => {
    const ramp = buildSpeedRampSpec("beat_drop", 4.0)!;
    expect(ramp.points.length).toBe(3);
    const t0 = evaluateSpeedRampSourceOffset(ramp, 0, 1);
    const t1 = evaluateSpeedRampSourceOffset(ramp, 1.0, 1);
    const t2 = evaluateSpeedRampSourceOffset(ramp, 2.5, 1);
    const t4 = evaluateSpeedRampSourceOffset(ramp, 4.0, 1);
    expect(t0).toBe(0);
    expect(t1).toBeGreaterThan(1.3); // fast opening ramp (>1x)
    expect(t2 - t1).toBeLessThan(1.2); // slow-mo middle section (<1x)
    expect(t4).toBeGreaterThan(t2);
  });

  it("executes Phase 3 AI tools (add_or_update_motion_template, apply_speed_ramp, stabilize) with diff roundtrip", async () => {
    const proj = makePhase3Project();
    const baseTl = proj.branches.main!;
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(baseTl)),
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    // 1. Add chapter_card MOGRT template
    const rTpl = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      template_id: "chapter_card",
      timeline_start: 0.5,
      duration: 3.5,
      props: { num: "01", title: "KYOTO DAWN", eyebrow: "ACT ONE" },
    });
    expect(rTpl.ok).toBe(true);
    const tplId = String(rTpl.data.id);

    // 2. Surgically update one prop on the template
    const rUpd = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      id: tplId,
      template_id: "chapter_card",
      props: { accentColor: "#34d399" },
    });
    expect(rUpd.ok).toBe(true);
    const ov = ctx.timeline.overlays.find((o) => o.id === tplId)!;
    expect(ov.template_props?.title).toBe("KYOTO DAWN");
    expect(ov.template_props?.accentColor).toBe("#34d399");
    expect(ov.render_code).toContain("#34d399");

    // 3. Add SVG Trim-Path logo reveal template
    const rSvg = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      template_id: "svg_draw_on",
      timeline_start: 4.0,
      duration: 2.0,
      props: { label: "OPENVIDEO", strokeColor: "#fbbf24" },
    });
    expect(rSvg.ok).toBe(true);

    // 4. Apply Beat-Drop Speed Ramp + Stabilize on c01
    const rRamp = await executeDirectorTool(ctx, "apply_speed_ramp", {
      clip_id: "c01",
      preset: "beat_drop",
    });
    expect(rRamp.ok).toBe(true);
    const rStab = await executeDirectorTool(ctx, "edit_video_clips", {
      ops: [{ op: "update", id: "c01", stabilize: true }],
    });
    expect(rStab.ok).toBe(true);

    const diff = computeTimelineDiff("d-p3", "Phase 3 test", baseTl, ctx.timeline);
    const mat = materializeDiff(baseTl, diff, true);
    expect(mat.video_clips[0]!.speed_ramp?.preset).toBe("beat_drop");
    expect(mat.video_clips[0]!.stabilize).toBe(true);
    expect(mat.overlays.length).toBe(2);
    expect(mat.overlays.some((o) => o.template_id === "svg_draw_on")).toBe(true);
  });

  it("normalizes common AI prop aliases and never leaks English defaults or 'undefined'", () => {
    const pf = compileMotionTemplateToCode("process_flow", {
      title: "动效设计流程",
      steps: [{ label: "分镜" }, { name: "动画" }, "输出"],
    });
    expect(pf).toContain('"title":"分镜"');
    expect(pf).toContain('"title":"动画"');
    expect(pf).toContain('"title":"输出"');
    expect(pf).not.toContain("undefined");

    const bg = compileMotionTemplateToCode("bento_grid", {
      cards: [
        { label: "关键帧", value: "60fps" },
        { name: "缓动曲线", stat: "Bezier", desc: "平滑运动" },
      ],
    });
    expect(bg).toContain('"title":"关键帧"');
    expect(bg).toContain('"metric":"60fps"');
    expect(bg).toContain('"title":"缓动曲线"');
    expect(bg).toContain('"subtitle":"平滑运动"');
    expect(bg).not.toContain("undefined");

    const cb = compileMotionTemplateToCode("comparison_bars", {
      title: "动效让信息更易读",
      items: [{ title: "静态图表", value: 42, unit: "%" }],
    });
    expect(cb).toContain('"label":"静态图表"');
    expect(cb).not.toContain(String(MOTION_TEMPLATES.comparison_bars.defaultProps.title));
    expect(cb).not.toContain("Option A");

    const kt = compileMotionTemplateToCode("kinetic_title", {
      title: "MOTION DESIGN",
      subtitle: "节奏 · 缓动 · 质感",
    });
    expect(kt).toContain("MOTION DESIGN");
    expect(kt).toContain("节奏 · 缓动 · 质感");
    expect(kt).not.toContain(String(MOTION_TEMPLATES.kinetic_title.defaultProps.headline));
    expect(kt).not.toContain(String(MOTION_TEMPLATES.kinetic_title.defaultProps.subline));

    const cc = compileMotionTemplateToCode("chapter_card", {
      num: "01",
      title: "节奏与缓动",
    });
    expect(cc).toContain("节奏与缓动");
    expect(cc).not.toContain(String(MOTION_TEMPLATES.chapter_card.defaultProps.eyebrow));
    expect(cc).not.toContain(String(MOTION_TEMPLATES.chapter_card.defaultProps.title));
  });

  it("prevents default-copy leaks via add_or_update_motion_template and guards non-finite map coords", async () => {
    const proj = makePhase3Project();
    const ctx: DirectorToolContext = {
      project: proj,
      timeline: JSON.parse(JSON.stringify(proj.branches.main!)),
      allowDialogue: false,
      sourcedResources: [],
      pendingVisualFrames: [],
      toolLog: [],
    };

    // 1. chapter_card without eyebrow must NOT leak its live default eyebrow or title
    const rCh = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      template_id: "chapter_card",
      timeline_start: 0,
      duration: 3,
      props: { num: "01", title: "节奏与缓动" },
    });
    expect(rCh.ok).toBe(true);
    const chOv = ctx.timeline.overlays.find((o) => o.id === rCh.data.id)!;
    expect(chOv.render_code).toContain("节奏与缓动");
    expect(chOv.render_code).not.toContain(String(MOTION_TEMPLATES.chapter_card.defaultProps.eyebrow));
    expect(chOv.render_code).not.toContain(String(MOTION_TEMPLATES.chapter_card.defaultProps.title));

    // 2. comparison_bars with custom title & items must NOT leak default title/items
    const rCb = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      template_id: "comparison_bars",
      timeline_start: 3,
      duration: 3,
      props: {
        title: "渲染帧率对比",
        items: [{ label: "CPU", value: 24 }, { label: "GPU", value: 60, highlight: true }],
      },
    });
    expect(rCb.ok).toBe(true);
    const cbOv = ctx.timeline.overlays.find((o) => o.id === rCb.data.id)!;
    expect(cbOv.render_code).not.toContain(String(MOTION_TEMPLATES.comparison_bars.defaultProps.title));
    expect(cbOv.render_code).not.toContain("Option A");

    // 3. bento_grid with 2 custom cards must auto-compute cols=2 instead of leaking default cols=3
    const rBg = await executeDirectorTool(ctx, "add_or_update_motion_template", {
      template_id: "bento_grid",
      timeline_start: 6,
      duration: 3,
      props: {
        cards: [
          { title: "Fast", metric: "60fps" },
          { title: "Local", metric: "100%" },
        ],
      },
    });
    expect(rBg.ok).toBe(true);
    const bgOv = ctx.timeline.overlays.find((o) => o.id === rBg.data.id)!;
    expect(bgOv.render_code).toContain('"cols":2');

    // 4. map_route with empty/NaN lat/lon must NOT emit Null Island (0) or NaN
    const mapCode = compileMotionTemplateToCode("map_route", {
      title: "Journey",
      lat: "",
      lon: "not-a-coord",
      zoom: "",
    });
    expect(mapCode).not.toContain("NaN");
    expect(mapCode).toContain("lat: 35.6762");
    expect(mapCode).toContain("lon: 139.6503");
    expect(mapCode).toContain("zoom: 11");

    // 5. photo_stack omits hardcoded 16:9 cardW/spread unless explicitly provided so 9:16 adapts cleanly
    const psDefaultCode = compileMotionTemplateToCode("photo_stack", {
      cards: [{ title: "A" }, { title: "B" }],
    });
    expect(psDefaultCode).toContain("fx.photoStack(");
    expect(psDefaultCode).not.toContain('"cardW"');
    expect(psDefaultCode).not.toContain('"spread"');
    const psCustomCode = compileMotionTemplateToCode("photo_stack", {
      cards: [{ title: "A" }],
      cardW: 300,
      spread: 240,
    });
    expect(psCustomCode).toContain('"cardW":300');
    expect(psCustomCode).toContain('"spread":240');
  });
});
