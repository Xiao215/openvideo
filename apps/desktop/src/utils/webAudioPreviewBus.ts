/**
 * Real-time Web Audio API preview mastering & Voice Enhance bus for PreviewCanvas.
 *
 * Brings live preview audio into parity with Rust FFmpeg export:
 *  - A1 Voiceover channel: live high-pass (85 Hz) + presence EQ (+3.2 dB @ 3 kHz)
 *    + gentle leveling compression when `timeline.voice_enhance` is enabled.
 *  - Master bus: broadcast soft-limiter (-1.5 dB ceiling) + live time-domain
 *    `AnalyserNode` peak metering (true real-time dBFS readout).
 *
 * WebKit / Safari / Tauri safety:
 *  - Never binds `createMediaElementSource(el)` while `AudioContext.state !== "running"`
 *    (queues elements and attaches only after `ctx.resume()` succeeds), so a suspended
 *    context can NEVER silently mute native `<audio>` playback on keyboard-triggered play.
 */

export type AudioBusRole = "voice" | "music" | "sfx";

/**
 * Determine whether an `<audio>` element's media URL can be safely routed through
 * `AudioContext.createMediaElementSource()`.
 *
 * In Tauri desktop webviews (WKWebView on macOS, WebKitGTK on Linux, WebView2 on Windows),
 * local files are served via Tauri's custom asset protocol (`asset://localhost/...` or
 * `http(s)://asset.localhost/...`). Routing custom-protocol media through
 * `createMediaElementSource()` permanently disconnects native audio output and can
 * silently output all-zero silence on WebKit (`WKURLSchemeHandler` / `AudioSourceProviderAVFObjC`).
 * Returning `false` keeps native `<audio>` playback intact with guaranteed sound.
 */
export function shouldRouteThroughWebAudio(src: string | null | undefined): boolean {
  const raw = (src ?? "").trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (
    lower.startsWith("asset:") ||
    lower.startsWith("tauri:") ||
    lower.startsWith("file:")
  ) {
    return false;
  }
  try {
    const base =
      typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "http://localhost/";
    const parsed = new URL(raw, base);
    const proto = parsed.protocol.toLowerCase();
    if (proto !== "http:" && proto !== "https:" && proto !== "blob:") {
      return false;
    }
    if (parsed.hostname.toLowerCase() === "asset.localhost") {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

function readElementMediaSrc(el: HTMLMediaElement): string {
  return (
    el.currentSrc ||
    el.src ||
    (typeof el.getAttribute === "function" ? el.getAttribute("src") || "" : "")
  );
}

interface AttachedMediaNode {
  source: MediaElementAudioSourceNode;
  role: AudioBusRole;
}

export class WebAudioPreviewBus {
  private ctx: AudioContext | null = null;
  private voiceHp: BiquadFilterNode | null = null;
  private voicePresence: BiquadFilterNode | null = null;
  private voiceComp: DynamicsCompressorNode | null = null;
  private voiceInput: GainNode | null = null;
  private musicInput: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserBuf: Float32Array<ArrayBuffer> | null = null;
  private attached = new WeakMap<HTMLMediaElement, AttachedMediaNode>();
  private pending = new Map<HTMLMediaElement, AudioBusRole>();
  private voiceEnhanceEnabled = false;
  private limiterEnabled = true;

  private ensureGraph(): boolean {
    if (this.ctx) return true;
    if (typeof window === "undefined") return false;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      const ctx = new AudioCtx();

      const voiceInput = ctx.createGain();
      const voiceHp = ctx.createBiquadFilter();
      voiceHp.type = "highpass";
      voiceHp.frequency.value = 85;
      voiceHp.Q.value = 0.707;

      const voicePresence = ctx.createBiquadFilter();
      voicePresence.type = "peaking";
      voicePresence.frequency.value = 3000;
      voicePresence.Q.value = 1.2;
      voicePresence.gain.value = 0;

      const voiceComp = ctx.createDynamicsCompressor();
      voiceComp.threshold.value = -18;
      voiceComp.knee.value = 12;
      voiceComp.ratio.value = 1;
      voiceComp.attack.value = 0.008;
      voiceComp.release.value = 0.14;

      const musicInput = ctx.createGain();

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 3;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;

      voiceInput.connect(voiceHp);
      voiceHp.connect(voicePresence);
      voicePresence.connect(voiceComp);
      voiceComp.connect(limiter);

      musicInput.connect(limiter);
      limiter.connect(analyser);
      analyser.connect(ctx.destination);

      ctx.onstatechange = () => {
        if (ctx.state === "running") {
          this.flushPending();
        }
      };

      this.ctx = ctx;
      this.voiceInput = voiceInput;
      this.voiceHp = voiceHp;
      this.voicePresence = voicePresence;
      this.voiceComp = voiceComp;
      this.musicInput = musicInput;
      this.limiter = limiter;
      this.analyser = analyser;
      this.analyserBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.applyProcessingParams();
      return true;
    } catch {
      return false;
    }
  }

  private applyProcessingParams() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.voiceHp && this.voicePresence && this.voiceComp) {
      if (this.voiceEnhanceEnabled) {
        this.voiceHp.frequency.setTargetAtTime(85, now, 0.02);
        this.voicePresence.gain.setTargetAtTime(3.2, now, 0.02);
        this.voiceComp.threshold.setTargetAtTime(-18, now, 0.02);
        this.voiceComp.ratio.setTargetAtTime(3.0, now, 0.02);
      } else {
        this.voiceHp.frequency.setTargetAtTime(10, now, 0.02);
        this.voicePresence.gain.setTargetAtTime(0, now, 0.02);
        this.voiceComp.threshold.setTargetAtTime(0, now, 0.02);
        this.voiceComp.ratio.setTargetAtTime(1.0, now, 0.02);
      }
    }
    if (this.limiter) {
      if (this.limiterEnabled) {
        this.limiter.threshold.setTargetAtTime(-1.5, now, 0.02);
        this.limiter.ratio.setTargetAtTime(12, now, 0.02);
      } else {
        this.limiter.threshold.setTargetAtTime(0, now, 0.02);
        this.limiter.ratio.setTargetAtTime(1, now, 0.02);
      }
    }
  }

  private pruneDisconnectedPending(): void {
    for (const el of this.pending.keys()) {
      if (!el.isConnected) {
        this.pending.delete(el);
      }
    }
  }

  private flushPending(): void {
    this.pruneDisconnectedPending();
    if (!this.ctx || this.ctx.state !== "running" || !this.voiceInput || !this.musicInput) return;
    for (const [el, role] of this.pending.entries()) {
      this.pending.delete(el);
      if (this.attached.has(el) || !el.isConnected) continue;
      if (!shouldRouteThroughWebAudio(readElementMediaSrc(el))) continue;
      try {
        const source = this.ctx.createMediaElementSource(el);
        source.connect(role === "voice" ? this.voiceInput : this.musicInput);
        this.attached.set(el, { source, role });
      } catch {
        // Native playback continues safely if element cannot be bound
      }
    }
  }

  /** Unlock AudioContext synchronously inside a user gesture (click or keydown). */
  unlock(): void {
    this.pruneDisconnectedPending();
    if (!this.ensureGraph() || !this.ctx) return;
    const state = this.ctx.state as string;
    if (state === "running") {
      this.flushPending();
      return;
    }
    if (state === "suspended" || state === "interrupted") {
      void this.ctx
        .resume()
        .then(() => {
          this.flushPending();
        })
        .catch(() => {});
    }
  }

  /** Attach an `<audio>` element once `AudioContext` is confirmed running. */
  attachElement(el: HTMLMediaElement | null, role: AudioBusRole): void {
    this.pruneDisconnectedPending();
    if (!el || !el.isConnected) return;
    if (this.attached.has(el)) return;
    if (!shouldRouteThroughWebAudio(readElementMediaSrc(el))) return;
    if (!this.ensureGraph() || !this.ctx || !this.voiceInput || !this.musicInput) return;
    if (this.ctx.state !== "running") {
      this.pending.set(el, role);
      return;
    }
    try {
      const source = this.ctx.createMediaElementSource(el);
      source.connect(role === "voice" ? this.voiceInput : this.musicInput);
      this.attached.set(el, { source, role });
    } catch {
      // Browser may reject if element already bound or unsupported; native playback still works
    }
  }

  /** Disconnect and release Web Audio routing when an `<audio>` element unmounts. */
  detachElement(el: HTMLMediaElement | null | undefined): void {
    this.pruneDisconnectedPending();
    if (!el) return;
    this.pending.delete(el);
    const entry = this.attached.get(el);
    if (entry) {
      try {
        entry.source.disconnect();
      } catch {
        // ignore disconnect errors on already-GC'd nodes
      }
      this.attached.delete(el);
    }
  }

  setVoiceEnhance(enabled: boolean): void {
    if (this.voiceEnhanceEnabled === enabled) return;
    this.voiceEnhanceEnabled = enabled;
    this.applyProcessingParams();
  }

  setMasterLimiter(enabled: boolean): void {
    if (this.limiterEnabled === enabled) return;
    this.limiterEnabled = enabled;
    this.applyProcessingParams();
  }

  isRunning(): boolean {
    return Boolean(this.ctx && this.ctx.state === "running");
  }

  /** Read true instantaneous sample peak [0..1] from the live Web Audio master bus. */
  readLivePeakLinear(): number {
    if (!this.analyser || !this.analyserBuf || !this.isRunning()) return 0;
    this.analyser.getFloatTimeDomainData(this.analyserBuf);
    let peak = 0;
    for (let i = 0; i < this.analyserBuf.length; i++) {
      const abs = Math.abs(this.analyserBuf[i]!);
      if (abs > peak) peak = abs;
    }
    return Math.min(1, peak);
  }
}

export const webAudioPreviewBus = new WebAudioPreviewBus();
