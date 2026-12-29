export type MediaKind = "video" | "photo" | "audio" | "data" | "scene_3d";
export type Orientation = "landscape" | "portrait" | "square";
export type EasingKind =
  | "linear"
  | "ease_in_out"
  | "ease_out"
  | "ease_in"
  | "expo_out"
  | "back_out"
  | "hold";
export type TransitionKind =
  | "cut"
  | "crossfade"
  | "dip_black"
  | "slide_left"
  | "slide_right"
  | "slide_up"
  | "slide_down"
  | "wipe_right"
  | "zoom_in"
  | "flash_white"
  | "circle_open"
  | "radial"
  | "pixelize"
  | "blur_dissolve"
  | "whip_pan";
export type ClipLayout =
  | "full"
  | "pip"
  | "split_left"
  | "split_right"
  | "split_top"
  | "split_bottom";
export type OverlayAnimation = "fade" | "slide_up" | "pop" | "typewriter";
export type ColorLook =
  | "natural"
  | "warm_golden"
  | "cool_cinema"
  | "teal_orange"
  | "noir_bw";
export type LutPreset =
  | "none"
  | "kodak_2383"
  | "fuji_eternal"
  | "cine_teal"
  | "muted_doc"
  | "pastel_film"
  | "high_contrast_bw";
export type BlendMode = "normal" | "screen" | "multiply" | "overlay" | "lighten";
export type MaskShape = "none" | "rounded_rect" | "circle" | "split_feather";
export type SpeedRampPreset =
  | "none"
  | "hero_slowmo"
  | "beat_drop"
  | "fast_in"
  | "fast_out"
  | "custom";
export type MotionTemplateId =
  | "chapter_card"
  | "diagonal_split"
  | "comparison_bars"
  | "process_flow"
  | "map_route"
  | "bento_grid"
  | "browser_window"
  | "terminal_card"
  | "photo_stack"
  | "kinetic_title"
  | "svg_draw_on";

export interface SpeedRampSpec {
  preset?: SpeedRampPreset;
  /** Control points mapping clip-local time_sec -> instantaneous speed multiplier (0.25..4.0) */
  points: KeyframePoint[];
}
export type OverlayKind =
  | "title"
  | "subtitle"
  | "lower_third"
  | "callout"
  | "spotlight"
  | "stat_counter"
  | "kinetic_intro"
  | "stinger_wipe"
  | "chapter_bumper"
  | "route_progress"
  | "viewfinder"
  | "custom_canvas"
  | "privacy_blur";
export type PrivacyBlurStyle = "pixelate" | "gaussian" | "solid";
export interface PrivacyTrackPoint {
  time_sec: number;
  x: number;
  y: number;
  box_width?: number | null;
  box_height?: number | null;
}
export type DiffHunkStatus = "pending" | "accepted" | "rejected";
export type DiffHunkKind =
  | "add_clip"
  | "remove_clip"
  | "modify_clip"
  | "add_overlay"
  | "remove_overlay"
  | "modify_audio"
  | "remove_audio"
  | "modify_style";
export type LintSeverity = "error" | "warning" | "info";
export type AutonomyMode = "autopilot" | "copilot" | "manual";
export type SkillId =
  | "travel_montage"
  | "editorial_explainer"
  | "product_launch"
  | "talking_head"
  | "screen_demo"
  | "custom";

export interface TimeRange {
  start: number;
  end: number;
}

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
  filler?: boolean;
}

export interface FocalPoint {
  /** Normalized 0..1 horizontal subject center (0.5 = centered) */
  x: number;
  /** Normalized 0..1 vertical subject center (0.38 = upper-third portrait) */
  y: number;
}

export type CaptionStyle = "clean" | "pop" | "cinema" | "bilingual";

export interface HighlightCandidate {
  id: string;
  title: string;
  reason: string;
  score: number;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  hook_text?: string;
}

export interface TimelineTranscriptWord {
  id: string;
  word: string;
  timeline_start: number;
  timeline_end: number;
  source_start: number;
  source_end: number;
  clip_id?: string;
  asset_id: string;
  track: "v1" | "a1" | "overlay";
  filler: boolean;
}

export interface TimelineTranscriptSegment {
  id: string;
  clip_id?: string;
  asset_id: string;
  track: "v1" | "a1" | "overlay";
  label: string;
  timeline_start: number;
  timeline_end: number;
  text: string;
  words: TimelineTranscriptWord[];
}

export type UsabilityVerdict = "hero" | "usable" | "marginal" | "reject";
export type EditorialRole =
  | "establishing"
  | "a_roll"
  | "action"
  | "detail"
  | "screen"
  | "cutaway"
  | "title_plate"
  | "junk";
export type ShotScale = "wide" | "medium" | "close_up" | "aerial" | "screen" | "mixed";
export type CameraMotion = "static" | "smooth" | "handheld" | "shaky" | "mixed";
export type AudioClass = "speech" | "music" | "ambient" | "silent";

export interface RecommendedSubclip {
  start: number;
  end: number;
  score: number;
  label: string;
  reason?: string | null;
}

export interface AssetSignals {
  sharpness: number;
  brightness: number;
  contrast: number;
  saturation: number;
  quality_score: number;
  orientation: Orientation;
  scene_group: number;
  culled: boolean;
  cull_reason?: string | null;
  dominant_hex: string;
  /** Measured white-balance warmth (-1 cool blue .. +1 warm amber) */
  color_warmth?: number | null;
  /** Measured green-magenta tint (-1 green .. +1 magenta) */
  color_tint?: number | null;
  beats: number[];
  bpm?: number | null;
  energy_curve: number[];
  speech_segments: TimeRange[];
  transcript?: string | null;
  transcript_words?: TranscriptWord[];
  focal_point?: FocalPoint | null;
  visual_caption?: string | null;
  tags: string[];
  lighting?: "dark" | "balanced" | "bright" | null;
  safe_zone?: "top" | "bottom" | "left" | "right" | "center" | "full" | null;
  visual_indexed?: boolean;
  hook_score?: number | null;
  usability?: UsabilityVerdict | null;
  usability_reason?: string | null;
  editorial_role?: EditorialRole | null;
  shot_scale?: ShotScale | null;
  camera_motion?: CameraMotion | null;
  camera_stability?: number | null;
  audio_class?: AudioClass | null;
  bgm_has_vocals?: boolean | null;
  audio_mood?: string | null;
  take_group?: string | null;
  recommended_subclips?: RecommendedSubclip[];
}

export interface VideoKeyframe {
  time: number;
  thumb_path: string;
  caption?: string | null;
  sharpness?: number | null;
  brightness?: number | null;
  motion_delta?: number | null;
}

export interface MediaAttribution {
  source: string;
  title?: string | null;
  creator?: string | null;
  license?: string | null;
  url?: string | null;
}

export interface MediaAsset {
  id: string;
  path: string;
  filename: string;
  kind: MediaKind;
  width: number;
  height: number;
  duration_sec: number;
  fps: number;
  has_audio: boolean;
  proxy_path: string;
  thumb_path: string;
  keyframes?: VideoKeyframe[];
  captured_at?: string | null;
  data_preview?: string | null;
  scene_config?: Record<string, unknown> | null;
  attribution?: MediaAttribution | null;
  signals: AssetSignals;
}

export interface MotionSpec {
  start_scale: number;
  end_scale: number;
  start_x: number;
  start_y: number;
  end_x: number;
  end_y: number;
  easing: EasingKind;
}

export interface KeyframePoint {
  /** Local seconds from clip start (0..duration) */
  time_sec: number;
  value: number;
  easing?: EasingKind;
}

export interface ClipKeyframes {
  scale?: KeyframePoint[];
  x?: KeyframePoint[];
  y?: KeyframePoint[];
  rotation_deg?: KeyframePoint[];
  opacity?: KeyframePoint[];
  blur?: KeyframePoint[];
}

export interface ClipCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ClipMask {
  shape: MaskShape;
  /** Corner radius in pixels for rounded_rect (default 24) */
  radius?: number;
  /** Soft edge feather 0..1 */
  feather?: number;
}

export interface ChromaKeySpec {
  enabled: boolean;
  /** Hex key color (default "#00b140" green screen) */
  color_hex: string;
  /** Color match tolerance 0.01..0.6 (default 0.22) */
  similarity: number;
  /** Edge spill blend 0..0.4 (default 0.08) */
  blend: number;
}

export interface TrackState {
  muted?: boolean;
  locked?: boolean;
}

export interface ColorGrade {
  brightness: number;
  contrast: number;
  saturation: number;
  /** Warm (+1) / Cool (-1) white balance */
  temperature?: number;
  /** Magenta (+1) / Green (-1) tint */
  tint?: number;
  /** Exposure stops (-1..+1) */
  exposure?: number;
  /** Highlights lift/recovery (-1..+1) */
  highlights?: number;
  /** Shadows lift/crush (-1..+1) */
  shadows?: number;
  /** Curated built-in film LUT preset */
  lut_preset?: LutPreset;
  /** Optional local .cube 3D LUT file path */
  lut_path?: string | null;
}

export interface VideoClip {
  id: string;
  asset_id: string;
  track: number;
  timeline_start: number;
  duration: number;
  source_in: number;
  motion: MotionSpec;
  transition_in: TransitionKind;
  transition_sec: number;
  color: ColorGrade;
  speed: number;
  volume: number;
  label: string;
  alternatives: string[];
  reverse?: boolean;
  flip_h?: boolean;
  blur?: number;
  freeze_frame?: boolean;
  layout?: ClipLayout;
  camera_shake?: number;
  rgb_glitch?: number;
  light_leak?: boolean;
  zoom_punch?: boolean;
  /** Optional J-cut audio lead in seconds (0..1.0) so dialogue leads slightly into the cut */
  j_cut_sec?: number;
  /** Phase 2 compositing: clip opacity 0..1 (default 1.0) */
  opacity?: number;
  /** Phase 2 compositing: rotation in degrees (-360..360) */
  rotation_deg?: number;
  /** Phase 2 compositing: blend mode over lower tracks */
  blend_mode?: BlendMode;
  /** Phase 2 compositing: normalized edge crop (0..0.45 per edge) */
  crop?: ClipCrop;
  /** Phase 2 compositing: shape / feather mask */
  mask?: ClipMask;
  /** Phase 2 compositing: green/blue screen chroma key */
  chroma_key?: ChromaKeySpec;
  /** Phase 2 multi-point keyframes (overrides static motion/opacity/blur when present) */
  keyframes?: ClipKeyframes;
  /** Phase 2 adjustment layer: applies this clip's color/LUT/blur/FX to all lower video tracks */
  is_adjustment_layer?: boolean;
  /** Phase 3 time remapping: smooth variable speed ramp curve */
  speed_ramp?: SpeedRampSpec | null;
  /** Phase 3 1-click handheld video stabilization */
  stabilize?: boolean;
  /** Opt-in frame-blended slow-motion smoothing for clips slowed below 0.85x */
  smooth_slowmo?: boolean;
}

export interface AudioClip {
  id: string;
  asset_id: string;
  track: number;
  timeline_start: number;
  duration: number;
  source_in: number;
  volume: number;
  fade_in: number;
  fade_out: number;
  duck_under_speech: boolean;
  /** Phase 2 keyframed volume automation points (local time_sec -> volume 0..1.5) */
  volume_keyframes?: KeyframePoint[];
}

export interface OverlayClip {
  id: string;
  kind: OverlayKind;
  timeline_start: number;
  duration: number;
  text: string;
  subtext?: string | null;
  x: number;
  y: number;
  font_size: number;
  color: string;
  bg_color: string;
  animation?: OverlayAnimation;
  accent_color?: string | null;
  box_width?: number | null;
  box_height?: number | null;
  render_code?: string | null;
  /** Phase 3 typed MOGRT-style Motion Template ID (auto-compiles to render_code + editable Inspector props) */
  template_id?: MotionTemplateId | null;
  /** Phase 3 structured editable properties for template_id */
  template_props?: Record<string, unknown> | null;
  /** Privacy redaction rendering style for kind="privacy_blur" */
  privacy_style?: PrivacyBlurStyle | null;
  /** Normalized blur/pixelation intensity 0.1..1.0 (default 0.65) for kind="privacy_blur" */
  blur_strength?: number | null;
  /** Optional clip-local motion tracking keyframes for kind="privacy_blur" */
  motion_track?: PrivacyTrackPoint[];
}

export interface TimelineMarker {
  id: string;
  time: number;
  label: string;
  kind: string;
}

export interface Timeline {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  color_look?: ColorLook;
  lut_preset?: LutPreset;
  lut_path?: string | null;
  letterbox?: boolean;
  vignette?: boolean;
  film_grain?: number;
  chapter_bar?: boolean;
  sound_fx?: boolean;
  voice_enhance?: boolean;
  track_states?: Record<string, TrackState>;
  video_clips: VideoClip[];
  audio_clips: AudioClip[];
  overlays: OverlayClip[];
  markers: TimelineMarker[];
}

export interface DiffHunk {
  id: string;
  kind: DiffHunkKind;
  summary: string;
  reason: string;
  time_range: TimeRange;
  status: DiffHunkStatus;
  target_id?: string | null;
  before_clip?: VideoClip | null;
  after_clip?: VideoClip | null;
  after_overlay?: OverlayClip | null;
  after_audio?: AudioClip | null;
  after_style?: {
    width?: number;
    height?: number;
    color_look?: ColorLook;
    lut_preset?: LutPreset;
    lut_path?: string | null;
    letterbox?: boolean;
    vignette?: boolean;
    film_grain?: number;
    chapter_bar?: boolean;
    sound_fx?: boolean;
    voice_enhance?: boolean;
    track_states?: Record<string, TrackState>;
    markers?: TimelineMarker[];
  } | null;
}

export interface TimelineDiff {
  id: string;
  prompt: string;
  base_branch: string;
  hunks: DiffHunk[];
}

export interface StoryBeat {
  id: string;
  title: string;
  goal: string;
  target_duration_sec: number;
  energy: "low" | "medium" | "high" | string;
  suggested_asset_ids: string[];
}

export interface StoryPlan {
  title: string;
  logline: string;
  skill: SkillId | string;
  target_duration_sec: number;
  aspect_ratio: "16:9" | "9:16" | "1:1" | string;
  music_asset_id?: string | null;
  beats: StoryBeat[];
}

export interface DuelOption {
  asset_id: string;
  label: string;
  note: string;
}

export interface DuelCard {
  id: string;
  title: string;
  reason: string;
  clip_id: string;
  option_a: DuelOption;
  option_b: DuelOption;
  resolved?: "a" | "b" | string | null;
}

export interface LintIssue {
  code: string;
  severity: LintSeverity;
  message: string;
  time?: number | null;
  clip_id?: string | null;
  auto_fixable: boolean;
}

export interface LintReport {
  passed: boolean;
  score: number;
  issues: LintIssue[];
}

export interface Project {
  version: number;
  name: string;
  root_dir: string;
  project_dir: string;
  assets: MediaAsset[];
  branches: Record<string, Timeline>;
  active_branch: string;
  pending_diff?: TimelineDiff | null;
  story_plan?: StoryPlan | null;
  duel_cards: DuelCard[];
  lint_report?: LintReport | null;
}

export interface OpenAiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  visionModel?: string;
  visionDetail?: "low" | "high";
  timeoutMs?: number;
}

export interface SpatialPin {
  x: number;
  y: number;
  time: number;
  note?: string;
}

export interface ClarifyQuestion {
  question: string;
  options: string[];
  recommended_index?: number;
  recommended_reason?: string;
}

export interface DirectionProposal {
  title: string;
  style_summary: string;
  animations: string[];
  pacing_and_audio: string;
  execution_prompt: string;
  approved?: boolean;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "document" | "media";
  sizeBytes: number;
  dataUrl?: string;
  textContent?: string;
  assetId?: string;
}

export interface ConnectorConfig {
  id: string;
  name: string;
  kind: "gdrive" | "gmail" | "mcp";
  description: string;
  enabled: boolean;
  mcpUrl: string;
  authToken: string;
  refreshToken?: string;
  expiresAt?: number;
  accountEmail?: string;
  accountName?: string;
  accountPicture?: string;
  tools: Array<{ name: string; description: string }>;
  status: "connected" | "disconnected" | "error";
}

export interface RenderedFrameSample {
  timestamp_sec: number;
  label: string;
  data_url: string;
  /** Mean 0..255 pixel delta measured +0.55s later on pure-motion custom_canvas moments (detects frozen static holds). */
  motion_delta?: number;
}

export interface CraftSubscores {
  typography: number;
  composition: number;
  graphics_craft: number;
  motion_flow: number;
  prompt_fidelity: number;
  audio_mix?: number;
  pacing_flow?: number;
}

export interface VisualCritiqueIssue {
  severity: "critical" | "high" | "polish";
  timestamp_sec: number;
  axis: keyof CraftSubscores;
  observation: string;
  fix_directive: string;
}

export interface VisualReviewReport {
  pass: number;
  overall_score: number;
  verdict: "ship" | "refine";
  subscores: CraftSubscores;
  summary: string;
  strengths: string[];
  issues: VisualCritiqueIssue[];
  sampled_frames: RenderedFrameSample[];
}

export interface VisualReviewPassSummary {
  pass: number;
  overall_score: number;
  verdict: "ship" | "refine";
  top_fix?: string;
  reverted?: boolean;
}

export interface AgentThinkingStep {
  label: string;
  status: "running" | "done" | "error";
  durationMs?: number;
  detail?: string;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface AgentThinkingTrace {
  durationMs: number;
  steps: AgentThinkingStep[];
  reasoning?: string;
  usage?: TokenUsage;
}

export interface ResourceCandidate {
  id: string;
  kind: "video" | "photo" | "audio";
  title: string;
  source: string;
  license: string;
  creator?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  downloadUrl: string;
  previewUrl?: string;
  thumbnailUrl?: string;
  pageUrl?: string;
  clipStartSec?: number;
  clipEndSec?: number;
  tags?: string[];
  viewCount?: number;
  channelVerified?: boolean;
}

export interface SourcedResourceSummary {
  assetId: string;
  kind: "video" | "photo" | "audio";
  role: string;
  title: string;
  source: string;
  license: string;
  reason?: string;
  visualCaption?: string;
  lighting?: "dark" | "balanced" | "bright";
  hasSubtleBars?: boolean;
  bpm?: number;
  hasVocals?: boolean;
  audioMood?: string;
  /** Measured second where the music's main body begins (skips quiet/spoken intros). */
  suggestedSourceInSec?: number;
  thumbnailUrl?: string;
  durationSec?: number;
  alternates?: ResourceCandidate[];
}

export interface ResourcePickerGroup {
  id: string;
  role: string;
  kind: "audio_bgm" | "audio_sfx" | "video" | "photo";
  targetSlot: "soundtrack" | "sfx" | "v1_broll" | "v2_cutaway" | "photo_insert";
  query: string;
  recommendedId: string;
  recommendedReason?: string;
  candidates: ResourceCandidate[];
}

export interface ResourcePickerPayload {
  prompt: string;
  groups: ResourcePickerGroup[];
}

export interface AgentMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  steps?: string[];
  thinking?: AgentThinkingTrace;
  clarify?: ClarifyQuestion[];
  proposal?: DirectionProposal;
  attachments?: ChatAttachment[];
  visual_review?: VisualReviewReport;
  review_history?: VisualReviewPassSummary[];
  review_prompt?: string;
  /** True when this assistant turn produced visual timeline edits (used to suggest /review when auto-review was skipped) */
  edited_visual?: boolean;
  highlights?: HighlightCandidate[];
  sourced_resources?: SourcedResourceSummary[];
  resource_picker?: ResourcePickerPayload;
  /** Set when an assistant generation was explicitly cancelled or interrupted mid-flight (e.g. reload/disconnect). */
  run_status?: "cancelled" | "interrupted";
  /** Original user prompt attached to a cancelled/interrupted notice so one-click Retry re-runs cleanly. */
  retry_prompt?: string;
}

export interface ReviewNote {
  id: string;
  time: number;
  x: number;
  y: number;
  box_width?: number;
  box_height?: number;
  note: string;
  resolved?: boolean;
  created_at: number;
}

export interface ReferenceVideoFingerprint {
  source_path: string;
  filename: string;
  width: number;
  height: number;
  aspect_ratio: string;
  duration_sec: number;
  fps: number;
  shot_count: number;
  cut_timestamps: number[];
  avg_shot_sec: number;
  median_shot_sec: number;
  min_shot_sec: number;
  max_shot_sec: number;
  cuts_per_minute: number;
  opening_5s_cuts: number;
  avg_brightness: number;
  avg_contrast: number;
  avg_saturation: number;
  warmth_bias: number;
  dark_frame_ratio: number;
  bright_frame_ratio: number;
  dominant_palette: string[];
  has_audio: boolean;
  bpm?: number | null;
  audio_class?: AudioClass | string | null;
  speech_ratio: number;
  pause_count: number;
  avg_pause_sec: number;
  energy_dynamic_range: number;
  contact_sheet_path?: string | null;
  sampled_timestamps: number[];
}

export interface StyleBlueprintEditorialNotes {
  pacing_summary?: string;
  framing_and_layout?: string;
  typography_style?: string;
  color_and_lighting?: string;
  audio_and_rhythm?: string;
  do_not_copy?: string;
}

export interface StyleBlueprint {
  id: string;
  name: string;
  created_at: string;
  source_filename: string;
  fingerprint: ReferenceVideoFingerprint;
  editorial_notes?: StyleBlueprintEditorialNotes;
  tags?: string[];
}
