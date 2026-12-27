use anyhow::{anyhow, Result};
use clap::{Parser, Subcommand};
use std::path::PathBuf;
use video_core::linter::{auto_fix_timeline, lint_timeline};
use video_core::media::{fetch_audio_from_url, prepare_assets, IndexOptions};
use video_core::render::{export_fcpxml, render_timeline_to_mp4, RenderOptions};
use video_core::schema::MediaKind;
use video_core::signals::analyze_all_signals;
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
    },
    /// Export the active branch timeline as Final Cut Pro XML (.fcpxml)
    ExportFcpxml {
        #[arg(long)]
        project: PathBuf,
        #[arg(long)]
        out: PathBuf,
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
        } => {
            let proj = load_project(&project)?;
            let tl = proj
                .active_timeline()
                .ok_or_else(|| anyhow!("Missing active branch"))?;
            let work_dir = project.join("render_cache").join(&tl.name);
            let final_path = render_timeline_to_mp4(
                tl,
                &proj.assets,
                &RenderOptions {
                    out_path: out,
                    work_dir,
                    crf,
                    skip_overlays,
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
    }

    Ok(())
}

fn attach_audio_to_project(
    proj: &mut video_core::schema::Project,
    audio_path: PathBuf,
) -> Result<video_core::schema::MediaAsset> {
    let pdir = PathBuf::from(&proj.project_dir);
    let mut new_assets = prepare_assets(&[(audio_path, MediaKind::Audio)], &pdir)?;
    if new_assets.is_empty() {
        return Err(anyhow!("Failed to probe audio file"));
    }
    let next_num = proj
        .assets
        .iter()
        .filter(|a| a.kind == MediaKind::Audio)
        .count()
        + 1;
    new_assets[0].id = format!("a{next_num:02}");
    analyze_all_signals(&mut new_assets)?;
    let added = new_assets.remove(0);
    proj.assets.push(added.clone());
    Ok(added)
}
