import { describe, expect, it, vi } from "vitest";
import type { MediaAsset, Project, ResourceCandidate } from "@video-editor/shared";
import {
  createScoutMediaHost,
  createSerialQueue,
  createUrlClaimRegistry,
  runWithConcurrency,
  type ScoutSearchApi,
} from "./scoutMediaHost";

const cand = (id: string, url: string, kind: ResourceCandidate["kind"] = "video"): ResourceCandidate => ({
  id,
  kind,
  title: `Clip ${id}`,
  source: "youtube",
  license: "YouTube",
  downloadUrl: url,
  pageUrl: url,
});

const asset = (id: string, url: string, extra: Partial<MediaAsset["signals"]> = {}, kind: MediaAsset["kind"] = "video") =>
  ({
    id,
    kind,
    filename: `${id}.mp4`,
    width: 1920,
    height: 1080,
    duration_sec: 16,
    attribution: { source: "youtube", url },
    signals: { tags: ["sourced"], energy_curve: [], ...extra },
  }) as unknown as MediaAsset;

const baseProject = { project_dir: "/p", assets: [] } as unknown as Project;

describe("scout host primitives", () => {
  it("claims URLs atomically, normalizing case/trailing slashes, and seeds from existing assets", () => {
    const reg = createUrlClaimRegistry([{ attribution: { source: "x", url: "https://A.com/v1/" } }]);
    expect(reg.isClaimed({ downloadUrl: "https://a.com/v1", pageUrl: "" })).toBe(true);
    expect(reg.claim({ downloadUrl: "https://a.com/v2", pageUrl: "" })).toBe(true);
    expect(reg.claim({ downloadUrl: "https://a.com/v2/", pageUrl: "" })).toBe(false);
  });

  it("bounds in-flight work and serializes queued mutations even when one fails", async () => {
    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    const gates = Array.from({ length: 7 }, () => deferred());
    let inFlight = 0;
    let peak = 0;
    const workerPromise = runWithConcurrency(7, 3, async (idx) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await gates[idx]!.promise;
      inFlight--;
    });
    // First 3 slots are immediately occupied; 4th is blocked by concurrency cap
    await Promise.resolve();
    expect(inFlight).toBe(3);
    for (const g of gates) {
      g.resolve();
      await Promise.resolve();
    }
    await workerPromise;
    expect(peak).toBe(3);
    expect(inFlight).toBe(0);

    const q = createSerialQueue();
    const order: number[] = [];
    const firstGate = deferred();
    const p1 = q.run(async () => {
      await firstGate.promise;
      order.push(1);
      throw new Error("boom");
    });
    const p2 = q.run(async () => {
      order.push(2);
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    firstGate.resolve();
    await expect(p1).rejects.toThrow("boom");
    await p2;
    await q.drain();
    expect(order).toEqual([1, 2]);
  });
});

describe("createScoutMediaHost", () => {
  it("never downloads the same URL twice across parallel tasks and prefers instrumental BGM", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline ranker"));
    // Shared clip matches both queries, so both tasks rank it first
    const shared = { ...cand("shared", "https://yt/shared"), title: "Coast harbor aerial" };
    const imports: string[] = [];
    const api: ScoutSearchApi = {
      searchOnlineResources: vi.fn(async (p) =>
        p.kind === "audio_bgm"
          ? {
              ok: true,
              query: p.query,
              kind: p.kind,
              // Vocal track matches the query best so the (offline) ranker tries it first
              candidates: [
                { ...cand("vocal", "https://yt/vocal", "audio"), title: "Warm bed soundtrack" },
                cand("inst", "https://yt/inst", "audio"),
              ],
            }
          : {
              ok: true,
              query: p.query,
              kind: p.kind,
              candidates: [shared, cand(`alt-${p.query}`, `https://yt/alt-${p.query}`)],
            }
      ),
      fetchCandidateThumbnails: vi.fn(async () => ({})),
      readThumbBase64: vi.fn(async () => ""),
      importOnlineResource: vi.fn(async (p) => {
        imports.push(p.url);
        const isAudio = p.kind === "audio";
        return {
          ok: true,
          project: baseProject,
          asset: asset(
            `a_${imports.length}`,
            p.url,
            isAudio ? { bgm_has_vocals: p.url.includes("vocal") } : {},
            isAudio ? "audio" : "video"
          ),
        };
      }),
    };
    const committed: MediaAsset[] = [];
    const discarded: string[] = [];
    const host = createScoutMediaHost({
      projectDir: "/p",
      aiConfig: { baseUrl: "http://127.0.0.1:9", apiKey: "x", model: "m" },
      aiConnected: false,
      signal: new AbortController().signal,
      briefContext: "travel montage with narration",
      progress: { step: () => {}, reasoning: () => {} },
      api,
      isStale: () => false,
      initialProject: baseProject,
      pexelsKey: "",
      pixabayKey: "",
      commitAsset: async (a) => {
        committed.push(a);
        return { ...baseProject, assets: [...committed] };
      },
      discardAsset: async (id) => {
        discarded.push(id);
        return null;
      },
    });

    try {
      const res = await host([
        { kind: "video", query: "coast", role: "Coast", search_mode: "stock_broll" },
        { kind: "video", query: "harbor", role: "Harbor", search_mode: "stock_broll" },
        { kind: "audio_bgm", query: "warm bed", role: "Soundtrack", search_mode: "stock_broll" },
      ]);
      // Each URL downloaded at most once even though both video tasks ranked the same clip first
      expect(new Set(imports).size).toBe(imports.length);
      expect(imports.filter((u) => u === "https://yt/shared")).toHaveLength(1);
      // Vocal track rejected in favor of the instrumental alternate
      expect(discarded).toHaveLength(1);
      const bgm = res.imported.find((r) => r.role === "Soundtrack");
      expect(bgm?.title).toBe("Clip inst");
      expect(res.imported).toHaveLength(3);
      expect(res.project.assets).toHaveLength(3);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("surfaces a top-level error when every search task throws a transport/service failure", async () => {
    const api: ScoutSearchApi = {
      searchOnlineResources: vi.fn(async () => {
        throw new Error("Load failed");
      }),
      fetchCandidateThumbnails: vi.fn(async () => ({})),
      readThumbBase64: vi.fn(async () => ""),
      importOnlineResource: vi.fn(),
    };
    const host = createScoutMediaHost({
      projectDir: "/p",
      aiConfig: { baseUrl: "http://127.0.0.1:9", apiKey: "x", model: "m" },
      aiConnected: false,
      signal: new AbortController().signal,
      briefContext: "introduce Genshin Impact Liyue",
      progress: { step: () => {}, reasoning: () => {} },
      api,
      isStale: () => false,
      initialProject: baseProject,
      pexelsKey: "",
      pixabayKey: "",
      commitAsset: async () => null,
      discardAsset: async () => null,
    });
    const res = await host([
      { kind: "video", query: "Genshin Impact Liyue", role: "Establishing", search_mode: "named_subject" },
      { kind: "audio_bgm", query: "Liyue OST", role: "Soundtrack", search_mode: "named_subject" },
    ]);
    expect(res.imported).toHaveLength(0);
    expect(res.error).toBe("Load failed");
    expect(res.notes.every((n) => n.includes("Load failed"))).toBe(true);
  });
});
