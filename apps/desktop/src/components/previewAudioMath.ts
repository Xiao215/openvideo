import {
  assetById,
  evaluateKeyframeTrack,
  type AudioClip,
  type MediaAsset,
  type Timeline,
} from "@video-editor/shared";

/**
 * Compute real-time preview gain for an audio clip at timeline time `t`,
 * applying fade-in / fade-out ramps, optional volume keyframes, master volume,
 * and smooth speech ducking factor — matching Rust FFmpeg export math.
 */
export function computeClipEnvelopeGain(
  clip: AudioClip,
  t: number,
  masterVol: number,
  duckFactor = 1.0
): number {
  const rel = t - clip.timeline_start;
  if (rel < 0 || rel > clip.duration) return 0;
  let env = 1;
  if (clip.fade_in > 0.02 && rel < clip.fade_in) {
    env *= Math.max(0, rel / clip.fade_in);
  }
  const rem = clip.duration - rel;
  if (clip.fade_out > 0.02 && rem < clip.fade_out) {
    env *= Math.max(0, rem / clip.fade_out);
  }
  const baseGain = evaluateKeyframeTrack(clip.volume_keyframes, rel, clip.volume);
  const safeMaster = Number.isFinite(masterVol) ? Math.max(0, masterVol) : 1;
  const safeDuck = Number.isFinite(duckFactor) ? Math.max(0, duckFactor) : 1;
  return Math.min(1, Math.max(0, baseGain * safeMaster * safeDuck * env));
}

export interface SpeechDuckingParams {
  primaryAudio: AudioClip | null;
  t: number;
  timeline: Timeline | null;
  assets: MediaAsset[];
  voiceAudio: AudioClip | null;
  voiceAudioAsset: MediaAsset | null | undefined;
  isA1Muted: boolean;
  isV1Muted: boolean;
  duckMultiplier: number;
  rampSec?: number;
}

/**
 * Smooth deterministic cosine-eased speech ducking ramp (default 0.32s attack/release)
 * triggered by active A1 voiceover or unmuted V1 video clips with embedded audio.
 */
export function computeSpeechDuckFactor(params: SpeechDuckingParams): number {
  const {
    primaryAudio,
    t,
    timeline,
    assets,
    voiceAudio,
    voiceAudioAsset,
    isA1Muted,
    isV1Muted,
    duckMultiplier,
    rampSec = 0.32,
  } = params;

  if (!primaryAudio || !primaryAudio.duck_under_speech) return 1.0;
  const ramp = Math.max(0.01, rampSec);
  let duckDepth = 0;

  // 1. Voiceover track A1
  if (!isA1Muted && voiceAudio && voiceAudioAsset) {
    const s = voiceAudio.timeline_start;
    const e = s + voiceAudio.duration;
    if (t >= s - ramp && t <= e + ramp) {
      const up = t < s ? Math.max(0, 1 - (s - t) / ramp) : 1;
      const down = t > e ? Math.max(0, 1 - (t - e) / ramp) : 1;
      duckDepth = Math.max(duckDepth, Math.min(up, down));
    }
  }

  // 2. Spoken V1 video clips with unmuted embedded audio
  if (!isV1Muted && timeline) {
    for (const vc of timeline.video_clips) {
      if (vc.track !== 1 || vc.volume <= 0.05) continue;
      const va = assetById(assets, vc.asset_id);
      if (!va || va.kind !== "video" || !va.has_audio) continue;
      const s = vc.timeline_start;
      const e = s + vc.duration;
      if (t >= s - ramp && t <= e + ramp) {
        const up = t < s ? Math.max(0, 1 - (s - t) / ramp) : 1;
        const down = t > e ? Math.max(0, 1 - (t - e) / ramp) : 1;
        duckDepth = Math.max(duckDepth, Math.min(up, down));
      }
    }
  }

  if (duckDepth <= 0.001) return 1.0;
  const smooth = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, duckDepth));
  return 1.0 - (1.0 - duckMultiplier) * smooth;
}
