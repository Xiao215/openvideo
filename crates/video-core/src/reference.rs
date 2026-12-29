use crate::media::{build_contact_sheet_jpeg, probe_media_detailed};
use crate::schema::AssetSignals;
use crate::signals::analyze_audio_signals;
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

static REF_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
const MAX_SCENE_SCAN_SEC: f64 = 600.0;

/// Objective, genre-neutral visual, pacing, color, and audio fingerprint of a reference video.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReferenceVideoFingerprint {
    pub source_path: String,
    pub filename: String,
    pub width: u32,
    pub height: u32,
    pub aspect_ratio: String,
    pub duration_sec: f64,
    pub fps: f64,
    pub shot_count: usize,
    pub cut_timestamps: Vec<f64>,
    pub avg_shot_sec: f64,
    pub median_shot_sec: f64,
    pub min_shot_sec: f64,
    pub max_shot_sec: f64,
    pub cuts_per_minute: f64,
    pub opening_5s_cuts: usize,
    pub avg_brightness: f64,
    pub avg_contrast: f64,
    pub avg_saturation: f64,
    pub warmth_bias: f64,
    pub dark_frame_ratio: f64,
    pub bright_frame_ratio: f64,
    pub dominant_palette: Vec<String>,
    pub has_audio: bool,
    pub bpm: Option<f64>,
    pub audio_class: Option<String>,
    pub speech_ratio: f64,
    pub pause_count: usize,
    pub avg_pause_sec: f64,
    pub energy_dynamic_range: f64,
    pub contact_sheet_path: Option<String>,
    pub sampled_timestamps: Vec<f64>,
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct ShotMetrics {
    pub shot_count: usize,
    pub avg_shot_sec: f64,
    pub median_shot_sec: f64,
    pub min_shot_sec: f64,
    pub max_shot_sec: f64,
    pub cuts_per_minute: f64,
    pub opening_5s_cuts: usize,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct AudioMetrics {
    pub bpm: Option<f64>,
    pub audio_class: Option<String>,
    pub speech_ratio: f64,
    pub pause_count: usize,
    pub avg_pause_sec: f64,
    pub energy_dynamic_range: f64,
}

fn round2(v: f64) -> f64 {
    if v.is_finite() {
        (v * 100.0).round() / 100.0
    } else {
        0.0
    }
}

fn round3(v: f64) -> f64 {
    if v.is_finite() {
        (v * 1000.0).round() / 1000.0
    } else {
        0.0
    }
}

fn gcd_u32(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a.max(1)
}

pub(crate) fn format_aspect_ratio(width: u32, height: u32) -> String {
    if width == 0 || height == 0 {
        return "unknown".to_string();
    }
    let ratio = width as f64 / height as f64;
    let presets: &[(f64, &str)] = &[
        (16.0 / 9.0, "16:9"),
        (9.0 / 16.0, "9:16"),
        (1.0, "1:1"),
        (4.0 / 3.0, "4:3"),
        (3.0 / 4.0, "3:4"),
        (4.0 / 5.0, "4:5"),
        (21.0 / 9.0, "21:9"),
        (2.39, "2.39:1"),
    ];
    for &(target, label) in presets {
        if (ratio - target).abs() <= 0.03 {
            return label.to_string();
        }
    }
    let g = gcd_u32(width, height);
    let rw = width / g;
    let rh = height / g;
    if rw <= 32 && rh <= 32 {
        format!("{rw}:{rh}")
    } else {
        format!("{ratio:.2}:1")
    }
}

/// Parse FFmpeg `showinfo` `pts_time:` lines, filter within `(0.15, duration - 0.15)`,
/// and deduplicate cuts closer than `0.35s` apart.
pub(crate) fn parse_scene_cut_timestamps(stderr: &str, duration_sec: f64) -> Vec<f64> {
    if !duration_sec.is_finite() || duration_sec <= 0.35 {
        return Vec::new();
    }
    let mut raw: Vec<f64> = Vec::new();
    for line in stderr.lines() {
        if let Some(pos) = line.find("pts_time:") {
            let tail = &line[pos + 9..];
            let token = tail
                .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
                .next()
                .unwrap_or("");
            if let Ok(t) = token.parse::<f64>() {
                if t.is_finite() && t > 0.15 && t < duration_sec - 0.15 {
                    raw.push(t);
                }
            }
        }
    }
    raw.sort_by(|a, b| a.total_cmp(b));
    let mut deduped: Vec<f64> = Vec::new();
    for t in raw {
        if deduped.last().map(|&prev| t - prev >= 0.35).unwrap_or(true) {
            deduped.push(round2(t));
        }
    }
    deduped
}

/// Compute objective shot-length distribution and pacing metrics from sorted cut timestamps.
/// When `duration_sec > 600.0`, evaluates pacing against the actual scanned 600s window so
/// `cuts_per_minute`, `avg_shot_sec`, and `max_shot_sec` are never distorted by the scan cap.
pub(crate) fn compute_shot_metrics(cuts: &[f64], duration_sec: f64) -> ShotMetrics {
    if !duration_sec.is_finite() || duration_sec <= 0.0 {
        return ShotMetrics::default();
    }
    let effective_dur = duration_sec.min(MAX_SCENE_SCAN_SEC);
    let mut clean_cuts: Vec<f64> = cuts
        .iter()
        .copied()
        .filter(|t| t.is_finite() && *t > 0.0 && *t < effective_dur)
        .collect();
    clean_cuts.sort_by(|a, b| a.total_cmp(b));

    let mut boundaries: Vec<f64> = Vec::with_capacity(clean_cuts.len() + 2);
    boundaries.push(0.0);
    boundaries.extend(clean_cuts.iter().copied());
    boundaries.push(effective_dur);

    let mut durations: Vec<f64> = boundaries
        .windows(2)
        .map(|w| (w[1] - w[0]).max(0.0))
        .filter(|&d| d.is_finite() && d > 1e-6)
        .collect();
    if durations.is_empty() {
        durations.push(effective_dur);
    }

    let shot_count = durations.len();
    let sum: f64 = durations.iter().sum();
    let avg_shot_sec = round2(sum / shot_count as f64);

    durations.sort_by(|a, b| a.total_cmp(b));
    let mid = shot_count / 2;
    let median_raw = if shot_count.is_multiple_of(2) {
        (durations[mid - 1] + durations[mid]) * 0.5
    } else {
        durations[mid]
    };
    let min_shot_sec = round2(durations[0]);
    let max_shot_sec = round2(*durations.last().unwrap_or(&effective_dur));
    let cuts_per_minute = round2(clean_cuts.len() as f64 * 60.0 / effective_dur);
    let opening_5s_cuts = clean_cuts.iter().filter(|&&t| t <= 5.0).count();

    ShotMetrics {
        shot_count,
        avg_shot_sec,
        median_shot_sec: round2(median_raw),
        min_shot_sec,
        max_shot_sec,
        cuts_per_minute,
        opening_5s_cuts,
    }
}

#[derive(Default, Clone, Copy)]
struct ColorBucket {
    count: u64,
    r_sum: u64,
    g_sum: u64,
    b_sum: u64,
}

fn rgb_distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

/// Extract up to `top_k` distinct dominant hex colors from quantized 4-bit-per-channel RGB buckets.
fn extract_palette_from_buckets(buckets: &[ColorBucket], top_k: usize) -> Vec<String> {
    if top_k == 0 {
        return Vec::new();
    }
    let mut populated: Vec<(u64, [f64; 3])> = buckets
        .iter()
        .filter(|b| b.count > 0)
        .map(|b| {
            let c = b.count as f64;
            (
                b.count,
                [b.r_sum as f64 / c, b.g_sum as f64 / c, b.b_sum as f64 / c],
            )
        })
        .collect();
    populated.sort_by_key(|a| std::cmp::Reverse(a.0));

    let mut chosen: Vec<[f64; 3]> = Vec::with_capacity(top_k);
    for min_dist in [44.0_f64, 22.0_f64, 0.0_f64] {
        for &(_, rgb) in &populated {
            if chosen.len() >= top_k {
                break;
            }
            if chosen.iter().all(|&ex| rgb_distance(ex, rgb) >= min_dist) {
                // Skip exact duplicates even on the relaxed 0.0 pass
                if min_dist == 0.0 && chosen.iter().any(|&ex| rgb_distance(ex, rgb) < 1.0) {
                    continue;
                }
                chosen.push(rgb);
            }
        }
        if chosen.len() >= top_k {
            break;
        }
    }

    chosen
        .into_iter()
        .map(|rgb| {
            format!(
                "#{:02x}{:02x}{:02x}",
                rgb[0].round().clamp(0.0, 255.0) as u8,
                rgb[1].round().clamp(0.0, 255.0) as u8,
                rgb[2].round().clamp(0.0, 255.0) as u8
            )
        })
        .collect()
}

/// Pure helper extracting up to `top_k` dominant hex colors from an RGB pixel slice.
#[cfg(test)]
fn extract_dominant_palette(pixels: &[[u8; 3]], top_k: usize) -> Vec<String> {
    let mut buckets = vec![ColorBucket::default(); 16 * 16 * 16];
    for &[r, g, b] in pixels {
        let idx = (((r >> 4) as usize) << 8) | (((g >> 4) as usize) << 4) | ((b >> 4) as usize);
        let bucket = &mut buckets[idx];
        bucket.count += 1;
        bucket.r_sum += r as u64;
        bucket.g_sum += g as u64;
        bucket.b_sum += b as u64;
    }
    extract_palette_from_buckets(&buckets, top_k)
}

/// Derive speech ratio, pause statistics, BPM, and energy dynamic range from analyzed audio signals.
pub(crate) fn derive_audio_metrics(signals: &AssetSignals, duration_sec: f64) -> AudioMetrics {
    let bpm = signals
        .bpm
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(round2);
    let audio_class = signals.audio_class.clone();

    let safe_dur = if duration_sec.is_finite() && duration_sec > 0.0 {
        duration_sec
    } else {
        0.0
    };

    let mut segs: Vec<(f64, f64)> = signals
        .speech_segments
        .iter()
        .filter(|s| s.start.is_finite() && s.end.is_finite() && s.end > s.start)
        .map(|s| (s.start.max(0.0), s.end.max(0.0)))
        .collect();
    segs.sort_by(|a, b| a.0.total_cmp(&b.0));

    let speech_dur: f64 = segs.iter().map(|(s, e)| (e - s).max(0.0)).sum();
    let speech_ratio = if safe_dur > 0.0 {
        round3((speech_dur / safe_dur).clamp(0.0, 1.0))
    } else {
        0.0
    };

    let mut pauses: Vec<f64> = Vec::new();
    for win in segs.windows(2) {
        let gap = win[1].0 - win[0].1;
        if gap.is_finite() && gap >= 0.25 {
            pauses.push(gap);
        }
    }
    let pause_count = pauses.len();
    let avg_pause_sec = if pauses.is_empty() {
        0.0
    } else {
        round2(pauses.iter().sum::<f64>() / pauses.len() as f64)
    };

    let finite_energy: Vec<f64> = signals
        .energy_curve
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .collect();
    let energy_dynamic_range = if finite_energy.len() >= 2 {
        let min_e = finite_energy.iter().copied().fold(f64::INFINITY, f64::min);
        let max_e = finite_energy
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, f64::max);
        round3((max_e - min_e).clamp(0.0, 1.0))
    } else {
        0.0
    };

    AudioMetrics {
        bpm,
        audio_class,
        speech_ratio,
        pause_count,
        avg_pause_sec,
        energy_dynamic_range,
    }
}

fn detect_scene_cuts(src: &Path, duration_sec: f64) -> Vec<f64> {
    if !duration_sec.is_finite() || duration_sec <= 0.35 {
        return Vec::new();
    }
    let scan_cap = duration_sec.min(MAX_SCENE_SCAN_SEC);
    let out = Command::new("ffmpeg")
        .args(["-v", "info", "-t", &format!("{scan_cap:.2}"), "-i"])
        .arg(src)
        .args([
            "-vf",
            "scale='min(480,iw)':-2,select='gt(scene,0.32)',showinfo",
            "-f",
            "null",
            "-",
        ])
        .output();
    let Ok(output) = out else {
        return Vec::new();
    };
    let stderr = String::from_utf8_lossy(&output.stderr);
    parse_scene_cut_timestamps(&stderr, scan_cap)
}

fn subsample_evenly<T: Clone>(items: &[T], max_len: usize) -> Vec<T> {
    if items.len() <= max_len || max_len == 0 {
        return items.to_vec();
    }
    if max_len == 1 {
        return vec![items[0].clone()];
    }
    let last = items.len() - 1;
    (0..max_len)
        .map(|i| {
            let idx = ((i as f64 * last as f64) / (max_len - 1) as f64).round() as usize;
            items[idx.min(last)].clone()
        })
        .collect()
}

/// Analyze any reference video file into an objective structural, color, pacing, and audio fingerprint.
pub fn analyze_reference_video(
    src: &Path,
    out_contact_sheet: Option<&Path>,
    max_frames: usize,
) -> Result<ReferenceVideoFingerprint> {
    if !src.exists() {
        return Err(anyhow!("Reference video not found: {}", src.display()));
    }

    let info = probe_media_detailed(src)
        .with_context(|| format!("Failed to probe reference video {}", src.display()))?;
    let duration_sec = round2(if info.duration_sec.is_finite() {
        info.duration_sec.max(0.0)
    } else {
        0.0
    });
    let fps = round2(if info.fps.is_finite() && info.fps > 0.0 {
        info.fps
    } else {
        30.0
    });
    let aspect_ratio = format_aspect_ratio(info.width, info.height);
    let filename = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    // 1. Objective scene-cut & shot-pacing analysis
    let cut_timestamps = detect_scene_cuts(src, duration_sec);
    let shot_metrics = compute_shot_metrics(&cut_timestamps, duration_sec);

    // 2. Sample evenly spaced frames into a unique RAII-guarded temporary directory
    let count = max_frames.clamp(3, 12);
    let seq = REF_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!(
        "openvideo_ref_{}_{}_{}",
        std::process::id(),
        seq,
        nanos
    ));
    fs::create_dir_all(&tmp_dir)?;
    let _guard = TempDirGuard(tmp_dir.clone());

    let safe_max_ts = (duration_sec - 0.08).max(0.0);
    let mut sampled_pairs: Vec<(f64, PathBuf)> = Vec::with_capacity(count);
    for i in 0..count {
        let frac = (i as f64 + 0.5) / count as f64;
        let ts = round2((duration_sec * frac).clamp(0.0, safe_max_ts));
        let frame_path = tmp_dir.join(format!("ref_f_{i:02}.jpg"));
        let status = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-ss", &format!("{ts:.2}"), "-i"])
            .arg(src)
            .args(["-vf", "scale='min(480,iw)':-2", "-frames:v", "1", "-q:v", "3"])
            .arg(&frame_path)
            .status();
        if matches!(status, Ok(s) if s.success())
            && fs::metadata(&frame_path).map(|m| m.len() > 0).unwrap_or(false)
        {
            sampled_pairs.push((ts, frame_path));
        }
    }
    if sampled_pairs.is_empty() {
        let fallback_path = tmp_dir.join("ref_f_00.jpg");
        let status = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-i"])
            .arg(src)
            .args(["-vf", "scale='min(480,iw)':-2", "-frames:v", "1", "-q:v", "3"])
            .arg(&fallback_path)
            .status();
        if matches!(status, Ok(s) if s.success())
            && fs::metadata(&fallback_path)
                .map(|m| m.len() > 0)
                .unwrap_or(false)
        {
            sampled_pairs.push((0.0, fallback_path));
        }
    }

    // 3. Real pixel luminance, contrast, HSV saturation, warmth (R-B)/255, and dominant palette
    let mut buckets = vec![ColorBucket::default(); 16 * 16 * 16];
    let mut frame_brightness_sum = 0.0_f64;
    let mut frame_contrast_sum = 0.0_f64;
    let mut frame_sat_sum = 0.0_f64;
    let mut frame_warmth_sum = 0.0_f64;
    let mut dark_frames = 0usize;
    let mut bright_frames = 0usize;
    let mut measured_frames = 0usize;

    for (_, fpath) in &sampled_pairs {
        let Ok(img) = image::open(fpath) else {
            continue;
        };
        let rgb = img.to_rgb8();
        let (fw, fh) = rgb.dimensions();
        let px_total = (fw as u64) * (fh as u64);
        if px_total == 0 {
            continue;
        }
        let mut luma_sum = 0.0_f64;
        let mut luma_sq_sum = 0.0_f64;
        let mut sat_sum = 0.0_f64;
        let mut warmth_sum = 0.0_f64;

        for p in rgb.pixels() {
            let r_u8 = p[0];
            let g_u8 = p[1];
            let b_u8 = p[2];
            let r = r_u8 as f64 / 255.0;
            let g = g_u8 as f64 / 255.0;
            let b = b_u8 as f64 / 255.0;

            let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            luma_sum += luma;
            luma_sq_sum += luma * luma;

            let max_c = r.max(g).max(b);
            let min_c = r.min(g).min(b);
            if max_c > 1e-6 {
                sat_sum += (max_c - min_c) / max_c;
            }
            warmth_sum += (r_u8 as f64 - b_u8 as f64) / 255.0;

            let b_idx = (((r_u8 >> 4) as usize) << 8)
                | (((g_u8 >> 4) as usize) << 4)
                | ((b_u8 >> 4) as usize);
            let bucket = &mut buckets[b_idx];
            bucket.count += 1;
            bucket.r_sum += r_u8 as u64;
            bucket.g_sum += g_u8 as u64;
            bucket.b_sum += b_u8 as u64;
        }

        let n = px_total as f64;
        let mean_luma = luma_sum / n;
        let var_luma = (luma_sq_sum / n - mean_luma * mean_luma).max(0.0);
        let std_luma = var_luma.sqrt();
        let mean_sat = sat_sum / n;
        let mean_warmth = warmth_sum / n;

        frame_brightness_sum += mean_luma;
        frame_contrast_sum += std_luma;
        frame_sat_sum += mean_sat;
        frame_warmth_sum += mean_warmth;
        if mean_luma < 0.30 {
            dark_frames += 1;
        }
        if mean_luma > 0.65 {
            bright_frames += 1;
        }
        measured_frames += 1;
    }

    let mf = measured_frames.max(1) as f64;
    let avg_brightness = if measured_frames > 0 {
        round3((frame_brightness_sum / mf).clamp(0.0, 1.0))
    } else {
        0.0
    };
    let avg_contrast = if measured_frames > 0 {
        round3((frame_contrast_sum / mf).clamp(0.0, 1.0))
    } else {
        0.0
    };
    let avg_saturation = if measured_frames > 0 {
        round3((frame_sat_sum / mf).clamp(0.0, 1.0))
    } else {
        0.0
    };
    let warmth_bias = if measured_frames > 0 {
        round3((frame_warmth_sum / mf).clamp(-1.0, 1.0))
    } else {
        0.0
    };
    let dark_frame_ratio = if measured_frames > 0 {
        round3((dark_frames as f64 / mf).clamp(0.0, 1.0))
    } else {
        0.0
    };
    let bright_frame_ratio = if measured_frames > 0 {
        round3((bright_frames as f64 / mf).clamp(0.0, 1.0))
    } else {
        0.0
    };
    let dominant_palette = extract_palette_from_buckets(&buckets, 4);

    // 4. Optional timestamped contact-sheet JPEG (safely supports bare relative paths)
    let contact_sheet_path = if let Some(sheet_out) = out_contact_sheet {
        if sampled_pairs.is_empty() {
            return Err(anyhow!(
                "Failed to extract frames from reference video {}",
                src.display()
            ));
        }
        let sheet_pairs = subsample_evenly(&sampled_pairs, 9);
        build_contact_sheet_jpeg(&sheet_pairs, sheet_out)?;
        Some(sheet_out.to_string_lossy().to_string())
    } else {
        None
    };
    let sampled_timestamps: Vec<f64> = sampled_pairs.iter().map(|(t, _)| *t).collect();

    // 5. Objective audio analysis when audio stream is present:
    // Classify first with detect_beats=false (3-way speech/ambient/music classifier) so speech
    // segments and ambient audio are never distorted; run beat/BPM estimation ONLY for music.
    let audio_metrics = if info.has_audio {
        let mut sig = AssetSignals::default();
        let _ = analyze_audio_signals(src, &mut sig, false);
        if sig.audio_class.as_deref() == Some("music") {
            let mut beat_sig = AssetSignals::default();
            let _ = analyze_audio_signals(src, &mut beat_sig, true);
            sig.bpm = beat_sig.bpm;
        } else {
            sig.bpm = None;
        }
        derive_audio_metrics(&sig, duration_sec)
    } else {
        AudioMetrics::default()
    };

    Ok(ReferenceVideoFingerprint {
        source_path: src.to_string_lossy().to_string(),
        filename,
        width: info.width,
        height: info.height,
        aspect_ratio,
        duration_sec,
        fps,
        shot_count: shot_metrics.shot_count,
        cut_timestamps,
        avg_shot_sec: shot_metrics.avg_shot_sec,
        median_shot_sec: shot_metrics.median_shot_sec,
        min_shot_sec: shot_metrics.min_shot_sec,
        max_shot_sec: shot_metrics.max_shot_sec,
        cuts_per_minute: shot_metrics.cuts_per_minute,
        opening_5s_cuts: shot_metrics.opening_5s_cuts,
        avg_brightness,
        avg_contrast,
        avg_saturation,
        warmth_bias,
        dark_frame_ratio,
        bright_frame_ratio,
        dominant_palette,
        has_audio: info.has_audio,
        bpm: audio_metrics.bpm,
        audio_class: audio_metrics.audio_class,
        speech_ratio: audio_metrics.speech_ratio,
        pause_count: audio_metrics.pause_count,
        avg_pause_sec: audio_metrics.avg_pause_sec,
        energy_dynamic_range: audio_metrics.energy_dynamic_range,
        contact_sheet_path,
        sampled_timestamps,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::TimeRange;
    use tempfile::tempdir;

    #[test]
    fn parse_scene_cut_timestamps_dedups_bursts_and_ignores_non_finite() {
        let stderr = r#"
[Parsed_showinfo_1] n:   0 pts: 0 pts_time:0.020000 pos:100
[Parsed_showinfo_1] n:   1 pts: 48 pts_time:2.000000 pos:200
[Parsed_showinfo_1] n:   2 pts: 52 pts_time:2.160000 pos:210
[Parsed_showinfo_1] n:   3 pts: 96 pts_time:4.041667 pos:300
[Parsed_showinfo_1] n:   4 pts: 99 pts_time:NaN pos:310
[Parsed_showinfo_1] n:   5 pts: 142 pts_time:5.950000 pos:400
"#;
        let cuts = parse_scene_cut_timestamps(stderr, 6.0);
        // 0.02 (<0.15) and 5.95 (>5.85) filtered; 2.16 deduped (<0.35s from 2.00); NaN ignored
        assert_eq!(cuts, vec![2.0, 4.04]);
        assert!(parse_scene_cut_timestamps(stderr, f64::NAN).is_empty());
        assert!(parse_scene_cut_timestamps(stderr, 0.2).is_empty());
    }

    #[test]
    fn compute_shot_metrics_handles_cuts_single_shot_and_non_finite() {
        let m = compute_shot_metrics(&[1.5, 4.5, 5.5], 10.0);
        // Shot durations: [1.5, 3.0, 1.0, 4.5] -> sorted [1.0, 1.5, 3.0, 4.5]
        assert_eq!(m.shot_count, 4);
        assert!((m.avg_shot_sec - 2.5).abs() < 1e-6);
        assert!((m.median_shot_sec - 2.25).abs() < 1e-6);
        assert!((m.min_shot_sec - 1.0).abs() < 1e-6);
        assert!((m.max_shot_sec - 4.5).abs() < 1e-6);
        assert!((m.cuts_per_minute - 18.0).abs() < 1e-6);
        assert_eq!(m.opening_5s_cuts, 2);

        // Single unbroken shot
        let single = compute_shot_metrics(&[], 8.0);
        assert_eq!(single.shot_count, 1);
        assert!((single.avg_shot_sec - 8.0).abs() < 1e-6);
        assert!((single.median_shot_sec - 8.0).abs() < 1e-6);
        assert_eq!(single.cuts_per_minute, 0.0);

        // Non-finite duration & cuts guarded cleanly
        let bad = compute_shot_metrics(&[f64::NAN, f64::INFINITY, -1.0], f64::NAN);
        assert_eq!(bad.shot_count, 0);
        assert_eq!(bad.avg_shot_sec, 0.0);
        assert_eq!(bad.cuts_per_minute, 0.0);
    }

    #[test]
    fn extract_dominant_palette_selects_distinct_top_colors() {
        let mut pixels = Vec::new();
        pixels.extend(std::iter::repeat_n([230u8, 24u8, 24u8], 400));
        pixels.extend(std::iter::repeat_n([225u8, 28u8, 26u8], 350)); // near-duplicate red
        pixels.extend(std::iter::repeat_n([16u8, 36u8, 160u8], 300));
        pixels.extend(std::iter::repeat_n([24u8, 196u8, 52u8], 200));
        pixels.extend(std::iter::repeat_n([240u8, 210u8, 30u8], 100));

        let palette = extract_dominant_palette(&pixels, 4);
        assert_eq!(palette.len(), 4);
        assert!(palette.iter().all(|h| h.starts_with('#') && h.len() == 7));
        // Top entry is red, second is blue, third is green, fourth is yellow (near-duplicate red skipped)
        let parse_rgb = |hex: &str| -> (u8, u8, u8) {
            (
                u8::from_str_radix(&hex[1..3], 16).unwrap(),
                u8::from_str_radix(&hex[3..5], 16).unwrap(),
                u8::from_str_radix(&hex[5..7], 16).unwrap(),
            )
        };
        let (r0, g0, b0) = parse_rgb(&palette[0]);
        assert!(r0 > 200 && g0 < 50 && b0 < 50, "expected red first, got {}", palette[0]);
        let (r1, g1, b1) = parse_rgb(&palette[1]);
        assert!(b1 > 130 && r1 < 40 && g1 < 60, "expected blue second, got {}", palette[1]);
        let (r2, g2, b2) = parse_rgb(&palette[2]);
        assert!(g2 > 160 && r2 < 50 && b2 < 80, "expected green third, got {}", palette[2]);
        let (r3, g3, b3) = parse_rgb(&palette[3]);
        assert!(r3 > 200 && g3 > 180 && b3 < 60, "expected yellow fourth, got {}", palette[3]);
    }

    #[test]
    fn derive_audio_metrics_computes_speech_pauses_and_guards_non_finite() {
        let sig = AssetSignals {
            bpm: Some(118.456),
            audio_class: Some("speech".into()),
            speech_segments: vec![
                TimeRange { start: 0.5, end: 2.5 },
                TimeRange { start: 3.5, end: 5.5 }, // 1.0s pause
                TimeRange { start: 6.0, end: 8.0 }, // 0.5s pause
                TimeRange {
                    start: f64::NAN,
                    end: 9.0,
                },
            ],
            energy_curve: vec![0.12, f64::NAN, 0.88, 0.45, f64::INFINITY],
            ..Default::default()
        };
        let m = derive_audio_metrics(&sig, 10.0);
        assert_eq!(m.bpm, Some(118.46));
        assert_eq!(m.audio_class.as_deref(), Some("speech"));
        assert!((m.speech_ratio - 0.6).abs() < 1e-6);
        assert_eq!(m.pause_count, 2);
        assert!((m.avg_pause_sec - 0.75).abs() < 1e-6);
        assert!((m.energy_dynamic_range - 0.76).abs() < 1e-6);

        let non_finite_sig = AssetSignals {
            bpm: Some(f64::NAN),
            energy_curve: vec![f64::NAN, f64::INFINITY],
            ..Default::default()
        };
        let m2 = derive_audio_metrics(&non_finite_sig, f64::NAN);
        assert_eq!(m2.bpm, None);
        assert_eq!(m2.speech_ratio, 0.0);
        assert_eq!(m2.energy_dynamic_range, 0.0);
    }

    #[test]
    fn format_aspect_ratio_maps_common_and_custom_dimensions() {
        assert_eq!(format_aspect_ratio(1920, 1080), "16:9");
        assert_eq!(format_aspect_ratio(1080, 1920), "9:16");
        assert_eq!(format_aspect_ratio(1080, 1080), "1:1");
        assert_eq!(format_aspect_ratio(1080, 1350), "4:5");
        assert_eq!(format_aspect_ratio(0, 1080), "unknown");
    }

    #[test]
    fn analyze_reference_video_live_multi_scene_mp4_detects_cuts_palette_sheet_and_cleans_temp() {
        let dir = tempdir().unwrap();
        let mp4_path = dir.path().join("multi_scene_ref.mp4");
        let sheet_path = dir.path().join("ref_contact_sheet.jpg");

        // Synthesize a 6.0s 3-scene MP4: 2s bright red -> 2s dark blue -> 2s bright green + audio
        let st = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=0xe81c1c:s=320x180:r=24:d=2.0",
                "-f",
                "lavfi",
                "-i",
                "color=c=0x0c1854:s=320x180:r=24:d=2.0",
                "-f",
                "lavfi",
                "-i",
                "color=c=0x18c830:s=320x180:r=24:d=2.0",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=44100:duration=6.0",
                "-filter_complex",
                "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
                "-map",
                "[v]",
                "-map",
                "3:a",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
            ])
            .arg(&mp4_path)
            .status()
            .expect("ffmpeg must be installed");
        assert!(st.success(), "failed to synthesize multi-scene reference MP4");

        // Verify TempDirGuard always cleans up its directory on drop (deterministic under parallel tests)
        {
            let guard_dir = dir.path().join("raii_cleanup_check");
            fs::create_dir_all(&guard_dir).unwrap();
            fs::write(guard_dir.join("frame.jpg"), b"x").unwrap();
            {
                let _g = TempDirGuard(guard_dir.clone());
                assert!(guard_dir.exists());
            }
            assert!(
                !guard_dir.exists(),
                "TempDirGuard must remove temporary directory on drop"
            );
        }

        let fp = analyze_reference_video(&mp4_path, Some(&sheet_path), 6)
            .expect("analyze_reference_video must succeed");

        assert_eq!(fp.filename, "multi_scene_ref.mp4");
        assert_eq!(fp.width, 320);
        assert_eq!(fp.height, 180);
        assert_eq!(fp.aspect_ratio, "16:9");
        assert!((fp.duration_sec - 6.0).abs() < 0.25);
        assert!((fp.fps - 24.0).abs() < 0.5);

        // Cut detection: 2 cuts around 2.0s and 4.0s -> 3 shots averaging ~2.0s
        assert_eq!(
            fp.cut_timestamps.len(),
            2,
            "expected 2 scene cuts, got {:?}",
            fp.cut_timestamps
        );
        assert!((fp.cut_timestamps[0] - 2.0).abs() < 0.25);
        assert!((fp.cut_timestamps[1] - 4.0).abs() < 0.25);
        assert_eq!(fp.shot_count, 3);
        assert_eq!(fp.opening_5s_cuts, 2);
        assert!((fp.avg_shot_sec - 2.0).abs() < 0.25);
        assert!((fp.median_shot_sec - 2.0).abs() < 0.25);
        assert!(fp.cuts_per_minute > 15.0 && fp.cuts_per_minute < 25.0);

        // Visual metrics & palette
        assert_eq!(fp.sampled_timestamps.len(), 6);
        assert!(fp.dark_frame_ratio >= 0.25, "dark blue scene must contribute dark frames: {}", fp.dark_frame_ratio);
        assert!(fp.avg_saturation > 0.5, "saturated synthetic scenes must yield high saturation: {}", fp.avg_saturation);
        assert!(fp.dominant_palette.len() >= 3, "palette should capture all 3 scene colors: {:?}", fp.dominant_palette);
        let parse_rgb = |hex: &str| -> (u8, u8, u8) {
            (
                u8::from_str_radix(&hex[1..3], 16).unwrap(),
                u8::from_str_radix(&hex[3..5], 16).unwrap(),
                u8::from_str_radix(&hex[5..7], 16).unwrap(),
            )
        };
        let rgbs: Vec<(u8, u8, u8)> = fp.dominant_palette.iter().map(|h| parse_rgb(h)).collect();
        assert!(rgbs.iter().any(|&(r, g, b)| r > 170 && g < 70 && b < 70), "palette missing red: {:?}", fp.dominant_palette);
        assert!(rgbs.iter().any(|&(r, g, b)| b > 55 && r < 50 && g < 60), "palette missing dark blue: {:?}", fp.dominant_palette);
        assert!(rgbs.iter().any(|&(r, g, b)| g > 150 && r < 70 && b < 80), "palette missing green: {:?}", fp.dominant_palette);

        // Audio & contact sheet
        assert!(fp.has_audio);
        assert!(fp.audio_class.is_some());
        assert_eq!(
            fp.contact_sheet_path.as_deref(),
            Some(sheet_path.to_string_lossy().as_ref())
        );
        assert!(fs::metadata(&sheet_path).unwrap().len() > 2000);

        // Every floating-point field must be finite
        for v in [
            fp.duration_sec,
            fp.fps,
            fp.avg_shot_sec,
            fp.median_shot_sec,
            fp.min_shot_sec,
            fp.max_shot_sec,
            fp.cuts_per_minute,
            fp.avg_brightness,
            fp.avg_contrast,
            fp.avg_saturation,
            fp.warmth_bias,
            fp.dark_frame_ratio,
            fp.bright_frame_ratio,
            fp.speech_ratio,
            fp.avg_pause_sec,
            fp.energy_dynamic_range,
        ] {
            assert!(v.is_finite(), "non-finite metric in fingerprint: {fp:?}");
        }
    }

    #[test]
    fn compute_shot_metrics_caps_effective_duration_at_600s_scan_window() {
        // 1800s video with cuts every 5s across the 600s scanned window (119 cuts: 5, 10, ..., 595)
        let cuts: Vec<f64> = (1..120).map(|i| i as f64 * 5.0).collect();
        let m = compute_shot_metrics(&cuts, 1800.0);
        assert_eq!(m.shot_count, 120);
        assert!((m.avg_shot_sec - 5.0).abs() < 1e-6);
        assert!((m.median_shot_sec - 5.0).abs() < 1e-6);
        assert!((m.min_shot_sec - 5.0).abs() < 1e-6);
        assert!(
            (m.max_shot_sec - 5.0).abs() < 1e-6,
            "max_shot_sec must not inflate to 1205s beyond 600s cap, got {}",
            m.max_shot_sec
        );
        // 119 cuts / 600s * 60 = 11.9 cuts/min (not 3.97 from dividing by 1800s)
        assert!(
            (m.cuts_per_minute - 11.9).abs() < 1e-6,
            "cuts_per_minute must use 600s scanned window, got {}",
            m.cuts_per_minute
        );
    }

    #[test]
    fn analyze_reference_video_handles_silent_single_shot_and_short_videos() {
        let dir = tempdir().unwrap();

        // (a) + (b): Silent (no audio stream) 0-cut single-shot 3s video
        let single_mp4 = dir.path().join("silent_single.mp4");
        let st1 = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=0x336699:s=320x180:r=24:d=3.0",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&single_mp4)
            .status()
            .expect("ffmpeg must be installed");
        assert!(st1.success());

        let fp_single = analyze_reference_video(&single_mp4, None, 5)
            .expect("silent single-shot analysis must succeed");
        assert!(!fp_single.has_audio);
        assert_eq!(fp_single.bpm, None);
        assert_eq!(fp_single.audio_class, None);
        assert_eq!(fp_single.speech_ratio, 0.0);
        assert_eq!(fp_single.pause_count, 0);
        assert_eq!(fp_single.energy_dynamic_range, 0.0);
        assert_eq!(fp_single.shot_count, 1);
        assert!(fp_single.cut_timestamps.is_empty());
        assert_eq!(fp_single.cuts_per_minute, 0.0);
        assert_eq!(fp_single.contact_sheet_path, None);

        // (c): Very short video (<0.5s, 0.3s) with no audio
        let short_mp4 = dir.path().join("short_03s.mp4");
        let st2 = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=0xd4a020:s=320x180:r=24:d=0.3",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&short_mp4)
            .status()
            .expect("ffmpeg must be installed");
        assert!(st2.success());

        let fp_short = analyze_reference_video(&short_mp4, None, 4)
            .expect("short <0.5s video analysis must succeed");
        assert!(fp_short.duration_sec > 0.0 && fp_short.duration_sec < 0.5);
        assert_eq!(fp_short.shot_count, 1);
        assert!(fp_short.cut_timestamps.is_empty());
        assert!(!fp_short.sampled_timestamps.is_empty());
        assert!(!fp_short.dominant_palette.is_empty());
        assert!(fp_short.avg_brightness.is_finite());
        assert!(fp_short.warmth_bias.is_finite());
    }
}
