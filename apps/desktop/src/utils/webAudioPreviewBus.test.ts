import { afterEach, describe, expect, it, vi } from "vitest";
import { webAudioPreviewBus } from "./webAudioPreviewBus";

describe("webAudioPreviewBus pending pruning", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).window;
  });

  it("prunes disconnected elements from pending when AudioContext is suspended", () => {
    const createMediaElementSource = vi.fn(() => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    class MockAudioContext {
      state: AudioContextState = "suspended";
      currentTime = 0;
      destination = {};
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
      resume = vi.fn(async () => {});
    }
    (globalThis as Record<string, unknown>).window = {
      AudioContext: MockAudioContext,
    };

    const el1 = { isConnected: true } as unknown as HTMLMediaElement;
    const el2 = { isConnected: true } as unknown as HTMLMediaElement;
    const disconnectedEl = { isConnected: false } as unknown as HTMLMediaElement;

    webAudioPreviewBus.attachElement(el1, "music");
    webAudioPreviewBus.attachElement(disconnectedEl, "voice");
    const pendingMap = (webAudioPreviewBus as unknown as { pending: Map<HTMLMediaElement, string> })
      .pending;
    expect(pendingMap.has(el1)).toBe(true);
    expect(pendingMap.has(disconnectedEl)).toBe(false);

    // Simulate el1 detaching from DOM before another element attaches
    (el1 as unknown as { isConnected: boolean }).isConnected = false;
    webAudioPreviewBus.attachElement(el2, "sfx");
    expect(pendingMap.has(el1)).toBe(false);
    expect(pendingMap.has(el2)).toBe(true);

    webAudioPreviewBus.detachElement(el2);
    expect(pendingMap.has(el2)).toBe(false);
  });
});
