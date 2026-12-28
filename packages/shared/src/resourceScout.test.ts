import { describe, expect, it, vi } from "vitest";
import {
  assessSourcedTechnicalQuality,
  ESTIMATED_SIGNALS_TAG,
  inspectSourcedAssetQuality,
  isSourcedQcHardFail,
  selectBestResourceCandidate,
  suggestMusicStartSec,
  summarizeSourcedAudio,
  wantsVocalMusic,
} from "./resourceScout";
import type { AssetSignals, MediaAsset, OpenAiConfig, ResourceCandidate } from "./types";

const DUMMY_CFG: OpenAiConfig = {
  baseUrl: "http://127.0.0.1:9",
  apiKey: "test",
  model: "test-model",
};

describe("Entity-Aware Resource Scout Ranker", () => {

  it("returns rejectedAll with retryQuery when the ranker rejects an off-topic batch (bestIndex: -1)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  bestIndex: -1,
                  retryQuery: "Stardew Valley Pelican Town gameplay",
                  reason: "All candidates are unrelated real-world farm drone footage.",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const candidates: ResourceCandidate[] = [
      {
        id: "yt_1",
        kind: "video",
        title: "4K Drone Footage of Iowa Corn Farm",
        source: "youtube",
        license: "YouTube",
        downloadUrl: "https://www.youtube.com/watch?v=abc",
      },
      {
        id: "yt_2",
        kind: "video",
        title: "Aerial View of California Marina",
        source: "youtube",
        license: "YouTube",
        downloadUrl: "https://www.youtube.com/watch?v=def",
      },
    ];

    try {
      const res = await selectBestResourceCandidate(
        DUMMY_CFG,
        {
          kind: "video",
          query: "Stardew Valley Pelican Town",
          role: "Pelican Town overview",
          targetSlot: "v1_broll",
          searchMode: "named_subject",
        },
        candidates,
        undefined,
        "Make a video about Stardew Valley Pelican Town"
      );

      expect(res?.rejectedAll).toBe(true);
      expect(res?.best).toBeNull();
      expect(res?.retryQuery).toBe("Stardew Valley Pelican Town gameplay");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("deterministic fallback rejects zero-overlap candidates for named_subject tasks instead of forcing unrelated stock", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
    const candidates: ResourceCandidate[] = [
      {
        id: "yt_off",
        kind: "video",
        title: "4K Drone Footage of Channel Islands Harbor California",
        source: "youtube",
        license: "YouTube",
        durationSec: 45,
        downloadUrl: "https://www.youtube.com/watch?v=off1",
      },
    ];

    try {
      const res = await selectBestResourceCandidate(
        DUMMY_CFG,
        {
          kind: "video",
          query: "Elden Ring Limgrave scenery",
          role: "Limgrave establishing shot",
          targetSlot: "v1_broll",
          searchMode: "named_subject",
        },
        candidates
      );
      expect(res?.rejectedAll).toBe(true);
      expect(res?.best).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("deterministic fallback still rejects high-view verified-channel YouTube candidates with 0 token overlap in named_subject mode", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
    const candidates: ResourceCandidate[] = [
      {
        id: "yt_viral_offtopic",
        kind: "video",
        title: "Relaxing Swiss Alps 4K Scenic Train Journey",
        source: "youtube",
        license: "YouTube",
        creator: "Global Travel Network",
        viewCount: 5_000_000,
        channelVerified: true,
        durationSec: 180,
        downloadUrl: "https://www.youtube.com/watch?v=viral_off",
      },
    ];

    try {
      const res = await selectBestResourceCandidate(
        DUMMY_CFG,
        {
          kind: "video",
          query: "Hollow Knight Greenpath gameplay",
          role: "Greenpath exploration",
          targetSlot: "v1_broll",
          searchMode: "named_subject",
        },
        candidates
      );
      expect(res?.rejectedAll).toBe(true);
      expect(res?.best).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("retries text-only with cfg.model when multimodal thumbnail ranking hits a vision-unsupported 400 error, preserving LLM ranking and retryQuery", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || "{}"));
      requests.push(body);
      const msgs = (body.messages as Array<{ role: string; content: unknown }>) || [];
      const userMsg = msgs.find((m) => m.role === "user");
      if (Array.isArray(userMsg?.content)) {
        return new Response(
          JSON.stringify({
            error: { message: "This model does not support image_url content parts." },
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  bestIndex: -1,
                  retryQuery: "Hollow Knight Greenpath official trailer",
                  reason: "All candidates are unrelated nature clips.",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const cfgWithVisionOverride: OpenAiConfig = {
      ...DUMMY_CFG,
      model: "deepseek-reasoner",
      visionModel: "text-only-bad-vision-model",
    };

    const candidates: ResourceCandidate[] = [
      {
        id: "yt_1",
        kind: "video",
        title: "4K Forest Waterfall Nature Walk",
        source: "youtube",
        license: "YouTube",
        thumbnailUrl: "https://i.ytimg.com/vi/off1/hqdefault.jpg",
        downloadUrl: "https://www.youtube.com/watch?v=off1",
      },
      {
        id: "yt_2",
        kind: "video",
        title: "Greenpath Forest Ambient Rain",
        source: "youtube",
        license: "YouTube",
        thumbnailUrl: "https://i.ytimg.com/vi/off2/hqdefault.jpg",
        downloadUrl: "https://www.youtube.com/watch?v=off2",
      },
    ];

    try {
      const res = await selectBestResourceCandidate(
        cfgWithVisionOverride,
        {
          kind: "video",
          query: "Hollow Knight Greenpath",
          role: "Greenpath cutaway",
          targetSlot: "v1_broll",
          searchMode: "named_subject",
        },
        candidates,
        undefined,
        "Showcase Hollow Knight Greenpath",
        {
          "https://i.ytimg.com/vi/off1/hqdefault.jpg": "data:image/jpeg;base64,AAA",
          "https://i.ytimg.com/vi/off2/hqdefault.jpg": "data:image/jpeg;base64,BBB",
        }
      );

      expect(requests).toHaveLength(2);
      expect(requests[0]?.model).toBe("text-only-bad-vision-model");
      expect(requests[1]?.model).toBe("deepseek-reasoner");
      const retryUserMsg = (requests[1]?.messages as Array<{ role: string; content: unknown }>).find(
        (m) => m.role === "user"
      );
      expect(typeof retryUserMsg?.content).toBe("string");
      expect(JSON.stringify(retryUserMsg?.content)).not.toContain("image_url");

      expect(res?.rejectedAll).toBe(true);
      expect(res?.best).toBeNull();
      expect(res?.retryQuery).toBe("Hollow Knight Greenpath official trailer");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("attaches candidate thumbnails to Vision Ranker and enforces strict >=7/10 + clutter QC bar", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body || "{}"));
      const msgs = (capturedBody?.messages as Array<{ content: unknown }>) || [];
      const hasThumb = JSON.stringify(msgs).includes("data:image/jpeg;base64,THUMB0");
      if (hasThumb) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ bestIndex: 0, reason: "Crisp official cinematography" }) } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  hasWatermark: false,
                  hasHeavyBars: false,
                  hasClutter: true,
                  matchesBrief: true,
                  qualityScore: 6,
                  reason: "Burnt-in captions and noisy HUD clutter",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    try {
      const cand: ResourceCandidate = {
        id: "yt_hq",
        kind: "video",
        title: "Official 4K Showcase",
        source: "youtube",
        license: "YouTube",
        viewCount: 1_500_000,
        channelVerified: true,
        thumbnailUrl: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
        downloadUrl: "https://www.youtube.com/watch?v=abc",
      };
      const picked = await selectBestResourceCandidate(
        DUMMY_CFG,
        { kind: "video", query: "Official 4K Showcase", role: "Hero shot", targetSlot: "v1_broll", searchMode: "named_subject" },
        [cand],
        undefined,
        "Hero showcase",
        { "https://i.ytimg.com/vi/abc/hqdefault.jpg": "data:image/jpeg;base64,THUMB0" }
      );
      expect(picked?.best?.id).toBe("yt_hq");
      expect(JSON.stringify(capturedBody)).toContain("data:image/jpeg;base64,THUMB0");

      // Strict QC must fail cluttered 6/10 footage
      const qc = await inspectSourcedAssetQuality(
        DUMMY_CFG,
        { id: "v01", filename: "test.mp4", kind: "video" },
        ["FRAME_B64"],
        "Clean scenic landscape",
        undefined,
        "Cinematic landscape montage"
      );
      expect(qc.passed).toBe(false);
      expect(qc.hasClutter).toBe(true);
      expect(qc.qualityScore).toBe(6);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("extracts visualCaption, normalized lighting, and hasSubtleBars in the same VLM QC pass", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  hasWatermark: false,
                  hasHeavyBars: false,
                  hasSubtleBars: true,
                  hasClutter: false,
                  matchesBrief: true,
                  qualityScore: 9,
                  lighting: "moody",
                  visualCaption: "Wide slow-motion shot of neon street reflections after rain.",
                  reason: "Crisp cinema-grade night footage",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    try {
      const qc = await inspectSourcedAssetQuality(
        DUMMY_CFG,
        { id: "v02", filename: "night_rain.mp4", kind: "video" },
        ["FRAME_B64"],
        "Rainy street establishing shot"
      );
      expect(qc.passed).toBe(true);
      expect(qc.qualityScore).toBe(9);
      expect(qc.hasSubtleBars).toBe(true);
      expect(qc.lighting).toBe("dark");
      expect(qc.visualCaption).toBe("Wide slow-motion shot of neon street reflections after rain.");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

const baseSignals = (over: Partial<AssetSignals> = {}): AssetSignals => ({
  sharpness: 60,
  brightness: 0.5,
  contrast: 0.5,
  saturation: 0.5,
  quality_score: 70,
  orientation: "landscape",
  scene_group: 1,
  culled: false,
  dominant_hex: "#000000",
  beats: [],
  energy_curve: [],
  speech_segments: [],
  tags: ["sourced"],
  ...over,
});

describe("Sourced asset technical gate & music audit", () => {
  it("rejects low-resolution and measured-blurry visuals before any VLM call, but trusts nothing from estimated signals", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const lowRes = { id: "v1", filename: "a.mp4", kind: "video" as const, width: 640, height: 360, signals: baseSignals() };
      expect(assessSourcedTechnicalQuality(lowRes).ok).toBe(false);
      const qc = await inspectSourcedAssetQuality(DUMMY_CFG, lowRes, ["FRAME"], "Hero shot");
      expect(qc.passed).toBe(false);
      expect(qc.technicalIssue).toContain("Low resolution");
      expect(isSourcedQcHardFail(qc)).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Vertical 1080x1920 passes (short side 1080)
      expect(
        assessSourcedTechnicalQuality({ id: "v2", filename: "b.mp4", kind: "video", width: 1080, height: 1920, signals: baseSignals() }).ok
      ).toBe(true);
      // Measured blur fails; estimated placeholder signals are never treated as measurements
      expect(
        assessSourcedTechnicalQuality({ id: "v3", filename: "c.mp4", kind: "video", width: 1920, height: 1080, signals: baseSignals({ sharpness: 5 }) }).ok
      ).toBe(false);
      expect(
        assessSourcedTechnicalQuality({
          id: "v4",
          filename: "d.mp4",
          kind: "video",
          width: 1920,
          height: 1080,
          signals: baseSignals({ sharpness: 5, tags: [ESTIMATED_SIGNALS_TAG] }),
        }).ok
      ).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("suggests skipping quiet intros, detects explicit vocal requests, and summarizes measured audio", () => {
    expect(suggestMusicStartSec([0.9, 0.95, 0.9, 0.8, 0.9, 0.85, 0.9])).toBe(0);
    expect(suggestMusicStartSec([0.05, 0.05, 0.08, 0.1, 0.06, 0.07, 0.8, 0.9, 0.85, 0.9, 0.88, 0.9])).toBe(6);
    expect(suggestMusicStartSec([])).toBe(0);
    // Real soft acoustic-guitar intro (measured live): quiet but genuinely musical, so nothing is skipped
    expect(
      suggestMusicStartSec([
        0.13, 0.21, 0.17, 0.17, 0.27, 0.17, 0.17, 0.27, 0.22, 0.15, 0.14, 0.27, 0.3, 0.14, 0.13, 0.12, 0.35,
        0.4, 0.29, 0.27, 0.32, 0.4, 0.28, 0.28, 0.36, 0.37, 0.26, 0.24, 0.32, 0.3,
      ])
    ).toBe(0);

    expect(wantsVocalMusic("upbeat pop song with lyrics")).toBe(true);
    expect(wantsVocalMusic("用一首流行歌曲做配乐")).toBe(true);
    expect(wantsVocalMusic("warm acoustic instrumental bed")).toBe(false);

    const audio = {
      id: "a1",
      kind: "audio",
      signals: baseSignals({
        bpm: 96,
        bgm_has_vocals: true,
        audio_mood: "uplifting",
        energy_curve: [0.05, 0.05, 0.05, 0.05, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9],
      }),
    } as unknown as MediaAsset;
    expect(summarizeSourcedAudio(audio)).toEqual({
      bpm: 96,
      hasVocals: true,
      audioMood: "uplifting",
      suggestedSourceInSec: 4,
    });
  });
});
