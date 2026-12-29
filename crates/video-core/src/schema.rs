use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const PROJECT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaKind {
    Video,
    Photo,
    Audio,
    Data,
    #[serde(rename = "scene_3d", alias = "scene3d")]
    Scene3d,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Orientation {
    Landscape,
    Portrait,
    Square,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimeRange {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptWord {
    pub word: String,
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    pub filler: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FocalPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VideoKeyframe {
    pub time: f64,
    pub thumb_path: String,
    #[serde(default)]
    pub caption: Option<String>,
    #[serde(default)]
    pub sharpness: Option<f64>,
    #[serde(default)]
    pub brightness: Option<f64>,
    #[serde(default)]
    pub motion_delta: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecommendedSubclip {
    pub start: f64,
    pub end: f64,
    pub score: f64,
    pub label: String,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AssetSignals {
    pub sharpness: f64,
    pub brightness: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub quality_score: f64,
    pub orientation: Orientation,
    pub scene_group: u32,
    pub culled: bool,
    pub cull_reason: Option<String>,
    pub dominant_hex: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_warmth: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_tint: Option<f64>,
    #[serde(default)]
    pub beats: Vec<f64>,
    #[serde(default)]
    pub bpm: Option<f64>,
    #[serde(default)]
    pub energy_curve: Vec<f64>,
    #[serde(default)]
    pub speech_segments: Vec<TimeRange>,
    #[serde(default)]
    pub transcript: Option<String>,
    #[serde(default)]
    pub transcript_words: Vec<TranscriptWord>,
    #[serde(default)]
    pub focal_point: Option<FocalPoint>,
    #[serde(default)]
    pub visual_caption: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub lighting: Option<String>,
    #[serde(default)]
    pub safe_zone: Option<String>,
    #[serde(default)]
    pub visual_indexed: bool,
    #[serde(default)]
    pub hook_score: Option<f64>,
    #[serde(default)]
    pub usability: Option<String>,
    #[serde(default)]
    pub usability_reason: Option<String>,
    #[serde(default)]
    pub editorial_role: Option<String>,
    #[serde(default)]
    pub shot_scale: Option<String>,
    #[serde(default)]
    pub camera_motion: Option<String>,
    #[serde(default)]
    pub camera_stability: Option<f64>,
    #[serde(default)]
    pub audio_class: Option<String>,
    #[serde(default)]
    pub bgm_has_vocals: Option<bool>,
    #[serde(default)]
    pub audio_mood: Option<String>,
    #[serde(default)]
    pub take_group: Option<String>,
    #[serde(default)]
    pub recommended_subclips: Vec<RecommendedSubclip>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_dhash: Option<String>,
}

impl Default for AssetSignals {
    fn default() -> Self {
        Self {
            sharpness: 50.0,
            brightness: 0.5,
            contrast: 0.5,
            saturation: 0.4,
            quality_score: 50.0,
            orientation: Orientation::Landscape,
            scene_group: 0,
            culled: false,
            cull_reason: None,
            dominant_hex: "#20242c".to_string(),
            color_warmth: None,
            color_tint: None,
            beats: Vec::new(),
            bpm: None,
            energy_curve: Vec::new(),
            speech_segments: Vec::new(),
            transcript: None,
            transcript_words: Vec::new(),
            focal_point: None,
            visual_caption: None,
            tags: Vec::new(),
            lighting: None,
            safe_zone: None,
            visual_indexed: false,
            hook_score: None,
            usability: None,
            usability_reason: None,
            editorial_role: None,
            shot_scale: None,
            camera_motion: None,
            camera_stability: None,
            audio_class: None,
            bgm_has_vocals: None,
            audio_mood: None,
            take_group: None,
            recommended_subclips: Vec::new(),
            visual_dhash: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaAttribution {
    pub source: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub creator: Option<String>,
    #[serde(default)]
    pub license: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaAsset {
    pub id: String,
    pub path: String,
    pub filename: String,
    pub kind: MediaKind,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub fps: f64,
    pub has_audio: bool,
    pub proxy_path: String,
    pub thumb_path: String,
    #[serde(default)]
    pub keyframes: Vec<VideoKeyframe>,
    #[serde(default)]
    pub captured_at: Option<String>,
    #[serde(default)]
    pub data_preview: Option<String>,
    #[serde(default)]
    pub scene_config: Option<serde_json::Value>,
    #[serde(default)]
    pub attribution: Option<MediaAttribution>,
    pub signals: AssetSignals,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EasingKind {
    Linear,
    EaseInOut,
    EaseOut,
    EaseIn,
    ExpoOut,
    BackOut,
    Hold,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MotionSpec {
    pub start_scale: f64,
    pub end_scale: f64,
    pub start_x: f64,
    pub start_y: f64,
    pub end_x: f64,
    pub end_y: f64,
    #[serde(default = "default_easing")]
    pub easing: EasingKind,
}

fn default_easing() -> EasingKind {
    EasingKind::EaseInOut
}

impl Default for MotionSpec {
    fn default() -> Self {
        Self {
            start_scale: 1.0,
            end_scale: 1.08,
            start_x: 0.5,
            start_y: 0.5,
            end_x: 0.5,
            end_y: 0.5,
            easing: EasingKind::EaseInOut,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKind {
    Cut,
    Crossfade,
    DipBlack,
    SlideLeft,
    SlideRight,
    SlideUp,
    SlideDown,
    WipeRight,
    ZoomIn,
    FlashWhite,
    CircleOpen,
    Radial,
    Pixelize,
    BlurDissolve,
    WhipPan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ClipLayout {
    #[default]
    Full,
    Pip,
    SplitLeft,
    SplitRight,
    SplitTop,
    SplitBottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum OverlayAnimation {
    #[default]
    Fade,
    SlideUp,
    Pop,
    Typewriter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ColorLook {
    #[default]
    Natural,
    WarmGolden,
    CoolCinema,
    TealOrange,
    NoirBw,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LutPreset {
    #[default]
    None,
    #[serde(rename = "kodak_2383", alias = "kodak2383")]
    Kodak2383,
    FujiEternal,
    CineTeal,
    MutedDoc,
    PastelFilm,
    HighContrastBw,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BlendMode {
    #[default]
    Normal,
    Screen,
    Multiply,
    Overlay,
    Lighten,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MaskShape {
    #[default]
    None,
    RoundedRect,
    Circle,
    SplitFeather,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeyframePoint {
    pub time_sec: f64,
    pub value: f64,
    #[serde(default = "default_easing")]
    pub easing: EasingKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct ClipKeyframes {
    #[serde(default)]
    pub scale: Option<Vec<KeyframePoint>>,
    #[serde(default)]
    pub x: Option<Vec<KeyframePoint>>,
    #[serde(default)]
    pub y: Option<Vec<KeyframePoint>>,
    #[serde(default)]
    pub rotation_deg: Option<Vec<KeyframePoint>>,
    #[serde(default)]
    pub opacity: Option<Vec<KeyframePoint>>,
    #[serde(default)]
    pub blur: Option<Vec<KeyframePoint>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct ClipCrop {
    #[serde(default)]
    pub top: f64,
    #[serde(default)]
    pub right: f64,
    #[serde(default)]
    pub bottom: f64,
    #[serde(default)]
    pub left: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct ClipMask {
    #[serde(default)]
    pub shape: MaskShape,
    #[serde(default)]
    pub radius: Option<f64>,
    #[serde(default)]
    pub feather: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChromaKeySpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_chroma_hex")]
    pub color_hex: String,
    #[serde(default = "default_chroma_sim")]
    pub similarity: f64,
    #[serde(default = "default_chroma_blend")]
    pub blend: f64,
}

fn default_chroma_hex() -> String {
    "#00b140".to_string()
}
fn default_chroma_sim() -> f64 {
    0.22
}
fn default_chroma_blend() -> f64 {
    0.08
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct TrackState {
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub locked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorGrade {
    #[serde(default)]
    pub brightness: f64,
    #[serde(default = "default_one")]
    pub contrast: f64,
    #[serde(default = "default_one")]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub highlights: f64,
    #[serde(default)]
    pub shadows: f64,
    #[serde(default)]
    pub lut_preset: LutPreset,
    #[serde(default)]
    pub lut_path: Option<String>,
}

impl Default for ColorGrade {
    fn default() -> Self {
        Self {
            brightness: 0.0,
            contrast: 1.0,
            saturation: 1.0,
            temperature: 0.0,
            tint: 0.0,
            exposure: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            lut_preset: LutPreset::None,
            lut_path: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpeedRampSpec {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub points: Vec<KeyframePoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VideoClip {
    pub id: String,
    pub asset_id: String,
    #[serde(default = "default_track_one")]
    pub track: u8,
    pub timeline_start: f64,
    pub duration: f64,
    #[serde(default)]
    pub source_in: f64,
    #[serde(default)]
    pub motion: MotionSpec,
    #[serde(default = "default_transition")]
    pub transition_in: TransitionKind,
    #[serde(default)]
    pub transition_sec: f64,
    #[serde(default)]
    pub color: ColorGrade,
    #[serde(default = "default_one")]
    pub speed: f64,
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub alternatives: Vec<String>,
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub blur: f64,
    #[serde(default)]
    pub freeze_frame: bool,
    #[serde(default)]
    pub layout: ClipLayout,
    #[serde(default)]
    pub camera_shake: f64,
    #[serde(default)]
    pub rgb_glitch: f64,
    #[serde(default)]
    pub light_leak: bool,
    #[serde(default)]
    pub zoom_punch: bool,
    #[serde(default)]
    pub j_cut_sec: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default)]
    pub blend_mode: BlendMode,
    #[serde(default)]
    pub crop: Option<ClipCrop>,
    #[serde(default)]
    pub mask: Option<ClipMask>,
    #[serde(default)]
    pub chroma_key: Option<ChromaKeySpec>,
    #[serde(default)]
    pub keyframes: Option<ClipKeyframes>,
    #[serde(default)]
    pub is_adjustment_layer: bool,
    #[serde(default)]
    pub speed_ramp: Option<SpeedRampSpec>,
    #[serde(default)]
    pub stabilize: bool,
    #[serde(default)]
    pub smooth_slowmo: bool,
}

impl Default for VideoClip {
    fn default() -> Self {
        Self {
            id: String::new(),
            asset_id: String::new(),
            track: 1,
            timeline_start: 0.0,
            duration: 3.0,
            source_in: 0.0,
            motion: MotionSpec::default(),
            transition_in: TransitionKind::Cut,
            transition_sec: 0.0,
            color: ColorGrade::default(),
            speed: 1.0,
            volume: 1.0,
            label: String::new(),
            alternatives: Vec::new(),
            reverse: false,
            flip_h: false,
            blur: 0.0,
            freeze_frame: false,
            layout: ClipLayout::Full,
            camera_shake: 0.0,
            rgb_glitch: 0.0,
            light_leak: false,
            zoom_punch: false,
            j_cut_sec: 0.0,
            opacity: 1.0,
            rotation_deg: 0.0,
            blend_mode: BlendMode::Normal,
            crop: None,
            mask: None,
            chroma_key: None,
            keyframes: None,
            is_adjustment_layer: false,
            speed_ramp: None,
            stabilize: false,
            smooth_slowmo: false,
        }
    }
}

fn default_track_one() -> u8 {
    1
}
fn default_transition() -> TransitionKind {
    TransitionKind::Cut
}
fn default_one() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioClip {
    pub id: String,
    pub asset_id: String,
    #[serde(default = "default_track_two")]
    pub track: u8,
    pub timeline_start: f64,
    pub duration: f64,
    #[serde(default)]
    pub source_in: f64,
    #[serde(default = "default_music_vol")]
    pub volume: f64,
    #[serde(default = "default_fade")]
    pub fade_in: f64,
    #[serde(default = "default_fade")]
    pub fade_out: f64,
    #[serde(default = "default_true")]
    pub duck_under_speech: bool,
    #[serde(default)]
    pub volume_keyframes: Option<Vec<KeyframePoint>>,
}

fn default_track_two() -> u8 {
    2
}
fn default_music_vol() -> f64 {
    0.85
}
fn default_fade() -> f64 {
    0.8
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayKind {
    Title,
    Subtitle,
    LowerThird,
    Callout,
    Spotlight,
    StatCounter,
    KineticIntro,
    StingerWipe,
    ChapterBumper,
    RouteProgress,
    Viewfinder,
    CustomCanvas,
    PrivacyBlur,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrivacyTrackPoint {
    pub time_sec: f64,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub box_width: Option<f64>,
    #[serde(default)]
    pub box_height: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OverlayClip {
    pub id: String,
    pub kind: OverlayKind,
    pub timeline_start: f64,
    pub duration: f64,
    pub text: String,
    #[serde(default)]
    pub subtext: Option<String>,
    #[serde(default = "default_half")]
    pub x: f64,
    #[serde(default = "default_overlay_y")]
    pub y: f64,
    #[serde(default = "default_font_size")]
    pub font_size: u32,
    #[serde(default = "default_white")]
    pub color: String,
    #[serde(default = "default_bg")]
    pub bg_color: String,
    #[serde(default)]
    pub animation: OverlayAnimation,
    #[serde(default)]
    pub accent_color: Option<String>,
    #[serde(default)]
    pub box_width: Option<f64>,
    #[serde(default)]
    pub box_height: Option<f64>,
    #[serde(default)]
    pub render_code: Option<String>,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub template_props: Option<serde_json::Value>,
    #[serde(default)]
    pub privacy_style: Option<String>,
    #[serde(default)]
    pub blur_strength: Option<f64>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub motion_track: Vec<PrivacyTrackPoint>,
}

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

impl Default for OverlayClip {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: OverlayKind::Title,
            timeline_start: 0.0,
            duration: 2.0,
            text: String::new(),
            subtext: None,
            x: default_half(),
            y: default_overlay_y(),
            font_size: default_font_size(),
            color: default_white(),
            bg_color: default_bg(),
            animation: OverlayAnimation::default(),
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            privacy_style: None,
            blur_strength: None,
            motion_track: Vec::new(),
        }
    }
}

fn default_half() -> f64 {
    0.5
}
fn default_overlay_y() -> f64 {
    0.82
}
fn default_font_size() -> u32 {
    44
}
fn default_white() -> String {
    "#FFFFFF".to_string()
}
fn default_bg() -> String {
    "rgba(10,12,18,0.58)".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineMarker {
    pub id: String,
    pub time: f64,
    pub label: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Timeline {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    #[serde(default)]
    pub color_look: ColorLook,
    #[serde(default)]
    pub lut_preset: LutPreset,
    #[serde(default)]
    pub lut_path: Option<String>,
    #[serde(default)]
    pub letterbox: bool,
    #[serde(default)]
    pub vignette: bool,
    #[serde(default)]
    pub film_grain: f64,
    #[serde(default)]
    pub chapter_bar: bool,
    #[serde(default)]
    pub sound_fx: bool,
    #[serde(default)]
    pub voice_enhance: bool,
    #[serde(default)]
    pub track_states: BTreeMap<String, TrackState>,
    #[serde(default)]
    pub video_clips: Vec<VideoClip>,
    #[serde(default)]
    pub audio_clips: Vec<AudioClip>,
    #[serde(default)]
    pub overlays: Vec<OverlayClip>,
    #[serde(default)]
    pub markers: Vec<TimelineMarker>,
}

impl Timeline {
    pub fn new(name: impl Into<String>, width: u32, height: u32, fps: u32) -> Self {
        let name = name.into();
        Self {
            id: format!("tl-{}", name),
            name,
            width,
            height,
            fps,
            color_look: ColorLook::Natural,
            lut_preset: LutPreset::None,
            lut_path: None,
            letterbox: false,
            vignette: false,
            film_grain: 0.0,
            chapter_bar: false,
            sound_fx: false,
            voice_enhance: false,
            track_states: BTreeMap::new(),
            video_clips: Vec::new(),
            audio_clips: Vec::new(),
            overlays: Vec::new(),
            markers: Vec::new(),
        }
    }

    pub fn total_duration(&self) -> f64 {
        let v_end = self
            .video_clips
            .iter()
            .map(|c| c.timeline_start + c.duration)
            .fold(0.0_f64, f64::max);
        let o_end = self
            .overlays
            .iter()
            .map(|o| o.timeline_start + o.duration)
            .fold(0.0_f64, f64::max);
        let visual_end = v_end.max(o_end);
        if visual_end > 0.0 {
            visual_end
        } else {
            self.audio_clips
                .iter()
                .map(|a| a.timeline_start + a.duration)
                .fold(0.0_f64, f64::max)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffHunkStatus {
    Pending,
    Accepted,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffHunkKind {
    AddClip,
    RemoveClip,
    ModifyClip,
    AddOverlay,
    RemoveOverlay,
    ModifyAudio,
    RemoveAudio,
    ModifyStyle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct StylePatch {
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default)]
    pub color_look: Option<ColorLook>,
    #[serde(default)]
    pub lut_preset: Option<LutPreset>,
    #[serde(default)]
    pub lut_path: Option<String>,
    #[serde(default)]
    pub letterbox: Option<bool>,
    #[serde(default)]
    pub vignette: Option<bool>,
    #[serde(default)]
    pub film_grain: Option<f64>,
    #[serde(default)]
    pub chapter_bar: Option<bool>,
    #[serde(default)]
    pub sound_fx: Option<bool>,
    #[serde(default)]
    pub voice_enhance: Option<bool>,
    #[serde(default)]
    pub track_states: Option<BTreeMap<String, TrackState>>,
    #[serde(default)]
    pub markers: Option<Vec<TimelineMarker>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiffHunk {
    pub id: String,
    pub kind: DiffHunkKind,
    pub summary: String,
    pub reason: String,
    pub time_range: TimeRange,
    pub status: DiffHunkStatus,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default)]
    pub before_clip: Option<VideoClip>,
    #[serde(default)]
    pub after_clip: Option<VideoClip>,
    #[serde(default)]
    pub after_overlay: Option<OverlayClip>,
    #[serde(default)]
    pub after_audio: Option<AudioClip>,
    #[serde(default)]
    pub after_style: Option<StylePatch>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineDiff {
    pub id: String,
    pub prompt: String,
    pub base_branch: String,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoryBeat {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub target_duration_sec: f64,
    pub energy: String,
    #[serde(default)]
    pub suggested_asset_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoryPlan {
    pub title: String,
    pub logline: String,
    pub skill: String,
    pub target_duration_sec: f64,
    pub aspect_ratio: String,
    #[serde(default)]
    pub music_asset_id: Option<String>,
    pub beats: Vec<StoryBeat>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuelOption {
    pub asset_id: String,
    pub label: String,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuelCard {
    pub id: String,
    pub title: String,
    pub reason: String,
    pub clip_id: String,
    pub option_a: DuelOption,
    pub option_b: DuelOption,
    #[serde(default)]
    pub resolved: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LintSeverity {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LintIssue {
    pub code: String,
    pub severity: LintSeverity,
    pub message: String,
    #[serde(default)]
    pub time: Option<f64>,
    #[serde(default)]
    pub clip_id: Option<String>,
    pub auto_fixable: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LintReport {
    pub passed: bool,
    pub score: u32,
    pub issues: Vec<LintIssue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Project {
    pub version: u32,
    pub name: String,
    pub root_dir: String,
    pub project_dir: String,
    pub assets: Vec<MediaAsset>,
    pub branches: BTreeMap<String, Timeline>,
    pub active_branch: String,
    #[serde(default)]
    pub pending_diff: Option<TimelineDiff>,
    #[serde(default)]
    pub story_plan: Option<StoryPlan>,
    #[serde(default)]
    pub duel_cards: Vec<DuelCard>,
    #[serde(default)]
    pub lint_report: Option<LintReport>,
}

impl Project {
    pub fn new(name: impl Into<String>, root_dir: impl Into<String>, project_dir: impl Into<String>) -> Self {
        let mut branches = BTreeMap::new();
        branches.insert("main".to_string(), Timeline::new("main", 1920, 1080, 30));
        Self {
            version: PROJECT_SCHEMA_VERSION,
            name: name.into(),
            root_dir: root_dir.into(),
            project_dir: project_dir.into(),
            assets: Vec::new(),
            branches,
            active_branch: "main".to_string(),
            pending_diff: None,
            story_plan: None,
            duel_cards: Vec::new(),
            lint_report: None,
        }
    }

    pub fn active_timeline(&self) -> Option<&Timeline> {
        self.branches.get(&self.active_branch)
    }

    pub fn active_timeline_mut(&mut self) -> Option<&mut Timeline> {
        self.branches.get_mut(&self.active_branch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_project_json_deserializes_with_expected_schema_defaults() {
        let legacy_json = r##"{
            "version": 1,
            "name": "Legacy Cut",
            "root_dir": "/media",
            "project_dir": "/proj/legacy.vproj",
            "assets": [{
                "id": "v01",
                "path": "/media/v01.mp4",
                "filename": "v01.mp4",
                "kind": "video",
                "width": 1920,
                "height": 1080,
                "duration_sec": 8.0,
                "fps": 30.0,
                "has_audio": true,
                "proxy_path": "/proj/proxies/v01.mp4",
                "thumb_path": "/proj/thumbs/v01.jpg",
                "signals": {
                    "sharpness": 75.0,
                    "brightness": 0.5,
                    "contrast": 0.5,
                    "saturation": 0.5,
                    "quality_score": 80.0,
                    "orientation": "landscape",
                    "scene_group": 1,
                    "culled": false,
                    "cull_reason": null,
                    "dominant_hex": "#112233"
                }
            }],
            "branches": {
                "main": {
                    "id": "tl-main",
                    "name": "main",
                    "width": 1920,
                    "height": 1080,
                    "fps": 30,
                    "video_clips": [{
                        "id": "c01",
                        "asset_id": "v01",
                        "timeline_start": 0.0,
                        "duration": 4.0
                    }],
                    "audio_clips": [{
                        "id": "au01",
                        "asset_id": "a01",
                        "timeline_start": 0.0,
                        "duration": 4.0
                    }],
                    "overlays": [{
                        "id": "ov01",
                        "kind": "title",
                        "timeline_start": 0.5,
                        "duration": 2.5,
                        "text": "Opening"
                    }]
                }
            },
            "active_branch": "main"
        }"##;

        let proj: Project = serde_json::from_str(legacy_json).expect("legacy json must deserialize");
        let tl = proj.active_timeline().expect("main branch present");

        let clip = &tl.video_clips[0];
        assert_eq!(clip.track, 1);
        assert_eq!(clip.speed, 1.0);
        assert_eq!(clip.volume, 1.0);
        assert_eq!(clip.opacity, 1.0);
        assert_eq!(clip.transition_in, TransitionKind::Cut);
        assert_eq!(clip.motion.easing, EasingKind::EaseInOut);

        let audio = &tl.audio_clips[0];
        assert_eq!(audio.track, 2);
        assert!((audio.volume - 0.85).abs() < 1e-6);
        assert!((audio.fade_in - 0.8).abs() < 1e-6);
        assert!((audio.fade_out - 0.8).abs() < 1e-6);
        assert!(audio.duck_under_speech);

        let ov = &tl.overlays[0];
        assert!((ov.x - 0.5).abs() < 1e-6);
        assert!((ov.y - 0.82).abs() < 1e-6);
        assert_eq!(ov.font_size, 44);
        assert_eq!(ov.color, "#FFFFFF");
        assert_eq!(ov.privacy_style, None);
        assert_eq!(ov.blur_strength, None);
        assert!(ov.motion_track.is_empty());
    }

    #[test]
    fn serde_snake_case_contracts_roundtrip_cleanly() {
        assert_eq!(serde_json::to_string(&MediaKind::Scene3d).unwrap(), "\"scene_3d\"");
        assert_eq!(serde_json::from_str::<MediaKind>("\"scene_3d\"").unwrap(), MediaKind::Scene3d);
        assert_eq!(serde_json::from_str::<MediaKind>("\"scene3d\"").unwrap(), MediaKind::Scene3d);
        assert_eq!(serde_json::to_string(&TransitionKind::WhipPan).unwrap(), "\"whip_pan\"");
        assert_eq!(serde_json::to_string(&EasingKind::ExpoOut).unwrap(), "\"expo_out\"");
        assert_eq!(serde_json::to_string(&OverlayKind::CustomCanvas).unwrap(), "\"custom_canvas\"");
        assert_eq!(serde_json::to_string(&OverlayKind::PrivacyBlur).unwrap(), "\"privacy_blur\"");
        assert_eq!(
            serde_json::from_str::<OverlayKind>("\"privacy_blur\"").unwrap(),
            OverlayKind::PrivacyBlur
        );
        assert_eq!(serde_json::to_string(&LutPreset::Kodak2383).unwrap(), "\"kodak_2383\"");
        assert_eq!(serde_json::from_str::<LutPreset>("\"kodak_2383\"").unwrap(), LutPreset::Kodak2383);
        assert_eq!(serde_json::from_str::<LutPreset>("\"kodak2383\"").unwrap(), LutPreset::Kodak2383);
        assert_eq!(serde_json::to_string(&MaskShape::RoundedRect).unwrap(), "\"rounded_rect\"");
        assert_eq!(serde_json::to_string(&DiffHunkKind::ModifyStyle).unwrap(), "\"modify_style\"");
        assert_eq!(
            serde_json::from_str::<OverlayKind>("\"chapter_bumper\"").unwrap(),
            OverlayKind::ChapterBumper
        );

        let privacy_ov = OverlayClip {
            id: "pb01".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 1.0,
            duration: 2.5,
            text: "License plate".into(),
            x: 0.42,
            y: 0.65,
            box_width: Some(0.22),
            box_height: Some(0.10),
            privacy_style: Some("gaussian".into()),
            blur_strength: Some(0.8),
            motion_track: vec![
                PrivacyTrackPoint {
                    time_sec: 0.0,
                    x: 0.30,
                    y: 0.65,
                    box_width: None,
                    box_height: None,
                },
                PrivacyTrackPoint {
                    time_sec: 2.0,
                    x: 0.70,
                    y: 0.62,
                    box_width: Some(0.24),
                    box_height: Some(0.12),
                },
            ],
            ..OverlayClip::default()
        };
        let encoded = serde_json::to_string(&privacy_ov).unwrap();
        let decoded: OverlayClip = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, privacy_ov);
    }

    #[test]
    fn timeline_total_duration_prioritizes_visual_end_and_falls_back_to_audio_only() {
        let mut tl = Timeline::new("main", 1920, 1080, 30);
        assert_eq!(tl.total_duration(), 0.0);

        // Audio-only timeline uses audio duration
        tl.audio_clips.push(AudioClip {
            id: "a1".into(),
            asset_id: "bgm".into(),
            track: 2,
            timeline_start: 0.0,
            duration: 15.0,
            source_in: 0.0,
            volume: 0.8,
            fade_in: 0.5,
            fade_out: 1.0,
            duck_under_speech: true,
            volume_keyframes: None,
        });
        assert!((tl.total_duration() - 15.0).abs() < 1e-6);

        // Once visual clips exist, longer background audio must NOT inflate total_duration
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "v1".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 6.0,
            ..VideoClip::default()
        });
        assert!((tl.total_duration() - 6.0).abs() < 1e-6);

        // Overlays extending past video clips do extend visual_end
        tl.overlays.push(OverlayClip {
            id: "ov1".into(),
            kind: OverlayKind::Title,
            timeline_start: 5.0,
            duration: 3.0,
            text: "Outro".into(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 48,
            color: "#FFFFFF".into(),
            bg_color: "transparent".into(),
            animation: OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        });
        assert!((tl.total_duration() - 8.0).abs() < 1e-6);

        let mut proj = Project::new("Demo", "/r", "/p");
        assert!(proj.active_timeline().is_some());
        proj.active_branch = "missing".into();
        assert!(proj.active_timeline().is_none());
        assert!(proj.active_timeline_mut().is_none());
    }

    #[test]
    fn overlay_clip_deserializes_explicit_null_motion_track_as_empty_vec() {
        let json = r#"{
            "id": "pb_null_track",
            "kind": "privacy_blur",
            "timeline_start": 0.5,
            "duration": 2.0,
            "text": "Sensitive",
            "privacy_style": "pixelate",
            "blur_strength": 0.7,
            "motion_track": null
        }"#;
        let ov: OverlayClip =
            serde_json::from_str(json).expect("explicit motion_track: null must deserialize");
        assert_eq!(ov.kind, OverlayKind::PrivacyBlur);
        assert!(ov.motion_track.is_empty());
        assert_eq!(ov.privacy_style.as_deref(), Some("pixelate"));
        assert_eq!(ov.blur_strength, Some(0.7));
    }
}

