import { describe, expect, it, vi } from "vitest";
import { selectBestResourceCandidate } from "./resourceScout";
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
});
