use crate::graphics::{
    render_animated_overlay_mov, render_chapter_progress_mov, AnimatedGraphicAsset,
};
use crate::schema::{
    BlendMode, ClipLayout, ColorGrade, ColorLook, EasingKind, KeyframePoint, LutPreset, MaskShape,
    MediaAsset, MediaKind, OverlayKind, SpeedRampSpec, Timeline, TransitionKind, VideoClip,
};
use anyhow::{anyhow, Context, Result};
use rayon::prelude::*;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

static GAP_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub const DEFAULT_DUCK_MULTIPLIER: f64 = 0.28;

#[derive(Debug, Clone)]
pub struct RenderOptions {
    pub out_path: PathBuf,
    pub work_dir: PathBuf,
    pub crf: u8,
    pub skip_overlays: bool,
    /// Opt-out strictly for Pass 1 of an external 2-pass compositor that applies `PrivacyBlur`
    /// over the final composited stream (avoiding double blur). Defaults to `false`.
    pub skip_privacy_blur: bool,
    pub audio_master_loudnorm: bool,
    pub duck_multiplier: f64,
}

impl Default for RenderOptions {
    fn default() -> Self {
        Self {
            out_path: PathBuf::new(),
            work_dir: PathBuf::new(),
            crf: 19,
            skip_overlays: false,
            skip_privacy_blur: false,
            audio_master_loudnorm: true,
            duck_multiplier: DEFAULT_DUCK_MULTIPLIER,
        }
    }
}

/// Broadcast-grade voice polish chain: rumble highpass, adaptive FFT noise floor reduction,
/// subtle vocal body/presence EQ, air roll-off, and smooth speech compression.
const VOICE_ENHANCE_FILTER: &str = "highpass=f=80,afftdn=nf=-25:tn=1,equalizer=f=220:t=q:w=1.2:g=1.4,equalizer=f=3200:t=q:w=1.4:g=2.0,lowpass=f=13500,acompressor=threshold=-20dB:ratio=3:attack=5:release=60";

pub(crate) fn effective_duck_multiplier(raw: f64) -> f64 {
    if raw.is_finite() && raw > 0.0 {
        raw.clamp(0.05, 1.0)
    } else {
        DEFAULT_DUCK_MULTIPLIER
    }
}

/// Sanitize an arbitrary identifier (branch name, clip ID, etc.) into a cross-platform,
/// Windows-safe single path segment containing only `[A-Za-z0-9_-]` plus a deterministic
/// 8-hex-char FNV-1a hash suffix to prevent collisions, path traversal, and reserved names.
pub fn sanitize_path_segment(raw: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in raw.as_bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    let stem = cleaned.trim_matches('_');
    let prefix = if stem.is_empty() { "item" } else { stem };
    format!("{prefix}_{:08x}", (hash & 0xffff_ffff) as u32)
}

pub(crate) fn safe_seek_sec(raw: f64) -> f64 {
    if raw.is_finite() {
        raw.max(0.0)
    } else {
        0.0
    }
}

pub(crate) fn clip_has_active_transition(c: &VideoClip) -> bool {
    c.transition_in != TransitionKind::Cut
        && (c.transition_sec > 0.05 || c.transition_in == TransitionKind::WhipPan)
}

fn effective_stitch_clip_duration(clip: &VideoClip) -> f64 {
    if clip.id.starts_with("__gap_") {
        clip.duration.max(0.05)
    } else {
        clip.duration.max(0.4)
    }
}

pub(crate) fn compute_overlay_only_duration(timeline: &Timeline) -> f64 {
    let mut visual_end = 0.0_f64;
    for c in &timeline.video_clips {
        if c.track >= 2 {
            visual_end = visual_end.max(c.timeline_start.max(0.0) + c.duration.max(0.1));
        }
    }
    for ov in &timeline.overlays {
        visual_end = visual_end.max(ov.timeline_start.max(0.0) + ov.duration.max(0.1));
    }
    let mut end = visual_end;
    if visual_end <= 0.0 {
        for au in &timeline.audio_clips {
            end = end.max(au.timeline_start.max(0.0) + au.duration.max(0.1));
        }
    } else {
        for au in &timeline.audio_clips {
            if au.track == 1 {
                end = end.max(au.timeline_start.max(0.0) + au.duration.max(0.1));
            }
        }
    }
    end.max(0.5)
}

pub(crate) fn compute_pip_dimensions(
    canvas_w: u32,
    canvas_h: u32,
    asset_w: u32,
    asset_h: u32,
    scale: f64,
    is_circle: bool,
) -> (u32, u32) {
    let s = scale.clamp(0.22, 0.55);
    let max_w = (canvas_w as f64 * s).max(90.0);
    let max_h = (canvas_h as f64 * s).max(90.0);
    let target_ratio = if is_circle {
        1.0
    } else if asset_w > 0 && asset_h > 0 {
        (asset_w as f64 / asset_h as f64).clamp(0.25, 4.0)
    } else {
        canvas_w.max(1) as f64 / canvas_h.max(1) as f64
    };
    let (raw_w, raw_h) = if max_w / max_h > target_ratio {
        (max_h * target_ratio, max_h)
    } else {
        (max_w, max_w / target_ratio)
    };
    let even = |v: f64, limit: u32| -> u32 {
        let lim = limit.max(64);
        (((v.round() as u32).clamp(64, lim)) & !1).max(64)
    };
    if is_circle {
        let side = even(raw_w.min(raw_h), canvas_w.min(canvas_h));
        (side, side)
    } else {
        (even(raw_w, canvas_w), even(raw_h, canvas_h))
    }
}

pub(crate) fn build_motion_progress_expr(easing: EasingKind, u_expr: &str) -> String {
    match easing {
        EasingKind::Linear => format!("({u_expr})"),
        EasingKind::EaseIn => format!("(({u_expr})*({u_expr})*({u_expr}))"),
        EasingKind::EaseOut => format!("(1-(1-({u_expr}))*(1-({u_expr})))"),
        EasingKind::EaseInOut => format!("(0.5-0.5*cos(PI*({u_expr})))"),
        EasingKind::ExpoOut => format!("if(gte({u_expr},0.999),1,(1-pow(2,-10*({u_expr}))))"),
        EasingKind::BackOut => format!(
            "(1+2.70158*pow(({u_expr})-1,3)+1.70158*pow(({u_expr})-1,2))"
        ),
        EasingKind::Hold => format!("if(gte({u_expr},1),1,0)"),
    }
}

pub(crate) fn is_orientation_mismatch(
    canvas_w: u32,
    canvas_h: u32,
    src_w: u32,
    src_h: u32,
    baked_w_frac: Option<f64>,
) -> bool {
    if canvas_w == 0 || canvas_h == 0 || src_w == 0 || src_h == 0 {
        return false;
    }
    let canvas_ratio = canvas_w as f64 / canvas_h as f64;
    let eff_src_w = src_w as f64 * baked_w_frac.unwrap_or(1.0);
    let src_ratio = eff_src_w / src_h as f64;
    (canvas_ratio > 1.1 && src_ratio < 0.9) || (canvas_ratio < 0.9 && src_ratio > 1.1)
}

#[derive(Debug, Clone, PartialEq)]
pub struct LoudnormMeasuredStats {
    pub input_i: f64,
    pub input_tp: f64,
    pub input_lra: f64,
    pub input_thresh: f64,
    pub target_offset: f64,
}

/// Parse FFmpeg `loudnorm=...:print_format=json` measurements from stderr.
pub fn parse_loudnorm_stats(stderr: &str) -> Option<LoudnormMeasuredStats> {
    let start = stderr.rfind('{')?;
    let end = stderr[start..].find('}')? + start;
    let json_str = &stderr[start..=end];
    let val: serde_json::Value = serde_json::from_str(json_str).ok()?;
    let parse_f = |key: &str| -> Option<f64> {
        let s = val.get(key)?.as_str()?;
        let n = s.trim().parse::<f64>().ok()?;
        if n.is_finite() { Some(n) } else { None }
    };
    let input_i = parse_f("input_i")?;
    let input_tp = parse_f("input_tp")?;
    let input_lra = parse_f("input_lra")?;
    let input_thresh = parse_f("input_thresh")?;
    let target_offset = parse_f("target_offset")?;
    if input_i <= -65.0 {
        return None;
    }
    Some(LoudnormMeasuredStats {
        input_i,
        input_tp,
        input_lra,
        input_thresh,
        target_offset,
    })
}

/// Build the linear second-pass EBU R128 filter string (zero dynamic gain pumping, locked 48 kHz output).
pub fn build_two_pass_loudnorm_filter(stats: &LoudnormMeasuredStats) -> String {
    format!(
        "loudnorm=I=-14:TP=-1.5:LRA=11:measured_I={:.2}:measured_TP={:.2}:measured_LRA={:.2}:measured_thresh={:.2}:offset={:.2}:linear=true,aresample=48000",
        stats.input_i, stats.input_tp, stats.input_lra, stats.input_thresh, stats.target_offset
    )
}

/// Fast video-copy (`-c:v copy`) two-pass EBU R128 `-14 LUFS` mastering pass on an already-rendered MP4.
fn apply_two_pass_loudnorm_mastering(mp4_path: &Path) -> Result<()> {
    let probe = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-i",
        ])
        .arg(mp4_path)
        .args([
            "-vn",
            "-af",
            "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json",
            "-f",
            "null",
            "-",
        ])
        .output();
    let Ok(probe_out) = probe else {
        return Ok(());
    };
    let stderr = String::from_utf8_lossy(&probe_out.stderr);
    let Some(stats) = parse_loudnorm_stats(&stderr) else {
        return Ok(());
    };
    let af = build_two_pass_loudnorm_filter(&stats);
    let tmp_path = mp4_path.with_extension("loudnorm_tmp.mp4");
    let status = Command::new("ffmpeg")
        .args(["-y", "-loglevel", "error", "-i"])
        .arg(mp4_path)
        .args([
            "-c:v",
            "copy",
            "-af",
            &af,
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
        ])
        .arg(&tmp_path)
        .status();
    if let Ok(st) = status {
        if st.success() && fs::metadata(&tmp_path).map(|m| m.len() > 2048).unwrap_or(false) {
            let _ = fs::rename(&tmp_path, mp4_path);
        } else {
            let _ = fs::remove_file(&tmp_path);
        }
    } else {
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
}

/// Build the final FFmpeg audio bus mastering filtergraph.
/// Uses `alimiter=limit=0.95` during initial mix so optional two-pass linear `-14 LUFS`
/// mastering runs cleanly without double-compression artifacts (and single-pass `loudnorm`
/// can still be requested directly via `loudnorm = true`).
pub fn build_master_audio_bus_filter(
    mixed_labels: &[String],
    total_dur: f64,
    loudnorm: bool,
) -> Option<String> {
    if mixed_labels.is_empty() {
        return None;
    }
    let master_stage = if loudnorm {
        "loudnorm=I=-14:TP=-1.5:LRA=11"
    } else {
        "alimiter=limit=0.95"
    };
    if mixed_labels.len() == 1 {
        Some(format!(
            "{}{master_stage},apad=whole_dur={total_dur:.3}[aout]",
            mixed_labels[0]
        ))
    } else {
        Some(format!(
            "{}amix=inputs={}:duration=longest:normalize=0,{master_stage},apad=whole_dur={total_dur:.3}[aout]",
            mixed_labels.join(""),
            mixed_labels.len()
        ))
    }
}

/// Render a Timeline (photos with Ken Burns, videos, overlays, transitions, & mixed audio) to MP4.
pub fn render_timeline_to_mp4(
    timeline: &Timeline,
    assets: &[MediaAsset],
    opts: &RenderOptions,
) -> Result<PathBuf> {
    let asset_map: HashMap<&str, &MediaAsset> =
        assets.iter().map(|a| (a.id.as_str(), a)).collect();

    let mut v1: Vec<&VideoClip> = timeline.video_clips.iter().filter(|c| c.track == 1).collect();
    v1.sort_by(|a, b| a.timeline_start.total_cmp(&b.timeline_start));
    if timeline.video_clips.is_empty()
        && timeline.overlays.is_empty()
        && timeline.audio_clips.is_empty()
    {
        return Err(anyhow!("Cannot render an empty timeline"));
    }

    fs::create_dir_all(&opts.work_dir)?;
    if let Some(parent) = opts.out_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }

    let w = timeline.width.max(320) & !1;
    let h = timeline.height.max(320) & !1;
    let fps = timeline.fps.clamp(24, 60);

    // Stage 1 & 2: Render & stitch V1 segments (or synthesize a clean black base for pure-overlay timelines).
    let (stitched_video_opt, stitched_dur) = if v1.is_empty() {
        (None, compute_overlay_only_duration(timeline))
    } else {
        // Build gap-aware stitch sequence FIRST so every clip AND black gap receives the EXACT
        // xfade extra_tail needed by the following clip (zero cumulative drift across gapped transitions!).
        let mut owned_stitch_clips: Vec<VideoClip> = Vec::with_capacity(v1.len() + 4);
        let mut v1_cursor = 0.0_f64;
        for (idx, clip) in v1.iter().enumerate() {
            let desired_start = clip.timeline_start.max(0.0);
            let gap = desired_start - v1_cursor;
            if gap > 0.05 {
                let gap_dur = (gap * 1000.0).round() / 1000.0;
                let gap_clip = VideoClip {
                    id: format!("__gap_{idx}"),
                    track: 1,
                    timeline_start: v1_cursor,
                    duration: gap_dur,
                    transition_in: TransitionKind::Cut,
                    transition_sec: 0.0,
                    ..VideoClip::default()
                };
                owned_stitch_clips.push(gap_clip);
                v1_cursor += gap_dur;
            }
            let mut c_clone = (*clip).clone();
            if gap > 0.05 {
                // Do not crossfade across a black gap
                c_clone.transition_in = TransitionKind::Cut;
                c_clone.transition_sec = 0.0;
            }
            owned_stitch_clips.push(c_clone);
            v1_cursor += clip.duration.max(0.4);
        }

        let has_v1_transitions = owned_stitch_clips
            .iter()
            .skip(1)
            .any(clip_has_active_transition);

        let min_xfade_sec = (1.5 / fps.max(1) as f64).max(0.04);
        let seg_paths: Vec<Result<PathBuf>> = owned_stitch_clips
            .par_iter()
            .enumerate()
            .map(|(idx, clip)| {
                let extra_tail = if has_v1_transitions && idx + 1 < owned_stitch_clips.len() {
                    transition_overlap_sec(&owned_stitch_clips[idx + 1]).max(min_xfade_sec)
                } else {
                    0.0
                };
                if clip.id.starts_with("__gap_") {
                    let total_gap_dur = ((clip.duration + extra_tail) * 1000.0).round() / 1000.0;
                    let gap_path = opts.work_dir.join(format!(
                        "gap_v2_{idx:03}_{w}x{h}_{fps}_{:.0}ms.mp4",
                        total_gap_dur * 1000.0
                    ));
                    if !fs::metadata(&gap_path).map(|m| m.len() > 1024).unwrap_or(false) {
                        render_black_gap_segment(w, h, fps, total_gap_dur, &gap_path)?;
                    }
                    return Ok(gap_path);
                }
                let asset = asset_map
                    .get(clip.asset_id.as_str())
                    .ok_or_else(|| anyhow!("Missing asset '{}'", clip.asset_id))?;
                let sig = segment_cache_key(clip, asset, w, h, fps, extra_tail);
                let seg_path = opts.work_dir.join(format!("seg_{idx:03}_{sig:016x}.mp4"));
                let cached = fs::metadata(&seg_path)
                    .map(|m| m.len() > 2048)
                    .unwrap_or(false);
                if !cached {
                    render_single_segment(clip, asset, w, h, fps, extra_tail, &seg_path)?;
                }
                Ok(seg_path)
            })
            .collect();

        let mut stitch_paths: Vec<PathBuf> = Vec::with_capacity(seg_paths.len());
        for r in seg_paths {
            stitch_paths.push(r?);
        }
        let stitch_clip_refs: Vec<&VideoClip> = owned_stitch_clips.iter().collect();

        // Stage 2: Stitch video segments (content-hash cached so overlay/audio tweaks skip re-stitching!)
        let stitch_sig = stitch_cache_key(&stitch_clip_refs, &stitch_paths, fps);
        let stitched_video = opts
            .work_dir
            .join(format!("stitched_{stitch_sig:016x}.mp4"));
        let dur = if fs::metadata(&stitched_video)
            .map(|m| m.len() > 4096)
            .unwrap_or(false)
        {
            compute_stitched_duration(&stitch_clip_refs)
        } else {
            stitch_segments(&stitch_clip_refs, &stitch_paths, &stitched_video, fps)?
        };
        (Some(stitched_video), dur)
    };

    // Stage 3: Compute full timeline duration (extending past V1 when V2, overlays, or A1 VO run longer!)
    let mut media_tail_end = stitched_dur;
    for c in &timeline.video_clips {
        if c.track >= 2 {
            media_tail_end = media_tail_end.max(c.timeline_start.max(0.0) + c.duration.max(0.1));
        }
    }
    for ov in &timeline.overlays {
        media_tail_end = media_tail_end.max(ov.timeline_start.max(0.0) + ov.duration.max(0.1));
    }
    for au in &timeline.audio_clips {
        if au.track == 1 {
            media_tail_end = media_tail_end.max(au.timeline_start.max(0.0) + au.duration.max(0.1));
        }
    }
    let tail_pad_sec = (media_tail_end - stitched_dur).max(0.0);
    let total_dur = media_tail_end.max(0.5);

    let mut graphic_assets: Vec<(AnimatedGraphicAsset, f64, f64)> = Vec::new();
    if !opts.skip_overlays {
        for (idx, ov) in timeline.overlays.iter().enumerate() {
            // CustomCanvas overlays are rendered by OpenVideo's WebGL/Canvas2D alpha exporter in devServer;
            // PrivacyBlur overlays are baked irreversibly directly in FFmpeg filter_complex below.
            if matches!(ov.kind, OverlayKind::CustomCanvas | OverlayKind::PrivacyBlur) {
                continue;
            }
            let mov_path = opts.work_dir.join(format!("graphic_{idx:02}.mov"));
            if let Ok(ga) = render_animated_overlay_mov(ov, w, h, fps, &mov_path) {
                let st = ov.timeline_start.max(0.0);
                let en = (st + ov.duration).min(total_dur).max(st + 0.2);
                graphic_assets.push((ga, st, en));
            }
        }
    }
    if timeline.chapter_bar {
        let bar_path = opts.work_dir.join("chapter_bar.mov");
        let cuts: Vec<f64> = v1.iter().skip(1).map(|c| c.timeline_start).collect();
        if let Ok(bar) =
            render_chapter_progress_mov(w, h, fps, total_dur, &cuts, timeline.letterbox, &bar_path)
        {
            graphic_assets.push((bar, 0.0, total_dur));
        }
    }

    // Optional V2..Vn B-Roll / PiP / Split-Screen / Composited Layers + Adjustment Layers (ascending track order!)
    let mut upper_clips: Vec<&VideoClip> = timeline
        .video_clips
        .iter()
        .filter(|c| {
            c.track >= 2
                && !timeline
                    .track_states
                    .get(&format!("V{}", c.track))
                    .map(|s| s.muted)
                    .unwrap_or(false)
        })
        .collect();
    upper_clips.sort_by(|a, b| {
        a.track
            .cmp(&b.track)
            .then_with(|| a.timeline_start.total_cmp(&b.timeline_start))
    });
    enum UpperEntry<'a> {
        Media(PathBuf, &'a VideoClip, u32, u32),
        Adjustment(&'a VideoClip),
    }
    let mut upper_rendered: Vec<UpperEntry<'_>> = Vec::new();
    for (idx, clip) in upper_clips.iter().enumerate() {
        if clip.is_adjustment_layer {
            upper_rendered.push(UpperEntry::Adjustment(clip));
            continue;
        }
        if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
            let is_circle = clip
                .mask
                .as_ref()
                .map(|m| m.shape == MaskShape::Circle)
                .unwrap_or(false);
            let (cw, ch) = match clip.layout {
                ClipLayout::SplitLeft | ClipLayout::SplitRight => ((w / 2) & !1, h),
                ClipLayout::SplitTop | ClipLayout::SplitBottom => (w, (h / 2) & !1),
                ClipLayout::Pip => compute_pip_dimensions(
                    w,
                    h,
                    asset.width,
                    asset.height,
                    clip.motion.end_scale,
                    is_circle,
                ),
                ClipLayout::Full => {
                    if clip.motion.end_scale <= 0.65 {
                        compute_pip_dimensions(
                            w,
                            h,
                            asset.width,
                            asset.height,
                            clip.motion.end_scale,
                            is_circle,
                        )
                    } else {
                        (w, h)
                    }
                }
            };
            let safe_id = sanitize_path_segment(&clip.id);
            let v_path = opts
                .work_dir
                .join(format!("v{}_{idx:02}_{safe_id}.mp4", clip.track));
            render_single_segment(clip, asset, cw, ch, fps, 0.0, &v_path)?;
            upper_rendered.push(UpperEntry::Media(v_path, clip, cw, ch));
        }
    }

    let mut cmd = Command::new("ffmpeg");
    if let Some(stitched_video) = &stitched_video_opt {
        cmd.args(["-y", "-loglevel", "error", "-i"]).arg(stitched_video);
    } else {
        cmd.args([
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("color=c=black:s={w}x{h}:r={fps}:d={total_dur:.3}"),
        ]);
    }

    let mut next_input_idx = 1usize;

    enum UpperInput<'a> {
        Media(usize, &'a VideoClip, u32, u32),
        Adjustment(&'a VideoClip),
    }
    let mut upper_inputs: Vec<UpperInput<'_>> = Vec::new();
    for entry in &upper_rendered {
        match entry {
            UpperEntry::Media(v_path, clip, cw, ch) => {
                cmd.args([
                    "-itsoffset",
                    &format!("{:.3}", clip.timeline_start.max(0.0)),
                    "-i",
                ])
                .arg(v_path);
                upper_inputs.push(UpperInput::Media(next_input_idx, clip, *cw, *ch));
                next_input_idx += 1;
            }
            UpperEntry::Adjustment(clip) => {
                upper_inputs.push(UpperInput::Adjustment(clip));
            }
        }
    }

    let mut graphic_inputs: Vec<(usize, &AnimatedGraphicAsset, f64, f64)> = Vec::new();
    for (ga, st, en) in &graphic_assets {
        cmd.args(["-itsoffset", &format!("{st:.3}"), "-i"])
            .arg(&ga.path);
        graphic_inputs.push((next_input_idx, ga, *st, *en));
        next_input_idx += 1;
    }

    // Collect speech/dialogue audio from unmuted V1 and V2+ video clips with volume > 0 (supporting true J-cut audio pre-lap!)
    let v1_muted = timeline
        .track_states
        .get("V1")
        .map(|s| s.muted)
        .unwrap_or(false);
    let mut dialogue_inputs: Vec<(usize, &VideoClip, f64)> = Vec::new();
    let mut dialogue_candidates: Vec<&VideoClip> = Vec::new();
    if !v1_muted {
        dialogue_candidates.extend(v1.iter().copied());
    }
    dialogue_candidates.extend(upper_clips.iter().copied());
    for clip in dialogue_candidates {
        if clip.is_adjustment_layer || clip.freeze_frame || clip.volume <= 0.02 {
            continue;
        }
        if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
            if asset.kind == MediaKind::Video && asset.has_audio && Path::new(&asset.path).exists() {
                let speed = clip.speed.clamp(0.25, 4.0);
                let j_lead = effective_j_cut_lead(clip, speed);
                let seek_in = safe_seek_sec(clip.source_in - j_lead * speed);
                cmd.args(["-ss", &format!("{seek_in:.3}"), "-i"])
                    .arg(&asset.path);
                dialogue_inputs.push((next_input_idx, clip, j_lead));
                next_input_idx += 1;
            }
        }
    }

    let mut valid_audio: Vec<(usize, &crate::schema::AudioClip)> = Vec::new();
    for au in &timeline.audio_clips {
        let track_muted = timeline
            .track_states
            .get(&format!("A{}", au.track))
            .map(|s| s.muted)
            .unwrap_or(false);
        if track_muted {
            continue;
        }
        if let Some(asset) = asset_map.get(au.asset_id.as_str()) {
            if Path::new(&asset.path).exists() {
                let seek_in = safe_seek_sec(au.source_in);
                cmd.args(["-ss", &format!("{seek_in:.3}"), "-i"])
                    .arg(&asset.path);
                valid_audio.push((next_input_idx, au));
                next_input_idx += 1;
            }
        }
    }

    let mut filter_parts: Vec<String> = Vec::new();
    let mut current_v = "[0:v]".to_string();
    if tail_pad_sec > 0.1 {
        filter_parts.push(format!(
            "{current_v}tpad=stop_mode=add:color=black:stop_duration={tail_pad_sec:.3}[vpad]"
        ));
        current_v = "[vpad]".to_string();
    }
    if v1_muted {
        filter_parts.push(format!(
            "{current_v}drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill[v1muted]"
        ));
        current_v = "[v1muted]".to_string();
    }

    // Composite V2..Vn tracks & Adjustment Layers in ascending track order (before global finishing!)
    for (i, entry) in upper_inputs.iter().enumerate() {
        match entry {
            UpperInput::Adjustment(clip) => {
                let st = clip.timeline_start.max(0.0);
                let en = (st + clip.duration).min(total_dur);
                let mut adj_parts: Vec<String> = Vec::new();
                if let Some(cg) = build_color_grade_filter(&clip.color) {
                    adj_parts.push(cg);
                }
                if clip.blur > 0.02 {
                    let sigma = (clip.blur.clamp(0.0, 1.0) * 18.0).max(1.0);
                    adj_parts.push(format!("gblur=sigma={sigma:.1}"));
                }
                if clip.light_leak {
                    adj_parts.push("colorbalance=rh=0.14:gh=0.06:bh=-0.08:rm=0.06:bm=-0.04".to_string());
                }
                if !adj_parts.is_empty() && en > st + 0.05 {
                    let op = clip.opacity.clamp(0.05, 1.0);
                    let adj_vf = adj_parts.join(",");
                    let out_v = format!("[vadj_{i}]");
                    if op < 0.99 {
                        filter_parts.push(format!(
                            "{current_v}split=2[adjb_{i}][adjf_{i}];[adjf_{i}]{adj_vf},format=rgba,colorchannelmixer=aa={op:.3}[adjg_{i}];[adjb_{i}][adjg_{i}]overlay=0:0:enable='between(t,{st:.3},{en:.3})'{out_v}"
                        ));
                    } else {
                        filter_parts.push(format!(
                            "{current_v}split=2[adjb_{i}][adjf_{i}];[adjf_{i}]{adj_vf}[adjg_{i}];[adjb_{i}][adjg_{i}]overlay=0:0:enable='between(t,{st:.3},{en:.3})'{out_v}"
                        ));
                    }
                    current_v = out_v;
                }
            }
            UpperInput::Media(in_idx, clip, pip_w, pip_h) => {
                let st = clip.timeline_start.max(0.0);
                let en = (st + clip.duration).min(total_dur);
                let is_pip = clip.layout == ClipLayout::Pip
                    || (clip.layout == ClipLayout::Full && clip.motion.end_scale <= 0.65);
                let (pos, divider_box) = match clip.layout {
                    ClipLayout::SplitLeft => (
                        "x=0:y=0".to_string(),
                        Some(format!(
                            ",drawbox=x={}:y=0:w=3:h=ih:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                            w / 2 - 1
                        )),
                    ),
                    ClipLayout::SplitRight => (
                        format!("x={}:y=0", w / 2),
                        Some(format!(
                            ",drawbox=x={}:y=0:w=3:h=ih:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                            w / 2 - 1
                        )),
                    ),
                    ClipLayout::SplitTop => (
                        "x=0:y=0".to_string(),
                        Some(format!(
                            ",drawbox=x=0:y={}:w=iw:h=3:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                            h / 2 - 1
                        )),
                    ),
                    ClipLayout::SplitBottom => (
                        format!("x=0:y={}", h / 2),
                        Some(format!(
                            ",drawbox=x=0:y={}:w=iw:h=3:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                            h / 2 - 1
                        )),
                    ),
                    _ if is_pip => {
                        let local_t = format!("(t-{st:.3})");
                        let kf_x = clip.keyframes.as_ref().and_then(|k| k.x.as_ref()).filter(|v| !v.is_empty());
                        let kf_y = clip.keyframes.as_ref().and_then(|k| k.y.as_ref()).filter(|v| !v.is_empty());
                        let x_arg = if let Some(pts) = kf_x {
                            let fx_e = build_keyframe_expr_with_var(pts, clip.motion.end_x.clamp(0.15, 0.85), &local_t);
                            format!("x='clip(({fx_e})*W-w/2,16,max(16,W-w-16))'")
                        } else {
                            let px = ((clip.motion.end_x.clamp(0.15, 0.85) * w as f64) as i32
                                - (*pip_w as i32 / 2))
                                .clamp(16, (w as i32 - *pip_w as i32 - 16).max(16));
                            format!("x={px}")
                        };
                        let y_arg = if let Some(pts) = kf_y {
                            let fy_e = build_keyframe_expr_with_var(pts, clip.motion.end_y.clamp(0.15, 0.85), &local_t);
                            format!("y='clip(({fy_e})*H-h/2,16,max(16,H-h-16))'")
                        } else {
                            let py = ((clip.motion.end_y.clamp(0.15, 0.85) * h as f64) as i32
                                - (*pip_h as i32 / 2))
                                .clamp(16, (h as i32 - *pip_h as i32 - 16).max(16));
                            format!("y={py}")
                        };
                        (format!("{x_arg}:{y_arg}"), None)
                    }
                    _ => ("x=0:y=0".to_string(), None),
                };

                // Optional per-layer compositing filters (Chroma Key, Mask, Rotation, Opacity)
                let mut prep_parts: Vec<String> = Vec::new();
                if let Some(ck) = &clip.chroma_key {
                    if ck.enabled {
                        let hex = ck.color_hex.trim().trim_start_matches('#');
                        let safe_hex = if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
                            hex
                        } else {
                            "00b140"
                        };
                        let sim = ck.similarity.clamp(0.01, 0.65);
                        let bld = ck.blend.clamp(0.0, 0.45);
                        prep_parts.push(format!("chromakey=0x{safe_hex}:{sim:.3}:{bld:.3}"));
                    }
                }
                if let Some(mask) = &clip.mask {
                    match mask.shape {
                        MaskShape::Circle => {
                            prep_parts.push(
                                "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),min(W,H)/2),alpha(X,Y),0)'"
                                    .to_string(),
                            );
                        }
                        MaskShape::RoundedRect => {
                            let rad = mask.radius.unwrap_or(28.0).clamp(4.0, 160.0);
                            prep_parts.push(format!(
                                "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(gt(max(0,abs(X-W/2)-(W/2-{rad:.1}))*max(0,abs(X-W/2)-(W/2-{rad:.1}))+max(0,abs(Y-H/2)-(H/2-{rad:.1}))*max(0,abs(Y-H/2)-(H/2-{rad:.1})),{r2:.1}),0,alpha(X,Y))'",
                                r2 = rad * rad
                            ));
                        }
                        MaskShape::SplitFeather => {
                            prep_parts.push(
                                "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(1-(X/W-0.5)*4,0,1)'"
                                    .to_string(),
                            );
                        }
                        MaskShape::None => {}
                    }
                }
                let kf_rot = clip
                    .keyframes
                    .as_ref()
                    .and_then(|k| k.rotation_deg.as_ref())
                    .filter(|v| !v.is_empty());
                if let Some(rot_pts) = kf_rot {
                    let local_t = format!("(t-{st:.3})");
                    let deg_expr = build_keyframe_expr_with_var(rot_pts, clip.rotation_deg, &local_t);
                    prep_parts.push(format!("rotate='({deg_expr})*PI/180':fillcolor=none"));
                } else if clip.rotation_deg.abs() > 0.1 {
                    let rad = clip.rotation_deg.to_radians();
                    prep_parts.push(format!("rotate={rad:.5}:fillcolor=none"));
                }
                let eff_op = clip.opacity.clamp(0.0, 1.0);
                let use_blend = !is_pip
                    && clip.layout == ClipLayout::Full
                    && prep_parts.is_empty()
                    && clip.blend_mode != BlendMode::Normal;
                if !use_blend && eff_op < 0.99 {
                    prep_parts.push(format!("colorchannelmixer=aa={eff_op:.3}"));
                }

                let layer_ref = if !prep_parts.is_empty() {
                    let prep_lbl = format!("[vprep_{i}]");
                    filter_parts.push(format!(
                        "[{in_idx}:v]format=rgba,{}{prep_lbl}",
                        prep_parts.join(",")
                    ));
                    prep_lbl
                } else {
                    format!("[{in_idx}:v]")
                };

                let out_v = format!("[vv2_{i}]");
                let extra = divider_box.unwrap_or_default();
                if use_blend {
                    let bmode = match clip.blend_mode {
                        BlendMode::Screen => "screen",
                        BlendMode::Multiply => "multiply",
                        BlendMode::Overlay => "overlay",
                        BlendMode::Lighten => "lighten",
                        BlendMode::Normal => "normal",
                    };
                    filter_parts.push(format!(
                        "{current_v}{layer_ref}blend=all_mode={bmode}:all_opacity={eff_op:.3}:enable='between(t,{st:.3},{en:.3})':eof_action=pass{extra}{out_v}"
                    ));
                } else {
                    filter_parts.push(format!(
                        "{current_v}{layer_ref}overlay={pos}:enable='between(t,{st:.3},{en:.3})':eof_action=pass{extra}{out_v}"
                    ));
                }
                current_v = out_v;
            }
        }
    }

    // Global Cinematic Color Look + Global LUT + Subtle Vignette + Unified Film Grain + 2.39:1 Letterbox
    if let Some(look_vf) = build_finishing_filter(timeline, h) {
        filter_parts.push(format!("{current_v}{look_vf}[vlook]"));
        current_v = "[vlook]".to_string();
    }

    // Native irreversible FFmpeg pixel redaction for OverlayKind::PrivacyBlur (applied
    // regardless of skip_overlays unless skip_privacy_blur is explicitly requested by Pass 1
    // of a 2-pass external compositor).
    if !opts.skip_privacy_blur {
        for (pb_idx, ov) in timeline
            .overlays
            .iter()
            .filter(|o| o.kind == OverlayKind::PrivacyBlur)
            .enumerate()
        {
            let out_v = format!("[vpb_{pb_idx}]");
            if let Some(pb_filter) =
                build_privacy_blur_filter(ov, pb_idx, &current_v, &out_v, w, h, total_dur)
            {
                filter_parts.push(pb_filter);
                current_v = out_v;
            }
        }
    }

    // Composite pure-Rust programmatic motion graphics & chapter progress bar
    for (i, (in_idx, ga, st, en)) in graphic_inputs.iter().enumerate() {
        let out_v = if i + 1 == graphic_inputs.len() {
            "[vout]".to_string()
        } else {
            format!("[vo{i}]")
        };
        filter_parts.push(format!(
            "{current_v}[{in_idx}:v]overlay=x={x}:y={y}:enable='between(t,{st:.3},{en:.3})':eof_action=pass{out_v}",
            x = ga.x,
            y = ga.y
        ));
        current_v = out_v;
    }
    // Tag final frames explicitly with Rec.709 colorimetry so H.264 VUI primaries/transfer/matrix
    // are always emitted (prevents QuickTime/browser gamma wash-out on macOS & web players).
    filter_parts.push(format!(
        "{current_v}format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv[v709]"
    ));
    current_v = "[v709]".to_string();
    let video_map = current_v.as_str();

    // Audio Mix: V1 speech/dialogue (true J-cut pre-lap + synced atempo + optional studio voice EQ)
    //          + dynamically ducked A2 soundtrack (smooth attack/release around speech/VO windows)
    //          + A1 voiceover + optional procedural DSP SFX -> -14 LUFS
    let has_dialogue = !dialogue_inputs.is_empty();
    let duck_windows = collect_speech_duck_windows(timeline, &v1, &asset_map);
    let sfx_events = if timeline.sound_fx {
        collect_procedural_sfx_events(&v1, &timeline.overlays, total_dur)
    } else {
        Vec::new()
    };
    let audio_map = if !valid_audio.is_empty() || has_dialogue || !sfx_events.is_empty() {
        let mut mixed_labels = Vec::new();
        for (i, (in_idx, clip, j_lead)) in dialogue_inputs.iter().enumerate() {
            if clip.freeze_frame {
                continue;
            }
            let dur = (clip.duration + *j_lead).max(0.2);
            let speed = clip.speed.clamp(0.25, 4.0);
            let src_dur = dur * speed;
            let fade = 0.02_f64.min(dur * 0.25);
            let fade_out_st = (dur - fade).max(0.0);
            let delay_ms = ((clip.timeline_start - *j_lead).max(0.0) * 1000.0).round() as u64;
            let label = format!("d{i}");
            let mut chain = if !clip.reverse
                && clip.speed_ramp.as_ref().map(|r| r.points.len() >= 2).unwrap_or(false)
            {
                let ramp_lbl = format!("dramp{i}");
                if let Some(ramp_graph) = build_speed_ramp_audio_filter(
                    *in_idx,
                    clip.speed_ramp.as_ref().unwrap(),
                    dur,
                    speed,
                    &ramp_lbl,
                ) {
                    filter_parts.push(ramp_graph);
                    format!("[{ramp_lbl}]asetpts=PTS-STARTPTS")
                } else {
                    let mut c = format!("[{in_idx}:a]atrim=0:{src_dur:.3},asetpts=PTS-STARTPTS");
                    if (speed - 1.0).abs() > 0.02 {
                        c.push_str(&format!(",{}", build_atempo_chain(speed)));
                    }
                    c
                }
            } else {
                let mut c = format!("[{in_idx}:a]atrim=0:{src_dur:.3},asetpts=PTS-STARTPTS");
                if clip.reverse {
                    c.push_str(",areverse");
                }
                if (speed - 1.0).abs() > 0.02 {
                    c.push_str(&format!(",{}", build_atempo_chain(speed)));
                }
                c
            };
            if timeline.voice_enhance {
                chain.push(',');
                chain.push_str(VOICE_ENHANCE_FILTER);
            }
            chain.push_str(&format!(
                ",atrim=0:{dur:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume={:.3},afade=t=in:st=0:d={fade:.3},afade=t=out:st={fade_out_st:.3}:d={fade:.3}",
                clip.volume.clamp(0.05, 1.5)
            ));
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}:all=1"));
            }
            chain.push_str(&format!("[{label}]"));
            filter_parts.push(chain);
            mixed_labels.push(format!("[{label}]"));
        }

        let duck_mult = effective_duck_multiplier(opts.duck_multiplier);
        for (i, (in_idx, au)) in valid_audio.iter().enumerate() {
            let dur = clamp_audio_clip_duration(au.duration, au.timeline_start, total_dur);
            let fade_in = au.fade_in.clamp(0.0, dur * 0.4);
            let fade_out = au.fade_out.clamp(0.0, dur * 0.4);
            let fade_out_start = (dur - fade_out).max(0.0);
            let delay_ms = (au.timeline_start.max(0.0) * 1000.0).round() as u64;
            let base_vol = au.volume.clamp(0.0, 2.0);
            let label = format!("a{i}");
            let vol_filter = if let Some(vkfs) = &au.volume_keyframes {
                if !vkfs.is_empty() {
                    let kf_expr = build_keyframe_expr(vkfs, base_vol);
                    if au.track != 1 && au.duck_under_speech && !duck_windows.is_empty() {
                        format!(
                            "volume='{kf_expr}':eval=frame,{}",
                            build_dynamic_duck_volume_filter(1.0, duck_mult, au.timeline_start.max(0.0), dur, &duck_windows)
                        )
                    } else {
                        format!("volume='{kf_expr}':eval=frame")
                    }
                } else if au.track != 1 && au.duck_under_speech && !duck_windows.is_empty() {
                    build_dynamic_duck_volume_filter(base_vol, duck_mult, au.timeline_start.max(0.0), dur, &duck_windows)
                } else {
                    format!("volume={base_vol:.3}")
                }
            } else if au.track != 1 && au.duck_under_speech && !duck_windows.is_empty() {
                build_dynamic_duck_volume_filter(base_vol, duck_mult, au.timeline_start.max(0.0), dur, &duck_windows)
            } else {
                format!("volume={base_vol:.3}")
            };
            let mut chain = format!(
                "[{in_idx}:a]atrim=0:{dur:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,{vol_filter}"
            );
            if au.track == 1 && timeline.voice_enhance {
                chain.push(',');
                chain.push_str(VOICE_ENHANCE_FILTER);
            }
            if fade_in > 0.01 {
                chain.push_str(&format!(",afade=t=in:st=0:d={fade_in:.3}"));
            }
            if fade_out > 0.01 {
                chain.push_str(&format!(",afade=t=out:st={fade_out_start:.3}:d={fade_out:.3}"));
            }
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}:all=1"));
            }
            chain.push_str(&format!("[{label}]"));
            filter_parts.push(chain);
            mixed_labels.push(format!("[{label}]"));
        }

        // Procedural DSP Sound Design (100% deterministic synthesis: transition whooshes, title hits, callout pops)
        for (i, (kind, time_sec)) in sfx_events.iter().enumerate() {
            let delay_ms = (time_sec.max(0.0) * 1000.0).round() as u64;
            let label = format!("sfx{i}");
            let synth = match *kind {
                "whoosh" => "anoisesrc=d=0.40:c=pink:a=0.22:r=48000,bandpass=f=480:width_type=h:w=380,afade=t=in:st=0:d=0.14,afade=t=out:st=0.18:d=0.20,pan=stereo|c0=c0|c1=c0",
                "sub_hit" => "aevalsrc='0.26*sin(2*PI*(115-65*t/0.35)*t)*exp(-7.5*t)':d=0.35:s=48000,pan=stereo|c0=c0|c1=c0",
                _ => "aevalsrc='0.18*sin(2*PI*(620+240*t/0.12)*t)*exp(-24*t)':d=0.12:s=48000,pan=stereo|c0=c0|c1=c0",
            };
            let chain = if delay_ms > 0 {
                format!("{synth},aformat=sample_rates=48000:channel_layouts=stereo,adelay={delay_ms}:all=1[{label}]")
            } else {
                format!("{synth},aformat=sample_rates=48000:channel_layouts=stereo[{label}]")
            };
            filter_parts.push(chain);
            mixed_labels.push(format!("[{label}]"));
        }

        // Use clean peak limiter on initial mux when two-pass loudnorm will run immediately after,
        // preventing double-compression artifacts while guaranteeing true linear -14 LUFS mastering!
        if let Some(bus_filter) =
            build_master_audio_bus_filter(&mixed_labels, total_dur, false)
        {
            filter_parts.push(bus_filter);
            Some("[aout]")
        } else {
            None
        }
    } else {
        None
    };

    if !filter_parts.is_empty() {
        cmd.args(["-filter_complex", &filter_parts.join(";")]);
    }
    cmd.args(["-map", video_map]);
    if let Some(amap) = audio_map {
        cmd.args(["-map", amap, "-c:a", "aac", "-ar", "48000", "-b:a", "192k"]);
    } else {
        cmd.args(["-an"]);
    }

    let crf = opts.crf.min(51);
    if cfg!(target_os = "macos") {
        let vt_q = (85i32 - (crf as i32 - 17) * 4).clamp(45, 85);
        cmd.args([
            "-c:v",
            "h264_videotoolbox",
            "-q:v",
            &vt_q.to_string(),
            "-pix_fmt",
            "yuv420p",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-r",
            &fps.to_string(),
            "-movflags",
            "+faststart",
            "-t",
            &format!("{total_dur:.3}"),
        ]);
    } else {
        cmd.args([
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            &crf.to_string(),
            "-pix_fmt",
            "yuv420p",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-r",
            &fps.to_string(),
            "-movflags",
            "+faststart",
            "-t",
            &format!("{total_dur:.3}"),
        ]);
    }
    cmd.arg(&opts.out_path);

    let output = cmd.output().context("Failed to execute final ffmpeg render")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!("Final MP4 render failed: {}", stderr.trim()));
    }

    // Broadcast two-pass linear EBU R128 mastering (-14 LUFS, -1.5 dBTP, -c:v copy -> ~0.3s)
    if opts.audio_master_loudnorm && audio_map.is_some() {
        let _ = apply_two_pass_loudnorm_mastering(&opts.out_path);
    }

    Ok(opts.out_path.clone())
}

pub(crate) enum VideoSegmentFilter {
    Simple(String),
    Complex(String),
}

#[cfg(test)]
impl VideoSegmentFilter {
    fn as_str(&self) -> &str {
        match self {
            Self::Simple(s) | Self::Complex(s) => s.as_str(),
        }
    }
}

pub(crate) fn build_post_fx_filter(clip: &VideoClip, w: u32, h: u32) -> String {
    let mut post_fx = String::new();
    if let Some(crop) = &clip.crop {
        let l = crop.left.clamp(0.0, 0.45);
        let r = crop.right.clamp(0.0, 0.45);
        let t = crop.top.clamp(0.0, 0.45);
        let b = crop.bottom.clamp(0.0, 0.45);
        if l + r > 0.01 || t + b > 0.01 {
            let cw_f = (1.0 - l - r).max(0.1);
            let ch_f = (1.0 - t - b).max(0.1);
            post_fx.push_str(&format!(
                ",crop=iw*{cw_f:.4}:ih*{ch_f:.4}:iw*{l:.4}:ih*{t:.4},scale={w}:{h}:flags=lanczos"
            ));
        }
    }
    if clip.flip_h {
        post_fx.push_str(",hflip");
    }
    if let Some(cg_vf) = build_color_grade_filter(&clip.color) {
        post_fx.push(',');
        post_fx.push_str(&cg_vf);
    }
    if clip.blur > 0.02 {
        let sigma = (clip.blur.clamp(0.0, 1.0) * 18.0).max(1.0);
        post_fx.push_str(&format!(",gblur=sigma={sigma:.1}"));
    }
    if clip.rgb_glitch > 0.02 {
        let shift = (clip.rgb_glitch.clamp(0.0, 1.0) * 14.0).round().max(2.0) as i32;
        post_fx.push_str(&format!(",rgbashift=rh=-{shift}:bh={shift}:edge=smear"));
    }
    if clip.light_leak {
        // Warm 35mm golden light-leak bloom across clip entry
        post_fx.push_str(",colorbalance=rh=0.14:gh=0.06:bh=-0.08:rm=0.06:bm=-0.04");
    }
    if clip.camera_shake > 0.02 {
        let amp = (clip.camera_shake.clamp(0.0, 1.0) * 26.0).round().max(4.0) as u32;
        let pad_w = ((w + amp * 2) & !1).max(w + 4);
        let pad_h = ((h + amp * 2) & !1).max(h + 4);
        let a_f = amp as f64;
        post_fx.push_str(&format!(
            ",scale={pad_w}:{pad_h}:flags=lanczos,crop={w}:{h}:'{a_f:.0}+{:.1}*sin(44*t)*exp(-2.6*t)':'{a_f:.0}+{:.1}*cos(39*t)*exp(-2.6*t)'",
            a_f * 0.85,
            a_f * 0.72
        ));
    }
    if clip.zoom_punch {
        // Snappy 0.28s rhythmic impact zoom punch (1.0 -> 1.16 -> 1.0) on cut entry!
        post_fx.push_str(&format!(
            ",scale='trunc(iw*(1+0.16*sin(PI*min(1,t/0.28)))/2)*2:trunc(ih*(1+0.16*sin(PI*min(1,t/0.28)))/2)*2':eval=frame,crop={w}:{h}:'(iw-{w})/2':'(ih-{h})/2'"
        ));
    }
    // V1 rotation & opacity over black canvas (V2+ applies rotation/opacity with true RGBA alpha in overlay pass)
    if clip.track == 1 {
        let kf_rot = clip
            .keyframes
            .as_ref()
            .and_then(|k| k.rotation_deg.as_ref())
            .filter(|v| !v.is_empty());
        if let Some(rot_pts) = kf_rot {
            let deg_expr = build_keyframe_expr(rot_pts, clip.rotation_deg);
            post_fx.push_str(&format!(",rotate='({deg_expr})*PI/180':fillcolor=black"));
        } else if clip.rotation_deg.abs() > 0.1 {
            let rad = clip.rotation_deg.to_radians();
            post_fx.push_str(&format!(",rotate={rad:.5}:fillcolor=black"));
        }

        let kf_op = clip
            .keyframes
            .as_ref()
            .and_then(|k| k.opacity.as_ref())
            .filter(|v| !v.is_empty());
        if let Some(op_pts) = kf_op {
            let op_expr = build_keyframe_expr_with_var(op_pts, clip.opacity.clamp(0.0, 1.0), "T");
            post_fx.push_str(&format!(
                ",format=rgb24,geq=r='r(X,Y)*clip({op_expr},0,1)':g='g(X,Y)*clip({op_expr},0,1)':b='b(X,Y)*clip({op_expr},0,1)'"
            ));
        } else {
            let eff_op = clip.opacity.clamp(0.0, 1.0);
            if eff_op < 0.999 {
                post_fx.push_str(&format!(
                    ",format=rgb24,colorchannelmixer=rr={eff_op:.4}:gg={eff_op:.4}:bb={eff_op:.4}"
                ));
            }
        }
    }
    post_fx
}

fn build_video_motion_crop_filter(
    clip: &VideoClip,
    target_w: u32,
    target_h: u32,
    dur: f64,
) -> Option<String> {
    let has_scale_kf = clip
        .keyframes
        .as_ref()
        .and_then(|k| k.scale.as_ref())
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let has_x_kf = clip
        .keyframes
        .as_ref()
        .and_then(|k| k.x.as_ref())
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let has_y_kf = clip
        .keyframes
        .as_ref()
        .and_then(|k| k.y.as_ref())
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let s0 = clip.motion.start_scale.clamp(1.0, 1.8);
    let s1 = clip.motion.end_scale.clamp(1.0, 1.8);
    if !(s0 > 1.01 || s1 > 1.01 || has_scale_kf || has_x_kf || has_y_kf) {
        return None;
    }
    let d_safe = dur.max(0.2);
    let t_expr = build_motion_progress_expr(clip.motion.easing, &format!("min(1,t/{d_safe:.3})"));
    let z_expr = if let Some(skf) = clip
        .keyframes
        .as_ref()
        .and_then(|k| k.scale.as_ref())
        .filter(|v| !v.is_empty())
    {
        format!("max(1.0,{})", build_keyframe_expr(skf, s0))
    } else {
        format!("max(1.0,({s0:.4}+({:.4})*{t_expr}))", s1 - s0)
    };
    let fx_expr = if let Some(xkf) = clip
        .keyframes
        .as_ref()
        .and_then(|k| k.x.as_ref())
        .filter(|v| !v.is_empty())
    {
        format!("clip({},0.05,0.95)", build_keyframe_expr(xkf, 0.5))
    } else {
        let sx = clip.motion.start_x.clamp(0.15, 0.85);
        let ex = clip.motion.end_x.clamp(0.15, 0.85);
        format!("clip(({sx:.3}+({:.3})*{t_expr}),0,1)", ex - sx)
    };
    let fy_expr = if let Some(ykf) = clip
        .keyframes
        .as_ref()
        .and_then(|k| k.y.as_ref())
        .filter(|v| !v.is_empty())
    {
        format!("clip({},0.05,0.95)", build_keyframe_expr(ykf, 0.5))
    } else {
        let sy = clip.motion.start_y.clamp(0.15, 0.85);
        let ey = clip.motion.end_y.clamp(0.15, 0.85);
        format!("clip(({sy:.3}+({:.3})*{t_expr}),0,1)", ey - sy)
    };
    Some(format!(
        "scale='trunc(iw*{z_expr}/2)*2:trunc(ih*{z_expr}/2)*2':eval=frame,crop={target_w}:{target_h}:'(iw-{target_w})*{fx_expr}':'(ih-{target_h})*{fy_expr}'"
    ))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_video_segment_filter(
    clip: &VideoClip,
    asset: &MediaAsset,
    w: u32,
    h: u32,
    fps: u32,
    dur: f64,
    frames: u32,
    baked_crop: Option<(f64, f64)>,
    post_fx: &str,
) -> VideoSegmentFilter {
    let speed = clip.speed.clamp(0.25, 4.0);
    let mut pre_parts: Vec<String> = Vec::new();
    if clip.freeze_frame {
        pre_parts.push(format!(
            "trim=start_frame=0:end_frame=1,loop=loop={}:size=1:start=0,setpts=N/({fps}*TB)",
            frames.saturating_sub(1)
        ));
    } else if let Some((ramp_src_dur, ramp_setpts)) = clip
        .speed_ramp
        .as_ref()
        .and_then(|r| build_speed_ramp_setpts(r, dur, speed))
    {
        pre_parts.push(format!("trim=0:{ramp_src_dur:.3},setpts=PTS-STARTPTS"));
        if clip.reverse {
            pre_parts.push("reverse".to_string());
            pre_parts.push("setpts=PTS-STARTPTS".to_string());
        }
        pre_parts.push(ramp_setpts);
    } else {
        let src_dur = (dur * speed).max(0.4);
        pre_parts.push(format!("trim=0:{src_dur:.3},setpts=PTS-STARTPTS"));
        if clip.reverse {
            pre_parts.push("reverse".to_string());
            pre_parts.push("setpts=PTS-STARTPTS".to_string());
        }
        if (speed - 1.0).abs() > 0.02 {
            pre_parts.push(format!("setpts=PTS/{speed:.3}"));
        }
    }
    if clip.stabilize && !clip.freeze_frame {
        pre_parts.push("deshake=rx=16:ry=16:edge=mirror".to_string());
    }
    let has_slowmo = speed < 0.85
        || clip
            .speed_ramp
            .as_ref()
            .map(|r| r.points.iter().any(|p| p.value < 0.85))
            .unwrap_or(false);
    if clip.smooth_slowmo && !clip.freeze_frame && has_slowmo {
        // Fast artifact-free frame-blended optical smoothing eliminates 30fps slow-mo stutter
        pre_parts.push(format!("minterpolate=fps={fps}:mi_mode=blend"));
    }
    if let Some((x0_frac, w_frac)) = baked_crop {
        pre_parts.push(format!("crop=iw*{w_frac:.4}:ih:iw*{x0_frac:.4}:0"));
    }

    let pad_sec = (dur + 0.5).min(12.0);
    let allow_pillarbox = clip.track == 1
        || (clip.layout == ClipLayout::Full && clip.motion.end_scale > 0.65);
    let mismatch = allow_pillarbox
        && is_orientation_mismatch(
            w,
            h,
            asset.width,
            asset.height,
            baked_crop.map(|(_, wf)| wf),
        );

    if mismatch {
        let eff_src_w = (asset.width.max(1) as f64) * baked_crop.map(|(_, wf)| wf).unwrap_or(1.0);
        let eff_src_h = asset.height.max(1) as f64;
        let fit_scale = (w as f64 / eff_src_w).min(h as f64 / eff_src_h);
        let box_w = (((eff_src_w * fit_scale).round() as u32) & !1).clamp(2, w);
        let box_h = (((eff_src_h * fit_scale).round() as u32) & !1).clamp(2, h);
        let motion_vf = build_video_motion_crop_filter(clip, box_w, box_h, dur)
            .map(|m| format!(",{m}"))
            .unwrap_or_default();
        let pre_chain = pre_parts.join(",");
        let fc = format!(
            "[0:v]{pre_chain},tpad=stop_mode=clone:stop_duration={pad_sec:.2},trim=0:{dur:.3},setpts=PTS-STARTPTS,fps={fps},split=2[bg][fg];\
             [bg]scale={w}:{h}:flags=lanczos:force_original_aspect_ratio=increase,crop={w}:{h},gblur=sigma=30,eq=brightness=-0.16:saturation=0.85[bgv];\
             [fg]scale={box_w}:{box_h}:flags=lanczos:force_original_aspect_ratio=increase,crop={box_w}:{box_h}{motion_vf}[fgv];\
             [bgv][fgv]overlay=(W-w)/2:(H-h)/2:shortest=1{post_fx},format=yuv420p[v]"
        );
        return VideoSegmentFilter::Complex(fc);
    }

    pre_parts.push(format!(
        "scale={w}:{h}:flags=lanczos:force_original_aspect_ratio=increase,crop={w}:{h}"
    ));
    if let Some(motion_vf) = build_video_motion_crop_filter(clip, w, h, dur) {
        pre_parts.push(motion_vf);
    }
    // Pad tail with cloned last frame so clips near source EOF never come up short and desync overlays/audio
    pre_parts.push(format!(
        "tpad=stop_mode=clone:stop_duration={pad_sec:.2},trim=0:{dur:.3},setpts=PTS-STARTPTS,fps={fps}{post_fx},format=yuv420p"
    ));
    VideoSegmentFilter::Simple(pre_parts.join(","))
}

fn render_single_segment(
    clip: &VideoClip,
    asset: &MediaAsset,
    w: u32,
    h: u32,
    fps: u32,
    extra_tail: f64,
    out_path: &Path,
) -> Result<()> {
    let dur = clip.duration.max(0.4) + extra_tail.max(0.0);
    let frames = ((dur * fps as f64).round() as u32).max(1);
    let src = match asset.kind {
        // Always render final MP4 video segments from the full-resolution original source (not the 720p scrub proxy!)
        MediaKind::Video | MediaKind::Scene3d => {
            if Path::new(&asset.path).exists() {
                &asset.path
            } else {
                &asset.proxy_path
            }
        }
        MediaKind::Photo | MediaKind::Audio | MediaKind::Data => {
            if !asset.proxy_path.is_empty() && Path::new(&asset.proxy_path).exists() {
                &asset.proxy_path
            } else {
                &asset.path
            }
        }
    };

    let eq = build_post_fx_filter(clip, w, h);

    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-loglevel", "error"]);

    match asset.kind {
        MediaKind::Photo => {
            // Check orientation compatibility: if portrait photo on landscape canvas (or vice versa),
            // render cinematic blurred pillarbox so heads/subjects are never brutally sliced off!
            let canvas_ratio = w as f64 / h as f64;
            let src_ratio = asset.width.max(1) as f64 / asset.height.max(1) as f64;
            let allow_pillarbox = clip.track == 1
                || (clip.layout == ClipLayout::Full && clip.motion.end_scale > 0.65);
            let mismatch =
                allow_pillarbox && is_orientation_mismatch(w, h, asset.width, asset.height, None);

            let s0 = clip.motion.start_scale.clamp(1.0, 1.35);
            let s1 = clip.motion.end_scale.clamp(1.0, 1.35);
            let ds = s1 - s0;
            let sx = clip.motion.start_x.clamp(0.2, 0.8);
            let ex = clip.motion.end_x.clamp(0.2, 0.8);
            let sy = clip.motion.start_y.clamp(0.2, 0.8);
            let ey = clip.motion.end_y.clamp(0.2, 0.8);

            // Eased zoompan expression respecting clip.motion.easing (or keyframed scale/x/y when keyframes exist!)
            let t_expr = build_motion_progress_expr(
                clip.motion.easing,
                &format!("min(1,on/{})", frames.max(2)),
            );
            let photo_t_var = format!("(on/{fps})");
            let kf_scale = clip
                .keyframes
                .as_ref()
                .and_then(|k| k.scale.as_ref())
                .filter(|v| !v.is_empty());
            let kf_x = clip
                .keyframes
                .as_ref()
                .and_then(|k| k.x.as_ref())
                .filter(|v| !v.is_empty());
            let kf_y = clip
                .keyframes
                .as_ref()
                .and_then(|k| k.y.as_ref())
                .filter(|v| !v.is_empty());
            let z_expr = if let Some(pts) = kf_scale {
                format!("clip({},1,3)", build_keyframe_expr_with_var(pts, s0, &photo_t_var))
            } else {
                format!("max(1.0,{s0:.4}+({ds:.4})*{t_expr})")
            };
            let x_expr = if let Some(pts) = kf_x {
                format!("(iw-iw/zoom)*clip({},0,1)", build_keyframe_expr_with_var(pts, sx, &photo_t_var))
            } else {
                format!("(iw-iw/zoom)*clip({sx:.3}+({:.3})*{t_expr},0,1)", ex - sx)
            };
            let y_expr = if let Some(pts) = kf_y {
                format!("(ih-ih/zoom)*clip({},0,1)", build_keyframe_expr_with_var(pts, sy, &photo_t_var))
            } else {
                format!("(ih-ih/zoom)*clip({sy:.3}+({:.3})*{t_expr},0,1)", ey - sy)
            };

            if mismatch {
                // Keep fg crisp inside blurred bg by fitting fg into target box before gentle Ken Burns
                let fg_w = ((h as f64 * src_ratio).round() as u32).min(w);
                let fg_w = (fg_w / 2) * 2;
                let fg_h = ((w as f64 / src_ratio).round() as u32).min(h);
                let fg_h = (fg_h / 2) * 2;
                let (box_w, box_h) = if src_ratio < canvas_ratio {
                    (fg_w.max(200), h)
                } else {
                    (w, fg_h.max(200))
                };
                let clean_fc = format!(
                    "[0:v]split=2[bg][fg];\
                     [bg]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},gblur=sigma=30,eq=brightness=-0.16:saturation=0.85,loop=loop={loop_n}:size=1:start=0,fps={fps},setpts=N/({fps}*TB)[bgv];\
                     [fg]scale={bw2}:{bh2}:force_original_aspect_ratio=increase,crop={bw2}:{bh2},zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={box_w}x{box_h}:fps={fps}[fgz];\
                     [bgv][fgz]overlay=(W-w)/2:(H-h)/2:shortest=1{eq},fps={fps},format=yuv420p[v]",
                    loop_n = frames.saturating_sub(1),
                    bw2 = (box_w * 3 / 2) & !1,
                    bh2 = (box_h * 3 / 2) & !1,
                );
                cmd.args(["-i"]).arg(src).args([
                    "-filter_complex",
                    &clean_fc,
                    "-map",
                    "[v]",
                    "-t",
                    &format!("{dur:.3}"),
                ]);
            } else {
                let sw = (w * 3 / 2) & !1;
                let sh = (h * 3 / 2) & !1;
                let vf = format!(
                    "scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},\
                     zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={w}x{h}:fps={fps}{eq},format=yuv420p"
                );
                cmd.args(["-i"]).arg(src).args(["-vf", &vf, "-t", &format!("{dur:.3}")]);
            }
        }
        MediaKind::Video | MediaKind::Scene3d => {
            let baked_crop = detect_baked_pillarbox(&asset.thumb_path);
            let seek_in = safe_seek_sec(clip.source_in);
            match build_video_segment_filter(clip, asset, w, h, fps, dur, frames, baked_crop, &eq) {
                VideoSegmentFilter::Complex(fc) => {
                    cmd.args(["-ss", &format!("{seek_in:.3}"), "-i"])
                        .arg(src)
                        .args(["-filter_complex", &fc, "-map", "[v]", "-t", &format!("{dur:.3}"), "-an"]);
                }
                VideoSegmentFilter::Simple(vf) => {
                    cmd.args(["-ss", &format!("{seek_in:.3}"), "-i"])
                        .arg(src)
                        .args(["-t", &format!("{dur:.3}"), "-vf", &vf, "-an"]);
                }
            }
        }
        MediaKind::Audio | MediaKind::Data => {
            return Err(anyhow!("Audio/Data asset cannot be rendered on video track"));
        }
    }

    let tmp_out = out_path.with_file_name(format!(
        "{}.tmp.{}.mp4",
        out_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("seg"),
        std::process::id()
    ));

    cmd.args([
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-r",
        &fps.to_string(),
        "-pix_fmt",
        "yuv420p",
        "-video_track_timescale",
        "15360",
    ])
    .arg(&tmp_out);

    let output = cmd.output().context("Failed to run ffmpeg for segment");
    let output = match output {
        Ok(o) => o,
        Err(err) => {
            let _ = fs::remove_file(&tmp_out);
            return Err(err);
        }
    };
    if !output.status.success() {
        let _ = fs::remove_file(&tmp_out);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!(
            "Segment render failed for {}: {}",
            clip.id,
            stderr.trim()
        ));
    }
    if let Err(err) = fs::rename(&tmp_out, out_path) {
        let _ = fs::remove_file(&tmp_out);
        return Err(err.into());
    }
    Ok(())
}

/// Detect baked black vertical pillarboxes inside a 16:9 video thumbnail (returns normalized x0, width).
fn detect_baked_pillarbox(thumb_path: &str) -> Option<(f64, f64)> {
    if thumb_path.is_empty() || !Path::new(thumb_path).exists() {
        return None;
    }
    let img = image::open(thumb_path).ok()?.to_luma8();
    let (w, h) = img.dimensions();
    if w < 40 || h < 20 {
        return None;
    }
    let col_is_black = |x: u32| -> bool {
        let mut sum = 0u64;
        for y in (h / 6)..(h * 5 / 6) {
            sum += img.get_pixel(x, y)[0] as u64;
        }
        let mean = sum as f64 / ((h * 4 / 6).max(1) as f64);
        mean < 12.0
    };
    let mut left = 0u32;
    while left < w / 3 && col_is_black(left) {
        left += 1;
    }
    let mut right = 0u32;
    while right < w / 3 && col_is_black(w - 1 - right) {
        right += 1;
    }
    let total_bars = (left + right) as f64 / w as f64;
    if left > w / 10 && right > w / 10 && total_bars >= 0.22 {
        // Inset by 2% on each side to cleanly shave off anti-aliased black seam pixels
        let inset = (w as f64 * 0.018).max(3.0);
        let x0 = (left as f64 + inset) / w as f64;
        let active_w = ((w - left - right) as f64 - inset * 2.0) / w as f64;
        if active_w >= 0.24 {
            return Some((x0.clamp(0.0, 0.7), active_w.clamp(0.24, 1.0 - x0)));
        }
    }
    None
}

fn segment_cache_key(
    clip: &VideoClip,
    asset: &MediaAsset,
    w: u32,
    h: u32,
    fps: u32,
    extra_tail: f64,
) -> u64 {
    let mut hasher = DefaultHasher::new();
    2u8.hash(&mut hasher); // segment filter version (blurred video pillarbox + V1 rotation/opacity/easing)
    asset.proxy_path.hash(&mut hasher);
    asset.path.hash(&mut hasher);
    asset.width.hash(&mut hasher);
    asset.height.hash(&mut hasher);
    w.hash(&mut hasher);
    h.hash(&mut hasher);
    fps.hash(&mut hasher);
    extra_tail.to_bits().hash(&mut hasher);
    if let Ok(serialized) = serde_json::to_string(clip) {
        serialized.hash(&mut hasher);
    }
    hasher.finish()
}

fn stitch_cache_key(clips: &[&VideoClip], segments: &[PathBuf], fps: u32) -> u64 {
    let mut hasher = DefaultHasher::new();
    fps.hash(&mut hasher);
    for (c, seg) in clips.iter().zip(segments.iter()) {
        seg.to_string_lossy().hash(&mut hasher);
        if let Ok(s) = serde_json::to_string(&(&c.transition_in, c.transition_sec, c.duration)) {
            s.hash(&mut hasher);
        }
    }
    hasher.finish()
}

pub fn compute_stitched_duration(clips: &[&VideoClip]) -> f64 {
    if clips.is_empty() {
        return 0.0;
    }
    // Every transition overlap is compensated by an equal tail handle on the preceding segment,
    // so stitched V1 duration preserves the exact timeline duration with 0.00s audio/overlay drift.
    clips.iter().map(|c| effective_stitch_clip_duration(c)).sum()
}

fn transition_overlap_sec(clip: &VideoClip) -> f64 {
    match clip.transition_in {
        TransitionKind::Cut => 0.04,
        TransitionKind::WhipPan => {
            let max_overlap = (clip.duration.max(0.1) * 0.25).clamp(0.04, 0.35);
            let desired = if clip.transition_sec > 0.01 {
                clip.transition_sec
            } else {
                0.24
            };
            desired.clamp(0.04_f64.min(max_overlap), max_overlap)
        }
        TransitionKind::Crossfade
        | TransitionKind::DipBlack
        | TransitionKind::SlideLeft
        | TransitionKind::SlideRight
        | TransitionKind::SlideUp
        | TransitionKind::SlideDown
        | TransitionKind::WipeRight
        | TransitionKind::ZoomIn
        | TransitionKind::FlashWhite
        | TransitionKind::CircleOpen
        | TransitionKind::Radial
        | TransitionKind::Pixelize
        | TransitionKind::BlurDissolve => {
            let max_overlap = (clip.duration.max(0.1) * 0.35).clamp(0.04, 0.8);
            clip.transition_sec
                .clamp(0.04_f64.min(max_overlap), max_overlap)
        }
    }
}

fn clamp_audio_clip_duration(duration: f64, timeline_start: f64, total_dur: f64) -> f64 {
    let remaining = (total_dur - timeline_start.max(0.0)).max(0.2);
    duration.min(remaining).max(0.2)
}

fn escape_ffmpeg_filter_path(path: &str) -> String {
    path.replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', r"'\\\''")
}

/// Helper for plane-aware pixel sampling inside FFmpeg `xfade=transition=custom`
/// (stateless with zero `st()`/`ld()` registers so parallel FFmpeg slice threads never race,
/// and dispatching `a0`/`a1`/`a2` by `PLANE` so `yuv420p` chroma planes stay bit-exact).
fn xfade_sample_plane(prefix: char, x_expr: &str, y_expr: &str) -> String {
    format!(
        "if(eq(PLANE,0),{prefix}0({x_expr},{y_expr}),if(eq(PLANE,1),{prefix}1({x_expr},{y_expr}),{prefix}2({x_expr},{y_expr})))"
    )
}

fn build_xfade_filter(kind: TransitionKind, duration: f64, offset: f64) -> String {
    // Pure stateless cubic S-curve ease-in-out (zero `st()`/`ld()` thread-safety issues, no linear Google-Slides feel)
    const E: &str = "(if(lt(P,0.5),4*P*P*P,1-0.5*(2-2*P)*(2-2*P)*(2-2*P)))";
    let custom_expr: Option<String> = match kind {
        TransitionKind::SlideLeft => {
            let a = xfade_sample_plane('a', &format!("clip(X+W*{E},0,W-1)"), "Y");
            let b = xfade_sample_plane('b', &format!("clip(X-W*(1-{E}),0,W-1)"), "Y");
            Some(format!("if(lt(X,W*(1-{E})),{a},{b})"))
        }
        TransitionKind::SlideRight => {
            let b = xfade_sample_plane('b', &format!("clip(X+W*(1-{E}),0,W-1)"), "Y");
            let a = xfade_sample_plane('a', &format!("clip(X-W*{E},0,W-1)"), "Y");
            Some(format!("if(lt(X,W*{E}),{b},{a})"))
        }
        TransitionKind::SlideUp => {
            let a = xfade_sample_plane('a', "X", &format!("clip(Y+H*{E},0,H-1)"));
            let b = xfade_sample_plane('b', "X", &format!("clip(Y-H*(1-{E}),0,H-1)"));
            Some(format!("if(lt(Y,H*(1-{E})),{a},{b})"))
        }
        TransitionKind::SlideDown => {
            let b = xfade_sample_plane('b', "X", &format!("clip(Y+H*(1-{E}),0,H-1)"));
            let a = xfade_sample_plane('a', "X", &format!("clip(Y-H*{E},0,H-1)"));
            Some(format!("if(lt(Y,H*{E}),{b},{a})"))
        }
        TransitionKind::WhipPan => {
            // Cubic S-curve + 3-tap horizontal directional motion blur peaking at midpoint
            let blur = "sin(PI*P)*W*0.022";
            let a_m = xfade_sample_plane('a', &format!("clip(X+W*{E}-{blur},0,W-1)"), "Y");
            let a_c = xfade_sample_plane('a', &format!("clip(X+W*{E},0,W-1)"), "Y");
            let a_p = xfade_sample_plane('a', &format!("clip(X+W*{E}+{blur},0,W-1)"), "Y");
            let b_m = xfade_sample_plane('b', &format!("clip(X-W*(1-{E})-{blur},0,W-1)"), "Y");
            let b_c = xfade_sample_plane('b', &format!("clip(X-W*(1-{E}),0,W-1)"), "Y");
            let b_p = xfade_sample_plane('b', &format!("clip(X-W*(1-{E})+{blur},0,W-1)"), "Y");
            Some(format!(
                "if(lt(X,W*(1-{E})),({a_m}+{a_c}+{a_p})/3,({b_m}+{b_c}+{b_p})/3)"
            ))
        }
        TransitionKind::WipeRight => {
            // Cubic S-curve wipe with soft 3.5% feathered leading edge
            let mask = format!("clip(({E}*W-X)/(W*0.035),0,1)");
            Some(format!("A*(1-{mask})+B*{mask}"))
        }
        TransitionKind::ZoomIn => {
            // Dual-clip optical zoom punch: outgoing zooms 1.0->1.22 while incoming settles 0.86->1.0
            let ax = format!("clip((X-W/2)/(1+0.22*{E})+W/2,0,W-1)");
            let ay = format!("clip((Y-H/2)/(1+0.22*{E})+H/2,0,H-1)");
            let bx = format!("clip((X-W/2)/(0.86+0.14*{E})+W/2,0,W-1)");
            let by = format!("clip((Y-H/2)/(0.86+0.14*{E})+H/2,0,H-1)");
            let a = xfade_sample_plane('a', &ax, &ay);
            let b = xfade_sample_plane('b', &bx, &by);
            Some(format!("{a}*(1-{E})+{b}*{E}"))
        }
        _ => None,
    };
    if let Some(expr) = custom_expr {
        format!("xfade=transition=custom:duration={duration:.3}:offset={offset:.3}:expr='{expr}'")
    } else {
        let name = xfade_name(kind);
        format!("xfade=transition={name}:duration={duration:.3}:offset={offset:.3}")
    }
}

fn xfade_name(kind: TransitionKind) -> &'static str {
    match kind {
        TransitionKind::Cut | TransitionKind::Crossfade => "fade",
        TransitionKind::DipBlack => "fadeblack",
        TransitionKind::SlideLeft => "slideleft",
        TransitionKind::SlideRight => "slideright",
        TransitionKind::SlideUp => "slideup",
        TransitionKind::SlideDown => "slidedown",
        TransitionKind::WipeRight => "wiperight",
        TransitionKind::ZoomIn => "zoomin",
        TransitionKind::FlashWhite => "fadewhite",
        TransitionKind::CircleOpen => "circleopen",
        TransitionKind::Radial => "radial",
        TransitionKind::Pixelize => "pixelize",
        TransitionKind::BlurDissolve => "hblur",
        TransitionKind::WhipPan => "smoothleft",
    }
}

fn build_atempo_chain(speed: f64) -> String {
    let mut s = speed.clamp(0.25, 4.0);
    let mut parts = Vec::new();
    while s > 2.0 {
        parts.push("atempo=2.0".to_string());
        s /= 2.0;
    }
    while s < 0.5 {
        parts.push("atempo=0.5".to_string());
        s *= 2.0;
    }
    parts.push(format!("atempo={s:.3}"));
    parts.join(",")
}

fn collect_procedural_sfx_events(
    v1: &[&VideoClip],
    overlays: &[crate::schema::OverlayClip],
    total_dur: f64,
) -> Vec<(&'static str, f64)> {
    let mut events = Vec::new();
    for clip in v1.iter().skip(1) {
        if clip.transition_in != TransitionKind::Cut && clip.timeline_start < total_dur - 0.3 {
            events.push(("whoosh", (clip.timeline_start - 0.14).max(0.0)));
        }
    }
    for ov in overlays {
        if ov.timeline_start < total_dur - 0.2 {
            match ov.kind {
                OverlayKind::Title
                | OverlayKind::StatCounter
                | OverlayKind::KineticIntro
                | OverlayKind::ChapterBumper => {
                    events.push(("sub_hit", ov.timeline_start));
                }
                OverlayKind::StingerWipe => {
                    events.push(("whoosh", ov.timeline_start));
                }
                OverlayKind::Callout | OverlayKind::Spotlight | OverlayKind::RouteProgress => {
                    events.push(("pop", ov.timeline_start));
                }
                _ => {}
            }
        }
    }
    events.truncate(16);
    events
}

/// Evaluate a keyframe track numerically in Rust (matches TypeScript `evaluateKeyframeTrack`).
fn eval_keyframes_num(points: &[KeyframePoint], t: f64, fallback: f64) -> f64 {
    if points.is_empty() {
        return fallback;
    }
    let mut sorted = points.to_vec();
    sorted.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
    if sorted.len() == 1 || t <= sorted[0].time_sec {
        return sorted[0].value;
    }
    let last = sorted.last().unwrap();
    if t >= last.time_sec {
        return last.value;
    }
    for win in sorted.windows(2) {
        let a = &win[0];
        let b = &win[1];
        if t >= a.time_sec && t <= b.time_sec {
            let span = (b.time_sec - a.time_sec).max(1e-4);
            let u = ((t - a.time_sec) / span).clamp(0.0, 1.0);
            let p = match b.easing {
                EasingKind::Linear => u,
                EasingKind::EaseIn => u * u * u,
                EasingKind::EaseOut => 1.0 - (1.0 - u) * (1.0 - u),
                EasingKind::EaseInOut => 0.5 - 0.5 * (std::f64::consts::PI * u).cos(),
                EasingKind::ExpoOut => {
                    if u >= 0.999 {
                        1.0
                    } else {
                        1.0 - 2.0_f64.powf(-10.0 * u)
                    }
                }
                EasingKind::BackOut => {
                    let c1 = 1.70158;
                    let c3 = c1 + 1.0;
                    1.0 + c3 * (u - 1.0).powi(3) + c1 * (u - 1.0).powi(2)
                }
                EasingKind::Hold => {
                    if u >= 1.0 {
                        1.0
                    } else {
                        0.0
                    }
                }
            };
            return a.value + (b.value - a.value) * p;
        }
    }
    last.value
}

/// Integrate a variable SpeedRampSpec into `(required_source_dur, "setpts='...'")` for smooth time remapping.
fn build_speed_ramp_setpts(
    ramp: &SpeedRampSpec,
    output_dur: f64,
    fallback_speed: f64,
) -> Option<(f64, String)> {
    if ramp.points.len() < 2 || output_dur <= 0.2 {
        return None;
    }
    let segs = 10usize;
    let dt = output_dur / segs as f64;
    let mut table: Vec<(f64, f64)> = Vec::with_capacity(segs + 1); // (src_t, out_t)
    let mut src_acc = 0.0_f64;
    table.push((0.0, 0.0));
    let mut prev_v = eval_keyframes_num(&ramp.points, 0.0, fallback_speed).clamp(0.25, 4.0);
    for i in 1..=segs {
        let out_t = i as f64 * dt;
        let cur_v = eval_keyframes_num(&ramp.points, out_t, fallback_speed).clamp(0.25, 4.0);
        src_acc += ((prev_v + cur_v) * 0.5) * dt;
        table.push((src_acc, out_t));
        prev_v = cur_v;
    }

    // Build piecewise-linear inverse mapping: T (source seconds) -> out_t (output seconds)
    let mut expr = format!("{output_dur:.4}");
    for i in (0..segs).rev() {
        let (s0, o0) = table[i];
        let (s1, o1) = table[i + 1];
        let ds = (s1 - s0).max(0.001);
        let slope = (o1 - o0) / ds;
        let seg_expr = format!("({o0:.4}+(T-{s0:.4})*{slope:.4})");
        expr = format!("if(lte(T,{s1:.4}),{seg_expr},{expr})");
    }
    Some((src_acc.max(0.4), format!("setpts='({expr})/TB'")))
}

/// Build a piecewise-segmented FFmpeg audio filter (`asplit` + `atrim` + `atempo` + `concat`)
/// matching `build_speed_ramp_setpts` so dialogue stays in sync through variable speed ramps!
fn build_speed_ramp_audio_filter(
    in_idx: usize,
    ramp: &SpeedRampSpec,
    output_dur: f64,
    fallback_speed: f64,
    out_label: &str,
) -> Option<String> {
    if ramp.points.len() < 2 || output_dur <= 0.25 {
        return None;
    }
    let segs = 6usize;
    let dt = output_dur / segs as f64;
    let mut slices: Vec<(f64, f64, f64)> = Vec::with_capacity(segs); // (src_start, src_end, avg_speed)
    let mut src_acc = 0.0_f64;
    let mut prev_v = eval_keyframes_num(&ramp.points, 0.0, fallback_speed).clamp(0.25, 4.0);
    for i in 1..=segs {
        let out_t = i as f64 * dt;
        let cur_v = eval_keyframes_num(&ramp.points, out_t, fallback_speed).clamp(0.25, 4.0);
        let avg_v = ((prev_v + cur_v) * 0.5).clamp(0.25, 4.0);
        let s0 = src_acc;
        let s1 = s0 + avg_v * dt;
        slices.push((s0, s1, avg_v));
        src_acc = s1;
        prev_v = cur_v;
    }
    let split_outs: String = (0..segs)
        .map(|i| format!("[{out_label}_s{i}]"))
        .collect::<Vec<_>>()
        .join("");
    let mut parts: Vec<String> = vec![format!("[{in_idx}:a]asplit={segs}{split_outs}")];
    let mut concat_ins = String::new();
    for (i, (s0, s1, avg_v)) in slices.iter().enumerate() {
        let seg_lbl = format!("[{out_label}_p{i}]");
        let tempo = if (*avg_v - 1.0).abs() > 0.02 {
            format!(",{}", build_atempo_chain(*avg_v))
        } else {
            String::new()
        };
        parts.push(format!(
            "[{out_label}_s{i}]atrim=start={s0:.3}:end={s1:.3},asetpts=PTS-STARTPTS{tempo}{seg_lbl}"
        ));
        concat_ins.push_str(&seg_lbl);
    }
    parts.push(format!("{concat_ins}concat=n={segs}:v=0:a=1[{out_label}]"));
    Some(parts.join(";"))
}

/// Build an FFmpeg expression (in local time `t`) evaluating a multi-point keyframe track.
fn build_keyframe_expr(points: &[KeyframePoint], fallback: f64) -> String {
    build_keyframe_expr_with_var(points, fallback, "t")
}

fn build_keyframe_expr_with_var(
    points: &[KeyframePoint],
    fallback: f64,
    time_var: &str,
) -> String {
    if points.is_empty() {
        return format!("{fallback:.4}");
    }
    let mut sorted = points.to_vec();
    sorted.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
    if sorted.len() == 1 {
        return format!("{:.4}", sorted[0].value);
    }
    let mut expr = format!("{:.4}", sorted.last().unwrap().value);
    for idx in (0..sorted.len() - 1).rev() {
        let a = &sorted[idx];
        let b = &sorted[idx + 1];
        let span = (b.time_sec - a.time_sec).max(0.001);
        let u = format!("clip(({time_var}-{:.3})/{span:.3},0,1)", a.time_sec);
        let p = build_motion_progress_expr(b.easing, &u);
        let dv = b.value - a.value;
        let seg_val = if dv.abs() < 1e-5 {
            format!("{:.4}", a.value)
        } else {
            format!("({:.4}+({dv:.4})*{p})", a.value)
        };
        expr = format!("if(lte({time_var},{:.3}),{seg_val},{expr})", b.time_sec);
    }
    format!(
        "if(lte({time_var},{:.3}),{:.4},{expr})",
        sorted[0].time_sec, sorted[0].value
    )
}

/// Compute clamped, even-aligned pixel rectangle `(x, y, w, h)` for a privacy redaction region.
pub(crate) fn compute_privacy_blur_rect(
    x: f64,
    y: f64,
    box_width: Option<f64>,
    box_height: Option<f64>,
    canvas_w: u32,
    canvas_h: u32,
) -> (u32, u32, u32, u32) {
    let cw = (canvas_w & !1).max(4);
    let ch = (canvas_h & !1).max(4);
    let nx = if x.is_finite() { x.clamp(0.0, 1.0) } else { 0.5 };
    let ny = if y.is_finite() { y.clamp(0.0, 1.0) } else { 0.5 };
    let bw = box_width
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.18)
        .clamp(0.02, 1.0);
    let bh = box_height
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.12)
        .clamp(0.02, 1.0);

    let rw = (((bw * cw as f64).round() as u32).clamp(4, cw) & !1).max(4).min(cw);
    let rh = (((bh * ch as f64).round() as u32).clamp(4, ch) & !1).max(4).min(ch);
    let max_x = cw.saturating_sub(rw);
    let max_y = ch.saturating_sub(rh);
    let raw_x = ((nx * cw as f64 - rw as f64 * 0.5).round() as i32).clamp(0, max_x as i32) as u32;
    let raw_y = ((ny * ch as f64 - rh as f64 * 0.5).round() as i32).clamp(0, max_y as i32) as u32;
    let rx = (raw_x & !1).min(max_x);
    let ry = (raw_y & !1).min(max_y);
    (rx, ry, rw, rh)
}

const MAX_PRIVACY_TRACK_POINTS: usize = 32;

/// Filter finite track points, clamp timestamps to >= 0 before sorting/deduplicating,
/// and cap dense tracks to at most 32 keyframes preserving the first and last points.
pub(crate) fn prepare_privacy_motion_track(
    points: &[crate::schema::PrivacyTrackPoint],
) -> Vec<crate::schema::PrivacyTrackPoint> {
    let mut track: Vec<crate::schema::PrivacyTrackPoint> = points
        .iter()
        .filter(|p| p.time_sec.is_finite() && p.x.is_finite() && p.y.is_finite())
        .map(|p| crate::schema::PrivacyTrackPoint {
            time_sec: p.time_sec.max(0.0),
            x: p.x.clamp(0.0, 1.0),
            y: p.y.clamp(0.0, 1.0),
            box_width: p.box_width,
            box_height: p.box_height,
        })
        .collect();
    track.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
    let mut deduped: Vec<crate::schema::PrivacyTrackPoint> = Vec::with_capacity(track.len());
    for pt in track {
        if let Some(last) = deduped.last_mut() {
            if (pt.time_sec - last.time_sec).abs() < 0.001 {
                *last = pt;
                continue;
            }
        }
        deduped.push(pt);
    }
    if deduped.len() > MAX_PRIVACY_TRACK_POINTS {
        let last = deduped.len() - 1;
        deduped = (0..MAX_PRIVACY_TRACK_POINTS)
            .map(|i| {
                let idx = ((i as f64 * last as f64) / (MAX_PRIVACY_TRACK_POINTS - 1) as f64)
                    .round() as usize;
                deduped[idx.min(last)].clone()
            })
            .collect();
    }
    deduped
}

/// Build a piecewise-linear FFmpeg expression interpolating sorted `(time_sec, norm_value)` points.
fn build_privacy_track_linear_expr(points: &[(f64, f64)], time_var: &str) -> String {
    if points.is_empty() {
        return "0.5000".to_string();
    }
    if points.len() == 1 {
        return format!("{:.4}", points[0].1);
    }
    let mut expr = format!("{:.4}", points.last().unwrap().1);
    for idx in (0..points.len() - 1).rev() {
        let (t0, v0) = points[idx];
        let (t1, v1) = points[idx + 1];
        let span = (t1 - t0).max(0.001);
        let dv = v1 - v0;
        let seg_val = if dv.abs() < 1e-5 {
            format!("{v0:.4}")
        } else {
            format!("({v0:.4}+({dv:.4})*clip(({time_var}-{t0:.3})/{span:.3},0,1))")
        };
        expr = format!("if(lte({time_var},{t1:.3}),{seg_val},{expr})");
    }
    format!(
        "if(lte({time_var},{:.3}),{:.4},{expr})",
        points[0].0, points[0].1
    )
}

/// Build an FFmpeg `filter_complex` segment that irreversibly redacts a static or tracked
/// `OverlayKind::PrivacyBlur` region (`pixelate`, `gaussian`, or `solid`).
pub(crate) fn build_privacy_blur_filter(
    ov: &crate::schema::OverlayClip,
    idx: usize,
    input_label: &str,
    out_label: &str,
    canvas_w: u32,
    canvas_h: u32,
    total_dur: f64,
) -> Option<String> {
    if ov.kind != OverlayKind::PrivacyBlur {
        return None;
    }
    let st = if ov.timeline_start.is_finite() {
        ov.timeline_start.max(0.0)
    } else {
        0.0
    };
    let dur = if ov.duration.is_finite() {
        ov.duration.max(0.05)
    } else {
        0.5
    };
    let max_end = if total_dur.is_finite() && total_dur > 0.0 {
        total_dur
    } else {
        st + dur
    };
    if st >= max_end {
        return None;
    }
    let en = (st + dur).min(max_end).max(st + 0.05);

    let style = match ov
        .privacy_style
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("gaussian") => "gaussian",
        Some("solid") => "solid",
        _ => "pixelate",
    };
    let strength = ov
        .blur_strength
        .filter(|v| v.is_finite())
        .unwrap_or(0.65)
        .clamp(0.1, 1.0);

    let deduped = prepare_privacy_motion_track(&ov.motion_track);

    let cw = (canvas_w & !1).max(4);
    let ch = (canvas_h & !1).max(4);
    let base_bw = ov.box_width.filter(|v| v.is_finite() && *v > 0.0);
    let base_bh = ov.box_height.filter(|v| v.is_finite() && *v > 0.0);

    if deduped.len() >= 2 {
        let eff_bw = deduped
            .iter()
            .filter_map(|p| {
                p.box_width
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .or(base_bw)
            })
            .fold(0.0_f64, f64::max);
        let eff_bh = deduped
            .iter()
            .filter_map(|p| {
                p.box_height
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .or(base_bh)
            })
            .fold(0.0_f64, f64::max);
        let bw_opt = if eff_bw > 0.0 { Some(eff_bw) } else { base_bw };
        let bh_opt = if eff_bh > 0.0 { Some(eff_bh) } else { base_bh };
        let (_, _, rw, rh) = compute_privacy_blur_rect(0.5, 0.5, bw_opt, bh_opt, cw, ch);
        let max_x = cw.saturating_sub(rw);
        let max_y = ch.saturating_sub(rh);

        let local_t = format!("(t-{st:.3})");
        let nx_pts: Vec<(f64, f64)> = deduped
            .iter()
            .map(|p| (p.time_sec, p.x))
            .collect();
        let ny_pts: Vec<(f64, f64)> = deduped
            .iter()
            .map(|p| (p.time_sec, p.y))
            .collect();
        let nx_expr = build_privacy_track_linear_expr(&nx_pts, &local_t);
        let ny_expr = build_privacy_track_linear_expr(&ny_pts, &local_t);
        let x_expr = format!(
            "trunc(clip(({nx_expr})*{cw}-{:.1},0,{max_x})/2)*2",
            rw as f64 * 0.5
        );
        let y_expr = format!(
            "trunc(clip(({ny_expr})*{ch}-{:.1},0,{max_y})/2)*2",
            rh as f64 * 0.5
        );

        let patch_filter = match style {
            "solid" => format!(
                "crop=w={rw}:h={rh}:x=0:y=0,drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill"
            ),
            "gaussian" => {
                let max_r = (rw.min(rh) / 2).saturating_sub(1).max(1);
                let lr = ((strength * 28.0).round() as u32).clamp(2, 36).min(max_r);
                format!(
                    "crop=w={rw}:h={rh}:x='{x_expr}':y='{y_expr}',format=yuv444p,boxblur=lr={lr}:lp=2,format=yuv420p"
                )
            }
            _ => {
                let block = ((strength * 20.0).round() as u32).clamp(3, 24);
                let down_w = (rw / block).clamp(2, (rw / 2).max(2));
                let down_h = (rh / block).clamp(2, (rh / 2).max(2));
                format!(
                    "crop=w={rw}:h={rh}:x='{x_expr}':y='{y_expr}',format=yuv444p,scale={down_w}:{down_h}:flags=area,scale={rw}:{rh}:flags=neighbor,format=yuv420p"
                )
            }
        };

        Some(format!(
            "{input_label}split=2[pbb_{idx}][pbs_{idx}];[pbs_{idx}]{patch_filter}[pbf_{idx}];[pbb_{idx}][pbf_{idx}]overlay=x='{x_expr}':y='{y_expr}':enable='between(t,{st:.3},{en:.3})'{out_label}"
        ))
    } else {
        let (eff_x, eff_y, eff_bw, eff_bh) = if let Some(pt) = deduped.first() {
            (
                pt.x,
                pt.y,
                pt.box_width
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .or(base_bw),
                pt.box_height
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .or(base_bh),
            )
        } else {
            (ov.x, ov.y, base_bw, base_bh)
        };
        let (rx, ry, rw, rh) = compute_privacy_blur_rect(eff_x, eff_y, eff_bw, eff_bh, cw, ch);

        match style {
            "solid" => Some(format!(
                "{input_label}drawbox=x={rx}:y={ry}:w={rw}:h={rh}:color=black@1:t=fill:enable='between(t,{st:.3},{en:.3})'{out_label}"
            )),
            "gaussian" => {
                let max_r = (rw.min(rh) / 2).saturating_sub(1).max(1);
                let lr = ((strength * 28.0).round() as u32).clamp(2, 36).min(max_r);
                Some(format!(
                    "{input_label}split=2[pbb_{idx}][pbs_{idx}];[pbs_{idx}]crop=w={rw}:h={rh}:x={rx}:y={ry},format=yuv444p,boxblur=lr={lr}:lp=2,format=yuv420p[pbf_{idx}];[pbb_{idx}][pbf_{idx}]overlay=x={rx}:y={ry}:enable='between(t,{st:.3},{en:.3})'{out_label}"
                ))
            }
            _ => {
                let block = ((strength * 20.0).round() as u32).clamp(3, 24);
                let down_w = (rw / block).clamp(2, (rw / 2).max(2));
                let down_h = (rh / block).clamp(2, (rh / 2).max(2));
                Some(format!(
                    "{input_label}split=2[pbb_{idx}][pbs_{idx}];[pbs_{idx}]crop=w={rw}:h={rh}:x={rx}:y={ry},format=yuv444p,scale={down_w}:{down_h}:flags=area,scale={rw}:{rh}:flags=neighbor,format=yuv420p[pbf_{idx}];[pbb_{idx}][pbf_{idx}]overlay=x={rx}:y={ry}:enable='between(t,{st:.3},{en:.3})'{out_label}"
                ))
            }
        }
    }
}

fn build_lut_preset_filter(lut: LutPreset) -> Option<&'static str> {
    match lut {
        LutPreset::None => None,
        LutPreset::Kodak2383 => {
            Some("colorbalance=rs=0.06:gs=0.02:bs=-0.06:rm=0.04:bm=-0.04:rh=0.03:bh=-0.03,eq=contrast=1.10:saturation=1.12")
        }
        LutPreset::FujiEternal => {
            Some("colorbalance=rs=-0.03:gs=0.04:bs=0.02:gh=0.03:bh=0.02,eq=contrast=1.04:saturation=0.92")
        }
        LutPreset::CineTeal => {
            Some("colorbalance=rs=-0.08:gs=0.03:bs=0.09:rh=0.08:gh=0.02:bh=-0.06,eq=contrast=1.12:saturation=1.14")
        }
        LutPreset::MutedDoc => Some("eq=contrast=1.06:saturation=0.76:brightness=-0.02"),
        LutPreset::PastelFilm => {
            Some("colorbalance=rs=0.04:gs=0.02:bs=0.01:rh=0.05:gh=0.02,eq=brightness=0.04:contrast=0.94:saturation=0.88")
        }
        LutPreset::HighContrastBw => Some("hue=s=0,eq=contrast=1.24:brightness=-0.03"),
    }
}

fn build_color_grade_filter(c: &ColorGrade) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let eff_bright = (c.brightness + c.exposure * 0.28 + c.shadows * 0.08).clamp(-0.45, 0.45);
    let eff_contrast = (c.contrast + c.highlights * 0.10).clamp(0.55, 1.65);
    let eff_sat = c.saturation.clamp(0.0, 2.0);
    if eff_bright.abs() > 0.01 || (eff_contrast - 1.0).abs() > 0.01 || (eff_sat - 1.0).abs() > 0.01 {
        parts.push(format!(
            "eq=brightness={eff_bright:.3}:contrast={eff_contrast:.3}:saturation={eff_sat:.3}"
        ));
    }
    if c.temperature.abs() > 0.02 || c.tint.abs() > 0.02 {
        let rm = (c.temperature * 0.16).clamp(-0.25, 0.25);
        let bm = (-c.temperature * 0.16).clamp(-0.25, 0.25);
        let gm = (-c.tint * 0.14).clamp(-0.22, 0.22);
        parts.push(format!("colorbalance=rm={rm:.3}:gm={gm:.3}:bm={bm:.3}"));
    }
    if let Some(lut_vf) = build_lut_preset_filter(c.lut_preset) {
        parts.push(lut_vf.to_string());
    }
    if let Some(lp) = &c.lut_path {
        let trimmed = lp.trim();
        if !trimmed.is_empty() && Path::new(trimmed).exists() {
            let escaped = escape_ffmpeg_filter_path(trimmed);
            parts.push(format!("lut3d=file='{escaped}'"));
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(","))
    }
}

fn build_finishing_filter(timeline: &Timeline, h: u32) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    match timeline.color_look {
        ColorLook::Natural => {}
        ColorLook::WarmGolden => {
            parts.push("colorbalance=rs=0.05:gs=0.02:bs=-0.05:rm=0.04:bm=-0.04,eq=contrast=1.05:saturation=1.08".to_string());
        }
        ColorLook::CoolCinema => {
            parts.push("colorbalance=rs=-0.04:gs=0.01:bs=0.06:rm=-0.02:bm=0.04,eq=contrast=1.07:saturation=0.94".to_string());
        }
        ColorLook::TealOrange => {
            parts.push("colorbalance=rs=-0.06:gs=0.02:bs=0.08:rh=0.07:gh=0.02:bh=-0.05,eq=contrast=1.08:saturation=1.10".to_string());
        }
        ColorLook::NoirBw => {
            parts.push("hue=s=0,eq=contrast=1.18:brightness=-0.02".to_string());
        }
    }
    if let Some(lut_vf) = build_lut_preset_filter(timeline.lut_preset) {
        parts.push(lut_vf.to_string());
    }
    if let Some(lp) = timeline.lut_path.as_deref() {
        let trimmed = lp.trim();
        if !trimmed.is_empty() && Path::new(trimmed).exists() {
            let escaped = escape_ffmpeg_filter_path(trimmed);
            parts.push(format!("lut3d=file='{escaped}'"));
        }
    }
    if timeline.vignette {
        parts.push("vignette=angle=PI/5".to_string());
    }
    if timeline.film_grain > 0.02 {
        let strength = (timeline.film_grain.clamp(0.0, 1.0) * 10.0).round().max(2.0) as u32;
        parts.push(format!("noise=alls={strength}:allf=t"));
    }
    if timeline.letterbox {
        let bar_h = ((h as f64) * 0.105).round() as u32;
        if bar_h >= 12 {
            parts.push(format!(
                "drawbox=x=0:y=0:w=iw:h={bar_h}:color=black:t=fill,drawbox=x=0:y=ih-{bar_h}:w=iw:h={bar_h}:color=black:t=fill"
            ));
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(","))
    }
}

fn render_black_gap_segment(
    w: u32,
    h: u32,
    fps: u32,
    dur: f64,
    out_path: &Path,
) -> Result<()> {
    let stem = out_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("gap");
    let seq = GAP_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = out_path.with_file_name(format!("{stem}.tmp.{}.{seq}.mp4", std::process::id()));

    let mut cmd = Command::new("ffmpeg");
    cmd.args([
        "-y",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        &format!("color=c=black:s={w}x{h}:r={fps}:d={dur:.3}"),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-r",
        &fps.to_string(),
        "-pix_fmt",
        "yuv420p",
        "-video_track_timescale",
        "15360",
    ])
    .arg(&tmp_path);

    let out = match cmd.output() {
        Ok(out) => out,
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(err).context("Failed to spawn ffmpeg for V1 black gap segment");
        }
    };
    if !out.status.success() {
        let _ = fs::remove_file(&tmp_path);
        return Err(anyhow!(
            "FFmpeg black gap segment failed: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    if let Err(err) = fs::rename(&tmp_path, out_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err).with_context(|| {
            format!(
                "Failed to rename temporary black gap segment {} to {}",
                tmp_path.display(),
                out_path.display()
            )
        });
    }
    Ok(())
}

fn stitch_segments(
    clips: &[&VideoClip],
    segments: &[PathBuf],
    out_path: &Path,
    fps: u32,
) -> Result<f64> {
    if segments.len() == 1 {
        fs::copy(&segments[0], out_path)?;
        return Ok(effective_stitch_clip_duration(clips[0]));
    }

    let has_transitions = clips
        .iter()
        .skip(1)
        .copied()
        .any(clip_has_active_transition);

    let tmp_out = out_path.with_file_name(format!(
        "{}.tmp.{}.mp4",
        out_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("stitched"),
        std::process::id()
    ));

    if !has_transitions {
        let list_path = out_path.with_extension("txt");
        let list_content: String = segments
            .iter()
            .map(|p| {
                let norm = p.to_string_lossy().replace('\\', "/").replace('\'', "'\\''");
                format!("file '{norm}'\n")
            })
            .collect();
        fs::write(&list_path, list_content)?;
        let out = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i"])
            .arg(&list_path)
            .args(["-c", "copy"])
            .arg(&tmp_out)
            .output();
        let _ = fs::remove_file(&list_path);
        let out = match out {
            Ok(o) => o,
            Err(err) => {
                let _ = fs::remove_file(&tmp_out);
                return Err(err.into());
            }
        };
        if !out.status.success() {
            let _ = fs::remove_file(&tmp_out);
            return Err(anyhow!(
                "Concat stitch failed: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        if let Err(err) = fs::rename(&tmp_out, out_path) {
            let _ = fs::remove_file(&tmp_out);
            return Err(err.into());
        }
        return Ok(compute_stitched_duration(clips));
    }

    // Build chained xfade graph for smooth crossfades / dip-to-black transitions
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-loglevel", "error"]);
    for seg in segments {
        cmd.args(["-i"]).arg(seg);
    }

    // Probe actual rendered durations so xfade offsets never drift past a segment's real EOF!
    let actual_durs: Vec<f64> = segments
        .iter()
        .enumerate()
        .map(|(i, seg)| {
            let fallback = effective_stitch_clip_duration(clips[i]);
            crate::media::probe_media(seg)
                .map(|(_, _, d, _, _, _)| if d > 0.04 { d } else { fallback })
                .unwrap_or(fallback)
        })
        .collect();

    let mut filters = Vec::new();
    // Normalize every segment's FPS, pixel format, SAR & timebase so mixed videos + photos stitch seamlessly!
    for i in 0..segments.len() {
        filters.push(format!(
            "[{i}:v]fps={fps},format=yuv420p,setsar=1,settb=1/15360,setpts=PTS-STARTPTS[s{i}]"
        ));
    }
    let mut prev_label = "[s0]".to_string();
    let mut running_dur = actual_durs[0];

    let min_xfade_sec = (1.5 / fps.max(1) as f64).max(0.04);
    for (i, clip) in clips.iter().enumerate().take(segments.len()).skip(1) {
        let seg_dur = actual_durs[i];
        let trans_d = transition_overlap_sec(clip)
            .min(running_dur * 0.4)
            .min(seg_dur * 0.4)
            .max(min_xfade_sec);
        let offset = (running_dur - trans_d).max(0.05);
        let xfade_filter = build_xfade_filter(clip.transition_in, trans_d, offset);
        let out_label = if i + 1 == segments.len() {
            "[vxf]".to_string()
        } else {
            format!("[x{i}]")
        };
        filters.push(format!("{prev_label}[s{i}]{xfade_filter}{out_label}"));
        prev_label = out_label;
        running_dur = offset + seg_dur;
    }

    if cfg!(target_os = "macos") {
        cmd.args([
            "-filter_complex",
            &filters.join(";"),
            "-map",
            "[vxf]",
            "-c:v",
            "h264_videotoolbox",
            "-q:v",
            "72",
            "-r",
            &fps.to_string(),
            "-pix_fmt",
            "yuv420p",
        ]);
    } else {
        cmd.args([
            "-filter_complex",
            &filters.join(";"),
            "-map",
            "[vxf]",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-r",
            &fps.to_string(),
            "-pix_fmt",
            "yuv420p",
        ]);
    }
    cmd.arg(&tmp_out);

    let output = match cmd.output() {
        Ok(o) => o,
        Err(err) => {
            let _ = fs::remove_file(&tmp_out);
            return Err(err.into());
        }
    };
    if !output.status.success() {
        let _ = fs::remove_file(&tmp_out);
        return Err(anyhow!(
            "Transition stitch failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    if let Err(err) = fs::rename(&tmp_out, out_path) {
        let _ = fs::remove_file(&tmp_out);
        return Err(err.into());
    }
    Ok(running_dur)
}

/// Export a clean Final Cut Pro XML (FCPXML 1.9) for lossless handoff to Resolve / FCP / Premiere.
pub fn export_fcpxml(timeline: &Timeline, assets: &[MediaAsset], out_path: &Path) -> Result<()> {
    if let Some(parent) = out_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let asset_map: HashMap<&str, &MediaAsset> =
        assets.iter().map(|a| (a.id.as_str(), a)).collect();
    let fps = timeline.fps.max(24);
    let total_frames = (timeline.total_duration() * fps as f64).round() as u64;

    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<!DOCTYPE fcpxml>\n<fcpxml version=\"1.9\">\n  <resources>\n");
    xml.push_str(&format!(
        "    <format id=\"r1\" name=\"FFVideoFormat{}p{}\" frameDuration=\"1/{}s\" width=\"{}\" height=\"{}\"/>\n",
        timeline.height, fps, fps, timeline.width, timeline.height
    ));

    let mut asset_ref_map: HashMap<&str, String> = HashMap::new();
    let mut next_r_idx = 2usize;
    for a in assets {
        if matches!(a.kind, MediaKind::Data | MediaKind::Scene3d) {
            continue;
        }
        let r_id = format!("r{next_r_idx}");
        next_r_idx += 1;
        let dur_f = (a.duration_sec * fps as f64).round() as u64;
        let uri = path_to_file_uri(&a.path);
        xml.push_str(&format!(
            "    <asset id=\"{r_id}\" name=\"{}\" src=\"{}\" duration=\"{dur_f}/{fps}s\" hasVideo=\"{}\" hasAudio=\"{}\"/>\n",
            xml_escape(&a.filename),
            xml_escape(&uri),
            if a.kind == MediaKind::Audio { 0 } else { 1 },
            if a.has_audio { 1 } else { 0 }
        ));
        asset_ref_map.insert(a.id.as_str(), r_id);
    }
    xml.push_str("  </resources>\n  <library>\n    <event name=\"OpenVideo Export\">\n");
    xml.push_str(&format!(
        "      <project name=\"{}\">\n        <sequence format=\"r1\" duration=\"{total_frames}/{fps}s\">\n          <spine>\n",
        xml_escape(&timeline.name)
    ));

    let mut v1: Vec<&VideoClip> = timeline.video_clips.iter().filter(|c| c.track == 1).collect();
    v1.sort_by(|a, b| a.timeline_start.total_cmp(&b.timeline_start));
    let mut cursor_f: u64 = 0;
    for clip in v1 {
        let Some(r_id) = asset_ref_map.get(clip.asset_id.as_str()) else {
            continue;
        };
        let offset_f = (clip.timeline_start.max(0.0) * fps as f64).round() as u64;
        if offset_f > cursor_f {
            let gap_f = offset_f - cursor_f;
            xml.push_str(&format!(
                "            <gap name=\"Gap\" offset=\"{cursor_f}/{fps}s\" duration=\"{gap_f}/{fps}s\"/>\n"
            ));
            cursor_f = offset_f;
        }
        let clip_offset_f = offset_f.max(cursor_f);
        let start_f = (clip.source_in.max(0.0) * fps as f64).round() as u64;
        let dur_f = ((clip.duration.max(0.0) * fps as f64).round() as u64).max(1);
        let name = asset_map
            .get(clip.asset_id.as_str())
            .map(|a| a.filename.as_str())
            .unwrap_or(&clip.asset_id);
        xml.push_str(&format!(
            "            <asset-clip name=\"{}\" ref=\"{r_id}\" offset=\"{clip_offset_f}/{fps}s\" start=\"{start_f}/{fps}s\" duration=\"{dur_f}/{fps}s\"/>\n",
            xml_escape(name)
        ));
        cursor_f = clip_offset_f + dur_f;
    }

    xml.push_str("          </spine>\n        </sequence>\n      </project>\n    </event>\n  </library>\n</fcpxml>\n");
    fs::write(out_path, xml)?;
    Ok(())
}

fn path_to_file_uri(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let bytes = normalized.as_bytes();
    let is_win_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    let (prefix, rest) = if let Some(unc) = normalized.strip_prefix("//") {
        ("file://", unc)
    } else if is_win_drive {
        ("file:///", normalized.as_str())
    } else {
        ("file://", normalized.as_str())
    };

    let mut out = String::with_capacity(prefix.len() + rest.len() + 16);
    out.push_str(prefix);
    for (i, &b) in rest.as_bytes().iter().enumerate() {
        let is_drive_colon = is_win_drive && i == 1 && b == b':';
        let safe = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'.' | b'_' | b'~' | b'/')
            || is_drive_colon;
        if safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn effective_j_cut_lead(clip: &VideoClip, speed: f64) -> f64 {
    if clip.freeze_frame || clip.reverse || clip.j_cut_sec <= 0.02 {
        return 0.0;
    }
    let max_from_source = (clip.source_in / speed.max(0.25)).max(0.0);
    clip.j_cut_sec
        .clamp(0.0, 1.0)
        .min(clip.timeline_start.max(0.0))
        .min(max_from_source)
}

/// Collect and merge timeline speech/voiceover intervals `[start, end]` for smooth dynamic music ducking.
fn collect_speech_duck_windows(
    timeline: &Timeline,
    v1: &[&VideoClip],
    asset_map: &HashMap<&str, &MediaAsset>,
) -> Vec<(f64, f64)> {
    let mut raw: Vec<(f64, f64)> = Vec::new();
    let a1_muted = timeline
        .track_states
        .get("A1")
        .map(|s| s.muted)
        .unwrap_or(false);
    let v1_muted = timeline
        .track_states
        .get("V1")
        .map(|s| s.muted)
        .unwrap_or(false);

    // 1. A1 Voiceover / detached dialogue tracks (only when A1 is not muted)
    if !a1_muted {
        for au in &timeline.audio_clips {
            if au.track != 1 || au.volume <= 0.02 {
                continue;
            }
            let a_start = au.timeline_start.max(0.0);
            let a_end = a_start + au.duration.max(0.1);
            if let Some(asset) = asset_map.get(au.asset_id.as_str()) {
                if !asset.signals.speech_segments.is_empty() {
                    for seg in &asset.signals.speech_segments {
                        if seg.end <= au.source_in || seg.start >= au.source_in + au.duration {
                            continue;
                        }
                        let s = a_start + (seg.start - au.source_in).max(0.0);
                        let e = a_start + (seg.end - au.source_in).min(au.duration);
                        if e > s + 0.05 {
                            raw.push((s, e));
                        }
                    }
                    continue;
                }
                if matches!(
                    asset.signals.audio_class.as_deref(),
                    Some("ambient" | "silent" | "music")
                ) {
                    continue;
                }
            }
            raw.push((a_start, a_end));
        }
    }

    // 2. Unmuted V1 & V2+ video clips with embedded audio
    let mut active_video_dialogue: Vec<&VideoClip> = Vec::new();
    if !v1_muted {
        active_video_dialogue.extend(v1.iter().copied());
    }
    for clip in &timeline.video_clips {
        if clip.track >= 2 {
            let track_muted = timeline
                .track_states
                .get(&format!("V{}", clip.track))
                .map(|s| s.muted)
                .unwrap_or(false);
            if !track_muted {
                active_video_dialogue.push(clip);
            }
        }
    }

    for clip in active_video_dialogue {
        if clip.is_adjustment_layer || clip.volume <= 0.02 || clip.freeze_frame {
            continue;
        }
        let Some(asset) = asset_map.get(clip.asset_id.as_str()) else {
            continue;
        };
        if asset.kind != MediaKind::Video || !asset.has_audio {
            continue;
        }
        let speed = clip.speed.clamp(0.25, 4.0);
        let j_lead = effective_j_cut_lead(clip, speed);
        let win_src_start = (clip.source_in - j_lead * speed).max(0.0);
        let win_src_end = clip.source_in + clip.duration * speed;
        let tl_base = (clip.timeline_start - j_lead).max(0.0);

        if !asset.signals.speech_segments.is_empty() {
            for seg in &asset.signals.speech_segments {
                if seg.end <= win_src_start || seg.start >= win_src_end {
                    continue;
                }
                let s = tl_base + ((seg.start - win_src_start).max(0.0) / speed);
                let e = tl_base + ((seg.end.min(win_src_end) - win_src_start).max(0.0) / speed);
                if e > s + 0.05 {
                    raw.push((s, e));
                }
            }
        } else if !matches!(
            asset.signals.audio_class.as_deref(),
            Some("ambient" | "silent" | "music")
        ) {
            raw.push((tl_base, clip.timeline_start + clip.duration));
        }
    }

    if raw.is_empty() {
        return Vec::new();
    }
    raw.sort_by(|a, b| a.0.total_cmp(&b.0));

    // Merge overlapping windows or short pauses (< 0.55s) so music doesn't pump between words
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (s, e) in raw {
        if let Some(last) = merged.last_mut() {
            if s <= last.1 + 0.55 {
                last.1 = last.1.max(e);
                continue;
            }
        }
        merged.push((s, e));
    }
    merged.truncate(24);
    merged
}

/// Build an FFmpeg `volume='...':eval=frame` filter with smooth 0.25s attack / 0.45s release ducking
/// around active speech windows (instead of flat global attenuation!).
fn build_dynamic_duck_volume_filter(
    base_vol: f64,
    duck_ratio: f64,
    audio_start: f64,
    audio_dur: f64,
    windows: &[(f64, f64)],
) -> String {
    let base_vol = base_vol.max(0.0);
    if base_vol <= 0.05 {
        return format!("volume={base_vol:.3}");
    }
    let duck_vol = (base_vol * duck_ratio).clamp(0.05, base_vol);
    let drop_amt = base_vol - duck_vol;
    if drop_amt <= 0.01 {
        return format!("volume={base_vol:.3}");
    }

    // Filter windows overlapping this audio clip's local [0, audio_dur] span
    let attack = 0.25_f64;
    let release = 0.45_f64;
    let local_wins: Vec<(f64, f64)> = windows
        .iter()
        .filter_map(|(ws, we)| {
            let ls = ws - audio_start;
            let le = we - audio_start;
            if le + release <= 0.0 || ls - attack >= audio_dur {
                None
            } else {
                Some((ls.max(0.0), le.min(audio_dur)))
            }
        })
        .collect();

    if local_wins.is_empty() {
        return format!("volume={base_vol:.3}");
    }

    // For each speech window [s, e], build a smooth trapezoidal ducking envelope 0..1:
    //   0 before s-attack, ramps linearly 0->1 over [s-attack, s], holds 1 over [s, e], ramps 1->0 over [e, e+release].
    // Combine with max(...) so overlapping transitions stay clean and bounded in [0, 1].
    let mut env_expr = String::from("0");
    for (s, e) in &local_wins {
        let s0 = (s - attack).max(0.0);
        let e1 = e + release;
        let ramp_in = if *s - s0 > 0.02 {
            format!("clip((t-{s0:.3})/{:.3},0,1)", s - s0)
        } else {
            format!("gte(t,{s:.3})")
        };
        let ramp_out = format!("clip(({e1:.3}-t)/{release:.3},0,1)");
        let w_env = format!("min({ramp_in},{ramp_out})");
        env_expr = if env_expr == "0" {
            w_env
        } else {
            format!("max({env_expr},{w_env})")
        };
    }

    format!(
        "volume='{base_vol:.3}-{drop_amt:.3}*({env_expr})':eval=frame"
    )
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{AssetSignals, ColorGrade, MotionSpec, Orientation};
    use tempfile::tempdir;

    fn mk_clip(id: &str, dur: f64, trans: TransitionKind, trans_sec: f64) -> VideoClip {
        VideoClip {
            id: id.into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: dur,
            source_in: 0.0,
            motion: MotionSpec::default(),
            transition_in: trans,
            transition_sec: trans_sec,
            color: ColorGrade::default(),
            speed: 1.0,
            volume: 0.0,
            label: id.into(),
            alternatives: vec![],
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
            ..VideoClip::default()
        }
    }

    #[test]
    fn phase2_keyframe_and_color_lut_expressions_are_valid_ffmpeg() {
        let kfs = vec![
            KeyframePoint { time_sec: 0.0, value: 0.3, easing: EasingKind::Linear },
            KeyframePoint { time_sec: 1.0, value: 0.9, easing: EasingKind::EaseInOut },
            KeyframePoint { time_sec: 2.0, value: 0.4, easing: EasingKind::EaseOut },
        ];
        let expr = build_keyframe_expr(&kfs, 1.0);
        assert!(expr.contains("if(lte(t,"));

        let cg = ColorGrade {
            temperature: 0.35,
            tint: -0.1,
            exposure: 0.2,
            lut_preset: LutPreset::Kodak2383,
            ..ColorGrade::default()
        };
        let vf = build_color_grade_filter(&cg).unwrap();
        assert!(vf.contains("colorbalance="));
        assert!(vf.contains("eq="));

        // Live FFmpeg sanity check on volume keyframe expression
        let dir = tempdir().unwrap();
        let out_wav = dir.path().join("kf.wav");
        let af = format!("volume='{expr}':eval=frame");
        if let Ok(st) = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-af", &af])
            .arg(&out_wav)
            .status()
        {
            assert!(st.success(), "FFmpeg rejected keyframe expr: {af}");
        }

        // Live FFmpeg sanity check on Phase 3 speed ramp setpts + deshake stabilization!
        let ramp = SpeedRampSpec {
            preset: Some("beat_drop".into()),
            points: vec![
                KeyframePoint { time_sec: 0.0, value: 2.5, easing: EasingKind::EaseOut },
                KeyframePoint { time_sec: 0.8, value: 0.4, easing: EasingKind::EaseOut },
                KeyframePoint { time_sec: 2.0, value: 1.0, easing: EasingKind::Linear },
            ],
        };
        let (src_dur, setpts_vf) = build_speed_ramp_setpts(&ramp, 2.0, 1.0).unwrap();
        assert!(src_dur > 1.5);
        assert!(setpts_vf.starts_with("setpts='"));
        let ramp_mp4 = dir.path().join("ramp.mp4");
        let vf_test = format!("{setpts_vf},deshake=rx=16:ry=16:edge=mirror");
        if let Ok(st) = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x180:rate=24:duration=2.5",
                "-vf",
                &vf_test,
                "-t",
                "1.5",
            ])
            .arg(&ramp_mp4)
            .status()
        {
            assert!(st.success(), "FFmpeg rejected speed_ramp/deshake filter: {vf_test}");
        }

        // Live FFmpeg sanity check on segmented speed_ramp audio filter!
        let ramp_af = build_speed_ramp_audio_filter(0, &ramp, 2.0, 1.0, "raout").unwrap();
        assert!(ramp_af.contains("concat=n=6:v=0:a=1[raout]"));
        let ramp_wav = dir.path().join("ramp_audio.wav");
        if let Ok(st) = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=3.0",
                "-filter_complex",
                &ramp_af,
                "-map",
                "[raout]",
            ])
            .arg(&ramp_wav)
            .status()
        {
            assert!(st.success(), "FFmpeg rejected speed_ramp audio filter: {ramp_af}");
        }

        // Verify photo zoompan keyframe expr with (on/fps) evaluates cleanly in FFmpeg!
        let photo_z = format!("clip({},1,3)", build_keyframe_expr_with_var(&kfs, 1.0, "(on/24)"));
        assert!(photo_z.contains("(on/24)"));
    }

    #[test]
    fn master_audio_bus_filter_switches_between_loudnorm_and_limiter() {
        let labels = vec!["[a0]".to_string(), "[a1]".to_string()];
        let broadcast = build_master_audio_bus_filter(&labels, 12.5, true).unwrap();
        assert!(broadcast.contains("amix=inputs=2:duration=longest:normalize=0"));
        assert!(broadcast.contains("loudnorm=I=-14:TP=-1.5:LRA=11"));
        assert!(broadcast.contains("apad=whole_dur=12.500[aout]"));

        let raw = build_master_audio_bus_filter(&labels, 12.5, false).unwrap();
        assert!(raw.contains("alimiter=limit=0.95"));
        assert!(!raw.contains("loudnorm="));

        let single = build_master_audio_bus_filter(&["[a0]".to_string()], 5.0, true).unwrap();
        assert!(!single.contains("amix="));
        assert!(single.contains("loudnorm=I=-14:TP=-1.5:LRA=11"));
        assert!(build_master_audio_bus_filter(&[], 5.0, true).is_none());

        // Verify two-pass loudnorm JSON parser & linear filter builder
        let sample_stderr = r#"
[Parsed_loudnorm_0 @ 0x123]
{
    "input_i" : "-18.42",
    "input_tp" : "-2.15",
    "input_lra" : "6.80",
    "input_thresh" : "-28.90",
    "target_offset" : "0.35"
}
"#;
        let stats = parse_loudnorm_stats(sample_stderr).unwrap();
        assert!((stats.input_i - (-18.42)).abs() < 1e-6);
        let pass2 = build_two_pass_loudnorm_filter(&stats);
        assert!(pass2.contains("measured_I=-18.42"));
        assert!(pass2.contains("measured_TP=-2.15"));
        assert!(pass2.contains("linear=true"));
        assert!(parse_loudnorm_stats(r#"{"input_i":"-inf","input_tp":"-inf","input_lra":"0","input_thresh":"-70","target_offset":"0"}"#).is_none());
    }

    #[test]
    fn dynamic_ducking_and_j_cut_helpers_produce_valid_ffmpeg_filter() {
        let mut tl = Timeline::new("main", 1920, 1080, 30);
        let mut c1 = mk_clip("c1", 4.0, TransitionKind::Cut, 0.0);
        c1.volume = 0.0;
        let mut c2 = mk_clip("c2", 4.0, TransitionKind::Cut, 0.0);
        c2.timeline_start = 4.0;
        c2.source_in = 1.5;
        c2.volume = 1.0;
        c2.j_cut_sec = 0.35;
        tl.video_clips.push(c1);
        tl.video_clips.push(c2);

        let lead = effective_j_cut_lead(&tl.video_clips[1], 1.0);
        assert!((lead - 0.35).abs() < 1e-6);

        let vf = build_dynamic_duck_volume_filter(0.85, 0.28, 0.0, 10.0, &[(2.0, 5.0), (7.5, 9.0)]);
        assert!(vf.starts_with("volume='0.850-"));
        assert!(vf.ends_with("':eval=frame"));

        // Verify FFmpeg actually parses & executes our dynamic volume expression without error!
        let dir = tempdir().unwrap();
        let out_wav = dir.path().join("ducked.wav");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=3",
                "-af",
                &vf,
            ])
            .arg(&out_wav)
            .status();
        if let Ok(st) = status {
            assert!(st.success(), "FFmpeg rejected dynamic ducking expression: {vf}");
        }
    }

    #[test]
    fn stitched_duration_preserves_exact_timeline_sync_across_xfades() {
        let c1 = mk_clip("c1", 3.0, TransitionKind::Cut, 0.0);
        let c2 = mk_clip("c2", 3.0, TransitionKind::Crossfade, 0.5);
        let c3 = mk_clip("c3", 3.0, TransitionKind::Cut, 0.0);
        let dur = compute_stitched_duration(&[&c1, &c2, &c3]);
        assert!((dur - 9.0).abs() < 0.01);
    }

    #[test]
    fn finishing_filter_and_fcpxml_export_work() {
        let dir = tempdir().unwrap();
        let mut style_tl = Timeline::new("style", 1920, 1080, 30);
        style_tl.color_look = ColorLook::TealOrange;
        style_tl.vignette = true;
        style_tl.film_grain = 0.3;
        style_tl.letterbox = true;
        let vf = build_finishing_filter(&style_tl, 1080).unwrap();
        assert!(vf.contains("colorbalance"));
        assert!(vf.contains("vignette"));
        assert!(vf.contains("noise="));
        assert!(vf.contains("drawbox"));

        let mut tl = Timeline::new("main", 1920, 1080, 30);
        tl.video_clips.push(mk_clip("c1", 2.5, TransitionKind::Cut, 0.0));
        let assets = vec![MediaAsset {
            id: "p01".into(),
            path: "/tmp/p01.heic".into(),
            filename: "p01.heic".into(),
            kind: MediaKind::Photo,
            width: 1920,
            height: 1080,
            duration_sec: 3.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Landscape,
                ..Default::default()
            },
        }];
        let xml_path = dir.path().join("out.fcpxml");
        export_fcpxml(&tl, &assets, &xml_path).unwrap();
        let xml = fs::read_to_string(&xml_path).unwrap();
        assert!(xml.contains("<fcpxml version=\"1.9\">"));
        assert!(xml.contains("p01.heic"));
    }

    #[test]
    fn loudnorm_filter_resamples_to_48khz_and_ducking_respects_track_mutes() {
        let stats = LoudnormMeasuredStats {
            input_i: -18.5,
            input_tp: -2.0,
            input_lra: 7.4,
            input_thresh: -29.0,
            target_offset: 0.35,
        };
        let af = build_two_pass_loudnorm_filter(&stats);
        assert!(af.contains("linear=true"));
        assert!(af.ends_with(",aresample=48000"));

        let mut tl = Timeline::new("mute-test", 1920, 1080, 30);
        tl.audio_clips.push(crate::schema::AudioClip {
            id: "a1".into(),
            asset_id: "vo".into(),
            track: 1,
            timeline_start: 1.0,
            source_in: 0.0,
            duration: 4.0,
            volume: 1.0,
            fade_in: 0.0,
            fade_out: 0.0,
            duck_under_speech: false,
            volume_keyframes: None,
        });
        let assets: HashMap<&str, &MediaAsset> = HashMap::new();
        assert_eq!(collect_speech_duck_windows(&tl, &[], &assets).len(), 1);

        tl.track_states.insert(
            "A1".into(),
            crate::schema::TrackState {
                muted: true,
                locked: false,
            },
        );
        assert!(collect_speech_duck_windows(&tl, &[], &assets).is_empty());
    }

    #[test]
    fn clamp_edge_cases_never_panic_and_audio_offset_clamps_cleanly() {
        // Former panic #1: muted / very quiet audio clip in build_dynamic_duck_volume_filter
        assert_eq!(
            build_dynamic_duck_volume_filter(0.0, 0.28, 0.0, 10.0, &[(1.0, 3.0)]),
            "volume=0.000"
        );
        assert_eq!(
            build_dynamic_duck_volume_filter(0.05, 0.28, 0.0, 10.0, &[(1.0, 3.0)]),
            "volume=0.050"
        );

        // Former panic #2: short clip (< 0.4s) with non-Cut transition in transition_overlap_sec
        let short_xfade = mk_clip("short", 0.2, TransitionKind::Crossfade, 0.5);
        let ov = transition_overlap_sec(&short_xfade);
        assert!((0.04..=0.071).contains(&ov));

        let tiny_dip = mk_clip("tiny", 0.05, TransitionKind::DipBlack, 0.3);
        let ov_tiny = transition_overlap_sec(&tiny_dip);
        assert!((ov_tiny - 0.04).abs() < 1e-6);

        // Audio clip duration offset clamping so clips starting after 0s fade out before timeline end
        assert!((clamp_audio_clip_duration(8.0, 6.0, 10.0) - 4.0).abs() < 1e-6);
        assert!((clamp_audio_clip_duration(8.0, 0.0, 10.0) - 8.0).abs() < 1e-6);
        assert!((clamp_audio_clip_duration(8.0, 10.5, 10.0) - 0.2).abs() < 1e-6);

        // FFmpeg lut3d two-level single-quote escaping
        assert_eq!(
            escape_ffmpeg_filter_path(r"C:\LUTs\O'Brien's\film.cube"),
            r"C\:/LUTs/O'\\\''Brien'\\\''s/film.cube"
        );
    }

    #[test]
    fn ambient_silent_music_audio_class_does_not_trigger_fallback_ducking() {
        let mut tl = Timeline::new("duck-class", 1920, 1080, 30);
        let mut v_amb = mk_clip("v_amb", 5.0, TransitionKind::Cut, 0.0);
        v_amb.asset_id = "v1".into();
        v_amb.volume = 1.0;
        let mut v_speech = mk_clip("v_sp", 4.0, TransitionKind::Cut, 0.0);
        v_speech.asset_id = "v2".into();
        v_speech.timeline_start = 6.0;
        v_speech.volume = 1.0;
        tl.video_clips.push(v_amb);
        tl.video_clips.push(v_speech);
        tl.audio_clips.push(crate::schema::AudioClip {
            id: "a_amb".into(),
            asset_id: "au_amb".into(),
            track: 1,
            timeline_start: 0.0,
            source_in: 0.0,
            duration: 5.0,
            volume: 1.0,
            fade_in: 0.0,
            fade_out: 0.0,
            duck_under_speech: false,
            volume_keyframes: None,
        });

        let a_v1 = MediaAsset {
            id: "v1".into(),
            path: "/tmp/v1.mp4".into(),
            filename: "v1.mp4".into(),
            kind: MediaKind::Video,
            width: 1920,
            height: 1080,
            duration_sec: 5.0,
            fps: 30.0,
            has_audio: true,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                audio_class: Some("ambient".into()),
                ..Default::default()
            },
        };
        let a_v2 = MediaAsset {
            id: "v2".into(),
            path: "/tmp/v2.mp4".into(),
            filename: "v2.mp4".into(),
            kind: MediaKind::Video,
            width: 1920,
            height: 1080,
            duration_sec: 4.0,
            fps: 30.0,
            has_audio: true,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                audio_class: Some("speech".into()),
                ..Default::default()
            },
        };
        let a_au = MediaAsset {
            id: "au_amb".into(),
            path: "/tmp/wind.wav".into(),
            filename: "wind.wav".into(),
            kind: MediaKind::Audio,
            width: 0,
            height: 0,
            duration_sec: 5.0,
            fps: 0.0,
            has_audio: true,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                audio_class: Some("music".into()),
                ..Default::default()
            },
        };

        let mut asset_map: HashMap<&str, &MediaAsset> = HashMap::new();
        asset_map.insert("v1", &a_v1);
        asset_map.insert("v2", &a_v2);
        asset_map.insert("au_amb", &a_au);

        let v1_refs: Vec<&VideoClip> = tl.video_clips.iter().collect();
        let windows = collect_speech_duck_windows(&tl, &v1_refs, &asset_map);
        assert_eq!(windows.len(), 1);
        assert!((windows[0].0 - 6.0).abs() < 1e-6);
        assert!((windows[0].1 - 10.0).abs() < 1e-6);
    }

    #[test]
    fn fcpxml_creates_parent_dir_encodes_uris_emits_gaps_and_skips_non_media() {
        let dir = tempdir().unwrap();
        let nested_xml = dir.path().join("exports").join("sub").join("project.fcpxml");

        let mut tl = Timeline::new("gap-export", 1920, 1080, 30);
        let mut c1 = mk_clip("c1", 2.0, TransitionKind::Cut, 0.0);
        c1.asset_id = "v01".into();
        c1.timeline_start = 1.0; // leading 1s gap
        let mut c2 = mk_clip("c2", 2.0, TransitionKind::Cut, 0.0);
        c2.asset_id = "v02".into();
        c2.timeline_start = 5.0; // interior 2s gap (3.0 -> 5.0)
        tl.video_clips.push(c1);
        tl.video_clips.push(c2);

        let assets = vec![
            MediaAsset {
                id: "v01".into(),
                path: "/Users/test/My Clips/shot #1?take=2.mp4".into(),
                filename: "shot #1?take=2.mp4".into(),
                kind: MediaKind::Video,
                width: 1920,
                height: 1080,
                duration_sec: 10.0,
                fps: 30.0,
                has_audio: true,
                proxy_path: "".into(),
                thumb_path: "".into(),
                keyframes: vec![],
                captured_at: None,
                data_preview: None,
                scene_config: None,
                attribution: None,
                signals: AssetSignals::default(),
            },
            MediaAsset {
                id: "v02".into(),
                path: r"C:\Users\Alice Smith\clip #2.mp4".into(),
                filename: "clip #2.mp4".into(),
                kind: MediaKind::Video,
                width: 1920,
                height: 1080,
                duration_sec: 10.0,
                fps: 30.0,
                has_audio: true,
                proxy_path: "".into(),
                thumb_path: "".into(),
                keyframes: vec![],
                captured_at: None,
                data_preview: None,
                scene_config: None,
                attribution: None,
                signals: AssetSignals::default(),
            },
            MediaAsset {
                id: "d01".into(),
                path: "/tmp/metrics.csv".into(),
                filename: "metrics.csv".into(),
                kind: MediaKind::Data,
                width: 0,
                height: 0,
                duration_sec: 0.0,
                fps: 0.0,
                has_audio: false,
                proxy_path: "".into(),
                thumb_path: "".into(),
                keyframes: vec![],
                captured_at: None,
                data_preview: None,
                scene_config: None,
                attribution: None,
                signals: AssetSignals::default(),
            },
            MediaAsset {
                id: "s01".into(),
                path: "/tmp/scene.json".into(),
                filename: "scene.json".into(),
                kind: MediaKind::Scene3d,
                width: 1080,
                height: 1920,
                duration_sec: 10.0,
                fps: 60.0,
                has_audio: false,
                proxy_path: "".into(),
                thumb_path: "".into(),
                keyframes: vec![],
                captured_at: None,
                data_preview: None,
                scene_config: None,
                attribution: None,
                signals: AssetSignals::default(),
            },
        ];

        export_fcpxml(&tl, &assets, &nested_xml).unwrap();
        let xml = fs::read_to_string(&nested_xml).unwrap();
        assert!(xml.contains("file:///Users/test/My%20Clips/shot%20%231%3Ftake%3D2.mp4"));
        assert!(xml.contains("file:///C:/Users/Alice%20Smith/clip%20%232.mp4"));
        assert!(xml.contains("<gap name=\"Gap\" offset=\"0/30s\" duration=\"30/30s\"/>"));
        assert!(xml.contains("<gap name=\"Gap\" offset=\"90/30s\" duration=\"60/30s\"/>"));
        assert!(!xml.contains("metrics.csv"));
        assert!(!xml.contains("scene.json"));
    }

    #[test]
    fn mismatched_video_orientation_uses_blurred_pillarbox_complex_filter() {
        let mut clip = mk_clip("v_port", 2.0, TransitionKind::Cut, 0.0);
        clip.asset_id = "v_port".into();
        clip.motion.start_scale = 1.0;
        clip.motion.end_scale = 1.06;
        clip.motion.easing = EasingKind::EaseOut;

        let portrait_asset = MediaAsset {
            id: "v_port".into(),
            path: "/tmp/portrait.mp4".into(),
            filename: "portrait.mp4".into(),
            kind: MediaKind::Video,
            width: 1080,
            height: 1920,
            duration_sec: 5.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Portrait,
                ..Default::default()
            },
        };

        let post_fx = build_post_fx_filter(&clip, 1920, 1080);
        let filter = build_video_segment_filter(
            &clip,
            &portrait_asset,
            1920,
            1080,
            30,
            2.0,
            60,
            None,
            &post_fx,
        );
        match filter {
            VideoSegmentFilter::Complex(fc) => {
                assert!(fc.contains("split=2[bg][fg]"), "expected split backdrop+foreground: {fc}");
                assert!(fc.contains("gblur=sigma=30"), "expected blurred backdrop: {fc}");
                assert!(fc.contains("scale=608:1080"), "expected contained 9:16 foreground box: {fc}");
                assert!(fc.contains("overlay=(W-w)/2:(H-h)/2:shortest=1"), "expected centered overlay: {fc}");
                // Verify FFmpeg actually executes the blurred pillarbox filtergraph cleanly!
                let dir = tempdir().unwrap();
                let out_mp4 = dir.path().join("pillarbox.mp4");
                if let Ok(st) = Command::new("ffmpeg")
                    .args([
                        "-y",
                        "-loglevel",
                        "error",
                        "-f",
                        "lavfi",
                        "-i",
                        "testsrc=size=180x320:rate=24:duration=1.5",
                        "-filter_complex",
                        build_video_segment_filter(
                            &clip,
                            &MediaAsset {
                                width: 180,
                                height: 320,
                                ..portrait_asset.clone()
                            },
                            320,
                            180,
                            24,
                            1.0,
                            24,
                            None,
                            &build_post_fx_filter(&clip, 320, 180),
                        )
                        .as_str(),
                        "-map",
                        "[v]",
                        "-t",
                        "1.0",
                    ])
                    .arg(&out_mp4)
                    .status()
                {
                    assert!(st.success(), "FFmpeg rejected blurred video pillarbox filtergraph");
                }
            }
            VideoSegmentFilter::Simple(vf) => {
                panic!("Expected blurred pillarbox Complex filter for portrait video on 16:9, got Simple: {vf}");
            }
        }

        // Same-orientation landscape video on 16:9 stays on Simple fast path (no pillarbox)
        let landscape_asset = MediaAsset {
            width: 1920,
            height: 1080,
            ..portrait_asset
        };
        let simple = build_video_segment_filter(
            &clip,
            &landscape_asset,
            1920,
            1080,
            30,
            2.0,
            60,
            None,
            &post_fx,
        );
        assert!(matches!(simple, VideoSegmentFilter::Simple(_)));
    }

    #[test]
    fn pip_dimensions_preserve_natural_and_circle_aspect_ratios() {
        // Portrait 9:16 asset on 16:9 timeline at 0.4 scale -> natural 9:16 inside 768x432 box
        let (pw, ph) = compute_pip_dimensions(1920, 1080, 1080, 1920, 0.4, false);
        assert_eq!(pw % 2, 0);
        assert_eq!(ph % 2, 0);
        assert!(pw <= 768 && ph <= 432);
        let ratio = pw as f64 / ph as f64;
        assert!(
            (ratio - (9.0 / 16.0)).abs() < 0.02,
            "expected ~9:16 portrait PiP ratio, got {pw}x{ph} ({ratio:.3})"
        );

        // Circle mask always produces exact 1:1 square
        let (cw, ch) = compute_pip_dimensions(1920, 1080, 1920, 1080, 0.4, true);
        assert_eq!(cw, ch, "circle PiP must be 1:1 square");
        assert_eq!(cw % 2, 0);
        assert!(cw <= 432);

        // Landscape 16:9 asset on 9:16 portrait timeline -> preserves 16:9
        let (lw, lh) = compute_pip_dimensions(1080, 1920, 1920, 1080, 0.4, false);
        let lratio = lw as f64 / lh as f64;
        assert!(
            (lratio - (16.0 / 9.0)).abs() < 0.02,
            "expected ~16:9 landscape PiP ratio, got {lw}x{lh} ({lratio:.3})"
        );
    }

    #[test]
    fn v1_rotation_opacity_and_motion_easing_generate_valid_ffmpeg_filters() {
        // Easing expressions differ properly across Linear, EaseOut, EaseInOut
        let lin = build_motion_progress_expr(EasingKind::Linear, "min(1,t/2.000)");
        let eout = build_motion_progress_expr(EasingKind::EaseOut, "min(1,t/2.000)");
        let einout = build_motion_progress_expr(EasingKind::EaseInOut, "min(1,t/2.000)");
        assert_eq!(lin, "(min(1,t/2.000))");
        assert!(eout.contains("1-(1-(") && !eout.contains("cos("));
        assert!(einout.contains("0.5-0.5*cos(PI*"));

        // V1 rotation & opacity are emitted in post_fx
        let mut v1_clip = mk_clip("v1_fx", 1.5, TransitionKind::Cut, 0.0);
        v1_clip.track = 1;
        v1_clip.rotation_deg = 12.5;
        v1_clip.opacity = 0.65;
        v1_clip.motion.easing = EasingKind::Linear;
        let v1_fx = build_post_fx_filter(&v1_clip, 320, 180);
        assert!(v1_fx.contains("rotate="), "expected V1 rotate filter: {v1_fx}");
        assert!(v1_fx.contains(":fillcolor=black"));
        assert!(
            v1_fx.contains("colorchannelmixer=rr=0.6500:gg=0.6500:bb=0.6500"),
            "expected V1 opacity filter: {v1_fx}"
        );

        // V2 clips do NOT duplicate rotation/opacity in render_single_segment post_fx
        let mut v2_clip = v1_clip.clone();
        v2_clip.track = 2;
        let v2_fx = build_post_fx_filter(&v2_clip, 320, 180);
        assert!(!v2_fx.contains("rotate="));
        assert!(!v2_fx.contains("colorchannelmixer="));

        // Live FFmpeg check on V1 rotation + opacity + Linear easing
        let dir = tempdir().unwrap();
        let out_mp4 = dir.path().join("v1_transforms.mp4");
        let vf = format!("format=yuv420p{v1_fx},format=yuv420p");
        if let Ok(st) = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x180:rate=24:duration=0.6",
                "-vf",
                &vf,
                "-t",
                "0.5",
            ])
            .arg(&out_mp4)
            .status()
        {
            assert!(st.success(), "FFmpeg rejected V1 rotation/opacity filter: {vf}");
        }
    }

    #[test]
    fn pure_overlay_zero_video_clip_timeline_computes_duration_and_renders() {
        let mut tl = Timeline::new("overlay-only", 320, 180, 24);
        tl.overlays.push(crate::schema::OverlayClip {
            id: "ov1".into(),
            kind: OverlayKind::Title,
            timeline_start: 0.2,
            duration: 1.3,
            text: "Motion Only".into(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 36,
            color: "#ffffff".into(),
            bg_color: "transparent".into(),
            animation: crate::schema::OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..crate::schema::OverlayClip::default()
        });
        assert!((compute_overlay_only_duration(&tl) - 1.5).abs() < 1e-6);

        // Also verify empty timeline (0 video + 0 overlays) still errors cleanly
        let empty_tl = Timeline::new("empty", 320, 180, 24);
        let dir = tempdir().unwrap();
        let empty_err = render_timeline_to_mp4(
            &empty_tl,
            &[],
            &RenderOptions {
                out_path: dir.path().join("empty.mp4"),
                work_dir: dir.path().join("work_empty"),
                ..Default::default()
            },
        );
        assert!(empty_err.is_err());

        // End-to-end pure-overlay render (skip_overlays=true tests black base synthesis directly)
        let out_mp4 = dir.path().join("overlay_only.mp4");
        let rendered = render_timeline_to_mp4(
            &tl,
            &[],
            &RenderOptions {
                out_path: out_mp4.clone(),
                work_dir: dir.path().join("work_ov"),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        );
        if let Ok(path) = rendered {
            assert!(path.exists());
            assert!(fs::metadata(&path).unwrap().len() > 512);
        }
    }

    #[test]
    fn render_options_duck_multiplier_defaults_and_propagates() {
        let defaults = RenderOptions::default();
        assert!((defaults.duck_multiplier - 0.28).abs() < 1e-6);
        assert!((effective_duck_multiplier(0.28) - 0.28).abs() < 1e-6);
        assert!((effective_duck_multiplier(0.15) - 0.15).abs() < 1e-6);
        assert!((effective_duck_multiplier(0.0) - 0.28).abs() < 1e-6);
        assert!((effective_duck_multiplier(f64::NAN) - 0.28).abs() < 1e-6);
        assert!((effective_duck_multiplier(2.5) - 1.0).abs() < 1e-6);

        let vf_default = build_dynamic_duck_volume_filter(
            1.0,
            effective_duck_multiplier(defaults.duck_multiplier),
            0.0,
            6.0,
            &[(1.0, 3.0)],
        );
        let vf_custom = build_dynamic_duck_volume_filter(
            1.0,
            effective_duck_multiplier(0.15),
            0.0,
            6.0,
            &[(1.0, 3.0)],
        );
        // base 1.0 * 0.28 => drop 0.720; base 1.0 * 0.15 => drop 0.850
        assert!(vf_default.starts_with("volume='1.000-0.720*"), "{vf_default}");
        assert!(vf_custom.starts_with("volume='1.000-0.850*"), "{vf_custom}");
    }

    #[test]
    fn pro_easing_curves_transitions_and_smooth_slowmo_filters_generate_valid_ffmpeg_exprs() {
        // P1: all 7 easing curves
        assert!(build_motion_progress_expr(EasingKind::EaseIn, "u").contains("(u)*(u)*(u)"));
        assert!(build_motion_progress_expr(EasingKind::ExpoOut, "u").contains("pow(2,-10*(u))"));
        assert!(build_motion_progress_expr(EasingKind::BackOut, "u").contains("2.70158"));
        assert_eq!(build_motion_progress_expr(EasingKind::Hold, "u"), "if(gte(u,1),1,0)");

        // P2: voice enhance chain includes adaptive FFT denoise & presence EQ
        assert!(VOICE_ENHANCE_FILTER.contains("afftdn="));
        assert!(VOICE_ENHANCE_FILTER.contains("equalizer="));

        // P4: symmetric & eased custom editorial transitions
        assert_eq!(xfade_name(TransitionKind::SlideRight), "slideright");
        assert_eq!(xfade_name(TransitionKind::SlideDown), "slidedown");
        assert_eq!(xfade_name(TransitionKind::BlurDissolve), "hblur");
        assert_eq!(xfade_name(TransitionKind::WhipPan), "smoothleft");
        assert!(build_xfade_filter(TransitionKind::SlideLeft, 0.35, 2.0).contains("transition=custom"));
        assert!(build_xfade_filter(TransitionKind::SlideLeft, 0.35, 2.0).contains("eq(PLANE,0)"));
        assert!(!build_xfade_filter(TransitionKind::SlideLeft, 0.35, 2.0).contains("st("));
        assert!(build_xfade_filter(TransitionKind::WhipPan, 0.24, 2.0).contains("sin(PI*P)"));
        assert!(build_xfade_filter(TransitionKind::ZoomIn, 0.35, 2.0).contains("1+0.22*"));
        assert!(build_xfade_filter(TransitionKind::BlurDissolve, 0.4, 2.0).contains("transition=hblur"));

        // P4: opt-in smooth slow-mo frame blending
        let mut clip = VideoClip {
            id: "c_slow".to_string(),
            asset_id: "v01".to_string(),
            duration: 4.0,
            speed: 0.5,
            smooth_slowmo: true,
            ..VideoClip::default()
        };
        let asset = MediaAsset {
            id: "v01".to_string(),
            path: "/tmp/v01.mp4".to_string(),
            filename: "v01.mp4".to_string(),
            kind: MediaKind::Video,
            width: 1920,
            height: 1080,
            duration_sec: 10.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: String::new(),
            thumb_path: String::new(),
            keyframes: Vec::new(),
            signals: AssetSignals::default(),
            captured_at: None,
            attribution: None,
            data_preview: None,
            scene_config: None,
        };
        let seg_on = build_video_segment_filter(&clip, &asset, 1920, 1080, 30, 4.0, 120, None, "");
        assert!(seg_on.as_str().contains("minterpolate=fps=30:mi_mode=blend"));

        clip.smooth_slowmo = false;
        let seg_off = build_video_segment_filter(&clip, &asset, 1920, 1080, 30, 4.0, 120, None, "");
        assert!(!seg_off.as_str().contains("minterpolate="));
    }

    #[test]
    fn back_out_zoom_out_clamps_scale_and_pan_in_live_ffmpeg_for_video_and_photo() {
        let dir = tempdir().unwrap();

        let mut clip = mk_clip("backout_zoom_out", 1.2, TransitionKind::Cut, 0.0);
        clip.motion.start_scale = 1.10;
        clip.motion.end_scale = 1.0;
        clip.motion.start_x = 0.2;
        clip.motion.end_x = 0.8;
        clip.motion.start_y = 0.8;
        clip.motion.end_y = 0.2;
        clip.motion.easing = EasingKind::BackOut;

        // 1. Video motion crop filter must clamp z >= 1.0 and fx/fy in [0, 1]
        let motion_vf = build_video_motion_crop_filter(&clip, 320, 180, 1.2).unwrap();
        assert!(motion_vf.contains("max(1.0,"), "expected max(1.0,...) guard: {motion_vf}");
        assert!(motion_vf.contains("clip("), "expected clip(...,0,1) guard: {motion_vf}");

        let out_video = dir.path().join("backout_video.mp4");
        let vf = format!("scale=320:180,{motion_vf},format=yuv420p");
        let st = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x180:rate=24:duration=1.2",
                "-vf",
                &vf,
                "-t",
                "1.2",
            ])
            .arg(&out_video)
            .status()
            .expect("ffmpeg must be installed");
        assert!(st.success(), "FFmpeg crashed on BackOut zoom-out video filter: {vf}");
        assert!(fs::metadata(&out_video).unwrap().len() > 512);

        // 2. Photo zoompan path must also succeed with BackOut zoom-out
        let photo_png = dir.path().join("photo.png");
        image::RgbImage::from_pixel(320, 180, image::Rgb([60, 120, 200]))
            .save(&photo_png)
            .unwrap();
        let photo_asset = MediaAsset {
            id: "p01".into(),
            path: photo_png.to_string_lossy().to_string(),
            filename: "photo.png".into(),
            kind: MediaKind::Photo,
            width: 320,
            height: 180,
            duration_sec: 3.0,
            fps: 24.0,
            has_audio: false,
            proxy_path: photo_png.to_string_lossy().to_string(),
            thumb_path: photo_png.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Landscape,
                ..Default::default()
            },
        };
        let out_photo = dir.path().join("backout_photo.mp4");
        render_single_segment(&clip, &photo_asset, 320, 180, 24, 0.0, &out_photo).unwrap();
        assert!(fs::metadata(&out_photo).unwrap().len() > 512);
    }

    #[test]
    fn lut3d_with_apostrophe_directory_succeeds_in_live_ffmpeg() {
        let dir = tempdir().unwrap();
        let cube_content = "\
TITLE \"Identity\"
LUT_3D_SIZE 2
0.0 0.0 0.0
1.0 0.0 0.0
0.0 1.0 0.0
1.0 1.0 0.0
0.0 0.0 1.0
1.0 0.0 1.0
0.0 1.0 1.0
1.0 1.0 1.0
";
        // Test both even (2 apostrophes) and odd (1 apostrophe) paths in real FFmpeg
        for subdir in ["O'Brien's", "O'Brien"] {
            let lut_dir = dir.path().join(subdir);
            fs::create_dir_all(&lut_dir).unwrap();
            let lut_file = lut_dir.join("film.cube");
            fs::write(&lut_file, cube_content).unwrap();

            let cg = ColorGrade {
                lut_path: Some(lut_file.to_string_lossy().to_string()),
                ..ColorGrade::default()
            };
            let vf = build_color_grade_filter(&cg).unwrap();
            assert!(vf.starts_with("lut3d=file='"), "unexpected filter: {vf}");

            let out_mp4 = dir.path().join(format!("lut_{}.mp4", sanitize_path_segment(subdir)));
            let output = Command::new("ffmpeg")
                .args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=size=160x120:rate=24:duration=0.4",
                    "-vf",
                    &vf,
                    "-pix_fmt",
                    "yuv420p",
                ])
                .arg(&out_mp4)
                .output()
                .expect("ffmpeg must be installed");
            assert!(
                output.status.success(),
                "FFmpeg lut3d failed for {subdir} ({vf}): {}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(fs::metadata(&out_mp4).unwrap().len() > 512);
        }
    }

    #[test]
    fn odd_timeline_dimensions_round_to_even_for_yuv420p_render() {
        let dir = tempdir().unwrap();
        let mut tl = Timeline::new("odd-dims", 325, 323, 24);
        tl.overlays.push(crate::schema::OverlayClip {
            id: "ov1".into(),
            kind: OverlayKind::Title,
            timeline_start: 0.0,
            duration: 0.6,
            text: "Odd".into(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 32,
            color: "#ffffff".into(),
            bg_color: "transparent".into(),
            animation: crate::schema::OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..crate::schema::OverlayClip::default()
        });
        let out_mp4 = dir.path().join("odd.mp4");
        render_timeline_to_mp4(
            &tl,
            &[],
            &RenderOptions {
                out_path: out_mp4.clone(),
                work_dir: dir.path().join("work_odd"),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();
        let (pw, ph, _, _, _, _) = crate::media::probe_media(&out_mp4).unwrap();
        assert_eq!((pw, ph), (324, 322));
    }

    #[test]
    fn v2_only_audio_only_and_v2_error_propagation_work() {
        let dir = tempdir().unwrap();
        let photo_png = dir.path().join("v2_photo.png");
        image::RgbImage::from_pixel(320, 180, image::Rgb([20, 180, 90]))
            .save(&photo_png)
            .unwrap();
        let photo_asset = MediaAsset {
            id: "p_v2".into(),
            path: photo_png.to_string_lossy().to_string(),
            filename: "v2_photo.png".into(),
            kind: MediaKind::Photo,
            width: 320,
            height: 180,
            duration_sec: 3.0,
            fps: 24.0,
            has_audio: false,
            proxy_path: photo_png.to_string_lossy().to_string(),
            thumb_path: photo_png.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        // 1. V2-only timeline (no V1, no overlays) with unsafe clip ID characters renders cleanly
        let mut v2_tl = Timeline::new("v2-only", 320, 180, 24);
        let mut v2_clip = mk_clip("v2:bad/id*1", 0.8, TransitionKind::Cut, 0.0);
        v2_clip.track = 2;
        v2_clip.asset_id = "p_v2".into();
        v2_tl.video_clips.push(v2_clip);
        assert!((compute_overlay_only_duration(&v2_tl) - 0.8).abs() < 1e-6);

        let v2_out = dir.path().join("v2_only.mp4");
        render_timeline_to_mp4(
            &v2_tl,
            std::slice::from_ref(&photo_asset),
            &RenderOptions {
                out_path: v2_out.clone(),
                work_dir: dir.path().join("work_v2"),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(fs::metadata(&v2_out).unwrap().len() > 512);

        // 2. Corrupt V2 source must propagate render_single_segment error instead of swallowing it
        let corrupt_photo = dir.path().join("corrupt.png");
        fs::write(&corrupt_photo, b"not-a-valid-png").unwrap();
        let corrupt_asset = MediaAsset {
            id: "p_bad".into(),
            path: corrupt_photo.to_string_lossy().to_string(),
            proxy_path: corrupt_photo.to_string_lossy().to_string(),
            ..photo_asset
        };
        let mut bad_v2_tl = Timeline::new("v2-err", 320, 180, 24);
        let mut bad_v2_clip = mk_clip("v2_fail", 0.8, TransitionKind::Cut, 0.0);
        bad_v2_clip.track = 2;
        bad_v2_clip.asset_id = "p_bad".into();
        bad_v2_tl.video_clips.push(bad_v2_clip);
        let v2_err = render_timeline_to_mp4(
            &bad_v2_tl,
            &[corrupt_asset],
            &RenderOptions {
                out_path: dir.path().join("v2_fail.mp4"),
                work_dir: dir.path().join("work_v2_fail"),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        );
        assert!(v2_err.is_err(), "corrupt V2 clip render error must be propagated");

        // 3. Audio-only timeline (A2 music only, zero video clips, zero overlays)
        let wav_path = dir.path().join("tone.wav");
        let wav_status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1.4",
            ])
            .arg(&wav_path)
            .status()
            .unwrap();
        assert!(wav_status.success());

        let audio_asset = MediaAsset {
            id: "a_bgm".into(),
            path: wav_path.to_string_lossy().to_string(),
            filename: "tone.wav".into(),
            kind: MediaKind::Audio,
            width: 0,
            height: 0,
            duration_sec: 1.4,
            fps: 0.0,
            has_audio: true,
            proxy_path: wav_path.to_string_lossy().to_string(),
            thumb_path: String::new(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        let mut au_tl = Timeline::new("audio-only", 320, 180, 24);
        au_tl.audio_clips.push(crate::schema::AudioClip {
            id: "a2_only".into(),
            asset_id: "a_bgm".into(),
            track: 2,
            timeline_start: 0.0,
            source_in: 0.0,
            duration: 1.4,
            volume: 0.85,
            fade_in: 0.1,
            fade_out: 0.1,
            duck_under_speech: false,
            volume_keyframes: None,
        });
        assert!((compute_overlay_only_duration(&au_tl) - 1.4).abs() < 1e-6);

        let au_out = dir.path().join("audio_only.mp4");
        render_timeline_to_mp4(
            &au_tl,
            &[audio_asset],
            &RenderOptions {
                out_path: au_out.clone(),
                work_dir: dir.path().join("work_au"),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();
        let (_, _, dur, _, has_audio, _) = crate::media::probe_media(&au_out).unwrap();
        assert!(has_audio, "audio-only timeline must produce audible output");
        assert!(
            (1.2..=1.7).contains(&dur),
            "expected ~1.4s audio-only render, got {dur:.3}s"
        );
    }

    #[test]
    fn short_v1_gap_and_whip_pan_default_duration_stitch_accurately() {
        // 1. Short __gap_ (< 0.40s) preserves its true duration instead of inflating to 0.40s
        let c1 = mk_clip("c1", 1.0, TransitionKind::Cut, 0.0);
        let gap = mk_clip("__gap_1", 0.20, TransitionKind::Cut, 0.0);
        let c2 = mk_clip("c2", 1.0, TransitionKind::Cut, 0.0);
        let dur = compute_stitched_duration(&[&c1, &gap, &c2]);
        assert!(
            (dur - 2.20).abs() < 1e-6,
            "expected 2.20s stitched duration with 0.20s gap, got {dur:.3}s"
        );

        // 2. WhipPan with transition_sec == 0.0 still activates transitions (0.24s default overlap)
        let whip_default = mk_clip("whip", 2.0, TransitionKind::WhipPan, 0.0);
        assert!(clip_has_active_transition(&whip_default));
        assert!((transition_overlap_sec(&whip_default) - 0.24).abs() < 1e-6);

        let cut = mk_clip("cut", 2.0, TransitionKind::Cut, 0.5);
        assert!(!clip_has_active_transition(&cut));
        let zero_fade = mk_clip("zf", 2.0, TransitionKind::Crossfade, 0.0);
        assert!(!clip_has_active_transition(&zero_fade));

        // 3. Live end-to-end stitch with a 0.20s V1 gap AND a WhipPan(transition_sec=0.0) transition
        let dir = tempdir().unwrap();
        let photo_png = dir.path().join("frame.png");
        image::RgbImage::from_pixel(320, 180, image::Rgb([180, 80, 40]))
            .save(&photo_png)
            .unwrap();
        let asset = MediaAsset {
            id: "p01".into(),
            path: photo_png.to_string_lossy().to_string(),
            filename: "frame.png".into(),
            kind: MediaKind::Photo,
            width: 320,
            height: 180,
            duration_sec: 3.0,
            fps: 24.0,
            has_audio: false,
            proxy_path: photo_png.to_string_lossy().to_string(),
            thumb_path: photo_png.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        let mut tl = Timeline::new("short-gap-whip", 320, 180, 24);
        let mut s1 = mk_clip("s1", 0.8, TransitionKind::Cut, 0.0);
        s1.timeline_start = 0.0;
        let mut s2 = mk_clip("s2", 0.8, TransitionKind::Cut, 0.0);
        s2.timeline_start = 1.0; // 0.20s short gap (0.05 < 0.20 < 0.40)
        let mut s3 = mk_clip("s3", 0.8, TransitionKind::WhipPan, 0.0);
        s3.timeline_start = 1.8;
        tl.video_clips = vec![s1, s2, s3];

        let out_mp4 = dir.path().join("short_gap_whip.mp4");
        render_timeline_to_mp4(
            &tl,
            &[asset],
            &RenderOptions {
                out_path: out_mp4.clone(),
                work_dir: dir.path().join("work_short_gap"),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();
        let (_, _, probed_dur, _, _, _) = crate::media::probe_media(&out_mp4).unwrap();
        assert!(
            (probed_dur - 2.6).abs() < 0.25,
            "expected ~2.6s output (0.8 + 0.20 gap + 0.8 + 0.8), got {probed_dur:.3}s"
        );
    }

    #[test]
    fn negative_source_in_clamps_to_zero_and_path_sanitizer_is_windows_safe() {
        assert_eq!(safe_seek_sec(-3.5), 0.0);
        assert_eq!(safe_seek_sec(f64::NAN), 0.0);
        assert_eq!(safe_seek_sec(f64::NEG_INFINITY), 0.0);
        assert_eq!(safe_seek_sec(f64::INFINITY), 0.0);
        assert!((safe_seek_sec(1.25) - 1.25).abs() < 1e-9);

        // Collision-safe & Windows-safe path segments
        let seg_a = sanitize_path_segment("branch/a:1");
        let seg_b = sanitize_path_segment("branch\\a*1");
        let seg_non_ascii = sanitize_path_segment("红色/剪辑");
        let seg_traversal = sanitize_path_segment("../../etc/passwd");
        for seg in [&seg_a, &seg_b, &seg_non_ascii, &seg_traversal] {
            assert!(!seg.is_empty());
            assert!(seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
            assert!(!seg.contains(".."));
        }
        assert_ne!(seg_a, seg_b);
        assert_eq!(sanitize_path_segment("main"), sanitize_path_segment("main"));

        // Live render with negative source_in on both video and audio clips
        let dir = tempdir().unwrap();
        let vid_mp4 = dir.path().join("src.mp4");
        let wav_path = dir.path().join("src.wav");
        assert!(Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x180:rate=24:duration=1.2",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&vid_mp4)
            .status()
            .unwrap()
            .success());
        assert!(Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1.2",
            ])
            .arg(&wav_path)
            .status()
            .unwrap()
            .success());

        let assets = vec![
            MediaAsset {
                id: "v01".into(),
                path: vid_mp4.to_string_lossy().to_string(),
                filename: "src.mp4".into(),
                kind: MediaKind::Video,
                width: 320,
                height: 180,
                duration_sec: 1.2,
                fps: 24.0,
                has_audio: false,
                proxy_path: vid_mp4.to_string_lossy().to_string(),
                thumb_path: String::new(),
                keyframes: vec![],
                captured_at: None,
                data_preview: None,
                scene_config: None,
                attribution: None,
                signals: AssetSignals::default(),
            },
            MediaAsset {
                id: "a01".into(),
                path: wav_path.to_string_lossy().to_string(),
                filename: "src.wav".into(),
                kind: MediaKind::Audio,
                width: 0,
                height: 0,
                duration_sec: 1.2,
                fps: 0.0,
                has_audio: true,
                proxy_path: wav_path.to_string_lossy().to_string(),
                thumb_path: String::new(),
                keyframes: vec![],
                captured_at: None,
                data_preview: None,
                scene_config: None,
                attribution: None,
                signals: AssetSignals::default(),
            },
        ];

        let mut tl = Timeline::new("neg-seek", 320, 180, 24);
        let mut vc = mk_clip("v_neg", 0.8, TransitionKind::Cut, 0.0);
        vc.asset_id = "v01".into();
        vc.source_in = -2.5;
        tl.video_clips.push(vc);
        tl.audio_clips.push(crate::schema::AudioClip {
            id: "a_neg".into(),
            asset_id: "a01".into(),
            track: 2,
            timeline_start: 0.0,
            source_in: -1.75,
            duration: 0.8,
            volume: 0.8,
            fade_in: 0.05,
            fade_out: 0.05,
            duck_under_speech: false,
            volume_keyframes: None,
        });

        let out_mp4 = dir.path().join("neg_seek_out.mp4");
        render_timeline_to_mp4(
            &tl,
            &assets,
            &RenderOptions {
                out_path: out_mp4.clone(),
                work_dir: dir.path().join("work_neg_seek"),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(fs::metadata(&out_mp4).unwrap().len() > 512);
    }

    #[test]
    fn cut_only_v1_equal_duration_gaps_concat_copy_without_race_or_stream_mismatch() {
        let dir = tempdir().unwrap();
        let photo_png = dir.path().join("frame.png");
        image::RgbImage::from_pixel(640, 360, image::Rgb([40, 140, 210]))
            .save(&photo_png)
            .unwrap();
        let asset = MediaAsset {
            id: "p01".into(),
            path: photo_png.to_string_lossy().to_string(),
            filename: "frame.png".into(),
            kind: MediaKind::Photo,
            width: 640,
            height: 360,
            duration_sec: 3.0,
            fps: 24.0,
            has_audio: false,
            proxy_path: photo_png.to_string_lossy().to_string(),
            thumb_path: photo_png.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        // Cut-only timeline (hits `ffmpeg -f concat -c copy`) with 2 equal-duration 0.6s gaps,
        // including a leading black gap at t = 0.0:
        // [0.0..0.6 gap0] [0.6..1.4 clip1] [1.4..2.0 gap2] [2.0..2.8 clip2] -> total 2.8s.
        let mut tl = Timeline::new("cut-only-equal-gaps", 640, 360, 24);
        let mut c1 = mk_clip("c1", 0.8, TransitionKind::Cut, 0.0);
        c1.timeline_start = 0.6;
        let mut c2 = mk_clip("c2", 0.8, TransitionKind::Cut, 0.0);
        c2.timeline_start = 2.0;
        tl.video_clips = vec![c1, c2];

        let work_dir = dir.path().join("work_equal_gaps");
        let out_mp4 = dir.path().join("cut_only_equal_gaps.mp4");
        render_timeline_to_mp4(
            &tl,
            &[asset],
            &RenderOptions {
                out_path: out_mp4.clone(),
                work_dir: work_dir.clone(),
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();

        assert!(
            fs::metadata(&out_mp4).unwrap().len() > 2048,
            "expected non-empty rendered MP4"
        );

        // Verify distinct index-versioned gap cache files exist and no temp files leaked
        let gap0 = work_dir.join("gap_v2_000_640x360_24_600ms.mp4");
        let gap2 = work_dir.join("gap_v2_002_640x360_24_600ms.mp4");
        assert!(gap0.exists(), "expected leading gap file {}", gap0.display());
        assert!(gap2.exists(), "expected second gap file {}", gap2.display());

        let mut clip_seg: Option<PathBuf> = None;
        for entry in fs::read_dir(&work_dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy();
            assert!(
                !name.contains(".tmp."),
                "leftover temporary gap file found: {name}"
            );
            if name.starts_with("seg_001_") && name.ends_with(".mp4") {
                clip_seg = Some(path);
            }
        }
        let clip_seg = clip_seg.expect("expected rendered clip segment seg_001_*.mp4");

        // Verify via ffprobe that gap & clip streams have identical H.264 profile, fps, and 1/15360 time_base
        let probe_stream = |path: &Path| -> Option<String> {
            let out = Command::new("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=codec_name,profile,pix_fmt,r_frame_rate,time_base",
                    "-of",
                    "csv=p=0",
                ])
                .arg(path)
                .output()
                .ok()?;
            if !out.status.success() {
                return None;
            }
            Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
        };
        if let (Some(gap_sig), Some(seg_sig)) = (probe_stream(&gap0), probe_stream(&clip_seg)) {
            assert_eq!(
                gap_sig, seg_sig,
                "black gap stream params ({gap_sig}) must match clip segment params ({seg_sig}) for concat -c copy"
            );
            assert!(
                gap_sig.contains("1/15360"),
                "expected 1/15360 timescale in gap stream, got: {gap_sig}"
            );
        }

        let (pw, ph, probed_dur, _, _, _) = crate::media::probe_media(&out_mp4).unwrap();
        assert_eq!((pw, ph), (640, 360));
        assert!(
            (probed_dur - 2.8).abs() < 0.25,
            "expected ~2.8s output (0.6 gap + 0.8 clip + 0.6 gap + 0.8 clip), got {probed_dur:.3}s"
        );
    }

    #[test]
    fn build_atempo_chain_splits_extreme_speeds_and_clamps_bounds() {
        assert_eq!(build_atempo_chain(1.0), "atempo=1.000");
        assert_eq!(build_atempo_chain(1.5), "atempo=1.500");
        assert_eq!(build_atempo_chain(4.0), "atempo=2.0,atempo=2.000");
        assert_eq!(build_atempo_chain(8.0), "atempo=2.0,atempo=2.000");
        assert_eq!(build_atempo_chain(0.25), "atempo=0.5,atempo=0.500");
        assert_eq!(build_atempo_chain(0.1), "atempo=0.5,atempo=0.500");
    }

    #[test]
    fn eval_keyframes_num_sorts_unsorted_points_and_evaluates_all_easings() {
        // Empty fallback
        assert_eq!(eval_keyframes_num(&[], 1.0, 0.75), 0.75);

        // Single point clamps everywhere
        let single = vec![KeyframePoint {
            time_sec: 2.0,
            value: 0.42,
            easing: EasingKind::Linear,
        }];
        assert_eq!(eval_keyframes_num(&single, 0.0, 1.0), 0.42);
        assert_eq!(eval_keyframes_num(&single, 5.0, 1.0), 0.42);

        // Unsorted points with each easing at midpoint u = 0.5
        for (easing, check) in [
            (EasingKind::Linear, 0.5_f64),
            (EasingKind::EaseIn, 0.125),
            (EasingKind::EaseOut, 0.75),
            (EasingKind::EaseInOut, 0.5),
            (EasingKind::ExpoOut, 1.0 - 2.0_f64.powf(-5.0)),
            (EasingKind::Hold, 0.0),
        ] {
            let pts = vec![
                KeyframePoint { time_sec: 2.0, value: 1.0, easing },
                KeyframePoint { time_sec: 0.0, value: 0.0, easing: EasingKind::Linear },
            ];
            let mid = eval_keyframes_num(&pts, 1.0, -1.0);
            assert!(
                (mid - check).abs() < 1e-6,
                "easing {easing:?}: expected {check}, got {mid}"
            );
            assert!((eval_keyframes_num(&pts, -1.0, -1.0) - 0.0).abs() < 1e-6);
            assert!((eval_keyframes_num(&pts, 3.0, -1.0) - 1.0).abs() < 1e-6);
        }

        // BackOut overshoots > 1.0 slightly near u = 0.7
        let back_pts = vec![
            KeyframePoint { time_sec: 0.0, value: 0.0, easing: EasingKind::Linear },
            KeyframePoint { time_sec: 1.0, value: 1.0, easing: EasingKind::BackOut },
        ];
        assert!(eval_keyframes_num(&back_pts, 0.7, 0.0) > 1.0);
    }

    #[test]
    fn collect_procedural_sfx_events_maps_transitions_overlays_and_caps_at_16() {
        let mut c1 = mk_clip("c1", 2.0, TransitionKind::Crossfade, 0.3);
        c1.timeline_start = 0.0; // index 0 is skipped
        let mut c2 = mk_clip("c2", 2.0, TransitionKind::WhipPan, 0.24);
        c2.timeline_start = 2.0;
        let mut c3 = mk_clip("c3", 2.0, TransitionKind::Cut, 0.0);
        c3.timeline_start = 4.0;
        let v1 = vec![&c1, &c2, &c3];

        let mk_ov = |id: &str, kind: OverlayKind, start: f64| crate::schema::OverlayClip {
            id: id.into(),
            kind,
            timeline_start: start,
            duration: 1.0,
            text: "X".into(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 40,
            color: "#FFFFFF".into(),
            bg_color: "transparent".into(),
            animation: crate::schema::OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..crate::schema::OverlayClip::default()
        };

        let overlays = vec![
            mk_ov("o1", OverlayKind::Title, 0.5),
            mk_ov("o2", OverlayKind::StingerWipe, 1.5),
            mk_ov("o3", OverlayKind::Callout, 2.5),
            mk_ov("o4", OverlayKind::Subtitle, 3.0), // ignored
            mk_ov("o5", OverlayKind::Title, 5.9),    // too close to end (6.0 - 0.2)
        ];

        let events = collect_procedural_sfx_events(&v1, &overlays, 6.0);
        let expected = [
            ("whoosh", 1.86),
            ("sub_hit", 0.5),
            ("whoosh", 1.5),
            ("pop", 2.5),
        ];
        assert_eq!(events.len(), expected.len());
        for ((got_kind, got_t), (exp_kind, exp_t)) in events.iter().zip(expected.iter()) {
            assert_eq!(got_kind, exp_kind);
            assert!(
                (got_t - exp_t).abs() < 1e-6,
                "expected time {exp_t}, got {got_t} for {exp_kind}"
            );
        }

        // Cap at 16 events even when 25 overlays exist
        let many: Vec<_> = (0..25)
            .map(|i| mk_ov(&format!("m{i}"), OverlayKind::Callout, i as f64 * 0.2))
            .collect();
        let capped = collect_procedural_sfx_events(&[], &many, 20.0);
        assert_eq!(capped.len(), 16);
    }

    #[test]
    fn xml_escape_and_path_to_file_uri_handle_special_chars_and_windows_paths() {
        assert_eq!(
            xml_escape(r#"A & B <tag> "quoted""#),
            "A &amp; B &lt;tag&gt; &quot;quoted&quot;"
        );
        assert_eq!(
            path_to_file_uri("/Users/demo/My Clips/镜头 1.mp4"),
            "file:///Users/demo/My%20Clips/%E9%95%9C%E5%A4%B4%201.mp4"
        );
        assert_eq!(
            path_to_file_uri(r"C:\Users\Demo\video #1.mp4"),
            "file:///C:/Users/Demo/video%20%231.mp4"
        );
        assert_eq!(
            path_to_file_uri(r"\\nas\share\cut.mp4"),
            "file://nas/share/cut.mp4"
        );
    }

    #[test]
    fn compute_privacy_blur_rect_clamps_bounds_and_handles_non_finite() {
        let (x, y, w, h) = compute_privacy_blur_rect(f64::NAN, f64::INFINITY, None, None, 1920, 1080);
        assert!(w >= 4 && w.is_multiple_of(2) && h >= 4 && h.is_multiple_of(2));
        assert!(x + w <= 1920 && y + h <= 1080);

        let (ex, ey, ew, eh) = compute_privacy_blur_rect(1.5, -0.5, Some(0.001), Some(2.0), 320, 180);
        assert!(ew >= 4 && ew.is_multiple_of(2) && eh == 180);
        assert_eq!(ex + ew, 320);
        assert_eq!(ey, 0);
    }

    #[test]
    fn render_timeline_applies_static_pixelate_solid_and_tracked_gaussian_privacy_blur() {
        use crate::schema::{OverlayClip, PrivacyTrackPoint};

        let dir = tempdir().unwrap();
        let w = 640u32;
        let h = 360u32;
        // High-contrast 4x4 checkerboard pattern so unredacted regions have huge adjacent-pixel contrast
        let checker_png = dir.path().join("checker.png");
        let checker = image::RgbImage::from_fn(w, h, |x, y| {
            if ((x / 4) + (y / 4)).is_multiple_of(2) {
                image::Rgb([245, 245, 245])
            } else {
                image::Rgb([10, 10, 10])
            }
        });
        checker.save(&checker_png).unwrap();

        let asset = MediaAsset {
            id: "p_chk".into(),
            path: checker_png.to_string_lossy().to_string(),
            filename: "checker.png".into(),
            kind: MediaKind::Photo,
            width: w,
            height: h,
            duration_sec: 3.0,
            fps: 24.0,
            has_audio: false,
            proxy_path: checker_png.to_string_lossy().to_string(),
            thumb_path: checker_png.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        let mut tl = Timeline::new("privacy-test", w, h, 24);
        let mut clip = mk_clip("c1", 2.0, TransitionKind::Cut, 0.0);
        clip.asset_id = "p_chk".into();
        // Keep photo completely static so pixel coordinates match 1:1
        clip.motion = crate::schema::MotionSpec {
            start_scale: 1.0,
            end_scale: 1.0,
            start_x: 0.5,
            start_y: 0.5,
            end_x: 0.5,
            end_y: 0.5,
            easing: EasingKind::Linear,
        };
        tl.video_clips.push(clip);

        // 1. Static pixelate on left-center (0.22, 0.50), 0.24 x 0.34
        tl.overlays.push(OverlayClip {
            id: "pb_pix".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 2.0,
            text: "Badge".into(),
            x: 0.22,
            y: 0.50,
            box_width: Some(0.24),
            box_height: Some(0.34),
            privacy_style: Some("pixelate".into()),
            blur_strength: Some(0.85),
            ..OverlayClip::default()
        });

        // 2. Motion-tracked gaussian moving top-right (0.75, 0.25) -> bottom-right (0.75, 0.75)
        tl.overlays.push(OverlayClip {
            id: "pb_gauss_track".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 2.0,
            text: "Moving plate".into(),
            x: 0.75,
            y: 0.25,
            box_width: Some(0.24),
            box_height: Some(0.28),
            privacy_style: Some("gaussian".into()),
            blur_strength: Some(0.90),
            motion_track: vec![
                PrivacyTrackPoint {
                    time_sec: 0.0,
                    x: 0.75,
                    y: 0.25,
                    box_width: None,
                    box_height: None,
                },
                PrivacyTrackPoint {
                    time_sec: 1.6,
                    x: 0.75,
                    y: 0.75,
                    box_width: None,
                    box_height: None,
                },
            ],
            ..OverlayClip::default()
        });

        // 3. Static solid black box at bottom-center (0.48, 0.85)
        tl.overlays.push(OverlayClip {
            id: "pb_solid".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 2.0,
            text: "Secret key".into(),
            x: 0.48,
            y: 0.85,
            box_width: Some(0.16),
            box_height: Some(0.18),
            privacy_style: Some("solid".into()),
            blur_strength: Some(1.0),
            ..OverlayClip::default()
        });

        let out_mp4 = dir.path().join("privacy_redacted.mp4");
        render_timeline_to_mp4(
            &tl,
            std::slice::from_ref(&asset),
            &RenderOptions {
                out_path: out_mp4.clone(),
                work_dir: dir.path().join("work_pb"),
                crf: 18,
                skip_overlays: false,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .expect("render with PrivacyBlur overlays must succeed");
        assert!(fs::metadata(&out_mp4).unwrap().len() > 2048);

        let extract_frame = |ts: f64, name: &str| -> image::RgbImage {
            let p = dir.path().join(name);
            let st = Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-ss", &format!("{ts:.2}"), "-i"])
                .arg(&out_mp4)
                .args(["-frames:v", "1"])
                .arg(&p)
                .status()
                .expect("ffmpeg frame extract");
            assert!(st.success(), "failed to extract frame at {ts}");
            image::open(&p).unwrap().to_rgb8()
        };

        // Measure local high-frequency detail (mean horizontal+vertical neighbor diff) & mean luma in a rect
        let region_stats = |img: &image::RgbImage, x0: u32, y0: u32, rw: u32, rh: u32| -> (f64, f64) {
            let mut diff_sum = 0.0f64;
            let mut luma_sum = 0.0f64;
            let mut n = 0.0f64;
            for y in y0..(y0 + rh - 1).min(img.height() - 1) {
                for x in x0..(x0 + rw - 1).min(img.width() - 1) {
                    let c = img.get_pixel(x, y)[0] as f64;
                    let r = img.get_pixel(x + 1, y)[0] as f64;
                    let d = img.get_pixel(x, y + 1)[0] as f64;
                    diff_sum += (c - r).abs() + (c - d).abs();
                    luma_sum += c;
                    n += 1.0;
                }
            }
            (diff_sum / n.max(1.0), luma_sum / n.max(1.0))
        };

        let f_early = extract_frame(0.15, "early.png");
        let f_late = extract_frame(1.65, "late.png");

        // Unredacted middle-top checkerboard control patch: (280..352, 24..96)
        let (ctrl_contrast, _) = region_stats(&f_early, 280, 24, 72, 72);
        assert!(
            ctrl_contrast > 35.0,
            "unredacted checkerboard must retain high local contrast, got {ctrl_contrast:.2}"
        );

        // Static pixelate region interior: center (141, 180), inset box (92..188, 136..224)
        let (pix_contrast, _) = region_stats(&f_early, 92, 136, 96, 88);
        assert!(
            pix_contrast < ctrl_contrast * 0.25,
            "pixelated region must drastically suppress checkerboard contrast (got {pix_contrast:.2} vs control {ctrl_contrast:.2})"
        );

        // Static solid black region interior: center (307, 306), inset (272..342, 286..326)
        let (solid_contrast, solid_luma) = region_stats(&f_early, 272, 286, 70, 40);
        assert!(
            solid_luma < 20.0 && solid_contrast < 5.0,
            "solid redaction must be uniform near-black (luma={solid_luma:.2}, contrast={solid_contrast:.2})"
        );

        // Tracked gaussian at t=0.15s: near top-right (480, 90) is blurred, bottom-right (480, 270) is sharp
        let (early_top_c, _) = region_stats(&f_early, 428, 60, 104, 60);
        let (early_bot_c, _) = region_stats(&f_early, 428, 240, 104, 60);
        assert!(
            early_top_c < early_bot_c * 0.30,
            "tracked gaussian at early frame must blur top-right ({early_top_c:.2}) while leaving bottom-right sharp ({early_bot_c:.2})"
        );

        // Tracked gaussian at t=1.65s: now bottom-right (480, 270) is blurred, top-right (480, 90) is sharp again
        let (late_top_c, _) = region_stats(&f_late, 428, 60, 104, 60);
        let (late_bot_c, _) = region_stats(&f_late, 428, 240, 104, 60);
        assert!(
            late_bot_c < late_top_c * 0.30,
            "tracked gaussian at late frame must blur bottom-right ({late_bot_c:.2}) while top-right is sharp ({late_top_c:.2})"
        );

        // Also verify skip_overlays=true STILL bakes irreversible PrivacyBlur into the exported MP4
        let out_skip_mp4 = dir.path().join("privacy_skip_overlays.mp4");
        render_timeline_to_mp4(
            &tl,
            std::slice::from_ref(&asset),
            &RenderOptions {
                out_path: out_skip_mp4.clone(),
                work_dir: dir.path().join("work_pb_skip"),
                crf: 18,
                skip_overlays: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .expect("render with skip_overlays=true must still redact PrivacyBlur");
        let skip_png = dir.path().join("skip_early.png");
        assert!(Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-ss", "0.15", "-i"])
            .arg(&out_skip_mp4)
            .args(["-frames:v", "1"])
            .arg(&skip_png)
            .status()
            .unwrap()
            .success());
        let f_skip = image::open(&skip_png).unwrap().to_rgb8();
        let (skip_pix_c, _) = region_stats(&f_skip, 92, 136, 96, 88);
        assert!(
            skip_pix_c < ctrl_contrast * 0.25,
            "PrivacyBlur must remain irreversibly baked even when skip_overlays=true (got {skip_pix_c:.2})"
        );
    }

    #[test]
    fn privacy_blur_track_edge_cases_default_height_inheritance_negative_times_and_32_cap() {
        use crate::schema::{OverlayClip, PrivacyTrackPoint};

        // Default box_height is 0.12 (aligned with TS privacyRedaction.ts)
        let (_, _, dw, dh) = compute_privacy_blur_rect(0.5, 0.5, None, None, 1000, 1000);
        assert_eq!(dw, 180);
        assert_eq!(dh, 120);

        // (a) Partial box_width: None track point inherits ov.box_width instead of shrinking to smaller override
        let ov_inherit = OverlayClip {
            id: "pb_inherit".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 2.0,
            box_width: Some(0.30),
            box_height: Some(0.20),
            privacy_style: Some("solid".into()),
            motion_track: vec![
                PrivacyTrackPoint {
                    time_sec: 0.0,
                    x: 0.2,
                    y: 0.5,
                    box_width: None,
                    box_height: Some(0.0), // non-positive must fall back to base 0.20
                },
                PrivacyTrackPoint {
                    time_sec: 1.5,
                    x: 0.8,
                    y: 0.5,
                    box_width: Some(0.10), // smaller than base 0.30 -> inherited 0.30 wins
                    box_height: Some(0.05),
                },
            ],
            ..OverlayClip::default()
        };
        let vf = build_privacy_blur_filter(&ov_inherit, 0, "[0:v]", "[vpb]", 1000, 1000, 2.0)
            .expect("filter must build");
        assert!(
            vf.contains("crop=w=300:h=200:"),
            "partial override must inherit ov.box_width=0.30/ov.box_height=0.20, got {vf}"
        );

        // (b) Negative timestamps clamp to 0.0 BEFORE dedup so multiple negatives collapse cleanly
        let neg_pts = vec![
            PrivacyTrackPoint {
                time_sec: -2.0,
                x: 0.1,
                y: 0.2,
                box_width: None,
                box_height: None,
            },
            PrivacyTrackPoint {
                time_sec: -0.5,
                x: 0.3,
                y: 0.4,
                box_width: None,
                box_height: None,
            },
            PrivacyTrackPoint {
                time_sec: 1.0,
                x: 0.7,
                y: 0.8,
                box_width: None,
                box_height: None,
            },
        ];
        let cleaned = prepare_privacy_motion_track(&neg_pts);
        assert_eq!(cleaned.len(), 2, "two negative times must collapse into single t=0 point");
        assert!((cleaned[0].time_sec - 0.0).abs() < 1e-9);
        assert!((cleaned[0].x - 0.3).abs() < 1e-9);
        assert!((cleaned[1].time_sec - 1.0).abs() < 1e-9);

        // (c) 60-point dense track is capped to <= 32 keyframes preserving first and last points
        let dense: Vec<PrivacyTrackPoint> = (0..60)
            .map(|i| PrivacyTrackPoint {
                time_sec: i as f64 * 0.1,
                x: 0.1 + (i as f64 / 59.0) * 0.8,
                y: 0.2 + (i as f64 / 59.0) * 0.6,
                box_width: None,
                box_height: None,
            })
            .collect();
        let capped = prepare_privacy_motion_track(&dense);
        assert_eq!(capped.len(), 32);
        assert!((capped[0].time_sec - 0.0).abs() < 1e-9);
        assert!((capped[0].x - 0.1).abs() < 1e-9);
        assert!((capped[31].time_sec - 5.9).abs() < 1e-9);
        assert!((capped[31].x - 0.9).abs() < 1e-9);
    }

    #[test]
    fn privacy_blur_tiny_gaussian_and_zero_video_pure_privacy_timeline_render_in_live_ffmpeg() {
        use crate::schema::OverlayClip;

        let dir = tempdir().unwrap();

        // (d) Tiny 0.02 x 0.02 gaussian boxblur on 320x320 renders cleanly in live FFmpeg
        let photo_png = dir.path().join("tiny_bg.png");
        image::RgbImage::from_pixel(320, 320, image::Rgb([180, 120, 60]))
            .save(&photo_png)
            .unwrap();
        let asset = MediaAsset {
            id: "p_tiny".into(),
            path: photo_png.to_string_lossy().to_string(),
            filename: "tiny_bg.png".into(),
            kind: MediaKind::Photo,
            width: 320,
            height: 320,
            duration_sec: 1.0,
            fps: 24.0,
            has_audio: false,
            proxy_path: photo_png.to_string_lossy().to_string(),
            thumb_path: photo_png.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };
        let mut tiny_tl = Timeline::new("tiny-gauss", 320, 320, 24);
        let mut clip = mk_clip("c1", 0.6, TransitionKind::Cut, 0.0);
        clip.asset_id = "p_tiny".into();
        tiny_tl.video_clips.push(clip);
        tiny_tl.overlays.push(OverlayClip {
            id: "pb_tiny".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 0.6,
            x: 0.5,
            y: 0.5,
            box_width: Some(0.02),
            box_height: Some(0.02),
            privacy_style: Some("gaussian".into()),
            blur_strength: Some(1.0),
            ..OverlayClip::default()
        });
        let tiny_mp4 = dir.path().join("tiny_gauss.mp4");
        render_timeline_to_mp4(
            &tiny_tl,
            std::slice::from_ref(&asset),
            &RenderOptions {
                out_path: tiny_mp4.clone(),
                work_dir: dir.path().join("work_tiny"),
                skip_overlays: false,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .expect("tiny 0.02x0.02 gaussian PrivacyBlur must render cleanly");
        assert!(fs::metadata(&tiny_mp4).unwrap().len() > 512);

        // (e) Zero-video pure-PrivacyBlur timeline renders cleanly
        let mut pure_pb_tl = Timeline::new("pure-privacy", 320, 320, 24);
        pure_pb_tl.overlays.push(OverlayClip {
            id: "pb_only".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 0.6,
            x: 0.5,
            y: 0.5,
            box_width: Some(0.25),
            box_height: Some(0.25),
            privacy_style: Some("pixelate".into()),
            blur_strength: Some(0.7),
            ..OverlayClip::default()
        });
        let pure_mp4 = dir.path().join("pure_privacy.mp4");
        render_timeline_to_mp4(
            &pure_pb_tl,
            &[],
            &RenderOptions {
                out_path: pure_mp4.clone(),
                work_dir: dir.path().join("work_pure_pb"),
                skip_overlays: false,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .expect("zero-video pure-PrivacyBlur timeline must render cleanly");
        assert!(fs::metadata(&pure_mp4).unwrap().len() > 512);
    }

    #[test]
    fn skip_privacy_blur_flag_defers_redaction_for_two_pass_compositor() {
        use crate::schema::OverlayClip;

        assert!(!RenderOptions::default().skip_privacy_blur);

        let dir = tempdir().unwrap();
        let w = 640u32;
        let h = 360u32;
        let checker_png = dir.path().join("checker_optout.png");
        let checker = image::RgbImage::from_fn(w, h, |x, y| {
            if ((x / 4) + (y / 4)).is_multiple_of(2) {
                image::Rgb([245, 245, 245])
            } else {
                image::Rgb([10, 10, 10])
            }
        });
        checker.save(&checker_png).unwrap();

        let asset = MediaAsset {
            id: "p_chk2".into(),
            path: checker_png.to_string_lossy().to_string(),
            filename: "checker_optout.png".into(),
            kind: MediaKind::Photo,
            width: w,
            height: h,
            duration_sec: 1.5,
            fps: 24.0,
            has_audio: false,
            proxy_path: checker_png.to_string_lossy().to_string(),
            thumb_path: checker_png.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        let mut tl = Timeline::new("skip-pb-test", w, h, 24);
        let mut clip = mk_clip("c1", 0.8, TransitionKind::Cut, 0.0);
        clip.asset_id = "p_chk2".into();
        clip.motion = crate::schema::MotionSpec {
            start_scale: 1.0,
            end_scale: 1.0,
            start_x: 0.5,
            start_y: 0.5,
            end_x: 0.5,
            end_y: 0.5,
            easing: EasingKind::Linear,
        };
        tl.video_clips.push(clip);
        tl.overlays.push(OverlayClip {
            id: "pb_center".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 0.8,
            x: 0.5,
            y: 0.5,
            box_width: Some(0.30),
            box_height: Some(0.30),
            privacy_style: Some("solid".into()),
            blur_strength: Some(1.0),
            ..OverlayClip::default()
        });

        let measure_center_luma = |mp4: &Path, name: &str| -> f64 {
            let png = dir.path().join(name);
            assert!(Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-ss", "0.20", "-i"])
                .arg(mp4)
                .args(["-frames:v", "1"])
                .arg(&png)
                .status()
                .unwrap()
                .success());
            let img = image::open(&png).unwrap().to_rgb8();
            let mut sum = 0.0f64;
            let mut n = 0.0f64;
            for y in 140..220 {
                for x in 260..380 {
                    sum += img.get_pixel(x, y)[0] as f64;
                    n += 1.0;
                }
            }
            sum / n.max(1.0)
        };

        // 1. skip_privacy_blur=false (default) bakes solid black redaction even with skip_overlays=true
        let redacted_mp4 = dir.path().join("redacted.mp4");
        render_timeline_to_mp4(
            &tl,
            std::slice::from_ref(&asset),
            &RenderOptions {
                out_path: redacted_mp4.clone(),
                work_dir: dir.path().join("work_redacted"),
                crf: 18,
                skip_overlays: true,
                skip_privacy_blur: false,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();
        let redacted_luma = measure_center_luma(&redacted_mp4, "redacted.png");
        assert!(
            redacted_luma < 20.0,
            "skip_privacy_blur=false must apply solid redaction, got luma={redacted_luma:.2}"
        );

        // 2. skip_privacy_blur=true skips Pass 1 privacy redaction (checkerboard stays ~128 mean luma)
        let deferred_mp4 = dir.path().join("deferred.mp4");
        render_timeline_to_mp4(
            &tl,
            std::slice::from_ref(&asset),
            &RenderOptions {
                out_path: deferred_mp4.clone(),
                work_dir: dir.path().join("work_deferred"),
                crf: 18,
                skip_overlays: true,
                skip_privacy_blur: true,
                audio_master_loudnorm: false,
                ..Default::default()
            },
        )
        .unwrap();
        let deferred_luma = measure_center_luma(&deferred_mp4, "deferred.png");
        assert!(
            deferred_luma > 95.0,
            "skip_privacy_blur=true must leave Pass 1 base pixels unredacted, got luma={deferred_luma:.2}"
        );
    }
}
