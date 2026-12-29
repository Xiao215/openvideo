use crate::schema::{
    EasingKind, LintIssue, LintReport, LintSeverity, MediaAsset, MediaKind, MotionSpec, Timeline,
};
use std::collections::HashMap;

/// Run deterministic cinematic & technical invariants over a timeline.
pub fn lint_timeline(timeline: &Timeline, assets: &[MediaAsset]) -> LintReport {
    let asset_map: HashMap<&str, &MediaAsset> =
        assets.iter().map(|a| (a.id.as_str(), a)).collect();
    let mut issues: Vec<LintIssue> = Vec::new();

    if timeline.video_clips.is_empty() && timeline.overlays.is_empty() {
        issues.push(LintIssue {
            code: "EMPTY_TIMELINE".to_string(),
            severity: LintSeverity::Error,
            message: "Timeline has no video clips or overlays.".to_string(),
            time: Some(0.0),
            clip_id: None,
            auto_fixable: false,
        });
        return LintReport {
            passed: false,
            score: 0,
            issues,
        };
    }

    // Collect primary track V1 clips sorted by start time
    let mut v1: Vec<&_> = timeline.video_clips.iter().filter(|c| c.track == 1).collect();
    v1.sort_by(|a, b| a.timeline_start.total_cmp(&b.timeline_start));

    // Find music beats from the first audio clip whose asset has beats, shifted to timeline coordinates
    let (beats, _) = timeline_music_beats(timeline, &asset_map);

    let mut prev_end = 0.0f64;
    let mut prev_scene: Option<u32> = None;
    let mut prev_asset_id: Option<&str> = None;
    let mut prev_source_in: f64 = 0.0;

    for (idx, clip) in v1.iter().enumerate() {
        let Some(asset) = asset_map.get(clip.asset_id.as_str()) else {
            issues.push(LintIssue {
                code: "MISSING_ASSET".to_string(),
                severity: LintSeverity::Error,
                message: format!("Clip '{}' references unknown asset '{}'.", clip.id, clip.asset_id),
                time: Some(clip.timeline_start),
                clip_id: Some(clip.id.clone()),
                auto_fixable: false,
            });
            continue;
        };

        if asset.signals.culled {
            issues.push(LintIssue {
                code: "CULLED_ASSET_USED".to_string(),
                severity: LintSeverity::Warning,
                message: format!(
                    "Clip '{}' uses culled asset '{}' ({}).",
                    clip.id,
                    asset.filename,
                    asset
                        .signals
                        .cull_reason
                        .as_deref()
                        .unwrap_or("low quality")
                ),
                time: Some(clip.timeline_start),
                clip_id: Some(clip.id.clone()),
                auto_fixable: false,
            });
        }

        if clip.duration < 0.6 {
            issues.push(LintIssue {
                code: "CLIP_TOO_SHORT".to_string(),
                severity: LintSeverity::Warning,
                message: format!(
                    "Clip '{}' is very brief ({:.2}s); viewers may miss it.",
                    clip.id, clip.duration
                ),
                time: Some(clip.timeline_start),
                clip_id: Some(clip.id.clone()),
                auto_fixable: true,
            });
        } else if asset.kind == MediaKind::Photo && clip.duration > 9.5 {
            let has_cover_overlay = timeline.overlays.iter().any(|ov| {
                ov.kind != crate::schema::OverlayKind::PrivacyBlur
                    && ov.timeline_start < clip.timeline_start + clip.duration
                    && ov.timeline_start + ov.duration > clip.timeline_start
            });
            if !has_cover_overlay {
                issues.push(LintIssue {
                    code: "CLIP_TOO_LONG".to_string(),
                    severity: LintSeverity::Warning,
                    message: format!(
                        "Still photo '{}' lingers for {:.1}s without a cut or graphic.",
                        asset.filename, clip.duration
                    ),
                    time: Some(clip.timeline_start),
                    clip_id: Some(clip.id.clone()),
                    auto_fixable: false,
                });
            }
        }

        if idx > 0 {
            let gap = clip.timeline_start - prev_end;
            if gap > 0.06 {
                issues.push(LintIssue {
                    code: "TIMELINE_GAP".to_string(),
                    severity: LintSeverity::Warning,
                    message: format!(
                        "Black gap of {:.2}s before clip '{}' at {:.2}s.",
                        gap, clip.id, clip.timeline_start
                    ),
                    time: Some(prev_end),
                    clip_id: Some(clip.id.clone()),
                    auto_fixable: true,
                });
            }

            if let Some(ps) = prev_scene {
                let same_video_different_moment = asset.kind == MediaKind::Video
                    && prev_asset_id == Some(asset.id.as_str())
                    && (clip.source_in - prev_source_in).abs() >= 2.2;
                if ps > 0 && ps == asset.signals.scene_group && !same_video_different_moment {
                    issues.push(LintIssue {
                        code: "CONSECUTIVE_DUPLICATE_SCENE".to_string(),
                        severity: LintSeverity::Warning,
                        message: format!(
                            "Clip '{}' repeats scene group #{} back-to-back.",
                            clip.id, ps
                        ),
                        time: Some(clip.timeline_start),
                        clip_id: Some(clip.id.clone()),
                        auto_fixable: false,
                    });
                }
            }

            if let (Some(&first_beat), Some(dist)) =
                (beats.first(), nearest_beat_distance(&beats, clip.timeline_start))
            {
                if clip.timeline_start >= first_beat - 0.3 && dist > 0.18 {
                    issues.push(LintIssue {
                        code: "OFF_BEAT_CUT".to_string(),
                        severity: LintSeverity::Info,
                        message: format!(
                            "Cut at {:.2}s is {:.2}s off nearest music beat.",
                            clip.timeline_start, dist
                        ),
                        time: Some(clip.timeline_start),
                        clip_id: Some(clip.id.clone()),
                        auto_fixable: true,
                    });
                }
            }
        }

        prev_end = clip.timeline_start + clip.duration;
        prev_scene = Some(asset.signals.scene_group);
        prev_asset_id = Some(asset.id.as_str());
        prev_source_in = clip.source_in;
    }

    // Validate MISSING_ASSET & CULLED_ASSET_USED on upper video tracks (V2+) as well
    for clip in timeline
        .video_clips
        .iter()
        .filter(|c| c.track != 1 && !c.is_adjustment_layer)
    {
        let Some(asset) = asset_map.get(clip.asset_id.as_str()) else {
            issues.push(LintIssue {
                code: "MISSING_ASSET".to_string(),
                severity: LintSeverity::Error,
                message: format!(
                    "Clip '{}' on V{} references unknown asset '{}'.",
                    clip.id, clip.track, clip.asset_id
                ),
                time: Some(clip.timeline_start),
                clip_id: Some(clip.id.clone()),
                auto_fixable: false,
            });
            continue;
        };
        if asset.signals.culled {
            issues.push(LintIssue {
                code: "CULLED_ASSET_USED".to_string(),
                severity: LintSeverity::Warning,
                message: format!(
                    "Clip '{}' on V{} uses culled asset '{}' ({}).",
                    clip.id,
                    clip.track,
                    asset.filename,
                    asset
                        .signals
                        .cull_reason
                        .as_deref()
                        .unwrap_or("low quality")
                ),
                time: Some(clip.timeline_start),
                clip_id: Some(clip.id.clone()),
                auto_fixable: false,
            });
        }
    }

    // Audio checks
    for au in &timeline.audio_clips {
        if !asset_map.contains_key(au.asset_id.as_str()) {
            issues.push(LintIssue {
                code: "MISSING_AUDIO_ASSET".to_string(),
                severity: LintSeverity::Error,
                message: format!("Audio clip '{}' references missing asset '{}'.", au.id, au.asset_id),
                time: Some(au.timeline_start),
                clip_id: Some(au.id.clone()),
                auto_fixable: false,
            });
        }
        let is_voiceover = au.track == 1
            || asset_map
                .get(au.asset_id.as_str())
                .map(|a| {
                    a.signals
                        .tags
                        .iter()
                        .any(|t| t == "voiceover" || t == "tts")
                })
                .unwrap_or(false);
        let min_fade_out = if is_voiceover { 0.04 } else { 0.3 };
        if au.fade_out < min_fade_out {
            issues.push(LintIssue {
                code: "ABRUPT_AUDIO_END".to_string(),
                severity: LintSeverity::Warning,
                message: format!("Audio '{}' ends abruptly without a fade-out.", au.id),
                time: Some(au.timeline_start + au.duration),
                clip_id: Some(au.id.clone()),
                auto_fixable: true,
            });
        }
    }

    // Overlay bounds, collision & safe-zone checks
    let v_end = timeline
        .video_clips
        .iter()
        .map(|c| c.timeline_start + c.duration)
        .fold(0.0_f64, f64::max);
    let is_vertical = timeline.height > timeline.width;
    for (idx, ov) in timeline.overlays.iter().enumerate() {
        if !timeline.video_clips.is_empty() && ov.timeline_start + ov.duration > v_end + 0.2 {
            issues.push(LintIssue {
                code: "OVERLAY_OUT_OF_BOUNDS".to_string(),
                severity: LintSeverity::Warning,
                message: format!("Overlay '{}' extends past video end.", ov.text),
                time: Some(ov.timeline_start),
                clip_id: Some(ov.id.clone()),
                auto_fixable: true,
            });
        }
        // Check 9:16 social safe zones (avoid TikTok/Reels/Shorts top/bottom chrome),
        // skipping full-frame canvas/stinger/bumper/viewfinder overlays and pixel-anchored privacy redactions.
        if is_vertical
            && !is_full_frame_overlay(ov.kind)
            && ov.kind != crate::schema::OverlayKind::PrivacyBlur
            && (ov.y > 0.84 || ov.y < 0.14 || ov.x < 0.18 || ov.x > 0.82)
        {
            issues.push(LintIssue {
                code: "SAFE_ZONE_MARGIN".to_string(),
                severity: LintSeverity::Warning,
                message: format!(
                    "Overlay '{}' sits near 9:16 vertical edge (x={:.2}, y={:.2}).",
                    ov.text, ov.x, ov.y
                ),
                time: Some(ov.timeline_start),
                clip_id: Some(ov.id.clone()),
                auto_fixable: true,
            });
        }
        // Check overlapping text overlays at similar vertical position
        for other in timeline.overlays.iter().skip(idx + 1) {
            let time_overlap = ov.timeline_start < other.timeline_start + other.duration - 0.1
                && other.timeline_start < ov.timeline_start + ov.duration - 0.1;
            let y_close = (ov.y - other.y).abs() < 0.14;
            let both_cards = !matches!(
                ov.kind,
                crate::schema::OverlayKind::Spotlight
                    | crate::schema::OverlayKind::StingerWipe
                    | crate::schema::OverlayKind::Viewfinder
                    | crate::schema::OverlayKind::CustomCanvas
                    | crate::schema::OverlayKind::PrivacyBlur
            ) && !matches!(
                other.kind,
                crate::schema::OverlayKind::Spotlight
                    | crate::schema::OverlayKind::StingerWipe
                    | crate::schema::OverlayKind::Viewfinder
                    | crate::schema::OverlayKind::CustomCanvas
                    | crate::schema::OverlayKind::PrivacyBlur
            );
            if time_overlap && y_close && both_cards {
                issues.push(LintIssue {
                    code: "OVERLAY_COLLISION".to_string(),
                    severity: LintSeverity::Warning,
                    message: format!(
                        "Overlays '{}' and '{}' overlap on screen at {:.1}s.",
                        ov.text, other.text, ov.timeline_start
                    ),
                    time: Some(ov.timeline_start),
                    clip_id: Some(other.id.clone()),
                    auto_fixable: false,
                });
            }
        }
    }

    let errors = issues
        .iter()
        .filter(|i| i.severity == LintSeverity::Error)
        .count();
    let warnings = issues
        .iter()
        .filter(|i| i.severity == LintSeverity::Warning)
        .count();
    let infos = issues
        .iter()
        .filter(|i| i.severity == LintSeverity::Info)
        .count();

    let penalty = (errors * 30 + warnings * 8 + infos * 2).min(100) as u32;
    let score = 100u32.saturating_sub(penalty);

    LintReport {
        passed: errors == 0,
        score,
        issues,
    }
}

/// Deterministic cinematic auto-fix pass: closes gaps, quantizes cuts to music beats,
/// assigns varied Ken Burns motions to photos, and smooths audio fades.
pub fn auto_fix_timeline(timeline: &mut Timeline, assets: &[MediaAsset]) -> usize {
    let asset_map: HashMap<&str, &MediaAsset> =
        assets.iter().map(|a| (a.id.as_str(), a)).collect();
    let mut fixes = 0usize;

    let (beats, bpm) = timeline_music_beats(timeline, &asset_map);
    // Half-beat tolerance scales with tempo (e.g. 79 BPM -> 0.76s beat -> 0.45s snap window)
    let snap_tol = (35.0 / bpm.clamp(65.0, 160.0)).clamp(0.32, 0.55);

    // Sort V1 clips and pack ripple-cleanly
    let mut v1_indices: Vec<usize> = timeline
        .video_clips
        .iter()
        .enumerate()
        .filter(|(_, c)| c.track == 1)
        .map(|(i, _)| i)
        .collect();
    v1_indices.sort_by(|&a, &b| {
        timeline.video_clips[a]
            .timeline_start
            .total_cmp(&timeline.video_clips[b].timeline_start)
    });

    // Varied Ken Burns motion patterns so consecutive photos feel alive
    let motion_presets = [
        MotionSpec {
            start_scale: 1.0,
            end_scale: 1.10,
            start_x: 0.48,
            start_y: 0.50,
            end_x: 0.52,
            end_y: 0.48,
            easing: EasingKind::EaseInOut,
        },
        MotionSpec {
            start_scale: 1.10,
            end_scale: 1.0,
            start_x: 0.52,
            start_y: 0.48,
            end_x: 0.48,
            end_y: 0.52,
            easing: EasingKind::EaseInOut,
        },
        MotionSpec {
            start_scale: 1.04,
            end_scale: 1.12,
            start_x: 0.45,
            start_y: 0.50,
            end_x: 0.55,
            end_y: 0.50,
            easing: EasingKind::EaseOut,
        },
        MotionSpec {
            start_scale: 1.08,
            end_scale: 1.01,
            start_x: 0.55,
            start_y: 0.52,
            end_x: 0.45,
            end_y: 0.48,
            easing: EasingKind::EaseInOut,
        },
    ];

    let has_voiceover = timeline.audio_clips.iter().any(|ac| ac.track == 1);
    let has_timed_graphics = timeline.overlays.iter().any(|ov| {
        matches!(
            ov.kind,
            crate::schema::OverlayKind::CustomCanvas | crate::schema::OverlayKind::PrivacyBlur
        )
    });

    let mut cursor = 0.0f64;
    for (order, &idx) in v1_indices.iter().enumerate() {
        let clip = &mut timeline.video_clips[idx];
        let is_photo = asset_map
            .get(clip.asset_id.as_str())
            .map(|a| a.kind == MediaKind::Photo)
            .unwrap_or(false);

        if (clip.timeline_start - cursor).abs() > 0.02 {
            clip.timeline_start = round2(cursor);
            fixes += 1;
        }
        if clip.duration < 0.7 {
            clip.duration = 1.2;
            fixes += 1;
        } else if is_photo && clip.duration > 9.5 && !has_voiceover && !has_timed_graphics {
            clip.duration = 5.0;
            fixes += 1;
        }

        // Beat-snap end point dynamically only for music-driven cuts (never shift narrated/graphic-timed cuts!)
        if !beats.is_empty() && !has_voiceover && !has_timed_graphics && order + 1 < v1_indices.len() {
            let desired_end = cursor + clip.duration;
            if let Some(snapped) = nearest_beat(&beats, desired_end, snap_tol) {
                let new_dur = snapped - cursor;
                if new_dur >= 1.1 && (new_dur - clip.duration).abs() > 0.03 {
                    clip.duration = round2(new_dur);
                    fixes += 1;
                }
            }
        }

        // Give photos varied smooth Ken Burns motion if untouched default
        if is_photo && (clip.motion.start_scale - clip.motion.end_scale).abs() < 0.02 {
            clip.motion = motion_presets[order % motion_presets.len()].clone();
            fixes += 1;
        }

        cursor = round2(clip.timeline_start + clip.duration);
    }

    let has_video_clips = !timeline.video_clips.is_empty();
    let v_end = timeline
        .video_clips
        .iter()
        .map(|c| c.timeline_start + c.duration)
        .fold(0.0_f64, f64::max);
    let is_vertical = timeline.height > timeline.width;
    for ov in &mut timeline.overlays {
        if has_video_clips && ov.timeline_start + ov.duration > v_end {
            if ov.timeline_start > (v_end - 0.5).max(0.0) {
                ov.timeline_start = round2((v_end - 0.5).max(0.0));
            }
            ov.duration = round2((v_end - ov.timeline_start).max(0.5));
            fixes += 1;
        }
        if is_vertical
            && !is_full_frame_overlay(ov.kind)
            && ov.kind != crate::schema::OverlayKind::PrivacyBlur
        {
            let clamped_x = ov.x.clamp(0.22, 0.78);
            let clamped_y = ov.y.clamp(0.16, 0.80);
            if (clamped_x - ov.x).abs() > 0.01 || (clamped_y - ov.y).abs() > 0.01 {
                ov.x = round2(clamped_x);
                ov.y = round2(clamped_y);
                fixes += 1;
            }
        }
    }

    let total_dur = timeline.total_duration();
    for au in &mut timeline.audio_clips {
        // Never truncate or slap slow music fades onto A1 voiceover/dialogue tracks!
        if au.track == 1 {
            continue;
        }
        let start = au.timeline_start.max(0.0);
        let max_avail = (total_dur - start).max(0.2);
        if start + au.duration > total_dur + 0.1 || au.duration <= 0.0 {
            au.duration = round2(max_avail);
            fixes += 1;
        }
        if au.fade_in < 0.3 {
            au.fade_in = 0.5;
            fixes += 1;
        }
        if au.fade_out < 0.8 {
            au.fade_out = 1.4_f64.min(total_dur * 0.25);
            fixes += 1;
        }
    }

    // Gentle exposure harmonization: if mixed daytime shots vary wildly in brightness
    // and haven't been manually graded, nudge toward median luminance (±0.06 max).
    let mut lumas: Vec<f64> = timeline
        .video_clips
        .iter()
        .filter(|c| c.track == 1)
        .filter_map(|c| asset_map.get(c.asset_id.as_str()).map(|a| a.signals.brightness))
        .filter(|&b| b > 0.18 && b < 0.85) // skip intentional night scenes or pure white slides
        .collect();
    if lumas.len() >= 3 {
        lumas.sort_by(|a, b| a.total_cmp(b));
        let median = lumas[lumas.len() / 2];
        for clip in &mut timeline.video_clips {
            if clip.track == 1 && clip.color.brightness.abs() < 0.005 {
                if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
                    let b = asset.signals.brightness;
                    if b > 0.18 && b < 0.85 && (median - b).abs() > 0.12 {
                        clip.color.brightness = round2(((median - b) * 0.35).clamp(-0.06, 0.06));
                        fixes += 1;
                    }
                }
            }
        }
    }

    fixes
}

fn is_full_frame_overlay(kind: crate::schema::OverlayKind) -> bool {
    matches!(
        kind,
        crate::schema::OverlayKind::CustomCanvas
            | crate::schema::OverlayKind::StingerWipe
            | crate::schema::OverlayKind::Viewfinder
            | crate::schema::OverlayKind::KineticIntro
            | crate::schema::OverlayKind::ChapterBumper
    )
}

fn timeline_music_beats(
    timeline: &Timeline,
    asset_map: &HashMap<&str, &MediaAsset>,
) -> (Vec<f64>, f64) {
    timeline
        .audio_clips
        .iter()
        .find_map(|ac| {
            let asset = asset_map.get(ac.asset_id.as_str())?;
            if asset.signals.beats.is_empty() {
                return None;
            }
            let shift = ac.timeline_start - ac.source_in;
            let clip_start = ac.timeline_start.max(0.0);
            let clip_end = if ac.duration > 0.0 {
                clip_start + ac.duration
            } else {
                f64::INFINITY
            };
            let shifted: Vec<f64> = asset
                .signals
                .beats
                .iter()
                .map(|&b| round2(b + shift))
                .filter(|&t| t >= clip_start - 0.05 && t <= clip_end + 0.05)
                .collect();
            if shifted.is_empty() {
                return None;
            }
            Some((shifted, asset.signals.bpm.unwrap_or(110.0)))
        })
        .unwrap_or_else(|| (Vec::new(), 110.0))
}

fn nearest_beat_distance(beats: &[f64], t: f64) -> Option<f64> {
    beats
        .iter()
        .map(|&b| (b - t).abs())
        .min_by(|a, b| a.total_cmp(b))
}

fn nearest_beat(beats: &[f64], t: f64, tolerance: f64) -> Option<f64> {
    beats
        .iter()
        .copied()
        .filter(|&b| (b - t).abs() <= tolerance)
        .min_by(|a, b| (a - t).abs().total_cmp(&(b - t).abs()))
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{AssetSignals, AudioClip, ColorGrade, Orientation, TransitionKind, VideoClip};

    #[test]
    fn linter_detects_gap_and_autofix_snaps_to_beats() {
        let mut tl = Timeline::new("main", 1920, 1080, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 2.18,
            source_in: 0.0,
            motion: MotionSpec::default(),
            transition_in: TransitionKind::Cut,
            transition_sec: 0.0,
            color: ColorGrade::default(),
            speed: 1.0,
            volume: 0.0,
            label: "Intro".into(),
            alternatives: vec![],
            reverse: false,
            flip_h: false,
            blur: 0.0,
            freeze_frame: false,
            layout: crate::schema::ClipLayout::Full,
            camera_shake: 0.0,
            rgb_glitch: 0.0,
            light_leak: false,
            zoom_punch: false,
            j_cut_sec: 0.0,
            ..VideoClip::default()
        });
        tl.video_clips.push(VideoClip {
            id: "c2".into(),
            asset_id: "p02".into(),
            track: 1,
            timeline_start: 2.50, // gap!
            duration: 2.0,
            source_in: 0.0,
            motion: MotionSpec::default(),
            transition_in: TransitionKind::Crossfade,
            transition_sec: 0.3,
            color: ColorGrade::default(),
            speed: 1.0,
            volume: 0.0,
            label: "Second".into(),
            alternatives: vec![],
            reverse: false,
            flip_h: false,
            blur: 0.0,
            freeze_frame: false,
            layout: crate::schema::ClipLayout::Full,
            camera_shake: 0.0,
            rgb_glitch: 0.0,
            light_leak: false,
            zoom_punch: false,
            j_cut_sec: 0.0,
            ..VideoClip::default()
        });
        tl.audio_clips.push(AudioClip {
            id: "au1".into(),
            asset_id: "a01".into(),
            track: 2,
            timeline_start: 0.0,
            duration: 10.0,
            source_in: 0.0,
            volume: 0.8,
            fade_in: 0.0,
            fade_out: 0.0,
            duck_under_speech: true,
            volume_keyframes: None,
        });

        let assets = vec![
            MediaAsset {
                id: "p01".into(),
                path: "".into(),
                filename: "p01.jpg".into(),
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
                    scene_group: 1,
                    orientation: Orientation::Landscape,
                    ..Default::default()
                },
            },
            MediaAsset {
                id: "p02".into(),
                path: "".into(),
                filename: "p02.jpg".into(),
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
                    scene_group: 2,
                    orientation: Orientation::Landscape,
                    ..Default::default()
                },
            },
            MediaAsset {
                id: "a01".into(),
                path: "".into(),
                filename: "song.mp3".into(),
                kind: MediaKind::Audio,
                width: 0,
                height: 0,
                duration_sec: 60.0,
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
                    beats: vec![0.0, 1.0, 2.0, 3.0, 4.0, 5.0],
                    bpm: Some(120.0),
                    ..Default::default()
                },
            },
        ];

        let before = lint_timeline(&tl, &assets);
        assert!(before.issues.iter().any(|i| i.code == "TIMELINE_GAP"));

        let fixes = auto_fix_timeline(&mut tl, &assets);
        assert!(fixes > 0);
        assert_eq!(tl.video_clips[0].duration, 2.0); // snapped to beat 2.0!
        assert_eq!(tl.video_clips[1].timeline_start, 2.0); // gap closed!

        let after = lint_timeline(&tl, &assets);
        assert!(after.passed);
        assert!(after.score > before.score);
    }

    #[test]
    fn linter_detects_overlay_collision_and_vertical_safe_zone() {
        use crate::schema::{OverlayAnimation, OverlayClip, OverlayKind};
        let mut tl = Timeline::new("shorts", 1080, 1920, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 4.0,
            source_in: 0.0,
            motion: MotionSpec::default(),
            transition_in: TransitionKind::Cut,
            transition_sec: 0.0,
            color: ColorGrade::default(),
            speed: 1.0,
            volume: 0.0,
            label: "Intro".into(),
            alternatives: vec![],
            reverse: false,
            flip_h: false,
            blur: 0.0,
            freeze_frame: false,
            layout: crate::schema::ClipLayout::Full,
            camera_shake: 0.0,
            rgb_glitch: 0.0,
            light_leak: false,
            zoom_punch: false,
            j_cut_sec: 0.0,
            ..VideoClip::default()
        });
        tl.overlays.push(OverlayClip {
            id: "ov1".into(),
            kind: OverlayKind::LowerThird,
            timeline_start: 0.5,
            duration: 2.5,
            text: "FIRST".into(),
            subtext: None,
            x: 0.12, // too close to edge for 9:16!
            y: 0.90, // too low for 9:16!
            font_size: 40,
            color: "#FFFFFF".into(),
            bg_color: "rgba(0,0,0,0.6)".into(),
            animation: OverlayAnimation::SlideUp,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        });
        tl.overlays.push(OverlayClip {
            id: "ov2".into(),
            kind: OverlayKind::Title,
            timeline_start: 1.0,
            duration: 2.0,
            text: "SECOND".into(),
            subtext: None,
            x: 0.5,
            y: 0.86, // collides vertically & temporally with ov1!
            font_size: 44,
            color: "#FFFFFF".into(),
            bg_color: "rgba(0,0,0,0.6)".into(),
            animation: OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        });
        let assets = vec![MediaAsset {
            id: "p01".into(),
            path: "".into(),
            filename: "p01.jpg".into(),
            kind: MediaKind::Photo,
            width: 1080,
            height: 1920,
            duration_sec: 4.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        }];

        let before = lint_timeline(&tl, &assets);
        assert!(before.issues.iter().any(|i| i.code == "SAFE_ZONE_MARGIN"));
        assert!(before.issues.iter().any(|i| i.code == "OVERLAY_COLLISION"));

        let fixes = auto_fix_timeline(&mut tl, &assets);
        assert!(fixes > 0);
        assert!(tl.overlays[0].x >= 0.22 && tl.overlays[0].y <= 0.80);
    }

    #[test]
    fn linter_detects_and_trims_overlay_out_of_bounds_but_skips_pure_motion() {
        use crate::schema::{OverlayAnimation, OverlayClip, OverlayKind};

        let asset = MediaAsset {
            id: "p01".into(),
            path: "".into(),
            filename: "p01.jpg".into(),
            kind: MediaKind::Photo,
            width: 1920,
            height: 1080,
            duration_sec: 4.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        let mut tl = Timeline::new("bounds", 1920, 1080, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 4.0,
            ..VideoClip::default()
        });
        tl.overlays.push(OverlayClip {
            id: "ov_long".into(),
            kind: OverlayKind::Title,
            timeline_start: 2.0,
            duration: 5.0, // ends at 7.0s, past v_end 4.0s
            text: "LONG TITLE".into(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 48,
            color: "#FFFFFF".into(),
            bg_color: "rgba(0,0,0,0.5)".into(),
            animation: OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        });

        let before = lint_timeline(&tl, std::slice::from_ref(&asset));
        assert!(before.issues.iter().any(|i| i.code == "OVERLAY_OUT_OF_BOUNDS"));

        let fixes = auto_fix_timeline(&mut tl, std::slice::from_ref(&asset));
        assert!(fixes > 0);
        assert!((tl.overlays[0].timeline_start + tl.overlays[0].duration - 4.0).abs() < 0.02);

        let after = lint_timeline(&tl, std::slice::from_ref(&asset));
        assert!(!after.issues.iter().any(|i| i.code == "OVERLAY_OUT_OF_BOUNDS"));

        // Pure-motion 0-video-clip timeline must NOT trigger OVERLAY_OUT_OF_BOUNDS
        let mut motion_tl = Timeline::new("motion", 1920, 1080, 30);
        motion_tl.overlays.push(OverlayClip {
            id: "ov_m".into(),
            kind: OverlayKind::CustomCanvas,
            timeline_start: 0.0,
            duration: 6.0,
            text: "MOTION".into(),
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
        let motion_report = lint_timeline(&motion_tl, &[]);
        assert!(!motion_report.issues.iter().any(|i| i.code == "OVERLAY_OUT_OF_BOUNDS"));
    }

    #[test]
    fn linter_validates_v2_missing_and_culled_assets() {
        let mut tl = Timeline::new("multitrack", 1920, 1080, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 4.0,
            ..VideoClip::default()
        });
        tl.video_clips.push(VideoClip {
            id: "v2_missing".into(),
            asset_id: "does_not_exist".into(),
            track: 2,
            timeline_start: 0.5,
            duration: 2.0,
            ..VideoClip::default()
        });
        tl.video_clips.push(VideoClip {
            id: "v3_culled".into(),
            asset_id: "p_bad".into(),
            track: 3,
            timeline_start: 1.0,
            duration: 2.0,
            ..VideoClip::default()
        });
        // Adjustment layer on V2 without a real asset should NOT trigger MISSING_ASSET
        tl.video_clips.push(VideoClip {
            id: "v2_adj".into(),
            asset_id: "".into(),
            track: 2,
            timeline_start: 0.0,
            duration: 4.0,
            is_adjustment_layer: true,
            ..VideoClip::default()
        });

        let assets = vec![
            MediaAsset {
                id: "p01".into(),
                path: "".into(),
                filename: "p01.jpg".into(),
                kind: MediaKind::Photo,
                width: 1920,
                height: 1080,
                duration_sec: 4.0,
                fps: 30.0,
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
                id: "p_bad".into(),
                path: "".into(),
                filename: "blurry.jpg".into(),
                kind: MediaKind::Photo,
                width: 1920,
                height: 1080,
                duration_sec: 4.0,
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
                    culled: true,
                    cull_reason: Some("Severe blur".into()),
                    ..Default::default()
                },
            },
        ];

        let report = lint_timeline(&tl, &assets);
        assert!(!report.passed);
        assert!(report
            .issues
            .iter()
            .any(|i| i.code == "MISSING_ASSET" && i.clip_id.as_deref() == Some("v2_missing")));
        assert!(report
            .issues
            .iter()
            .any(|i| i.code == "CULLED_ASSET_USED" && i.clip_id.as_deref() == Some("v3_culled")));
        assert!(!report
            .issues
            .iter()
            .any(|i| i.clip_id.as_deref() == Some("v2_adj")));
    }

    #[test]
    fn linter_finds_music_beats_past_voiceover_and_applies_offset() {
        let mut tl = Timeline::new("beat-offset", 1920, 1080, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 2.35, // off shifted beat (beats at 1.0, 2.0, 3.0 -> 2.35 is 0.35s off!)
            ..VideoClip::default()
        });
        tl.video_clips.push(VideoClip {
            id: "c2".into(),
            asset_id: "p02".into(),
            track: 1,
            timeline_start: 2.35,
            duration: 2.0,
            ..VideoClip::default()
        });
        // Put A1 voiceover (no beats) FIRST, then A2 music with source_in=10.0 and timeline_start=1.0
        tl.audio_clips.push(AudioClip {
            id: "vo1".into(),
            asset_id: "a_vo".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 4.0,
            source_in: 0.0,
            volume: 1.0,
            fade_in: 0.05,
            fade_out: 0.05,
            duck_under_speech: false,
            volume_keyframes: None,
        });
        tl.audio_clips.push(AudioClip {
            id: "bgm1".into(),
            asset_id: "a_bgm".into(),
            track: 2,
            timeline_start: 1.0,
            duration: 10.0,
            source_in: 10.0, // shift = 1.0 - 10.0 = -9.0 -> source beats 10,11,12,13 -> timeline 1,2,3,4
            volume: 0.6,
            fade_in: 0.5,
            fade_out: 0.8,
            duck_under_speech: true,
            volume_keyframes: None,
        });

        let assets = vec![
            MediaAsset {
                id: "p01".into(),
                path: "".into(),
                filename: "p01.jpg".into(),
                kind: MediaKind::Photo,
                width: 1920,
                height: 1080,
                duration_sec: 4.0,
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
                    scene_group: 1,
                    ..Default::default()
                },
            },
            MediaAsset {
                id: "p02".into(),
                path: "".into(),
                filename: "p02.jpg".into(),
                kind: MediaKind::Photo,
                width: 1920,
                height: 1080,
                duration_sec: 4.0,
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
                    scene_group: 2,
                    ..Default::default()
                },
            },
            MediaAsset {
                id: "a_vo".into(),
                path: "".into(),
                filename: "vo.wav".into(),
                kind: MediaKind::Audio,
                width: 0,
                height: 0,
                duration_sec: 4.0,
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
                    beats: vec![],
                    tags: vec!["voiceover".into()],
                    ..Default::default()
                },
            },
            MediaAsset {
                id: "a_bgm".into(),
                path: "".into(),
                filename: "bgm.mp3".into(),
                kind: MediaKind::Audio,
                width: 0,
                height: 0,
                duration_sec: 30.0,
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
                    beats: vec![10.0, 11.0, 12.0, 13.0, 14.0],
                    bpm: Some(120.0),
                    ..Default::default()
                },
            },
        ];

        let report = lint_timeline(&tl, &assets);
        assert!(
            report.issues.iter().any(|i| i.code == "OFF_BEAT_CUT"),
            "Expected OFF_BEAT_CUT against shifted BGM beats despite VO clip appearing first"
        );

        // Moving cut onto shifted beat (2.0s) clears OFF_BEAT_CUT
        tl.video_clips[0].duration = 2.0;
        tl.video_clips[1].timeline_start = 2.0;
        let on_beat = lint_timeline(&tl, &assets);
        assert!(!on_beat.issues.iter().any(|i| i.code == "OFF_BEAT_CUT"));
    }

    #[test]
    fn linter_exempts_full_frame_overlays_from_vertical_safe_zone() {
        use crate::schema::{OverlayAnimation, OverlayClip, OverlayKind};

        let mut tl = Timeline::new("shorts-fullframe", 1080, 1920, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 6.0,
            ..VideoClip::default()
        });
        for (idx, kind) in [
            OverlayKind::CustomCanvas,
            OverlayKind::StingerWipe,
            OverlayKind::Viewfinder,
            OverlayKind::KineticIntro,
            OverlayKind::ChapterBumper,
        ]
        .into_iter()
        .enumerate()
        {
            tl.overlays.push(OverlayClip {
                id: format!("ff_{idx}"),
                kind,
                timeline_start: idx as f64,
                duration: 0.8,
                text: "FULL".into(),
                subtext: None,
                x: 0.05,
                y: 0.95,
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
        }
        let assets = vec![MediaAsset {
            id: "p01".into(),
            path: "".into(),
            filename: "p01.jpg".into(),
            kind: MediaKind::Photo,
            width: 1080,
            height: 1920,
            duration_sec: 6.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        }];

        let report = lint_timeline(&tl, &assets);
        assert!(!report.issues.iter().any(|i| i.code == "SAFE_ZONE_MARGIN"));

        let _ = auto_fix_timeline(&mut tl, &assets);
        for ov in &tl.overlays {
            assert!((ov.x - 0.05).abs() < 1e-6 && (ov.y - 0.95).abs() < 1e-6);
        }
    }

    #[test]
    fn linter_flags_empty_short_long_duplicate_v2_and_audio_rules() {
        use crate::schema::{OverlayAnimation, OverlayClip, OverlayKind};

        // 1. EMPTY_TIMELINE
        let empty = Timeline::new("empty", 1920, 1080, 30);
        let empty_rep = lint_timeline(&empty, &[]);
        assert!(!empty_rep.passed);
        assert_eq!(empty_rep.score, 0);
        assert!(empty_rep.issues.iter().any(|i| i.code == "EMPTY_TIMELINE"));

        // 2. CLIP_TOO_SHORT, CLIP_TOO_LONG (with and without cover overlay),
        //    CONSECUTIVE_DUPLICATE_SCENE (and same video >=2.2s exemption),
        //    V2 MISSING_ASSET & CULLED_ASSET_USED, MISSING_AUDIO_ASSET & ABRUPT_AUDIO_END
        let mk_asset = |id: &str, kind: MediaKind, scene: u32, culled: bool, tags: Vec<&str>| {
            MediaAsset {
                id: id.into(),
                path: "".into(),
                filename: format!("{id}.dat"),
                kind,
                width: 1920,
                height: 1080,
                duration_sec: 15.0,
                fps: 30.0,
                has_audio: kind != MediaKind::Photo,
                proxy_path: "".into(),
                thumb_path: "".into(),
                keyframes: vec![],
                captured_at: None,
                data_preview: None,
                scene_config: None,
                attribution: None,
                signals: AssetSignals {
                    scene_group: scene,
                    culled,
                    cull_reason: if culled { Some("blurry".into()) } else { None },
                    tags: tags.into_iter().map(String::from).collect(),
                    ..Default::default()
                },
            }
        };

        let assets = vec![
            mk_asset("p1", MediaKind::Photo, 1, false, vec![]),
            mk_asset("p2", MediaKind::Photo, 1, false, vec![]),
            mk_asset("v1", MediaKind::Video, 3, false, vec![]),
            mk_asset("p_culled", MediaKind::Photo, 4, true, vec![]),
            mk_asset("a_vo", MediaKind::Audio, 0, false, vec!["voiceover"]),
            mk_asset("a_bgm", MediaKind::Audio, 0, false, vec![]),
        ];

        let mut tl = Timeline::new("rules", 1920, 1080, 30);
        tl.video_clips = vec![
            VideoClip {
                id: "short".into(),
                asset_id: "p1".into(),
                track: 1,
                timeline_start: 0.0,
                duration: 0.4,
                ..VideoClip::default()
            },
            VideoClip {
                id: "dup_long".into(),
                asset_id: "p2".into(),
                track: 1,
                timeline_start: 0.4,
                duration: 10.5, // same scene_group=1 AND >9.5s without overlay
                ..VideoClip::default()
            },
            VideoClip {
                id: "vid_a".into(),
                asset_id: "v1".into(),
                track: 1,
                timeline_start: 10.9,
                duration: 2.0,
                source_in: 0.0,
                ..VideoClip::default()
            },
            VideoClip {
                id: "vid_b".into(),
                asset_id: "v1".into(),
                track: 1,
                timeline_start: 12.9,
                duration: 2.0,
                source_in: 3.0, // >= 2.2s apart on same video -> NOT duplicate scene
                ..VideoClip::default()
            },
            VideoClip {
                id: "v2_missing".into(),
                asset_id: "does_not_exist".into(),
                track: 2,
                timeline_start: 1.0,
                duration: 2.0,
                ..VideoClip::default()
            },
            VideoClip {
                id: "v2_culled".into(),
                asset_id: "p_culled".into(),
                track: 2,
                timeline_start: 3.0,
                duration: 2.0,
                ..VideoClip::default()
            },
            VideoClip {
                id: "v2_adj".into(),
                asset_id: "".into(),
                track: 2,
                timeline_start: 0.0,
                duration: 4.0,
                is_adjustment_layer: true,
                ..VideoClip::default()
            },
        ];
        tl.audio_clips = vec![
            AudioClip {
                id: "vo_ok".into(),
                asset_id: "a_vo".into(),
                track: 1,
                timeline_start: 0.0,
                duration: 4.0,
                source_in: 0.0,
                volume: 1.0,
                fade_in: 0.0,
                fade_out: 0.05, // >= 0.04 OK for voiceover
                duck_under_speech: false,
                volume_keyframes: None,
            },
            AudioClip {
                id: "bgm_abrupt".into(),
                asset_id: "a_bgm".into(),
                track: 2,
                timeline_start: 0.0,
                duration: 14.9,
                source_in: 0.0,
                volume: 0.6,
                fade_in: 0.5,
                fade_out: 0.1, // < 0.3 triggers ABRUPT_AUDIO_END
                duck_under_speech: true,
                volume_keyframes: None,
            },
            AudioClip {
                id: "au_missing".into(),
                asset_id: "missing_audio".into(),
                track: 2,
                timeline_start: 0.0,
                duration: 5.0,
                source_in: 0.0,
                volume: 0.5,
                fade_in: 0.5,
                fade_out: 0.5,
                duck_under_speech: false,
                volume_keyframes: None,
            },
        ];

        let rep = lint_timeline(&tl, &assets);
        assert!(!rep.passed);
        assert!(rep.issues.iter().any(|i| i.code == "CLIP_TOO_SHORT" && i.clip_id.as_deref() == Some("short")));
        assert!(rep.issues.iter().any(|i| i.code == "CLIP_TOO_LONG" && i.clip_id.as_deref() == Some("dup_long")));
        assert!(rep.issues.iter().any(|i| i.code == "CONSECUTIVE_DUPLICATE_SCENE" && i.clip_id.as_deref() == Some("dup_long")));
        assert!(!rep.issues.iter().any(|i| i.code == "CONSECUTIVE_DUPLICATE_SCENE" && i.clip_id.as_deref() == Some("vid_b")));
        assert!(rep.issues.iter().any(|i| i.code == "MISSING_ASSET" && i.clip_id.as_deref() == Some("v2_missing")));
        assert!(!rep.issues.iter().any(|i| i.code == "MISSING_ASSET" && i.clip_id.as_deref() == Some("v2_adj")));
        assert!(rep.issues.iter().any(|i| i.code == "CULLED_ASSET_USED" && i.clip_id.as_deref() == Some("v2_culled")));
        assert!(rep.issues.iter().any(|i| i.code == "MISSING_AUDIO_ASSET" && i.clip_id.as_deref() == Some("au_missing")));
        assert!(rep.issues.iter().any(|i| i.code == "ABRUPT_AUDIO_END" && i.clip_id.as_deref() == Some("bgm_abrupt")));
        assert!(!rep.issues.iter().any(|i| i.code == "ABRUPT_AUDIO_END" && i.clip_id.as_deref() == Some("vo_ok")));

        // Covering a long photo with an overlay exempts CLIP_TOO_LONG
        tl.overlays.push(OverlayClip {
            id: "ov_cover".into(),
            kind: OverlayKind::Title,
            timeline_start: 2.0,
            duration: 3.0,
            text: "Caption".into(),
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
        let rep2 = lint_timeline(&tl, &assets);
        assert!(!rep2.issues.iter().any(|i| i.code == "CLIP_TOO_LONG"));
    }

    #[test]
    fn autofix_preserves_vo_audio_and_timed_custom_canvas_photo_durations() {
        use crate::schema::{OverlayAnimation, OverlayClip, OverlayKind};

        let assets = vec![
            MediaAsset {
                id: "p1".into(),
                path: "".into(),
                filename: "slide.jpg".into(),
                kind: MediaKind::Photo,
                width: 1920,
                height: 1080,
                duration_sec: 12.0,
                fps: 30.0,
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
                id: "a_vo".into(),
                path: "".into(),
                filename: "vo.mp3".into(),
                kind: MediaKind::Audio,
                width: 0,
                height: 0,
                duration_sec: 12.0,
                fps: 0.0,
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
        ];

        let mut tl = Timeline::new("vo-protected", 1920, 1080, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p1".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 12.0, // > 9.5s photo synced to VO & CustomCanvas
            ..VideoClip::default()
        });
        tl.audio_clips.push(AudioClip {
            id: "vo1".into(),
            asset_id: "a_vo".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 12.0,
            source_in: 0.0,
            volume: 1.0,
            fade_in: 0.0,
            fade_out: 0.05,
            duck_under_speech: false,
            volume_keyframes: None,
        });
        tl.overlays.push(OverlayClip {
            id: "cc1".into(),
            kind: OverlayKind::CustomCanvas,
            timeline_start: 0.0,
            duration: 12.0,
            text: "Graphic".into(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 40,
            color: "#FFFFFF".into(),
            bg_color: "transparent".into(),
            animation: OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: Some("ctx.fillRect(0,0,10,10);".into()),
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        });

        auto_fix_timeline(&mut tl, &assets);
        assert_eq!(tl.video_clips[0].duration, 12.0, "VO/CustomCanvas photo must not be truncated to 5s");
        assert_eq!(tl.audio_clips[0].fade_in, 0.0, "A1 voiceover fade_in must not be modified");
        assert_eq!(tl.audio_clips[0].fade_out, 0.05, "A1 voiceover fade_out must not be overwritten");
    }

    #[test]
    fn auto_fix_clamps_delayed_non_a1_audio_against_remaining_duration() {
        let mut tl = Timeline::new("delayed-bgm", 1920, 1080, 30);
        tl.video_clips.push(VideoClip {
            id: "v1".into(),
            asset_id: "p1".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 6.0,
            ..VideoClip::default()
        });
        tl.audio_clips.push(AudioClip {
            id: "bgm_late".into(),
            asset_id: "a_bgm".into(),
            track: 2,
            timeline_start: 4.0,
            duration: 5.5, // extends to 9.5s (> 6.0s total)
            source_in: 0.0,
            volume: 0.4,
            fade_in: 0.5,
            fade_out: 1.0,
            duck_under_speech: false,
            volume_keyframes: None,
        });

        auto_fix_timeline(&mut tl, &[]);
        assert!(
            (tl.audio_clips[0].duration - 2.0).abs() < 1e-6,
            "expected delayed BGM duration 2.0s, got {}",
            tl.audio_clips[0].duration
        );
        assert!(
            tl.audio_clips[0].timeline_start + tl.audio_clips[0].duration <= 6.01,
            "delayed BGM must not extend beyond timeline end"
        );
    }

    #[test]
    fn linter_exempts_privacy_blur_from_vertical_safe_zone_and_overlay_collisions() {
        use crate::schema::{OverlayClip, OverlayKind};

        let mut tl = Timeline::new("shorts-privacy", 1080, 1920, 30);
        tl.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 5.0,
            ..VideoClip::default()
        });
        // Two privacy redactions near vertical edges & same Y, plus a Title overlapping in time/Y
        tl.overlays.push(OverlayClip {
            id: "pb_edge".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.0,
            duration: 4.0,
            text: "Badge".into(),
            x: 0.08,
            y: 0.92,
            box_width: Some(0.16),
            box_height: Some(0.06),
            privacy_style: Some("pixelate".into()),
            blur_strength: Some(0.7),
            ..OverlayClip::default()
        });
        tl.overlays.push(OverlayClip {
            id: "pb_face".into(),
            kind: OverlayKind::PrivacyBlur,
            timeline_start: 0.5,
            duration: 3.0,
            text: "Face".into(),
            x: 0.50,
            y: 0.50,
            box_width: Some(0.20),
            box_height: Some(0.12),
            privacy_style: Some("gaussian".into()),
            ..OverlayClip::default()
        });
        tl.overlays.push(OverlayClip {
            id: "title_mid".into(),
            kind: OverlayKind::Title,
            timeline_start: 0.5,
            duration: 3.0,
            text: "HEADLINE".into(),
            x: 0.50,
            y: 0.52,
            ..OverlayClip::default()
        });

        let assets = vec![MediaAsset {
            id: "p01".into(),
            path: "".into(),
            filename: "p01.jpg".into(),
            kind: MediaKind::Photo,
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
            signals: AssetSignals::default(),
        }];

        let report = lint_timeline(&tl, &assets);
        assert!(
            !report.issues.iter().any(|i| i.code == "SAFE_ZONE_MARGIN"),
            "PrivacyBlur near 9:16 edge must not emit SAFE_ZONE_MARGIN: {:?}",
            report.issues
        );
        assert!(
            !report.issues.iter().any(|i| i.code == "OVERLAY_COLLISION"),
            "PrivacyBlur must not emit OVERLAY_COLLISION: {:?}",
            report.issues
        );

        let _ = auto_fix_timeline(&mut tl, &assets);
        assert!((tl.overlays[0].x - 0.08).abs() < 1e-6);
        assert!((tl.overlays[0].y - 0.92).abs() < 1e-6);
    }
}
