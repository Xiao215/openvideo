import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage, Project, Timeline } from "@video-editor/shared";
import {
  isProjectCompletelyEmpty,
  isUntitledProjectName,
  renderTimelinePosterDataUrl,
} from "./projectPoster";

function makeBlankProject(overrides: Partial<Project> = {}): Project {
  return {
    version: 1,
    name: "Untitled Cut",
    root_dir: "/tmp/blank.vproj/uploads",
    project_dir: "/tmp/blank.vproj",
    assets: [],
    branches: {
      main: {
        id: "tl-main",
        name: "main",
        width: 1920,
        height: 1080,
        fps: 30,
        video_clips: [],
        audio_clips: [],
        overlays: [],
        markers: [],
      },
    },
    active_branch: "main",
    story_plan: null,
    pending_diff: null,
    duel_cards: [],
    lint_report: null,
    ...overrides,
  };
}

describe("isUntitledProjectName", () => {
  it("recognizes blank and default untitled names case-insensitively", () => {
    expect(isUntitledProjectName("")).toBe(true);
    expect(isUntitledProjectName("   ")).toBe(true);
    expect(isUntitledProjectName(null)).toBe(true);
    expect(isUntitledProjectName(undefined)).toBe(true);
    expect(isUntitledProjectName("Untitled Cut")).toBe(true);
    expect(isUntitledProjectName("  untitled cut  ")).toBe(true);
    expect(isUntitledProjectName("Untitled")).toBe(true);
  });

  it("returns false for custom project names", () => {
    expect(isUntitledProjectName("Summer Vlog")).toBe(false);
    expect(isUntitledProjectName("Untitled Cut 2")).toBe(false);
  });
});

describe("isProjectCompletelyEmpty", () => {
  it("returns true for an untouched blank Untitled Cut with no chat messages", () => {
    expect(isProjectCompletelyEmpty(makeBlankProject(), [])).toBe(true);
  });

  it("returns false when the project has been renamed, has assets, overlays, clips, or chat", () => {
    expect(isProjectCompletelyEmpty(makeBlankProject({ name: "Berlin Vlog" }), [])).toBe(false);
    expect(
      isProjectCompletelyEmpty(makeBlankProject(), [
        { id: "m1", role: "user", content: "Make an intro", timestamp: 1 } as AgentMessage,
      ])
    ).toBe(false);
    const withOverlay = makeBlankProject();
    withOverlay.branches.main.overlays.push({
      id: "ov1",
      kind: "title",
      text: "Hello",
      timeline_start: 0,
      duration: 3,
      x: 0.5,
      y: 0.5,
      color: "#ffffff",
      bg_color: "transparent",
      font_size: 48,
      animation: "fade",
    });
    expect(isProjectCompletelyEmpty(withOverlay, [])).toBe(false);
  });
});

function installMockCanvasDocument(probePixelsByAttempt: Array<[number, number, number]>) {
  let probeCall = 0;
  let mainCreated = false;
  const noopCtx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "measureText") return () => ({ width: 100 });
        if (prop === "createLinearGradient" || prop === "createRadialGradient") {
          return () => ({ addColorStop: () => {} });
        }
        return () => {};
      },
      set() {
        return true;
      },
    }
  );

  const mockDocument = {
    createElement(tag: string) {
      if (tag !== "canvas") throw new Error(`Unexpected tag: ${tag}`);
      if (!mainCreated) {
        mainCreated = true;
        return {
          width: 0,
          height: 0,
          getContext: () => noopCtx,
          toDataURL: () => `data:image/jpeg;base64,attempt_${probeCall}`,
        };
      }
      const attemptIdx = probeCall++;
      const [r, g, b] =
        probePixelsByAttempt[attemptIdx] ??
        probePixelsByAttempt[probePixelsByAttempt.length - 1] ??
        [8, 10, 15];
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4);
            for (let i = 0; i < data.length; i += 4) {
              data[i] = r;
              data[i + 1] = g;
              data[i + 2] = b;
              data[i + 3] = 255;
            }
            return { data };
          },
        }),
      };
    },
  };
  vi.stubGlobal("document", mockDocument);
}

function makeOverlayTimeline(): Timeline {
  return {
    id: "tl-motion",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [
      {
        id: "ov1",
        kind: "title",
        text: "Hello",
        timeline_start: 0,
        duration: 4,
        x: 0.5,
        y: 0.5,
        color: "#ffffff",
        bg_color: "transparent",
        font_size: 48,
        animation: "fade",
      },
    ],
    markers: [],
  };
}

describe("renderTimelinePosterDataUrl", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null when all candidate timestamps render blank/mostly-black frames", () => {
    installMockCanvasDocument([
      [8, 10, 15],
      [8, 10, 15],
      [10, 12, 16],
      [8, 10, 15],
    ]);

    expect(renderTimelinePosterDataUrl(makeOverlayTimeline())).toBeNull();
  });

  it("skips dark candidates and returns the first visible non-black frame data URL", () => {
    installMockCanvasDocument([
      [8, 10, 15],
      [210, 220, 235],
    ]);

    expect(renderTimelinePosterDataUrl(makeOverlayTimeline())).toBe(
      "data:image/jpeg;base64,attempt_2"
    );
  });
});
