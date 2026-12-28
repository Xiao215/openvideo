import type {
  AudioClip,
  MediaAsset,
  OpenAiConfig,
  OverlayClip,
  Project,
  ResourceCandidate,
  Timeline,
  VideoClip,
} from "@video-editor/shared";

export function makeAsset(
  overrides: Omit<Partial<MediaAsset>, "signals"> & {
    id: string;
    signals?: Partial<MediaAsset["signals"]>;
  }
): MediaAsset {
  const kind = overrides.kind ?? "video";
  const ext =
    kind === "photo" ? "jpg" : kind === "audio" ? "mp3" : kind === "data" ? "csv" : "mp4";
  const defaultSignals: MediaAsset["signals"] = {
    sharpness: 80,
    brightness: 0.52,
    contrast: 0.55,
    saturation: 0.5,
    quality_score: 85,
    orientation: "landscape",
    scene_group: 1,
    culled: false,
    dominant_hex: "#334455",
    beats: [],
    bpm: null,
    energy_curve: [],
    speech_segments: [],
    tags: [],
  };
  return {
    path: `/proj/media/${overrides.id}.${ext}`,
    filename: `${overrides.id}.${ext}`,
    kind,
    width: kind === "audio" || kind === "data" ? 0 : 1920,
    height: kind === "audio" || kind === "data" ? 0 : 1080,
    duration_sec: kind === "photo" || kind === "data" ? 0 : 12,
    fps: kind === "video" ? 30 : 0,
    has_audio: kind === "video" || kind === "audio",
    proxy_path: kind === "data" ? "" : `/proj/proxies/${overrides.id}.${ext}`,
    thumb_path: kind === "audio" || kind === "data" ? "" : `/proj/thumbs/${overrides.id}.jpg`,
    ...overrides,
    signals: {
      ...defaultSignals,
      ...(overrides.signals ?? {}),
    },
  };
}

export function makeVideoClip(
  overrides: Partial<VideoClip> & { id: string; asset_id: string }
): VideoClip {
  return {
    track: 1,
    timeline_start: 0,
    duration: 4,
    source_in: 0,
    motion: {
      start_scale: 1,
      end_scale: 1.06,
      start_x: 0.5,
      start_y: 0.5,
      end_x: 0.5,
      end_y: 0.5,
      easing: "ease_in_out",
    },
    transition_in: "cut",
    transition_sec: 0,
    color: { brightness: 0, contrast: 1, saturation: 1 },
    speed: 1,
    volume: 1,
    label: overrides.id,
    alternatives: [],
    ...overrides,
  };
}

export function makeAudioClip(
  overrides: Partial<AudioClip> & { id: string; asset_id: string }
): AudioClip {
  return {
    track: 2,
    timeline_start: 0,
    duration: 12,
    source_in: 0,
    volume: 0.85,
    fade_in: 0.5,
    fade_out: 1.0,
    duck_under_speech: true,
    ...overrides,
  };
}

export function makeOverlay(overrides: Partial<OverlayClip> & { id: string }): OverlayClip {
  return {
    kind: "title",
    timeline_start: 0,
    duration: 3,
    text: "Headline",
    subtext: null,
    x: 0.5,
    y: 0.5,
    font_size: 48,
    color: "#FFFFFF",
    bg_color: "rgba(10,12,18,0.58)",
    animation: "fade",
    ...overrides,
  };
}

export function makeTimeline(overrides: Partial<Timeline> = {}): Timeline {
  return {
    id: "tl-main",
    name: "main",
    width: 1920,
    height: 1080,
    fps: 30,
    video_clips: [],
    audio_clips: [],
    overlays: [],
    markers: [],
    color_look: "natural",
    letterbox: false,
    vignette: false,
    film_grain: 0,
    chapter_bar: false,
    sound_fx: false,
    voice_enhance: false,
    ...overrides,
  };
}

export function makeProject(overrides: Partial<Project> = {}): Project {
  const main = overrides.branches?.main ?? makeTimeline();
  return {
    version: 1,
    name: "Desktop Test Project",
    root_dir: "/tmp/desktop-root",
    project_dir: "/tmp/desktop-test.vproj",
    assets: [],
    active_branch: "main",
    branches: { main },
    story_plan: null,
    pending_diff: null,
    duel_cards: [],
    lint_report: null,
    ...overrides,
  };
}

export function makeResourceCandidate(
  overrides: Partial<ResourceCandidate> & { id: string }
): ResourceCandidate {
  return {
    kind: "video",
    title: `Candidate ${overrides.id}`,
    source: "pexels",
    license: "Pexels License",
    downloadUrl: `https://cdn.example.com/${overrides.id}.mp4`,
    thumbnailUrl: `https://cdn.example.com/${overrides.id}.jpg`,
    ...overrides,
  };
}

export const TEST_AI_CONFIG: OpenAiConfig = {
  baseUrl: "https://api.example.com/v1",
  apiKey: "test-key",
  model: "gpt-4.1-mini",
};
