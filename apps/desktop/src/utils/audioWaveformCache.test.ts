import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearWaveformCache,
  getCachedWaveform,
  loadAudioWaveform,
} from "./audioWaveformCache";

function installMockDecodeContext(opts?: {
  channels?: Float32Array[];
  duration?: number;
  shouldThrowDecode?: boolean;
}) {
  let ctxCount = 0;
  let lastCtx: { state: string; decodeAudioData: ReturnType<typeof vi.fn> } | null = null;
  class MockAudioContext {
    state = "running";
    decodeAudioData = vi.fn(async () => {
      if (opts?.shouldThrowDecode) throw new Error("EncodingError");
      const chans = opts?.channels ?? [new Float32Array(200).fill(0.5)];
      return {
        duration: opts?.duration ?? 0.5,
        numberOfChannels: chans.length,
        length: chans[0]?.length ?? 0,
        getChannelData: (c: number) => chans[c]!,
      };
    });
    constructor() {
      ctxCount += 1;
      lastCtx = this;
    }
  }
  (globalThis as Record<string, unknown>).window = {
    AudioContext: MockAudioContext,
  };
  return {
    getCtxCount: () => ctxCount,
    getLastCtx: () => lastCtx,
  };
}

describe("audioWaveformCache decoding, downmix, deduplication, and cache hygiene", () => {
  afterEach(() => {
    clearWaveformCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).window;
  });

  it("decodes stereo audio into downmixed peak/RMS envelopes and deduplicates concurrent loads", async () => {
    // Left = +0.8, Right = +0.2 => mono average = 0.5
    const left = new Float32Array(400).fill(0.8);
    const right = new Float32Array(400).fill(0.2);
    installMockDecodeContext({ channels: [left, right], duration: 0.5 });

    const fetchSpy = vi.fn(
      async () => new Response(new Uint8Array(128), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchSpy);

    const [a, b] = await Promise.all([
      loadAudioWaveform("/api/media?path=song.mp3"),
      loadAudioWaveform("/api/media?path=song.mp3"),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(a!.bucketsPerSec).toBe(200);
    expect(a!.peaks.length).toBe(100);
    expect(a!.peaks[0]).toBeCloseTo(0.5, 3);
    expect(a!.rms[0]).toBeCloseTo(0.5, 3);
    expect(a!.maxPeak).toBeCloseTo(0.5, 3);
    expect(getCachedWaveform("/api/media?path=song.mp3")).toBe(a);
  });

  it("does not permanently poison cache on transient HTTP 500 or network errors, allowing recovery", async () => {
    installMockDecodeContext({ channels: [new Float32Array(200).fill(0.4)], duration: 0.25 });

    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) return new Response("error", { status: 500 });
        return new Response(new Uint8Array(128), { status: 200 });
      })
    );

    const first = await loadAudioWaveform("/api/media?path=retry.mp3");
    expect(first).toBeNull();
    expect(getCachedWaveform("/api/media?path=retry.mp3")).toBeUndefined();

    const second = await loadAudioWaveform("/api/media?path=retry.mp3");
    expect(second).not.toBeNull();
    expect(second!.maxPeak).toBeCloseTo(0.4, 3);
  });

  it("rejects empty URLs, tiny (<64B) payloads, and recreates a closed AudioContext", async () => {
    const mock = installMockDecodeContext({
      channels: [new Float32Array(200).fill(0.3)],
      duration: 0.2,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("tiny")) {
          return new Response(new Uint8Array(16), { status: 200 });
        }
        return new Response(new Uint8Array(128), { status: 200 });
      })
    );

    expect(await loadAudioWaveform("")).toBeNull();
    expect(await loadAudioWaveform("/api/media?path=tiny.wav")).toBeNull();
    expect(getCachedWaveform("/api/media?path=tiny.wav")).toBeNull();

    const ok1 = await loadAudioWaveform("/api/media?path=one.wav");
    expect(ok1).not.toBeNull();
    expect(mock.getCtxCount()).toBe(1);

    // Simulate browser closing AudioContext -> next decode creates a fresh one
    mock.getLastCtx()!.state = "closed";
    const ok2 = await loadAudioWaveform("/api/media?path=two.wav");
    expect(ok2).not.toBeNull();
    expect(mock.getCtxCount()).toBe(2);
  });

  it("evicts oldest entries once cache exceeds the 64-entry LRU bound", async () => {
    installMockDecodeContext({ channels: [new Float32Array(200).fill(0.25)], duration: 0.1 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(128), { status: 200 })));

    for (let i = 0; i < 70; i++) {
      const wf = await loadAudioWaveform(`/api/media?path=track_${i}.mp3`);
      expect(wf).not.toBeNull();
    }
    expect(getCachedWaveform("/api/media?path=track_0.mp3")).toBeUndefined();
    expect(getCachedWaveform("/api/media?path=track_69.mp3")).toBeDefined();
  });
});
