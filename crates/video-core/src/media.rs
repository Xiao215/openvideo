use crate::graphics::find_system_font_for;
use crate::schema::{AssetSignals, MediaAsset, MediaKind, Orientation, Project, VideoKeyframe};
use crate::signals::analyze_all_signals;
use anyhow::{anyhow, Context, Result};
use rayon::prelude::*;
use serde::Deserialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use walkdir::WalkDir;

#[derive(Debug, Clone)]
pub struct IndexOptions {
    pub min_filename: Option<String>,
    pub max_files: Option<usize>,
    pub include_audio: bool,
}

impl Default for IndexOptions {
    fn default() -> Self {
        Self {
            min_filename: None,
            max_files: None,
            include_audio: true,
        }
    }
}

pub fn classify_extension(path: &Path) -> Option<MediaKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "heic" | "heif" | "jpg" | "jpeg" | "png" | "webp" => Some(MediaKind::Photo),
        "mp4" | "mov" | "m4v" | "mkv" | "webm" => Some(MediaKind::Video),
        "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg" => Some(MediaKind::Audio),
        "csv" | "json" | "md" | "txt" => Some(MediaKind::Data),
        _ => None,
    }
}

pub fn discover_media_files(root: &Path, opts: &IndexOptions) -> Vec<(PathBuf, MediaKind)> {
    let mut items: Vec<(PathBuf, MediaKind)> = WalkDir::new(root)
        .follow_links(true)
        .max_depth(2)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter(|e| {
            // Skip hidden files and .vproj directories relative to `root`
            // (so indexing `./media` or a folder under `/tmp/.tmp*` never drops all files).
            let rel = e.path().strip_prefix(root).unwrap_or_else(|_| e.path());
            !rel.components()
                .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        })
        .filter_map(|e| {
            let p = e.into_path();
            let kind = classify_extension(&p)?;
            if kind == MediaKind::Audio && !opts.include_audio {
                return None;
            }
            if let Some(min_name) = &opts.min_filename {
                if kind != MediaKind::Audio && kind != MediaKind::Data {
                    let fname = p.file_name()?.to_string_lossy();
                    if fname.as_ref() < min_name.as_str() {
                        return None;
                    }
                }
            }
            Some((p, kind))
        })
        .collect();

    items.sort_by(|a, b| a.0.file_name().cmp(&b.0.file_name()));

    if let Some(max) = opts.max_files {
        let mut visual_count = 0usize;
        items.retain(|(_, kind)| {
            if *kind == MediaKind::Audio || *kind == MediaKind::Data {
                true
            } else if visual_count < max {
                visual_count += 1;
                true
            } else {
                false
            }
        });
    }
    items
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    streams: Option<Vec<FfprobeStream>>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Default, Deserialize)]
struct FfprobeDisposition {
    #[serde(default)]
    attached_pic: i32,
}

#[derive(Debug, Default, Deserialize)]
struct FfprobeStreamTags {
    #[serde(default, alias = "ROTATE")]
    rotate: Option<serde_json::Value>,
}

#[derive(Debug, Default, Deserialize)]
struct FfprobeSideData {
    #[serde(default)]
    rotation: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    r_frame_rate: Option<String>,
    duration: Option<String>,
    disposition: Option<FfprobeDisposition>,
    tags: Option<FfprobeStreamTags>,
    side_data_list: Option<Vec<FfprobeSideData>>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
    tags: Option<serde_json::Value>,
}

fn parse_rotation_deg(val: &serde_json::Value) -> Option<i32> {
    if let Some(i) = val.as_i64() {
        i32::try_from(i).ok()
    } else if let Some(f) = val.as_f64() {
        if f.is_finite() {
            Some(f.round() as i32)
        } else {
            None
        }
    } else if let Some(s) = val.as_str() {
        s.trim()
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite())
            .map(|f| f.round() as i32)
    } else {
        None
    }
}

fn stream_rotation_deg(stream: &FfprobeStream) -> i32 {
    let side_rot = stream.side_data_list.as_deref().and_then(|list| {
        list.iter()
            .filter_map(|sd| sd.rotation.as_ref().and_then(parse_rotation_deg))
            .find(|&r| r != 0)
    });
    if let Some(rot) = side_rot {
        return rot;
    }
    stream
        .tags
        .as_ref()
        .and_then(|t| t.rotate.as_ref())
        .and_then(parse_rotation_deg)
        .unwrap_or(0)
}

fn parse_fps(rate: Option<&str>) -> f64 {
    let Some(r) = rate else { return 30.0 };
    if let Some((num, den)) = r.split_once('/') {
        let n: f64 = num.parse().unwrap_or(30.0);
        let d: f64 = den.parse().unwrap_or(1.0);
        if n.is_finite() && d.is_finite() && d > 0.0 && n > 0.0 {
            let ratio = n / d;
            if ratio.is_finite() {
                return ratio.clamp(1.0, 240.0);
            }
        }
        return 30.0;
    }
    match r.parse::<f64>() {
        Ok(v) if v.is_finite() && v > 0.0 => v.clamp(1.0, 240.0),
        _ => 30.0,
    }
}

pub struct MediaProbeInfo {
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub fps: f64,
    pub has_audio: bool,
    pub captured_at: Option<String>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
}

fn parse_ffprobe_output(parsed: FfprobeOutput) -> MediaProbeInfo {
    let mut width = 0u32;
    let mut height = 0u32;
    let mut fps = 30.0;
    let mut has_audio = false;
    let mut stream_dur = 0.0f64;
    let mut video_codec: Option<String> = None;
    let mut audio_codec: Option<String> = None;

    if let Some(streams) = parsed.streams {
        for s in streams {
            // Skip embedded cover art (MP3/M4A/MP4 attached_pic) so it never hijacks video dimensions or fps.
            if s.disposition.as_ref().is_some_and(|d| d.attached_pic == 1) {
                continue;
            }
            match s.codec_type.as_deref() {
                Some("video") if width == 0 => {
                    let mut w = s.width.unwrap_or(0);
                    let mut h = s.height.unwrap_or(0);
                    let rot = stream_rotation_deg(&s);
                    if (rot.unsigned_abs() % 180) == 90 {
                        std::mem::swap(&mut w, &mut h);
                    }
                    width = w;
                    height = h;
                    fps = parse_fps(s.r_frame_rate.as_deref());
                    video_codec = s.codec_name.clone();
                    if let Some(d) = s
                        .duration
                        .and_then(|v| v.parse::<f64>().ok())
                        .filter(|v| v.is_finite() && *v >= 0.0)
                    {
                        stream_dur = stream_dur.max(d);
                    }
                }
                Some("audio") => {
                    has_audio = true;
                    if audio_codec.is_none() {
                        audio_codec = s.codec_name.clone();
                    }
                    if let Some(d) = s
                        .duration
                        .and_then(|v| v.parse::<f64>().ok())
                        .filter(|v| v.is_finite() && *v >= 0.0)
                    {
                        stream_dur = stream_dur.max(d);
                    }
                }
                _ => {}
            }
        }
    }

    let format_dur = parsed
        .format
        .as_ref()
        .and_then(|f| f.duration.as_ref())
        .and_then(|d| d.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0);
    let duration = format_dur.max(stream_dur);

    let captured_at = parsed
        .format
        .as_ref()
        .and_then(|f| f.tags.as_ref())
        .and_then(|t| {
            t.get("creation_time")
                .or_else(|| t.get("date"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        });

    MediaProbeInfo {
        width,
        height,
        duration_sec: duration,
        fps,
        has_audio,
        captured_at,
        video_codec,
        audio_codec,
    }
}

pub fn probe_media_detailed(path: &Path) -> Result<MediaProbeInfo> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .context("Failed to execute ffprobe")?;

    if !out.status.success() {
        return Err(anyhow!("ffprobe failed for {}", path.display()));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&out.stdout)?;
    Ok(parse_ffprobe_output(parsed))
}

pub fn probe_media(path: &Path) -> Result<(u32, u32, f64, f64, bool, Option<String>)> {
    let info = probe_media_detailed(path)?;
    Ok((
        info.width,
        info.height,
        info.duration_sec,
        info.fps,
        info.has_audio,
        info.captured_at,
    ))
}

static TMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

fn is_non_empty_file(path: &Path) -> bool {
    path.metadata().map(|m| m.len() > 0).unwrap_or(false)
}

fn unique_sibling_tmp_path(target: &Path, tag: &str) -> PathBuf {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let stem = target
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let pid = std::process::id();
    let seq = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    match target.extension().and_then(|e| e.to_str()) {
        Some(ext) if !ext.is_empty() => parent.join(format!("{stem}.{pid}.{seq}.{tag}.{ext}")),
        _ => parent.join(format!("{stem}.{pid}.{seq}.{tag}")),
    }
}

/// Convert a photo (including macOS HEIC/HEIF) to an upright-baked JPEG proxy + 360px thumbnail.
pub fn generate_photo_proxies(
    src: &Path,
    proxy_path: &Path,
    thumb_path: &Path,
) -> Result<(u32, u32)> {
    if !is_non_empty_file(proxy_path) {
        if let Some(parent) = proxy_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let tmp_proxy = unique_sibling_tmp_path(proxy_path, "tmp");

        let used_sips = if cfg!(target_os = "macos") && (ext == "heic" || ext == "heif") {
            let raw_tmp = unique_sibling_tmp_path(proxy_path, "raw");
            let status = Command::new("sips")
                .args(["-s", "format", "jpeg", "-s", "formatOptions", "90", "-Z", "1920"])
                .arg(src)
                .args(["--out"])
                .arg(&raw_tmp)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            let sips_ok = matches!(status, Ok(s) if s.success()) && is_non_empty_file(&raw_tmp);
            let baked = if sips_ok {
                // Bake EXIF orientation directly into pixel data so Rust image/FFmpeg/Canvas all agree!
                let rot_ok = Command::new("ffmpeg")
                    .args(["-y", "-loglevel", "error", "-i"])
                    .arg(&raw_tmp)
                    .args(["-frames:v", "1", "-q:v", "2"])
                    .arg(&tmp_proxy)
                    .status();
                matches!(rot_ok, Ok(s) if s.success()) && is_non_empty_file(&tmp_proxy)
            } else {
                false
            };
            // Always clean up raw_tmp even if sips or ffmpeg failed.
            let _ = fs::remove_file(&raw_tmp);
            if !baked {
                let _ = fs::remove_file(&tmp_proxy);
            }
            baked
        } else {
            false
        };

        if !used_sips {
            let status = Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-i"])
                .arg(src)
                .args([
                    "-vf",
                    "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease",
                    "-frames:v",
                    "1",
                    "-q:v",
                    "3",
                ])
                .arg(&tmp_proxy)
                .status();
            let ok = match status {
                Ok(s) if s.success() && is_non_empty_file(&tmp_proxy) => true,
                Ok(_) => false,
                Err(err) => {
                    let _ = fs::remove_file(&tmp_proxy);
                    return Err(err).context("Failed to run ffmpeg for photo proxy");
                }
            };
            if !ok {
                let _ = fs::remove_file(&tmp_proxy);
                return Err(anyhow!("Photo proxy generation failed for {}", src.display()));
            }
        }

        if let Err(err) = fs::rename(&tmp_proxy, proxy_path) {
            let _ = fs::remove_file(&tmp_proxy);
            return Err(err).with_context(|| {
                format!(
                    "Failed to finalize photo proxy {} -> {}",
                    tmp_proxy.display(),
                    proxy_path.display()
                )
            });
        }
    }

    if !is_non_empty_file(thumb_path) {
        if let Some(parent) = thumb_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let img = image::open(proxy_path)
            .with_context(|| format!("Opening proxy {}", proxy_path.display()))?;
        let thumb = img.thumbnail(360, 360);
        let tmp_thumb = unique_sibling_tmp_path(thumb_path, "tmp");
        if let Err(err) = thumb.save(&tmp_thumb) {
            let _ = fs::remove_file(&tmp_thumb);
            return Err(err.into());
        }
        if !is_non_empty_file(&tmp_thumb) {
            let _ = fs::remove_file(&tmp_thumb);
            return Err(anyhow!(
                "Photo thumbnail generation produced empty file for {}",
                src.display()
            ));
        }
        if let Err(err) = fs::rename(&tmp_thumb, thumb_path) {
            let _ = fs::remove_file(&tmp_thumb);
            return Err(err.into());
        }
    }

    let dims = image::image_dimensions(proxy_path)?;
    Ok(dims)
}

/// Fast decimated scene-cut detector: runs on 2fps @ 320px (~30x faster than full-res 60fps).
/// Returns timestamps offset +0.25s past each detected visual boundary so we land on crisp post-cut frames.
fn detect_scene_cuts_fast(src: &Path, duration_sec: f64, max_cuts: usize) -> Vec<f64> {
    if duration_sec < 4.0 || max_cuts == 0 {
        return Vec::new();
    }
    let scan_cap = duration_sec.min(600.0);
    let out = Command::new("ffmpeg")
        .args(["-v", "info", "-t", &format!("{scan_cap:.2}"), "-i"])
        .arg(src)
        .args([
            "-vf",
            "fps=2,scale=320:-2,select='gt(scene,0.28)',showinfo",
            "-f",
            "null",
            "-",
        ])
        .output();
    let Ok(output) = out else {
        return Vec::new();
    };
    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut cuts: Vec<f64> = Vec::new();
    for line in stderr.lines() {
        if let Some(pos) = line.find("pts_time:") {
            let tail = &line[pos + 9..];
            let token = tail
                .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
                .next()
                .unwrap_or("");
            if let Ok(t) = token.parse::<f64>() {
                if t.is_finite() && t > 0.3 && t < duration_sec - 0.3 {
                    let landed = (t + 0.25).min((duration_sec - 0.2).max(0.0));
                    if cuts.last().map(|&prev| landed - prev >= 1.2).unwrap_or(true) {
                        cuts.push((landed * 10.0).round() / 10.0);
                    }
                }
            }
        }
    }
    if cuts.len() > max_cuts {
        // Subsample evenly across detected cuts to preserve full-video coverage
        let step = cuts.len() as f64 / max_cuts as f64;
        cuts = (0..max_cuts)
            .map(|i| cuts[((i as f64 * step).floor() as usize).min(cuts.len() - 1)])
            .collect();
    }
    cuts
}

/// Merge detected scene cuts with evenly spaced temporal anchors into 4..9 representative timestamps.
fn pick_keyframe_timestamps(src: &Path, duration_sec: f64) -> Vec<f64> {
    let target_count: usize = if duration_sec >= 40.0 {
        9
    } else if duration_sec >= 12.0 {
        6
    } else {
        4
    };
    let safe_max = (duration_sec - 0.2).max(0.0);
    let min_gap = (duration_sec / (target_count as f64 * 1.4)).clamp(0.8, 3.0);

    let mut chosen: Vec<f64> = Vec::new();
    // Always include an early anchor near the start so the opening frame is observed
    let start_t = (duration_sec * 0.06).clamp(0.15, 1.2).min(safe_max);
    chosen.push((start_t * 10.0).round() / 10.0);

    // Add real detected scene cuts first (up to target_count - 2 so we still cover opening + tail)
    let cuts = detect_scene_cuts_fast(src, duration_sec, target_count.saturating_sub(2));
    for c in cuts {
        if chosen.len() >= target_count {
            break;
        }
        if chosen.iter().all(|&ex| (ex - c).abs() >= min_gap) {
            chosen.push(c);
        }
    }

    // Fill remaining slots with evenly spaced anchors across the full clip duration
    for i in 0..target_count {
        if chosen.len() >= target_count {
            break;
        }
        let frac = if target_count <= 1 {
            0.2
        } else {
            0.08 + (0.84 * i as f64) / (target_count - 1) as f64
        };
        let t = ((duration_sec * frac).clamp(0.0, safe_max) * 10.0).round() / 10.0;
        if chosen.iter().all(|&ex| (ex - t).abs() >= min_gap * 0.7) {
            chosen.push(t);
        }
    }

    chosen.sort_by(|a, b| a.total_cmp(b));
    chosen.truncate(target_count);
    chosen
}

fn is_browser_playable_mp4(
    src: &Path,
    width: u32,
    height: u32,
    video_codec: Option<&str>,
    has_audio: bool,
    audio_codec: Option<&str>,
) -> bool {
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_mp4 = matches!(ext.as_str(), "mp4" | "m4v");
    let is_h264 = matches!(
        video_codec.map(|c| c.to_ascii_lowercase()).as_deref(),
        Some("h264") | Some("avc1")
    );
    let audio_ok = !has_audio
        || matches!(
            audio_codec.map(|c| c.to_ascii_lowercase()).as_deref(),
            Some("aac") | Some("mp3")
        );
    is_mp4 && is_h264 && audio_ok && width <= 1920 && height <= 1920
}

fn build_video_proxy_ffmpeg_args() -> &'static [&'static str] {
    &[
        "-vf",
        "scale='min(1280,iw)':-2",
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-preset",
        "ultrafast",
        "-crf",
        "26",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
    ]
}

/// Generate scene-aware multi-keyframe thumbnails (4–9 timed moments) and lightweight scrub proxy for a video clip.
/// Returns `(keyframes, effective_proxy_path)` — skips redundant transcoding when source is already browser-playable H.264/AAC MP4 <= 1080p.
#[allow(clippy::too_many_arguments)]
pub fn generate_video_proxies_smart(
    src: &Path,
    proxy_path: &Path,
    thumb_path: &Path,
    duration_sec: f64,
    width: u32,
    height: u32,
    video_codec: Option<&str>,
    has_audio: bool,
    audio_codec: Option<&str>,
) -> Result<(Vec<VideoKeyframe>, PathBuf)> {
    let thumb_dir = thumb_path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(thumb_dir)?;
    let stem = thumb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("vid");
    let timestamps = pick_keyframe_timestamps(src, duration_sec);
    let mut keyframes = Vec::new();

    for (idx, t) in timestamps.iter().enumerate() {
        let kf_path = thumb_dir.join(format!("{stem}_kf{idx}.jpg"));
        if !is_non_empty_file(&kf_path) {
            let tmp_kf = unique_sibling_tmp_path(&kf_path, "tmp");
            let status = Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-ss", &format!("{t:.2}"), "-i"])
                .arg(src)
                .args(["-vf", "scale='min(480,iw)':-2", "-frames:v", "1", "-q:v", "3"])
                .arg(&tmp_kf)
                .status();
            if matches!(status, Ok(s) if s.success()) && is_non_empty_file(&tmp_kf) {
                if fs::rename(&tmp_kf, &kf_path).is_err() {
                    let _ = fs::remove_file(&tmp_kf);
                }
            } else {
                let _ = fs::remove_file(&tmp_kf);
            }
        }
        if is_non_empty_file(&kf_path) {
            keyframes.push(VideoKeyframe {
                time: (t * 10.0).round() / 10.0,
                thumb_path: kf_path.to_string_lossy().to_string(),
                caption: None,
                sharpness: None,
                brightness: None,
                motion_delta: None,
            });
        }
    }

    if !is_non_empty_file(thumb_path) {
        let tmp_thumb = unique_sibling_tmp_path(thumb_path, "tmp");
        if let Some(first) = keyframes.first() {
            if fs::copy(&first.thumb_path, &tmp_thumb).is_ok() && is_non_empty_file(&tmp_thumb) {
                if fs::rename(&tmp_thumb, thumb_path).is_err() {
                    let _ = fs::remove_file(&tmp_thumb);
                }
            } else {
                let _ = fs::remove_file(&tmp_thumb);
            }
        } else {
            let status = Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-i"])
                .arg(src)
                .args(["-vf", "scale='min(480,iw)':-2", "-frames:v", "1", "-q:v", "3"])
                .arg(&tmp_thumb)
                .status();
            if matches!(status, Ok(s) if s.success()) && is_non_empty_file(&tmp_thumb) {
                if fs::rename(&tmp_thumb, thumb_path).is_err() {
                    let _ = fs::remove_file(&tmp_thumb);
                }
            } else {
                let _ = fs::remove_file(&tmp_thumb);
            }
        }
    }

    if is_browser_playable_mp4(src, width, height, video_codec, has_audio, audio_codec) {
        return Ok((keyframes, src.to_path_buf()));
    }

    if !is_non_empty_file(proxy_path) {
        if let Some(parent) = proxy_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let tmp_proxy = unique_sibling_tmp_path(proxy_path, "tmp");
        let status = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-i"])
            .arg(src)
            .args(build_video_proxy_ffmpeg_args())
            .arg(&tmp_proxy)
            .status();
        let ok = match status {
            Ok(s) if s.success() && is_non_empty_file(&tmp_proxy) => true,
            Ok(_) => false,
            Err(err) => {
                let _ = fs::remove_file(&tmp_proxy);
                return Err(err).context("Failed to build video proxy");
            }
        };
        if !ok {
            let _ = fs::remove_file(&tmp_proxy);
            return Err(anyhow!("Video proxy build failed for {}", src.display()));
        }
        if let Err(err) = fs::rename(&tmp_proxy, proxy_path) {
            let _ = fs::remove_file(&tmp_proxy);
            return Err(err).with_context(|| {
                format!(
                    "Failed to finalize video proxy {} -> {}",
                    tmp_proxy.display(),
                    proxy_path.display()
                )
            });
        }
    }
    Ok((keyframes, proxy_path.to_path_buf()))
}

pub fn generate_video_proxies(
    src: &Path,
    proxy_path: &Path,
    thumb_path: &Path,
    duration_sec: f64,
) -> Result<Vec<VideoKeyframe>> {
    let (kfs, _) = generate_video_proxies_smart(
        src,
        proxy_path,
        thumb_path,
        duration_sec,
        0,
        0,
        None,
        true,
        None,
    )?;
    Ok(kfs)
}

fn format_timestamp_badge(sec: f64) -> String {
    let s = sec.max(0.0);
    let mins = (s / 60.0).floor() as u32;
    let rem = s - (mins as f64) * 60.0;
    format!("{mins}:{rem:04.1}")
}

fn draw_badge_text(
    canvas: &mut image::RgbImage,
    font: Option<&fontdue::Font>,
    text: &str,
    x0: u32,
    y0: u32,
) {
    let (cw, ch) = canvas.dimensions();
    let pad_x = 8u32;
    let pad_y = 4u32;
    let font_px = 18.0f32;

    if let Some(f) = font {
        let mut glyphs = Vec::new();
        let mut total_w = 0u32;
        let mut max_h = 14u32;
        for ch_c in text.chars() {
            let (metrics, bitmap) = f.rasterize(ch_c, font_px);
            total_w += (metrics.advance_width.ceil() as u32).max(1);
            max_h = max_h.max(metrics.height as u32);
            glyphs.push((metrics, bitmap));
        }
        let pill_w = (total_w + pad_x * 2).min(cw.saturating_sub(x0));
        let pill_h = (max_h + pad_y * 2 + 2).min(ch.saturating_sub(y0));
        for py in y0..(y0 + pill_h).min(ch) {
            for px in x0..(x0 + pill_w).min(cw) {
                let p = canvas.get_pixel_mut(px, py);
                p[0] = (p[0] as f32 * 0.22) as u8;
                p[1] = (p[1] as f32 * 0.22) as u8;
                p[2] = (p[2] as f32 * 0.26) as u8;
            }
        }
        let baseline = y0 + pad_y + max_h;
        let mut pen_x = (x0 + pad_x) as i32;
        for (metrics, bitmap) in glyphs {
            let gx = pen_x + metrics.xmin;
            let gy = baseline as i32 - metrics.height as i32 - metrics.ymin;
            for row in 0..metrics.height {
                for col in 0..metrics.width {
                    let alpha = bitmap[row * metrics.width + col] as f32 / 255.0;
                    if alpha <= 0.02 {
                        continue;
                    }
                    let tx = gx + col as i32;
                    let ty = gy + row as i32;
                    if tx >= 0 && ty >= 0 && (tx as u32) < cw && (ty as u32) < ch {
                        let p = canvas.get_pixel_mut(tx as u32, ty as u32);
                        p[0] = ((1.0 - alpha) * p[0] as f32 + alpha * 255.0) as u8;
                        p[1] = ((1.0 - alpha) * p[1] as f32 + alpha * 245.0) as u8;
                        p[2] = ((1.0 - alpha) * p[2] as f32 + alpha * 180.0) as u8;
                    }
                }
            }
            pen_x += metrics.advance_width.round() as i32;
        }
    }
}

/// Stitch 1..9 timestamped frames into one crisp ~1280px-wide contact-sheet JPEG with burned-in timestamp badges.
pub fn build_contact_sheet_jpeg(
    frames: &[(f64, PathBuf)],
    out_path: &Path,
) -> Result<(u32, u32)> {
    if frames.is_empty() {
        return Err(anyhow!("No frames provided for contact sheet"));
    }
    let count = frames.len().min(9);
    let cols: u32 = if count <= 1 {
        1
    } else if count <= 4 {
        2
    } else {
        3
    };
    let rows: u32 = (count as u32).div_ceil(cols);
    let gap: u32 = 4;
    let tile_w: u32 = if cols == 1 {
        640
    } else if cols == 2 {
        620
    } else {
        420
    };
    let tile_h: u32 = (tile_w * 9) / 16;
    let total_w = cols * tile_w + (cols + 1) * gap;
    let total_h = rows * tile_h + (rows + 1) * gap;

    let mut sheet = image::RgbImage::from_pixel(total_w, total_h, image::Rgb([12, 13, 18]));
    let font = find_system_font_for(false)
        .and_then(|p| fs::read(p).ok())
        .and_then(|bytes| fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).ok());

    for (idx, (time_sec, path)) in frames.iter().take(count).enumerate() {
        let col = (idx as u32) % cols;
        let row = (idx as u32) / cols;
        let ox = gap + col * (tile_w + gap);
        let oy = gap + row * (tile_h + gap);

        if let Ok(img) = image::open(path) {
            let resized = img.resize(tile_w, tile_h, image::imageops::FilterType::Triangle).to_rgb8();
            let (rw, rh) = resized.dimensions();
            let dx = ox + (tile_w.saturating_sub(rw)) / 2;
            let dy = oy + (tile_h.saturating_sub(rh)) / 2;
            for y in 0..rh {
                for x in 0..rw {
                    sheet.put_pixel(dx + x, dy + y, *resized.get_pixel(x, y));
                }
            }
        }
        let badge = format!("#{} {}", idx + 1, format_timestamp_badge(*time_sec));
        draw_badge_text(&mut sheet, font.as_ref(), &badge, ox + 6, oy + 6);
    }

    if let Some(parent) = out_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    sheet.save(out_path)?;
    Ok((total_w, total_h))
}

/// Source Monitor helper: extract `count` frames (2..9) from `src` across `[start_sec..end_sec]`
/// and stitch them into a single labeled contact-sheet JPEG. Returns `(timestamps, width, height)`.
pub fn extract_video_contact_sheet(
    src: &Path,
    start_sec: f64,
    end_sec: f64,
    count: usize,
    out_path: &Path,
) -> Result<(Vec<f64>, u32, u32)> {
    let info = probe_media_detailed(src)?;
    let dur = if info.duration_sec.is_finite() {
        info.duration_sec.max(0.5)
    } else {
        0.5
    };
    let clean_start = if start_sec.is_finite() { start_sec } else { 0.0 };
    let s = clean_start.clamp(0.0, (dur - 0.1).max(0.0));
    let e = if end_sec.is_finite() && end_sec > s + 0.1 {
        end_sec.min(dur)
    } else {
        dur
    };
    let n = count.clamp(1, 9);
    let stem = out_path
        .file_stem()
        .and_then(|v| v.to_str())
        .unwrap_or("cs");
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dir = out_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .join(format!("_cs_tmp_{stem}_{}_{nanos}", std::process::id()));
    fs::create_dir_all(&tmp_dir)?;

    let mut timestamps = Vec::with_capacity(n);
    let mut pairs: Vec<(f64, PathBuf)> = Vec::with_capacity(n);
    for i in 0..n {
        let frac = if n == 1 {
            0.5
        } else {
            (i as f64) / ((n - 1) as f64)
        };
        let t = (s + (e - s) * frac).clamp(0.0, (dur - 0.15).max(0.0));
        let t_round = (t * 100.0).round() / 100.0;
        let frame_path = tmp_dir.join(format!("f_{i}.jpg"));
        let _ = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-ss", &format!("{t_round:.2}"), "-i"])
            .arg(src)
            .args(["-vf", "scale='min(480,iw)':-2", "-frames:v", "1", "-q:v", "3"])
            .arg(&frame_path)
            .status();
        if frame_path.exists() {
            timestamps.push(t_round);
            pairs.push((t_round, frame_path));
        }
    }

    let res = if pairs.is_empty() {
        Err(anyhow!("Failed to extract frames from {}", src.display()))
    } else {
        build_contact_sheet_jpeg(&pairs, out_path).map(|(w, h)| (timestamps, w, h))
    };
    let _ = fs::remove_dir_all(&tmp_dir);
    res
}

pub(crate) fn validate_audio_fetch_url(url: &str) -> Result<&str> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("Audio URL must not be empty"));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(anyhow!(
            "Audio URL must not contain whitespace or control characters"
        ));
    }
    let scheme_end = trimmed.find("://").ok_or_else(|| {
        anyhow!("Unsupported audio URL scheme (only http:// and https:// are allowed)")
    })?;
    let scheme = &trimmed[..scheme_end];
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return Err(anyhow!(
            "Unsupported audio URL scheme (only http:// and https:// are allowed)"
        ));
    }
    let after_scheme = &trimmed[scheme_end + 3..];
    let authority = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = if let Some(rest) = host_port.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host.is_empty() || host.starts_with('.') {
        return Err(anyhow!("Audio URL must include a valid host"));
    }
    Ok(trimmed)
}

/// Download an audio track from a URL (e.g. YouTube) using locally installed yt-dlp.
pub fn fetch_audio_from_url(url: &str, out_dir: &Path) -> Result<PathBuf> {
    let safe_url = validate_audio_fetch_url(url)?;
    fs::create_dir_all(out_dir)?;
    let out_template = out_dir.join("%(title).60s.%(ext)s");
    let output = Command::new("yt-dlp")
        .args([
            "--no-playlist",
            "-x",
            "--audio-format",
            "mp3",
            "--audio-quality",
            "2",
            "--restrict-filenames",
            "--print",
            "after_move:filepath",
            "-o",
        ])
        .arg(&out_template)
        .arg("--")
        .arg(safe_url)
        .output()
        .context("Failed to execute yt-dlp (ensure yt-dlp is installed)")?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!("yt-dlp failed: {}", stderr.trim()));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let file_line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .ok_or_else(|| anyhow!("yt-dlp did not report downloaded filepath"))?;
    Ok(PathBuf::from(file_line.trim()))
}

/// Allocate unique asset IDs (`v01`, `p01`, `a01`, `d01`) that never collide with existing project assets.
pub fn next_unique_asset_id(existing: &[MediaAsset], prefix: &str) -> String {
    let taken: HashSet<&str> = existing.iter().map(|a| a.id.as_str()).collect();
    let mut n = 1usize;
    loop {
        let cand = format!("{prefix}{n:02}");
        if !taken.contains(cand.as_str()) {
            return cand;
        }
        n += 1;
    }
}

/// Unified single-source-of-truth ingestion for uploads, drag-drops, and web imports:
/// assigns unique IDs BEFORE generating proxies/thumbs (zero file collisions) and runs
/// cross-asset signal & scene-group analysis across the full project.
pub fn ingest_media_batch(
    proj: &mut Project,
    items: &[(PathBuf, MediaKind, Option<String>)],
) -> Result<Vec<MediaAsset>> {
    let project_dir = PathBuf::from(&proj.project_dir);
    let mut existing_ids: HashSet<String> = proj.assets.iter().map(|a| a.id.clone()).collect();
    let mut assigned: Vec<(String, PathBuf, MediaKind, Option<String>)> =
        Vec::with_capacity(items.len());

    for (path, kind, display_name) in items {
        let prefix = match kind {
            MediaKind::Photo => "p",
            MediaKind::Video => "v",
            MediaKind::Audio => "a",
            MediaKind::Data => "d",
            MediaKind::Scene3d => "s",
        };
        let mut n = 1usize;
        let id = loop {
            let cand = format!("{prefix}{n:02}");
            if !existing_ids.contains(&cand) {
                existing_ids.insert(cand.clone());
                break cand;
            }
            n += 1;
        };
        assigned.push((id, path.clone(), *kind, display_name.clone()));
    }

    let prepared = prepare_assets_with_ids(&assigned, &project_dir)?;
    let added_ids: Vec<String> = prepared.iter().map(|a| a.id.clone()).collect();
    proj.assets.extend(prepared);
    analyze_all_signals(&mut proj.assets)?;

    let added_set: HashSet<&str> = added_ids.iter().map(|s| s.as_str()).collect();
    let added_assets = proj
        .assets
        .iter()
        .filter(|a| added_set.contains(a.id.as_str()))
        .cloned()
        .collect();
    Ok(added_assets)
}

/// Index all discovered media assets in parallel (proxies, thumbs, and base metadata).
pub fn prepare_assets(
    files: &[(PathBuf, MediaKind)],
    project_dir: &Path,
) -> Result<Vec<MediaAsset>> {
    let mut photo_idx = 0usize;
    let mut video_idx = 0usize;
    let mut audio_idx = 0usize;
    let mut data_idx = 0usize;
    let mut scene_idx = 0usize;
    let mut assigned: Vec<(String, PathBuf, MediaKind, Option<String>)> =
        Vec::with_capacity(files.len());
    for (p, kind) in files {
        let id = match kind {
            MediaKind::Photo => {
                photo_idx += 1;
                format!("p{photo_idx:02}")
            }
            MediaKind::Video => {
                video_idx += 1;
                format!("v{video_idx:02}")
            }
            MediaKind::Audio => {
                audio_idx += 1;
                format!("a{audio_idx:02}")
            }
            MediaKind::Data => {
                data_idx += 1;
                format!("d{data_idx:02}")
            }
            MediaKind::Scene3d => {
                scene_idx += 1;
                format!("s{scene_idx:02}")
            }
        };
        assigned.push((id, p.clone(), *kind, None));
    }
    prepare_assets_with_ids(&assigned, project_dir)
}

pub fn prepare_assets_with_ids(
    assigned: &[(String, PathBuf, MediaKind, Option<String>)],
    project_dir: &Path,
) -> Result<Vec<MediaAsset>> {
    let proxy_dir = project_dir.join("proxies");
    let thumb_dir = project_dir.join("thumbs");
    fs::create_dir_all(&proxy_dir)?;
    fs::create_dir_all(&thumb_dir)?;

    let results: Vec<Result<MediaAsset>> = assigned
        .par_iter()
        .map(|(id, path, kind, display_name)| {
            let filename = display_name
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| {
                    path.file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| id.clone())
                });

            match kind {
                MediaKind::Photo => {
                    let proxy_path = proxy_dir.join(format!("{id}.jpg"));
                    let thumb_path = thumb_dir.join(format!("{id}.jpg"));
                    let (w, h) = generate_photo_proxies(path, &proxy_path, &thumb_path)?;
                    let orientation = orientation_from_dims(w, h);
                    let signals = AssetSignals {
                        orientation,
                        ..Default::default()
                    };
                    Ok(MediaAsset {
                        id: id.clone(),
                        path: path.to_string_lossy().to_string(),
                        filename,
                        kind: MediaKind::Photo,
                        width: w,
                        height: h,
                        duration_sec: 3.0,
                        fps: 30.0,
                        has_audio: false,
                        proxy_path: proxy_path.to_string_lossy().to_string(),
                        thumb_path: thumb_path.to_string_lossy().to_string(),
                        keyframes: Vec::new(),
                        captured_at: file_mtime_iso(path),
                        data_preview: None,
                        scene_config: None,
                        attribution: None,
                        signals,
                    })
                }
                MediaKind::Video => {
                    let info = probe_media_detailed(path)?;
                    let w = info.width;
                    let h = info.height;
                    let dur = info.duration_sec;
                    let fps = info.fps;
                    let has_audio = info.has_audio;
                    let captured_at = info.captured_at;
                    let proxy_path = proxy_dir.join(format!("{id}.mp4"));
                    let thumb_path = thumb_dir.join(format!("{id}.jpg"));
                    let (keyframes, effective_proxy) = generate_video_proxies_smart(
                        path,
                        &proxy_path,
                        &thumb_path,
                        dur,
                        w,
                        h,
                        info.video_codec.as_deref(),
                        has_audio,
                        info.audio_codec.as_deref(),
                    )?;
                    let signals = AssetSignals {
                        orientation: orientation_from_dims(w, h),
                        ..Default::default()
                    };
                    Ok(MediaAsset {
                        id: id.clone(),
                        path: path.to_string_lossy().to_string(),
                        filename,
                        kind: MediaKind::Video,
                        width: w,
                        height: h,
                        duration_sec: dur.max(0.5),
                        fps,
                        has_audio,
                        proxy_path: effective_proxy.to_string_lossy().to_string(),
                        thumb_path: thumb_path.to_string_lossy().to_string(),
                        keyframes,
                        captured_at: captured_at.or_else(|| file_mtime_iso(path)),
                        data_preview: None,
                        scene_config: None,
                        attribution: None,
                        signals,
                    })
                }
                MediaKind::Audio => {
                    let (_, _, dur, _, _, captured_at) = probe_media(path)?;
                    Ok(MediaAsset {
                        id: id.clone(),
                        path: path.to_string_lossy().to_string(),
                        filename,
                        kind: MediaKind::Audio,
                        width: 0,
                        height: 0,
                        duration_sec: dur.max(1.0),
                        fps: 0.0,
                        has_audio: true,
                        proxy_path: path.to_string_lossy().to_string(),
                        thumb_path: String::new(),
                        keyframes: Vec::new(),
                        captured_at: captured_at.or_else(|| file_mtime_iso(path)),
                        data_preview: None,
                        scene_config: None,
                        attribution: None,
                        signals: AssetSignals::default(),
                    })
                }
                MediaKind::Data => {
                    let raw = fs::read_to_string(path).unwrap_or_default();
                    let total_lines = raw.lines().count();
                    let ext = path
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("txt")
                        .to_ascii_lowercase();
                    let preview: String = raw
                        .lines()
                        .take(24)
                        .collect::<Vec<_>>()
                        .join("\n")
                        .chars()
                        .take(2400)
                        .collect();
                    let caption = if ext == "csv" {
                        let header = raw.lines().next().unwrap_or("").chars().take(120).collect::<String>();
                        format!("CSV dataset ({} rows) — columns: {}", total_lines.saturating_sub(1), header)
                    } else {
                        let first = raw
                            .lines()
                            .find(|l| !l.trim().is_empty())
                            .unwrap_or("")
                            .chars()
                            .take(140)
                            .collect::<String>();
                        format!("{} document ({} lines) — {}", ext.to_uppercase(), total_lines, first)
                    };
                    let signals = AssetSignals {
                        quality_score: 100.0,
                        visual_caption: Some(caption),
                        tags: vec!["data".to_string(), ext],
                        ..Default::default()
                    };
                    Ok(MediaAsset {
                        id: id.clone(),
                        path: path.to_string_lossy().to_string(),
                        filename,
                        kind: MediaKind::Data,
                        width: 0,
                        height: 0,
                        duration_sec: 0.0,
                        fps: 0.0,
                        has_audio: false,
                        proxy_path: String::new(),
                        thumb_path: String::new(),
                        keyframes: Vec::new(),
                        captured_at: file_mtime_iso(path),
                        data_preview: Some(preview),
                        scene_config: None,
                        attribution: None,
                        signals,
                    })
                }
                MediaKind::Scene3d => Ok(MediaAsset {
                    id: id.clone(),
                    path: path.to_string_lossy().to_string(),
                    filename,
                    kind: MediaKind::Scene3d,
                    width: 1080,
                    height: 1920,
                    duration_sec: 60.0,
                    fps: 60.0,
                    has_audio: false,
                    proxy_path: String::new(),
                    thumb_path: String::new(),
                    keyframes: Vec::new(),
                    captured_at: file_mtime_iso(path),
                    data_preview: None,
                    scene_config: None,
                    attribution: None,
                    signals: AssetSignals {
                        quality_score: 98.0,
                        orientation: Orientation::Portrait,
                        tags: vec!["3d".to_string(), "scene".to_string()],
                        ..Default::default()
                    },
                }),
            }
        })
        .collect();

    let mut assets = Vec::new();
    for res in results {
        match res {
            Ok(a) => assets.push(a),
            Err(err) => eprintln!("[video-core] skipping unreadable asset: {err}"),
        }
    }
    Ok(assets)
}

fn orientation_from_dims(w: u32, h: u32) -> Orientation {
    if w == 0 || h == 0 {
        return Orientation::Landscape;
    }
    let ratio = w as f64 / h as f64;
    if ratio > 1.08 {
        Orientation::Landscape
    } else if ratio < 0.92 {
        Orientation::Portrait
    } else {
        Orientation::Square
    }
}

fn file_mtime_iso(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let secs = modified
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs() as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hh = rem / 3_600;
    let mm = (rem % 3_600) / 60;
    let ss = rem % 60;
    // Howard Hinnant civil-from-days algorithm (UTC YYYY-MM-DDTHH:MM:SSZ, zero external crate deps)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    Some(format!("{year:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn video_proxy_ffmpeg_args_cap_libx264_threads_to_two() {
        let args = build_video_proxy_ffmpeg_args();
        let pos = args
            .windows(2)
            .position(|w| w == ["-threads", "2"]);
        assert!(
            pos.is_some(),
            "expected `-threads 2` in libx264 proxy args to avoid Rayon oversubscription: {args:?}"
        );
    }

    #[test]
    fn ffprobe_skips_attached_pic_cover_art_on_audio_and_video() {
        // MP3 with embedded 1000x1000 MJPEG album cover art (attached_pic == 1, 90000/1 fps)
        let mp3_json = r#"{
            "streams": [
                {
                    "codec_type": "audio",
                    "codec_name": "mp3",
                    "duration": "182.4"
                },
                {
                    "codec_type": "video",
                    "codec_name": "mjpeg",
                    "width": 1000,
                    "height": 1000,
                    "r_frame_rate": "90000/1",
                    "disposition": { "attached_pic": 1 }
                }
            ],
            "format": { "duration": "182.4" }
        }"#;
        let parsed: FfprobeOutput = serde_json::from_str(mp3_json).unwrap();
        let info = parse_ffprobe_output(parsed);
        assert_eq!(info.width, 0);
        assert_eq!(info.height, 0);
        assert!(info.video_codec.is_none());
        assert_eq!(info.fps, 30.0);
        assert!(info.has_audio);
        assert!((info.duration_sec - 182.4).abs() < 1e-6);

        // MP4 where cover art precedes the real H.264 video stream
        let mp4_json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "png",
                    "width": 600,
                    "height": 600,
                    "r_frame_rate": "90000/1",
                    "disposition": { "attached_pic": 1 }
                },
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1920,
                    "height": 1080,
                    "r_frame_rate": "24000/1001",
                    "disposition": { "attached_pic": 0 }
                }
            ],
            "format": { "duration": "12.5" }
        }"#;
        let parsed_mp4: FfprobeOutput = serde_json::from_str(mp4_json).unwrap();
        let info_mp4 = parse_ffprobe_output(parsed_mp4);
        assert_eq!(info_mp4.width, 1920);
        assert_eq!(info_mp4.height, 1080);
        assert_eq!(info_mp4.video_codec.as_deref(), Some("h264"));
        assert!((info_mp4.fps - 23.976).abs() < 0.01);
    }

    #[test]
    fn ffprobe_swaps_dims_for_portrait_rotation_display_matrix_and_tags() {
        // iOS/Android portrait clip via Display Matrix rotation: -90
        let side_data_json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "hevc",
                    "width": 1920,
                    "height": 1080,
                    "r_frame_rate": "60/1",
                    "side_data_list": [
                        { "side_data_type": "Display Matrix", "rotation": -90 }
                    ]
                }
            ],
            "format": { "duration": "8.0" }
        }"#;
        let info_dm = parse_ffprobe_output(serde_json::from_str(side_data_json).unwrap());
        assert_eq!((info_dm.width, info_dm.height), (1080, 1920));
        assert_eq!(
            orientation_from_dims(info_dm.width, info_dm.height),
            Orientation::Portrait
        );

        // Legacy tags.rotate = "90" and "270"
        let tags_rot_json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 3840,
                    "height": 2160,
                    "r_frame_rate": "30/1",
                    "tags": { "rotate": "90" }
                }
            ],
            "format": { "duration": "5.0" }
        }"#;
        let info_tag = parse_ffprobe_output(serde_json::from_str(tags_rot_json).unwrap());
        assert_eq!((info_tag.width, info_tag.height), (2160, 3840));
        assert_eq!(
            orientation_from_dims(info_tag.width, info_tag.height),
            Orientation::Portrait
        );

        // 180-degree rotation keeps landscape dimensions
        let rot180_json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1920,
                    "height": 1080,
                    "r_frame_rate": "30/1",
                    "side_data_list": [
                        { "side_data_type": "Display Matrix", "rotation": 180 }
                    ]
                }
            ],
            "format": { "duration": "5.0" }
        }"#;
        let info_180 = parse_ffprobe_output(serde_json::from_str(rot180_json).unwrap());
        assert_eq!((info_180.width, info_180.height), (1920, 1080));
        assert_eq!(
            orientation_from_dims(info_180.width, info_180.height),
            Orientation::Landscape
        );
    }

    #[test]
    fn corrupt_zero_byte_photo_and_video_proxies_are_regenerated_atomically() {
        let dir = tempdir().unwrap();
        let src_png = dir.path().join("src.png");
        let photo_proxy = dir.path().join("proxies").join("p01.jpg");
        let photo_thumb = dir.path().join("thumbs").join("p01.jpg");
        fs::create_dir_all(photo_proxy.parent().unwrap()).unwrap();
        fs::create_dir_all(photo_thumb.parent().unwrap()).unwrap();

        // Create a valid test photo
        image::RgbImage::from_pixel(128, 96, image::Rgb([40, 140, 220]))
            .save(&src_png)
            .unwrap();

        // Seed 0-byte corrupt proxy & thumb cache files
        fs::write(&photo_proxy, b"").unwrap();
        fs::write(&photo_thumb, b"").unwrap();
        assert_eq!(fs::metadata(&photo_proxy).unwrap().len(), 0);

        let (w, h) = generate_photo_proxies(&src_png, &photo_proxy, &photo_thumb).unwrap();
        assert_eq!((w, h), (128, 96));
        assert!(fs::metadata(&photo_proxy).unwrap().len() > 0);
        assert!(fs::metadata(&photo_thumb).unwrap().len() > 0);

        // Corrupt source photo must fail cleanly without leaving partial proxy or temp files
        let bad_src = dir.path().join("corrupt.heic");
        fs::write(&bad_src, b"not-a-valid-image").unwrap();
        let bad_proxy = dir.path().join("proxies").join("p02.jpg");
        let bad_thumb = dir.path().join("thumbs").join("p02.jpg");
        assert!(generate_photo_proxies(&bad_src, &bad_proxy, &bad_thumb).is_err());
        assert!(!bad_proxy.exists());

        // Synthesize a tiny .mov so generate_video_proxies_smart must transcode a proxy
        let src_mov = dir.path().join("src.mov");
        let gen_status = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=navy:s=320x240:d=0.6",
                "-c:v",
                "mpeg4",
            ])
            .arg(&src_mov)
            .status()
            .unwrap();
        assert!(gen_status.success(), "ffmpeg failed to synthesize test mov");

        let vid_proxy = dir.path().join("proxies").join("v01.mp4");
        let vid_thumb = dir.path().join("thumbs").join("v01.jpg");
        // Seed 0-byte corrupt video proxy & thumb
        fs::write(&vid_proxy, b"").unwrap();
        fs::write(&vid_thumb, b"").unwrap();

        let (kfs, effective_proxy) = generate_video_proxies_smart(
            &src_mov,
            &vid_proxy,
            &vid_thumb,
            0.6,
            320,
            240,
            Some("mpeg4"),
            false,
            None,
        )
        .unwrap();
        assert_eq!(effective_proxy, vid_proxy);
        assert!(!kfs.is_empty());
        assert!(fs::metadata(&vid_proxy).unwrap().len() > 0);
        assert!(fs::metadata(&vid_thumb).unwrap().len() > 0);

        // Ensure no leftover .tmp. or .raw. sibling files remain in proxies/ or thumbs/
        for sub in [dir.path().join("proxies"), dir.path().join("thumbs")] {
            for entry in fs::read_dir(&sub).unwrap() {
                let name = entry.unwrap().file_name().to_string_lossy().to_string();
                assert!(
                    !name.contains(".tmp.") && !name.contains(".raw."),
                    "leftover temp file found: {name}"
                );
            }
        }
    }

    #[test]
    fn fetch_audio_from_url_rejects_cli_flags_bad_schemes_and_control_chars() {
        let dir = tempdir().unwrap();
        let bad_inputs = [
            "",
            "   ",
            "--exec=touch /tmp/pwned",
            "-o /tmp/out.mp3",
            "file:///etc/passwd",
            "ftp://example.com/track.mp3",
            "javascript:alert(1)",
            "https://example.com/a b",
            "https://example.com/a\n--exec=id",
            "https://example.com/a\0b",
            "https://",
            "红色://example.com/track",
        ];
        for bad in bad_inputs {
            assert!(
                validate_audio_fetch_url(bad).is_err(),
                "expected validate_audio_fetch_url to reject {bad:?}"
            );
            let out_dir = dir.path().join("should_not_exist");
            assert!(
                fetch_audio_from_url(bad, &out_dir).is_err(),
                "expected fetch_audio_from_url to reject {bad:?}"
            );
            assert!(
                !out_dir.exists(),
                "rejected URL {bad:?} must fail before creating output dir or spawning yt-dlp"
            );
        }

        assert_eq!(
            validate_audio_fetch_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap(),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        );
        assert_eq!(
            validate_audio_fetch_url("  http://example.com/song.mp3  ").unwrap(),
            "http://example.com/song.mp3"
        );
    }

    #[test]
    fn is_browser_playable_mp4_requires_web_safe_audio_codec_when_audio_present() {
        let mp4 = Path::new("/tmp/sample.mp4");
        // H.264 + AAC / MP3 or silent H.264 MP4 <= 1080p can skip transcoding
        assert!(is_browser_playable_mp4(mp4, 1920, 1080, Some("h264"), true, Some("aac")));
        assert!(is_browser_playable_mp4(mp4, 1920, 1080, Some("avc1"), true, Some("mp3")));
        assert!(is_browser_playable_mp4(mp4, 1920, 1080, Some("h264"), false, None));

        // H.264 MP4 with non-browser-playable audio (camera PCM, AC-3, Opus, ALAC, unknown)
        // MUST transcode a proxy so WebKit/Chrome preview playback is never silent!
        assert!(!is_browser_playable_mp4(mp4, 1920, 1080, Some("h264"), true, Some("pcm_s16le")));
        assert!(!is_browser_playable_mp4(mp4, 1920, 1080, Some("h264"), true, Some("pcm_s16be")));
        assert!(!is_browser_playable_mp4(mp4, 1920, 1080, Some("h264"), true, Some("ac3")));
        assert!(!is_browser_playable_mp4(mp4, 1920, 1080, Some("h264"), true, Some("opus")));
        assert!(!is_browser_playable_mp4(mp4, 1920, 1080, Some("h264"), true, None));

        // Verify ffprobe parser captures audio_codec cleanly
        let probe_json = r#"{
            "streams": [
                { "codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080, "r_frame_rate": "30/1" },
                { "codec_type": "audio", "codec_name": "pcm_s16be", "duration": "4.2" }
            ],
            "format": { "duration": "4.2" }
        }"#;
        let info = parse_ffprobe_output(serde_json::from_str(probe_json).unwrap());
        assert!(info.has_audio);
        assert_eq!(info.audio_codec.as_deref(), Some("pcm_s16be"));
        assert!(!is_browser_playable_mp4(
            mp4,
            info.width,
            info.height,
            info.video_codec.as_deref(),
            info.has_audio,
            info.audio_codec.as_deref()
        ));
    }

    #[test]
    fn validate_audio_fetch_url_rejects_empty_or_malformed_hosts_and_accepts_ipv6() {
        for bad in [
            "https:///only/path",
            "https://:8080/track",
            "https://user@/track",
            "https://.example.com/song.mp3",
            "http://?query=1",
            "https://#frag",
        ] {
            assert!(
                validate_audio_fetch_url(bad).is_err(),
                "expected empty/malformed host to be rejected: {bad:?}"
            );
        }
        assert_eq!(
            validate_audio_fetch_url("https://[::1]:8080/audio.mp3").unwrap(),
            "https://[::1]:8080/audio.mp3"
        );
        assert_eq!(
            validate_audio_fetch_url("https://media.example.org:443/a.mp3").unwrap(),
            "https://media.example.org:443/a.mp3"
        );
    }

    #[test]
    fn classify_extension_and_discover_media_files_respect_filters_and_hidden_entries() {
        assert_eq!(classify_extension(Path::new("shot.HEIC")), Some(MediaKind::Photo));
        assert_eq!(classify_extension(Path::new("clip.MoV")), Some(MediaKind::Video));
        assert_eq!(classify_extension(Path::new("bgm.FLAC")), Some(MediaKind::Audio));
        assert_eq!(classify_extension(Path::new("table.CSV")), Some(MediaKind::Data));
        assert_eq!(classify_extension(Path::new("readme.pdf")), None);
        assert_eq!(classify_extension(Path::new("no_ext")), None);

        let dir = tempdir().unwrap();
        fs::write(dir.path().join("a_01.jpg"), b"x").unwrap();
        fs::write(dir.path().join("b_02.png"), b"x").unwrap();
        fs::write(dir.path().join("c_03.mp4"), b"x").unwrap();
        fs::write(dir.path().join("d_04.mp3"), b"x").unwrap();
        fs::write(dir.path().join("e_05.csv"), b"k,v\n1,2").unwrap();
        fs::write(dir.path().join(".hidden.jpg"), b"x").unwrap();
        let hidden_dir = dir.path().join(".vproj");
        fs::create_dir_all(&hidden_dir).unwrap();
        fs::write(hidden_dir.join("inside.png"), b"x").unwrap();

        // Filter out audio, enforce min_filename & max_files (audio/data exempt from max_files)
        let opts = IndexOptions {
            min_filename: Some("b_02.png".to_string()),
            max_files: Some(1),
            include_audio: false,
        };
        let found = discover_media_files(dir.path(), &opts);
        let names: Vec<String> = found
            .iter()
            .map(|(p, _)| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["b_02.png", "e_05.csv"]);
    }

    #[test]
    fn parse_fps_rotation_orientation_and_browser_mp4_limits_handle_edge_cases() {
        // parse_fps
        assert!((parse_fps(None) - 30.0).abs() < 1e-6);
        assert!((parse_fps(Some("30000/1001")) - 29.97002997).abs() < 1e-4);
        assert!((parse_fps(Some("0/0")) - 30.0).abs() < 1e-6);
        assert!((parse_fps(Some("999/1")) - 240.0).abs() < 1e-6);
        assert!((parse_fps(Some("0.2")) - 1.0).abs() < 1e-6);
        assert!((parse_fps(Some("NaN")) - 30.0).abs() < 1e-6);
        assert!((parse_fps(Some("inf")) - 30.0).abs() < 1e-6);
        assert!((parse_fps(Some("NaN/1")) - 30.0).abs() < 1e-6);
        assert!((parse_fps(Some("1/0")) - 30.0).abs() < 1e-6);
        assert!((parse_fps(Some("-24")) - 30.0).abs() < 1e-6);

        let non_finite_probe = r#"{
            "streams": [{
                "codec_type": "video",
                "codec_name": "h264",
                "width": 640,
                "height": 360,
                "r_frame_rate": "NaN",
                "duration": "NaN"
            }],
            "format": { "duration": "inf" }
        }"#;
        let nf_info = parse_ffprobe_output(serde_json::from_str(non_finite_probe).unwrap());
        assert!(nf_info.fps.is_finite() && (nf_info.fps - 30.0).abs() < 1e-6);
        assert!(nf_info.duration_sec.is_finite() && nf_info.duration_sec == 0.0);

        // parse_rotation_deg
        assert_eq!(parse_rotation_deg(&serde_json::json!(-90)), Some(-90));
        assert_eq!(parse_rotation_deg(&serde_json::json!(90.4)), Some(90));
        assert_eq!(parse_rotation_deg(&serde_json::json!(" 270 ")), Some(270));
        assert_eq!(parse_rotation_deg(&serde_json::json!("not_a_num")), None);
        assert_eq!(parse_rotation_deg(&serde_json::json!(null)), None);

        // orientation_from_dims
        assert_eq!(orientation_from_dims(0, 1080), Orientation::Landscape);
        assert_eq!(orientation_from_dims(1920, 1080), Orientation::Landscape);
        assert_eq!(orientation_from_dims(1080, 1920), Orientation::Portrait);
        assert_eq!(orientation_from_dims(1080, 1080), Orientation::Square);

        // is_browser_playable_mp4 rejects 4K, .mov, and HEVC
        assert!(!is_browser_playable_mp4(
            Path::new("/tmp/4k.mp4"),
            3840,
            2160,
            Some("h264"),
            true,
            Some("aac"),
        ));
        assert!(!is_browser_playable_mp4(
            Path::new("/tmp/camera.mov"),
            1920,
            1080,
            Some("h264"),
            true,
            Some("aac"),
        ));
        assert!(!is_browser_playable_mp4(
            Path::new("/tmp/iphone.mp4"),
            1920,
            1080,
            Some("hevc"),
            true,
            Some("aac"),
        ));
    }
}
