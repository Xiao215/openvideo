import { describe, expect, it } from "vitest";
import { classifyFxOverlay } from "./fxOverlayMeta";
import { makeOverlay } from "../test/fixtures";

describe("classifyFxOverlay semantic classification", () => {
  it("prioritizes explicit built-in overlay kinds so user prose keywords never hijack classification", () => {
    const snowTitle = classifyFxOverlay(
      makeOverlay({ id: "ov1", kind: "title", text: "Tokyo Dust & Snow" })
    );
    expect(snowTitle.category).toBe("title");
    expect(snowTitle.categoryLabel).toBe("Title");

    const flashTitle = classifyFxOverlay(
      makeOverlay({ id: "ov2", kind: "title", text: "Flash Cut Study" })
    );
    expect(flashTitle.category).toBe("title");

    const roadmapLt = classifyFxOverlay(
      makeOverlay({ id: "ov3", kind: "lower_third", text: "Roadmap 2026" })
    );
    expect(roadmapLt.category).toBe("title");
    expect(roadmapLt.categoryLabel).toBe("Lower-Third");

    const viewfinder = classifyFxOverlay(makeOverlay({ id: "ov4", kind: "viewfinder", text: "" }));
    expect(viewfinder.category).toBe("vfx");
    expect(viewfinder.categoryLabel).toBe("HUD");

    const route = classifyFxOverlay(makeOverlay({ id: "ov5", kind: "route_progress", text: "A -> B" }));
    expect(route.category).toBe("map");

    const stat = classifyFxOverlay(makeOverlay({ id: "ov6", kind: "stat_counter", text: "42%" }));
    expect(stat.category).toBe("data");

    const spotlight = classifyFxOverlay(makeOverlay({ id: "ov7", kind: "spotlight", text: "" }));
    expect(spotlight.category).toBe("graphic");
    expect(spotlight.categoryLabel).toBe("Spotlight");
  });

  it("classifies custom_canvas overlays accurately by render_code / template_id across all categories", () => {
    const stinger = classifyFxOverlay(
      makeOverlay({
        id: "c1",
        kind: "custom_canvas",
        text: "Bridge",
        render_code: `fx.stinger("paper_tear", p, { accent });`,
      })
    );
    expect(stinger.category).toBe("stinger");
    expect(stinger.previewKind).toBe("paper_tear");

    const vfx = classifyFxOverlay(
      makeOverlay({
        id: "c2",
        kind: "custom_canvas",
        text: "Glow",
        render_code: `fx.vfx("light_leak", t, {});`,
      })
    );
    expect(vfx.category).toBe("vfx");
    expect(vfx.previewKind).toBe("light_leak");

    const map = classifyFxOverlay(
      makeOverlay({
        id: "c3",
        kind: "custom_canvas",
        template_id: "map_route",
        render_code: `fx.mapRoute(ctx, w, h, p, {});`,
      })
    );
    expect(map.category).toBe("map");

    const data = classifyFxOverlay(
      makeOverlay({
        id: "c4",
        kind: "custom_canvas",
        template_id: "comparison_bars",
        render_code: `fx.dataChart(ctx, w, h, p, {});`,
      })
    );
    expect(data.category).toBe("data");

    const uiMockup = classifyFxOverlay(
      makeOverlay({
        id: "c5",
        kind: "custom_canvas",
        template_id: "terminal_card",
        render_code: `fx.terminalCard(ctx, w, h, p, {});`,
      })
    );
    expect(uiMockup.category).toBe("graphic");
    expect(uiMockup.categoryLabel).toBe("UI Mockup");

    const collage = classifyFxOverlay(
      makeOverlay({
        id: "c6",
        kind: "custom_canvas",
        template_id: "photo_stack",
        render_code: `fx.photoStack(ctx, w, h, p, {});`,
      })
    );
    expect(collage.category).toBe("graphic");
    expect(collage.categoryLabel).toBe("Collage");
  });
});
