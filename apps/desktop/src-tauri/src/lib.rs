mod resource_scout;
mod transcribe;
mod tts;

use base64::Engine;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
#[cfg(desktop)]
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};
#[cfg(all(desktop, target_os = "macos"))]
use tauri::menu::AboutMetadata;
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;
use video_core::linter::{auto_fix_timeline, lint_timeline};
use video_core::media::{
    build_contact_sheet_jpeg, extract_video_contact_sheet, ingest_media_batch, IndexOptions,
};
use video_core::render::{export_fcpxml, render_timeline_to_mp4, RenderOptions};
use video_core::schema::{AssetSignals, LintReport, MediaAsset, MediaKind, Project};
use video_core::{index_project_folder, load_project, save_project};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSummary {
    name: String,
    project_dir: String,
    asset_count: usize,
    clip_count: usize,
    overlay_count: usize,
    has_poster: bool,
    duration_sec: f64,
    width: u32,
    height: u32,
    fps: u32,
    branch_count: usize,
    updated_at: u64,
    thumb_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thumb_updated_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    ok: bool,
    default_project_dir: Option<String>,
    projects: Vec<ProjectSummary>,
    ffmpeg_available: bool,
    yt_dlp_available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UploadFileResponse {
    ok: bool,
    asset: MediaAsset,
    project: Project,
    text_excerpt: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportPathsResponse {
    ok: bool,
    assets: Vec<MediaAsset>,
    project: Project,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoveAssetResponse {
    ok: bool,
    project: Project,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterStatus {
    current_version: String,
    build_commit: String,
    native_updater_configured: bool,
    platform: String,
    arch: String,
}

#[cfg(desktop)]
const STABLE_UPDATER_ENDPOINT: &str =
    "https://github.com/Xiao215/openvideo/releases/latest/download/latest.json";
#[cfg(desktop)]
const BETA_UPDATER_ENDPOINT: &str =
    "https://github.com/Xiao215/openvideo/releases/download/beta/latest.json";

#[cfg(desktop)]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelUpdateMeta {
    version: String,
    current_version: String,
    date: Option<String>,
    body: Option<String>,
    channel: String,
}

#[cfg(desktop)]
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data")]
enum UpdateDownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started { content_length: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Progress { chunk_length: usize },
    Finished,
}

#[cfg(desktop)]
struct StagedUpdate {
    channel: String,
    update: tauri_plugin_updater::Update,
    bytes: Option<Vec<u8>>,
}

#[cfg(desktop)]
#[derive(Default)]
struct StagedUpdateState(Mutex<Option<StagedUpdate>>);

#[derive(Debug, Clone, Serialize)]
struct ReferenceChapter {
    title: String,
    start_time: f64,
    end_time: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceVideoAnalysis {
    ok: bool,
    url: String,
    title: Option<String>,
    uploader: Option<String>,
    #[serde(rename = "duration_sec")]
    duration_sec: Option<f64>,
    tags: Option<Vec<String>>,
    chapters: Option<Vec<ReferenceChapter>>,
    description: Option<String>,
    thumbnail_data_url: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalReferenceAnalysisResponse {
    ok: bool,
    fingerprint: video_core::reference::ReferenceVideoFingerprint,
    contact_sheet_data_url: Option<String>,
}

/// Ensure GUI-launched desktop apps on macOS/Linux can locate Homebrew and user CLI tools
/// such as `ffmpeg`, `ffprobe`, and `yt-dlp`.
fn ensure_tool_path() {
    #[cfg(unix)]
    {
        let mut extra_dirs: Vec<String> = vec![
            "/opt/homebrew/bin".to_string(),
            "/opt/homebrew/sbin".to_string(),
            "/usr/local/bin".to_string(),
            "/opt/local/bin".to_string(),
            "/usr/bin".to_string(),
            "/bin".to_string(),
        ];
        if let Ok(home) = std::env::var("HOME") {
            extra_dirs.push(format!("{home}/.local/bin"));
            extra_dirs.push(format!("{home}/.cargo/bin"));
        }
        let current = std::env::var("PATH").unwrap_or_default();
        let mut parts: Vec<String> = current
            .split(':')
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect();
        for dir in extra_dirs {
            if !parts.iter().any(|p| p == &dir) && Path::new(&dir).is_dir() {
                parts.push(dir);
            }
        }
        let merged = parts.join(":");
        // Called once on the main thread before Tauri spawns commands.
        unsafe {
            std::env::set_var("PATH", merged);
        }
    }
}

fn command_available(bin: &str, arg: &str) -> bool {
    Command::new(bin)
        .arg(arg)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn projects_root_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(videos) = app.path().video_dir() {
        return videos.join("OpenVideo Projects");
    }
    if let Ok(data) = app.path().app_data_dir() {
        return data.join("projects");
    }
    std::env::temp_dir().join("OpenVideo Projects")
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn next_unique_asset_id(existing_assets: &[MediaAsset], prefix: &str) -> String {
    let existing: HashSet<&str> = existing_assets.iter().map(|a| a.id.as_str()).collect();
    let mut n = existing_assets
        .iter()
        .filter(|a| a.id.starts_with(prefix))
        .count()
        + 1;
    while existing.contains(format!("{prefix}{n:02}").as_str()) {
        n += 1;
    }
    format!("{prefix}{n:02}")
}

fn list_projects_in(root: &Path) -> Vec<ProjectSummary> {
    let mut found = Vec::new();
    let Ok(entries) = fs::read_dir(root) else {
        return found;
    };
    for entry in entries.flatten() {
        let pdir = entry.path();
        let is_vproj = pdir
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.ends_with(".vproj"))
            .unwrap_or(false);
        if !is_vproj || !pdir.is_dir() {
            continue;
        }
        if let Ok(proj) = load_project(&pdir) {
            let pfile = pdir.join("project.json");
            let updated_at = fs::metadata(&pfile)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let tl = proj
                .branches
                .get(&proj.active_branch)
                .or_else(|| proj.branches.values().next());
            let mut duration_sec: f64 = 0.0;
            let mut clip_count: usize = 0;
            let mut overlay_count: usize = 0;
            let mut width: u32 = 1920;
            let mut height: u32 = 1080;
            let mut fps: u32 = 30;
            let thumbs_dir = pdir.join("thumbs");
            let poster_path = thumbs_dir.join("poster.jpg");
            let has_poster = fs::symlink_metadata(&thumbs_dir)
                .ok()
                .map(|m| !m.file_type().is_symlink() && m.is_dir())
                .unwrap_or(false)
                && fs::symlink_metadata(&poster_path)
                    .ok()
                    .map(|m| !m.file_type().is_symlink() && m.is_file() && m.len() > 0)
                    .unwrap_or(false);
            let mut thumb_path: Option<String> = if has_poster {
                Some(poster_path.to_string_lossy().to_string())
            } else {
                None
            };

            if let Some(tl) = tl {
                clip_count = tl.video_clips.len();
                overlay_count = tl.overlays.len();
                width = tl.width;
                height = tl.height;
                fps = tl.fps;
                for c in &tl.video_clips {
                    let end = c.timeline_start + c.duration;
                    if end > duration_sec {
                        duration_sec = end;
                    }
                }
                for ov in &tl.overlays {
                    let end = ov.timeline_start + ov.duration;
                    if end > duration_sec {
                        duration_sec = end;
                    }
                }
                if duration_sec <= 0.0 {
                    for a in &tl.audio_clips {
                        let end = a.timeline_start + a.duration;
                        if end > duration_sec {
                            duration_sec = end;
                        }
                    }
                }
                if thumb_path.is_none() {
                    let mut v1_clips: Vec<_> =
                        tl.video_clips.iter().filter(|c| c.track == 1).collect();
                    v1_clips.sort_by(|a, b| {
                        a.timeline_start
                            .partial_cmp(&b.timeline_start)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    });
                    let mut other_clips: Vec<_> =
                        tl.video_clips.iter().filter(|c| c.track != 1).collect();
                    other_clips.sort_by(|a, b| {
                        a.timeline_start
                            .partial_cmp(&b.timeline_start)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    });
                    for c in v1_clips.into_iter().chain(other_clips) {
                        if let Some(asset) = proj.assets.iter().find(|a| a.id == c.asset_id) {
                            if !asset.thumb_path.is_empty() && Path::new(&asset.thumb_path).exists()
                            {
                                thumb_path = Some(asset.thumb_path.clone());
                                break;
                            }
                            if let Some(kf) = asset.keyframes.iter().find(|k| {
                                !k.thumb_path.is_empty() && Path::new(&k.thumb_path).exists()
                            }) {
                                thumb_path = Some(kf.thumb_path.clone());
                                break;
                            }
                        }
                    }
                }
            }
            // For pure-motion projects that haven't saved thumbs/poster.jpg yet, reuse a rendered
            // frame from review_frames/ if present (preferring frame _1/_2 over _0 fade-in).
            if thumb_path.is_none() && overlay_count > 0 {
                let review_dir = pdir.join("review_frames");
                let review_entries = fs::symlink_metadata(&review_dir)
                    .ok()
                    .filter(|m| !m.file_type().is_symlink() && m.is_dir())
                    .and_then(|_| fs::read_dir(&review_dir).ok());
                if let Some(rd) = review_entries {
                    let mut frames: Vec<(String, PathBuf, u128)> = rd
                        .flatten()
                        .filter_map(|ent| {
                            let path = ent.path();
                            let name = ent.file_name().to_string_lossy().to_string();
                            let low = name.to_ascii_lowercase();
                            if !(low.ends_with(".jpg")
                                || low.ends_with(".jpeg")
                                || low.ends_with(".png"))
                            {
                                return None;
                            }
                            let meta = fs::symlink_metadata(&path).ok()?;
                            if meta.file_type().is_symlink()
                                || !meta.is_file()
                                || meta.len() == 0
                            {
                                return None;
                            }
                            let mtime = meta
                                .modified()
                                .ok()
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis())
                                .unwrap_or(0);
                            Some((name, path, mtime))
                        })
                        .collect();
                    frames.sort_by_key(|a| std::cmp::Reverse(a.2));
                    if !frames.is_empty() {
                        let preferred = frames
                            .iter()
                            .find(|(name, _, _)| {
                                let low = name.to_ascii_lowercase();
                                low.ends_with("_1.jpg")
                                    || low.ends_with("_1.jpeg")
                                    || low.ends_with("_1.png")
                                    || low.ends_with("_2.jpg")
                                    || low.ends_with("_2.jpeg")
                                    || low.ends_with("_2.png")
                            })
                            .or_else(|| frames.first());
                        if let Some((_, p, _)) = preferred {
                            thumb_path = Some(p.to_string_lossy().to_string());
                        }
                    }
                }
            }
            // Only fall back to an unused bin asset when the timeline has neither video clips
            // nor motion/title overlays. Never show an unused/pasted screenshot as the poster
            // for a pure-motion project.
            if thumb_path.is_none() && clip_count == 0 && overlay_count == 0 {
                let visual_candidates: Vec<&MediaAsset> = proj
                    .assets
                    .iter()
                    .filter(|asset| {
                        !matches!(asset.kind, MediaKind::Audio | MediaKind::Data)
                            && !asset.signals.culled
                            && ((!asset.thumb_path.is_empty()
                                && Path::new(&asset.thumb_path).exists())
                                || asset.keyframes.iter().any(|k| {
                                    !k.thumb_path.is_empty() && Path::new(&k.thumb_path).exists()
                                }))
                    })
                    .collect();
                let is_likely_chat_ui = |asset: &&MediaAsset| {
                    asset.signals.tags.iter().any(|t| {
                        let low = t.to_ascii_lowercase();
                        low == "chat-input" || low == "screen-capture"
                    })
                };
                let picked = visual_candidates
                    .iter()
                    .find(|a| !is_likely_chat_ui(a))
                    .or_else(|| visual_candidates.first())
                    .copied();
                if let Some(asset) = picked {
                    if !asset.thumb_path.is_empty() && Path::new(&asset.thumb_path).exists() {
                        thumb_path = Some(asset.thumb_path.clone());
                    } else if let Some(kf) = asset.keyframes.iter().find(|k| {
                        !k.thumb_path.is_empty() && Path::new(&k.thumb_path).exists()
                    }) {
                        thumb_path = Some(kf.thumb_path.clone());
                    }
                }
            }

            let thumb_updated_at = thumb_path.as_deref().and_then(|tp| {
                fs::metadata(tp)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
            });

            found.push(ProjectSummary {
                name: proj.name,
                project_dir: pdir.to_string_lossy().to_string(),
                asset_count: proj.assets.len(),
                clip_count,
                overlay_count,
                has_poster,
                duration_sec: (duration_sec * 10.0).round() / 10.0,
                width,
                height,
                fps,
                branch_count: proj.branches.len().max(1),
                updated_at,
                thumb_path,
                thumb_updated_at,
            });
        }
    }
    found.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
    found
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Failed creating {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("Failed reading {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let ty = entry.file_type().map_err(|e| e.to_string())?;
        let dst_path = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_path)?;
        } else if ty.is_file() {
            fs::copy(entry.path(), &dst_path)
                .map_err(|e| format!("Failed copying {}: {e}", entry.path().display()))?;
        }
    }
    Ok(())
}

#[tauri::command]
fn rename_project(project_dir: String, name: String) -> Result<Project, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Project name cannot be empty".to_string());
    }
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    proj.name = trimmed.to_string();
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(proj)
}

fn duplicate_project_blocking(
    root: PathBuf,
    project_dir: String,
    name: Option<String>,
) -> Result<Project, String> {
    let src_dir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&src_dir).map_err(|e| e.to_string())?;
    let copy_name = name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{} Copy", proj.name));
    let slug: String = copy_name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect::<String>()
        .trim_matches('_')
        .to_string();
    let safe_slug = if slug.is_empty() {
        "project_copy".to_string()
    } else {
        slug
    };
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dst_dir = root.join(format!("{safe_slug}_{ts}.vproj"));
    copy_dir_recursive(&src_dir, &dst_dir)?;

    let src_prefix = src_dir.to_string_lossy().to_string();
    let dst_prefix = dst_dir.to_string_lossy().to_string();
    let rewrite = |val: &str| -> String {
        if val == src_prefix
            || val.starts_with(&format!("{src_prefix}/"))
            || val.starts_with(&format!("{src_prefix}\\"))
        {
            format!("{dst_prefix}{}", &val[src_prefix.len()..])
        } else {
            val.to_string()
        }
    };
    proj.name = copy_name;
    proj.project_dir = dst_prefix.clone();
    proj.root_dir = rewrite(&proj.root_dir);
    for asset in &mut proj.assets {
        asset.path = rewrite(&asset.path);
        if !asset.proxy_path.is_empty() {
            asset.proxy_path = rewrite(&asset.proxy_path);
        }
        if !asset.thumb_path.is_empty() {
            asset.thumb_path = rewrite(&asset.thumb_path);
        }
        for kf in &mut asset.keyframes {
            if !kf.thumb_path.is_empty() {
                kf.thumb_path = rewrite(&kf.thumb_path);
            }
        }
    }
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(proj)
}

#[tauri::command]
async fn duplicate_project(
    app: tauri::AppHandle,
    project_dir: String,
    name: Option<String>,
) -> Result<Project, String> {
    let root = projects_root_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        duplicate_project_blocking(root, project_dir, name)
    })
    .await
    .map_err(|e| format!("Duplicate project task failed: {e}"))?
}

#[tauri::command]
fn delete_project(app: tauri::AppHandle, project_dir: String) -> Result<(), String> {
    let target = fs::canonicalize(&project_dir)
        .map_err(|e| format!("Invalid project directory: {e}"))?;
    let root = fs::canonicalize(projects_root_dir(&app))
        .map_err(|e| format!("Invalid projects root: {e}"))?;
    let is_vproj = target
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.ends_with(".vproj"))
        .unwrap_or(false);
    if target.parent() != Some(root.as_path()) || !is_vproj || !target.join("project.json").is_file() {
        return Err("Only managed .vproj projects can be deleted".to_string());
    }
    fs::remove_dir_all(&target).map_err(|e| format!("Failed to delete project: {e}"))?;
    Ok(())
}

#[derive(Debug, Clone, serde::Deserialize)]
struct SfxCueInput {
    time_sec: f64,
    kind: String,
    #[serde(default)]
    pitch: Option<f64>,
    #[serde(default)]
    gain: Option<f64>,
    #[serde(default)]
    duration_sec: Option<f64>,
    #[serde(default)]
    pan: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
struct SynthesizeSfxResponse {
    ok: bool,
    asset: MediaAsset,
    project: Project,
    duration_sec: f64,
    cue_count: usize,
}

fn sfx_next_rng(state: &mut u32) -> f64 {
    *state = state.wrapping_add(0x6d2b79f5);
    let mut t = (*state ^ (*state >> 15)).wrapping_mul(1 | *state);
    t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
    ((t ^ (t >> 14)) as f64) / 4294967296.0
}

fn sfx_one_pole_lp(buf: &mut [f32], cutoff_hz: f64, sr: f64) {
    let rc = 1.0 / (2.0 * std::f64::consts::PI * cutoff_hz.max(20.0));
    let dt = 1.0 / sr;
    let alpha = (dt / (rc + dt)) as f32;
    let mut y = 0.0f32;
    for s in buf.iter_mut() {
        y += alpha * (*s - y);
        *s = y;
    }
}

fn sfx_one_pole_hp(buf: &mut [f32], cutoff_hz: f64, sr: f64) {
    let rc = 1.0 / (2.0 * std::f64::consts::PI * cutoff_hz.max(20.0));
    let dt = 1.0 / sr;
    let alpha = (rc / (rc + dt)) as f32;
    let mut y = 0.0f32;
    let mut prev_x = 0.0f32;
    for s in buf.iter_mut() {
        let x = *s;
        y = alpha * (y + x - prev_x);
        prev_x = x;
        *s = y;
    }
}

fn finite_or(val: Option<f64>, fallback: f64) -> f64 {
    val.filter(|v| v.is_finite()).unwrap_or(fallback)
}

fn clamp_sfx_time(raw: f64) -> f64 {
    if raw.is_finite() {
        raw.clamp(0.0, 300.0)
    } else {
        0.0
    }
}

fn render_sfx_cue_mono(cue: &SfxCueInput, seed_idx: usize, sr: f64) -> Vec<f32> {
    let kind = cue.kind.trim().to_lowercase();
    let pitch = finite_or(cue.pitch, 1.0).clamp(0.35, 3.0);
    let gain = finite_or(cue.gain, 0.85).clamp(0.05, 1.5);
    let safe_time = clamp_sfx_time(cue.time_sec);
    let mut rng_state = 1337u32
        .wrapping_add((seed_idx as u32).wrapping_mul(7919))
        .wrapping_add((safe_time * 1000.0) as u32);
    let default_dur = match kind.as_str() {
        "room_tone" => 3.0,
        "riser" | "swell" => 1.4,
        "chime" | "resolve" => 1.15,
        "whoosh" | "wipe" => 0.38,
        "page_turn" => 0.28,
        "thump" | "sub_hit" => 0.42,
        "bounce" | "boing" => 0.28,
        "shutter" => 0.14,
        "pop" | "morph" => 0.16,
        "glitch" => 0.14,
        _ => 0.075,
    };
    let max_cue_dur = if kind == "room_tone" { 30.0 } else { 4.0 };
    let dur = finite_or(cue.duration_sec, default_dur).clamp(0.03, max_cue_dur);
    let n = ((dur * sr).round() as usize).max(1);
    let mut out = vec![0.0f32; n];
    let tau = 2.0 * std::f64::consts::PI;

    match kind.as_str() {
        "bounce" | "boing" => {
            let (mut ph1, mut ph2) = (0.0f64, 0.0f64);
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                let u = t / dur;
                let f0 = (115.0 + 165.0 * (1.0 - (-t * 28.0).exp()) * (-t * 3.5).exp()) * pitch;
                ph1 += tau * f0 / sr;
                ph2 += tau * f0 * 2.02 / sr;
                let env = (t / 0.004).min(1.0) * (-t * 14.5).exp() * (1.0 - u * 0.25);
                let click = if t < 0.012 {
                    (sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * (-t * 260.0).exp() * 0.28
                } else {
                    0.0
                };
                let body = ph1.sin() * 0.78 + ph2.sin() * 0.22 * (-t * 22.0).exp();
                *slot = ((body * env + click) * gain) as f32;
            }
        }
        "thump" | "sub_hit" => {
            let mut ph = 0.0f64;
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                let f0 = (38.0 + 130.0 * (-t * 26.0).exp()) * pitch;
                ph += tau * f0 / sr;
                let env = (t / 0.004).min(1.0) * (-t * 8.5).exp();
                let punch = if t < 0.018 {
                    (sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * (-t * 180.0).exp() * 0.22
                } else {
                    0.0
                };
                *slot = (((ph.sin() * 1.35).tanh() * env * 0.85 + punch) * gain) as f32;
            }
        }
        "pop" | "morph" => {
            let (mut ph1, mut ph2) = (0.0f64, 0.0f64);
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                let f0 = (260.0 + 440.0 * (-t * 42.0).exp()) * pitch;
                ph1 += tau * f0 / sr;
                ph2 += tau * f0 * 2.756 / sr;
                let env = (t / 0.003).min(1.0) * (-t * 26.0).exp();
                *slot = ((ph1.sin() * 0.8 + ph2.sin() * 0.2 * (-t * 50.0).exp()) * env * gain) as f32;
            }
        }
        "tick" | "click" => {
            let (mut ph1, mut ph2) = (0.0f64, 0.0f64);
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                let f0 = 980.0 * pitch;
                ph1 += tau * f0 / sr;
                ph2 += tau * f0 * 2.41 / sr;
                let env = (t / 0.0012).min(1.0) * (-t * 85.0).exp();
                let snap = if t < 0.005 {
                    (sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * (-t * 520.0).exp() * 0.35
                } else {
                    0.0
                };
                *slot = (((ph1.sin() * 0.72 + ph2.sin() * 0.28) * env + snap) * gain) as f32;
            }
        }
        "key_tap" | "ui_click" => {
            let mut ph = 0.0f64;
            let base = if kind == "key_tap" { 640.0 } else { 1280.0 } * pitch;
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                ph += tau * base / sr;
                let env = (t / 0.001).min(1.0) * (-t * 115.0).exp();
                let click = (sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * (-t * 320.0).exp() * 0.55;
                *slot = ((ph.sin() * 0.45 * env + click * 0.55) * gain) as f32;
            }
            sfx_one_pole_hp(&mut out, 220.0, sr);
        }
        "whoosh" | "wipe" => {
            let mut noise = vec![0.0f32; n];
            for (i, slot) in noise.iter_mut().enumerate() {
                let u = i as f64 / n as f64;
                let env = (std::f64::consts::PI * u.powf(0.85)).sin();
                *slot = ((sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * env * env) as f32;
            }
            sfx_one_pole_lp(&mut noise, 1800.0 * pitch, sr);
            sfx_one_pole_hp(&mut noise, 180.0 * pitch, sr);
            let mut ph = 0.0f64;
            for (i, slot) in out.iter_mut().enumerate() {
                let u = i as f64 / n as f64;
                let f0 = (140.0 + 280.0 * (std::f64::consts::PI * u).sin()) * pitch;
                ph += tau * f0 / sr;
                let env = (std::f64::consts::PI * u).sin();
                *slot = ((noise[i] as f64 * 1.45 + ph.sin() * 0.14 * env * env) * gain) as f32;
            }
        }
        "riser" | "swell" => {
            let mut noise = vec![0.0f32; n];
            for (i, slot) in noise.iter_mut().enumerate() {
                let u = i as f64 / n as f64;
                let env = u.powf(1.8) * if u > 0.92 { (1.0 - u) / 0.08 } else { 1.0 };
                *slot = ((sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * env) as f32;
            }
            sfx_one_pole_lp(&mut noise, 2400.0 * pitch, sr);
            sfx_one_pole_hp(&mut noise, 260.0, sr);
            let (mut p1, mut p2, mut p3) = (0.0f64, 0.0f64, 0.0f64);
            for (i, slot) in out.iter_mut().enumerate() {
                let u = i as f64 / n as f64;
                let env = u.powf(1.5) * if u > 0.93 { (1.0 - u) / 0.07 } else { 1.0 };
                let base = (130.0 + 390.0 * u * u) * pitch;
                p1 += tau * base / sr;
                p2 += tau * base * 1.5 / sr;
                p3 += tau * base * 2.01 / sr;
                let tonal = (p1.sin() * 0.45 + p2.sin() * 0.3 + p3.sin() * 0.2) * env;
                *slot = ((tonal * 0.6 + noise[i] as f64 * 0.85) * gain) as f32;
            }
        }
        "chime" | "resolve" => {
            let freqs = [329.63 * pitch, 493.88 * pitch, 659.25 * pitch, 739.99 * pitch];
            let mut phases = [0.0f64; 4];
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                let attack = (t / 0.012).min(1.0);
                let decay = (-t * 3.1).exp();
                let mut sum = 0.0f64;
                for k in 0..4 {
                    phases[k] += tau * freqs[k] / sr;
                    let w = if k == 0 { 0.4 } else { 0.22 };
                    sum += phases[k].sin() * w * (-t * (2.6 + k as f64 * 0.65)).exp();
                }
                *slot = (sum * attack * decay * gain) as f32;
            }
        }
        "shutter" => {
            // Mechanical DSLR/film camera shutter double-click (curtain open + close ~38ms later)
            let click2_t = (dur * 0.45).min(0.038);
            let (mut p1, mut p2) = (0.0f64, 0.0f64);
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                p1 += tau * 1650.0 * pitch / sr;
                p2 += tau * 2280.0 * pitch / sr;
                let e1 = (t / 0.0008).min(1.0) * (-t * 145.0).exp();
                let t2 = (t - click2_t).max(0.0);
                let e2 = if t >= click2_t {
                    (t2 / 0.0008).min(1.0) * (-t2 * 165.0).exp() * 0.78
                } else {
                    0.0
                };
                let noise = (sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * (e1 * 0.65 + e2 * 0.55);
                let metal = p1.sin() * e1 * 0.32 + p2.sin() * e2 * 0.28;
                *slot = ((noise + metal) * gain) as f32;
            }
            sfx_one_pole_hp(&mut out, 380.0, sr);
        }
        "page_turn" => {
            // Organic textured paper / card flip rustle with dual-peak friction envelope
            let mut noise = vec![0.0f32; n];
            for (i, slot) in noise.iter_mut().enumerate() {
                let u = i as f64 / n as f64;
                let env = (std::f64::consts::PI * u).sin()
                    * (0.65 + 0.35 * (std::f64::consts::PI * 3.0 * u).sin());
                *slot = ((sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * env) as f32;
            }
            sfx_one_pole_lp(&mut noise, 3400.0 * pitch, sr);
            sfx_one_pole_hp(&mut noise, 480.0 * pitch, sr);
            for (slot, sample) in out.iter_mut().zip(noise.iter()) {
                *slot = (*sample as f64 * 0.92 * gain) as f32;
            }
        }
        "room_tone" => {
            // Ultra-subtle warm studio room ambience bed (-34 dBFS nominal) so graphic cuts never sit in sterile silence
            let mut noise = vec![0.0f32; n];
            let fade_sec = (dur * 0.25).clamp(0.02, 0.45);
            for (i, slot) in noise.iter_mut().enumerate() {
                let t = i as f64 / sr;
                let fade_in = (t / fade_sec).min(1.0);
                let fade_out = ((dur - t) / fade_sec).min(1.0);
                *slot = ((sfx_next_rng(&mut rng_state) * 2.0 - 1.0) * fade_in * fade_out) as f32;
            }
            sfx_one_pole_lp(&mut noise, 420.0 * pitch, sr);
            sfx_one_pole_hp(&mut noise, 55.0, sr);
            for (slot, sample) in out.iter_mut().zip(noise.iter()) {
                *slot = (*sample as f64 * 0.032 * gain) as f32;
            }
        }
        "glitch" => {
            let step = ((sr / 900.0) / pitch).round().max(12.0) as usize;
            let mut held = 0.0f64;
            for (i, slot) in out.iter_mut().enumerate() {
                let u = i as f64 / n as f64;
                if i % step == 0 {
                    let v = sfx_next_rng(&mut rng_state) * 2.0 - 1.0;
                    held = if sfx_next_rng(&mut rng_state) > 0.35 { v } else { v * 0.15 };
                }
                *slot = (held * (std::f64::consts::PI * u).sin() * 0.65 * gain) as f32;
            }
            sfx_one_pole_hp(&mut out, 320.0, sr);
        }
        _ => {
            let mut ph = 0.0f64;
            for (i, slot) in out.iter_mut().enumerate() {
                let t = i as f64 / sr;
                let f0 = (320.0 + 240.0 * (-t * 35.0).exp()) * pitch;
                ph += tau * f0 / sr;
                *slot = (ph.sin() * (t / 0.003).min(1.0) * (-t * 24.0).exp() * gain) as f32;
            }
        }
    }
    out
}

/// Lightweight stereo early-reflection room glue (4 prime-length damped comb taps)
/// matching `applyStereoRoomGlue` in `apps/desktop/server/sfxSynth.mjs`.
fn apply_stereo_room_glue(left: &mut [f32], right: &mut [f32], wet_amount: f64) {
    let wet = if wet_amount.is_finite() {
        wet_amount.clamp(0.0, 0.55) as f32
    } else {
        0.0
    };
    if wet <= 0.005 {
        return;
    }
    const DELAYS_L: [usize; 4] = [677, 1117, 1699, 2381];
    const DELAYS_R: [usize; 4] = [733, 1213, 1789, 2503];
    const GAINS: [f32; 4] = [0.42, 0.34, 0.26, 0.19];
    const DAMP: f32 = 0.38;
    let len = left.len().min(right.len());
    let mut wet_l = vec![0.0f32; len];
    let mut wet_r = vec![0.0f32; len];

    for ((&d_l, &d_r), &g) in DELAYS_L.iter().zip(DELAYS_R.iter()).zip(GAINS.iter()) {
        let mut lp_l = 0.0f32;
        let mut lp_r = 0.0f32;
        for i in 0..len {
            let src_l = if i >= d_l {
                left[i - d_l] + wet_l[i - d_l] * 0.32
            } else {
                0.0
            };
            let src_r = if i >= d_r {
                right[i - d_r] + wet_r[i - d_r] * 0.32
            } else {
                0.0
            };
            lp_l += (src_l - lp_l) * (1.0 - DAMP);
            lp_r += (src_r - lp_r) * (1.0 - DAMP);
            wet_l[i] += (lp_l * 0.8 + lp_r * 0.2) * g;
            wet_r[i] += (lp_r * 0.8 + lp_l * 0.2) * g;
        }
    }

    for (((l, r), wl), wr) in left
        .iter_mut()
        .zip(right.iter_mut())
        .zip(wet_l.iter())
        .zip(wet_r.iter())
    {
        *l += *wl * wet;
        *r += *wr * wet;
    }
}

fn synthesize_sfx_blocking(
    project_dir: String,
    name: Option<String>,
    duration_sec: Option<f64>,
    room_reverb: Option<f64>,
    cues: Vec<SfxCueInput>,
) -> Result<SynthesizeSfxResponse, String> {
    if cues.is_empty() {
        return Err("synthesize_sfx requires at least one cue".to_string());
    }
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let sr = 48_000.0f64;
    let reverb_wet = finite_or(room_reverb, 0.14).clamp(0.0, 0.55);
    let mut sorted = cues;
    sorted.truncate(128);
    for c in &mut sorted {
        c.time_sec = clamp_sfx_time(c.time_sec);
    }
    sorted.sort_by(|a, b| {
        a.time_sec
            .partial_cmp(&b.time_sec)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let rendered: Vec<(&SfxCueInput, Vec<f32>)> = sorted
        .iter()
        .enumerate()
        .map(|(i, c)| (c, render_sfx_cue_mono(c, i, sr)))
        .collect();

    let tail_pad = if reverb_wet > 0.02 { 0.45 } else { 0.15 };
    let mut max_end = finite_or(duration_sec, 0.0).clamp(0.0, 300.0).max(0.5);
    for (c, mono) in &rendered {
        let end = clamp_sfx_time(c.time_sec) + mono.len() as f64 / sr + tail_pad;
        if end.is_finite() && end > max_end {
            max_end = end;
        }
    }
    max_end = ((max_end * 10.0).ceil() / 10.0).clamp(0.5, 300.0);
    let total_samples = ((max_end * sr).round() as usize).max(24_000);
    let mut left = vec![0.0f32; total_samples];
    let mut right = vec![0.0f32; total_samples];

    for (c, mono) in &rendered {
        let start_idx = (clamp_sfx_time(c.time_sec) * sr).round() as usize;
        if start_idx >= total_samples {
            continue;
        }
        let pan = finite_or(c.pan, 0.0).clamp(-1.0, 1.0);
        let angle = (pan + 1.0) * std::f64::consts::FRAC_PI_4;
        let g_l = angle.cos() as f32;
        let g_r = angle.sin() as f32;
        for (i, sample) in mono.iter().enumerate() {
            let Some(dst) = start_idx.checked_add(i) else {
                break;
            };
            if dst >= total_samples {
                break;
            }
            left[dst] += *sample * g_l;
            right[dst] += *sample * g_r;
        }
    }

    apply_stereo_room_glue(&mut left, &mut right, reverb_wet);

    let audio_dir = pdir.join("audio");
    fs::create_dir_all(&audio_dir).map_err(|e| e.to_string())?;
    let raw_slug = name.unwrap_or_else(|| "motion_sfx".to_string());
    let slug: String = raw_slug
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect::<String>()
        .trim_matches('_')
        .chars()
        .take(36)
        .collect();
    let safe_slug = if slug.is_empty() { "motion_sfx".to_string() } else { slug };
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let filename = format!("{safe_slug}_{ts}.wav");
    let out_path = audio_dir.join(&filename);

    let data_size = (total_samples * 4) as u32;
    let mut wav = Vec::with_capacity(44 + data_size as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_size).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&48_000u32.to_le_bytes());
    wav.extend_from_slice(&(48_000u32 * 4).to_le_bytes());
    wav.extend_from_slice(&4u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    for i in 0..total_samples {
        let l = (left[i] * 0.94).tanh().clamp(-1.0, 1.0);
        let r = (right[i] * 0.94).tanh().clamp(-1.0, 1.0);
        wav.extend_from_slice(&((l * 32767.0).round() as i16).to_le_bytes());
        wav.extend_from_slice(&((r * 32767.0).round() as i16).to_le_bytes());
    }
    fs::write(&out_path, wav).map_err(|e| e.to_string())?;

    let dur_rounded = ((total_samples as f64 / sr) * 100.0).round() / 100.0;
    let asset_id = next_unique_asset_id(&proj.assets, "a_sfx_");
    let beats: Vec<f64> = sorted.iter().map(|c| c.time_sec.max(0.0)).collect();
    let asset = MediaAsset {
        id: asset_id,
        path: out_path.to_string_lossy().to_string(),
        filename,
        kind: MediaKind::Audio,
        width: 0,
        height: 0,
        duration_sec: dur_rounded,
        fps: 0.0,
        has_audio: true,
        proxy_path: String::new(),
        thumb_path: String::new(),
        keyframes: Vec::new(),
        captured_at: None,
        data_preview: None,
        scene_config: None,
        attribution: None,
        signals: AssetSignals {
            sharpness: 100.0,
            brightness: 0.5,
            contrast: 0.5,
            saturation: 0.5,
            quality_score: 100.0,
            orientation: video_core::schema::Orientation::Landscape,
            scene_group: 0,
            culled: false,
            cull_reason: None,
            dominant_hex: "#a855f7".to_string(),
            beats,
            bpm: None,
            energy_curve: Vec::new(),
            speech_segments: Vec::new(),
            transcript: None,
            transcript_words: Vec::new(),
            visual_caption: Some(format!(
                "Procedural Motion SFX ({} synced cues, {:.1}s)",
                sorted.len(),
                dur_rounded
            )),
            tags: vec![
                "audio".to_string(),
                "sfx".to_string(),
                "motion_sfx".to_string(),
                "foley".to_string(),
            ],
            ..Default::default()
        },
    };
    proj.assets.push(asset.clone());
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(SynthesizeSfxResponse {
        ok: true,
        asset,
        project: proj,
        duration_sec: dur_rounded,
        cue_count: sorted.len(),
    })
}

#[tauri::command]
async fn synthesize_sfx(
    project_dir: String,
    name: Option<String>,
    duration_sec: Option<f64>,
    room_reverb: Option<f64>,
    cues: Vec<SfxCueInput>,
) -> Result<SynthesizeSfxResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        synthesize_sfx_blocking(project_dir, name, duration_sec, room_reverb, cues)
    })
    .await
    .map_err(|e| format!("SFX synthesis task failed: {e}"))?
}

#[tauri::command]
async fn get_health(app: tauri::AppHandle) -> Result<HealthResponse, String> {
    let root = projects_root_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let projects = list_projects_in(&root);
        let ffmpeg_available =
            command_available("ffmpeg", "-version") && command_available("ffprobe", "-version");
        let yt_dlp_available = command_available("yt-dlp", "--version");
        HealthResponse {
            ok: true,
            default_project_dir: None,
            projects,
            ffmpeg_available,
            yt_dlp_available,
        }
    })
    .await
    .map_err(|e| format!("Health check task failed: {e}"))
}

#[tauri::command]
fn create_blank_project(
    app: tauri::AppHandle,
    name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<u32>,
) -> Result<Project, String> {
    let raw_name = name
        .unwrap_or_else(|| "Untitled Cut".to_string())
        .trim()
        .to_string();
    let display_name = if raw_name.is_empty() {
        "Untitled Cut".to_string()
    } else {
        raw_name
    };
    let mut slug: String = display_name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    while slug.contains("__") {
        slug = slug.replace("__", "_");
    }
    let slug = slug.trim_matches('_');
    let slug = if slug.is_empty() { "untitled" } else { slug };

    let root = projects_root_dir(&app);
    let project_dir = root.join(format!("{slug}_{}.vproj", now_millis()));
    let uploads_dir = project_dir.join("uploads");
    let exports_dir = project_dir.join("exports");
    fs::create_dir_all(&uploads_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&exports_dir).map_err(|e| e.to_string())?;

    let mut project = Project::new(
        display_name,
        uploads_dir.to_string_lossy().to_string(),
        project_dir.to_string_lossy().to_string(),
    );
    if let Some(tl) = project.active_timeline_mut() {
        if let Some(w) = width.filter(|&v| v > 0) {
            tl.width = w;
        }
        if let Some(h) = height.filter(|&v| v > 0) {
            tl.height = h;
        }
        tl.fps = fps.map(|v| v.clamp(24, 60)).unwrap_or(30);
    }
    save_project(&project).map_err(|e| e.to_string())?;
    Ok(project)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn index_folder(
    app: tauri::AppHandle,
    root_dir: String,
    project_dir: Option<String>,
    name: Option<String>,
    min_name: Option<String>,
    max_files: Option<usize>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<u32>,
) -> Result<Project, String> {
    let trimmed_root = root_dir.trim();
    if trimmed_root.is_empty() {
        return Err("Missing media folder path".to_string());
    }
    if has_path_traversal(trimmed_root) {
        return Err("Path traversal ('..') is not allowed in media folder path".to_string());
    }
    let expanded_root = expand_home_path(trimmed_root);
    if is_blocked_sensitive_path(&expanded_root) {
        return Err("Access to sensitive directory is blocked".to_string());
    }
    let root_path = resolve_real_path_safe(&expanded_root);
    if is_blocked_sensitive_path(&root_path) {
        return Err("Access to sensitive directory is blocked".to_string());
    }

    let out_dir = match project_dir.filter(|s| !s.trim().is_empty()) {
        Some(p) => validate_safe_project_dir(&p, false)?,
        None => {
            let folder_name = root_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("project");
            projects_root_dir(&app).join(format!("{folder_name}.vproj"))
        }
    };
    let opts = IndexOptions {
        min_filename: min_name,
        max_files,
        include_audio: true,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut project =
            index_project_folder(root_path.as_path(), out_dir.as_path(), name, &opts)
                .map_err(|e| e.to_string())?;
        let mut modified = false;
        if let Some(tl) = project.active_timeline_mut() {
            if let Some(w) = width.filter(|&v| v >= 320) {
                tl.width = w;
                modified = true;
            }
            if let Some(h) = height.filter(|&v| v >= 320) {
                tl.height = h;
                modified = true;
            }
            if let Some(f) = fps {
                tl.fps = f.clamp(24, 60);
                modified = true;
            }
        }
        if modified {
            save_project(&project).map_err(|e| e.to_string())?;
        }
        Ok(project)
    })
    .await
    .map_err(|e| format!("Index folder task failed: {e}"))?
}

#[tauri::command]
fn open_project(project_dir: String) -> Result<Project, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    load_project(pdir.as_path()).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_project(project: Project) -> Result<(), String> {
    let _ = validate_safe_project_dir(&project.project_dir, false)?;
    save_project(&project).map_err(|e| e.to_string())
}

const MAX_BASE64_FILE_BYTES: u64 = 25 * 1024 * 1024;
const ALLOWED_BASE64_IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif"];

#[tauri::command]
fn read_file_base64(path: String) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Missing file path".to_string());
    }
    let raw_path = PathBuf::from(trimmed);
    if is_blocked_sensitive_path(&raw_path) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    let canonical = fs::canonicalize(&raw_path)
        .map_err(|e| format!("Failed to resolve {trimmed}: {e}"))?;
    if is_blocked_sensitive_path(&canonical) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_BASE64_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported file extension '.{ext}' for base64 read (only jpg, jpeg, png, webp, gif are allowed)"
        ));
    }
    let meta = fs::metadata(&canonical)
        .map_err(|e| format!("Failed to stat {}: {e}", canonical.display()))?;
    if !meta.is_file() {
        return Err("Target path is not a regular file".to_string());
    }
    if meta.len() > MAX_BASE64_FILE_BYTES {
        return Err(format!(
            "File exceeds {} MB limit for base64 read",
            MAX_BASE64_FILE_BYTES / (1024 * 1024)
        ));
    }
    let bytes = fs::read(&canonical)
        .map_err(|e| format!("Failed to read {}: {e}", canonical.display()))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ContactSheetResponse {
    ok: bool,
    base64: String,
    timestamps: Vec<f64>,
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct SubtitleCue {
    index: usize,
    start: f64,
    end: f64,
    start_sec: f64,
    end_sec: f64,
    text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DataAssetReadResponse {
    ok: bool,
    filename: String,
    total_lines: usize,
    start_line: usize,
    end_line: usize,
    content: String,
    matched_lines: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cues: Option<Vec<SubtitleCue>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StudioSettingsResponse {
    user: Option<serde_json::Value>,
    project: Option<serde_json::Value>,
    settings_path: String,
    project_settings_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveStudioSettingsResponse {
    ok: bool,
    user: Option<serde_json::Value>,
    project: Option<serde_json::Value>,
    settings_path: String,
    project_settings_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RenderCacheStatsResponse {
    total_bytes: u64,
    file_count: usize,
    directories: usize,
    folders: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClearRenderCacheResponse {
    ok: bool,
    freed_bytes: u64,
    removed_files: usize,
    removed_count: usize,
    stats: RenderCacheStatsResponse,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectWorkspaceStateResponse {
    messages: serde_json::Value,
    memory: String,
    session_memory: Option<serde_json::Value>,
    memory_path: String,
    chat_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveProjectWorkspaceStateResponse {
    ok: bool,
    memory_path: String,
    chat_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalFolderEntry {
    name: String,
    path: String,
    kind: String,
    size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowseFolderResponse {
    ok: bool,
    dir_path: String,
    files: Vec<LocalFolderEntry>,
    truncated: bool,
}

fn resolve_home_dir() -> Option<String> {
    std::env::var("HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("USERPROFILE")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
}

fn expand_home_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(home) = resolve_home_dir() {
            return PathBuf::from(home);
        }
        return PathBuf::from(trimmed);
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = resolve_home_dir() {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(trimmed)
}

fn has_path_traversal(raw: &str) -> bool {
    raw.split(['/', '\\']).any(|seg| seg == "..")
}

pub(crate) fn resolve_real_path_safe(p: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(p) {
        return canon;
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = p.to_path_buf();
    while let Some(parent) = cur.parent() {
        if parent == cur {
            break;
        }
        if let Some(name) = cur.file_name() {
            tail.push(name.to_os_string());
        }
        cur = parent.to_path_buf();
        if cur.exists() {
            if let Ok(mut base) = fs::canonicalize(&cur) {
                for seg in tail.into_iter().rev() {
                    base.push(seg);
                }
                return base;
            }
            break;
        }
    }
    p.to_path_buf()
}

pub(crate) fn validate_safe_project_dir(raw: &str, must_exist: bool) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Missing project directory".to_string());
    }
    if has_path_traversal(trimmed) {
        return Err("Path traversal ('..') is not allowed in project directory".to_string());
    }
    let expanded = expand_home_path(trimmed);
    if is_blocked_sensitive_path(&expanded) {
        return Err("Access to sensitive directory is blocked".to_string());
    }
    let resolved = resolve_real_path_safe(&expanded);
    if is_blocked_sensitive_path(&resolved) {
        return Err("Access to sensitive directory is blocked".to_string());
    }
    let has_project_json = resolved.join("project.json").is_file();
    if must_exist && !has_project_json {
        return Err("Invalid project directory (project.json not found)".to_string());
    }
    let is_vproj = resolved
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase().ends_with(".vproj"))
        .unwrap_or(false);
    if !is_vproj && !has_project_json {
        return Err(
            "Invalid project directory (must end with .vproj or contain project.json)".to_string(),
        );
    }
    Ok(resolved)
}

fn validate_safe_output_path(raw: &str, required_ext: Option<&str>) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Missing output path".to_string());
    }
    if has_path_traversal(trimmed) {
        return Err("Path traversal ('..') is not allowed in output path".to_string());
    }
    let expanded = expand_home_path(trimmed);
    if is_blocked_sensitive_path(&expanded) {
        return Err("Access to sensitive output path is blocked".to_string());
    }
    let resolved = resolve_real_path_safe(&expanded);
    if is_blocked_sensitive_path(&resolved) {
        return Err("Access to sensitive output path is blocked".to_string());
    }
    if let Some(parent) = resolved.parent() {
        if !parent.as_os_str().is_empty() && is_blocked_sensitive_path(parent) {
            return Err("Access to sensitive output path is blocked".to_string());
        }
    }
    if let Some(req_ext) = required_ext {
        let expected = req_ext.trim_start_matches('.').to_ascii_lowercase();
        let actual = resolved
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if actual != expected {
            return Err(format!("Output path must end with .{expected}"));
        }
    }
    if let Some(parent) = resolved.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| {
                format!("Failed creating output directory {}: {e}", parent.display())
            })?;
        }
    }
    Ok(resolved)
}

fn write_bytes_atomic(
    path: &Path,
    bytes: &[u8],
    file_mode: Option<u32>,
    dir_mode: Option<u32>,
) -> Result<(), String> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| format!("Invalid target path: {}", path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed creating directory {}: {e}", parent.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Some(dmode) = dir_mode {
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(dmode));
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (file_mode, dir_mode);
    }

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(
        ".{file_name}.{}.{}.{}.tmp",
        std::process::id(),
        seq,
        nanos
    ));

    let write_res = (|| -> Result<(), String> {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            if let Some(fmode) = file_mode {
                opts.mode(fmode);
            }
        }
        let mut f = opts
            .open(&tmp_path)
            .map_err(|e| format!("Failed creating temp file {}: {e}", tmp_path.display()))?;
        f.write_all(bytes)
            .map_err(|e| format!("Failed writing temp file {}: {e}", tmp_path.display()))?;
        f.flush()
            .map_err(|e| format!("Failed flushing temp file {}: {e}", tmp_path.display()))?;
        f.sync_all()
            .map_err(|e| format!("Failed syncing temp file {}: {e}", tmp_path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Some(fmode) = file_mode {
                let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(fmode));
            }
        }
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed renaming temp file to {}: {err}",
            path.display()
        ));
    }
    Ok(())
}

fn write_json_atomic(
    path: &Path,
    value: &serde_json::Value,
    file_mode: Option<u32>,
    dir_mode: Option<u32>,
) -> Result<(), String> {
    let mut text = serde_json::to_string_pretty(value)
        .map_err(|e| format!("Failed serializing JSON: {e}"))?;
    text.push('\n');
    write_bytes_atomic(path, text.as_bytes(), file_mode, dir_mode)
}

fn read_json_optional(path: &Path) -> Option<serde_json::Value> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn user_settings_file_path() -> Result<PathBuf, String> {
    let home = resolve_home_dir().ok_or_else(|| "Home directory unavailable".to_string())?;
    Ok(PathBuf::from(home).join(".cutgraph").join("settings.json"))
}

fn get_studio_settings_in(
    user_settings_path: &Path,
    project_dir: Option<String>,
) -> Result<StudioSettingsResponse, String> {
    let clean_proj_dir = match project_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_safe_project_dir(raw, false)?),
        None => None,
    };
    let user = read_json_optional(user_settings_path);
    let (project, project_settings_path) = match clean_proj_dir {
        Some(pdir) => {
            let pfile = pdir.join("settings.json");
            let val = read_json_optional(&pfile);
            (val, pfile.to_string_lossy().to_string())
        }
        None => (None, String::new()),
    };
    Ok(StudioSettingsResponse {
        user,
        project,
        settings_path: user_settings_path.to_string_lossy().to_string(),
        project_settings_path,
    })
}

fn save_studio_settings_in(
    user_settings_path: &Path,
    user: Option<serde_json::Value>,
    project_dir: Option<String>,
    project: Option<serde_json::Value>,
) -> Result<SaveStudioSettingsResponse, String> {
    let clean_proj_dir = match project_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_safe_project_dir(raw, false)?),
        None => None,
    };
    if let Some(ref user_val) = user {
        write_json_atomic(user_settings_path, user_val, Some(0o600), Some(0o700))?;
    }
    if let (Some(pdir), Some(proj_val)) = (clean_proj_dir.as_ref(), project.as_ref()) {
        let pfile = pdir.join("settings.json");
        write_json_atomic(&pfile, proj_val, None, None)?;
    }
    let loaded = get_studio_settings_in(
        user_settings_path,
        clean_proj_dir.map(|p| p.to_string_lossy().to_string()),
    )?;
    Ok(SaveStudioSettingsResponse {
        ok: true,
        user: loaded.user,
        project: loaded.project,
        settings_path: loaded.settings_path,
        project_settings_path: loaded.project_settings_path,
    })
}

#[tauri::command]
async fn get_studio_settings(
    project_dir: Option<String>,
) -> Result<StudioSettingsResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let user_path = user_settings_file_path()?;
        get_studio_settings_in(&user_path, project_dir)
    })
    .await
    .map_err(|e| format!("Load studio settings task failed: {e}"))?
}

#[tauri::command]
async fn save_studio_settings(
    user: Option<serde_json::Value>,
    project_dir: Option<String>,
    project: Option<serde_json::Value>,
) -> Result<SaveStudioSettingsResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let user_path = user_settings_file_path()?;
        save_studio_settings_in(&user_path, user, project_dir, project)
    })
    .await
    .map_err(|e| format!("Save studio settings task failed: {e}"))?
}

const RENDER_CACHE_SUBDIRS: [&str; 4] = ["render_cache", "work", "cache", "tmp"];

fn collect_cache_target_dirs(
    projects_root: &Path,
    project_dir: Option<&str>,
) -> Result<Vec<PathBuf>, String> {
    let mut vproj_dirs: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<PathBuf> = HashSet::new();

    if let Ok(entries) = fs::read_dir(projects_root) {
        for entry in entries.flatten() {
            let pdir = entry.path();
            let is_vproj = pdir
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.ends_with(".vproj"))
                .unwrap_or(false);
            let is_real_dir = fs::symlink_metadata(&pdir)
                .map(|m| m.is_dir() && !m.file_type().is_symlink())
                .unwrap_or(false);
            if is_vproj && is_real_dir {
                let canon = resolve_real_path_safe(&pdir);
                if seen.insert(canon.clone()) {
                    vproj_dirs.push(canon);
                }
            }
        }
    }

    if let Some(raw_dir) = project_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let validated = validate_safe_project_dir(raw_dir, true)?;
        if validated.is_dir() && seen.insert(validated.clone()) {
            vproj_dirs.push(validated);
        }
    }

    let mut targets = Vec::new();
    for dir in vproj_dirs {
        for sub in RENDER_CACHE_SUBDIRS {
            let target = dir.join(sub);
            if fs::symlink_metadata(&target)
                .map(|m| m.is_dir() && !m.file_type().is_symlink())
                .unwrap_or(false)
            {
                targets.push(target);
            }
        }
    }
    targets.sort();
    Ok(targets)
}

fn measure_dir_recursive(dir: &Path) -> (u64, usize) {
    let mut bytes = 0u64;
    let mut files = 0usize;
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let full = entry.path();
        if ft.is_dir() {
            let (sub_bytes, sub_files) = measure_dir_recursive(&full);
            bytes = bytes.saturating_add(sub_bytes);
            files = files.saturating_add(sub_files);
        } else if ft.is_file() {
            if let Ok(meta) = fs::metadata(&full) {
                bytes = bytes.saturating_add(meta.len());
                files = files.saturating_add(1);
            }
        }
    }
    (bytes, files)
}

fn get_render_cache_stats_in(
    projects_root: &Path,
    project_dir: Option<&str>,
) -> Result<RenderCacheStatsResponse, String> {
    let targets = collect_cache_target_dirs(projects_root, project_dir)?;
    let mut total_bytes = 0u64;
    let mut file_count = 0usize;
    let mut folders = Vec::with_capacity(targets.len());
    for target in &targets {
        let (b, f) = measure_dir_recursive(target);
        total_bytes = total_bytes.saturating_add(b);
        file_count = file_count.saturating_add(f);
        folders.push(target.to_string_lossy().to_string());
    }
    Ok(RenderCacheStatsResponse {
        total_bytes,
        file_count,
        directories: folders.len(),
        folders,
    })
}

fn clear_render_cache_in(
    projects_root: &Path,
    project_dir: Option<&str>,
) -> Result<ClearRenderCacheResponse, String> {
    let targets = collect_cache_target_dirs(projects_root, project_dir)?;
    let mut freed_bytes = 0u64;
    let mut removed_files = 0usize;
    for target in &targets {
        let (b, f) = measure_dir_recursive(target);
        freed_bytes = freed_bytes.saturating_add(b);
        removed_files = removed_files.saturating_add(f);
        let _ = fs::remove_dir_all(target);
    }
    let stats = get_render_cache_stats_in(projects_root, project_dir)?;
    Ok(ClearRenderCacheResponse {
        ok: true,
        freed_bytes,
        removed_files,
        removed_count: removed_files,
        stats,
    })
}

#[tauri::command]
async fn get_render_cache_stats(
    app: tauri::AppHandle,
    project_dir: Option<String>,
) -> Result<RenderCacheStatsResponse, String> {
    let root = projects_root_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        get_render_cache_stats_in(&root, project_dir.as_deref())
    })
    .await
    .map_err(|e| format!("Render cache stats task failed: {e}"))?
}

#[tauri::command]
async fn clear_render_cache(
    app: tauri::AppHandle,
    project_dir: Option<String>,
) -> Result<ClearRenderCacheResponse, String> {
    let root = projects_root_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        clear_render_cache_in(&root, project_dir.as_deref())
    })
    .await
    .map_err(|e| format!("Clear render cache task failed: {e}"))?
}

const MAX_REVIEW_FRAMES_PER_REQUEST: usize = 12;
const MAX_REVIEW_FRAME_BYTES: usize = 2 * 1024 * 1024;
const MAX_INLINE_DATA_URI_CHARS: usize = 2048;

fn parse_inline_image_data_uri(raw_url: &str) -> Option<(&'static str, &str)> {
    let rest = match raw_url.as_bytes().get(..11) {
        Some(prefix) if prefix.eq_ignore_ascii_case(b"data:image/") => &raw_url[11..],
        _ => return None,
    };
    let semi = rest.find(';')?;
    let subtype = &rest[..semi];
    let ext = if subtype.eq_ignore_ascii_case("png") {
        "png"
    } else if subtype.eq_ignore_ascii_case("webp") {
        "webp"
    } else if subtype.eq_ignore_ascii_case("jpeg") || subtype.eq_ignore_ascii_case("jpg") {
        "jpg"
    } else {
        return None;
    };
    let after_semi = &rest[semi + 1..];
    match after_semi.as_bytes().get(..7) {
        Some(prefix) if prefix.eq_ignore_ascii_case(b"base64,") => Some((ext, &after_semi[7..])),
        _ => None,
    }
}

fn collect_referenced_review_frames(messages: &[serde_json::Value]) -> HashSet<PathBuf> {
    let mut referenced = HashSet::new();
    let mut add_ref = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("data:") || lower.starts_with("http:") || lower.starts_with("https:") {
            return;
        }
        let p = PathBuf::from(trimmed);
        referenced.insert(p.clone());
        referenced.insert(resolve_real_path_safe(&p));
    };
    for msg in messages {
        if let Some(frames) = msg
            .get("visual_review")
            .and_then(|v| v.get("sampled_frames"))
            .and_then(|v| v.as_array())
        {
            for f in frames {
                if let Some(u) = f.get("data_url").and_then(|v| v.as_str()) {
                    add_ref(u);
                }
            }
        }
        if let Some(hist) = msg.get("review_history").and_then(|v| v.as_array()) {
            for rep in hist {
                if let Some(frames) = rep.get("sampled_frames").and_then(|v| v.as_array()) {
                    for f in frames {
                        if let Some(u) = f.get("data_url").and_then(|v| v.as_str()) {
                            add_ref(u);
                        }
                    }
                }
            }
        }
    }
    referenced
}

fn prune_orphaned_review_frames(project_dir: &Path, messages: &[serde_json::Value]) {
    let review_dir = project_dir.join("review_frames");
    let Ok(entries) = fs::read_dir(&review_dir) else {
        return;
    };
    let referenced = collect_referenced_review_frames(messages);
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let full = entry.path();
        let real = resolve_real_path_safe(&full);
        if !referenced.contains(&full) && !referenced.contains(&real) {
            let _ = fs::remove_file(&full);
        }
    }
}

fn sanitize_workspace_messages(
    project_dir: &Path,
    raw_messages: Vec<serde_json::Value>,
) -> Vec<serde_json::Value> {
    let start_idx = raw_messages.len().saturating_sub(100);
    let review_dir = project_dir.join("review_frames");
    let mut decoded_frames_in_request = 0usize;

    raw_messages
        .into_iter()
        .skip(start_idx)
        .map(|mut msg| {
            let Some(obj) = msg.as_object_mut() else {
                return msg;
            };
            if let Some(attachments) = obj.get_mut("attachments").and_then(|v| v.as_array_mut()) {
                for att in attachments.iter_mut() {
                    if let Some(att_obj) = att.as_object_mut() {
                        let too_large = att_obj
                            .get("dataUrl")
                            .and_then(|v| v.as_str())
                            .map(|s| s.len() > MAX_INLINE_DATA_URI_CHARS)
                            .unwrap_or(false);
                        if too_large {
                            att_obj.remove("dataUrl");
                        }
                    }
                }
            }

            let raw_id = obj
                .get("id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or_else(|| now_millis().to_string());
            let safe_msg_id: String = raw_id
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

            if let Some(vr_obj) = obj.get_mut("visual_review").and_then(|v| v.as_object_mut()) {
                if let Some(frames) = vr_obj
                    .get_mut("sampled_frames")
                    .and_then(|v| v.as_array_mut())
                {
                    frames.truncate(MAX_REVIEW_FRAMES_PER_REQUEST);
                    for (idx, frame) in frames.iter_mut().enumerate() {
                        let Some(fobj) = frame.as_object_mut() else {
                            continue;
                        };
                        let raw_url = fobj
                            .get("data_url")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        if let Some((ext, b64_payload)) = parse_inline_image_data_uri(&raw_url) {
                            let estimated_bytes = b64_payload.len().div_ceil(4).saturating_mul(3);
                            if decoded_frames_in_request < MAX_REVIEW_FRAMES_PER_REQUEST
                                && estimated_bytes <= MAX_REVIEW_FRAME_BYTES + 4
                            {
                                if let Ok(buf) =
                                    base64::engine::general_purpose::STANDARD.decode(b64_payload)
                                {
                                    if !buf.is_empty() && buf.len() <= MAX_REVIEW_FRAME_BYTES {
                                        let out_file = review_dir
                                            .join(format!("rv_{safe_msg_id}_{idx}.{ext}"));
                                        if write_bytes_atomic(&out_file, &buf, None, None).is_ok() {
                                            decoded_frames_in_request += 1;
                                            fobj.insert(
                                                "data_url".to_string(),
                                                serde_json::Value::String(
                                                    out_file.to_string_lossy().to_string(),
                                                ),
                                            );
                                            continue;
                                        }
                                    }
                                }
                            }
                            fobj.insert(
                                "data_url".to_string(),
                                serde_json::Value::String(String::new()),
                            );
                        } else if raw_url.len() > MAX_INLINE_DATA_URI_CHARS {
                            fobj.insert(
                                "data_url".to_string(),
                                serde_json::Value::String(String::new()),
                            );
                        }
                    }
                }
            }

            if let Some(history) = obj.get_mut("review_history").and_then(|v| v.as_array_mut()) {
                for rep in history.iter_mut() {
                    if let Some(frames) = rep
                        .as_object_mut()
                        .and_then(|r| r.get_mut("sampled_frames"))
                        .and_then(|v| v.as_array_mut())
                    {
                        frames.truncate(MAX_REVIEW_FRAMES_PER_REQUEST);
                        for frame in frames.iter_mut() {
                            if let Some(fobj) = frame.as_object_mut() {
                                let too_large = fobj
                                    .get("data_url")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.len() > MAX_INLINE_DATA_URI_CHARS)
                                    .unwrap_or(false);
                                if too_large {
                                    fobj.insert(
                                        "data_url".to_string(),
                                        serde_json::Value::String(String::new()),
                                    );
                                }
                            }
                        }
                    }
                }
            }

            msg
        })
        .collect()
}

fn load_project_workspace_state_blocking(
    project_dir: String,
) -> Result<ProjectWorkspaceStateResponse, String> {
    let safe_dir = validate_safe_project_dir(&project_dir, false)?;
    let chat_path = safe_dir.join("chat_history.json");
    let memory_path = safe_dir.join("OPENVIDEO.md");
    let session_memory_path = safe_dir.join("session_memory.json");

    let messages = read_json_optional(&chat_path)
        .filter(|v| v.is_array())
        .unwrap_or_else(|| serde_json::Value::Array(Vec::new()));
    let memory = fs::read_to_string(&memory_path).unwrap_or_default();
    let session_memory = read_json_optional(&session_memory_path).filter(|v| v.is_object());

    Ok(ProjectWorkspaceStateResponse {
        messages,
        memory,
        session_memory,
        memory_path: memory_path.to_string_lossy().to_string(),
        chat_path: chat_path.to_string_lossy().to_string(),
    })
}

fn save_project_workspace_state_blocking(
    project_dir: String,
    messages: Option<serde_json::Value>,
    memory: Option<String>,
    session_memory: Option<serde_json::Value>,
) -> Result<SaveProjectWorkspaceStateResponse, String> {
    let safe_dir = validate_safe_project_dir(&project_dir, false)?;
    fs::create_dir_all(&safe_dir)
        .map_err(|e| format!("Failed creating project directory: {e}"))?;
    let chat_path = safe_dir.join("chat_history.json");
    let memory_path = safe_dir.join("OPENVIDEO.md");
    let session_memory_path = safe_dir.join("session_memory.json");

    if let Some(serde_json::Value::Array(raw_msgs)) = messages {
        let sanitized = sanitize_workspace_messages(&safe_dir, raw_msgs);
        write_json_atomic(
            &chat_path,
            &serde_json::Value::Array(sanitized.clone()),
            None,
            None,
        )?;
        prune_orphaned_review_frames(&safe_dir, &sanitized);
    }
    if let Some(mem_text) = memory {
        write_bytes_atomic(&memory_path, mem_text.as_bytes(), None, None)?;
    }
    if let Some(sm_val) = session_memory.filter(|v| v.is_object()) {
        write_json_atomic(&session_memory_path, &sm_val, None, None)?;
    }

    Ok(SaveProjectWorkspaceStateResponse {
        ok: true,
        memory_path: memory_path.to_string_lossy().to_string(),
        chat_path: chat_path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
async fn load_project_workspace_state(
    project_dir: String,
) -> Result<ProjectWorkspaceStateResponse, String> {
    tauri::async_runtime::spawn_blocking(move || load_project_workspace_state_blocking(project_dir))
        .await
        .map_err(|e| format!("Load project workspace state task failed: {e}"))?
}

#[tauri::command]
async fn save_project_workspace_state(
    project_dir: String,
    messages: Option<serde_json::Value>,
    memory: Option<String>,
    session_memory: Option<serde_json::Value>,
) -> Result<SaveProjectWorkspaceStateResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_project_workspace_state_blocking(project_dir, messages, memory, session_memory)
    })
    .await
    .map_err(|e| format!("Save project workspace state task failed: {e}"))?
}

fn save_project_poster_blocking(project_dir: String, data_url: String) -> Result<String, String> {
    let safe_dir = validate_safe_project_dir(&project_dir, true)?;
    let (_, b64_payload) = parse_inline_image_data_uri(data_url.trim())
        .ok_or_else(|| "Invalid poster image data URL".to_string())?;
    const MAX_POSTER_BYTES: usize = 600 * 1024;
    let estimated_bytes = b64_payload.len().div_ceil(4).saturating_mul(3);
    if estimated_bytes > MAX_POSTER_BYTES + 4 {
        return Err("Poster image exceeds maximum size (600 KB)".to_string());
    }
    let buf = base64::engine::general_purpose::STANDARD
        .decode(b64_payload)
        .map_err(|e| format!("Invalid poster base64 payload: {e}"))?;
    if buf.is_empty() || buf.len() > MAX_POSTER_BYTES {
        return Err("Poster image exceeds maximum size (600 KB)".to_string());
    }
    let thumbs_dir = safe_dir.join("thumbs");
    match fs::symlink_metadata(&thumbs_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err("Invalid thumbs directory".to_string());
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(format!("Failed inspecting thumbs directory: {err}"));
        }
    }
    fs::create_dir_all(&thumbs_dir)
        .map_err(|e| format!("Failed creating thumbs directory: {e}"))?;
    let canon_safe = fs::canonicalize(&safe_dir)
        .map_err(|e| format!("Failed resolving project directory: {e}"))?;
    let canon_thumbs = fs::canonicalize(&thumbs_dir)
        .map_err(|e| format!("Failed resolving thumbs directory: {e}"))?;
    if !canon_thumbs.starts_with(&canon_safe) || canon_thumbs == canon_safe {
        return Err("Invalid thumbs directory".to_string());
    }
    let poster_path = thumbs_dir.join("poster.jpg");
    match fs::symlink_metadata(&poster_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || meta.is_dir() || !meta.is_file() {
                return Err("Invalid poster path".to_string());
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(format!("Failed inspecting poster path: {err}"));
        }
    }
    write_bytes_atomic(&poster_path, &buf, None, None)?;
    Ok(poster_path.to_string_lossy().to_string())
}

#[tauri::command]
async fn save_project_poster(project_dir: String, data_url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_project_poster_blocking(project_dir, data_url))
        .await
        .map_err(|e| format!("Save project poster task failed: {e}"))?
}

fn discard_empty_project_blocking(root: PathBuf, project_dir: String) -> Result<bool, String> {
    let trimmed = project_dir.trim();
    if trimmed.is_empty() {
        return Err("Missing project directory".to_string());
    }
    if has_path_traversal(trimmed) {
        return Err("Path traversal ('..') is not allowed in project directory".to_string());
    }
    let raw_path: PathBuf = Path::new(trimmed).components().collect();
    let dir_meta = fs::symlink_metadata(&raw_path)
        .map_err(|e| format!("Invalid project directory: {e}"))?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Err("Only managed .vproj projects can be discarded".to_string());
    }
    let canon_root = fs::canonicalize(&root)
        .map_err(|e| format!("Invalid projects root: {e}"))?;
    let target = fs::canonicalize(&raw_path)
        .map_err(|e| format!("Invalid project directory: {e}"))?;
    if is_blocked_sensitive_path(&target) {
        return Err("Access to sensitive directory is blocked".to_string());
    }
    let is_vproj = target
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.ends_with(".vproj"))
        .unwrap_or(false);
    if target.parent() != Some(canon_root.as_path()) || !is_vproj {
        return Err("Only managed .vproj projects can be discarded".to_string());
    }
    let pfile = target.join("project.json");
    let pfile_meta = fs::symlink_metadata(&pfile)
        .map_err(|_| "Only managed .vproj projects can be discarded".to_string())?;
    if pfile_meta.file_type().is_symlink() || !pfile_meta.is_file() {
        return Err("Only managed .vproj projects can be discarded".to_string());
    }
    let Ok(proj) = load_project(&target) else {
        return Ok(false);
    };
    let name = proj.name.trim();
    if !name.is_empty() && name != "Untitled Cut" {
        return Ok(false);
    }
    if !proj.assets.is_empty() {
        return Ok(false);
    }
    if proj.story_plan.is_some() {
        return Ok(false);
    }
    if let Some(diff) = &proj.pending_diff {
        if !diff.hunks.is_empty() {
            return Ok(false);
        }
    }
    for tl in proj.branches.values() {
        if !tl.video_clips.is_empty()
            || !tl.audio_clips.is_empty()
            || !tl.overlays.is_empty()
            || !tl.markers.is_empty()
        {
            return Ok(false);
        }
    }
    let chat_path = target.join("chat_history.json");
    if let Some(chat) = read_json_optional(&chat_path) {
        if chat.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
            return Ok(false);
        }
    }
    let mem_path = target.join("OPENVIDEO.md");
    if let Ok(mem) = fs::read_to_string(&mem_path) {
        if !mem.trim().is_empty() {
            return Ok(false);
        }
    }
    fs::remove_dir_all(&target)
        .map_err(|e| format!("Failed removing empty project {}: {e}", target.display()))?;
    Ok(true)
}

#[tauri::command]
async fn discard_empty_project(app: tauri::AppHandle, project_dir: String) -> Result<bool, String> {
    let root = projects_root_dir(&app);
    tauri::async_runtime::spawn_blocking(move || discard_empty_project_blocking(root, project_dir))
        .await
        .map_err(|e| format!("Discard empty project task failed: {e}"))?
}

fn normalize_path_for_check(s: &str) -> String {
    let replaced = s.replace('\\', "/");
    let stripped = replaced.strip_prefix("//?/").unwrap_or(&replaced);
    stripped.trim_end_matches('/').to_lowercase()
}

pub(crate) fn is_blocked_sensitive_path(p: &Path) -> bool {
    let raw_str = p.to_string_lossy();
    let expanded = expand_home_path(&raw_str);
    let raw_norm = normalize_path_for_check(&raw_str);
    let exp_norm = normalize_path_for_check(&expanded.to_string_lossy());
    let canon_norm = fs::canonicalize(&expanded)
        .or_else(|_| fs::canonicalize(p))
        .ok()
        .map(|cp| normalize_path_for_check(&cp.to_string_lossy()));
    let mut candidates = vec![raw_norm];
    if !candidates.contains(&exp_norm) {
        candidates.push(exp_norm);
    }
    if let Some(c) = canon_norm {
        if !candidates.contains(&c) {
            candidates.push(c);
        }
    }

    let mut blocked = vec![
        "/etc".to_string(),
        "/private/etc".to_string(),
        "/system".to_string(),
        "/sbin".to_string(),
        "/usr/sbin".to_string(),
        "/var/db".to_string(),
        "/private/var/db".to_string(),
    ];
    if let Some(home_raw) = resolve_home_dir() {
        let mut homes = vec![normalize_path_for_check(&home_raw)];
        if let Ok(canon_home) = fs::canonicalize(&home_raw) {
            let ch = normalize_path_for_check(&canon_home.to_string_lossy());
            if !homes.contains(&ch) {
                homes.push(ch);
            }
        }
        for home in homes {
            if home.is_empty() {
                continue;
            }
            for rel in [
                ".ssh",
                ".aws",
                ".gnupg",
                ".kube",
                ".docker",
                ".config",
                ".cutgraph",
                ".openvideo",
                ".env",
                ".npmrc",
                ".netrc",
                ".pypirc",
                ".git-credentials",
                ".zshrc",
                ".bashrc",
                ".profile",
                ".bash_profile",
                ".zprofile",
                "library/keychains",
                "library/launchagents",
            ] {
                blocked.push(format!("{home}/{rel}"));
            }
        }
    }
    let blocked_basenames = [
        ".env",
        ".env.local",
        ".env.production",
        ".env.development",
        "id_rsa",
        "id_ed25519",
        "id_ecdsa",
        "known_hosts",
        "authorized_keys",
        ".npmrc",
        ".netrc",
        ".git-credentials",
    ];
    for norm in &candidates {
        if let Some(base) = norm.rsplit('/').next() {
            if blocked_basenames.contains(&base) {
                return true;
            }
        }
        if blocked
            .iter()
            .any(|b| norm == b || norm.starts_with(&format!("{b}/")))
        {
            return true;
        }
    }
    false
}

#[derive(Debug)]
pub(crate) enum TimedCmdError {
    NotFound,
    Timeout(u64),
    Io(String),
}

fn read_bounded_stream<R: Read>(mut reader: R, max_bytes: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    while let Ok(n) = reader.read(&mut buf) {
        if n == 0 {
            break;
        }
        let remaining = max_bytes.saturating_sub(out.len());
        if remaining > 0 {
            let take = n.min(remaining);
            out.extend_from_slice(&buf[..take]);
        }
    }
    out
}

pub(crate) fn run_command_obj_with_timeout(
    mut cmd: Command,
    timeout: Duration,
    max_output_bytes: usize,
) -> Result<Output, TimedCmdError> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                TimedCmdError::NotFound
            } else {
                TimedCmdError::Io(e.to_string())
            }
        })?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        stdout_pipe
            .map(|p| read_bounded_stream(p, max_output_bytes))
            .unwrap_or_default()
    });
    let err_handle = std::thread::spawn(move || {
        stderr_pipe
            .map(|p| read_bounded_stream(p, max_output_bytes))
            .unwrap_or_default()
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err(TimedCmdError::Timeout(timeout.as_secs().max(1)));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(TimedCmdError::Io(e.to_string()));
            }
        }
    };

    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn run_command_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
    max_output_bytes: usize,
) -> Result<Output, TimedCmdError> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                TimedCmdError::NotFound
            } else {
                TimedCmdError::Io(e.to_string())
            }
        })?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        stdout_pipe
            .map(|p| read_bounded_stream(p, max_output_bytes))
            .unwrap_or_default()
    });
    let err_handle = std::thread::spawn(move || {
        stderr_pipe
            .map(|p| read_bounded_stream(p, max_output_bytes))
            .unwrap_or_default()
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err(TimedCmdError::Timeout(timeout.as_secs()));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = out_handle.join();
                let _ = err_handle.join();
                return Err(TimedCmdError::Io(e.to_string()));
            }
        }
    };

    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

pub(crate) fn is_blocked_outbound_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _d] = v4.octets();
            if v4.is_loopback()
                || v4.is_unspecified()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
            {
                return true;
            }
            if a == 0 {
                return true;
            }
            // CGNAT 100.64.0.0/10
            if a == 100 && (b & 0xc0) == 64 {
                return true;
            }
            // Reserved ranges: 192.0.0.0/24, 198.18.0.0/15, >= 224.0.0.0/4
            if (a == 192 && b == 0 && c == 0) || (a == 198 && (b == 18 || b == 19)) || a >= 224 {
                return true;
            }
            false
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return true;
            }
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_outbound_ip(IpAddr::V4(v4));
            }
            let s = v6.segments();
            // Deprecated IPv4-compatible ::a.b.c.d, IPv4-translated ::ffff:0:a.b.c.d, NAT64 64:ff9b::/96
            let is_v4_compat = s[0..6] == [0; 6];
            let is_v4_translated = s[0..4] == [0; 4] && s[4] == 0xffff && s[5] == 0;
            let is_nat64 = s[0] == 0x0064 && s[1] == 0xff9b && s[2..6] == [0; 4];
            if is_v4_compat || is_v4_translated || is_nat64 {
                let embedded = Ipv4Addr::new(
                    (s[6] >> 8) as u8,
                    (s[6] & 0xff) as u8,
                    (s[7] >> 8) as u8,
                    (s[7] & 0xff) as u8,
                );
                return is_blocked_outbound_ip(IpAddr::V4(embedded));
            }
            // AWS EC2 IPv6 IMDS fd00:ec2::254
            if s == [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254] {
                return true;
            }
            // Link-local fe80::/10
            if (s[0] & 0xffc0) == 0xfe80 {
                return true;
            }
            // Unique Local Address (ULA) fc00::/7
            if (s[0] & 0xfe00) == 0xfc00 {
                return true;
            }
            // Deprecated site-local fec0::/10
            if (s[0] & 0xffc0) == 0xfec0 {
                return true;
            }
            // Documentation 2001:db8::/32 & Teredo 2001::/32
            if s[0] == 0x2001 && (s[1] == 0x0db8 || s[1] == 0x0000) {
                return true;
            }
            // 6to4 2002::/16
            if s[0] == 0x2002 {
                let embedded = Ipv4Addr::new(
                    (s[1] >> 8) as u8,
                    (s[1] & 0xff) as u8,
                    (s[2] >> 8) as u8,
                    (s[2] & 0xff) as u8,
                );
                if is_blocked_outbound_ip(IpAddr::V4(embedded)) {
                    return true;
                }
            }
            false
        }
    }
}

fn validate_safe_outbound_url_with_ip_rust(raw: &str) -> Result<(tauri::Url, IpAddr), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid outbound URL".to_string());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "Invalid outbound URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http(s) URLs are allowed".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Outbound URLs with embedded credentials are not allowed".to_string());
    }
    let raw_host = parsed
        .host_str()
        .ok_or_else(|| "Invalid outbound URL host".to_string())?;
    let host_unbracketed = raw_host.trim_start_matches('[').trim_end_matches(']');
    if host_unbracketed.is_empty() || host_unbracketed.contains('%') {
        return Err("Invalid outbound URL host".to_string());
    }
    let host_normalized = host_unbracketed
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host_normalized.is_empty() {
        return Err("Invalid outbound URL host".to_string());
    }
    if matches!(
        host_normalized.as_str(),
        "localhost"
            | "metadata"
            | "metadata.google.internal"
            | "metadata.goog"
            | "instance-data"
            | "169.254.169.254"
            | "fd00:ec2::254"
    ) || host_normalized.ends_with(".localhost")
    {
        return Err(format!("Blocked outbound host ({host_normalized})"));
    }

    if let Ok(ip) = host_normalized.parse::<IpAddr>() {
        if is_blocked_outbound_ip(ip) {
            return Err(format!("Blocked non-public outbound IP ({ip})"));
        }
        return Ok((parsed, ip));
    }

    let port = parsed.port_or_known_default().unwrap_or(443);
    // Resolve using `host_unbracketed` (preserving any trailing dot) once and validate every record.
    let addrs: Vec<SocketAddr> = (host_unbracketed, port)
        .to_socket_addrs()
        .map_err(|e| format!("DNS resolution failed for {host_normalized}: {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("DNS resolution returned no addresses for {host_normalized}"));
    }
    for addr in &addrs {
        if is_blocked_outbound_ip(addr.ip()) {
            return Err(format!(
                "Blocked non-public outbound target ({host_normalized} -> {})",
                addr.ip()
            ));
        }
    }
    Ok((parsed, addrs[0].ip()))
}

pub(crate) fn validate_safe_outbound_url_rust(raw: &str) -> Result<tauri::Url, String> {
    validate_safe_outbound_url_with_ip_rust(raw).map(|(url, _)| url)
}

const MAX_YT_DLP_REDIRECTS: usize = 5;
const MAX_HTTP_PROBE_HEADER_BYTES: usize = 32 * 1024;
const MAX_HTTPS_CURL_OUTPUT_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
struct HttpProbeHead {
    status: u16,
    location: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum HttpHeadParseError {
    Malformed(String),
    UnsafeRedirect(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum HttpHeadParseState {
    /// Complete non-1xx header block terminated by a blank line.
    Complete(HttpProbeHead),
    /// Non-1xx header block started, but terminating blank line has not arrived yet.
    Incomplete(HttpProbeHead),
    /// Only 1xx informational block(s) or no complete status line received yet.
    NeedMoreData,
    /// Invalid HTTP status line or non-HTTP response.
    Malformed(String),
    /// Security violation in a 3xx redirect header (control chars, obs-fold, duplicate Location).
    UnsafeRedirect(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ProbeError {
    /// Transient transport/server error (allows HEAD -> GET fallback and graceful loop exit).
    Transient(String),
    /// Fatal security, SSRF, pinning, or malformed-redirect error (MUST fail closed).
    Fatal(String),
}

fn parse_http_response_head_state(raw: &[u8]) -> HttpHeadParseState {
    let mut pos: usize = 0;
    let mut current_status: Option<u16> = None;
    let mut current_location: Option<String> = None;
    let mut last_header_was_location = false;

    while pos < raw.len() {
        let remaining = &raw[pos..];
        let (line_bytes, had_newline) = match remaining.iter().position(|&b| b == b'\n') {
            Some(idx) => {
                pos += idx + 1;
                (&remaining[..idx], true)
            }
            None => {
                pos = raw.len();
                (remaining, false)
            }
        };

        // Strip at most ONE trailing '\r' before '\n' so bare/extra '\r' stays detectable as a control char.
        let line_bytes = if had_newline {
            line_bytes.strip_suffix(b"\r").unwrap_or(line_bytes)
        } else {
            line_bytes
        };

        if line_bytes.is_empty() {
            if !had_newline {
                break;
            }
            if let Some(status) = current_status.take() {
                let loc = current_location.take();
                last_header_was_location = false;
                if !(100..200).contains(&status) {
                    // Return IMMEDIATELY on the blank line terminating the first non-1xx header block;
                    // NEVER scan HTTP response body bytes for smuggled status lines.
                    return HttpHeadParseState::Complete(HttpProbeHead {
                        status,
                        location: loc,
                    });
                }
                // Completed a 1xx informational block (e.g. 100 Continue, 103 Early Hints); keep parsing.
                continue;
            }
            continue;
        }

        if current_status.is_none() {
            if !had_newline {
                return HttpHeadParseState::NeedMoreData;
            }
            let line = String::from_utf8_lossy(line_bytes);
            let mut parts = line.split_whitespace();
            let proto = parts.next().unwrap_or("");
            let code_str = parts.next().unwrap_or("");
            if proto.starts_with("HTTP/") {
                if let Ok(code) = code_str.parse::<u16>() {
                    if (100..600).contains(&code) {
                        current_status = Some(code);
                        current_location = None;
                        last_header_was_location = false;
                        continue;
                    }
                }
            }
            return HttpHeadParseState::Malformed("Invalid HTTP status line".to_string());
        }

        let status = current_status.unwrap();
        let is_redirect = (300..400).contains(&status);

        if !had_newline {
            if let Some(colon_idx) = line_bytes.iter().position(|&b| b == b':') {
                let name_bytes = &line_bytes[..colon_idx];
                let name = String::from_utf8_lossy(name_bytes);
                if name.trim().eq_ignore_ascii_case("location") {
                    let val_bytes = &line_bytes[colon_idx + 1..];
                    if is_redirect
                        && (name_bytes.iter().any(|&b| b.is_ascii_control())
                            || std::str::from_utf8(val_bytes).is_err())
                    {
                        return HttpHeadParseState::UnsafeRedirect(
                            "Malformed redirect Location header".to_string(),
                        );
                    }
                    let raw_val = String::from_utf8_lossy(val_bytes);
                    // Trim only ASCII spaces so leading/trailing '\t' or other control chars are caught.
                    let val = raw_val.trim_matches(' ');
                    if is_redirect && val.chars().any(|c| c.is_control()) {
                        return HttpHeadParseState::UnsafeRedirect(
                            "Malformed redirect Location header contains control characters"
                                .to_string(),
                        );
                    }
                    if !val.is_empty() && !val.chars().any(|c| c.is_control()) {
                        if is_redirect && current_location.is_some() {
                            return HttpHeadParseState::UnsafeRedirect(
                                "Duplicate Location headers in redirect response".to_string(),
                            );
                        }
                        current_location = Some(val.to_string());
                    }
                }
            }
            break;
        }

        // Reject obs-fold continuation on a redirect Location header.
        if last_header_was_location
            && is_redirect
            && matches!(line_bytes.first(), Some(b' ' | b'\t'))
        {
            return HttpHeadParseState::UnsafeRedirect(
                "Malformed folded redirect Location header".to_string(),
            );
        }

        last_header_was_location = false;
        if let Some(colon_idx) = line_bytes.iter().position(|&b| b == b':') {
            let name_bytes = &line_bytes[..colon_idx];
            let name = String::from_utf8_lossy(name_bytes);
            if name.trim().eq_ignore_ascii_case("location") {
                last_header_was_location = true;
                let val_bytes = &line_bytes[colon_idx + 1..];
                if is_redirect
                    && (name_bytes.iter().any(|&b| b.is_ascii_control())
                        || std::str::from_utf8(val_bytes).is_err())
                {
                    return HttpHeadParseState::UnsafeRedirect(
                        "Malformed redirect Location header".to_string(),
                    );
                }
                let raw_val = String::from_utf8_lossy(val_bytes);
                // Trim only ASCII spaces so leading/trailing '\t' or other control chars are caught.
                let val = raw_val.trim_matches(' ');
                if is_redirect && val.chars().any(|c| c.is_control()) {
                    return HttpHeadParseState::UnsafeRedirect(
                        "Malformed redirect Location header contains control characters"
                            .to_string(),
                    );
                }
                if !val.is_empty() && !val.chars().any(|c| c.is_control()) {
                    if is_redirect && current_location.is_some() {
                        return HttpHeadParseState::UnsafeRedirect(
                            "Duplicate Location headers in redirect response".to_string(),
                        );
                    }
                    current_location = Some(val.to_string());
                }
            }
        }
    }

    if let Some(status) = current_status {
        if !(100..200).contains(&status) {
            return HttpHeadParseState::Incomplete(HttpProbeHead {
                status,
                location: current_location,
            });
        }
    }
    HttpHeadParseState::NeedMoreData
}

fn parse_http_response_head(raw: &[u8]) -> Result<HttpProbeHead, HttpHeadParseError> {
    match parse_http_response_head_state(raw) {
        HttpHeadParseState::Complete(head) => Ok(head),
        HttpHeadParseState::Incomplete(head) => {
            if (300..400).contains(&head.status) && head.location.is_none() {
                Err(HttpHeadParseError::UnsafeRedirect(
                    "Truncated redirect response headers".to_string(),
                ))
            } else {
                Ok(head)
            }
        }
        HttpHeadParseState::UnsafeRedirect(msg) => Err(HttpHeadParseError::UnsafeRedirect(msg)),
        HttpHeadParseState::NeedMoreData => Err(HttpHeadParseError::Malformed(
            "Incomplete HTTP response headers".to_string(),
        )),
        HttpHeadParseState::Malformed(msg) => Err(HttpHeadParseError::Malformed(msg)),
    }
}

fn probe_http_tcp(
    parsed: &tauri::Url,
    pinned_ip: IpAddr,
    method: &str,
    timeout: Duration,
) -> Result<HttpProbeHead, ProbeError> {
    let raw_host = parsed
        .host_str()
        .ok_or_else(|| ProbeError::Fatal("Missing host".to_string()))?;
    let port = parsed.port_or_known_default().unwrap_or(80);
    let addr = SocketAddr::new(pinned_ip, port);

    let mut stream = TcpStream::connect_timeout(&addr, timeout)
        .map_err(|e| ProbeError::Transient(format!("TCP connect failed: {e}")))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let path_and_query = match parsed.query() {
        Some(q) => format!("{}?{q}", parsed.path()),
        None => parsed.path().to_string(),
    };
    let req_target = if path_and_query.is_empty() {
        "/"
    } else {
        path_and_query.as_str()
    };
    let host_header = match parsed.port() {
        Some(p) => format!("{raw_host}:{p}"),
        None => raw_host.to_string(),
    };

    let range_hdr = if method == "GET" {
        "Range: bytes=0-0\r\n"
    } else {
        ""
    };
    let request = format!(
        "{method} {req_target} HTTP/1.1\r\nHost: {host_header}\r\nUser-Agent: OpenVideo/1.0\r\n{range_hdr}Connection: close\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|e| ProbeError::Transient(format!("HTTP write failed: {e}")))?;

    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    let deadline = Instant::now() + timeout;
    while buf.len() < MAX_HTTP_PROBE_HEADER_BYTES {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let _ = stream.set_read_timeout(Some(deadline.saturating_duration_since(now)));
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(MAX_HTTP_PROBE_HEADER_BYTES - buf.len());
                buf.extend_from_slice(&chunk[..take]);
                // Only break out once a complete non-1xx header block is terminated (ignoring 100/103/etc.),
                // or an immediate parse/security error is detected.
                match parse_http_response_head_state(&buf) {
                    HttpHeadParseState::Complete(_)
                    | HttpHeadParseState::UnsafeRedirect(_)
                    | HttpHeadParseState::Malformed(_) => break,
                    HttpHeadParseState::Incomplete(_) | HttpHeadParseState::NeedMoreData => {}
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                break;
            }
            Err(err) => return Err(ProbeError::Transient(format!("HTTP read failed: {err}"))),
        }
    }

    if buf.len() >= MAX_HTTP_PROBE_HEADER_BYTES
        && matches!(
            parse_http_response_head_state(&buf),
            HttpHeadParseState::Incomplete(_) | HttpHeadParseState::NeedMoreData
        )
    {
        return Err(ProbeError::Fatal(
            "HTTP response headers exceeded maximum size without terminating".to_string(),
        ));
    }

    parse_http_response_head(&buf).map_err(|err| match err {
        HttpHeadParseError::UnsafeRedirect(msg) => ProbeError::Fatal(msg),
        HttpHeadParseError::Malformed(msg) => ProbeError::Transient(msg),
    })
}

fn build_probe_https_curl_args(
    parsed: &tauri::Url,
    pinned_ip: IpAddr,
    method: &str,
    timeout: Duration,
) -> Result<Vec<String>, String> {
    let raw_host = parsed
        .host_str()
        .ok_or_else(|| "Missing host".to_string())?;
    // Keep the exact URL host string (without brackets, preserving any trailing dot)
    // so curl's `--resolve` entry always matches the request URL host verbatim.
    let resolve_host = raw_host.trim_start_matches('[').trim_end_matches(']');
    if resolve_host.is_empty()
        || resolve_host
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Invalid host for HTTPS probe".to_string());
    }
    let port = parsed.port_or_known_default().unwrap_or(443);

    let null_dev = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let timeout_secs = timeout.as_secs().max(1).to_string();
    let mut args: Vec<String> = vec![
        // MUST be the first argument so user ~/.curlrc cannot alter probe flags.
        "--disable".to_string(),
        // Disable URL globbing ({...}, [...]) to prevent exit-3 fail-open and request amplification.
        "--globoff".to_string(),
        "--silent".to_string(),
        "--show-error".to_string(),
        "--max-redirs".to_string(),
        "0".to_string(),
        "--proto".to_string(),
        "=http,https".to_string(),
        "--proto-redir".to_string(),
        "=http,https".to_string(),
        "--connect-timeout".to_string(),
        timeout_secs.clone(),
        "--max-time".to_string(),
        timeout_secs,
        "--output".to_string(),
        null_dev.to_string(),
        "--dump-header".to_string(),
        "-".to_string(),
    ];

    if resolve_host.parse::<IpAddr>().is_err() {
        if resolve_host.contains(':') || resolve_host.contains(',') {
            return Err(format!(
                "Invalid host for HTTPS --resolve pinning ({resolve_host})"
            ));
        }
        let ip_str = match pinned_ip {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => format!("[{v6}]"),
        };
        args.push("--resolve".to_string());
        args.push(format!("{resolve_host}:{port}:{ip_str}"));
    }

    if method == "HEAD" {
        args.push("--head".to_string());
    } else {
        args.push("--header".to_string());
        args.push("Range: bytes=0-0".to_string());
        args.push("--max-filesize".to_string());
        args.push("65536".to_string());
    }
    args.push("--".to_string());
    args.push(parsed.as_str().to_string());
    Ok(args)
}

fn probe_https_curl(
    parsed: &tauri::Url,
    pinned_ip: IpAddr,
    method: &str,
    timeout: Duration,
) -> Result<HttpProbeHead, ProbeError> {
    let args = build_probe_https_curl_args(parsed, pinned_ip, method, timeout)
        .map_err(ProbeError::Fatal)?;

    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = run_command_with_timeout(
        "curl",
        &arg_refs,
        timeout + Duration::from_secs(2),
        MAX_HTTPS_CURL_OUTPUT_BYTES,
    )
    .map_err(|e| match e {
        TimedCmdError::Timeout(secs) => {
            ProbeError::Transient(format!("HTTPS probe timed out after {secs}s"))
        }
        TimedCmdError::NotFound => {
            ProbeError::Transient("curl not found for HTTPS probe".to_string())
        }
        TimedCmdError::Io(msg) => ProbeError::Transient(format!("HTTPS probe failed: {msg}")),
    })?;

    if output.stdout.len() >= MAX_HTTPS_CURL_OUTPUT_BYTES
        && matches!(
            parse_http_response_head_state(&output.stdout),
            HttpHeadParseState::Incomplete(_) | HttpHeadParseState::NeedMoreData
        )
    {
        return Err(ProbeError::Fatal(
            "HTTPS response headers exceeded maximum size without terminating".to_string(),
        ));
    }

    match parse_http_response_head(&output.stdout) {
        Ok(head) => Ok(head),
        Err(HttpHeadParseError::UnsafeRedirect(msg)) => Err(ProbeError::Fatal(msg)),
        Err(HttpHeadParseError::Malformed(_)) => Err(ProbeError::Transient(format!(
            "HTTPS probe returned no HTTP headers (status {:?})",
            output.status.code()
        ))),
    }
}

fn probe_single_hop(
    parsed: &tauri::Url,
    pinned_ip: IpAddr,
    method: &str,
    timeout: Duration,
) -> Result<HttpProbeHead, ProbeError> {
    match parsed.scheme() {
        "http" => probe_http_tcp(parsed, pinned_ip, method, timeout),
        "https" => probe_https_curl(parsed, pinned_ip, method, timeout),
        other => Err(ProbeError::Fatal(format!(
            "Unsupported scheme for probe: {other}"
        ))),
    }
}

fn pre_resolve_yt_dlp_url_with_validator<F>(
    raw_url: &str,
    mut validate_hop: F,
) -> Result<String, String>
where
    F: FnMut(&str, usize) -> Result<(tauri::Url, IpAddr), String>,
{
    let (mut current, mut current_ip) = validate_hop(raw_url, 0)?;
    let mut hops: usize = 0;
    let mut use_get_range = false;

    loop {
        let method = if use_get_range { "GET" } else { "HEAD" };
        let head = match probe_single_hop(&current, current_ip, method, Duration::from_secs(8)) {
            Ok(h) => h,
            Err(ProbeError::Fatal(msg)) => return Err(msg),
            Err(ProbeError::Transient(_)) if !use_get_range => {
                use_get_range = true;
                continue;
            }
            Err(ProbeError::Transient(_)) => break,
        };

        if !use_get_range && matches!(head.status, 405 | 501) {
            use_get_range = true;
            continue;
        }

        if matches!(head.status, 301 | 302 | 303 | 307 | 308) {
            let Some(loc) = head
                .location
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                break;
            };
            hops += 1;
            if hops > MAX_YT_DLP_REDIRECTS {
                return Err(format!(
                    "Too many redirects (exceeded limit of {MAX_YT_DLP_REDIRECTS})"
                ));
            }
            let next_url = current
                .join(loc)
                .map_err(|_| format!("Invalid redirect Location URL ({loc})"))?;
            let (validated_next, next_ip) = validate_hop(next_url.as_str(), hops)?;
            current = validated_next;
            current_ip = next_ip;
            use_get_range = false;
            continue;
        }

        break;
    }

    Ok(current.to_string())
}

fn pre_resolve_yt_dlp_url_rust(raw_url: &str) -> Result<String, String> {
    pre_resolve_yt_dlp_url_with_validator(raw_url, |u, _hop| {
        validate_safe_outbound_url_with_ip_rust(u)
    })
}

fn fetch_audio_from_url_with_timeout(
    url: &str,
    out_dir: &Path,
    timeout: Duration,
) -> Result<PathBuf, String> {
    fs::create_dir_all(out_dir).map_err(|e| format!("Failed creating audio dir: {e}"))?;
    let out_template = out_dir.join("%(title).60s.%(ext)s");
    let out_template_str = out_template.to_string_lossy().to_string();
    let output = run_command_with_timeout(
        "yt-dlp",
        &[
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
            &out_template_str,
            "--",
            url,
        ],
        timeout,
        4 * 1024 * 1024,
    )
    .map_err(|e| match e {
        TimedCmdError::NotFound => {
            "Failed to execute yt-dlp (ensure yt-dlp is installed)".to_string()
        }
        TimedCmdError::Timeout(secs) => format!("yt-dlp timed out after {secs}s"),
        TimedCmdError::Io(msg) => format!("Failed to execute yt-dlp: {msg}"),
    })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("yt-dlp failed: {}", stderr.trim()));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let file_line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .ok_or_else(|| "yt-dlp did not report downloaded filepath".to_string())?;
    Ok(PathBuf::from(file_line.trim()))
}

fn is_binary_document_ext(ext: &str) -> bool {
    matches!(ext, "pdf" | "docx" | "doc" | "rtf" | "odt")
}

fn extract_document_text(file_path: &Path, ext: &str, bytes: &[u8]) -> String {
    let lower = ext.to_ascii_lowercase();
    let path_str = file_path.to_string_lossy().to_string();
    let filename = file_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let doc_timeout = Duration::from_secs(12);
    let max_out_bytes = 10 * 1024 * 1024;

    if lower == "pdf" {
        if let Some(txt) = run_command_with_timeout(
            "pdftotext",
            &["-enc", "UTF-8", "--", &path_str, "-"],
            doc_timeout,
            max_out_bytes,
        )
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| s.len() >= 20)
        {
            return txt;
        }
        let py_script = r#"
import sys
p = sys.argv[1]
txt = ""
try:
    import pypdf
    r = pypdf.PdfReader(p)
    txt = "\n".join((pg.extract_text() or "") for pg in r.pages)
except Exception:
    try:
        import fitz
        doc = fitz.open(p)
        txt = "\n".join(pg.get_text() for pg in doc)
    except Exception:
        pass
sys.stdout.write(txt)
"#;
        if let Some(txt) = run_command_with_timeout(
            "python3",
            &["-c", py_script, &path_str],
            doc_timeout,
            max_out_bytes,
        )
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| s.len() >= 20)
        {
            return txt;
        }
        return format!(
            "[PDF Document: {filename}, {:.1} KB]",
            bytes.len() as f64 / 1024.0
        );
    }

    if matches!(lower.as_str(), "docx" | "doc" | "rtf" | "odt") {
        if cfg!(target_os = "macos") {
            if let Some(txt) = run_command_with_timeout(
                "textutil",
                &["-convert", "txt", "-stdout", "--", &path_str],
                doc_timeout,
                max_out_bytes,
            )
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
            {
                return txt;
            }
        }
        if matches!(lower.as_str(), "docx" | "odt") {
            let py_zip_script = r#"
import sys, zipfile, xml.etree.ElementTree as ET
p = sys.argv[1]
ext = sys.argv[2]
MAX_XML_BYTES = 4_194_304
txt = ""
try:
    with zipfile.ZipFile(p, "r") as z:
        target = "word/document.xml" if ext == "docx" else "content.xml"
        if target in z.namelist():
            with z.open(target) as f:
                data = f.read(MAX_XML_BYTES + 1)
            if len(data) <= MAX_XML_BYTES:
                root = ET.fromstring(data)
                parts = [t.strip() for t in root.itertext() if t and t.strip()]
                txt = "\n".join(parts)
except Exception:
    pass
sys.stdout.write(txt)
"#;
            if let Some(txt) = run_command_with_timeout(
                "python3",
                &["-c", py_zip_script, &path_str, &lower],
                doc_timeout,
                max_out_bytes,
            )
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
            {
                return txt;
            }
        }
        return format!(
            "[{} Document: {filename}, {:.1} KB]",
            lower.to_uppercase(),
            bytes.len() as f64 / 1024.0
        );
    }

    String::from_utf8_lossy(bytes).into_owned()
}

fn parse_subtitle_timestamp(raw: &str) -> Option<f64> {
    let clean = raw.trim().replace(',', ".");
    if clean.is_empty() {
        return None;
    }
    let parts: Vec<f64> = clean
        .split(':')
        .map(|p| p.trim().parse::<f64>().ok())
        .collect::<Option<Vec<f64>>>()?;
    if parts.iter().any(|n| !n.is_finite() || *n < 0.0) {
        return None;
    }
    match parts.len() {
        3 => Some(parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]),
        2 => Some(parts[0] * 60.0 + parts[1]),
        1 => Some(parts[0]),
        _ => None,
    }
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn parse_srt_vtt_cues(raw: &str) -> Vec<SubtitleCue> {
    let normalized = raw
        .trim_start_matches('\u{FEFF}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let mut blocks: Vec<Vec<&str>> = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for line in trimmed.split('\n') {
        let t = line.trim();
        if t.is_empty() {
            if !current.is_empty() {
                blocks.push(std::mem::take(&mut current));
            }
        } else {
            current.push(t);
        }
    }
    if !current.is_empty() {
        blocks.push(current);
    }

    let mut cues = Vec::new();
    for lines in blocks {
        let Some(tc_idx) = lines.iter().position(|l| l.contains("-->")) else {
            continue;
        };
        let Some((s_raw, e_part)) = lines[tc_idx].split_once("-->") else {
            continue;
        };
        let e_token = e_part.split_whitespace().next().unwrap_or("");
        let (Some(start), Some(end)) = (
            parse_subtitle_timestamp(s_raw),
            parse_subtitle_timestamp(e_token),
        ) else {
            continue;
        };
        if !start.is_finite() || !end.is_finite() || end <= start {
            continue;
        }
        let joined = lines[tc_idx + 1..].join(" ");
        let stripped = strip_html_tags(&joined);
        let text = stripped
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !text.is_empty() {
            let start_rounded = (start * 100.0).round() / 100.0;
            let end_rounded = (end * 100.0).round() / 100.0;
            cues.push(SubtitleCue {
                index: cues.len() + 1,
                start: start_rounded,
                end: end_rounded,
                start_sec: start_rounded,
                end_sec: end_rounded,
                text,
            });
        }
    }
    cues
}

fn read_project_data_asset_blocking(
    project_dir: String,
    asset_id: String,
    start_line: Option<usize>,
    limit: Option<usize>,
    query: Option<String>,
    parse_subtitles: Option<bool>,
) -> Result<DataAssetReadResponse, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let asset = proj
        .assets
        .iter()
        .find(|a| a.id == asset_id)
        .ok_or_else(|| format!("Asset '{asset_id}' not found"))?;
    if !asset.path.is_empty() && is_blocked_sensitive_path(Path::new(&asset.path)) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    let extracted_path = pdir
        .join("uploads")
        .join(format!("{}_extracted.txt", asset.id));
    let full_text = if extracted_path.exists() {
        fs::read_to_string(&extracted_path).unwrap_or_default()
    } else if !asset.path.is_empty() && Path::new(&asset.path).exists() {
        let asset_path = Path::new(&asset.path);
        let ext = asset_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if is_binary_document_ext(&ext) {
            let bytes = fs::read(asset_path).unwrap_or_default();
            let extracted = extract_document_text(asset_path, &ext, &bytes);
            if !extracted.trim().is_empty() {
                extracted
            } else {
                asset.data_preview.clone().unwrap_or_default()
            }
        } else {
            fs::read_to_string(asset_path)
                .unwrap_or_else(|_| asset.data_preview.clone().unwrap_or_default())
        }
    } else {
        asset.data_preview.clone().unwrap_or_default()
    };

    let all_lines: Vec<&str> = full_text.lines().collect();
    let total_lines = all_lines.len();
    let s_line = start_line.unwrap_or(1).max(1);
    let lim = limit.unwrap_or(120).clamp(1, 500);
    let q_lower = query
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let filtered: Vec<(usize, &str)> = all_lines
        .iter()
        .enumerate()
        .filter(|(_, line)| {
            q_lower
                .as_deref()
                .map(|q| line.to_lowercase().contains(q))
                .unwrap_or(true)
        })
        .map(|(i, l)| (i + 1, *l))
        .collect();
    let matched_lines = q_lower.as_ref().map(|_| filtered.len());
    let slice: Vec<(usize, &str)> = filtered.into_iter().skip(s_line - 1).take(lim).collect();
    let end_line = s_line + slice.len().saturating_sub(1);
    let content: String = slice
        .iter()
        .map(|(num, line)| {
            if q_lower.is_some() {
                format!("{num}: {line}")
            } else {
                (*line).to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .take(16000)
        .collect();

    let filename_lower = asset.filename.to_ascii_lowercase();
    let want_subs = parse_subtitles.unwrap_or(false)
        || filename_lower.ends_with(".srt")
        || filename_lower.ends_with(".vtt");
    let cues = if want_subs {
        let mut parsed = parse_srt_vtt_cues(&full_text);
        parsed.truncate(240);
        Some(parsed)
    } else {
        None
    };

    Ok(DataAssetReadResponse {
        ok: true,
        filename: asset.filename.clone(),
        total_lines,
        start_line: s_line,
        end_line,
        content,
        matched_lines,
        cues,
    })
}

#[tauri::command]
async fn read_project_data_asset(
    project_dir: String,
    asset_id: String,
    start_line: Option<usize>,
    limit: Option<usize>,
    query: Option<String>,
    parse_subtitles: Option<bool>,
) -> Result<DataAssetReadResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_project_data_asset_blocking(
            project_dir,
            asset_id,
            start_line,
            limit,
            query,
            parse_subtitles,
        )
    })
    .await
    .map_err(|e| format!("Read data asset task failed: {e}"))?
}

#[tauri::command]
fn browse_local_folder(dir_path: String) -> Result<BrowseFolderResponse, String> {
    let trimmed = dir_path.trim();
    if trimmed.is_empty() {
        return Err("Missing directory path".to_string());
    }
    let expanded = expand_home_path(trimmed);
    let resolved = expanded.canonicalize().unwrap_or(expanded);
    if is_blocked_sensitive_path(&resolved) {
        return Err("Access to sensitive system/credential directory is blocked.".to_string());
    }
    if !resolved.is_dir() {
        return Err(format!("Folder not found: {}", resolved.display()));
    }
    let mut files = Vec::new();
    let entries = fs::read_dir(&resolved).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = match path.file_name().and_then(|s| s.to_str()) {
            Some(n) if !n.starts_with('.') => n.to_string(),
            _ => continue,
        };
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let Some(kind) = classify_file_ext(&ext) else {
            continue;
        };
        let kind_str = match kind {
            MediaKind::Video => "video",
            MediaKind::Photo => "photo",
            MediaKind::Audio => "audio",
            MediaKind::Data => "data",
            MediaKind::Scene3d => "scene_3d",
        };
        let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        files.push(LocalFolderEntry {
            name,
            path: path.to_string_lossy().to_string(),
            kind: kind_str.to_string(),
            size_bytes,
        });
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    let truncated = files.len() > 120;
    files.truncate(120);
    Ok(BrowseFolderResponse {
        ok: true,
        dir_path: resolved.to_string_lossy().to_string(),
        files,
        truncated,
    })
}

fn build_asset_contact_sheet_blocking(
    project_dir: String,
    asset_id: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    count: Option<usize>,
) -> Result<ContactSheetResponse, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let asset = proj
        .assets
        .iter()
        .find(|a| a.id == asset_id)
        .ok_or_else(|| format!("Asset '{asset_id}' not found"))?;
    if !asset.path.is_empty() && is_blocked_sensitive_path(Path::new(&asset.path)) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    if !asset.proxy_path.is_empty() && is_blocked_sensitive_path(Path::new(&asset.proxy_path)) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    let out_dir = pdir.join("thumbs").join("contact_sheets");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let s = start_sec.unwrap_or(0.0).max(0.0);
    let e = end_sec.unwrap_or(0.0).max(0.0);
    let n = count.unwrap_or(6).clamp(1, 9);
    let has_window = s > 0.0 || e > 0.0;
    let safe_id: String = asset_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    let out_path = out_dir.join(format!(
        "{}_{}_{}_{}.jpg",
        if safe_id.is_empty() { "asset" } else { &safe_id },
        (s * 10.0).round() as u64,
        (e * 10.0).round() as u64,
        n
    ));

    let (timestamps, w, h) = if !has_window && !asset.keyframes.is_empty() {
        let pairs: Vec<(f64, PathBuf)> = asset
            .keyframes
            .iter()
            .filter(|k| {
                !k.thumb_path.is_empty()
                    && !is_blocked_sensitive_path(Path::new(&k.thumb_path))
                    && PathBuf::from(&k.thumb_path).exists()
            })
            .take(n)
            .map(|k| (k.time, PathBuf::from(&k.thumb_path)))
            .collect();
        if !pairs.is_empty() {
            let (cw, ch) = build_contact_sheet_jpeg(&pairs, &out_path).map_err(|err| err.to_string())?;
            (pairs.into_iter().map(|(t, _)| t).collect(), cw, ch)
        } else {
            extract_video_contact_sheet(Path::new(&asset.path), s, e, n, &out_path)
                .map_err(|err| err.to_string())?
        }
    } else if asset.kind == MediaKind::Photo {
        let src = if !asset.proxy_path.is_empty() && Path::new(&asset.proxy_path).exists() {
            PathBuf::from(&asset.proxy_path)
        } else {
            PathBuf::from(&asset.path)
        };
        let (cw, ch) = build_contact_sheet_jpeg(&[(0.0, src)], &out_path).map_err(|err| err.to_string())?;
        (vec![0.0], cw, ch)
    } else {
        extract_video_contact_sheet(Path::new(&asset.path), s, e, n, &out_path)
            .map_err(|err| err.to_string())?
    };

    let bytes = fs::read(&out_path).map_err(|err| err.to_string())?;
    Ok(ContactSheetResponse {
        ok: true,
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        timestamps,
        width: w,
        height: h,
    })
}

#[tauri::command]
async fn build_asset_contact_sheet(
    project_dir: String,
    asset_id: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    count: Option<usize>,
) -> Result<ContactSheetResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        build_asset_contact_sheet_blocking(project_dir, asset_id, start_sec, end_sec, count)
    })
    .await
    .map_err(|e| format!("Contact sheet task failed: {e}"))?
}

fn add_audio_url_blocking(project_dir: String, url: String) -> Result<MediaAsset, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let resolved_url = pre_resolve_yt_dlp_url_rust(&url)?;
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let downloaded = fetch_audio_from_url_with_timeout(
        &resolved_url,
        &pdir.join("audio"),
        Duration::from_secs(60),
    )?;
    let added = ingest_media_batch(&mut proj, &[(downloaded, MediaKind::Audio, None)])
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| "Failed to prepare downloaded audio".to_string())?;
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(added)
}

#[tauri::command]
async fn add_audio_url(project_dir: String, url: String) -> Result<MediaAsset, String> {
    tauri::async_runtime::spawn_blocking(move || add_audio_url_blocking(project_dir, url))
        .await
        .map_err(|e| format!("Audio fetch task failed: {e}"))?
}

fn add_audio_file_blocking(project_dir: String, file_path: String) -> Result<MediaAsset, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let src = expand_home_path(&file_path);
    if is_blocked_sensitive_path(&src) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    if !src.exists() {
        return Err(format!("Audio file not found: {file_path}"));
    }
    let added = ingest_media_batch(&mut proj, &[(src, MediaKind::Audio, None)])
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| "Failed to prepare audio file".to_string())?;
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(added)
}

#[tauri::command]
async fn add_audio_file(project_dir: String, file_path: String) -> Result<MediaAsset, String> {
    tauri::async_runtime::spawn_blocking(move || add_audio_file_blocking(project_dir, file_path))
        .await
        .map_err(|e| format!("Add audio file task failed: {e}"))?
}

fn upload_project_file_blocking(
    project_dir: String,
    filename: String,
    mime_type: Option<String>,
    base64_data: String,
) -> Result<UploadFileResponse, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;

    let raw_name = if filename.trim().is_empty() {
        format!("upload_{}.txt", now_millis())
    } else {
        filename.trim().to_string()
    };
    let safe_name: String = raw_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();

    let upload_dir = pdir.join("uploads");
    fs::create_dir_all(&upload_dir).map_err(|e| e.to_string())?;
    let dest = upload_dir.join(format!("{}_{safe_name}", now_millis()));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.trim())
        .map_err(|e| format!("Invalid base64 upload: {e}"))?;
    fs::write(&dest, &bytes).map_err(|e| e.to_string())?;

    let ext = dest
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mime = mime_type.unwrap_or_default().to_lowercase();

    let kind = if mime.starts_with("video/")
        || matches!(ext.as_str(), "mp4" | "mov" | "m4v" | "mkv" | "webm")
    {
        MediaKind::Video
    } else if mime.starts_with("image/")
        || matches!(
            ext.as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "heic" | "heif"
        )
    {
        MediaKind::Photo
    } else if mime.starts_with("audio/")
        || matches!(ext.as_str(), "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg")
    {
        MediaKind::Audio
    } else {
        MediaKind::Data
    };

    let (asset, text_excerpt) = match kind {
        MediaKind::Video | MediaKind::Photo | MediaKind::Audio => {
            let added = ingest_media_batch(&mut proj, &[(dest.clone(), kind, Some(raw_name))])
                .map_err(|e| e.to_string())?
                .into_iter()
                .next()
                .ok_or_else(|| "Failed to index uploaded media".to_string())?;
            (added, None)
        }
        MediaKind::Data | MediaKind::Scene3d => {
            let decoded = extract_document_text(&dest, &ext, &bytes);
            let excerpt: String = decoded.chars().take(6000).collect();
            let id = next_unique_asset_id(&proj.assets, "d");
            if is_binary_document_ext(&ext) && !decoded.trim().is_empty() {
                let extracted_file = upload_dir.join(format!("{id}_extracted.txt"));
                let _ = write_bytes_atomic(&extracted_file, decoded.as_bytes(), None, None);
            }
            let total_lines = decoded.lines().count();
            let srt_cue_count = if matches!(ext.as_str(), "srt" | "vtt") {
                parse_srt_vtt_cues(&decoded).len()
            } else {
                0
            };
            let caption = if ext == "csv" {
                format!(
                    "CSV dataset ({} rows, {:.1} KB)",
                    total_lines.saturating_sub(1),
                    bytes.len() as f64 / 1024.0
                )
            } else if srt_cue_count > 0 {
                format!("{} subtitles ({srt_cue_count} cues)", ext.to_uppercase())
            } else {
                let label = if ext.is_empty() {
                    "DOC".to_string()
                } else {
                    ext.to_uppercase()
                };
                format!(
                    "{label} document ({total_lines} lines, {:.1} KB)",
                    bytes.len() as f64 / 1024.0
                )
            };
            let asset = MediaAsset {
                id,
                path: dest.to_string_lossy().to_string(),
                filename: raw_name,
                kind: MediaKind::Data,
                width: 0,
                height: 0,
                duration_sec: 0.0,
                fps: 30.0,
                has_audio: false,
                proxy_path: dest.to_string_lossy().to_string(),
                thumb_path: String::new(),
                keyframes: Vec::new(),
                captured_at: None,
                data_preview: Some(excerpt.clone()),
                scene_config: None,
                attribution: None,
                signals: AssetSignals {
                    visual_caption: Some(caption),
                    tags: vec![
                        "data".to_string(),
                        if ext.is_empty() {
                            "doc".to_string()
                        } else {
                            ext.clone()
                        },
                        "uploaded".to_string(),
                    ],
                    ..AssetSignals::default()
                },
            };
            proj.assets.push(asset.clone());
            (asset, Some(excerpt))
        }
    };

    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(UploadFileResponse {
        ok: true,
        asset,
        project: proj,
        text_excerpt,
    })
}

#[tauri::command]
async fn upload_project_file(
    project_dir: String,
    filename: String,
    mime_type: Option<String>,
    base64_data: String,
) -> Result<UploadFileResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        upload_project_file_blocking(project_dir, filename, mime_type, base64_data)
    })
    .await
    .map_err(|e| format!("Upload task failed: {e}"))?
}

fn classify_file_ext(ext: &str) -> Option<MediaKind> {
    match ext {
        "mp4" | "mov" | "m4v" | "mkv" | "webm" | "avi" | "mts" | "m2ts" => Some(MediaKind::Video),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "heic" | "heif" | "bmp" | "tif" | "tiff" => {
            Some(MediaKind::Photo)
        }
        "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg" | "opus" | "aiff" | "aif" => {
            Some(MediaKind::Audio)
        }
        "csv" | "tsv" | "txt" | "md" | "json" | "srt" | "vtt" | "pdf" | "docx" | "doc"
        | "rtf" | "odt" => Some(MediaKind::Data),
        _ => None,
    }
}

fn import_project_paths_blocking(
    project_dir: String,
    paths: Vec<String>,
) -> Result<ImportPathsResponse, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let upload_dir = pdir.join("uploads");
    fs::create_dir_all(&upload_dir).map_err(|e| e.to_string())?;

    // Expand dropped files & top-level directory contents (skipping sensitive & hidden/junk files)
    let mut candidate_files: Vec<PathBuf> = Vec::new();
    let mut blocked_count = 0usize;
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let expanded = expand_home_path(trimmed);
        if is_blocked_sensitive_path(&expanded) {
            blocked_count += 1;
            continue;
        }
        let Ok(canon) = fs::canonicalize(&expanded) else {
            continue;
        };
        if is_blocked_sensitive_path(&canon) {
            blocked_count += 1;
            continue;
        }
        if canon.is_dir() {
            if let Ok(entries) = fs::read_dir(&canon) {
                let mut children: Vec<PathBuf> = Vec::new();
                for entry in entries.flatten() {
                    let cp = entry.path();
                    if is_blocked_sensitive_path(&cp) {
                        blocked_count += 1;
                        continue;
                    }
                    let Ok(canon_cp) = fs::canonicalize(&cp) else {
                        continue;
                    };
                    if is_blocked_sensitive_path(&canon_cp) {
                        blocked_count += 1;
                        continue;
                    }
                    if canon_cp.is_file() {
                        children.push(canon_cp);
                    }
                }
                children.sort();
                candidate_files.extend(children);
            }
        } else if canon.is_file() {
            candidate_files.push(canon);
        }
    }

    let mut media_batch: Vec<(PathBuf, MediaKind, String)> = Vec::new();
    let mut added_assets: Vec<MediaAsset> = Vec::new();
    let base_ts = now_millis();

    for (idx, src) in candidate_files.into_iter().enumerate() {
        if is_blocked_sensitive_path(&src) {
            blocked_count += 1;
            continue;
        }
        let raw_name = match src.file_name().and_then(|s| s.to_str()) {
            Some(n) if !n.trim().is_empty() => n.trim().to_string(),
            _ => continue,
        };
        if raw_name.starts_with('.') {
            continue;
        }
        let ext = src
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let Some(kind) = classify_file_ext(&ext) else {
            continue;
        };

        let safe_name: String = raw_name
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let dest = upload_dir.join(format!("{}_{}_{safe_name}", base_ts, idx));
        fs::copy(&src, &dest)
            .map_err(|e| format!("Failed to copy {} into project: {e}", raw_name))?;

        match kind {
            MediaKind::Video | MediaKind::Photo | MediaKind::Audio => {
                media_batch.push((dest, kind, raw_name));
            }
            MediaKind::Data | MediaKind::Scene3d => {
                let bytes = fs::read(&dest).unwrap_or_default();
                let decoded = extract_document_text(&dest, &ext, &bytes);
                let excerpt: String = decoded.chars().take(6000).collect();
                let id = next_unique_asset_id(&proj.assets, "d");
                if is_binary_document_ext(&ext) && !decoded.trim().is_empty() {
                    let extracted_file = upload_dir.join(format!("{id}_extracted.txt"));
                    let _ = write_bytes_atomic(&extracted_file, decoded.as_bytes(), None, None);
                }
                let asset = MediaAsset {
                    id,
                    path: dest.to_string_lossy().to_string(),
                    filename: raw_name,
                    kind: MediaKind::Data,
                    width: 0,
                    height: 0,
                    duration_sec: 0.0,
                    fps: 30.0,
                    has_audio: false,
                    proxy_path: dest.to_string_lossy().to_string(),
                    thumb_path: String::new(),
                    keyframes: Vec::new(),
                    captured_at: None,
                    data_preview: Some(excerpt),
                    scene_config: None,
                    attribution: None,
                    signals: AssetSignals::default(),
                };
                proj.assets.push(asset.clone());
                added_assets.push(asset);
            }
        }
    }

    if !media_batch.is_empty() {
        let batch_items: Vec<(PathBuf, MediaKind, Option<String>)> = media_batch
            .into_iter()
            .map(|(p, k, name)| (p, k, Some(name)))
            .collect();
        let added = ingest_media_batch(&mut proj, &batch_items).map_err(|e| e.to_string())?;
        added_assets.extend(added);
    }

    if added_assets.is_empty() {
        if blocked_count > 0 {
            return Err("Access to sensitive file or directory is blocked".to_string());
        }
        return Err(
            "No supported media files found (supports MP4, MOV, WebM, PNG, JPG, WebP, HEIC, MP3, WAV, CSV, SRT)"
                .to_string(),
        );
    }

    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(ImportPathsResponse {
        ok: true,
        assets: added_assets,
        project: proj,
    })
}

#[tauri::command]
async fn import_project_paths(
    project_dir: String,
    paths: Vec<String>,
) -> Result<ImportPathsResponse, String> {
    tauri::async_runtime::spawn_blocking(move || import_project_paths_blocking(project_dir, paths))
        .await
        .map_err(|e| format!("Import task failed: {e}"))?
}

#[tauri::command]
fn remove_project_asset(
    project_dir: String,
    asset_id: String,
) -> Result<RemoveAssetResponse, String> {
    let canon_pdir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&canon_pdir).map_err(|e| e.to_string())?;

    if let Some(target) = proj.assets.iter().find(|a| a.id == asset_id).cloned() {
        let clean_file = |p: &str| {
            if p.is_empty() {
                return;
            }
            if let Ok(canon_file) = fs::canonicalize(p) {
                if canon_file.starts_with(&canon_pdir)
                    && canon_file != canon_pdir
                    && canon_file.is_file()
                {
                    let _ = fs::remove_file(&canon_file);
                }
            }
        };
        clean_file(&target.path);
        clean_file(&target.proxy_path);
        clean_file(&target.thumb_path);
        for kf in &target.keyframes {
            clean_file(&kf.thumb_path);
        }
        proj.assets.retain(|a| a.id != asset_id);
        save_project(&proj).map_err(|e| e.to_string())?;
    }

    Ok(RemoveAssetResponse {
        ok: true,
        project: proj,
    })
}

fn analyze_reference_video_blocking(url: String) -> ReferenceVideoAnalysis {
    let raw_url = url.trim().to_string();
    let resolved_url = match pre_resolve_yt_dlp_url_rust(&raw_url) {
        Ok(u) => u,
        Err(err) => {
            return ReferenceVideoAnalysis {
                ok: false,
                url: raw_url,
                title: None,
                uploader: None,
                duration_sec: None,
                tags: None,
                chapters: None,
                description: None,
                thumbnail_data_url: None,
                error: Some(err),
            };
        }
    };

    let output = run_command_with_timeout(
        "yt-dlp",
        &["--dump-json", "--no-download", "--no-playlist", "--", resolved_url.as_str()],
        Duration::from_secs(60),
        10 * 1024 * 1024,
    );

    match output {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            match serde_json::from_str::<serde_json::Value>(&stdout) {
                Ok(info) => {
                    let tags = info.get("tags").and_then(|v| v.as_array()).map(|arr| {
                        arr.iter()
                            .filter_map(|t| t.as_str().map(String::from))
                            .take(14)
                            .collect::<Vec<_>>()
                    });
                    let chapters = info.get("chapters").and_then(|v| v.as_array()).map(|arr| {
                        arr.iter()
                            .take(14)
                            .map(|c| ReferenceChapter {
                                title: c
                                    .get("title")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                start_time: c
                                    .get("start_time")
                                    .and_then(|v| v.as_f64())
                                    .unwrap_or(0.0),
                                end_time: c
                                    .get("end_time")
                                    .and_then(|v| v.as_f64())
                                    .unwrap_or(0.0),
                            })
                            .collect::<Vec<_>>()
                    });
                    let description = info
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(|s| s.chars().take(1200).collect());

                    ReferenceVideoAnalysis {
                        ok: true,
                        url: raw_url,
                        title: info.get("title").and_then(|v| v.as_str()).map(String::from),
                        uploader: info
                            .get("uploader")
                            .or_else(|| info.get("channel"))
                            .and_then(|v| v.as_str())
                            .map(String::from),
                        duration_sec: info.get("duration").and_then(|v| v.as_f64()),
                        tags,
                        chapters,
                        description,
                        thumbnail_data_url: None,
                        error: None,
                    }
                }
                Err(e) => ReferenceVideoAnalysis {
                    ok: false,
                    url: raw_url,
                    title: None,
                    uploader: None,
                    duration_sec: None,
                    tags: None,
                    chapters: None,
                    description: None,
                    thumbnail_data_url: None,
                    error: Some(format!("Failed to parse yt-dlp output: {e}")),
                },
            }
        }
        Ok(out) => ReferenceVideoAnalysis {
            ok: false,
            url: raw_url,
            title: None,
            uploader: None,
            duration_sec: None,
            tags: None,
            chapters: None,
            description: None,
            thumbnail_data_url: None,
            error: Some(String::from_utf8_lossy(&out.stderr).trim().to_string()),
        },
        Err(TimedCmdError::Timeout(secs)) => ReferenceVideoAnalysis {
            ok: false,
            url: raw_url,
            title: None,
            uploader: None,
            duration_sec: None,
            tags: None,
            chapters: None,
            description: None,
            thumbnail_data_url: None,
            error: Some(format!("yt-dlp timed out after {secs}s")),
        },
        Err(TimedCmdError::NotFound) => ReferenceVideoAnalysis {
            ok: false,
            url: raw_url,
            title: None,
            uploader: None,
            duration_sec: None,
            tags: None,
            chapters: None,
            description: None,
            thumbnail_data_url: None,
            error: Some(
                "yt-dlp is not installed. Install it (e.g. `brew install yt-dlp`) to analyze reference URLs."
                    .to_string(),
            ),
        },
        Err(TimedCmdError::Io(msg)) => ReferenceVideoAnalysis {
            ok: false,
            url: raw_url,
            title: None,
            uploader: None,
            duration_sec: None,
            tags: None,
            chapters: None,
            description: None,
            thumbnail_data_url: None,
            error: Some(format!("Failed to execute yt-dlp: {msg}")),
        },
    }
}

#[tauri::command]
async fn search_online_resources(
    kind: String,
    query: String,
    orientation: Option<String>,
    limit: Option<usize>,
    search_mode: Option<String>,
    pexels_key: Option<String>,
    pixabay_key: Option<String>,
) -> Result<resource_scout::SearchOnlineResourcesResponse, String> {
    resource_scout::search_online_resources_impl(
        kind,
        query,
        orientation.unwrap_or_else(|| "landscape".to_string()),
        limit.unwrap_or(6),
        search_mode.unwrap_or_else(|| "auto".to_string()),
        pexels_key.unwrap_or_default(),
        pixabay_key.unwrap_or_default(),
    )
    .await
}

#[tauri::command]
async fn fetch_candidate_thumbnails(
    urls: Vec<String>,
) -> Result<resource_scout::FetchThumbnailsResponse, String> {
    resource_scout::fetch_candidate_thumbnails_impl(urls).await
}

#[tauri::command]
async fn import_online_resource(
    params: resource_scout::ImportOnlineResourceParams,
) -> Result<resource_scout::ImportOnlineResourceResponse, String> {
    resource_scout::import_online_resource_impl(params).await
}

#[tauri::command]
async fn synthesize_voiceover(
    params: tts::SynthesizeVoiceoverParams,
) -> Result<tts::SynthesizeVoiceoverResponse, String> {
    tts::synthesize_voiceover_impl(params).await
}

#[tauri::command]
async fn probe_voiceover_provider(
    params: tts::ProbeVoiceoverParams,
) -> Result<tts::TtsProbeResponse, String> {
    tts::probe_voiceover_provider_impl(params).await
}

#[tauri::command]
async fn preview_voiceover_tts(
    params: tts::PreviewVoiceoverParams,
) -> Result<tts::TtsPreviewResponse, String> {
    tts::preview_voiceover_tts_impl(params).await
}

#[tauri::command]
async fn transcribe_asset(
    params: transcribe::TranscribeAssetParams,
) -> Result<transcribe::TranscribeAssetResponse, String> {
    transcribe::transcribe_asset_impl(params).await
}

#[tauri::command]
async fn analyze_reference_video(url: String) -> ReferenceVideoAnalysis {
    let fallback_url = url.clone();
    tauri::async_runtime::spawn_blocking(move || analyze_reference_video_blocking(url))
        .await
        .unwrap_or_else(|e| ReferenceVideoAnalysis {
            ok: false,
            url: fallback_url,
            title: None,
            uploader: None,
            duration_sec: None,
            tags: None,
            chapters: None,
            description: None,
            thumbnail_data_url: None,
            error: Some(format!("Reference analysis task failed: {e}")),
        })
}

const MAX_REF_CONTACT_SHEET_BYTES: u64 = 8 * 1024 * 1024;
const ALLOWED_REF_VIDEO_EXTS: &[&str] = &["mp4", "mov", "mkv", "webm", "m4v", "avi"];
static REF_BLUEPRINT_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn is_symlink_path(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
}

fn is_valid_style_recipe_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    if !bytes[1..]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return false;
    }
    let upper = id.to_ascii_uppercase();
    !matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn style_recipes_dirs() -> Result<(PathBuf, PathBuf), String> {
    let home = resolve_home_dir().ok_or_else(|| "Home directory unavailable".to_string())?;
    let openvideo_dir = PathBuf::from(home).join(".openvideo");
    let recipes_dir = openvideo_dir.join("style_recipes");
    Ok((openvideo_dir, recipes_dir))
}

fn format_iso8601_utc_now() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = dur.as_secs() as i64;
    let millis = dur.subsec_millis();
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn parse_iso8601_to_epoch_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19
        || !b[..19].is_ascii()
        || b[4] != b'-'
        || b[7] != b'-'
        || (b[10] != b'T' && b[10] != b' ')
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let m: i64 = s[5..7].parse().ok()?;
    let d: i64 = s[8..10].parse().ok()?;
    let hh: i64 = s[11..13].parse().ok()?;
    let mm: i64 = s[14..16].parse().ok()?;
    let ss: i64 = s[17..19].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || hh > 23 || mm > 59 || ss > 60 {
        return None;
    }
    // Days since 1970-01-01 (Howard Hinnant's algorithm inverse)
    let yr = y - if m <= 2 { 1 } else { 0 };
    let era = if yr >= 0 { yr } else { yr - 399 } / 400;
    let yoe = (yr - era * 400) as u64;
    let mp = (m + if m > 2 { -3 } else { 9 }) as u64;
    let doy = (153 * mp + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe as i64 - 719_468;
    let secs = days * 86_400 + hh * 3600 + mm * 60 + ss;
    let mut ms: i64 = 0;
    if b.len() > 19 && b[19] == b'.' {
        let frac: String = s[20..].chars().take_while(|c| c.is_ascii_digit()).take(3).collect();
        if !frac.is_empty() {
            let mut padded = frac;
            while padded.len() < 3 {
                padded.push('0');
            }
            ms = padded.parse().unwrap_or(0);
        }
    }
    Some(secs * 1000 + ms)
}

fn recipe_created_at_sort_key(val: &serde_json::Value) -> (i64, String) {
    match val.get("created_at") {
        Some(serde_json::Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                (i, i.to_string())
            } else if let Some(f) = n.as_f64().filter(|f| f.is_finite()) {
                (f.round() as i64, format!("{f}"))
            } else {
                (0, String::new())
            }
        }
        Some(serde_json::Value::String(s)) => {
            let trimmed = s.trim();
            if let Some(ms) = parse_iso8601_to_epoch_ms(trimmed) {
                (ms, trimmed.to_string())
            } else if let Ok(num) = trimmed.parse::<i64>() {
                (num, trimmed.to_string())
            } else {
                (0, trimmed.to_string())
            }
        }
        _ => (0, String::new()),
    }
}

fn analyze_local_reference_video_blocking(
    file_path: String,
    project_dir: Option<String>,
    max_frames: Option<usize>,
) -> Result<LocalReferenceAnalysisResponse, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("Missing filePath".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Forbidden reference file path".to_string());
    }
    let expanded = expand_home_path(trimmed);
    if is_blocked_sensitive_path(Path::new(trimmed)) || is_blocked_sensitive_path(&expanded) {
        return Err("Forbidden reference file path".to_string());
    }
    let resolved = resolve_real_path_safe(&expanded);
    if is_blocked_sensitive_path(&resolved) {
        return Err("Forbidden reference file path".to_string());
    }
    let meta = fs::metadata(&resolved)
        .map_err(|_| format!("Reference video file not found: {}", resolved.display()))?;
    if !meta.is_file() {
        return Err(format!(
            "Reference path is not a regular file: {}",
            resolved.display()
        ));
    }
    let ext = resolved
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_REF_VIDEO_EXTS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported reference video extension '.{ext}'. Supported formats: .mp4, .mov, .mkv, .webm, .m4v, .avi"
        ));
    }

    let clamped_frames = max_frames.unwrap_or(12).clamp(3, 12);
    let mut sheet_dir = std::env::temp_dir();
    let mut is_temp_sheet = true;
    if let Some(raw_pdir) = project_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(valid_pdir) = validate_safe_project_dir(raw_pdir, true) {
            let cache_dir = valid_pdir.join("cache");
            if !is_symlink_path(&cache_dir) && fs::create_dir_all(&cache_dir).is_ok() {
                let cache_ok = fs::symlink_metadata(&cache_dir)
                    .map(|m| !m.file_type().is_symlink() && m.is_dir())
                    .unwrap_or(false);
                if cache_ok {
                    sheet_dir = cache_dir;
                    is_temp_sheet = false;
                }
            }
        }
    }

    let seq = REF_BLUEPRINT_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let sheet_path = sheet_dir.join(format!(
        "ref_sheet_{}_{}_{}.jpg",
        std::process::id(),
        seq,
        now_millis()
    ));

    let analysis_res = video_core::reference::analyze_reference_video(
        &resolved,
        Some(&sheet_path),
        clamped_frames,
    );

    let mut contact_sheet_data_url: Option<String> = None;
    let mut fingerprint = match analysis_res {
        Ok(fp) => fp,
        Err(err) => {
            if is_temp_sheet {
                let _ = fs::remove_file(&sheet_path);
            }
            return Err(format!("Failed to analyze reference video: {err}"));
        }
    };

    if let Ok(sheet_meta) = fs::symlink_metadata(&sheet_path) {
        if sheet_meta.is_file()
            && !sheet_meta.file_type().is_symlink()
            && sheet_meta.len() > 0
            && sheet_meta.len() <= MAX_REF_CONTACT_SHEET_BYTES
        {
            if let Ok(bytes) = fs::read(&sheet_path) {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                contact_sheet_data_url = Some(format!("data:image/jpeg;base64,{b64}"));
            }
        }
    }

    if is_temp_sheet {
        let _ = fs::remove_file(&sheet_path);
        fingerprint.contact_sheet_path = None;
    }

    Ok(LocalReferenceAnalysisResponse {
        ok: true,
        fingerprint,
        contact_sheet_data_url,
    })
}

#[tauri::command]
async fn analyze_local_reference_video(
    file_path: String,
    project_dir: Option<String>,
    max_frames: Option<usize>,
) -> Result<LocalReferenceAnalysisResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        analyze_local_reference_video_blocking(file_path, project_dir, max_frames)
    })
    .await
    .map_err(|e| format!("Local reference analysis task failed: {e}"))?
}

fn list_style_recipes_in(openvideo_dir: &Path, recipes_dir: &Path) -> Vec<serde_json::Value> {
    if is_symlink_path(openvideo_dir) || is_symlink_path(recipes_dir) {
        return Vec::new();
    }
    let Ok(dir_meta) = fs::symlink_metadata(recipes_dir) else {
        return Vec::new();
    };
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(recipes_dir) else {
        return Vec::new();
    };
    let mut recipes: Vec<serde_json::Value> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_json = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.ends_with(".json"))
            .unwrap_or(false);
        if !is_json {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
            if parsed.is_object() {
                recipes.push(parsed);
            }
        }
    }
    recipes.sort_by_key(|r| std::cmp::Reverse(recipe_created_at_sort_key(r)));
    recipes
}

#[tauri::command]
async fn list_style_recipes() -> Result<Vec<serde_json::Value>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let (openvideo_dir, recipes_dir) = style_recipes_dirs()?;
        Ok(list_style_recipes_in(&openvideo_dir, &recipes_dir))
    })
    .await
    .map_err(|e| format!("List style recipes task failed: {e}"))?
}

fn save_style_recipe_in(
    openvideo_dir: &Path,
    recipes_dir: &Path,
    recipe: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut obj = match recipe {
        serde_json::Value::Object(map) => map,
        _ => return Err("Missing or invalid recipe object".to_string()),
    };
    let trimmed_name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Recipe name is required".to_string())?
        .to_string();

    let raw_id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    let id = if is_valid_style_recipe_id(raw_id) {
        raw_id.to_string()
    } else {
        let seq = REF_BLUEPRINT_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        format!("bp_{}_{:08x}", now_millis(), (seq & 0xffff_ffff) as u32)
    };

    let now_iso = format_iso8601_utc_now();
    let created_at = match obj.get("created_at") {
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => {
            serde_json::Value::String(s.trim().to_string())
        }
        Some(serde_json::Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => {
            serde_json::Value::Number(n.clone())
        }
        _ => serde_json::Value::String(now_iso.clone()),
    };

    obj.insert("id".to_string(), serde_json::Value::String(id.clone()));
    obj.insert("name".to_string(), serde_json::Value::String(trimmed_name));
    obj.insert("created_at".to_string(), created_at);
    obj.insert("updated_at".to_string(), serde_json::Value::String(now_iso));
    let saved = serde_json::Value::Object(obj);

    if is_symlink_path(openvideo_dir) || is_symlink_path(recipes_dir) {
        return Err("Refusing to write to symlinked recipes directory".to_string());
    }
    fs::create_dir_all(recipes_dir)
        .map_err(|e| format!("Failed creating recipes directory: {e}"))?;
    if is_symlink_path(recipes_dir) {
        return Err("Refusing to write to symlinked recipes directory".to_string());
    }

    let target_path = recipes_dir.join(format!("{id}.json"));
    if let Ok(meta) = fs::symlink_metadata(&target_path) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("Refusing to overwrite symlinked or non-regular recipe file".to_string());
        }
    }

    write_json_atomic(&target_path, &saved, Some(0o600), Some(0o700))?;
    Ok(saved)
}

#[tauri::command]
async fn save_style_recipe(recipe: serde_json::Value) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (openvideo_dir, recipes_dir) = style_recipes_dirs()?;
        save_style_recipe_in(&openvideo_dir, &recipes_dir, recipe)
    })
    .await
    .map_err(|e| format!("Save style recipe task failed: {e}"))?
}

fn delete_style_recipe_in(
    openvideo_dir: &Path,
    recipes_dir: &Path,
    id: String,
) -> Result<bool, String> {
    let trimmed = id.trim();
    if !is_valid_style_recipe_id(trimmed) {
        return Err("Invalid recipe id".to_string());
    }
    if is_symlink_path(openvideo_dir) || is_symlink_path(recipes_dir) {
        return Err("Refusing to delete from symlinked recipes directory".to_string());
    }
    let target_path = recipes_dir.join(format!("{trimmed}.json"));
    match fs::symlink_metadata(&target_path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(format!("Failed inspecting recipe file: {err}")),
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("Refusing to delete symlinked or non-regular recipe file".to_string());
            }
            fs::remove_file(&target_path)
                .map_err(|e| format!("Failed deleting recipe file: {e}"))?;
            Ok(true)
        }
    }
}

#[tauri::command]
async fn delete_style_recipe(id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (openvideo_dir, recipes_dir) = style_recipes_dirs()?;
        delete_style_recipe_in(&openvideo_dir, &recipes_dir, id)
    })
    .await
    .map_err(|e| format!("Delete style recipe task failed: {e}"))?
}

fn lint_and_fix_blocking(project_dir: String, autofix: bool) -> Result<(Project, LintReport), String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let assets = proj.assets.clone();
    if autofix {
        if let Some(tl) = proj.active_timeline_mut() {
            auto_fix_timeline(tl, &assets);
        }
    }
    let report = {
        let tl = proj.active_timeline().ok_or("Missing active branch")?;
        lint_timeline(tl, &assets)
    };
    proj.lint_report = Some(report.clone());
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok((proj, report))
}

#[tauri::command]
async fn lint_and_fix(project_dir: String, autofix: bool) -> Result<(Project, LintReport), String> {
    tauri::async_runtime::spawn_blocking(move || lint_and_fix_blocking(project_dir, autofix))
        .await
        .map_err(|e| format!("Lint task failed: {e}"))?
}

fn render_mp4_blocking(
    project_dir: String,
    out_path: String,
    crf: Option<u8>,
    audio_master_loudnorm: Option<bool>,
    duck_multiplier: Option<f64>,
) -> Result<String, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let resolved_out = validate_safe_output_path(&out_path, Some(".mp4"))?;
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let tl = proj.active_timeline().ok_or("Missing active branch")?;
    let mut opts = RenderOptions {
        out_path: resolved_out,
        work_dir: pdir.join("render_cache").join(&tl.name),
        crf: crf.unwrap_or(19),
        skip_overlays: false,
        audio_master_loudnorm: audio_master_loudnorm.unwrap_or(true),
        ..Default::default()
    };
    if let Some(dm) = duck_multiplier.filter(|v| v.is_finite() && *v > 0.0) {
        opts.duck_multiplier = dm.clamp(0.05, 1.0);
    }
    let out = render_timeline_to_mp4(tl, &proj.assets, &opts).map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().to_string())
}

#[tauri::command]
async fn render_mp4(
    project_dir: String,
    out_path: String,
    crf: Option<u8>,
    audio_master_loudnorm: Option<bool>,
    duck_multiplier: Option<f64>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        render_mp4_blocking(
            project_dir,
            out_path,
            crf,
            audio_master_loudnorm,
            duck_multiplier,
        )
    })
    .await
    .map_err(|e| format!("Render task failed: {e}"))?
}

fn export_xml_blocking(project_dir: String, out_path: String) -> Result<String, String> {
    let pdir = validate_safe_project_dir(&project_dir, true)?;
    let resolved_out = validate_safe_output_path(&out_path, Some(".fcpxml"))?;
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let tl = proj.active_timeline().ok_or("Missing active branch")?;
    export_fcpxml(tl, &proj.assets, &resolved_out).map_err(|e| e.to_string())?;
    Ok(resolved_out.to_string_lossy().to_string())
}

#[tauri::command]
async fn export_xml(project_dir: String, out_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || export_xml_blocking(project_dir, out_path))
        .await
        .map_err(|e| format!("Export FCPXML task failed: {e}"))?
}

fn configured_updater_pubkey(app: &tauri::AppHandle) -> Option<String> {
    if let Some(pk) = option_env!("TAURI_SIGNING_PUBLIC_KEY") {
        let trimmed = pk.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

#[tauri::command]
fn get_updater_status(app: tauri::AppHandle) -> UpdaterStatus {
    UpdaterStatus {
        current_version: app.package_info().version.to_string(),
        build_commit: env!("OPENVIDEO_BUILD_COMMIT").to_string(),
        native_updater_configured: configured_updater_pubkey(&app).is_some(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    }
}

#[cfg(desktop)]
fn normalize_update_channel(channel: &str) -> &'static str {
    if channel.eq_ignore_ascii_case("beta") {
        "beta"
    } else {
        "stable"
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn check_channel_update(
    app: tauri::AppHandle,
    channel: String,
) -> Result<Option<ChannelUpdateMeta>, String> {
    let normalized = normalize_update_channel(&channel);
    let endpoint_str = if normalized == "beta" {
        BETA_UPDATER_ENDPOINT
    } else {
        STABLE_UPDATER_ENDPOINT
    };
    let endpoint = tauri::Url::parse(endpoint_str).map_err(|e| e.to_string())?;

    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;

    let maybe_update = updater.check().await.map_err(|e| e.to_string())?;
    let state = app.state::<StagedUpdateState>();

    if let Some(update) = maybe_update {
        let meta = ChannelUpdateMeta {
            version: update.version.clone(),
            current_version: update.current_version.clone(),
            date: update.date.map(|d| d.to_string()),
            body: update.body.clone(),
            channel: normalized.to_string(),
        };
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "Updater state lock poisoned".to_string())?;
        let keep_existing_bytes = guard
            .as_ref()
            .is_some_and(|s| s.channel == normalized && s.update.version == update.version && s.bytes.is_some());
        if !keep_existing_bytes {
            *guard = Some(StagedUpdate {
                channel: normalized.to_string(),
                update,
                bytes: None,
            });
        }
        Ok(Some(meta))
    } else {
        if let Ok(mut guard) = state.0.lock() {
            *guard = None;
        }
        Ok(None)
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn download_channel_update(
    app: tauri::AppHandle,
    on_event: tauri::ipc::Channel<UpdateDownloadEvent>,
) -> Result<(), String> {
    let state = app.state::<StagedUpdateState>();
    let (update, expected_version, expected_channel, already_downloaded) = {
        let guard = state
            .0
            .lock()
            .map_err(|_| "Updater state lock poisoned".to_string())?;
        let staged = guard
            .as_ref()
            .ok_or_else(|| "No pending update to download".to_string())?;
        (
            staged.update.clone(),
            staged.update.version.clone(),
            staged.channel.clone(),
            staged.bytes.is_some(),
        )
    };

    if already_downloaded {
        let _ = on_event.send(UpdateDownloadEvent::Finished);
        return Ok(());
    }

    let mut first_chunk = true;
    let bytes = update
        .download(
            |chunk_length, content_length| {
                if first_chunk {
                    first_chunk = false;
                    let _ = on_event.send(UpdateDownloadEvent::Started { content_length });
                }
                let _ = on_event.send(UpdateDownloadEvent::Progress { chunk_length });
            },
            || {
                let _ = on_event.send(UpdateDownloadEvent::Finished);
            },
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Updater state lock poisoned".to_string())?;
    if let Some(staged) = guard.as_mut() {
        if staged.update.version == expected_version && staged.channel == expected_channel {
            staged.bytes = Some(bytes);
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallUpdateResult {
    relaunching: bool,
}

/// Given an executable path inside a macOS `.app` bundle
/// (`.../OpenVideo.app/Contents/MacOS/<binary>`), returns the enclosing `.app` bundle path.
#[cfg(any(all(desktop, target_os = "macos"), test))]
fn find_macos_app_bundle(exe: &Path) -> Option<PathBuf> {
    let macos_dir = exe.parent()?;
    if macos_dir.file_name().and_then(|n| n.to_str()) != Some("MacOS") {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name().and_then(|n| n.to_str()) != Some("Contents") {
        return None;
    }
    let bundle_dir = contents_dir.parent()?;
    if bundle_dir.extension().and_then(|e| e.to_str()) != Some("app") {
        return None;
    }
    Some(bundle_dir.to_path_buf())
}

#[cfg(all(desktop, target_os = "macos"))]
fn spawn_macos_relaunch_helper(pid: u32, app_bundle: &Path) -> Result<(), String> {
    use std::os::unix::process::CommandExt;

    let bundle_str = app_bundle
        .to_str()
        .ok_or_else(|| "Invalid macOS app bundle path".to_string())?;
    // Wait for the current process to fully terminate before relaunching via LaunchServices
    // (`open`), mirroring Sparkle / Squirrel.Mac (ShipIt) so macOS Dock never sees overlapping
    // instances or leaves a stale duplicate Recent Apps icon behind.
    let script = r#"
pid="$1"
app="$2"
i=0
while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 300 ]; do
  sleep 0.1
  i=$((i + 1))
done
sleep 0.25
lsreg="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$lsreg" ]; then
  "$lsreg" -f "$app" >/dev/null 2>&1 || true
fi
open "$app"
"#;

    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", script, "_", &pid.to_string(), bundle_str])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);

    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to spawn macOS relaunch helper: {e}"))
}

#[cfg(desktop)]
#[tauri::command]
async fn install_channel_update(
    app: tauri::AppHandle,
    relaunch: Option<bool>,
) -> Result<InstallUpdateResult, String> {
    let state = app.state::<StagedUpdateState>();
    let (update, bytes) = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "Updater state lock poisoned".to_string())?;
        let staged = guard
            .take()
            .ok_or_else(|| "No staged update ready to install".to_string())?;
        let bytes = staged
            .bytes
            .ok_or_else(|| "Update payload has not finished downloading".to_string())?;
        (staged.update, bytes)
    };

    // Capture the enclosing `.app` bundle path BEFORE `update.install` replaces it on disk.
    #[cfg(target_os = "macos")]
    let macos_bundle = std::env::current_exe()
        .ok()
        .and_then(|exe| find_macos_app_bundle(&exe));

    update.install(&bytes).map_err(|e| e.to_string())?;

    let should_relaunch = relaunch.unwrap_or(false);
    #[cfg(target_os = "macos")]
    if should_relaunch {
        if let Some(bundle_path) = macos_bundle {
            if spawn_macos_relaunch_helper(std::process::id(), &bundle_path).is_ok() {
                let app_for_exit = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(80));
                    app_for_exit.exit(0);
                });
                return Ok(InstallUpdateResult { relaunching: true });
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = should_relaunch;

    Ok(InstallUpdateResult { relaunching: false })
}

#[cfg(desktop)]
#[tauri::command]
fn clear_staged_update(app: tauri::AppHandle) {
    if let Ok(mut guard) = app.state::<StagedUpdateState>().0.lock() {
        *guard = None;
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid external URL".to_string());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "Invalid external URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http(s) URLs can be opened externally".to_string());
    }
    let safe_url = parsed.as_str();
    #[cfg(target_os = "macos")]
    let status = Command::new("open").args(["--", safe_url]).status();
    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open").arg(safe_url).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", safe_url])
        .status();

    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("Failed to open URL (exit code {:?})", s.code())),
        Err(e) => Err(format!("Failed to launch browser: {e}")),
    }
}

#[tauri::command]
fn reveal_in_folder(file_path: String) -> Result<(), String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("Missing file path".to_string());
    }
    let raw_path = PathBuf::from(trimmed);
    if is_blocked_sensitive_path(&raw_path) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    if !raw_path.exists() {
        return Err("File not found".to_string());
    }
    let canonical = fs::canonicalize(&raw_path).unwrap_or(raw_path);
    if is_blocked_sensitive_path(&canonical) {
        return Err("Access to sensitive file is blocked".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let win_path = canonical.to_string_lossy().replace('/', "\\");
        let clean_win = win_path.strip_prefix(r"\\?\").unwrap_or(&win_path);
        Command::new("explorer")
            .args(["/select,", clean_win])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open file manager: {e}"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let status = Command::new("open")
            .args(["-R", "--", &canonical.to_string_lossy()])
            .status();
        #[cfg(target_os = "linux")]
        let status = {
            let dir = canonical.parent().unwrap_or(canonical.as_path());
            Command::new("xdg-open").arg(dir).status()
        };

        match status {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(format!("Failed to reveal file (exit code {:?})", s.code())),
            Err(e) => Err(format!("Failed to open file manager: {e}")),
        }
    }
}

#[cfg(desktop)]
fn build_app_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let check_updates = MenuItem::with_id(
        app,
        "menu.check_updates",
        "Check for Updates…",
        true,
        None::<&str>,
    )?;
    let settings = MenuItem::with_id(
        app,
        "menu.settings",
        "Settings…",
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let connectors = MenuItem::with_id(
        app,
        "menu.connectors",
        "Connectors & MCP…",
        true,
        None::<&str>,
    )?;

    // File menu (iMovie + modern studio pattern)
    let new_project = MenuItem::with_id(
        app,
        "menu.new_project",
        "New Project",
        true,
        Some("CmdOrCtrl+N"),
    )?;
    let open_folder = MenuItem::with_id(
        app,
        "menu.open_folder",
        "Open Media Folder…",
        true,
        Some("CmdOrCtrl+O"),
    )?;
    let import_media = MenuItem::with_id(
        app,
        "menu.import_media",
        "Import Media…",
        true,
        Some("CmdOrCtrl+I"),
    )?;
    let import_web = MenuItem::with_id(
        app,
        "menu.import_web",
        "Import from Web…",
        true,
        Some("CmdOrCtrl+Shift+I"),
    )?;
    let save_project = MenuItem::with_id(
        app,
        "menu.save_project",
        "Save Project",
        true,
        Some("CmdOrCtrl+S"),
    )?;
    let export_video = MenuItem::with_id(
        app,
        "menu.export_video",
        "Export Video…",
        true,
        Some("CmdOrCtrl+E"),
    )?;

    #[cfg(target_os = "macos")]
    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &new_project,
            &open_folder,
            &PredefinedMenuItem::separator(app)?,
            &import_media,
            &import_web,
            &PredefinedMenuItem::separator(app)?,
            &save_project,
            &PredefinedMenuItem::separator(app)?,
            &export_video,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    #[cfg(not(target_os = "macos"))]
    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &new_project,
            &open_folder,
            &PredefinedMenuItem::separator(app)?,
            &import_media,
            &import_web,
            &PredefinedMenuItem::separator(app)?,
            &save_project,
            &export_video,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &connectors,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    // Edit menu (preserves native text editing shortcuts + timeline undo/redo & inline AI)
    let undo_timeline = MenuItem::with_id(
        app,
        "menu.undo_timeline",
        "Undo Timeline Edit",
        true,
        Some("Alt+CmdOrCtrl+Z"),
    )?;
    let redo_timeline = MenuItem::with_id(
        app,
        "menu.redo_timeline",
        "Redo Timeline Edit",
        true,
        Some("Shift+Alt+CmdOrCtrl+Z"),
    )?;
    let inline_edit = MenuItem::with_id(
        app,
        "menu.inline_edit",
        "Inline AI Edit…",
        true,
        Some("CmdOrCtrl+K"),
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &undo_timeline,
            &redo_timeline,
            &PredefinedMenuItem::separator(app)?,
            &inline_edit,
        ],
    )?;

    // Modify menu (iMovie-inspired clip & AI timeline tools)
    let split_clip = MenuItem::with_id(
        app,
        "menu.split_clip",
        "Split Clip at Playhead",
        true,
        Some("CmdOrCtrl+B"),
    )?;
    let duplicate_clip = MenuItem::with_id(
        app,
        "menu.duplicate_clip",
        "Duplicate Selected Clip",
        true,
        Some("CmdOrCtrl+D"),
    )?;
    let add_graphic = MenuItem::with_id(
        app,
        "menu.add_graphic",
        "Add Text / Graphic",
        true,
        Some("CmdOrCtrl+Shift+T"),
    )?;
    let reframe_vertical = MenuItem::with_id(
        app,
        "menu.reframe_vertical",
        "Auto-Reframe 9:16 Vertical",
        true,
        None::<&str>,
    )?;
    let auto_polish = MenuItem::with_id(
        app,
        "menu.auto_polish",
        "Auto-Polish Timeline",
        true,
        None::<&str>,
    )?;
    let color_match = MenuItem::with_id(
        app,
        "menu.color_match",
        "Color Match Clips",
        true,
        None::<&str>,
    )?;
    let auto_captions = MenuItem::with_id(
        app,
        "menu.auto_captions",
        "Generate Auto-Captions",
        true,
        None::<&str>,
    )?;
    let modify_menu = Submenu::with_items(
        app,
        "Modify",
        true,
        &[
            &split_clip,
            &duplicate_clip,
            &add_graphic,
            &PredefinedMenuItem::separator(app)?,
            &reframe_vertical,
            &auto_polish,
            &color_match,
            &auto_captions,
        ],
    )?;

    // View menu (Timeline view modes, zoom, snapping & fullscreen)
    let view_tracks = MenuItem::with_id(
        app,
        "menu.view_tracks",
        "Tracks View",
        true,
        Some("CmdOrCtrl+1"),
    )?;
    let view_transcript = MenuItem::with_id(
        app,
        "menu.view_transcript",
        "Transcript View",
        true,
        Some("CmdOrCtrl+2"),
    )?;
    let zoom_in = MenuItem::with_id(app, "menu.zoom_in", "Zoom Timeline In", true, None::<&str>)?;
    let zoom_out =
        MenuItem::with_id(app, "menu.zoom_out", "Zoom Timeline Out", true, None::<&str>)?;
    let zoom_fit = MenuItem::with_id(app, "menu.zoom_fit", "Zoom to Fit", true, None::<&str>)?;
    let toggle_snap = MenuItem::with_id(
        app,
        "menu.toggle_snap",
        "Toggle Magnetic Snap",
        true,
        None::<&str>,
    )?;
    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &view_tracks,
            &view_transcript,
            &PredefinedMenuItem::separator(app)?,
            &zoom_in,
            &zoom_out,
            &zoom_fit,
            &PredefinedMenuItem::separator(app)?,
            &toggle_snap,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;

    // Window menu
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    // Help menu
    let shortcuts = MenuItem::with_id(
        app,
        "menu.shortcuts",
        "Keyboard Shortcuts",
        true,
        Some("CmdOrCtrl+/"),
    )?;
    let release_notes = MenuItem::with_id(
        app,
        "menu.release_notes",
        "Release Notes & Updates",
        true,
        None::<&str>,
    )?;

    #[cfg(target_os = "macos")]
    let help_menu = Submenu::with_items(
        app,
        "Help",
        true,
        &[
            &shortcuts,
            &PredefinedMenuItem::separator(app)?,
            &release_notes,
        ],
    )?;

    #[cfg(not(target_os = "macos"))]
    let help_menu = Submenu::with_items(
        app,
        "Help",
        true,
        &[
            &shortcuts,
            &PredefinedMenuItem::separator(app)?,
            &check_updates,
            &release_notes,
        ],
    )?;

    #[cfg(target_os = "macos")]
    {
        let about_meta = AboutMetadata {
            name: Some("OpenVideo".to_string()),
            version: Some(app.package_info().version.to_string()),
            comments: Some("Local-first, agent-native video studio.".to_string()),
            ..Default::default()
        };
        let app_menu = Submenu::with_items(
            app,
            "OpenVideo",
            true,
            &[
                &PredefinedMenuItem::about(app, Some("About OpenVideo"), Some(about_meta))?,
                &check_updates,
                &PredefinedMenuItem::separator(app)?,
                &settings,
                &connectors,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::services(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        Menu::with_items(
            app,
            &[
                &app_menu,
                &file_menu,
                &edit_menu,
                &modify_menu,
                &view_menu,
                &window_menu,
                &help_menu,
            ],
        )
    }

    #[cfg(not(target_os = "macos"))]
    {
        Menu::with_items(
            app,
            &[
                &file_menu,
                &edit_menu,
                &modify_menu,
                &view_menu,
                &window_menu,
                &help_menu,
            ],
        )
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    ensure_tool_path();
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = {
        let mut updater_builder = tauri_plugin_updater::Builder::new();
        if let Some(pk) = option_env!("TAURI_SIGNING_PUBLIC_KEY") {
            let trimmed = pk.trim();
            if !trimmed.is_empty() {
                updater_builder = updater_builder.pubkey(trimmed);
            }
        }
        builder
            .manage(StagedUpdateState::default())
            .plugin(updater_builder.build())
            .menu(build_app_menu)
            .on_menu_event(|app, event| {
                let id = event.id().as_ref();
                if id.starts_with("menu.") {
                    let _ = app.emit("openvideo://menu-action", id);
                }
            })
    };

    builder
        .invoke_handler(tauri::generate_handler![
            get_health,
            create_blank_project,
            index_folder,
            open_project,
            write_project,
            rename_project,
            duplicate_project,
            delete_project,
            read_file_base64,
            build_asset_contact_sheet,
            read_project_data_asset,
            browse_local_folder,
            add_audio_url,
            add_audio_file,
            synthesize_sfx,
            synthesize_voiceover,
            probe_voiceover_provider,
            preview_voiceover_tts,
            transcribe_asset,
            search_online_resources,
            fetch_candidate_thumbnails,
            import_online_resource,
            upload_project_file,
            import_project_paths,
            remove_project_asset,
            analyze_reference_video,
            analyze_local_reference_video,
            list_style_recipes,
            save_style_recipe,
            delete_style_recipe,
            lint_and_fix,
            render_mp4,
            export_xml,
            get_studio_settings,
            save_studio_settings,
            get_render_cache_stats,
            clear_render_cache,
            load_project_workspace_state,
            save_project_workspace_state,
            save_project_poster,
            discard_empty_project,
            get_updater_status,
            check_channel_update,
            download_channel_update,
            install_channel_update,
            clear_staged_update,
            open_external_url,
            reveal_in_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running OpenVideo");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn find_macos_app_bundle_extracts_bundle_root_only() {
        assert_eq!(
            find_macos_app_bundle(Path::new(
                "/Applications/OpenVideo.app/Contents/MacOS/video-auto-editor-desktop"
            )),
            Some(PathBuf::from("/Applications/OpenVideo.app"))
        );
        assert_eq!(
            find_macos_app_bundle(Path::new(
                "/Users/alice/My Apps/OpenVideo.app/Contents/MacOS/video-auto-editor-desktop"
            )),
            Some(PathBuf::from("/Users/alice/My Apps/OpenVideo.app"))
        );
        assert_eq!(
            find_macos_app_bundle(Path::new(
                "/Users/alice/repo/target/debug/video-auto-editor-desktop"
            )),
            None
        );
        assert_eq!(
            find_macos_app_bundle(Path::new(
                "/Applications/OpenVideo.app/Contents/Frameworks/Helper"
            )),
            None
        );
    }

    #[test]
    fn sensitive_path_blocks_system_and_dotdirs() {
        assert!(is_blocked_sensitive_path(Path::new("/etc/passwd")));
        assert!(is_blocked_sensitive_path(Path::new("/private/etc/hosts")));
        if let Some(home) = resolve_home_dir() {
            assert!(is_blocked_sensitive_path(&PathBuf::from(&home).join(".ssh/id_rsa")));
            assert!(is_blocked_sensitive_path(&PathBuf::from(&home).join(".cutgraph/settings.json")));
            assert!(is_blocked_sensitive_path(&PathBuf::from(&home).join(".openvideo/token.json")));
        }
        assert!(is_blocked_sensitive_path(Path::new("/tmp/project/.env.local")));
        assert!(!is_blocked_sensitive_path(Path::new("/tmp/demo.vproj/uploads/clip.mp4")));
    }

    #[test]
    fn read_file_base64_blocks_sensitive_and_oversized_files() {
        let err = read_file_base64("/etc/passwd".to_string()).unwrap_err();
        assert!(err.to_lowercase().contains("blocked"));

        let tmp = std::env::temp_dir().join(format!("openvideo_b64_test_{}", now_millis()));
        fs::create_dir_all(&tmp).unwrap();

        // Allowed image extensions (case-insensitive) succeed
        let png_file = tmp.join("thumb.png");
        fs::write(&png_file, b"hello").unwrap();
        let encoded = read_file_base64(png_file.to_string_lossy().to_string()).unwrap();
        assert_eq!(encoded, "aGVsbG8=");

        let upper_jpg = tmp.join("FRAME.JPG");
        fs::write(&upper_jpg, b"jpgdata").unwrap();
        assert_eq!(
            read_file_base64(upper_jpg.to_string_lossy().to_string()).unwrap(),
            base64::engine::general_purpose::STANDARD.encode(b"jpgdata")
        );

        // Non-image files (.txt, .json) must be rejected
        let txt_file = tmp.join("secret.txt");
        fs::write(&txt_file, b"plain text").unwrap();
        let txt_err = read_file_base64(txt_file.to_string_lossy().to_string()).unwrap_err();
        assert!(txt_err.to_lowercase().contains("unsupported"));

        let json_file = tmp.join("config.json");
        fs::write(&json_file, b"{\"key\":\"secret\"}").unwrap();
        let json_err = read_file_base64(json_file.to_string_lossy().to_string()).unwrap_err();
        assert!(json_err.to_lowercase().contains("unsupported"));

        // Sparse/oversized image file > 25 MB must be rejected
        let big = tmp.join("too_big.png");
        let f = fs::File::create(&big).unwrap();
        f.set_len(MAX_BASE64_FILE_BYTES + 1).unwrap();
        let size_err = read_file_base64(big.to_string_lossy().to_string()).unwrap_err();
        assert!(size_err.contains("limit"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn remove_project_asset_prevents_sibling_prefix_deletion() {
        let base = std::env::temp_dir().join(format!("openvideo_rm_test_{}", now_millis()));
        let pdir = base.join("demo.vproj");
        let evil_dir = base.join("demo.vproj_evil");
        fs::create_dir_all(&pdir).unwrap();
        fs::create_dir_all(&evil_dir).unwrap();
        let victim = evil_dir.join("victim.txt");
        fs::write(&victim, b"do not delete").unwrap();

        let mut proj = Project::new(
            "Test".to_string(),
            pdir.to_string_lossy().to_string(),
            pdir.to_string_lossy().to_string(),
        );
        proj.assets.push(MediaAsset {
            id: "d01".to_string(),
            path: victim.to_string_lossy().to_string(),
            filename: "victim.txt".to_string(),
            kind: MediaKind::Data,
            width: 0,
            height: 0,
            duration_sec: 0.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: String::new(),
            thumb_path: String::new(),
            keyframes: Vec::new(),
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        });
        save_project(&proj).unwrap();

        remove_project_asset(pdir.to_string_lossy().to_string(), "d01".to_string()).unwrap();
        assert!(victim.exists(), "Sibling prefix file must NOT be deleted");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn open_external_url_rejects_bad_schemes_and_control_chars() {
        assert!(open_external_url("file:///etc/passwd".to_string()).is_err());
        assert!(open_external_url("javascript:alert(1)".to_string()).is_err());
        assert!(open_external_url("https://example.com/a\nb".to_string()).is_err());
        assert!(open_external_url("https://example.com/a & calc".to_string()).is_err());
    }

    #[test]
    fn expand_home_path_expands_tilde_prefixes_only() {
        if let Some(home) = resolve_home_dir() {
            assert_eq!(expand_home_path("~"), PathBuf::from(&home));
            assert_eq!(
                expand_home_path("~/Movies/export.mp4"),
                PathBuf::from(&home).join("Movies/export.mp4")
            );
            assert_eq!(
                expand_home_path("~\\Videos\\cut.fcpxml"),
                PathBuf::from(&home).join("Videos\\cut.fcpxml")
            );
        }
        assert_eq!(
            expand_home_path("/tmp/demo/cut.mp4"),
            PathBuf::from("/tmp/demo/cut.mp4")
        );
        assert_eq!(
            expand_home_path("~otheruser/file.mp4"),
            PathBuf::from("~otheruser/file.mp4")
        );
    }

    #[test]
    fn parse_srt_vtt_cues_parses_srt_and_vtt_with_tags() {
        let srt = "\u{FEFF}1\r\n00:00:01,250 --> 00:00:03,500\r\n<i>Hello</i> world!\r\nSecond line.\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,125\r\nNext cue\r\n";
        let cues = parse_srt_vtt_cues(srt);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].index, 1);
        assert_eq!(cues[0].start, 1.25);
        assert_eq!(cues[0].end, 3.5);
        assert_eq!(cues[0].start_sec, 1.25);
        assert_eq!(cues[0].end_sec, 3.5);
        assert_eq!(cues[0].text, "Hello world! Second line.");
        assert_eq!(cues[1].index, 2);
        assert_eq!(cues[1].start, 4.0);
        assert_eq!(cues[1].end, 6.13);
        assert_eq!(cues[1].text, "Next cue");

        let vtt = "WEBVTT\n\n00:10.500 --> 00:12.000 align:start\n<b>Title</b>\n\n00:15.000 --> 00:14.000\nInvalid reversed\n";
        let vtt_cues = parse_srt_vtt_cues(vtt);
        assert_eq!(vtt_cues.len(), 1);
        assert_eq!(vtt_cues[0].start, 10.5);
        assert_eq!(vtt_cues[0].end, 12.0);
        assert_eq!(vtt_cues[0].text, "Title");
    }

    #[test]
    fn studio_settings_atomic_roundtrip_and_sensitive_path_rejection() {
        let base = std::env::temp_dir().join(format!("openvideo_settings_test_{}", now_millis()));
        let user_cfg = base.join("user_cfg").join("settings.json");
        let pdir = base.join("demo.vproj");
        fs::create_dir_all(&pdir).unwrap();

        let user_val = serde_json::json!({ "theme": "dark", "apiKey": "secret-token" });
        let proj_val = serde_json::json!({ "fps": 60 });
        let saved = save_studio_settings_in(
            &user_cfg,
            Some(user_val.clone()),
            Some(pdir.to_string_lossy().to_string()),
            Some(proj_val.clone()),
        )
        .unwrap();
        assert!(saved.ok);
        assert_eq!(saved.user, Some(user_val.clone()));
        assert_eq!(saved.project, Some(proj_val.clone()));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file_mode = fs::metadata(&user_cfg).unwrap().permissions().mode() & 0o777;
            let dir_mode = fs::metadata(user_cfg.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(file_mode, 0o600);
            assert_eq!(dir_mode, 0o700);
        }

        let loaded =
            get_studio_settings_in(&user_cfg, Some(pdir.to_string_lossy().to_string())).unwrap();
        assert_eq!(loaded.user, Some(user_val));
        assert_eq!(loaded.project, Some(proj_val));

        // Sensitive path & path traversal must be rejected
        assert!(get_studio_settings_in(&user_cfg, Some("/etc".to_string())).is_err());
        assert!(get_studio_settings_in(&user_cfg, Some("/tmp/a/../b".to_string())).is_err());
        assert!(save_studio_settings_in(
            &user_cfg,
            None,
            Some("/etc/ssl".to_string()),
            Some(serde_json::json!({}))
        )
        .is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn workspace_state_roundtrip_and_cache_stats_clear() {
        let base = std::env::temp_dir().join(format!("openvideo_ws_test_{}", now_millis()));
        let pdir = base.join("ws.vproj");
        fs::create_dir_all(&pdir).unwrap();

        let big_data_url = format!("data:text/plain;base64,{}", "A".repeat(3000));
        // Tiny valid 1x1 PNG base64
        let tiny_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let msgs = serde_json::json!([
            {
                "id": "m1",
                "role": "user",
                "content": "hello",
                "attachments": [{ "name": "big.txt", "dataUrl": big_data_url }],
                "visual_review": {
                    "sampled_frames": [{ "time": 1.0, "data_url": tiny_png }]
                }
            }
        ]);
        let session_mem = serde_json::json!({ "updated_at": 12345, "summary": "ok" });
        let save_res = save_project_workspace_state_blocking(
            pdir.to_string_lossy().to_string(),
            Some(msgs),
            Some("# Project Memory\nKeep cuts snappy.".to_string()),
            Some(session_mem.clone()),
        )
        .unwrap();
        assert!(save_res.ok);

        let loaded =
            load_project_workspace_state_blocking(pdir.to_string_lossy().to_string()).unwrap();
        assert_eq!(loaded.memory, "# Project Memory\nKeep cuts snappy.");
        assert_eq!(loaded.session_memory, Some(session_mem));
        let arr = loaded.messages.as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert!(arr[0]["attachments"][0].get("dataUrl").is_none());
        let saved_frame_path = arr[0]["visual_review"]["sampled_frames"][0]["data_url"]
            .as_str()
            .unwrap();
        assert!(saved_frame_path.ends_with(".png"));
        assert!(Path::new(saved_frame_path).is_file());

        // Reject sensitive project_dir
        assert!(load_project_workspace_state_blocking("/etc".to_string()).is_err());

        // Render cache stats & clear
        let cache_dir = pdir.join("render_cache");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::write(cache_dir.join("seg1.mp4"), vec![0u8; 512]).unwrap();
        let stats = get_render_cache_stats_in(&base, None).unwrap();
        assert_eq!(stats.total_bytes, 512);
        assert_eq!(stats.file_count, 1);
        assert_eq!(stats.directories, 1);
        assert_eq!(stats.folders.len(), 1);

        let cleared = clear_render_cache_in(&base, None).unwrap();
        assert!(cleared.ok);
        assert_eq!(cleared.freed_bytes, 512);
        assert_eq!(cleared.removed_files, 1);
        assert_eq!(cleared.removed_count, 1);
        assert_eq!(cleared.stats.total_bytes, 0);
        assert_eq!(cleared.stats.file_count, 0);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn classify_file_ext_includes_office_documents() {
        assert_eq!(classify_file_ext("docx"), Some(MediaKind::Data));
        assert_eq!(classify_file_ext("doc"), Some(MediaKind::Data));
        assert_eq!(classify_file_ext("rtf"), Some(MediaKind::Data));
        assert_eq!(classify_file_ext("odt"), Some(MediaKind::Data));
        assert_eq!(classify_file_ext("pdf"), Some(MediaKind::Data));
    }

    #[test]
    fn read_project_data_asset_parses_subtitles_and_blocks_sensitive_paths() {
        let base = std::env::temp_dir().join(format!("openvideo_data_test_{}", now_millis()));
        let pdir = base.join("subs.vproj");
        let uploads = pdir.join("uploads");
        fs::create_dir_all(&uploads).unwrap();
        let srt_file = uploads.join("captions.srt");
        fs::write(
            &srt_file,
            "1\n00:00:00,500 --> 00:00:02,250\nWelcome to OpenVideo\n\n2\n00:00:03,000 --> 00:00:05,000\nStandalone parity!\n",
        )
        .unwrap();

        let mut proj = Project::new(
            "Subs".to_string(),
            uploads.to_string_lossy().to_string(),
            pdir.to_string_lossy().to_string(),
        );
        proj.assets.push(MediaAsset {
            id: "d01".to_string(),
            path: srt_file.to_string_lossy().to_string(),
            filename: "captions.srt".to_string(),
            kind: MediaKind::Data,
            width: 0,
            height: 0,
            duration_sec: 0.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: String::new(),
            thumb_path: String::new(),
            keyframes: Vec::new(),
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        });
        proj.assets.push(MediaAsset {
            id: "d02".to_string(),
            path: "/etc/passwd".to_string(),
            filename: "passwd".to_string(),
            kind: MediaKind::Data,
            width: 0,
            height: 0,
            duration_sec: 0.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: String::new(),
            thumb_path: String::new(),
            keyframes: Vec::new(),
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals::default(),
        });
        save_project(&proj).unwrap();

        let res = read_project_data_asset_blocking(
            pdir.to_string_lossy().to_string(),
            "d01".to_string(),
            Some(1),
            Some(50),
            None,
            Some(true),
        )
        .unwrap();
        assert!(res.ok);
        let cues = res.cues.expect("expected parsed subtitle cues");
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].text, "Welcome to OpenVideo");
        assert_eq!(cues[0].start_sec, 0.5);
        assert_eq!(cues[1].end_sec, 5.0);

        let err = read_project_data_asset_blocking(
            pdir.to_string_lossy().to_string(),
            "d02".to_string(),
            None,
            None,
            None,
            None,
        )
        .unwrap_err();
        assert!(err.to_lowercase().contains("blocked"));

        assert!(validate_safe_output_path("/etc/out.mp4", Some(".mp4")).is_err());
        assert!(validate_safe_output_path("/tmp/foo/../bar.mp4", Some(".mp4")).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_project_dir_and_clear_cache_reject_non_vproj_and_skip_symlinks() {
        let base = std::env::temp_dir().join(format!("openvideo_c6_proj_{}", now_millis()));
        let arbitrary = base.join("not_a_project");
        let arbitrary_cache = arbitrary.join("cache");
        fs::create_dir_all(&arbitrary_cache).unwrap();
        let sentinel = arbitrary_cache.join("important.bin");
        fs::write(&sentinel, b"do-not-wipe").unwrap();

        // Arbitrary non-.vproj directory without project.json must be rejected for clear_render_cache
        assert!(validate_safe_project_dir(&arbitrary.to_string_lossy(), false).is_err());
        assert!(validate_safe_project_dir(&arbitrary.to_string_lossy(), true).is_err());
        assert!(clear_render_cache_in(&base, Some(&arbitrary.to_string_lossy())).is_err());
        assert!(sentinel.exists(), "Arbitrary dir cache must NOT be deleted");

        // Even a .vproj dir without project.json must be rejected when must_exist == true
        let empty_vproj = base.join("empty.vproj");
        fs::create_dir_all(&empty_vproj).unwrap();
        assert!(validate_safe_project_dir(&empty_vproj.to_string_lossy(), false).is_ok());
        assert!(validate_safe_project_dir(&empty_vproj.to_string_lossy(), true).is_err());
        assert!(clear_render_cache_in(&base, Some(&empty_vproj.to_string_lossy())).is_err());

        // Symlinked cache subdirectory inside a valid project must NOT be followed/deleted
        #[cfg(unix)]
        {
            let valid_vproj = base.join("valid.vproj");
            fs::create_dir_all(&valid_vproj).unwrap();
            let proj = Project::new(
                "Valid".to_string(),
                valid_vproj.to_string_lossy().to_string(),
                valid_vproj.to_string_lossy().to_string(),
            );
            save_project(&proj).unwrap();
            let outside = base.join("outside_target");
            fs::create_dir_all(&outside).unwrap();
            let outside_file = outside.join("keep.txt");
            fs::write(&outside_file, b"precious").unwrap();
            std::os::unix::fs::symlink(&outside, valid_vproj.join("cache")).unwrap();

            let cleared =
                clear_render_cache_in(&base, Some(&valid_vproj.to_string_lossy())).unwrap();
            assert_eq!(cleared.removed_files, 0);
            assert!(outside_file.exists(), "Symlinked cache target must NOT be wiped");
        }

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_output_path_checks_extensions_and_blocks_shell_startup_paths() {
        let base = std::env::temp_dir().join(format!("openvideo_c6_out_{}", now_millis()));
        fs::create_dir_all(&base).unwrap();

        let good_mp4 = base.join("render.mp4");
        assert!(validate_safe_output_path(&good_mp4.to_string_lossy(), Some(".mp4")).is_ok());
        let bad_ext = base.join("render.sh");
        assert!(validate_safe_output_path(&bad_ext.to_string_lossy(), Some(".mp4")).is_err());

        let good_xml = base.join("edit.fcpxml");
        assert!(validate_safe_output_path(&good_xml.to_string_lossy(), Some(".fcpxml")).is_ok());
        assert!(validate_safe_output_path(&good_mp4.to_string_lossy(), Some(".fcpxml")).is_err());

        // Shell startup files & macOS LaunchAgents must be blocked
        assert!(validate_safe_output_path("~/.zshrc", None).is_err());
        assert!(validate_safe_output_path("~/.bashrc", None).is_err());
        assert!(validate_safe_output_path("~/.profile", None).is_err());
        assert!(validate_safe_output_path("~/.bash_profile", None).is_err());
        assert!(validate_safe_output_path("~/.zprofile", None).is_err());
        assert!(validate_safe_output_path("~/Library/LaunchAgents/evil.plist", None).is_err());
        assert!(is_blocked_sensitive_path(Path::new("~/.zshrc")));
        assert!(is_blocked_sensitive_path(Path::new("~/Library/LaunchAgents/com.evil.plist")));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn import_project_paths_blocks_cutgraph_settings_and_symlinks() {
        let base = std::env::temp_dir().join(format!("openvideo_c6_imp_{}", now_millis()));
        let pdir = base.join("imp.vproj");
        fs::create_dir_all(pdir.join("uploads")).unwrap();
        let proj = Project::new(
            "Imp".to_string(),
            pdir.join("uploads").to_string_lossy().to_string(),
            pdir.to_string_lossy().to_string(),
        );
        save_project(&proj).unwrap();

        // Direct path to ~/.cutgraph/settings.json must be blocked
        let err = import_project_paths_blocking(
            pdir.to_string_lossy().to_string(),
            vec!["~/.cutgraph/settings.json".to_string()],
        )
        .unwrap_err();
        assert!(
            err.to_lowercase().contains("blocked"),
            "Expected sensitive path block error, got: {err}"
        );

        // Symlink inside a normal directory pointing to a sensitive file must also be blocked
        #[cfg(unix)]
        {
            if let Some(home) = resolve_home_dir() {
                let fake_cfg_dir = PathBuf::from(&home).join(".cutgraph");
                let target_secret = if fake_cfg_dir.join("settings.json").exists() {
                    fake_cfg_dir.join("settings.json")
                } else {
                    PathBuf::from("/etc/hosts")
                };
                let drop_dir = base.join("dropped");
                fs::create_dir_all(&drop_dir).unwrap();
                let link_path = drop_dir.join("notes.json");
                std::os::unix::fs::symlink(&target_secret, &link_path).unwrap();

                let sym_err = import_project_paths_blocking(
                    pdir.to_string_lossy().to_string(),
                    vec![drop_dir.to_string_lossy().to_string()],
                )
                .unwrap_err();
                assert!(
                    sym_err.to_lowercase().contains("blocked"),
                    "Expected symlinked sensitive file to be blocked, got: {sym_err}"
                );
                assert!(
                    fs::read_dir(pdir.join("uploads")).unwrap().count() == 0,
                    "No sensitive file should be copied into uploads/"
                );
            }
        }

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rust_ssrf_ip_validator_blocks_private_loopback_metadata_and_allows_public() {
        let blocked_ips = [
            "127.0.0.1",
            "127.255.255.254",
            "0.0.0.0",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.10",
            "169.254.169.254",
            "100.64.0.1",
            "100.127.255.254",
            "::1",
            "::",
            "fe80::1",
            "fd00:ec2::254",
            "fc00::1",
            "fd12:3456:789a::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:10.0.0.5",
        ];
        for raw in blocked_ips {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_blocked_outbound_ip(ip), "Expected IP {raw} to be blocked");
        }

        let public_ips = ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"];
        for raw in public_ips {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_blocked_outbound_ip(ip), "Expected public IP {raw} to be allowed");
        }

        assert!(validate_safe_outbound_url_rust("http://127.0.0.1:4242/api/health").is_err());
        assert!(validate_safe_outbound_url_rust("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_safe_outbound_url_rust("http://[::1]:8080/").is_err());
        assert!(validate_safe_outbound_url_rust("http://[fd00:ec2::254]/latest/").is_err());
        assert!(validate_safe_outbound_url_rust("http://metadata.google.internal/").is_err());
        assert!(validate_safe_outbound_url_rust("http://user:pass@1.1.1.1/").is_err());
        assert!(validate_safe_outbound_url_rust("https://1.1.1.1/audio.mp3").is_ok());
    }

    #[test]
    fn synthesize_sfx_handles_extreme_and_non_finite_times_without_panic() {
        let base = std::env::temp_dir().join(format!("openvideo_c6_sfx_{}", now_millis()));
        let pdir = base.join("sfx.vproj");
        fs::create_dir_all(&pdir).unwrap();
        let proj = Project::new(
            "SFX".to_string(),
            pdir.to_string_lossy().to_string(),
            pdir.to_string_lossy().to_string(),
        );
        save_project(&proj).unwrap();

        let res = synthesize_sfx_blocking(
            pdir.to_string_lossy().to_string(),
            Some("extreme_test".to_string()),
            Some(f64::INFINITY),
            Some(f64::NAN),
            vec![
                SfxCueInput {
                    time_sec: 1e30,
                    kind: "whoosh".to_string(),
                    pitch: Some(f64::NAN),
                    gain: Some(f64::INFINITY),
                    duration_sec: Some(f64::NAN),
                    pan: Some(f64::NEG_INFINITY),
                },
                SfxCueInput {
                    time_sec: f64::NAN,
                    kind: "pop".to_string(),
                    pitch: Some(1.0),
                    gain: Some(0.8),
                    duration_sec: Some(0.15),
                    pan: Some(0.0),
                },
            ],
        )
        .expect("synthesize_sfx_blocking must not panic on extreme/non-finite inputs");

        assert!(res.ok);
        assert!(res.duration_sec.is_finite() && res.duration_sec <= 300.0);
        assert!(Path::new(&res.asset.path).is_file());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn pre_resolve_yt_dlp_url_blocks_redirect_ssrf_and_enforces_hop_cap() {
        use std::net::TcpListener;

        // 1. Direct hop-0 SSRF is rejected immediately
        assert!(pre_resolve_yt_dlp_url_rust("http://127.0.0.1:4242/api/health").is_err());
        assert!(pre_resolve_yt_dlp_url_rust("http://169.254.169.254/latest/meta-data/").is_err());

        // 2. Local test server redirecting to cloud metadata IP (169.254.169.254)
        let ssrf_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let ssrf_port = ssrf_listener.local_addr().unwrap().port();
        let ssrf_thread = std::thread::spawn(move || {
            for _ in 0..3 {
                let Ok((mut sock, _)) = ssrf_listener.accept() else {
                    break;
                };
                let mut req_buf = [0u8; 1024];
                let n = sock.read(&mut req_buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&req_buf[..n]);
                let resp = if req.contains("GET /method-fallback ") {
                    "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:4242/api/health\r\nConnection: close\r\n\r\n"
                } else if req.contains("HEAD /method-fallback ") {
                    "HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n"
                } else {
                    "HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\nConnection: close\r\n\r\n"
                };
                let _ = sock.write_all(resp.as_bytes());
            }
        });

        let allow_only_hop0 = |u: &str, hop: usize| -> Result<(tauri::Url, IpAddr), String> {
            if hop == 0 {
                let parsed = tauri::Url::parse(u).map_err(|_| "Invalid URL".to_string())?;
                Ok((parsed, IpAddr::V4(Ipv4Addr::LOCALHOST)))
            } else {
                validate_safe_outbound_url_with_ip_rust(u)
            }
        };

        let meta_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{ssrf_port}/start"),
            allow_only_hop0,
        )
        .unwrap_err();
        assert!(
            meta_err.contains("Blocked") || meta_err.contains("169.254.169.254"),
            "Expected metadata redirect SSRF error, got: {meta_err}"
        );

        // 3. HEAD 405 fallback -> GET Range: bytes=0-0 -> 302 to 127.0.0.1 must also be blocked
        let loopback_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{ssrf_port}/method-fallback"),
            allow_only_hop0,
        )
        .unwrap_err();
        assert!(
            loopback_err.contains("Blocked") || loopback_err.contains("127.0.0.1"),
            "Expected loopback redirect SSRF error via GET fallback, got: {loopback_err}"
        );
        let _ = ssrf_thread.join();

        // 4. Relative redirect resolution + 5-hop cap enforcement
        let hop_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let hop_port = hop_listener.local_addr().unwrap().port();
        let hop_thread = std::thread::spawn(move || {
            for _ in 0..9 {
                let Ok((mut sock, _)) = hop_listener.accept() else {
                    break;
                };
                let mut req_buf = [0u8; 1024];
                let n = sock.read(&mut req_buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&req_buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                let resp = match path {
                    "/rel0" => "HTTP/1.1 302 Found\r\nLocation: /rel1\r\nConnection: close\r\n\r\n".to_string(),
                    "/rel1" => "HTTP/1.1 302 Found\r\nLocation: /final.mp3\r\nConnection: close\r\n\r\n".to_string(),
                    "/final.mp3" => "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
                    p if p.starts_with("/loop/") => {
                        let idx: usize = p.trim_start_matches("/loop/").parse().unwrap_or(0);
                        format!(
                            "HTTP/1.1 302 Found\r\nLocation: /loop/{}\r\nConnection: close\r\n\r\n",
                            idx + 1
                        )
                    }
                    _ => "HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n".to_string(),
                };
                let _ = sock.write_all(resp.as_bytes());
            }
        });

        let allow_test_port = |u: &str, _hop: usize| -> Result<(tauri::Url, IpAddr), String> {
            let parsed = tauri::Url::parse(u).map_err(|_| "Invalid URL".to_string())?;
            if parsed.host_str() == Some("127.0.0.1") && parsed.port() == Some(hop_port) {
                Ok((parsed, IpAddr::V4(Ipv4Addr::LOCALHOST)))
            } else {
                validate_safe_outbound_url_with_ip_rust(u)
            }
        };

        let resolved = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{hop_port}/rel0"),
            allow_test_port,
        )
        .expect("2-hop relative redirect should resolve cleanly");
        assert_eq!(resolved, format!("http://127.0.0.1:{hop_port}/final.mp3"));

        let cap_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{hop_port}/loop/0"),
            allow_test_port,
        )
        .unwrap_err();
        assert!(
            cap_err.to_lowercase().contains("too many redirects"),
            "Expected hop cap error, got: {cap_err}"
        );
        let _ = hop_thread.join();
    }

    #[test]
    fn http_probe_blocks_body_smuggling_1xx_preambles_and_control_char_locations() {
        use std::net::TcpListener;

        // 1. Unit-level parser checks
        let smuggled = b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\n\r\nHTTP/1.1 200 OK\r\n\r\n";
        let head = parse_http_response_head(smuggled).expect("302 head must parse before body");
        assert_eq!(head.status, 302);
        assert_eq!(
            head.location.as_deref(),
            Some("http://169.254.169.254/latest/meta-data/")
        );

        let early_hints = b"HTTP/1.1 103 Early Hints\r\nLink: </app.css>; rel=preload\r\n\r\nHTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\n\r\nHTTP/1.1 200 OK\r\n\r\n";
        let eh_head = parse_http_response_head(early_hints).expect("103+302 must parse 302");
        assert_eq!(eh_head.status, 302);
        assert_eq!(
            eh_head.location.as_deref(),
            Some("http://169.254.169.254/latest/meta-data/")
        );

        // Control chars in 3xx Location (leading tab, embedded tab, NUL, extra CR) MUST return UnsafeRedirect
        for bad_resp in [
            b"HTTP/1.1 302 Found\r\nLocation: \thttp://169.254.169.254/latest/meta-data/\r\n\r\n".as_slice(),
            b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/\tlatest\r\n\r\n".as_slice(),
            b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/\0latest\r\n\r\n".as_slice(),
            b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest\r\r\n\r\n".as_slice(),
        ] {
            let err = parse_http_response_head(bad_resp).unwrap_err();
            assert!(
                matches!(err, HttpHeadParseError::UnsafeRedirect(_)),
                "Expected UnsafeRedirect for control-char Location, got: {err:?}"
            );
        }

        // 2. End-to-end TCP probe tests via pre_resolve_yt_dlp_url_with_validator
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let srv_port = listener.local_addr().unwrap().port();
        let srv_thread = std::thread::spawn(move || {
            for _ in 0..5 {
                let Ok((mut sock, _)) = listener.accept() else {
                    break;
                };
                let mut req_buf = [0u8; 1024];
                let n = sock.read(&mut req_buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&req_buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                match path {
                    "/smuggle" => {
                        let resp = "HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\nContent-Length: 19\r\nConnection: close\r\n\r\nHTTP/1.1 200 OK\r\n\r\n";
                        let _ = sock.write_all(resp.as_bytes());
                    }
                    "/continue-split" => {
                        // Send 100 Continue in one packet, flush, then send 302 in a second packet
                        let _ = sock.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                        let _ = sock.flush();
                        std::thread::sleep(Duration::from_millis(25));
                        let _ = sock.write_all(
                            b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\nConnection: close\r\n\r\n",
                        );
                    }
                    "/early-hints" => {
                        let _ = sock.write_all(
                            b"HTTP/1.1 103 Early Hints\r\nLink: </style.css>; rel=preload\r\n\r\n",
                        );
                        let _ = sock.flush();
                        std::thread::sleep(Duration::from_millis(25));
                        let _ = sock.write_all(
                            b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\nConnection: close\r\n\r\nHTTP/1.1 200 OK\r\n\r\n",
                        );
                    }
                    "/tab-location" => {
                        let _ = sock.write_all(
                            b"HTTP/1.1 302 Found\r\nLocation: \thttp://169.254.169.254/latest/meta-data/\r\nConnection: close\r\n\r\n",
                        );
                    }
                    "/embedded-tab-location" => {
                        let _ = sock.write_all(
                            b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/\tlatest\r\nConnection: close\r\n\r\n",
                        );
                    }
                    _ => {
                        let _ = sock.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
                    }
                }
            }
        });

        let allow_only_hop0 = |u: &str, hop: usize| -> Result<(tauri::Url, IpAddr), String> {
            if hop == 0 {
                let parsed = tauri::Url::parse(u).map_err(|_| "Invalid URL".to_string())?;
                Ok((parsed, IpAddr::V4(Ipv4Addr::LOCALHOST)))
            } else {
                validate_safe_outbound_url_with_ip_rust(u)
            }
        };

        let smuggle_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{srv_port}/smuggle"),
            allow_only_hop0,
        )
        .unwrap_err();
        assert!(
            smuggle_err.contains("Blocked") || smuggle_err.contains("169.254.169.254"),
            "Body-smuggled 200 OK must not hide 302 SSRF redirect, got: {smuggle_err}"
        );

        let continue_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{srv_port}/continue-split"),
            allow_only_hop0,
        )
        .unwrap_err();
        assert!(
            continue_err.contains("Blocked") || continue_err.contains("169.254.169.254"),
            "100 Continue split packet must not hide 302 SSRF redirect, got: {continue_err}"
        );

        let hints_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{srv_port}/early-hints"),
            allow_only_hop0,
        )
        .unwrap_err();
        assert!(
            hints_err.contains("Blocked") || hints_err.contains("169.254.169.254"),
            "103 Early Hints must not hide 302 SSRF redirect, got: {hints_err}"
        );

        let tab_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{srv_port}/tab-location"),
            allow_only_hop0,
        )
        .unwrap_err();
        assert!(
            tab_err.to_lowercase().contains("control")
                || tab_err.to_lowercase().contains("location"),
            "Leading tab in 302 Location must fail closed, got: {tab_err}"
        );

        let embedded_tab_err = pre_resolve_yt_dlp_url_with_validator(
            &format!("http://127.0.0.1:{srv_port}/embedded-tab-location"),
            allow_only_hop0,
        )
        .unwrap_err();
        assert!(
            embedded_tab_err.to_lowercase().contains("control")
                || embedded_tab_err.to_lowercase().contains("location"),
            "Embedded tab in 302 Location must fail closed, got: {embedded_tab_err}"
        );

        let _ = srv_thread.join();
    }

    #[test]
    fn probe_https_curl_args_enforce_disable_globoff_and_exact_host_resolve_pinning() {
        let trailing_dot_url =
            tauri::Url::parse("https://example.com./watch?v=[1-10]&x={a,b}").unwrap();
        let pinned_v4: IpAddr = "93.184.216.34".parse().unwrap();
        let args =
            build_probe_https_curl_args(&trailing_dot_url, pinned_v4, "HEAD", Duration::from_secs(8))
                .expect("valid HTTPS URL must build curl args");

        assert_eq!(
            args.first().map(String::as_str),
            Some("--disable"),
            "--disable MUST be the first curl argument to ignore ~/.curlrc"
        );
        assert!(
            args.iter().any(|a| a == "--globoff"),
            "curl args must include --globoff"
        );
        let resolve_idx = args
            .iter()
            .position(|a| a == "--resolve")
            .expect("hostname HTTPS probe must pin DNS with --resolve");
        assert_eq!(
            args.get(resolve_idx + 1).map(String::as_str),
            Some("example.com.:443:93.184.216.34"),
            "--resolve must match the exact URL host string (preserving trailing dot)"
        );
        assert_eq!(
            args.last().map(String::as_str),
            Some(trailing_dot_url.as_str())
        );

        // IPv6 pinned IP with custom port
        let custom_port_url = tauri::Url::parse("https://media.example.org:8443/clip.mp4").unwrap();
        let pinned_v6: IpAddr = "2606:4700:4700::1111".parse().unwrap();
        let v6_args =
            build_probe_https_curl_args(&custom_port_url, pinned_v6, "GET", Duration::from_secs(5))
                .expect("valid IPv6-pinned HTTPS URL must build curl args");
        assert_eq!(v6_args.first().map(String::as_str), Some("--disable"));
        assert!(v6_args.iter().any(|a| a == "--globoff"));
        let v6_resolve_idx = v6_args
            .iter()
            .position(|a| a == "--resolve")
            .expect("hostname HTTPS probe must include --resolve");
        assert_eq!(
            v6_args.get(v6_resolve_idx + 1).map(String::as_str),
            Some("media.example.org:8443:[2606:4700:4700::1111]")
        );

        // Direct IP literal needs no --resolve but still enforces --disable and --globoff
        let ip_url = tauri::Url::parse("https://1.1.1.1/audio.mp3").unwrap();
        let ip_args = build_probe_https_curl_args(
            &ip_url,
            "1.1.1.1".parse().unwrap(),
            "HEAD",
            Duration::from_secs(5),
        )
        .unwrap();
        assert_eq!(ip_args.first().map(String::as_str), Some("--disable"));
        assert!(ip_args.iter().any(|a| a == "--globoff"));
        assert!(!ip_args.iter().any(|a| a == "--resolve"));
    }

    #[test]
    fn synthesize_sfx_supports_shutter_page_turn_room_tone_and_room_reverb() {
        let sr = 48_000.0f64;

        // 1. Unit-level cue synthesis checks
        let shutter = render_sfx_cue_mono(
            &SfxCueInput {
                time_sec: 0.0,
                kind: "shutter".to_string(),
                pitch: Some(1.0),
                gain: Some(0.9),
                duration_sec: None,
                pan: Some(0.0),
            },
            0,
            sr,
        );
        assert_eq!(shutter.len(), (0.14 * sr).round() as usize);
        assert!(shutter.iter().any(|s| s.abs() > 0.05), "shutter must produce audible signal");

        let page_turn = render_sfx_cue_mono(
            &SfxCueInput {
                time_sec: 0.0,
                kind: "page_turn".to_string(),
                pitch: Some(1.0),
                gain: Some(0.9),
                duration_sec: None,
                pan: Some(0.0),
            },
            1,
            sr,
        );
        assert_eq!(page_turn.len(), (0.28 * sr).round() as usize);
        assert!(page_turn.iter().any(|s| s.abs() > 0.02), "page_turn must produce audible signal");

        // room_tone allows durations > 4s up to 30s; other kinds stay capped at 4s
        let room_tone_10s = render_sfx_cue_mono(
            &SfxCueInput {
                time_sec: 0.0,
                kind: "room_tone".to_string(),
                pitch: Some(1.0),
                gain: Some(1.0),
                duration_sec: Some(10.0),
                pan: Some(0.0),
            },
            2,
            sr,
        );
        assert_eq!(room_tone_10s.len(), (10.0 * sr).round() as usize);
        assert!(room_tone_10s.iter().any(|s| s.abs() > 0.0005), "room_tone must produce subtle ambience");

        let room_tone_clamped = render_sfx_cue_mono(
            &SfxCueInput {
                time_sec: 0.0,
                kind: "room_tone".to_string(),
                pitch: Some(1.0),
                gain: Some(1.0),
                duration_sec: Some(45.0),
                pan: Some(0.0),
            },
            3,
            sr,
        );
        assert_eq!(room_tone_clamped.len(), (30.0 * sr).round() as usize);

        let pop_clamped = render_sfx_cue_mono(
            &SfxCueInput {
                time_sec: 0.0,
                kind: "pop".to_string(),
                pitch: Some(1.0),
                gain: Some(1.0),
                duration_sec: Some(10.0),
                pan: Some(0.0),
            },
            4,
            sr,
        );
        assert_eq!(pop_clamped.len(), (4.0 * sr).round() as usize);

        // 2. End-to-end synthesize_sfx_blocking with room_reverb dry vs wet and long room_tone
        let base = std::env::temp_dir().join(format!("openvideo_c7_sfx_{}", now_millis()));
        let pdir = base.join("sfx.vproj");
        fs::create_dir_all(&pdir).unwrap();
        let proj = Project::new(
            "SFX".to_string(),
            pdir.to_string_lossy().to_string(),
            pdir.to_string_lossy().to_string(),
        );
        save_project(&proj).unwrap();

        let cue = SfxCueInput {
            time_sec: 0.0,
            kind: "shutter".to_string(),
            pitch: Some(1.0),
            gain: Some(1.0),
            duration_sec: Some(0.14),
            pan: Some(-0.5),
        };
        let dry = synthesize_sfx_blocking(
            pdir.to_string_lossy().to_string(),
            Some("dry_shutter".to_string()),
            Some(1.0),
            Some(0.0),
            vec![cue.clone()],
        )
        .unwrap();
        let wet = synthesize_sfx_blocking(
            pdir.to_string_lossy().to_string(),
            Some("wet_shutter".to_string()),
            Some(1.0),
            Some(0.35),
            vec![cue],
        )
        .unwrap();

        let dry_bytes = fs::read(&dry.asset.path).unwrap();
        let wet_bytes = fs::read(&wet.asset.path).unwrap();
        assert_eq!(dry_bytes.len(), wet_bytes.len());
        assert_ne!(dry_bytes, wet_bytes, "room_reverb must alter rendered WAV waveform");

        // Verify reverb adds non-zero early-reflection tail energy strictly after the 0.14s shutter finishes (0.145s..0.22s)
        let start_frame = (0.145 * sr) as usize;
        let end_frame = (0.22 * sr) as usize;
        let read_tail_energy = |wav: &[u8]| -> i64 {
            let pcm = &wav[44..];
            let mut sum = 0i64;
            for f in start_frame..end_frame {
                let off = f * 4;
                let l = i16::from_le_bytes([pcm[off], pcm[off + 1]]) as i64;
                let r = i16::from_le_bytes([pcm[off + 2], pcm[off + 3]]) as i64;
                sum += l.abs() + r.abs();
            }
            sum
        };
        assert_eq!(read_tail_energy(&dry_bytes), 0);
        assert!(
            read_tail_energy(&wet_bytes) > 0,
            "wet room_reverb must produce early-reflection tail energy"
        );

        // Verify room_tone > 4s produces full duration WAV
        let bed = synthesize_sfx_blocking(
            pdir.to_string_lossy().to_string(),
            Some("studio_bed".to_string()),
            None,
            Some(0.14),
            vec![SfxCueInput {
                time_sec: 0.0,
                kind: "room_tone".to_string(),
                pitch: Some(1.0),
                gain: Some(1.0),
                duration_sec: Some(6.0),
                pan: Some(0.0),
            }],
        )
        .unwrap();
        assert!(bed.ok);
        assert!(bed.duration_sec >= 6.4, "Expected >= 6.4s with reverb tail, got {}", bed.duration_sec);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn list_projects_in_prefers_poster_and_skips_unused_asset_for_motion_projects() {
        let base = std::env::temp_dir().join(format!("ov_poster_test_{}", now_millis()));
        let pdir = base.join("motion_only.vproj");
        fs::create_dir_all(pdir.join("thumbs")).unwrap();

        let unused_thumb = pdir.join("thumbs").join("p01.jpg");
        fs::write(&unused_thumb, b"fake-jpeg-bytes").unwrap();

        let mut proj = Project::new(
            "Motion Showcase".to_string(),
            pdir.to_string_lossy().to_string(),
            pdir.to_string_lossy().to_string(),
        );
        let asset: MediaAsset = serde_json::from_value(serde_json::json!({
            "id": "p01",
            "kind": "photo",
            "filename": "image.png",
            "path": unused_thumb.to_string_lossy().to_string(),
            "proxy_path": "",
            "thumb_path": unused_thumb.to_string_lossy().to_string(),
            "duration_sec": 0.0,
            "width": 800,
            "height": 200,
            "fps": 0.0,
            "has_audio": false,
            "signals": AssetSignals::default()
        }))
        .unwrap();
        proj.assets.push(asset);
        if let Some(tl) = proj.branches.get_mut("main") {
            let ov: video_core::schema::OverlayClip = serde_json::from_value(serde_json::json!({
                "id": "ov01",
                "kind": "title",
                "text": "Hello Motion",
                "timeline_start": 0.0,
                "duration": 12.5
            }))
            .unwrap();
            tl.overlays.push(ov);
        }
        save_project(&proj).unwrap();

        let before = list_projects_in(&base);
        assert_eq!(before.len(), 1);
        assert_eq!(before[0].duration_sec, 12.5);
        assert!(
            before[0].thumb_path.is_none(),
            "Pure-motion project must not fall back to an unused screenshot asset"
        );

        let valid_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";
        let saved = save_project_poster_blocking(
            pdir.to_string_lossy().to_string(),
            valid_png.to_string(),
        )
        .unwrap();
        assert!(saved.ends_with("poster.jpg"));

        let after = list_projects_in(&base);
        assert_eq!(after.len(), 1);
        assert_eq!(
            after[0].thumb_path.as_deref().and_then(|p| fs::canonicalize(p).ok()),
            fs::canonicalize(&saved).ok()
        );
        assert!(after[0].thumb_updated_at.is_some());
        assert!(after[0].has_poster);
        assert_eq!(after[0].overlay_count, 1);

        // Non-empty project must NOT be discarded by discard_empty_project_blocking
        assert!(!discard_empty_project_blocking(
            base.clone(),
            pdir.to_string_lossy().to_string(),
        )
        .unwrap());
        assert!(pdir.exists());

        // Untouched blank "Untitled Cut" project MUST be discarded
        let empty_dir = base.join("empty_blank.vproj");
        fs::create_dir_all(&empty_dir).unwrap();
        let blank_proj = Project::new(
            "Untitled Cut".to_string(),
            empty_dir.to_string_lossy().to_string(),
            empty_dir.to_string_lossy().to_string(),
        );
        save_project(&blank_proj).unwrap();
        assert!(discard_empty_project_blocking(
            base.clone(),
            empty_dir.to_string_lossy().to_string(),
        )
        .unwrap());
        assert!(!empty_dir.exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn discard_empty_project_enforces_managed_vproj_boundary() {
        let test_root =
            std::env::temp_dir().join(format!("ov_discard_sec_test_{}", now_millis()));
        let managed_root = test_root.join("managed");
        let outside_root = test_root.join("outside");
        fs::create_dir_all(&managed_root).unwrap();
        fs::create_dir_all(&outside_root).unwrap();

        let make_blank_project = |dir: &Path| {
            fs::create_dir_all(dir).unwrap();
            let proj = Project::new(
                "Untitled Cut".to_string(),
                dir.to_string_lossy().to_string(),
                dir.to_string_lossy().to_string(),
            );
            save_project(&proj).unwrap();
        };

        // 1. Outside-root .vproj directory must be rejected and preserved
        let outside_vproj = outside_root.join("outside_empty.vproj");
        make_blank_project(&outside_vproj);
        assert!(discard_empty_project_blocking(
            managed_root.clone(),
            outside_vproj.to_string_lossy().to_string(),
        )
        .is_err());
        assert!(outside_vproj.exists());

        // 2. Non-.vproj directory inside managed root must be rejected and preserved
        let non_vproj = managed_root.join("not_a_vproj");
        make_blank_project(&non_vproj);
        assert!(discard_empty_project_blocking(
            managed_root.clone(),
            non_vproj.to_string_lossy().to_string(),
        )
        .is_err());
        assert!(non_vproj.exists());

        // 3. Nested .vproj inside managed root must be rejected and preserved
        let nested_vproj = managed_root.join("nested").join("deep_empty.vproj");
        make_blank_project(&nested_vproj);
        assert!(discard_empty_project_blocking(
            managed_root.clone(),
            nested_vproj.to_string_lossy().to_string(),
        )
        .is_err());
        assert!(nested_vproj.exists());

        // 4. Managed .vproj with arbitrary `{}` project.json must NOT be deleted
        let arbitrary_json_dir = managed_root.join("arbitrary_json.vproj");
        fs::create_dir_all(&arbitrary_json_dir).unwrap();
        fs::write(arbitrary_json_dir.join("project.json"), "{}").unwrap();
        assert!(!discard_empty_project_blocking(
            managed_root.clone(),
            arbitrary_json_dir.to_string_lossy().to_string(),
        )
        .unwrap());
        assert!(arbitrary_json_dir.exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            // 5. Symlinked .vproj directory inside managed root (pointing outside or inside) must be rejected
            let sym_to_outside = managed_root.join("sym_outside.vproj");
            symlink(&outside_vproj, &sym_to_outside).unwrap();
            assert!(discard_empty_project_blocking(
                managed_root.clone(),
                sym_to_outside.to_string_lossy().to_string(),
            )
            .is_err());
            assert!(discard_empty_project_blocking(
                managed_root.clone(),
                format!("{}/", sym_to_outside.to_string_lossy()),
            )
            .is_err());
            assert!(outside_vproj.exists());
            assert!(fs::symlink_metadata(&sym_to_outside).is_ok());

            let real_inside = managed_root.join("real_inside.vproj");
            make_blank_project(&real_inside);
            let sym_to_inside = managed_root.join("sym_inside.vproj");
            symlink(&real_inside, &sym_to_inside).unwrap();
            assert!(discard_empty_project_blocking(
                managed_root.clone(),
                sym_to_inside.to_string_lossy().to_string(),
            )
            .is_err());
            assert!(real_inside.exists());

            // 6. Managed .vproj with symlinked project.json must be rejected
            let sym_pj_dir = managed_root.join("sym_pj.vproj");
            fs::create_dir_all(&sym_pj_dir).unwrap();
            symlink(outside_vproj.join("project.json"), sym_pj_dir.join("project.json")).unwrap();
            assert!(discard_empty_project_blocking(
                managed_root.clone(),
                sym_pj_dir.to_string_lossy().to_string(),
            )
            .is_err());
            assert!(sym_pj_dir.exists());
        }

        // 7. Legitimate empty managed .vproj is discarded
        let legit_empty = managed_root.join("legit_empty.vproj");
        make_blank_project(&legit_empty);
        assert!(discard_empty_project_blocking(
            managed_root.clone(),
            legit_empty.to_string_lossy().to_string(),
        )
        .unwrap());
        assert!(!legit_empty.exists());

        let _ = fs::remove_dir_all(&test_root);
    }

    #[cfg(unix)]
    #[test]
    fn list_projects_in_ignores_symlinked_and_dangling_review_frames() {
        use std::os::unix::fs::symlink;

        let base = std::env::temp_dir().join(format!("ov_review_sym_test_{}", now_millis()));
        let outside_dir = base.join("outside_frames");
        fs::create_dir_all(&outside_dir).unwrap();
        let outside_frame = outside_dir.join("rv_outside_1.jpg");
        fs::write(&outside_frame, b"outside-frame-bytes").unwrap();

        let make_motion_project = |dir_name: &str, title: &str| -> PathBuf {
            let pdir = base.join(dir_name);
            fs::create_dir_all(&pdir).unwrap();
            let mut proj = Project::new(
                title.to_string(),
                pdir.to_string_lossy().to_string(),
                pdir.to_string_lossy().to_string(),
            );
            if let Some(tl) = proj.branches.get_mut("main") {
                let ov: video_core::schema::OverlayClip = serde_json::from_value(serde_json::json!({
                    "id": "ov01",
                    "kind": "title",
                    "text": "Motion Title",
                    "timeline_start": 0.0,
                    "duration": 5.0
                }))
                .unwrap();
                tl.overlays.push(ov);
            }
            save_project(&proj).unwrap();
            pdir
        };

        // 1. Project whose review_frames/ is itself a symlink
        let sym_dir_proj = make_motion_project("sym_review_dir.vproj", "Sym Review Dir");
        symlink(&outside_dir, sym_dir_proj.join("review_frames")).unwrap();

        // 2. Project whose review_frames/ mixes symlinked, dangling-symlinked, and valid regular frames
        let mixed_proj = make_motion_project("mixed_review.vproj", "Mixed Review");
        let mixed_review_dir = mixed_proj.join("review_frames");
        fs::create_dir_all(&mixed_review_dir).unwrap();
        symlink(&outside_frame, mixed_review_dir.join("rv_sym_1.jpg")).unwrap();
        symlink(
            outside_dir.join("does_not_exist.jpg"),
            mixed_review_dir.join("rv_dangling_2.jpg"),
        )
        .unwrap();
        let valid_frame = mixed_review_dir.join("rv_valid_0.jpg");
        fs::write(&valid_frame, b"valid-frame-bytes").unwrap();

        // 3. Project whose review_frames/ contains only symlinked/dangling frames
        let only_sym_proj = make_motion_project("only_sym_review.vproj", "Only Sym Review");
        let only_sym_dir = only_sym_proj.join("review_frames");
        fs::create_dir_all(&only_sym_dir).unwrap();
        symlink(&outside_frame, only_sym_dir.join("rv_sym_1.jpg")).unwrap();
        symlink(
            outside_dir.join("missing.jpg"),
            only_sym_dir.join("rv_dangling_2.jpg"),
        )
        .unwrap();

        let listed = list_projects_in(&base);
        let find_by_name = |name: &str| {
            listed
                .iter()
                .find(|p| p.name == name)
                .unwrap_or_else(|| panic!("missing project {name}"))
        };

        assert!(
            find_by_name("Sym Review Dir").thumb_path.is_none(),
            "symlinked review_frames dir must be ignored"
        );
        assert_eq!(
            find_by_name("Mixed Review")
                .thumb_path
                .as_deref()
                .and_then(|p| fs::canonicalize(p).ok()),
            fs::canonicalize(&valid_frame).ok(),
            "valid frame must still be picked despite symlinked and dangling entries"
        );
        assert!(
            find_by_name("Only Sym Review").thumb_path.is_none(),
            "symlinked and dangling review_frames entries must never be returned"
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn parse_inline_image_data_uri_handles_multibyte_utf8_without_panicking() {
        // Multi-byte UTF-8 straddling byte index 11 (10 ASCII bytes + 2-byte 'é')
        assert_eq!(parse_inline_image_data_uri("aaaaaaaaaaé"), None);
        // Multi-byte UTF-8 straddling byte index 7 after ';' (6 ASCII bytes + 2-byte 'é')
        assert_eq!(parse_inline_image_data_uri("data:image/png;base64é"), None);
        assert_eq!(parse_inline_image_data_uri("🎉🎉🎉🎉"), None);
        assert_eq!(parse_inline_image_data_uri("data:image/jpeg;base64🎉"), None);
        assert_eq!(parse_inline_image_data_uri("data:image/png;base64"), None);
        assert_eq!(
            parse_inline_image_data_uri("DATA:IMAGE/PNG;BASE64,iVBORw=="),
            Some(("png", "iVBORw=="))
        );
        assert_eq!(
            parse_inline_image_data_uri("data:image/jpeg;base64,/9j/"),
            Some(("jpg", "/9j/"))
        );
        assert_eq!(
            parse_inline_image_data_uri("data:image/webp;base64,UklGR=="),
            Some(("webp", "UklGR=="))
        );
    }

    #[cfg(unix)]
    #[test]
    fn poster_save_and_list_reject_symlinked_thumbs_and_poster() {
        use std::os::unix::fs::symlink;

        let base = std::env::temp_dir().join(format!("ov_poster_symlink_test_{}", now_millis()));
        let outside_dir = base.join("outside_target");
        fs::create_dir_all(&outside_dir).unwrap();
        let outside_poster = outside_dir.join("poster.jpg");
        fs::write(&outside_poster, b"outside-sentinel").unwrap();

        let valid_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";

        // 1. Project with symlinked thumbs directory
        let sym_thumbs_dir = base.join("sym_thumbs.vproj");
        fs::create_dir_all(&sym_thumbs_dir).unwrap();
        let p1 = Project::new(
            "Sym Thumbs".to_string(),
            sym_thumbs_dir.to_string_lossy().to_string(),
            sym_thumbs_dir.to_string_lossy().to_string(),
        );
        save_project(&p1).unwrap();
        symlink(&outside_dir, sym_thumbs_dir.join("thumbs")).unwrap();

        let err_thumbs = save_project_poster_blocking(
            sym_thumbs_dir.to_string_lossy().to_string(),
            valid_png.to_string(),
        )
        .unwrap_err();
        assert!(err_thumbs.contains("Invalid thumbs directory"), "unexpected err: {err_thumbs}");
        assert_eq!(fs::read(&outside_poster).unwrap(), b"outside-sentinel");

        // 2. Project with symlinked poster.jpg file
        let sym_poster_dir = base.join("sym_poster.vproj");
        fs::create_dir_all(sym_poster_dir.join("thumbs")).unwrap();
        let p2 = Project::new(
            "Sym Poster".to_string(),
            sym_poster_dir.to_string_lossy().to_string(),
            sym_poster_dir.to_string_lossy().to_string(),
        );
        save_project(&p2).unwrap();
        symlink(&outside_poster, sym_poster_dir.join("thumbs").join("poster.jpg")).unwrap();

        let err_poster = save_project_poster_blocking(
            sym_poster_dir.to_string_lossy().to_string(),
            valid_png.to_string(),
        )
        .unwrap_err();
        assert!(err_poster.contains("Invalid poster path"), "unexpected err: {err_poster}");
        assert_eq!(fs::read(&outside_poster).unwrap(), b"outside-sentinel");

        // 3. list_projects_in must ignore both symlinked thumbs and symlinked poster.jpg
        let listed = list_projects_in(&base);
        assert_eq!(listed.len(), 2);
        for item in &listed {
            assert!(!item.has_poster, "project {} must not report has_poster", item.name);
            assert!(
                item.thumb_path.is_none(),
                "project {} must not surface symlinked poster as thumb_path",
                item.name
            );
        }

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn style_recipe_id_validation_rejects_traversal_and_windows_reserved_names() {
        assert!(is_valid_style_recipe_id("bp_12345_abcd"));
        assert!(is_valid_style_recipe_id("editorial-dark-01"));
        assert!(is_valid_style_recipe_id("A"));
        assert!(!is_valid_style_recipe_id(""));
        assert!(!is_valid_style_recipe_id("-leading-dash"));
        assert!(!is_valid_style_recipe_id("_leading_underscore"));
        assert!(!is_valid_style_recipe_id("../escape"));
        assert!(!is_valid_style_recipe_id("foo/bar"));
        assert!(!is_valid_style_recipe_id("has space"));
        assert!(!is_valid_style_recipe_id("a".repeat(65).as_str()));
        for reserved in ["CON", "con", "Prn", "AUX", "nul", "COM1", "com9", "LPT1", "lpt9"] {
            assert!(
                !is_valid_style_recipe_id(reserved),
                "Windows reserved name {reserved} must be rejected"
            );
        }
    }

    #[test]
    fn style_recipes_crud_sorting_corrupt_skip_and_symlink_guards() {
        let base = std::env::temp_dir().join(format!("ov_style_recipes_test_{}", now_millis()));
        let ov_dir = base.join(".openvideo");
        let recipes_dir = ov_dir.join("style_recipes");

        // Reject invalid payloads
        assert!(save_style_recipe_in(&ov_dir, &recipes_dir, serde_json::json!("bad")).is_err());
        assert!(
            save_style_recipe_in(&ov_dir, &recipes_dir, serde_json::json!({"name": "   "}))
                .is_err()
        );

        // Save two recipes (one with invalid id -> sanitized auto-id, one with valid id)
        let r1 = save_style_recipe_in(
            &ov_dir,
            &recipes_dir,
            serde_json::json!({
                "id": "CON",
                "name": "  Older Recipe  ",
                "created_at": "2025-01-01T00:00:00.000Z",
                "pacing": "calm"
            }),
        )
        .expect("save r1");
        let r1_id = r1["id"].as_str().unwrap().to_string();
        assert_ne!(r1_id.to_ascii_uppercase(), "CON");
        assert!(is_valid_style_recipe_id(&r1_id));
        assert_eq!(r1["name"], "Older Recipe");

        let r2 = save_style_recipe_in(
            &ov_dir,
            &recipes_dir,
            serde_json::json!({
                "id": "recipe_newer",
                "name": "Newer Recipe",
                "created_at": "2026-06-15T12:00:00.000Z"
            }),
        )
        .expect("save r2");
        assert_eq!(r2["id"], "recipe_newer");

        // Drop a corrupt JSON file and a non-object JSON file -> must be skipped
        fs::write(recipes_dir.join("corrupt.json"), "{ not valid").unwrap();
        fs::write(recipes_dir.join("array.json"), "[1,2,3]").unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let outside = base.join("outside.json");
            fs::write(&outside, r#"{"id":"outside","name":"Outside"}"#).unwrap();
            symlink(&outside, recipes_dir.join("sym_recipe.json")).unwrap();
            assert!(save_style_recipe_in(
                &ov_dir,
                &recipes_dir,
                serde_json::json!({"id": "sym_recipe", "name": "Overwrite Attempt"})
            )
            .is_err());
            assert!(delete_style_recipe_in(&ov_dir, &recipes_dir, "sym_recipe".into()).is_err());
        }

        let listed = list_style_recipes_in(&ov_dir, &recipes_dir);
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0]["id"], "recipe_newer");
        assert_eq!(listed[1]["id"], r1_id);

        // Delete existing returns true, missing returns false, invalid ID returns Err
        assert!(delete_style_recipe_in(&ov_dir, &recipes_dir, "recipe_newer".into()).unwrap());
        assert!(!delete_style_recipe_in(&ov_dir, &recipes_dir, "recipe_newer".into()).unwrap());
        assert!(delete_style_recipe_in(&ov_dir, &recipes_dir, "../bad".into()).is_err());
        assert!(delete_style_recipe_in(&ov_dir, &recipes_dir, "NUL".into()).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn analyze_local_reference_video_blocking_validates_paths_and_cleans_temp_sheet() {
        let base = std::env::temp_dir().join(format!("ov_local_ref_test_{}", now_millis()));
        fs::create_dir_all(&base).unwrap();

        // Reject sensitive paths and unsupported extensions
        assert!(analyze_local_reference_video_blocking("/etc/passwd".into(), None, None).is_err());
        let txt = base.join("notes.txt");
        fs::write(&txt, "hello").unwrap();
        assert!(
            analyze_local_reference_video_blocking(txt.to_string_lossy().into(), None, None)
                .is_err()
        );

        // Generate a real 2s MP4 and analyze using a temp contact sheet (project_dir = None)
        let mp4 = base.join("ref_clip.mp4");
        let st = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=0x2288dd:s=320x180:r=24:d=2.0",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&mp4)
            .status()
            .expect("ffmpeg must be installed");
        assert!(st.success());

        let before_sheets = fs::read_dir(std::env::temp_dir())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(&format!("ref_sheet_{}_", std::process::id()))
            })
            .count();

        let resp = analyze_local_reference_video_blocking(
            mp4.to_string_lossy().into(),
            None,
            Some(4),
        )
        .expect("local reference analysis must succeed");

        let after_sheets = fs::read_dir(std::env::temp_dir())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(&format!("ref_sheet_{}_", std::process::id()))
            })
            .count();

        assert!(resp.ok);
        assert_eq!(resp.fingerprint.filename, "ref_clip.mp4");
        assert_eq!(resp.fingerprint.contact_sheet_path, None);
        assert!(resp
            .contact_sheet_data_url
            .as_deref()
            .is_some_and(|u| u.starts_with("data:image/jpeg;base64,")));
        assert_eq!(
            after_sheets, before_sheets,
            "temporary contact sheet JPEG must be removed"
        );

        let _ = fs::remove_dir_all(&base);
    }
}
