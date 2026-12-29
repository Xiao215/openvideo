import { describe, expect, it } from "vitest";
import type { OverlayClip, OverlayKind } from "@video-editor/shared";
import { renderOverlayOnCanvas } from "./renderOverlayOnCanvas";
import { createMotionEffectsPrimitives } from "./motionEffectsToolkit";
import { createNarrativePrimitives } from "./narrativeToolkit";
import { classifyFxOverlay } from "../components/fxOverlayMeta";
import { makeOverlay } from "../test/fixtures";

interface RecordedCanvas {
  ctx: CanvasRenderingContext2D;
  texts: string[];
  fillRects: Array<[number, number, number, number]>;
  saveCount: number;
  restoreCount: number;
}

function createRecordingCanvas(width = 1280, height = 720): RecordedCanvas {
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
    textBaseline: "alphabetic",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    globalCompositeOperation: "source-over",
    save: () => {
      saveCount += 1;
    },
    restore: () => {
      restoreCount += 1;
    },
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    arc: () => {},
    arcTo: () => {},
    ellipse: () => {},
    rect: () => {},
    roundRect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: (x: number, y: number, w: number, h: number) => {
      fillRects.push([x, y, w, h]);
    },
    strokeRect: () => {},
    clearRect: () => {},
    setLineDash: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    transform: () => {},
    setTransform: () => {},
    drawImage: () => {},
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (txt: string) => ({ width: String(txt).length * 14 }),
    fillText: (txt: string) => {
      texts.push(String(txt));
    },
    strokeText: (txt: string) => {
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

describe("renderOverlayOnCanvas full overlay coverage, canvas state balance, and edge-case guards", () => {
  it("renders every built-in overlay kind with balanced ctx.save/restore, bounded hitBox, and zero NaN/undefined text", () => {
    const cases: Array<Partial<OverlayClip> & { kind: OverlayKind }> = [
      { kind: "spotlight", text: "Focus Region", box_width: 0.3, box_height: 0.25 },
      {
        kind: "privacy_blur",
        text: "License Plate",
        box_width: 0.22,
        box_height: 0.14,
        privacy_style: "pixelate",
        blur_strength: 0.7,
      },
      { kind: "kinetic_intro", text: "OPENVIDEO", subtext: "STUDIO CUT" },
      { kind: "stinger_wipe", text: "ACT II" },
      { kind: "chapter_bumper", text: "CHAPTER 02", subtext: "THE JOURNEY" },
      { kind: "route_progress", text: "Tokyo -> Kyoto -> Osaka" },
      { kind: "viewfinder", text: "35MM · F/1.4 · 4K" },
      { kind: "title", text: "Main Headline", subtext: "Editorial Subtitle", animation: "pop", accent_color: "#f97316" },
      { kind: "title", text: "Typed Title", animation: "typewriter" },
      { kind: "lower_third", text: "Ada Lovelace", subtext: "Lead Engineer" },
      { kind: "callout", text: "Key Detail", subtext: "Notice the reflection" },
      { kind: "stat_counter", text: "1,250 users" },
      { kind: "subtitle", text: "Welcome to the studio.", subtext: "欢迎来到工作室" },
      {
        kind: "custom_canvas",
        text: "Custom",
        render_code: `ctx.fillStyle = accent; ctx.fillRect(10, 10, 120, 40); ctx.fillText("OK", 20, 30);`,
      },
    ];

    for (const spec of cases) {
      const rec = createRecordingCanvas(1280, 720);
      const ov = makeOverlay({ id: `ov_${spec.kind}`, duration: 3.0, ...spec });
      const hitBox = renderOverlayOnCanvas(rec.ctx, ov, 1280, 720, 0.9, 12.5);

      expect(rec.saveCount, `${spec.kind} save/restore mismatch`).toBe(rec.restoreCount);
      expect(rec.saveCount).toBeGreaterThan(0);
      for (const drawn of rec.texts) {
        expect(drawn, `${spec.kind} drew NaN`).not.toContain("NaN");
        expect(drawn, `${spec.kind} drew undefined`).not.toContain("undefined");
      }
      if (hitBox) {
        expect(Number.isFinite(hitBox.x0)).toBe(true);
        expect(Number.isFinite(hitBox.y0)).toBe(true);
        expect(Number.isFinite(hitBox.x1)).toBe(true);
        expect(Number.isFinite(hitBox.y1)).toBe(true);
        expect(hitBox.x1).toBeGreaterThan(hitBox.x0);
        expect(hitBox.y1).toBeGreaterThan(hitBox.y0);
      }
    }
  });

  it("guards zero canvas dims, NaN elapsed/timecode, viewfinder hour rollover, and comma-formatted stat_counter", () => {
    const zeroRec = createRecordingCanvas(0, 0);
    expect(renderOverlayOnCanvas(zeroRec.ctx, makeOverlay({ id: "z0", kind: "title" }), 0, 0, 1, 1)).toBeNull();
    expect(zeroRec.saveCount).toBe(0);

    // Viewfinder timecode: 3661.5s -> 01:01:01:15; negative/NaN -> 00:00:00:00
    const vfRec = createRecordingCanvas(1280, 720);
    renderOverlayOnCanvas(vfRec.ctx, makeOverlay({ id: "vf1", kind: "viewfinder", text: "CAM A" }), 1280, 720, 1.0, 3661.5);
    expect(vfRec.texts).toContain("01:01:01:15");
    expect(vfRec.saveCount).toBe(vfRec.restoreCount);

    const vfNanRec = createRecordingCanvas(1280, 720);
    renderOverlayOnCanvas(vfNanRec.ctx, makeOverlay({ id: "vf2", kind: "viewfinder", text: "CAM B" }), 1280, 720, Number.NaN, -5);
    expect(vfNanRec.texts).toContain("00:00:00:00");
    expect(vfNanRec.texts.some((t) => t.includes("NaN") || t.includes("-"))).toBe(false);

    // Stat counter with thousands separator animates full 1,250 instead of only "1"
    const statRec = createRecordingCanvas(1280, 720);
    renderOverlayOnCanvas(
      statRec.ctx,
      makeOverlay({ id: "sc1", kind: "stat_counter", text: "1,250 users", duration: 3 }),
      1280,
      720,
      1.2,
      1.2
    );
    expect(statRec.texts.some((t) => t.includes("1,250 users"))).toBe(true);
  });

  it("renders previously untested motionEffectsToolkit & narrativeToolkit primitives cleanly with NaN/null/surrogate guards", () => {
    const rec = createRecordingCanvas(1280, 720);
    const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
    const easeOut = (u: number) => 1 - Math.pow(1 - clamp(u, 0, 1), 3);
    const easeInOut = (u: number) => {
      const c = clamp(u, 0, 1);
      return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
    };
    const easeBack = (u: number) => {
      const c = clamp(u, 0, 1) - 1;
      return 1 + 2.70158 * c * c * c + 1.70158 * c * c;
    };
    const stage = (t: number, start: number, dur: number) => clamp((t - start) / Math.max(0.001, dur), 0, 1);
    const deps = {
      ctx: rec.ctx,
      w: 1280,
      h: 720,
      s: 1,
      accent: "#38bdf8",
      clamp,
      lerp,
      easeOut,
      easeInOut,
      easeBack,
      stage,
    };
    const fx = createMotionEffectsPrimitives(deps);
    const narr = createNarrativePrimitives(deps);

    // motionEffectsToolkit primitives
    fx.auroraBg("linear_midnight", 0.5);
    fx.stinger("shutter_wipe", 0.5, { color: "#f43f5e", label: "PART 2" });
    fx.terminalCard(100, 100, 500, 260, ["$ pnpm test", "PASS 100%"], 1.5, {
      title: "deploy.sh",
    });
    fx.cursor(200, 200, 320, 240, 0.5, { clickProgress: 0.4 });
    fx.kineticTitle(
      [{ text: "Build Fast Videos", highlightWord: "Fast", size: 52 }],
      640,
      300,
      1.0
    );

    // narrativeToolkit primitives + P0 guards
    narr.docHeader("1989", "BERLIN", "ACT 01", { theme: "dark" });
    narr.tacticalMap(
      {
        routes: [{ points: [[0.2, 0.2], [0.8, 0.7]], label: "Route A", arrow: true }],
        markers: [{ x: 0.2, y: 0.2, label: "Origin", kind: "city" }],
      },
      80,
      80,
      640,
      360,
      0.8,
      { style: "dark", title: "Tactical View" }
    );
    narr.chapterPanel("01", "THE BEGINNING", ["Editorial overview line"], 0.7);
    narr.subtitleBar("Clean line", "中文副标题", { style: "clean" });
    narr.subtitleBar("Capsule line", undefined, { style: "capsule" });
    narr.subtitleBar("Bilingual line", "双语字幕", { style: "bilingual" });
    narr.subtitleBar("Very long broadcast ticker text that should never overflow the canvas edges", undefined, {
      style: "broadcast",
    });
    // Null/non-string primary MUST NOT throw
    narr.subtitleBar(null as unknown as string);
    narr.diagonalSplit({ title: "BEFORE" }, { title: "AFTER" }, 0.6, { centerBadge: "VS" });
    narr.processFlow(
      [
        { num: "01", title: "Index", subtitle: "Probe" },
        { num: "02", title: "Edit", subtitle: "Cut" },
        { num: "03", title: "Export", subtitle: "MP4" },
      ],
      0.8,
      { title: "Workflow" }
    );
    narr.sourceCredit("Source: OpenVideo Archive", { position: "bottom-right", alpha: 0.8 });
    narr.galleryFrame(0.8, { topLabel: "ARCHIVE", bottomLabel: "Frame 01" });

    // scaleCompare with NaN item value MUST NOT poison chart height/text with NaN
    narr.scaleCompare(
      [
        { label: "A", value: 120 },
        { label: "Broken", value: Number.NaN },
      ],
      80,
      80,
      600,
      300,
      0.8,
      { title: "Comparison" }
    );

    // editorialNotes typewriter with surrogate-pair emoji MUST NOT produce lone UTF-16 surrogates
    narr.editorialNotes(
      "PRODUCTION NOTES",
      [{ label: "🎬 Scene", items: ["🚀 Launch sequence"] }],
      0.25,
      { typewriter: true }
    );

    expect(rec.saveCount).toBe(rec.restoreCount);
    expect(rec.texts.length).toBeGreaterThan(8);
    expect(rec.fillRects.length).toBeGreaterThan(5);
    for (const drawn of rec.texts) {
      expect(drawn).not.toContain("NaN");
      expect(drawn).not.toContain("undefined");
      // Check no unpaired high/low surrogate exists in any rendered text
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(drawn)).toBe(false);
    }
  });

  it("renders privacy_blur across pixelate, gaussian, solid styles with motion_track interpolation and selection-only chrome", () => {
    const styles = ["pixelate", "gaussian", "solid"] as const;
    for (const style of styles) {
      const rec = createRecordingCanvas(1280, 720);
      const ov = makeOverlay({
        id: `priv_${style}`,
        kind: "privacy_blur",
        text: "API Key",
        x: 0.4,
        y: 0.5,
        box_width: 0.24,
        box_height: 0.16,
        privacy_style: style,
        blur_strength: 0.8,
        bg_color: style === "solid" ? "#10141c" : "transparent",
      });
      const hitBox = renderOverlayOnCanvas(rec.ctx, ov, 1280, 720, 0.5, 2.5);
      expect(rec.saveCount, `${style} save/restore mismatch`).toBe(rec.restoreCount);
      expect(rec.saveCount).toBeGreaterThanOrEqual(2);
      expect(hitBox).not.toBeNull();
      expect(hitBox!.x0).toBeGreaterThanOrEqual(0);
      expect(hitBox!.y0).toBeGreaterThanOrEqual(0);
      expect(hitBox!.x1).toBeLessThanOrEqual(1);
      expect(hitBox!.y1).toBeLessThanOrEqual(1);
      expect(hitBox!.x1).toBeGreaterThan(hitBox!.x0);
      expect(hitBox!.y1).toBeGreaterThan(hitBox!.y0);
      // Normal playback/export MUST NOT render selection badge text
      expect(rec.texts).toEqual([]);
      if (style === "pixelate" || style === "gaussian") {
        expect(rec.fillRects.length).toBeGreaterThan(0);
      }
    }

    // Selected state renders corner label pill cleanly without NaN/undefined
    const selRec = createRecordingCanvas(1280, 720);
    const tracked = makeOverlay({
      id: "priv_tracked",
      kind: "privacy_blur",
      text: "Driver Face",
      x: 0.2,
      y: 0.3,
      box_width: 0.2,
      box_height: 0.2,
      privacy_style: "pixelate",
      blur_strength: 0.65,
      motion_track: [
        { time_sec: 0, x: 0.2, y: 0.3, box_width: 0.18, box_height: 0.18 },
        { time_sec: 2, x: 0.8, y: 0.7, box_width: 0.26, box_height: 0.22 },
      ],
    });
    const hbStart = renderOverlayOnCanvas(selRec.ctx, tracked, 1280, 720, 0, 1.0, undefined, {
      selected: true,
    });
    expect(selRec.saveCount).toBe(selRec.restoreCount);
    expect(selRec.texts).toContain("Driver Face");
    for (const drawn of selRec.texts) {
      expect(drawn).not.toContain("NaN");
      expect(drawn).not.toContain("undefined");
    }

    const midRec = createRecordingCanvas(1280, 720);
    const hbMid = renderOverlayOnCanvas(midRec.ctx, tracked, 1280, 720, 1.0, 2.0);
    const endRec = createRecordingCanvas(1280, 720);
    const hbEnd = renderOverlayOnCanvas(endRec.ctx, tracked, 1280, 720, 2.0, 3.0);

    expect(midRec.saveCount).toBe(midRec.restoreCount);
    expect(endRec.saveCount).toBe(endRec.restoreCount);
    expect(hbStart && hbMid && hbEnd).toBeTruthy();

    const cxStart = (hbStart!.x0 + hbStart!.x1) / 2;
    const cxMid = (hbMid!.x0 + hbMid!.x1) / 2;
    const cxEnd = (hbEnd!.x0 + hbEnd!.x1) / 2;
    expect(cxStart).toBeCloseTo(0.2, 2);
    expect(cxMid).toBeCloseTo(0.5, 2);
    expect(cxEnd).toBeCloseTo(0.8, 2);

    // Fallback default label "Privacy" when selected overlay text is empty
    const emptyLabelRec = createRecordingCanvas(1280, 720);
    renderOverlayOnCanvas(
      emptyLabelRec.ctx,
      makeOverlay({ id: "priv_empty", kind: "privacy_blur", text: "" }),
      1280,
      720,
      0.2,
      0.2,
      undefined,
      { selected: true }
    );
    expect(emptyLabelRec.texts).toContain("Privacy");
    expect(emptyLabelRec.saveCount).toBe(emptyLabelRec.restoreCount);

    // fxOverlayMeta classifies privacy_blur cleanly without emojis
    const meta = classifyFxOverlay(tracked);
    expect(meta.category).toBe("vfx");
    expect(meta.categoryLabel).toBe("Privacy");
    expect(/\p{Emoji_Presentation}/u.test(`${meta.categoryLabel} ${meta.summary}`)).toBe(false);
  });
});
