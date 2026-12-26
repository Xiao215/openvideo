use crate::schema::{AssetSignals, MediaAsset, MediaKind, Orientation, VideoKeyframe};
use anyhow::{anyhow, Context, Result};
use rayon::prelude::*;
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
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
            // Skip hidden files and .vproj directories
            !e.path()
                .components()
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

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    r_frame_rate: Option<String>,
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
    tags: Option<serde_json::Value>,
}

fn parse_fps(rate: Option<&str>) -> f64 {
    let Some(r) = rate else { return 30.0 };
    if let Some((num, den)) = r.split_once('/') {
        let n: f64 = num.parse().unwrap_or(30.0);
        let d: f64 = den.parse().unwrap_or(1.0);
        if d > 0.0 && n > 0.0 {
            return (n / d).clamp(1.0, 240.0);
        }
    }
    r.parse::<f64>().unwrap_or(30.0).clamp(1.0, 240.0)
}

pub fn probe_media(path: &Path) -> Result<(u32, u32, f64, f64, bool, Option<String>)> {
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
    let mut width = 0u32;
    let mut height = 0u32;
    let mut fps = 30.0;
    let mut has_audio = false;
    let mut stream_dur = 0.0f64;

    if let Some(streams) = parsed.streams {
        for s in streams {
            match s.codec_type.as_deref() {
                Some("video") if width == 0 => {
                    width = s.width.unwrap_or(0);
                    height = s.height.unwrap_or(0);
                    fps = parse_fps(s.r_frame_rate.as_deref());
                    if let Some(d) = s.duration.and_then(|v| v.parse::<f64>().ok()) {
                        stream_dur = stream_dur.max(d);
                    }
                }
                Some("audio") => {
                    has_audio = true;
                    if let Some(d) = s.duration.and_then(|v| v.parse::<f64>().ok()) {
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

    Ok((width, height, duration, fps, has_audio, captured_at))
}

/// Convert a photo (including macOS HEIC/HEIF) to an upright-baked JPEG proxy + 360px thumbnail.
pub fn generate_photo_proxies(
    src: &Path,
    proxy_path: &Path,
    thumb_path: &Path,
) -> Result<(u32, u32)> {
    if !proxy_path.exists() {
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let used_sips = if cfg!(target_os = "macos") && (ext == "heic" || ext == "heif") {
            let raw_tmp = proxy_path.with_extension("raw.jpg");
            let status = Command::new("sips")
                .args(["-s", "format", "jpeg", "-s", "formatOptions", "90", "-Z", "1920"])
                .arg(src)
                .args(["--out"])
                .arg(&raw_tmp)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            if matches!(status, Ok(s) if s.success() && raw_tmp.exists()) {
                // Bake EXIF orientation directly into pixel data so Rust image/FFmpeg/Canvas all agree!
                let rot_ok = Command::new("ffmpeg")
                    .args(["-y", "-loglevel", "error", "-i"])
                    .arg(&raw_tmp)
                    .args(["-frames:v", "1", "-q:v", "2"])
                    .arg(proxy_path)
                    .status();
                let _ = fs::remove_file(&raw_tmp);
                matches!(rot_ok, Ok(s) if s.success() && proxy_path.exists())
            } else {
                false
            }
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
                .arg(proxy_path)
                .status()
                .context("Failed to run ffmpeg for photo proxy")?;
            if !status.success() {
                return Err(anyhow!("Photo proxy generation failed for {}", src.display()));
            }
        }
    }

    if !thumb_path.exists() {
        let img = image::open(proxy_path)
            .with_context(|| format!("Opening proxy {}", proxy_path.display()))?;
        let thumb = img.thumbnail(360, 360);
        thumb.save(thumb_path)?;
    }

    let dims = image::image_dimensions(proxy_path)?;
    Ok(dims)
}

/// Generate multi-keyframe thumbnails (4 timed moments) and lightweight scrub proxy for a video clip.
pub fn generate_video_proxies(
    src: &Path,
    proxy_path: &Path,
    thumb_path: &Path,
    duration_sec: f64,
) -> Result<Vec<VideoKeyframe>> {
    let thumb_dir = thumb_path.parent().unwrap_or_else(|| Path::new("."));
    let stem = thumb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("vid");
    let fractions: &[f64] = if duration_sec >= 25.0 {
        &[0.08, 0.24, 0.42, 0.58, 0.76, 0.90]
    } else {
        &[0.12, 0.36, 0.62, 0.85]
    };
    let mut keyframes = Vec::new();

    for (idx, frac) in fractions.iter().enumerate() {
        let t = (duration_sec * frac).clamp(0.0, (duration_sec - 0.2).max(0.0));
        let kf_path = thumb_dir.join(format!("{stem}_kf{idx}.jpg"));
        if !kf_path.exists() {
            let _ = Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-ss", &format!("{t:.2}"), "-i"])
                .arg(src)
                .args(["-vf", "scale='min(360,iw)':-2", "-frames:v", "1", "-q:v", "4"])
                .arg(&kf_path)
                .status();
        }
        if kf_path.exists() {
            keyframes.push(VideoKeyframe {
                time: (t * 10.0).round() / 10.0,
                thumb_path: kf_path.to_string_lossy().to_string(),
                caption: None,
            });
        }
    }

    if !thumb_path.exists() {
        if let Some(first) = keyframes.first() {
            let _ = fs::copy(&first.thumb_path, thumb_path);
        } else {
            let _ = Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-i"])
                .arg(src)
                .args(["-vf", "scale='min(360,iw)':-2", "-frames:v", "1", "-q:v", "4"])
                .arg(thumb_path)
                .status();
        }
    }

    if !proxy_path.exists() {
        let status = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-i"])
            .arg(src)
            .args([
                "-vf",
                "scale='min(1280,iw)':-2",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-crf",
                "26",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
            ])
            .arg(proxy_path)
            .status()
            .context("Failed to build video proxy")?;
        if !status.success() {
            return Err(anyhow!("Video proxy build failed for {}", src.display()));
        }
    }
    Ok(keyframes)
}

/// Download an audio track from a URL (e.g. YouTube) using locally installed yt-dlp.
pub fn fetch_audio_from_url(url: &str, out_dir: &Path) -> Result<PathBuf> {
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
        .arg(url)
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

/// Index all discovered media assets in parallel (proxies, thumbs, and base metadata).
pub fn prepare_assets(
    files: &[(PathBuf, MediaKind)],
    project_dir: &Path,
) -> Result<Vec<MediaAsset>> {
    let proxy_dir = project_dir.join("proxies");
    let thumb_dir = project_dir.join("thumbs");
    fs::create_dir_all(&proxy_dir)?;
    fs::create_dir_all(&thumb_dir)?;

    let mut photo_idx = 0usize;
    let mut video_idx = 0usize;
    let mut audio_idx = 0usize;
    let mut data_idx = 0usize;
    let mut scene_idx = 0usize;
    let mut assigned: Vec<(String, PathBuf, MediaKind)> = Vec::with_capacity(files.len());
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
        assigned.push((id, p.clone(), *kind));
    }

    let results: Vec<Result<MediaAsset>> = assigned
        .par_iter()
        .map(|(id, path, kind)| {
            let filename = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| id.clone());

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
                    let (w, h, dur, fps, has_audio, captured_at) = probe_media(path)?;
                    let proxy_path = proxy_dir.join(format!("{id}.mp4"));
                    let thumb_path = thumb_dir.join(format!("{id}.jpg"));
                    let keyframes =
                        generate_video_proxies(path, &proxy_path, &thumb_path, dur)?;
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
                        proxy_path: proxy_path.to_string_lossy().to_string(),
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
        .as_secs();
    Some(format!("{secs}"))
}
