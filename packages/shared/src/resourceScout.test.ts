import { describe, expect, it, vi } from "vitest";
import { inspectSourcedAssetQuality, selectBestResourceCandidate } from "./resourceScout";
import type { OpenAiConfig, ResourceCandidate } from "./types";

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
