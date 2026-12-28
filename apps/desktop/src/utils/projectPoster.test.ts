import { describe, expect, it } from "vitest";
import type { AgentMessage, Project } from "@video-editor/shared";
import { isProjectCompletelyEmpty } from "./projectPoster";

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
