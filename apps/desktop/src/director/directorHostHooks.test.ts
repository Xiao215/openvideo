import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS, type ConnectorConfig, type MediaAsset, type Project } from "@video-editor/shared";
import { createDirectorHostHooks, type DirectorHostApi } from "./directorHostHooks";

const makeAsset = (id: string, kind: MediaAsset["kind"], overrides: Partial<MediaAsset> = {}): MediaAsset =>
  ({
    id,
    kind,
    filename: `${id}.${kind === "photo" ? "jpg" : kind === "audio" ? "mp3" : "mp4"}`,
    path: `/p/${id}`,
    proxy_path: `/p/proxy_${id}`,
    thumb_path: `/p/thumb_${id}.jpg`,
    width: kind === "audio" ? 0 : 1920,
    height: kind === "audio" ? 0 : 1080,
    duration_sec: 10,
    fps: 30,
    has_audio: kind !== "photo",
    keyframes: [],
    signals: {
      sharpness: 80,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.5,
      quality_score: 80,
      orientation: "landscape",
      scene_group: 1,
      culled: false,
      dominant_hex: "#000000",
      beats: [],
      energy_curve: [],
      speech_segments: kind === "video" ? [{ start: 0, end: 4 }] : [],
      audio_class: kind === "video" ? "speech" : "music",
      tags: [],
    },
    ...overrides,
  }) as unknown as MediaAsset;

const makeProject = (assets: MediaAsset[]): Project =>
  ({
    project_dir: "/p",
    active_branch: "main",
    branches: {},
    assets,
  }) as unknown as Project;

describe("createDirectorHostHooks", () => {
  it("disables scoutMedia in local_only mode and supports Source Monitor inspection for photos & videos", async () => {
    const photo = makeAsset("p01", "photo");
    const video = makeAsset("v01", "video");
    const proj = makeProject([photo, video]);
    const api: Partial<DirectorHostApi> = {
      readThumbBase64: vi.fn(async () => "PHOTO_B64"),
      buildAssetContactSheet: vi.fn(async () => ({
        ok: true,
        base64: "SHEET_B64",
        timestamps: [1.0, 5.0],
        asset_id: "v01",
      })),
    };
    const hooks = createDirectorHostHooks({
      projectDir: "/p",
      initialProject: proj,
      getLiveProject: () => proj,
      persistProject: vi.fn(async () => {}),
      flushProjectSaves: vi.fn(async () => {}),
      mergeTranscriptIntoProject: (live) => live,
      appendAsset: (list, a) => [...list, a],
      appendAssets: (list, inc) => [...list, ...inc],
      discardSourcedAsset: async () => proj,
      aiConfig: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      aiConnected: true,
      signal: new AbortController().signal,
      briefContext: "demo",
      sourcingPolicy: "local_only",
      audioSettings: DEFAULT_APP_SETTINGS.audio,
      integrations: DEFAULT_APP_SETTINGS.integrations,
      connectors: [],
      progress: { step: vi.fn(), reasoning: vi.fn() },
      api,
    });

    expect(hooks.scoutMedia).toBeUndefined();

    const pOut = await hooks.inspectAssetFrames!({ assetId: "p01" });
    expect(pOut?.dataUrl).toBe("data:image/jpeg;base64,PHOTO_B64");
    expect(pOut?.timestamps).toEqual([0]);

    const vOut = await hooks.inspectAssetFrames!({ assetId: "v01", startSec: 1, endSec: 6, count: 2 });
    expect(vOut?.dataUrl).toBe("data:image/jpeg;base64,SHEET_B64");
    expect(vOut?.timestamps).toEqual([1.0, 5.0]);
  });

  it("transcribes speech clips, persists updates, and stops cleanly if the active project switches", async () => {
    const v1 = makeAsset("v01", "video");
    const v2 = makeAsset("v02", "video");
    let live: Project | null = makeProject([v1, v2]);
    const persist = vi.fn(async (next: Project) => {
      live = next;
    });
    let calls = 0;
    const api: Partial<DirectorHostApi> = {
      transcribeAsset: vi.fn(async ({ assetId }) => {
        calls += 1;
        if (calls === 2) live = null; // simulate project switch mid-loop
        const updated = makeAsset(assetId, "video", {
          signals: { ...v1.signals, transcript: "Hello world take one" },
        });
        return {
          ok: true,
          engine: "whisper",
          text: "Hello world take one",
          words: [],
          asset: updated,
          project: makeProject([updated]),
        };
      }),
    };

    const hooks = createDirectorHostHooks({
      projectDir: "/p",
      initialProject: live,
      getLiveProject: () => live,
      persistProject: persist,
      flushProjectSaves: vi.fn(async () => {}),
      mergeTranscriptIntoProject: (p, a) => ({
        ...p,
        assets: p.assets.map((x) => (x.id === a.id ? a : x)),
      }),
      appendAsset: (list, a) => [...list, a],
      appendAssets: (list, inc) => [...list, ...inc],
      discardSourcedAsset: async () => live,
      aiConfig: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      aiConnected: true,
      signal: new AbortController().signal,
      briefContext: "vlog",
      sourcingPolicy: "auto",
      audioSettings: DEFAULT_APP_SETTINGS.audio,
      integrations: DEFAULT_APP_SETTINGS.integrations,
      connectors: [],
      progress: { step: vi.fn(), reasoning: vi.fn() },
      api,
    });

    const res = await hooks.transcribeAssets!({});
    expect(res.transcribedCount).toBe(1);
    expect(res.summary).toContain("active project changed");
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("forwards MCP tool errors cleanly and merges synthesized SFX into the live project", async () => {
    const proj = makeProject([]);
    const sfxAsset = makeAsset("sfx01", "audio");
    const api: Partial<DirectorHostApi> = {
      synthesizeSfx: vi.fn(async () => ({
        ok: true,
        asset: sfxAsset,
        project: makeProject([sfxAsset]),
        duration_sec: 4,
        cue_count: 2,
      })),
      callMcpTool: vi.fn(async () => ({ ok: false, error: "tool boom" })),
    };

    const hooks = createDirectorHostHooks({
      projectDir: "/p",
      initialProject: proj,
      getLiveProject: () => proj,
      persistProject: vi.fn(async () => {}),
      flushProjectSaves: vi.fn(async () => {}),
      mergeTranscriptIntoProject: (p) => p,
      appendAsset: (list, a) => [...list, a],
      appendAssets: (list, inc) => [...list, ...inc],
      discardSourcedAsset: async () => proj,
      aiConfig: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      aiConnected: true,
      signal: new AbortController().signal,
      briefContext: "demo",
      sourcingPolicy: "auto",
      audioSettings: DEFAULT_APP_SETTINGS.audio,
      integrations: DEFAULT_APP_SETTINGS.integrations,
      connectors: [],
      progress: { step: vi.fn(), reasoning: vi.fn() },
      api,
    });

    const sfx = await hooks.synthesizeSfx!({
      name: "whoosh",
      duration_sec: 4,
      cues: [{ kind: "whoosh", time_sec: 1 }],
    });
    expect(sfx?.asset.id).toBe("sfx01");
    expect(sfx?.project.assets).toHaveLength(1);

    await expect(
      hooks.callMcpTool!({ mcpUrl: "http://mcp", authToken: "" } as ConnectorConfig, "fetch", {})
    ).rejects.toThrow("tool boom");
  });
});
