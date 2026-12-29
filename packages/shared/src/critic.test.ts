import { afterEach, describe, expect, it, vi } from "vitest";
import {
  auditAudioMix,
  auditCustomCanvasCode,
  auditEditorialPacingAndOverlays,
  buildAudioMixSummary,
  buildEditorialFlowSummary,
  critiqueRenderedFrames,
  hasDetectedSpeech,
  isHeroSceneOverlay,
  isSourcedBrollAsset,
  pickInspectionTimestamps,
} from "./critic";
import {
  makeAsset,
  makeAudioClip,
  makeOverlay,
  makeProject,
  makeTimeline,
  makeVideoClip,
  TEST_OPENAI_CONFIG,
} from "./test/fixtures";

describe("critic editorial audits, beat coordinate sync, and VLM critique orchestration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("classifies hero overlays, sourced B-roll assets, and detected speech accurately", () => {
    const heroCanvas = makeOverlay({
      id: "ov_hero",
      kind: "custom_canvas",
      render_code: `fx.chapterCard(ctx, w, h, p, { num: "01", title: "Opening" });`,
    });
    const subtitleCanvas = makeOverlay({
      id: "ov_sub",
      kind: "custom_canvas",
      render_code: `fx.wordCaption(ctx, w, h, t, words);`,
    });
    expect(isHeroSceneOverlay(heroCanvas)).toBe(true);
    expect(isHeroSceneOverlay(subtitleCanvas)).toBe(false);
    expect(isHeroSceneOverlay(makeOverlay({ id: "ov_t", kind: "title" }))).toBe(false);

    expect(
      isSourcedBrollAsset(
        makeAsset({
          id: "v_stock",
          attribution: { source: "pexels", creator: "Demo", license: "Pexels" },
        })
      )
    ).toBe(true);
    expect(isSourcedBrollAsset(makeAsset({ id: "v_local" }))).toBe(false);

    expect(
      hasDetectedSpeech(
        makeAsset({ id: "v_sp", signals: { speech_segments: [{ start: 0, end: 2 }] } })
      )
    ).toBe(true);
    expect(hasDetectedSpeech(makeAsset({ id: "v_silent" }))).toBe(false);
  });

  it("aligns BGM beats using timeline_start and source_in inside buildEditorialFlowSummary", () => {
    // Raw beat at 14.0s with source_in=10.0s and timeline_start=1.0s => timeline beat at 5.0s
    const bgmAsset = makeAsset({
      id: "bgm",
      kind: "audio",
      duration_sec: 30,
      signals: { beats: [14.0, 18.0] },
    });
    const v1 = makeAsset({ id: "v01" });
    const v2 = makeAsset({ id: "v02" });
    const tl = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 5.0 }),
        makeVideoClip({ id: "c2", asset_id: "v02", timeline_start: 5.0, duration: 4.0 }),
      ],
      audio_clips: [
        makeAudioClip({
          id: "au1",
          asset_id: "bgm",
          track: 2,
          timeline_start: 1.0,
          source_in: 10.0,
          duration: 12.0,
        }),
      ],
    });

    const summary = buildEditorialFlowSummary(tl, [v1, v2, bgmAsset]);
    expect(summary).toContain("beat-synced cuts=1/1");
  });

  it("audits reading speed, overlapping overlays, consecutive scene repeats, transition spam, and shaky footage", () => {
    const assets = [
      makeAsset({
        id: "v01",
        signals: { scene_group: 7, camera_stability: 30 },
      }),
      makeAsset({
        id: "v02",
        signals: { scene_group: 7, camera_stability: 85 },
      }),
      makeAsset({ id: "v03", signals: { scene_group: 7 } }),
      makeAsset({ id: "v04", signals: { scene_group: 3 } }),
      makeAsset({ id: "v05", signals: { scene_group: 4 } }),
    ];

    const tl = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 3, transition_in: "cut" }),
        makeVideoClip({ id: "c2", asset_id: "v02", timeline_start: 3, duration: 3, transition_in: "wipe_right" }),
        makeVideoClip({ id: "c3", asset_id: "v03", timeline_start: 6, duration: 3, transition_in: "pixelize" }),
        makeVideoClip({ id: "c4", asset_id: "v04", timeline_start: 9, duration: 3, transition_in: "radial" }),
        makeVideoClip({ id: "c5", asset_id: "v05", timeline_start: 12, duration: 3, transition_in: "flash_white" }),
      ],
      overlays: [
        makeOverlay({
          id: "ov_fast",
          kind: "title",
          timeline_start: 0,
          duration: 1.0,
          x: 0.5,
          y: 0.4,
          text: "This single title carries way too many words for a one second flash on screen",
        }),
        makeOverlay({
          id: "ov_collide",
          kind: "lower_third",
          timeline_start: 0.2,
          duration: 2.0,
          x: 0.52,
          y: 0.44,
          text: "Overlapping card",
        }),
      ],
    });

    const issues = auditEditorialPacingAndOverlays(tl, assets);
    expect(issues.some((i) => i.axis === "pacing_flow" && /too fast|wps/i.test(i.observation))).toBe(true);
    expect(issues.some((i) => i.axis === "composition" && /overlap/i.test(i.observation))).toBe(true);
    expect(issues.some((i) => i.axis === "pacing_flow" && /scene_group/i.test(i.observation))).toBe(true);
    expect(issues.some((i) => i.axis === "pacing_flow" && /flashy/i.test(i.observation))).toBe(true);
    expect(issues.some((i) => i.axis === "motion_flow" && /camera stability/i.test(i.observation))).toBe(true);
  });

  it("scales inspection timestamp slots cleanly across short, medium, and long timelines", () => {
    const shortTl = makeTimeline({
      video_clips: [makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 10 })],
    });
    const medTl = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 20 }),
        makeVideoClip({ id: "c2", asset_id: "v02", timeline_start: 20, duration: 25 }),
      ],
    });
    const longTl = makeTimeline({
      video_clips: [
        makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 40 }),
        makeVideoClip({ id: "c2", asset_id: "v02", timeline_start: 40, duration: 45 }),
      ],
    });

    const shortTs = pickInspectionTimestamps(shortTl);
    const medTs = pickInspectionTimestamps(medTl);
    const longTs = pickInspectionTimestamps(longTl);
    expect(shortTs.length).toBeGreaterThanOrEqual(2);
    expect(shortTs.length).toBeLessThanOrEqual(4);
    expect(medTs.length).toBeLessThanOrEqual(6);
    expect(longTs.length).toBeLessThanOrEqual(9);
    // Timestamps must be strictly non-decreasing
    for (let i = 1; i < longTs.length; i++) {
      expect(longTs[i]!.timeSec).toBeGreaterThanOrEqual(longTs[i - 1]!.timeSec);
    }
  });

  it("audits custom canvas anti-patterns and audio mix summaries accurately", () => {
    const tl = makeTimeline({
      video_clips: [makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 8, volume: 0.9 })],
      overlays: [
        makeOverlay({
          id: "ov_bad",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 4,
          render_code: `ctx.save(); const r = Math.random(); ctx.fillRect(0, 0, w, h);`,
        }),
      ],
      audio_clips: [
        makeAudioClip({ id: "vo", asset_id: "vo1", track: 1, timeline_start: 0, duration: 6, volume: 1.0 }),
        makeAudioClip({
          id: "bgm",
          asset_id: "bgm1",
          track: 2,
          timeline_start: 0,
          duration: 8,
          volume: 0.95,
          duck_under_speech: false,
        }),
      ],
    });
    const assets = [
      makeAsset({ id: "v01", signals: { speech_segments: [{ start: 0, end: 5 }] } }),
      makeAsset({ id: "vo1", kind: "audio", duration_sec: 6 }),
      makeAsset({ id: "bgm1", kind: "audio", duration_sec: 8 }),
    ];

    const codeIssues = auditCustomCanvasCode(tl);
    expect(codeIssues.some((i) => /Math\.random/i.test(i.observation))).toBe(true);
    expect(codeIssues.some((i) => /ctx\.save\(\)|restore/i.test(i.observation))).toBe(true);

    const mixSummary = buildAudioMixSummary(tl, assets);
    expect(mixSummary).toContain("A1");
    expect(mixSummary).toContain("A2");
    const mixIssues = auditAudioMix(tl, assets);
    expect(mixIssues.some((i) => i.axis === "audio_mix")).toBe(true);
  });

  it("handles empty frames gracefully and caps score & forces refine when critical static issues exist", async () => {
    const tl = makeTimeline({
      video_clips: [makeVideoClip({ id: "c1", asset_id: "v01", timeline_start: 0, duration: 6 })],
      overlays: [
        makeOverlay({
          id: "ov_bad",
          kind: "custom_canvas",
          timeline_start: 0,
          duration: 4,
          render_code: `ctx.shadowColor = "rgba(0,0,0,0.6)"; ctx.shadowBlur = 16; ctx.shadowOffsetY = 8; ctx.fillRect(0, 0, w, h); ctx.shadowBlur = 0; ctx.fillText("Ghost", 100, 100);`,
        }),
      ],
    });
    const assets = [makeAsset({ id: "v01" })];
    const project = makeProject({ assets, branches: { main: tl } });

    // Empty frames returns safe fallback without hitting network
    const emptyRes = await critiqueRenderedFrames(TEST_OPENAI_CONFIG, project, tl, [], "Make a cut");
    expect(emptyRes.verdict).toBe("ship");
    expect(emptyRes.overall_score).toBe(80);

    // Critical static issue caps overall_score <= 62 and forces verdict = "refine" even if VLM scores 98
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    overall_score: 98,
                    verdict: "ship",
                    summary: "Looks clean",
                    subscores: {
                      typography: 96,
                      composition: 98,
                      graphics_craft: 96,
                      motion_flow: 95,
                      pacing_flow: 95,
                      audio_mix: 95,
                      prompt_fidelity: 96,
                    },
                    issues: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );

    const crit = await critiqueRenderedFrames(
      TEST_OPENAI_CONFIG,
      project,
      tl,
      [
        { timestamp_sec: 1.0, label: "1.0s", data_url: "data:image/jpeg;base64,AAAA" },
        { timestamp_sec: 3.0, label: "3.0s", data_url: "data:image/jpeg;base64,BBBB" },
      ],
      "Make a cut"
    );
    expect(crit.verdict).toBe("refine");
    expect(crit.overall_score).toBeLessThanOrEqual(62);
    expect(crit.issues.some((i) => i.severity === "critical")).toBe(true);
  });
});
