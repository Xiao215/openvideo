use crate::schema::{MediaAsset, MediaKind, TimeRange};
use anyhow::Result;
use rayon::prelude::*;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone)]
struct VisualFeature {
    dhash: u64,
    rgb_mean: [f64; 3],
}

#[derive(Debug, Clone)]
struct FrameMetrics {
    sharpness: f64,
    brightness: f64,
    contrast: f64,
    saturation: f64,
    quality: f64,
    rgb_mean: [f64; 3],
    dhash: u64,
    severely_bad: bool,
    bad_reason: Option<String>,
}

fn measure_image_frame(path: &Path) -> Option<FrameMetrics> {
    let img = image::open(path).ok()?;
    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    if w < 4 || h < 4 {
        return None;
    }

    let mut luma = Vec::with_capacity((w * h) as usize);
    let mut r_sum = 0.0f64;
    let mut g_sum = 0.0f64;
    let mut b_sum = 0.0f64;
    let mut sat_sum = 0.0f64;

    for p in rgb.pixels() {
        let r = p[0] as f64 / 255.0;
        let g = p[1] as f64 / 255.0;
        let b = p[2] as f64 / 255.0;
        r_sum += r;
        g_sum += g;
        b_sum += b;
        let max_c = r.max(g).max(b);
        let min_c = r.min(g).min(b);
        let sat = if max_c > 1e-6 {
            (max_c - min_c) / max_c
        } else {
            0.0
        };
        sat_sum += sat;
        luma.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }

    let count = (w * h) as f64;
    let mean_luma = luma.iter().sum::<f64>() / count;
    let var_luma = luma
        .iter()
        .map(|&v| (v - mean_luma).powi(2))
        .sum::<f64>()
        / count;
    let std_luma = var_luma.sqrt();
    let mean_sat = sat_sum / count;

    // Center-weighted Laplacian sharpness (avoids penalizing shallow-DoF background bokeh)
    let x0 = (w / 6).max(1);
    let x1 = (w - w / 6).min(w - 1);
    let y0 = (h / 6).max(1);
    let y1 = (h - h / 6).min(h - 1);
    let mut lap_sq_sum = 0.0f64;
    let mut lap_n = 0.0f64;
    for y in y0..y1 {
        for x in x0..x1 {
            let idx = (y * w + x) as usize;
            let c = luma[idx];
            let lap = 4.0 * c
                - luma[idx - 1]
                - luma[idx + 1]
                - luma[idx - w as usize]
                - luma[idx + w as usize];
            lap_sq_sum += lap * lap;
            lap_n += 1.0;
        }
    }
    let lap_rms = (lap_sq_sum / lap_n.max(1.0)).sqrt();
    let sharpness = ((lap_rms / 0.14) * 100.0).clamp(0.0, 100.0);

    let exposure_score = if mean_luma < 0.12 {
        (mean_luma / 0.12) * 50.0
    } else if mean_luma > 0.88 {
        ((1.0 - mean_luma) / 0.12) * 50.0
    } else {
        100.0 - ((mean_luma - 0.48).abs() * 55.0)
    }
    .clamp(0.0, 100.0);

    let contrast_score = ((std_luma / 0.25) * 100.0).clamp(0.0, 100.0);
    let sat_score = ((mean_sat / 0.45) * 100.0).clamp(20.0, 100.0);
    let quality = (0.50 * sharpness
        + 0.25 * exposure_score
        + 0.15 * contrast_score
        + 0.10 * sat_score)
        .clamp(0.0, 100.0);

    let (severely_bad, bad_reason) = if sharpness < 6.5 || (sharpness < 11.0 && std_luma > 0.14) {
        (true, Some(format!("Severe blur (sharpness {:.0})", sharpness)))
    } else if mean_luma < 0.04 {
        (true, Some("Underexposed / pocket dark frame".to_string()))
    } else if mean_luma > 0.96 && std_luma < 0.035 {
        (true, Some("Overexposed / blank frame".to_string()))
    } else {
        (false, None)
    };

    // 9x8 grayscale dHash (64 bits)
    let small = img.resize_exact(9, 8, image::imageops::FilterType::Triangle).to_luma8();
    let mut dhash = 0u64;
    let mut bit = 0u32;
    for y in 0..8 {
        for x in 0..8 {
            let left = small.get_pixel(x, y)[0];
            let right = small.get_pixel(x + 1, y)[0];
            if left > right {
                dhash |= 1u64 << bit;
            }
            bit += 1;
        }
    }

    Some(FrameMetrics {
        sharpness,
        brightness: mean_luma,
        contrast: std_luma,
        saturation: mean_sat,
        quality,
        rgb_mean: [r_sum / count, g_sum / count, b_sum / count],
        dhash,
        severely_bad,
        bad_reason,
    })
}

fn parse_dominant_hex_rgb(hex: &str) -> Option<[f64; 3]> {
    let trimmed = hex.trim().trim_start_matches('#');
    if trimmed.len() != 6 || !trimmed.is_ascii() || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let r = u8::from_str_radix(&trimmed[0..2], 16).ok()? as f64 / 255.0;
    let g = u8::from_str_radix(&trimmed[2..4], 16).ok()? as f64 / 255.0;
    let b = u8::from_str_radix(&trimmed[4..6], 16).ok()? as f64 / 255.0;
    Some([r, g, b])
}

fn cached_visual_feature(asset: &MediaAsset) -> Option<VisualFeature> {
    let hex_hash = asset.signals.visual_dhash.as_deref()?.trim();
    let dhash = u64::from_str_radix(hex_hash, 16).ok()?;
    let rgb_mean = parse_dominant_hex_rgb(&asset.signals.dominant_hex)?;
    Some(VisualFeature { dhash, rgb_mean })
}

fn is_visual_asset_already_analyzed(asset: &MediaAsset) -> bool {
    if !matches!(asset.kind, MediaKind::Photo | MediaKind::Video) {
        return false;
    }
    // Newly prepared assets start with scene_group == 0 (AssetSignals::default()).
    // Once analyze_all_signals completes, every visual asset receives scene_group >= 1.
    if asset.signals.scene_group == 0 {
        return false;
    }
    let has_valid_metrics = asset.signals.sharpness > 0.0 || asset.signals.culled;
    if !has_valid_metrics {
        return false;
    }
    let thumb_exists = !asset.thumb_path.is_empty() && Path::new(&asset.thumb_path).exists();
    if !thumb_exists {
        return false;
    }
    if asset.kind == MediaKind::Video && !asset.keyframes.is_empty() {
        let keyframes_scored = asset.keyframes.iter().any(|k| k.sharpness.is_some());
        if !keyframes_scored || asset.signals.camera_stability.is_none() {
            return false;
        }
    }
    true
}

/// Compute normalized white-balance warmth (-1 cool blue .. +1 warm amber)
/// and green-magenta tint (-1 green .. +1 magenta) from mean RGB in [0, 1].
pub(crate) fn compute_rgb_white_balance(rgb: [f64; 3]) -> (f64, f64) {
    let lum = ((rgb[0] + rgb[1] + rgb[2]) / 3.0).max(0.18);
    let warmth = ((rgb[0] - rgb[2]) / lum).clamp(-1.0, 1.0);
    let tint = ((((rgb[0] + rgb[2]) * 0.5) - rgb[1]) / lum).clamp(-1.0, 1.0);
    (round3(warmth), round3(tint))
}

/// Analyze visual quality, near-duplicate scene clusters, and audio beat/energy signals.
pub fn analyze_all_signals(assets: &mut [MediaAsset]) -> Result<()> {
    // 1. Parallel per-asset visual & audio signal extraction (memoized for previously analyzed assets)
    let extracted: Vec<(bool, Option<VisualFeature>)> = assets
        .par_iter_mut()
        .map(|asset| match asset.kind {
            MediaKind::Photo | MediaKind::Video => {
                let (memoized, visual) = if is_visual_asset_already_analyzed(asset) {
                    (true, cached_visual_feature(asset))
                } else {
                    (false, analyze_visual_asset(asset))
                };
                if asset.kind == MediaKind::Video {
                    if asset.has_audio {
                        if asset.signals.audio_class.is_none()
                            || (asset.signals.audio_class.as_deref() != Some("silent")
                                && asset.signals.energy_curve.is_empty())
                        {
                            let _ = analyze_audio_signals(Path::new(&asset.path), &mut asset.signals, false);
                        }
                    } else {
                        asset.signals.audio_class = Some("silent".to_string());
                    }
                }
                (memoized, visual)
            }
            MediaKind::Audio => {
                let needs_audio_analysis = asset.signals.audio_class.is_none()
                    || (asset.signals.audio_class.as_deref() == Some("music")
                        && asset.signals.beats.is_empty()
                        && asset.duration_sec > 1.2);
                if needs_audio_analysis {
                    let _ = analyze_audio_signals(Path::new(&asset.path), &mut asset.signals, true);
                }
                (true, None)
            }
            MediaKind::Data | MediaKind::Scene3d => (true, None),
        })
        .collect();

    let any_fresh_visual = extracted
        .iter()
        .zip(assets.iter())
        .any(|((memoized, _), a)| !memoized && matches!(a.kind, MediaKind::Photo | MediaKind::Video));
    if !any_fresh_visual {
        return Ok(());
    }

    // 2. Union-Find scene clustering over visual assets (dHash + color similarity)
    let n = assets.len();
    let mut parent: Vec<usize> = (0..n).collect();

    fn find(p: &mut [usize], mut x: usize) -> usize {
        while p[x] != x {
            p[x] = p[p[x]];
            x = p[x];
        }
        x
    }
    fn union(p: &mut [usize], a: usize, b: usize) {
        let ra = find(p, a);
        let rb = find(p, b);
        if ra != rb {
            p[rb] = ra;
        }
    }

    // Preserve existing scene_group clusters for memoized assets (including legacy projects without visual_dhash)
    let mut prior_group_rep: std::collections::HashMap<u32, usize> = std::collections::HashMap::new();
    for (i, ((memoized, _), asset)) in extracted.iter().zip(assets.iter()).enumerate() {
        if *memoized
            && matches!(asset.kind, MediaKind::Photo | MediaKind::Video)
            && asset.signals.scene_group > 0
        {
            if let Some(&rep) = prior_group_rep.get(&asset.signals.scene_group) {
                union(&mut parent, rep, i);
            } else {
                prior_group_rep.insert(asset.signals.scene_group, i);
            }
        }
    }

    for (i, (_, fi_opt)) in extracted.iter().enumerate() {
        let Some(fi) = fi_opt else { continue };
        for (j, (_, fj_opt)) in extracted.iter().enumerate().skip(i + 1) {
            // Only cluster reasonably close sequential shots or very close visual matches
            let Some(fj) = fj_opt else { continue };
            let hamming = (fi.dhash ^ fj.dhash).count_ones();
            let color_dist = ((fi.rgb_mean[0] - fj.rgb_mean[0]).powi(2)
                + (fi.rgb_mean[1] - fj.rgb_mean[1]).powi(2)
                + (fi.rgb_mean[2] - fj.rgb_mean[2]).powi(2))
            .sqrt();
            let close_seq = j.saturating_sub(i) <= 4;
            // Cluster either close sequential burst shots OR non-adjacent multi-camera duplicates of the same scene
            if (hamming <= 8 && color_dist < 0.12)
                || (close_seq && hamming <= 16 && color_dist < 0.14)
            {
                union(&mut parent, i, j);
            }
        }
    }

    // Remap root IDs to dense group numbers 1..K
    let mut root_to_group = std::collections::HashMap::<usize, u32>::new();
    let mut next_group = 1u32;
    for (i, asset) in assets.iter_mut().enumerate() {
        if matches!(asset.kind, MediaKind::Audio | MediaKind::Data | MediaKind::Scene3d) {
            asset.signals.scene_group = 0;
            continue;
        }
        let r = find(&mut parent, i);
        let gid = *root_to_group.entry(r).or_insert_with(|| {
            let g = next_group;
            next_group += 1;
            g
        });
        asset.signals.scene_group = gid;
    }

    // 3. Within burst clusters (>2), mark lowest-scoring redundant duplicates as culled (never override already visually-indexed keepers)
    let mut groups: std::collections::HashMap<u32, Vec<usize>> = std::collections::HashMap::new();
    for (idx, a) in assets.iter().enumerate() {
        if a.signals.scene_group > 0 && !a.signals.culled {
            groups.entry(a.signals.scene_group).or_default().push(idx);
        }
    }
    for (_, mut indices) in groups {
        if indices.len() > 2 {
            indices.sort_by(|&a, &b| {
                assets[b]
                    .signals
                    .quality_score
                    .total_cmp(&assets[a].signals.quality_score)
            });
            for &drop_idx in &indices[2..] {
                if !assets[drop_idx].signals.visual_indexed {
                    assets[drop_idx].signals.culled = true;
                    assets[drop_idx].signals.cull_reason =
                        Some("Redundant burst duplicate (sharper take kept)".to_string());
                }
            }
        }
    }

    Ok(())
}

fn analyze_visual_asset(asset: &mut MediaAsset) -> Option<VisualFeature> {
    // Multi-frame analysis for videos with keyframes: score EVERY keyframe, promote the sharpest
    // well-exposed frame as thumbnail, and only auto-cull when >80% of frames are severely bad!
    if asset.kind == MediaKind::Video && !asset.keyframes.is_empty() {
        let mut measured: Vec<(usize, FrameMetrics)> = Vec::new();
        for (idx, kf) in asset.keyframes.iter().enumerate() {
            let p = Path::new(&kf.thumb_path);
            if p.exists() {
                if let Some(m) = measure_image_frame(p) {
                    measured.push((idx, m));
                }
            }
        }
        if !measured.is_empty() {
            let mut prev_hash: Option<u64> = None;
            for (idx, m) in &measured {
                if let Some(kf) = asset.keyframes.get_mut(*idx) {
                    kf.sharpness = Some(round2(m.sharpness));
                    kf.brightness = Some(round3(m.brightness));
                    kf.motion_delta = prev_hash.map(|ph| round3((ph ^ m.dhash).count_ones() as f64 / 64.0));
                }
                prev_hash = Some(m.dhash);
            }

            // Pick sharpest well-exposed keyframe as representative frame & thumbnail
            let best_idx_in_measured = measured
                .iter()
                .enumerate()
                .max_by(|(_, (_, a)), (_, (_, b))| a.quality.total_cmp(&b.quality))
                .map(|(i, _)| i)
                .unwrap_or(0);
            let (best_kf_idx, best_m) = &measured[best_idx_in_measured];

            // Promote sharpest keyframe to asset.thumb_path if thumb_path is configured
            if !asset.thumb_path.is_empty() {
                if let Some(best_kf) = asset.keyframes.get(*best_kf_idx) {
                    let src_kf = Path::new(&best_kf.thumb_path);
                    let dst_thumb = Path::new(&asset.thumb_path);
                    if src_kf.exists() && src_kf != dst_thumb {
                        let _ = std::fs::copy(src_kf, dst_thumb);
                    }
                }
            }

            // 75th-percentile quality score across keyframes so a shaky 1s camera-raise never ruins a good clip
            let mut sorted_q: Vec<f64> = measured.iter().map(|(_, m)| m.quality).collect();
            sorted_q.sort_by(|a, b| a.total_cmp(b));
            let p75_idx = ((sorted_q.len() as f64 - 1.0) * 0.75).round() as usize;
            let agg_quality = sorted_q[p75_idx.min(sorted_q.len() - 1)];

            let n = measured.len() as f64;
            let avg_r = measured.iter().map(|(_, m)| m.rgb_mean[0]).sum::<f64>() / n;
            let avg_g = measured.iter().map(|(_, m)| m.rgb_mean[1]).sum::<f64>() / n;
            let avg_b = measured.iter().map(|(_, m)| m.rgb_mean[2]).sum::<f64>() / n;
            let dominant_hex = format!(
                "#{:02x}{:02x}{:02x}",
                (avg_r * 255.0).round() as u8,
                (avg_g * 255.0).round() as u8,
                (avg_b * 255.0).round() as u8
            );

            let (warmth, tint) = compute_rgb_white_balance([avg_r, avg_g, avg_b]);
            asset.signals.sharpness = round2(best_m.sharpness);
            asset.signals.brightness = round3(best_m.brightness);
            asset.signals.contrast = round3(best_m.contrast);
            asset.signals.saturation = round3(best_m.saturation);
            asset.signals.quality_score = round2(agg_quality);
            asset.signals.dominant_hex = dominant_hex;
            asset.signals.color_warmth = Some(warmth);
            asset.signals.color_tint = Some(tint);
            asset.signals.visual_dhash = Some(format!("{:016x}", best_m.dhash));

            // Objective camera stability score (0..100) from frame-to-frame motion delta & intermittent motion-blur dips
            let deltas: Vec<f64> = asset
                .keyframes
                .iter()
                .filter_map(|k| k.motion_delta)
                .collect();
            let mean_delta = if deltas.is_empty() {
                0.0
            } else {
                deltas.iter().sum::<f64>() / deltas.len() as f64
            };
            let min_sharp = measured
                .iter()
                .map(|(_, m)| m.sharpness)
                .fold(best_m.sharpness, f64::min);
            let sharp_drop = (best_m.sharpness - min_sharp).max(0.0);
            let blur_dip_penalty = if best_m.sharpness > 20.0 && sharp_drop > 25.0 {
                ((sharp_drop - 25.0) * 0.45).min(28.0)
            } else {
                0.0
            };
            let stability = (100.0 - mean_delta * 72.0 - blur_dip_penalty).clamp(10.0, 100.0);
            asset.signals.camera_stability = Some(round2(stability));

            let bad_count = measured.iter().filter(|(_, m)| m.severely_bad).count();
            if !asset.signals.visual_indexed && (bad_count as f64 / n) > 0.80 {
                asset.signals.culled = true;
                asset.signals.cull_reason = measured
                    .iter()
                    .find_map(|(_, m)| m.bad_reason.clone())
                    .or_else(|| Some("Unusable blurry/dark video across >80% of frames".to_string()));
            }

            return Some(VisualFeature {
                dhash: best_m.dhash,
                rgb_mean: [avg_r, avg_g, avg_b],
            });
        }
    }

    let img_path = if !asset.thumb_path.is_empty() && Path::new(&asset.thumb_path).exists() {
        &asset.thumb_path
    } else {
        &asset.proxy_path
    };
    let m = measure_image_frame(Path::new(img_path))?;
    let dominant_hex = format!(
        "#{:02x}{:02x}{:02x}",
        (m.rgb_mean[0] * 255.0).round() as u8,
        (m.rgb_mean[1] * 255.0).round() as u8,
        (m.rgb_mean[2] * 255.0).round() as u8
    );

    let (warmth, tint) = compute_rgb_white_balance(m.rgb_mean);
    asset.signals.sharpness = round2(m.sharpness);
    asset.signals.brightness = round3(m.brightness);
    asset.signals.contrast = round3(m.contrast);
    asset.signals.saturation = round3(m.saturation);
    asset.signals.quality_score = round2(m.quality);
    asset.signals.dominant_hex = dominant_hex;
    asset.signals.color_warmth = Some(warmth);
    asset.signals.color_tint = Some(tint);
    asset.signals.visual_dhash = Some(format!("{:016x}", m.dhash));

    if !asset.signals.visual_indexed && m.severely_bad {
        asset.signals.culled = true;
        asset.signals.cull_reason = m.bad_reason;
    }

    Some(VisualFeature {
        dhash: m.dhash,
        rgb_mean: m.rgb_mean,
    })
}

/// Extract mono 16kHz PCM via ffmpeg and compute energy curve, beats/BPM, and VAD speech segments.
pub fn analyze_audio_signals(
    path: &Path,
    signals: &mut crate::schema::AssetSignals,
    detect_beats: bool,
) -> Result<()> {
    let out = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-i",
        ])
        .arg(path)
        .args([
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "f32le",
            "-t",
            "240",
            "pipe:1",
        ])
        .output()?;

    if !out.status.success() || out.stdout.len() < 1600 {
        signals.audio_class = Some("silent".to_string());
        signals.energy_curve = vec![0.0];
        signals.speech_segments = Vec::new();
        return Ok(());
    }

    analyze_pcm_f32le(&out.stdout, signals, detect_beats);
    Ok(())
}

fn analyze_pcm_f32le(
    pcm_bytes: &[u8],
    signals: &mut crate::schema::AssetSignals,
    detect_beats: bool,
) {
    if pcm_bytes.len() < 1600 {
        signals.audio_class = Some("silent".to_string());
        signals.energy_curve = vec![0.0];
        signals.speech_segments = Vec::new();
        return;
    }

    let samples: Vec<f32> = pcm_bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| {
            let s = f32::from_le_bytes(b);
            if s.is_finite() {
                s.clamp(-10.0, 10.0)
            } else {
                0.0
            }
        })
        .collect();

    let sr = 16_000usize;
    let hop = 640usize; // 40ms frame -> 25 frames/sec
    let frame_rate = sr as f64 / hop as f64;
    let mut raw_env: Vec<f64> = samples
        .chunks(hop)
        .map(|ch| {
            let sq = ch.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>();
            let rms = (sq / ch.len().max(1) as f64).max(0.0).sqrt();
            if rms.is_finite() { rms } else { 0.0 }
        })
        .collect();

    let abs_max_env = raw_env
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .fold(0.0_f64, f64::max);
    if !abs_max_env.is_finite() || abs_max_env < 0.008 {
        signals.energy_curve = vec![0.0; (raw_env.len() / 25).max(1)];
        signals.speech_segments = Vec::new();
        signals.audio_class = Some("silent".to_string());
        return;
    }

    // Lightweight DSP speech-vs-ambient-vs-music classifier (zero ML deps):
    // Speech has strong syllable modulation (high coefficient of variation + distinct pauses + moderate ZCR),
    // whereas steady wind/traffic has flat modulation and produced music has continuous high fill/periodicity.
    let mut zcr_sum = 0.0f64;
    let mut zcr_frames = 0.0f64;
    for ch in samples.chunks(hop) {
        if ch.len() < 16 {
            continue;
        }
        let mut crossings = 0usize;
        for w in ch.windows(2) {
            if (w[0] >= 0.0) != (w[1] >= 0.0) {
                crossings += 1;
            }
        }
        zcr_sum += crossings as f64 / ch.len() as f64;
        zcr_frames += 1.0;
    }
    let mean_zcr = zcr_sum / zcr_frames.max(1.0);

    let max_env = abs_max_env.max(1e-6);
    for v in &mut raw_env {
        let norm = *v / max_env;
        *v = if norm.is_finite() { norm } else { 0.0 };
    }
    let env = raw_env;

    // 1. Per-second energy curve (rounded, finite-guarded)
    let frames_per_sec = frame_rate.round() as usize;
    signals.energy_curve = env
        .chunks(frames_per_sec.max(1))
        .map(|chunk| {
            let avg = chunk.iter().sum::<f64>() / chunk.len().max(1) as f64;
            if avg.is_finite() { round3(avg) } else { 0.0 }
        })
        .collect();
    if signals.energy_curve.is_empty() {
        signals.energy_curve = vec![0.0];
    }

    // 2. Adaptive VAD speech / active audio intervals with 0.36s hangover (prevents chopping mid-word!)
    let mean_env = env.iter().sum::<f64>() / env.len().max(1) as f64;
    let var_env = env.iter().map(|&v| (v - mean_env).powi(2)).sum::<f64>() / env.len().max(1) as f64;
    let env_cv = var_env.max(0.0).sqrt() / mean_env.max(1e-4);
    let quiet_frac = env.iter().filter(|&&v| v < (mean_env * 0.45).max(0.04)).count() as f64
        / env.len().max(1) as f64;
    let active_thresh = (mean_env * 0.72).clamp(0.05, 0.14);
    let hangover_frames = (frame_rate * 0.36).round() as usize;
    let mut segs: Vec<TimeRange> = Vec::new();
    let mut in_seg = false;
    let mut seg_start = 0.0;
    let mut quiet_run = 0usize;
    for (i, &v) in env.iter().enumerate() {
        let t = i as f64 / frame_rate;
        if !in_seg && v >= active_thresh {
            in_seg = true;
            seg_start = t;
            quiet_run = 0;
        } else if in_seg {
            if v < active_thresh * 0.65 {
                quiet_run += 1;
                if quiet_run >= hangover_frames {
                    let seg_end = (i.saturating_sub(quiet_run)) as f64 / frame_rate;
                    if seg_end - seg_start >= 0.3 {
                        let start = round2(seg_start);
                        let end = round2(seg_end);
                        if start.is_finite() && end.is_finite() && end > start {
                            segs.push(TimeRange { start, end });
                        }
                    }
                    in_seg = false;
                    quiet_run = 0;
                }
            } else {
                quiet_run = 0;
            }
        }
    }
    if in_seg {
        let end = env.len() as f64 / frame_rate;
        if end - seg_start >= 0.3 {
            let start = round2(seg_start);
            let end_r = round2(end);
            if start.is_finite() && end_r.is_finite() && end_r > start {
                segs.push(TimeRange { start, end: end_r });
            }
        }
    }

    let total_dur = env.len() as f64 / frame_rate;
    let active_dur: f64 = segs.iter().map(|s| (s.end - s.start).max(0.0)).sum();
    let active_ratio = active_dur / total_dur.max(0.1);

    let audio_class = if detect_beats {
        if quiet_frac > 0.24 && env_cv > 0.55 && mean_zcr < 0.22 {
            "speech"
        } else {
            "music"
        }
    } else if env_cv >= 0.42 && quiet_frac >= 0.10 && active_ratio >= 0.10 && (0.02..=0.28).contains(&mean_zcr) {
        "speech"
    } else if env_cv < 0.32 && active_ratio > 0.78 && mean_env > 0.32 {
        // Steady loud background bed (either baked-in music or heavy wind/traffic)
        if mean_zcr < 0.14 { "music" } else { "ambient" }
    } else {
        "ambient"
    };
    signals.audio_class = Some(audio_class.to_string());
    // Only populate speech_segments when audio actually resembles speech (prevents wind/traffic false positives)
    signals.speech_segments = if audio_class == "speech" { segs } else { Vec::new() };

    // Voice-band (300..3400Hz) simple 1-pole HP + LP energy & modulation analysis for BGM vocal detection
    let mut hp_prev_x = 0.0f64;
    let mut hp_prev_y = 0.0f64;
    let mut lp_prev_y = 0.0f64;
    // At 16kHz: HP rc ~300Hz (alpha ~0.89), LP rc ~3400Hz (alpha ~0.57)
    let hp_alpha = 0.89f64;
    let lp_alpha = 0.57f64;
    let mut vb_env: Vec<f64> = Vec::with_capacity(env.len());
    let mut full_sq_total = 0.0f64;
    let mut vb_sq_total = 0.0f64;
    for ch in samples.chunks(hop) {
        let mut vb_sq = 0.0f64;
        for &s_f32 in ch {
            let x = s_f32 as f64;
            full_sq_total += x * x;
            let hp = hp_alpha * (hp_prev_y + x - hp_prev_x);
            hp_prev_x = x;
            hp_prev_y = hp;
            let bp = lp_prev_y + lp_alpha * (hp - lp_prev_y);
            lp_prev_y = bp;
            vb_sq += bp * bp;
        }
        vb_sq_total += vb_sq;
        vb_env.push((vb_sq / ch.len().max(1) as f64).max(0.0).sqrt());
    }
    let voice_band_ratio = (vb_sq_total / full_sq_total.max(1e-9)).max(0.0).sqrt();
    let vb_mean = vb_env.iter().sum::<f64>() / vb_env.len().max(1) as f64;
    let vb_var = vb_env.iter().map(|&v| (v - vb_mean).powi(2)).sum::<f64>() / vb_env.len().max(1) as f64;
    let vb_cv = vb_var.max(0.0).sqrt() / vb_mean.max(1e-6);

    if audio_class == "music" {
        let has_vocals = voice_band_ratio > 0.62 && vb_cv > 0.34 && (0.05..=0.24).contains(&mean_zcr);
        signals.bgm_has_vocals = Some(has_vocals);
    } else {
        signals.bgm_has_vocals = Some(false);
    }

    // 3. Onset / Beat grid + BPM estimation for music tracks
    if detect_beats && env.len() > 25 {
        let mut flux: Vec<f64> = vec![0.0; env.len()];
        for i in 1..env.len() {
            flux[i] = (env[i] - env[i - 1]).max(0.0);
        }

        // Autocorrelation over BPM 75..155 (lags in 25Hz frames)
        let min_lag = (frame_rate * 60.0 / 155.0).round() as usize;
        let max_lag = (frame_rate * 60.0 / 75.0).round() as usize;
        let mut best_lag = (frame_rate * 60.0 / 110.0).round() as usize;
        let mut best_corr = -1.0f64;
        for lag in min_lag..=max_lag.min(flux.len() / 2) {
            let mut sum = 0.0;
            for i in 0..(flux.len() - lag) {
                sum += flux[i] * flux[i + lag];
            }
            if sum.is_finite() && sum > best_corr {
                best_corr = sum;
                best_lag = lag;
            }
        }
        let bpm = (60.0 * frame_rate / best_lag.max(1) as f64).clamp(70.0, 160.0);
        signals.bpm = if bpm.is_finite() {
            Some(round2(bpm))
        } else {
            None
        };

        // Adaptive peak picking for real beat timestamps
        let min_gap = (best_lag as f64 * 0.72).max(7.0) as usize;
        let win = 18usize;
        let mut beats: Vec<f64> = Vec::new();
        let mut last_beat = 0usize;
        for i in 2..(flux.len().saturating_sub(2)) {
            let lo = i.saturating_sub(win);
            let hi = (i + win).min(flux.len());
            let local_mean = flux[lo..hi].iter().sum::<f64>() / (hi - lo).max(1) as f64;
            let is_peak = flux[i] >= flux[i - 1]
                && flux[i] >= flux[i + 1]
                && flux[i] > local_mean * 1.45
                && flux[i] > 0.03;
            if is_peak && (beats.is_empty() || i >= last_beat + min_gap) {
                let ts = round2(i as f64 / frame_rate);
                if ts.is_finite() {
                    beats.push(ts);
                    last_beat = i;
                }
            }
        }

        // If track is very ambient/smooth with sparse peaks, synthesize steady phase-aligned beat grid
        let dur_sec = env.len() as f64 / frame_rate;
        if (beats.len() as f64) < dur_sec * 0.4 && bpm.is_finite() && bpm > 0.0 {
            let period = 60.0 / bpm;
            if period.is_finite() && period > 0.0 {
                let phase = beats.first().copied().unwrap_or(0.0).rem_euclid(period);
                let mut grid = Vec::new();
                let mut t = phase;
                while t < dur_sec {
                    let ts = round2(t);
                    if ts.is_finite() {
                        grid.push(ts);
                    }
                    t += period;
                }
                beats = grid;
            }
        }
        beats.retain(|t| t.is_finite());
        signals.beats = beats;

        // Classify musical mood for smarter soundtrack selection & pacing
        let mood = if signals.bgm_has_vocals == Some(true) {
            "vocal_track"
        } else if bpm >= 118.0 && mean_env >= 0.42 {
            "upbeat_energetic"
        } else if bpm <= 92.0 && env_cv < 0.38 {
            "ambient_minimal"
        } else if env_cv >= 0.45 {
            "cinematic_dramatic"
        } else {
            "warm_chill"
        };
        signals.audio_mood = Some(mood.to_string());
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{AssetSignals, Orientation};
    use tempfile::tempdir;

    #[test]
    fn sharp_image_scores_higher_than_blurry_and_dark() {
        let dir = tempdir().unwrap();
        let sharp_path = dir.path().join("sharp.png");
        let dark_path = dir.path().join("dark.png");

        // High-frequency checkerboard (sharp)
        let mut sharp_img = image::RgbImage::new(128, 128);
        for y in 0..128 {
            for x in 0..128 {
                let v = if ((x / 4) + (y / 4)) % 2 == 0 { 220 } else { 40 };
                sharp_img.put_pixel(x, y, image::Rgb([v, v, (v as u16 * 3 / 4) as u8]));
            }
        }
        sharp_img.save(&sharp_path).unwrap();

        // Pitch black frame
        let dark_img = image::RgbImage::from_pixel(128, 128, image::Rgb([3, 3, 3]));
        dark_img.save(&dark_path).unwrap();

        let make_asset = |id: &str, p: &Path| MediaAsset {
            id: id.to_string(),
            path: p.to_string_lossy().to_string(),
            filename: id.to_string(),
            kind: MediaKind::Photo,
            width: 128,
            height: 128,
            duration_sec: 3.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: p.to_string_lossy().to_string(),
            thumb_path: p.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Square,
                ..Default::default()
            },
        };

        let mut assets = vec![
            make_asset("p01", &sharp_path),
            make_asset("p02", &dark_path),
        ];
        analyze_all_signals(&mut assets).unwrap();

        assert!(assets[0].signals.quality_score > 70.0);
        assert!(!assets[0].signals.culled);
        assert!(assets[1].signals.culled);
    }

    #[test]
    fn multi_frame_video_does_not_cull_on_single_dark_intro_and_promotes_sharpest_thumb() {
        let dir = tempdir().unwrap();
        let dark_kf = dir.path().join("v01_kf0.png");
        let sharp_kf = dir.path().join("v01_kf1.png");
        let sharp_kf2 = dir.path().join("v01_kf2.png");
        let thumb_out = dir.path().join("v01.png");

        image::RgbImage::from_pixel(128, 128, image::Rgb([2, 2, 2]))
            .save(&dark_kf)
            .unwrap();
        let mut sharp = image::RgbImage::new(128, 128);
        for y in 0..128 {
            for x in 0..128 {
                let v = if ((x / 4) + (y / 4)) % 2 == 0 { 225 } else { 35 };
                sharp.put_pixel(x, y, image::Rgb([v, v, (v as u16 * 4 / 5) as u8]));
            }
        }
        sharp.save(&sharp_kf).unwrap();
        sharp.save(&sharp_kf2).unwrap();
        // Start with the dark frame as thumb_path (the old buggy default!)
        std::fs::copy(&dark_kf, &thumb_out).unwrap();

        let mut assets = vec![MediaAsset {
            id: "v01".to_string(),
            path: dir.path().join("v01.mp4").to_string_lossy().to_string(),
            filename: "v01.mp4".to_string(),
            kind: MediaKind::Video,
            width: 1920,
            height: 1080,
            duration_sec: 12.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: String::new(),
            thumb_path: thumb_out.to_string_lossy().to_string(),
            keyframes: vec![
                crate::schema::VideoKeyframe {
                    time: 0.5,
                    thumb_path: dark_kf.to_string_lossy().to_string(),
                    caption: None,
                    sharpness: None,
                    brightness: None,
                    motion_delta: None,
                },
                crate::schema::VideoKeyframe {
                    time: 4.5,
                    thumb_path: sharp_kf.to_string_lossy().to_string(),
                    caption: None,
                    sharpness: None,
                    brightness: None,
                    motion_delta: None,
                },
                crate::schema::VideoKeyframe {
                    time: 9.0,
                    thumb_path: sharp_kf2.to_string_lossy().to_string(),
                    caption: None,
                    sharpness: None,
                    brightness: None,
                    motion_delta: None,
                },
            ],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Landscape,
                ..Default::default()
            },
        }];

        analyze_all_signals(&mut assets).unwrap();
        let v = &assets[0];
        assert!(!v.signals.culled, "1 dark intro frame out of 3 must NOT cull a sharp video");
        assert!(v.signals.quality_score > 70.0);
        assert!(v.keyframes[0].sharpness.is_some());
        assert!(v.keyframes[1].motion_delta.is_some());

        // Verify contact sheet builder stitches crisp tiled JPEG
        let cs_out = dir.path().join("sheet.jpg");
        let (sw, sh) = crate::media::build_contact_sheet_jpeg(
            &[
                (0.5, dark_kf.clone()),
                (4.5, sharp_kf.clone()),
                (9.0, sharp_kf2.clone()),
            ],
            &cs_out,
        )
        .unwrap();
        assert!(cs_out.exists());
        assert!(sw >= 600 && sh >= 300);
    }

    #[test]
    fn analyze_all_signals_memoizes_existing_assets_while_scoring_and_clustering_new_ones() {
        let dir = tempdir().unwrap();
        let existing_path = dir.path().join("existing.png");
        let new_dup_path = dir.path().join("new_dup.png");
        let new_distinct_path = dir.path().join("new_distinct.png");

        // Sharp warm checkerboard for existing asset and its newly ingested duplicate
        let mut checker = image::RgbImage::new(128, 128);
        for y in 0..128 {
            for x in 0..128 {
                let v = if ((x / 4) + (y / 4)) % 2 == 0 { 220 } else { 40 };
                checker.put_pixel(x, y, image::Rgb([v, (v as u16 * 3 / 4) as u8, 30]));
            }
        }
        checker.save(&existing_path).unwrap();
        checker.save(&new_dup_path).unwrap();

        // Distinct crisp cool horizontal bands (high luma sharpness, distinct dHash & cool color)
        let mut stripes = image::RgbImage::new(128, 128);
        for y in 0..128 {
            for x in 0..128 {
                let band = if (y / 4) % 2 == 0 {
                    image::Rgb([40, 215, 245])
                } else {
                    image::Rgb([15, 35, 85])
                };
                stripes.put_pixel(x, y, band);
            }
        }
        stripes.save(&new_distinct_path).unwrap();

        let mk_photo = |id: &str, p: &Path| MediaAsset {
            id: id.to_string(),
            path: p.to_string_lossy().to_string(),
            filename: id.to_string(),
            kind: MediaKind::Photo,
            width: 128,
            height: 128,
            duration_sec: 3.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: p.to_string_lossy().to_string(),
            thumb_path: p.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Square,
                ..Default::default()
            },
        };

        // First pass: analyze p01
        let mut assets = vec![mk_photo("p01", &existing_path)];
        analyze_all_signals(&mut assets).unwrap();
        assert!(assets[0].signals.scene_group > 0);
        assert!(assets[0].signals.visual_dhash.is_some());

        // Set a sentinel sharpness & overwrite the file with a pitch-black image:
        // memoization must skip re-opening p01's thumb from disk, keeping sentinel sharpness!
        assets[0].signals.sharpness = 77.77;
        image::RgbImage::from_pixel(128, 128, image::Rgb([1, 1, 1]))
            .save(&existing_path)
            .unwrap();

        // Ingest two new photos (one duplicate of p01's original look, one distinct)
        assets.push(mk_photo("p02", &new_dup_path));
        assets.push(mk_photo("p03", &new_distinct_path));
        analyze_all_signals(&mut assets).unwrap();

        // p01 must NOT have been re-opened or re-scored
        assert!(
            (assets[0].signals.sharpness - 77.77).abs() < 1e-6,
            "memoized asset should not be re-analyzed from disk"
        );
        assert!(!assets[0].signals.culled);

        // New assets must be freshly scored and clustered accurately via cached visual_dhash
        assert!(assets[1].signals.quality_score > 65.0);
        assert!(assets[2].signals.quality_score > 65.0);
        assert_eq!(
            assets[0].signals.scene_group, assets[1].signals.scene_group,
            "newly ingested duplicate should cluster with memoized asset via cached dHash"
        );
        assert_ne!(
            assets[0].signals.scene_group, assets[2].signals.scene_group,
            "distinct new asset should get its own scene_group"
        );
    }

    fn write_test_wav(path: &Path, duration_sec: f64, amplitude: f32) {
        let sample_rate = 16_000u32;
        let num_samples = (sample_rate as f64 * duration_sec) as usize;
        let data_bytes = (num_samples * 2) as u32;
        let mut buf = Vec::with_capacity(44 + data_bytes as usize);
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        buf.extend_from_slice(b"WAVEfmt ");
        buf.extend_from_slice(&16u32.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
        buf.extend_from_slice(&1u16.to_le_bytes()); // mono
        buf.extend_from_slice(&sample_rate.to_le_bytes());
        buf.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        buf.extend_from_slice(&2u16.to_le_bytes());
        buf.extend_from_slice(&16u16.to_le_bytes());
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&data_bytes.to_le_bytes());
        for i in 0..num_samples {
            let t = i as f32 / sample_rate as f32;
            // Pulsed 440Hz tone at 120 BPM (2 Hz envelope)
            let beat_env = if (t * 2.0).fract() < 0.25 { 1.0 } else { 0.2 };
            let s = (2.0 * std::f32::consts::PI * 440.0 * t).sin() * amplitude * beat_env;
            let pcm = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
            buf.extend_from_slice(&pcm.to_le_bytes());
        }
        std::fs::write(path, buf).unwrap();
    }

    #[test]
    fn non_finite_pcm_samples_never_poison_signals_or_json() {
        let sr = 16_000usize;
        let total_samples = sr * 2; // 2 seconds
        let mut pcm_bytes = Vec::with_capacity(total_samples * 4);
        for i in 0..total_samples {
            let s = match i % 257 {
                0 => f32::NAN,
                1 => f32::INFINITY,
                2 => f32::NEG_INFINITY,
                3 => 1e35_f32,
                4 => -1e35_f32,
                _ => {
                    let t = i as f32 / sr as f32;
                    0.5 * (2.0 * std::f32::consts::PI * 220.0 * t).sin()
                }
            };
            pcm_bytes.extend_from_slice(&s.to_le_bytes());
        }

        let mut signals = AssetSignals::default();
        analyze_pcm_f32le(&pcm_bytes, &mut signals, true);

        assert!(signals.audio_class.is_some());
        assert!(!signals.energy_curve.is_empty());
        assert!(signals.energy_curve.iter().all(|v| v.is_finite()));
        assert!(signals.bpm.is_some_and(|b| b.is_finite()));
        assert!(signals.beats.iter().all(|t| t.is_finite()));

        // Verify JSON serialization contains zero nulls in energy_curve / beats / bpm
        let json = serde_json::to_value(&signals).unwrap();
        let energy_arr = json["energy_curve"].as_array().unwrap();
        assert!(!energy_arr.is_empty());
        assert!(energy_arr.iter().all(|v| v.is_number()));
        assert!(json["bpm"].is_number());
        assert!(json["beats"].as_array().unwrap().iter().all(|v| v.is_number()));

        // All-NaN/Inf buffer degrades gracefully to silent with finite 0.0 curve
        let mut all_bad = Vec::with_capacity(sr * 4);
        for i in 0..sr {
            let s = if i % 2 == 0 { f32::NAN } else { f32::INFINITY };
            all_bad.extend_from_slice(&s.to_le_bytes());
        }
        let mut bad_signals = AssetSignals::default();
        analyze_pcm_f32le(&all_bad, &mut bad_signals, true);
        assert_eq!(bad_signals.audio_class.as_deref(), Some("silent"));
        assert!(!bad_signals.energy_curve.is_empty());
        assert!(bad_signals.energy_curve.iter().all(|&v| v == 0.0));
    }

    #[test]
    fn silent_corrupt_and_short_audio_are_classified_and_memoized() {
        let dir = tempdir().unwrap();

        // 1. Corrupt/0-byte audio file gets classified as silent with vec![0.0]
        let corrupt_audio = dir.path().join("corrupt.mp3");
        std::fs::write(&corrupt_audio, b"").unwrap();
        let mut corrupt_signals = AssetSignals::default();
        analyze_audio_signals(&corrupt_audio, &mut corrupt_signals, true).unwrap();
        assert_eq!(corrupt_signals.audio_class.as_deref(), Some("silent"));
        assert_eq!(corrupt_signals.energy_curve, vec![0.0]);

        // 2. Memoization check: point already-classified audio assets at a real audible WAV;
        //    only long music tracks with empty beats should be re-analyzed!
        let loud_wav = dir.path().join("loud.wav");
        write_test_wav(&loud_wav, 2.5, 0.7);

        let mk_audio = |id: &str, dur: f64, class: Option<&str>, sentinel: f64| MediaAsset {
            id: id.to_string(),
            path: loud_wav.to_string_lossy().to_string(),
            filename: format!("{id}.wav"),
            kind: MediaKind::Audio,
            width: 0,
            height: 0,
            duration_sec: dur,
            fps: 0.0,
            has_audio: true,
            proxy_path: loud_wav.to_string_lossy().to_string(),
            thumb_path: String::new(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                audio_class: class.map(|s| s.to_string()),
                energy_curve: vec![sentinel],
                beats: vec![],
                ..Default::default()
            },
        };

        let mut assets = vec![
            mk_audio("a_silent", 10.0, Some("silent"), 0.42),
            mk_audio("a_short_music", 0.9, Some("music"), 0.42),
            mk_audio("a_speech", 8.0, Some("speech"), 0.42),
            mk_audio("a_music_missing_beats", 2.5, Some("music"), 0.42),
        ];

        analyze_all_signals(&mut assets).unwrap();

        // Silent, short music (<=1.2s), and speech must be memoized (sentinel untouched)
        assert_eq!(assets[0].signals.audio_class.as_deref(), Some("silent"));
        assert_eq!(assets[0].signals.energy_curve, vec![0.42]);
        assert_eq!(assets[1].signals.audio_class.as_deref(), Some("music"));
        assert_eq!(assets[1].signals.energy_curve, vec![0.42]);
        assert_eq!(assets[2].signals.audio_class.as_deref(), Some("speech"));
        assert_eq!(assets[2].signals.energy_curve, vec![0.42]);

        // Long music track with empty beats must be re-analyzed to populate beats
        assert!(
            !assets[3].signals.beats.is_empty(),
            "music track >1.2s with empty beats should be analyzed for beat grid"
        );
    }

    #[test]
    fn parse_dominant_hex_rgb_guards_non_ascii_six_byte_strings() {
        assert_eq!("红色".len(), 6);
        assert_eq!(parse_dominant_hex_rgb("红色"), None);
        assert_eq!(parse_dominant_hex_rgb("#红色"), None);
        assert_eq!(parse_dominant_hex_rgb("gggggg"), None);
        assert_eq!(parse_dominant_hex_rgb("#ff0000"), Some([1.0, 0.0, 0.0]));
        let rgb = parse_dominant_hex_rgb("  #336699 ").unwrap();
        assert!((rgb[0] - 0.2).abs() < 1e-6);
        assert!((rgb[1] - 0.4).abs() < 1e-6);
        assert!((rgb[2] - 0.6).abs() < 1e-6);
    }

    #[test]
    fn burst_deduplication_culls_excess_takes_unless_visual_indexed() {
        let dir = tempdir().unwrap();
        let make_checker = |name: &str, hi: u8, lo: u8| {
            let p = dir.path().join(name);
            let mut img = image::RgbImage::new(128, 128);
            for y in 0..128 {
                for x in 0..128 {
                    let v = if ((x / 4) + (y / 4)) % 2 == 0 { hi } else { lo };
                    img.put_pixel(x, y, image::Rgb([v, v, 30]));
                }
            }
            img.save(&p).unwrap();
            p
        };

        // Four visually near-identical takes (same mean luminance ~128, decreasing edge sharpness):
        // top 2 kept, #3 culled, #4 protected via visual_indexed
        let p1 = make_checker("b1.png", 230, 26);
        let p2 = make_checker("b2.png", 210, 46);
        let p3 = make_checker("b3.png", 175, 81);
        let p4 = make_checker("b4.png", 155, 101);

        let mk = |id: &str, p: &Path, indexed: bool| MediaAsset {
            id: id.to_string(),
            path: p.to_string_lossy().to_string(),
            filename: id.to_string(),
            kind: MediaKind::Photo,
            width: 128,
            height: 128,
            duration_sec: 3.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: p.to_string_lossy().to_string(),
            thumb_path: p.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Square,
                visual_indexed: indexed,
                ..Default::default()
            },
        };

        let mut assets = vec![
            mk("b1", &p1, false),
            mk("b2", &p2, false),
            mk("b3", &p3, false),
            mk("b4", &p4, true),
        ];
        analyze_all_signals(&mut assets).unwrap();

        let grp = assets[0].signals.scene_group;
        assert!(assets.iter().all(|a| a.signals.scene_group == grp));
        assert!(!assets[0].signals.culled);
        assert!(!assets[1].signals.culled);
        assert!(assets[2].signals.culled);
        assert!(
            assets[2]
                .signals
                .cull_reason
                .as_deref()
                .unwrap_or("")
                .contains("Redundant burst duplicate")
        );
        assert!(
            !assets[3].signals.culled,
            "visual_indexed asset must be exempt from automatic burst culling"
        );
    }

    #[test]
    fn analyze_pcm_f32le_distinguishes_silent_speech_ambient_and_music() {
        let sr = 16_000usize;
        let secs = 4usize;

        // 1. Silent PCM -> "silent"
        let silent_bytes = vec![0u8; sr * secs * 4];
        let mut s_silent = AssetSignals::default();
        analyze_pcm_f32le(&silent_bytes, &mut s_silent, true);
        assert_eq!(s_silent.audio_class.as_deref(), Some("silent"));

        // 2. Steady rhythmic pulsed music -> "music" with finite BPM and beats
        let mut music_bytes = Vec::with_capacity(sr * secs * 4);
        for i in 0..(sr * secs) {
            let t = i as f32 / sr as f32;
            let env = if (t * 2.0).fract() < 0.35 { 0.8 } else { 0.25 };
            let sample = ((2.0 * std::f32::consts::PI * 220.0 * t).sin() * 0.6
                + (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 0.4)
                * env;
            music_bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let mut s_music = AssetSignals::default();
        analyze_pcm_f32le(&music_bytes, &mut s_music, true);
        assert_eq!(s_music.audio_class.as_deref(), Some("music"));
        assert!(s_music.bpm.is_some_and(|b| b.is_finite() && b > 0.0));
        assert!(!s_music.beats.is_empty());

        // 3. Spaced voice bursts (800Hz vocal formant with natural pauses) -> "speech" + speech_segments
        let mut speech_bytes = Vec::with_capacity(sr * secs * 4);
        for i in 0..(sr * secs) {
            let t = i as f32 / sr as f32;
            let in_word = (0.3..1.1).contains(&t) || (1.9..2.9).contains(&t);
            let sample = if in_word {
                (2.0 * std::f32::consts::PI * 800.0 * t).sin() * 0.6
            } else {
                0.0
            };
            speech_bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let mut s_speech = AssetSignals::default();
        analyze_pcm_f32le(&speech_bytes, &mut s_speech, false);
        assert_eq!(s_speech.audio_class.as_deref(), Some("speech"));
        assert!(
            s_speech.speech_segments.len() >= 2,
            "spaced vocal bursts must yield speech_segments, got {:?}",
            s_speech.speech_segments
        );

        // 4. Steady high-frequency bed (wind/traffic-like high ZCR) -> "ambient" with 0 speech_segments
        let mut amb_bytes = Vec::with_capacity(sr * secs * 4);
        for i in 0..(sr * secs) {
            let t = i as f32 / sr as f32;
            let sample = (2.0 * std::f32::consts::PI * 3200.0 * t).sin() * 0.45;
            amb_bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let mut s_amb = AssetSignals::default();
        analyze_pcm_f32le(&amb_bytes, &mut s_amb, false);
        assert_eq!(s_amb.audio_class.as_deref(), Some("ambient"));
        assert!(s_amb.speech_segments.is_empty());
    }
}
