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

/// Analyze visual quality, near-duplicate scene clusters, and audio beat/energy signals.
pub fn analyze_all_signals(assets: &mut [MediaAsset]) -> Result<()> {
    // 1. Parallel per-asset visual & audio signal extraction
    let features: Vec<Option<VisualFeature>> = assets
        .par_iter_mut()
        .map(|asset| match asset.kind {
            MediaKind::Photo | MediaKind::Video => {
                let visual = analyze_visual_asset(asset);
                if asset.kind == MediaKind::Video && asset.has_audio {
                    let _ = analyze_audio_signals(Path::new(&asset.path), &mut asset.signals, false);
                }
                visual
            }
            MediaKind::Audio => {
                let _ = analyze_audio_signals(Path::new(&asset.path), &mut asset.signals, true);
                None
            }
            MediaKind::Data | MediaKind::Scene3d => None,
        })
        .collect();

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

    for (i, fi_opt) in features.iter().enumerate() {
        let Some(fi) = fi_opt else { continue };
        for (j, fj_opt) in features.iter().enumerate().skip(i + 1) {
            // Only cluster reasonably close sequential shots or very close visual matches
            let Some(fj) = fj_opt else { continue };
            let hamming = (fi.dhash ^ fj.dhash).count_ones();
            let color_dist = ((fi.rgb_mean[0] - fj.rgb_mean[0]).powi(2)
                + (fi.rgb_mean[1] - fj.rgb_mean[1]).powi(2)
                + (fi.rgb_mean[2] - fj.rgb_mean[2]).powi(2))
            .sqrt();
            let close_seq = j.saturating_sub(i) <= 4;
            if hamming <= 10 || (close_seq && hamming <= 16 && color_dist < 0.14) {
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

    // 3. Within very large burst clusters (>3), mark lowest-scoring redundant duplicates as culled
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
            // Keep top 2 (winner + close-call runner-up!), soft-cull extras beyond top 2
            for &drop_idx in &indices[2..] {
                assets[drop_idx].signals.culled = true;
                assets[drop_idx].signals.cull_reason =
                    Some("Redundant burst duplicate (sharper take kept)".to_string());
            }
        }
    }

    Ok(())
}

fn analyze_visual_asset(asset: &mut MediaAsset) -> Option<VisualFeature> {
    let img_path = if !asset.thumb_path.is_empty() && Path::new(&asset.thumb_path).exists() {
        &asset.thumb_path
    } else {
        &asset.proxy_path
    };
    let img = image::open(img_path).ok()?;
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
    // Map lap_rms (~0.01 blurry .. ~0.16 very sharp) to 0..100
    let sharpness = ((lap_rms / 0.14) * 100.0).clamp(0.0, 100.0);

    // Exposure balance penalty (sweet spot 0.18..0.82)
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

    let r_avg = r_sum / count;
    let g_avg = g_sum / count;
    let b_avg = b_sum / count;
    let dominant_hex = format!(
        "#{:02x}{:02x}{:02x}",
        (r_avg * 255.0).round() as u8,
        (g_avg * 255.0).round() as u8,
        (b_avg * 255.0).round() as u8
    );

    asset.signals.sharpness = round2(sharpness);
    asset.signals.brightness = round3(mean_luma);
    asset.signals.contrast = round3(std_luma);
    asset.signals.saturation = round3(mean_sat);
    asset.signals.quality_score = round2(quality);
    asset.signals.dominant_hex = dominant_hex;

    if sharpness < 6.5 || (sharpness < 11.0 && std_luma > 0.14) {
        asset.signals.culled = true;
        asset.signals.cull_reason = Some(format!("Severe blur (sharpness {:.0})", sharpness));
    } else if mean_luma < 0.05 {
        asset.signals.culled = true;
        asset.signals.cull_reason = Some("Underexposed / pocket dark frame".to_string());
    } else if mean_luma > 0.95 && std_luma < 0.04 {
        asset.signals.culled = true;
        asset.signals.cull_reason = Some("Overexposed / blank frame".to_string());
    }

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

    Some(VisualFeature {
        dhash,
        rgb_mean: [r_avg, g_avg, b_avg],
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
        return Ok(());
    }

    let samples: Vec<f32> = out
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect();

    let sr = 16_000usize;
    let hop = 640usize; // 40ms frame -> 25 frames/sec
    let frame_rate = sr as f64 / hop as f64;
    let mut env: Vec<f64> = samples
        .chunks(hop)
        .map(|ch| {
            let sq = ch.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>();
            (sq / ch.len().max(1) as f64).sqrt()
        })
        .collect();

    let max_env = env.iter().copied().fold(1e-6_f64, f64::max);
    for v in &mut env {
        *v /= max_env;
    }

    // 1. Per-second energy curve (rounded)
    let frames_per_sec = frame_rate.round() as usize;
    signals.energy_curve = env
        .chunks(frames_per_sec.max(1))
        .map(|chunk| round3(chunk.iter().sum::<f64>() / chunk.len().max(1) as f64))
        .collect();

    // 2. Adaptive VAD speech / active audio intervals with 0.36s hangover (prevents chopping mid-word!)
    let mean_env = env.iter().sum::<f64>() / env.len().max(1) as f64;
    let active_thresh = (mean_env * 0.72).clamp(0.05, 0.12);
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
                        segs.push(TimeRange {
                            start: round2(seg_start),
                            end: round2(seg_end),
                        });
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
            segs.push(TimeRange {
                start: round2(seg_start),
                end: round2(end),
            });
        }
    }
    signals.speech_segments = segs;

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
            if sum > best_corr {
                best_corr = sum;
                best_lag = lag;
            }
        }
        let bpm = (60.0 * frame_rate / best_lag.max(1) as f64).clamp(70.0, 160.0);
        signals.bpm = Some(round2(bpm));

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
                beats.push(round2(i as f64 / frame_rate));
                last_beat = i;
            }
        }

        // If track is very ambient/smooth with sparse peaks, synthesize steady phase-aligned beat grid
        let dur_sec = env.len() as f64 / frame_rate;
        if (beats.len() as f64) < dur_sec * 0.4 {
            let period = 60.0 / bpm;
            let phase = beats.first().copied().unwrap_or(0.0) % period;
            let mut grid = Vec::new();
            let mut t = phase;
            while t < dur_sec {
                grid.push(round2(t));
                t += period;
            }
            beats = grid;
        }
        signals.beats = beats;
    }

    Ok(())
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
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
}
