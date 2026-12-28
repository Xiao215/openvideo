import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldRouteThroughWebAudio, webAudioPreviewBus } from "./webAudioPreviewBus";

describe("webAudioPreviewBus pending pruning and Tauri safety", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).window;
    // Reset singleton AudioContext between tests
    (webAudioPreviewBus as unknown as { ctx: AudioContext | null }).ctx = null;
    (webAudioPreviewBus as unknown as { pending: Map<HTMLMediaElement, string> }).pending.clear();
  });

  it("bypasses Web Audio hijacking for Tauri asset/custom protocols while allowing HTTP/HTTPS/blob URLs", () => {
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

  it("prunes disconnected elements, skips asset:// elements, and resumes interrupted AudioContext", () => {
    const createMediaElementSource = vi.fn(() => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    const resumeSpy = vi.fn(async () => {});
    class MockAudioContext {
      state: string = "suspended";
      currentTime = 0;
      destination = {};
      onstatechange: (() => void) | null = null;
      createGain = () => ({ connect: vi.fn() });
      createBiquadFilter = () => ({
        type: "highpass",
        frequency: { value: 0, setTargetAtTime: vi.fn() },
        Q: { value: 0 },
        gain: { value: 0, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
      });
      createDynamicsCompressor = () => ({
        threshold: { value: 0, setTargetAtTime: vi.fn() },
        knee: { value: 0 },
        ratio: { value: 1, setTargetAtTime: vi.fn() },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn(),
      });
      createAnalyser = () => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.25,
        connect: vi.fn(),
        getFloatTimeDomainData: vi.fn(),
      });
      createMediaElementSource = createMediaElementSource;
      resume = resumeSpy;
    }
    (globalThis as Record<string, unknown>).window = {
      AudioContext: MockAudioContext,
      location: { href: "http://localhost:1425/" },
    };

    const el1 = { isConnected: true, src: "/api/media?path=a.mp3" } as unknown as HTMLMediaElement;
    const el2 = { isConnected: true, src: "/api/media?path=b.mp3" } as unknown as HTMLMediaElement;
    const assetEl = {
      isConnected: true,
      src: "asset://localhost/%2FUsers%2Fdemo%2Fbgm.mp3",
    } as unknown as HTMLMediaElement;
    const disconnectedEl = { isConnected: false, src: "/api/media?path=c.mp3" } as unknown as HTMLMediaElement;

    webAudioPreviewBus.attachElement(el1, "music");
    webAudioPreviewBus.attachElement(assetEl, "music");
    webAudioPreviewBus.attachElement(disconnectedEl, "voice");
    const pendingMap = (webAudioPreviewBus as unknown as { pending: Map<HTMLMediaElement, string> })
      .pending;
    expect(pendingMap.has(el1)).toBe(true);
    expect(pendingMap.has(assetEl)).toBe(false);
    expect(pendingMap.has(disconnectedEl)).toBe(false);

    // Simulate el1 detaching from DOM before another element attaches
    (el1 as unknown as { isConnected: boolean }).isConnected = false;
    webAudioPreviewBus.attachElement(el2, "sfx");
    expect(pendingMap.has(el1)).toBe(false);
    expect(pendingMap.has(el2)).toBe(true);

    // Simulate WebKit "interrupted" AudioContext state and confirm unlock() resumes it
    const ctxRef = (webAudioPreviewBus as unknown as { ctx: { state: string } }).ctx;
    ctxRef.state = "interrupted";
    webAudioPreviewBus.unlock();
    expect(resumeSpy).toHaveBeenCalledTimes(1);

    webAudioPreviewBus.detachElement(el2);
    expect(pendingMap.has(el2)).toBe(false);
    expect(createMediaElementSource).not.toHaveBeenCalled();
  });
});
