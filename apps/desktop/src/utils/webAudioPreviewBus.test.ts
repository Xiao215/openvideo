import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldRouteThroughWebAudio, WebAudioPreviewBus } from "./webAudioPreviewBus";

interface MockContextHandles {
  instances: MockAudioContext[];
}

class MockAudioContext {
  state: string;
  currentTime = 1.5;
  destination = { kind: "destination" };
  onstatechange: (() => void) | null = null;
  voiceGain = { kind: "gain", connect: vi.fn() };
  musicGain = { kind: "gain", connect: vi.fn() };
  private gainCalls = 0;
  filters: Array<{
    type: string;
    frequency: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
    Q: { value: number };
    gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
    connect: ReturnType<typeof vi.fn>;
  }> = [];
  compressors: Array<{
    threshold: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
    knee: { value: number };
    ratio: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
    attack: { value: number };
    release: { value: number };
    connect: ReturnType<typeof vi.fn>;
  }> = [];
  analyserData: number[] = [];
  sources: Array<{ el: HTMLMediaElement; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
  resume = vi.fn(async () => {
    this.state = "running";
    this.onstatechange?.();
  });
  createMediaElementSource = vi.fn((el: HTMLMediaElement) => {
    const node = { el, connect: vi.fn(), disconnect: vi.fn() };
    this.sources.push(node);
    return node;
  });

  constructor(initialState = "suspended") {
    this.state = initialState;
  }

  createGain() {
    this.gainCalls += 1;
    return this.gainCalls === 1 ? this.voiceGain : this.musicGain;
  }

  createBiquadFilter() {
    const node = {
      type: "highpass",
      frequency: { value: 0, setTargetAtTime: vi.fn() },
      Q: { value: 0 },
      gain: { value: 0, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
    };
    this.filters.push(node);
    return node;
  }

  createDynamicsCompressor() {
    const node = {
      threshold: { value: 0, setTargetAtTime: vi.fn() },
      knee: { value: 0 },
      ratio: { value: 1, setTargetAtTime: vi.fn() },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
    };
    this.compressors.push(node);
    return node;
  }

  createAnalyser() {
    return {
      fftSize: 1024,
      smoothingTimeConstant: 0.25,
      connect: vi.fn(),
      getFloatTimeDomainData: (buf: Float32Array) => {
        buf.fill(0);
        for (let i = 0; i < Math.min(buf.length, this.analyserData.length); i++) {
          buf[i] = this.analyserData[i]!;
        }
      },
    };
  }
}

function installMockAudioWindow(initialState = "suspended"): MockContextHandles {
  const handles: MockContextHandles = { instances: [] };
  class TrackedMockAudioContext extends MockAudioContext {
    constructor() {
      super(initialState);
      handles.instances.push(this);
    }
  }
  (globalThis as Record<string, unknown>).window = {
    AudioContext: TrackedMockAudioContext,
    location: { href: "http://localhost:1425/" },
  };
  return handles;
}

describe("WebAudioPreviewBus protocol safety, routing, DSP params, and peak metering", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).window;
  });

  it("bypasses Web Audio hijacking for empty src and Tauri custom protocols while allowing HTTP/HTTPS/blob", () => {
    // Empty/unset src must NOT be eagerly hijacked before asset:// is assigned
    expect(shouldRouteThroughWebAudio("")).toBe(false);
    expect(shouldRouteThroughWebAudio("   ")).toBe(false);
    expect(shouldRouteThroughWebAudio(null)).toBe(false);
    expect(shouldRouteThroughWebAudio(undefined)).toBe(false);

    expect(shouldRouteThroughWebAudio("asset://localhost/%2FUsers%2Fdemo%2Ftrack.mp3")).toBe(false);
    expect(shouldRouteThroughWebAudio("http://asset.localhost/C%3A%5Caudio.wav")).toBe(false);
    expect(shouldRouteThroughWebAudio("https://asset.localhost/Users/demo/bgm.mp3")).toBe(false);
    expect(shouldRouteThroughWebAudio("tauri://localhost/audio.mp3")).toBe(false);
    expect(shouldRouteThroughWebAudio("file:///Users/demo/bgm.mp3")).toBe(false);

    expect(shouldRouteThroughWebAudio("/api/media?path=%2Ftmp%2Fbgm.mp3")).toBe(true);
    expect(shouldRouteThroughWebAudio("http://127.0.0.1:4242/api/media?path=test.mp3")).toBe(true);
    expect(shouldRouteThroughWebAudio("https://cdn.example.com/music.mp3")).toBe(true);
    expect(shouldRouteThroughWebAudio("blob:http://localhost:1425/abc-123")).toBe(true);
  });

  it("queues elements while suspended, skips asset:// and disconnected elements, and flushes on unlock/interrupted resume", async () => {
    const handles = installMockAudioWindow("suspended");
    const bus = new WebAudioPreviewBus();

    const elVoice = { isConnected: true, src: "/api/media?path=vo.wav" } as unknown as HTMLMediaElement;
    const elMusic = { isConnected: true, src: "/api/media?path=bgm.mp3" } as unknown as HTMLMediaElement;
    const elAsset = {
      isConnected: true,
      src: "asset://localhost/%2FUsers%2Fdemo%2Fbgm.mp3",
    } as unknown as HTMLMediaElement;
    const elDetached = { isConnected: false, src: "/api/media?path=gone.mp3" } as unknown as HTMLMediaElement;

    bus.attachElement(elVoice, "voice");
    bus.attachElement(elMusic, "music");
    bus.attachElement(elAsset, "music");
    bus.attachElement(elDetached, "sfx");

    const ctx = handles.instances[0]!;
    expect(bus.isRunning()).toBe(false);
    expect(ctx.createMediaElementSource).not.toHaveBeenCalled();

    // Detach elMusic before unlock -> pruned cleanly and never bound
    (elMusic as unknown as { isConnected: boolean }).isConnected = false;

    // Simulate WebKit "interrupted" state before user play gesture
    ctx.state = "interrupted";
    bus.unlock();
    await Promise.resolve();

    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(bus.isRunning()).toBe(true);
    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(ctx.sources[0]!.el).toBe(elVoice);
    expect(ctx.sources[0]!.connect).toHaveBeenCalledWith(ctx.voiceGain);

    // Duplicate attach is a no-op
    bus.attachElement(elVoice, "voice");
    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);

    // Detach disconnects source cleanly
    bus.detachElement(elVoice);
    expect(ctx.sources[0]!.disconnect).toHaveBeenCalledTimes(1);
  });

  it("routes voice vs music/sfx to distinct buses, updates DSP params, and clamps live peak [0..1]", () => {
    const handles = installMockAudioWindow("running");
    const bus = new WebAudioPreviewBus();

    const voiceEl = { isConnected: true, src: "/api/media?path=vo.wav" } as unknown as HTMLMediaElement;
    const sfxEl = { isConnected: true, src: "/api/media?path=whoosh.wav" } as unknown as HTMLMediaElement;

    bus.attachElement(voiceEl, "voice");
    bus.attachElement(sfxEl, "sfx");

    const ctx = handles.instances[0]!;
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[0]!.connect).toHaveBeenCalledWith(ctx.voiceGain);
    expect(ctx.sources[1]!.connect).toHaveBeenCalledWith(ctx.musicGain);

    // Toggle voice enhance and master limiter -> updates AudioParam targets
    bus.setVoiceEnhance(true);
    expect(ctx.filters[0]!.frequency.setTargetAtTime).toHaveBeenLastCalledWith(85, 1.5, 0.02);
    expect(ctx.filters[1]!.gain.setTargetAtTime).toHaveBeenLastCalledWith(3.2, 1.5, 0.02);
    expect(ctx.compressors[0]!.ratio.setTargetAtTime).toHaveBeenLastCalledWith(3.0, 1.5, 0.02);

    bus.setMasterLimiter(false);
    expect(ctx.compressors[1]!.ratio.setTargetAtTime).toHaveBeenLastCalledWith(1, 1.5, 0.02);

    // Peak metering handles negative samples and clamps > 1.0 cleanly
    ctx.analyserData = [0.1, -0.62, 0.35];
    expect(bus.readLivePeakLinear()).toBeCloseTo(0.62, 4);

    ctx.analyserData = [-1.8, 0.2];
    expect(bus.readLivePeakLinear()).toBe(1);
  });

  it("degrades safely without throwing when AudioContext is missing or createMediaElementSource fails", () => {
    // Missing window / AudioContext
    const busNoWindow = new WebAudioPreviewBus();
    busNoWindow.unlock();
    expect(busNoWindow.isRunning()).toBe(false);
    expect(busNoWindow.readLivePeakLinear()).toBe(0);

    // Throwing createMediaElementSource does not crash attach
    const handles = installMockAudioWindow("running");
    const bus = new WebAudioPreviewBus();
    const el = { isConnected: true, src: "/api/media?path=test.mp3" } as unknown as HTMLMediaElement;
    bus.unlock();
    handles.instances[0]!.createMediaElementSource.mockImplementationOnce(() => {
      throw new Error("InvalidStateError");
    });
    expect(() => bus.attachElement(el, "music")).not.toThrow();
  });
});
