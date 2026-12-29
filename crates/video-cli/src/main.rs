use anyhow::{anyhow, Result};
use clap::{Parser, Subcommand};
use std::path::PathBuf;
use video_core::linter::{auto_fix_timeline, lint_timeline};
use video_core::media::{
    build_contact_sheet_jpeg, classify_extension, extract_video_contact_sheet, fetch_audio_from_url,
    ingest_media_batch, IndexOptions,
};
use video_core::reference::analyze_reference_video;
use video_core::render::{
    export_fcpxml, render_timeline_to_mp4, sanitize_path_segment, RenderOptions,
};
use video_core::schema::MediaKind;
use video_core::{index_project_folder, load_project, save_project};

#[derive(Parser)]
#[command(name = "video-cli", version, about = "OpenVideo CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Index a folder of videos, photos (incl. HEIC), and audio into a .vproj signal graph
    Index {
        #[arg(long)]
        dir: PathBuf,
        #[arg(long)]
        out: PathBuf,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        min_name: Option<String>,
        #[arg(long)]
        max_files: Option<usize>,
        /// Optional external audio file to attach and beat-index
        #[arg(long)]
        audio: Option<PathBuf>,
    },
    /// Download an audio track via yt-dlp and attach/beat-index it into a project
    FetchAudio {
        #[arg(long)]
        url: String,
        #[arg(long)]
        project: PathBuf,
    },
    /// Attach a local audio file and beat-index it into an existing project
    AddAudio {
        #[arg(long)]
        file: PathBuf,
        #[arg(long)]
        project: PathBuf,
    },
    /// Run deterministic cinematic linter (and optional auto-fix) on the active branch
    Lint {
        #[arg(long)]
        project: PathBuf,
        #[arg(long, default_value_t = false)]
        autofix: bool,
    },
    /// Render the active branch timeline into a crisp H.264/AAC MP4
    Render {
        #[arg(long)]
        project: PathBuf,
        #[arg(long)]
        out: PathBuf,
        #[arg(long, default_value_t = 19)]
        crf: u8,
        /// Skip built-in Rust overlays when an external Canvas2D compositor handles all overlays in unified Z-order
        #[arg(long, default_value_t = false)]
        skip_overlays: bool,
        /// Skip built-in PrivacyBlur redaction in Pass 1 when an external 2-pass compositor applies it over the final composite
        #[arg(long, default_value_t = false)]
        skip_privacy_blur: bool,
        /// Disable broadcast -14 LUFS audio loudness mastering (use gentle peak limiter only)
        #[arg(long, default_value_t = false)]
        no_loudnorm: bool,
        /// Music ducking multiplier under speech/voiceover (0.05..1.0, default 0.28)
        #[arg(long, default_value_t = 0.28)]
        duck_multiplier: f64,
    },
    /// Ingest a local video, photo, or audio file into an existing project with full multi-frame & audio signal analysis
    IngestMedia {
        #[arg(long)]
        file: PathBuf,
        #[arg(long)]
        project: PathBuf,
        #[arg(long)]
        filename: Option<String>,
        #[arg(long)]
        kind: Option<String>,
    },
    /// Build a crisp timestamped contact-sheet JPEG from a video window (or an asset's existing keyframes)
    ContactSheet {
        #[arg(long)]
        file: Option<PathBuf>,
        #[arg(long)]
        project: Option<PathBuf>,
        #[arg(long)]
        asset_id: Option<String>,
        #[arg(long)]
        out: PathBuf,
        #[arg(long, default_value_t = 0.0)]
        start: f64,
        #[arg(long, default_value_t = 0.0)]
        end: f64,
        #[arg(long, default_value_t = 6)]
        count: usize,
    },
    /// Export the active branch timeline as Final Cut Pro XML (.fcpxml)
    ExportFcpxml {
        #[arg(long)]
        project: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Analyze a reference video into an objective visual, pacing, color, and audio fingerprint JSON
    AnalyzeReference {
        #[arg(long)]
        file: PathBuf,
        #[arg(long)]
        out_sheet: Option<PathBuf>,
        #[arg(long, default_value_t = 8)]
        max_frames: usize,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Commands::Index {
            dir,
            out,
            name,
            min_name,
            max_files,
            audio,
        } => {
            let opts = IndexOptions {
                min_filename: min_name,
                max_files,
                include_audio: true,
            };
            let mut project = index_project_folder(&dir, &out, name, &opts)?;
            if let Some(audio_path) = audio {
                attach_audio_to_project(&mut project, audio_path)?;
                save_project(&project)?;
            }
            println!("{}", serde_json::to_string(&project)?);
        }
        Commands::FetchAudio { url, project } => {
            let mut proj = load_project(&project)?;
            let audio_dir = project.join("audio");
            let downloaded = fetch_audio_from_url(&url, &audio_dir)?;
            let added = attach_audio_to_project(&mut proj, downloaded)?;
            save_project(&proj)?;
            println!("{}", serde_json::to_string(&added)?);
        }
        Commands::AddAudio { file, project } => {
            let mut proj = load_project(&project)?;
            let added = attach_audio_to_project(&mut proj, file)?;
            save_project(&proj)?;
            println!("{}", serde_json::to_string(&added)?);
        }
        Commands::Lint { project, autofix } => {
            let mut proj = load_project(&project)?;
            let assets = proj.assets.clone();
            if autofix {
                if let Some(tl) = proj.active_timeline_mut() {
                    auto_fix_timeline(tl, &assets);
                }
            }
            let report = {
                let tl = proj
                    .active_timeline()
                    .ok_or_else(|| anyhow!("Missing active branch"))?;
                lint_timeline(tl, &assets)
            };
            proj.lint_report = Some(report.clone());
            save_project(&proj)?;
            println!("{}", serde_json::to_string(&report)?);
        }
        Commands::Render {
            project,
            out,
            crf,
            skip_overlays,
            skip_privacy_blur,
            no_loudnorm,
            duck_multiplier,
        } => {
            let proj = load_project(&project)?;
            let tl = proj
                .active_timeline()
                .ok_or_else(|| anyhow!("Missing active branch"))?;
            let work_dir = project
                .join("render_cache")
                .join(sanitize_path_segment(&tl.name));
            let final_path = render_timeline_to_mp4(
                tl,
                &proj.assets,
                &RenderOptions {
                    out_path: out,
                    work_dir,
                    crf,
                    skip_overlays,
                    skip_privacy_blur,
                    audio_master_loudnorm: !no_loudnorm,
                    duck_multiplier,
                },
            )?;
            println!(
                "{}",
                serde_json::json!({
                    "ok": true,
                    "output": final_path.to_string_lossy(),
                    "duration_sec": tl.total_duration(),
                })
            );
        }
        Commands::IngestMedia {
            file,
            project,
            filename,
            kind,
        } => {
            let mut proj = load_project(&project)?;
            let resolved_kind = match kind.as_deref() {
                Some("video") => MediaKind::Video,
                Some("photo") => MediaKind::Photo,
                Some("audio") => MediaKind::Audio,
                Some("data") => MediaKind::Data,
                _ => classify_extension(&file).unwrap_or(MediaKind::Video),
            };
            let added = ingest_media_batch(&mut proj, &[(file, resolved_kind, filename)])?;
            let asset = added
                .into_iter()
                .next()
                .ok_or_else(|| anyhow!("Failed to ingest media file"))?;
            save_project(&proj)?;
            println!(
                "{}",
                serde_json::json!({
                    "ok": true,
                    "asset": asset,
                    "project": proj,
                })
            );
        }
        Commands::ContactSheet {
            file,
            project,
            asset_id,
            out,
            start,
            end,
            count,
        } => {
            // Fast path: if project + asset_id provided without an explicit time window, reuse existing keyframe JPEGs!
            if let (Some(pdir), Some(aid)) = (&project, &asset_id) {
                let proj = load_project(pdir)?;
                let asset = proj
                    .assets
                    .iter()
                    .find(|a| a.id == *aid)
                    .ok_or_else(|| anyhow!("Asset '{aid}' not found"))?;
                let has_window = start > 0.0 || end > 0.0;
                if !has_window && !asset.keyframes.is_empty() {
                    let pairs: Vec<(f64, PathBuf)> = asset
                        .keyframes
                        .iter()
                        .filter(|k| !k.thumb_path.is_empty() && PathBuf::from(&k.thumb_path).exists())
                        .take(count.clamp(1, 9))
                        .map(|k| (k.time, PathBuf::from(&k.thumb_path)))
                        .collect();
                    if !pairs.is_empty() {
                        let (w, h) = build_contact_sheet_jpeg(&pairs, &out)?;
                        let timestamps: Vec<f64> = pairs.iter().map(|(t, _)| *t).collect();
                        println!(
                            "{}",
                            serde_json::json!({
                                "ok": true,
                                "output": out.to_string_lossy(),
                                "width": w,
                                "height": h,
                                "timestamps": timestamps,
                            })
                        );
                        return Ok(());
                    }
                }
                // Photo assets: render a single labeled still cleanly instead of video frame extraction.
                // Prefer the upright-baked JPEG proxy/thumb over the raw path so HEIC/HEIF photos decode cleanly.
                if asset.kind == MediaKind::Photo {
                    let img_src = pick_photo_contact_sheet_source(asset)
                        .ok_or_else(|| anyhow!("No readable image file found for photo asset '{aid}'"))?;
                    let (w, h) = build_contact_sheet_jpeg(&[(0.0, img_src)], &out)?;
                    println!(
                        "{}",
                        serde_json::json!({
                            "ok": true,
                            "output": out.to_string_lossy(),
                            "width": w,
                            "height": h,
                            "timestamps": [0.0],
                        })
                    );
                    return Ok(());
                }
                let media_src = [
                    PathBuf::from(&asset.path),
                    PathBuf::from(&asset.proxy_path),
                ]
                .into_iter()
                .find(|p| !p.as_os_str().is_empty() && p.exists())
                .unwrap_or_else(|| PathBuf::from(&asset.path));
                let (timestamps, w, h) = match extract_video_contact_sheet(&media_src, start, end, count, &out) {
                    Ok(ok) => ok,
                    Err(e) => {
                        let thumb = PathBuf::from(&asset.thumb_path);
                        if !asset.thumb_path.is_empty() && thumb.exists() {
                            let (w, h) = build_contact_sheet_jpeg(&[(0.0, thumb)], &out)?;
                            (vec![0.0], w, h)
                        } else {
                            return Err(e);
                        }
                    }
                };
                println!(
                    "{}",
                    serde_json::json!({
                        "ok": true,
                        "output": out.to_string_lossy(),
                        "width": w,
                        "height": h,
                        "timestamps": timestamps,
                    })
                );
                return Ok(());
            }
            let src = file.ok_or_else(|| anyhow!("Provide --file or (--project and --asset-id)"))?;
            let (timestamps, w, h) = extract_video_contact_sheet(&src, start, end, count, &out)?;
            println!(
                "{}",
                serde_json::json!({
                    "ok": true,
                    "output": out.to_string_lossy(),
                    "width": w,
                    "height": h,
                    "timestamps": timestamps,
                })
            );
        }
        Commands::ExportFcpxml { project, out } => {
            let proj = load_project(&project)?;
            let tl = proj
                .active_timeline()
                .ok_or_else(|| anyhow!("Missing active branch"))?;
            export_fcpxml(tl, &proj.assets, &out)?;
            println!(
                "{}",
                serde_json::json!({
                    "ok": true,
                    "output": out.to_string_lossy(),
                })
            );
        }
        Commands::AnalyzeReference {
            file,
            out_sheet,
            max_frames,
        } => {
            let fp = analyze_reference_video(&file, out_sheet.as_deref(), max_frames)?;
            println!("{}", serde_json::to_string(&fp)?);
        }
    }

    Ok(())
}

fn attach_audio_to_project(
    proj: &mut video_core::schema::Project,
    audio_path: PathBuf,
) -> Result<video_core::schema::MediaAsset> {
    let added = ingest_media_batch(proj, &[(audio_path, MediaKind::Audio, None)])?;
    added
        .into_iter()
        .next()
        .ok_or_else(|| anyhow!("Failed to probe audio file"))
}

fn pick_photo_contact_sheet_source(asset: &video_core::schema::MediaAsset) -> Option<PathBuf> {
    [&asset.proxy_path, &asset.thumb_path, &asset.path]
        .into_iter()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .find(|p| p.exists())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use video_core::schema::{AssetSignals, MediaAsset};

    #[test]
    fn contact_sheet_prioritizes_proxy_then_thumb_over_raw_heic() {
        let dir = std::env::temp_dir().join(format!(
            "openvideo_cli_heic_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let raw_heic = dir.join("photo.heic");
        let proxy_jpg = dir.join("p01_proxy.jpg");
        let thumb_jpg = dir.join("p01_thumb.jpg");
        fs::write(&raw_heic, b"fake-heic").unwrap();
        fs::write(&proxy_jpg, b"fake-jpg-proxy").unwrap();
        fs::write(&thumb_jpg, b"fake-jpg-thumb").unwrap();

        let mut asset = MediaAsset {
            id: "p01".into(),
            path: raw_heic.to_string_lossy().to_string(),
            filename: "photo.heic".into(),
            kind: MediaKind::Photo,
            width: 1920,
            height: 1080,
            duration_sec: 3.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: proxy_jpg.to_string_lossy().to_string(),
            thumb_path: thumb_jpg.to_string_lossy().to_string(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        };

        assert_eq!(pick_photo_contact_sheet_source(&asset), Some(proxy_jpg.clone()));

        fs::remove_file(&proxy_jpg).unwrap();
        assert_eq!(pick_photo_contact_sheet_source(&asset), Some(thumb_jpg.clone()));

        asset.thumb_path.clear();
        assert_eq!(pick_photo_contact_sheet_source(&asset), Some(raw_heic));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn render_cache_branch_dir_uses_windows_safe_sanitized_segment() {
        let a = sanitize_path_segment("feat/v2:cut*1");
        let b = sanitize_path_segment("feat\\v2?cut|1");
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert!(b.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert_ne!(a, b);
    }
}
