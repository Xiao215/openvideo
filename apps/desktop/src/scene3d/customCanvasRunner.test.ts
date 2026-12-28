import { describe, expect, it, vi } from "vitest";
import {
  extractGeoMapRequests,
  geoMapCacheKey,
  runCustomCanvasOverlay,
} from "./customCanvasRunner";
import { makeOverlay } from "../test/fixtures";

function makeMockCanvasCtx() {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    canvas: { width: 960, height: 540, ownerDocument: { cookie: "secret=1" } },
    save: vi.fn(() => calls.push({ op: "save", args: [] })),
    restore: vi.fn(() => calls.push({ op: "restore", args: [] })),
    fillRect: vi.fn((...args: unknown[]) => calls.push({ op: "fillRect", args })),
    strokeRect: vi.fn((...args: unknown[]) => calls.push({ op: "strokeRect", args })),
    clearRect: vi.fn((...args: unknown[]) => calls.push({ op: "clearRect", args })),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    setTransform: vi.fn(),
    fillText: vi.fn((...args: unknown[]) => calls.push({ op: "fillText", args })),
    strokeText: vi.fn(),
    measureText: vi.fn((txt: string) => ({ width: String(txt).length * 10 })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    raw: ctx,
    calls,
  };
}

describe("customCanvasRunner sandbox isolation, geo extraction, and error containment", () => {
  it("executes valid Canvas2D render_code and compiles typed MOGRT templates safely", () => {
    const { ctx, raw, calls } = makeMockCanvasCtx();
    const ok = runCustomCanvasOverlay(
      ctx,
      makeOverlay({
        id: "ov_draw",
        kind: "custom_canvas",
        duration: 4,
        render_code: `ctx.fillStyle = accent; ctx.fillRect(0, 0, w * p, h);`,
      }),
      960,
      540,
      2.0
    );

    expect(ok).toBe(true);
    expect(raw.save).toHaveBeenCalledTimes(1);
    expect(raw.restore).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.op === "fillRect" && c.args[2] === 480)).toBe(true);

    // Template fallback when render_code is absent
    const tmplOk = runCustomCanvasOverlay(
      ctx,
      makeOverlay({
        id: "ov_tmpl",
        kind: "custom_canvas",
        template_id: "kinetic_title",
        template_props: { headline: "HELLO WORLD", subline: "TEST" },
        render_code: null,
      }),
      960,
      540,
      1.5
    );
    expect(tmplOk).toBe(true);
  });

  it("blocks sandbox escape attempts and protects host canvas/DOM/prototype chains", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx, raw } = makeMockCanvasCtx();

    // 1. Static AST sandbox blocks fetch / window / constructor escapes
    const blockedNetwork = runCustomCanvasOverlay(
      ctx,
      makeOverlay({
        id: "ov_net",
        kind: "custom_canvas",
        render_code: `fetch("https://evil.example/");`,
      }),
      960,
      540,
      1.0
    );
    expect(blockedNetwork).toBe(false);

    // 2. Runtime proxy blocks touching host ctx.canvas.ownerDocument or mutating ctx.canvas.width
    const escapedCanvas = runCustomCanvasOverlay(
      ctx,
      makeOverlay({
        id: "ov_dom",
        kind: "custom_canvas",
        render_code: `ctx.canvas.width = 99999; if (ctx.canvas.ownerDocument) throw new Error("leaked");`,
      }),
      960,
      540,
      1.0
    );
    // Strict mode throws TypeError when writing to frozen safeCanvasMeta, caught safely
    expect(escapedCanvas).toBe(false);
    expect(raw.canvas.width).toBe(960);
    // Even on runtime throw, ctx.restore() MUST still balance ctx.save()
    expect(raw.save.mock.calls.length).toBe(raw.restore.mock.calls.length);

    // 3. Reading safe metadata ctx.canvas.width/height works cleanly without exposing DOM
    const readMeta = runCustomCanvasOverlay(
      ctx,
      makeOverlay({
        id: "ov_meta",
        kind: "custom_canvas",
        render_code: `ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);`,
      }),
      960,
      540,
      1.0
    );
    expect(readMeta).toBe(true);
    warnSpy.mockRestore();
  });

  it("extracts geo map requests regardless of lat/lon property order, clamps ranges, and deduplicates", () => {
    const code = `
      fx.mapRoute(ctx, w, h, p, { geo: { lat: 35.6762, lon: 139.6503, zoom: 12, style: "dark" } });
      fx.mapRoute(ctx, w, h, p, { geo: { lon: 139.6503, lat: 35.6762, style: "dark", zoom: 12 } });
      fx.mapRoute(ctx, w, h, p, { geo: { lon: -123.1207, lat: 49.2827, style: 'terrain', zoom: 99 } });
    `;
    const reqs = extractGeoMapRequests(code);
    expect(reqs).toHaveLength(2);
    expect(reqs[0]).toMatchObject({ lat: 35.6762, lon: 139.6503, zoom: 12, style: "dark" });
    expect(reqs[1]).toMatchObject({ lat: 49.2827, lon: -123.1207, zoom: 15, style: "terrain" });
    expect(reqs[0]!.key).toBe(geoMapCacheKey({ lat: 35.6762, lon: 139.6503, zoom: 12, style: "dark" }));
  });
});
