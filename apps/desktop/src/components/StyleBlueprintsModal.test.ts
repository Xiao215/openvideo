import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { StyleBlueprintsModal } from "./StyleBlueprintsModal";

describe("StyleBlueprintsModal", () => {
  it("renders accessible Reference Style Blueprints dialog with zero native OS emojis", () => {
    const html = renderToStaticMarkup(
      createElement(StyleBlueprintsModal, {
        projectDir: "/tmp/proj",
        onApplyBlueprint: vi.fn(),
        onClose: vi.fn(),
      })
    );
    expect(html).toContain('data-testid="style-blueprints-modal"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('data-testid="blueprint-path-input"');
    expect(html).toContain('data-testid="blueprint-analyze-btn"');
    expect(html).toContain("Extract Style DNA from Reference Video");
    expect(html).toContain("Saved Style Recipes");
    expect(/\p{Emoji_Presentation}/u.test(html)).toBe(false);
  });
});
