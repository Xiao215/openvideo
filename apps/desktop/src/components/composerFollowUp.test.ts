import { describe, expect, it } from "vitest";
import type { AgentMessage, MediaAsset, Timeline } from "@video-editor/shared";
import { computeFollowUpSuggestion } from "./composerFollowUp";

function makeTimeline(overrides: Partial<Timeline> = {}): Timeline {
  return {
    id: "tl-1",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    markers: [],
    ...overrides,
  };
}

function makeMsg(overrides: Partial<AgentMessage> = {}): AgentMessage {
  return {
    id: "m-1",
    role: "assistant",
    content: "Done.",
    timestamp: Date.now(),
    ...overrides,
  };
}

describe("computeFollowUpSuggestion (high-signal Claude Code style)", () => {
  it("returns null on normal Q&A turns with no edit (never spams follow-ups)", () => {
    const tl = makeTimeline({
      overlays: [
        {
          id: "ov1",
          kind: "title",
          timeline_start: 0,
          duration: 3,
          text: "Hello",
          x: 0.5,
          y: 0.5,
          font_size: 48,
          color: "#fff",
          bg_color: "transparent",
        },
      ],
    });
    expect(
      computeFollowUpSuggestion({
        messages: [makeMsg({ content: "Your timeline is 3 seconds long." })],
        timeline: tl,
        assets: [],
        busy: false,
      })
    ).toBeNull();
  });

  it("suggests /review after an unreviewed visual edit and respects dismissal", () => {
    const tl = makeTimeline({
      overlays: [
        {
          id: "ov1",
          kind: "title",
          timeline_start: 0,
          duration: 3,
          text: "Hello",
          x: 0.5,
          y: 0.5,
          font_size: 48,
          color: "#fff",
          bg_color: "transparent",
        },
      ],
    });
    const res = computeFollowUpSuggestion({
      messages: [makeMsg({ id: "m-edit", edited_visual: true })],
      timeline: tl,
      assets: [],
      busy: false,
    });
    expect(res?.text).toBe("/review");

    expect(
      computeFollowUpSuggestion({
        messages: [makeMsg({ id: "m-edit", edited_visual: true })],
        timeline: tl,
        assets: [],
        busy: false,
        dismissedForMsgId: "m-edit",
      })
    ).toBeNull();
  });

  it("suggests fixing issues when Visual Self-Review verdict is refine", () => {
    const tl = makeTimeline({
      overlays: [
        {
          id: "ov1",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 3,
          text: "Hero",
          x: 0.5,
          y: 0.5,
          font_size: 48,
          color: "#fff",
          bg_color: "transparent",
          render_code: "// hero",
        },
      ],
    });
    const res = computeFollowUpSuggestion({
      messages: [
        makeMsg({
          edited_visual: true,
          visual_review: {
            pass: 1,
            overall_score: 68,
            verdict: "refine",
            subscores: {
              typography: 60,
              composition: 75,
              graphics_craft: 70,
              motion_flow: 65,
              prompt_fidelity: 70,
            },
            summary: "Small overlap detected",
            strengths: [],
            issues: [
              {
                severity: "high",
                timestamp_sec: 1.5,
                axis: "typography",
                observation: "Text clipped",
                fix_directive: "Reduce font size",
              },
            ],
            sampled_frames: [],
          },
        }),
      ],
      timeline: tl,
      assets: [],
      busy: false,
    });
    expect(res?.text).toBe("Fix the visual review issues");
  });

  it("returns null when ship-ready edit already has audio and no missing captions", () => {
    const tl = makeTimeline({
      overlays: [
        {
          id: "ov1",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 3,
          text: "Hero",
          x: 0.5,
          y: 0.5,
          font_size: 48,
          color: "#fff",
          bg_color: "transparent",
          render_code: "// hero",
        },
      ],
      audio_clips: [
        {
          id: "au1",
          asset_id: "a1",
          track: 2,
          timeline_start: 0,
          duration: 3,
          source_in: 0,
          volume: 0.8,
          fade_in: 0.2,
          fade_out: 0.4,
          duck_under_speech: true,
        },
      ],
    });
    const assets: MediaAsset[] = [];
    expect(
      computeFollowUpSuggestion({
        messages: [
          makeMsg({
            edited_visual: true,
            visual_review: {
              pass: 1,
              overall_score: 88,
              verdict: "ship",
              subscores: {
                typography: 90,
                composition: 88,
                graphics_craft: 86,
                motion_flow: 88,
                prompt_fidelity: 88,
              },
              summary: "Looks crisp",
              strengths: ["Clean pacing"],
              issues: [],
              sampled_frames: [],
            },
          }),
        ],
        timeline: tl,
        assets,
        busy: false,
      })
    ).toBeNull();
  });
});
