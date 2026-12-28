use base64::Engine;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(desktop)]
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};
#[cfg(all(desktop, target_os = "macos"))]
use tauri::menu::AboutMetadata;
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;
use video_core::linter::{auto_fix_timeline, lint_timeline};
use video_core::media::{
    build_contact_sheet_jpeg, extract_video_contact_sheet, fetch_audio_from_url,
    ingest_media_batch, IndexOptions,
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
    duration_sec: f64,
    width: u32,
    height: u32,
    fps: u32,
    branch_count: usize,
    updated_at: u64,
    thumb_path: Option<String>,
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
            let mut width: u32 = 1920;
            let mut height: u32 = 1080;
            let mut fps: u32 = 30;
            let mut thumb_path: Option<String> = None;

            if let Some(tl) = tl {
                clip_count = tl.video_clips.len();
                width = tl.width;
                height = tl.height;
                fps = tl.fps;
                for c in &tl.video_clips {
                    let end = c.timeline_start + c.duration;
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
                let mut v1_clips: Vec<_> = tl.video_clips.iter().filter(|c| c.track == 1).collect();
                v1_clips.sort_by(|a, b| {
                    a.timeline_start
                        .partial_cmp(&b.timeline_start)
                        .unwrap_or(std::cmp::Ordering::Equal)
                });
                for c in v1_clips {
                    if let Some(asset) = proj.assets.iter().find(|a| a.id == c.asset_id) {
                        if !asset.thumb_path.is_empty() && Path::new(&asset.thumb_path).exists() {
                            thumb_path = Some(asset.thumb_path.clone());
                            break;
                        }
                        if let Some(kf) = asset
                            .keyframes
                            .iter()
                            .find(|k| !k.thumb_path.is_empty() && Path::new(&k.thumb_path).exists())
                        {
                            thumb_path = Some(kf.thumb_path.clone());
                            break;
                        }
                    }
                }
            }
            if thumb_path.is_none() {
                for asset in &proj.assets {
                    if matches!(asset.kind, MediaKind::Audio) {
                        continue;
                    }
                    if !asset.thumb_path.is_empty() && Path::new(&asset.thumb_path).exists() {
                        thumb_path = Some(asset.thumb_path.clone());
                        break;
                    }
                    if let Some(kf) = asset
                        .keyframes
                        .iter()
                        .find(|k| !k.thumb_path.is_empty() && Path::new(&k.thumb_path).exists())
                    {
                        thumb_path = Some(kf.thumb_path.clone());
                        break;
                    }
                }
            }

            found.push(ProjectSummary {
                name: proj.name,
                project_dir: pdir.to_string_lossy().to_string(),
                asset_count: proj.assets.len(),
                clip_count,
                duration_sec: (duration_sec * 10.0).round() / 10.0,
                width,
                height,
                fps,
                branch_count: proj.branches.len().max(1),
                updated_at,
                thumb_path,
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
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    proj.name = trimmed.to_string();
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(proj)
}

#[tauri::command]
fn duplicate_project(
    app: tauri::AppHandle,
    project_dir: String,
    name: Option<String>,
) -> Result<Project, String> {
    let src_dir = PathBuf::from(&project_dir);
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
    let safe_slug = if slug.is_empty() { "project_copy".to_string() } else { slug };
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let root = projects_root_dir(&app);
    let dst_dir = root.join(format!("{safe_slug}_{ts}.vproj"));
    copy_dir_recursive(&src_dir, &dst_dir)?;

    let src_prefix = src_dir.to_string_lossy().to_string();
    let dst_prefix = dst_dir.to_string_lossy().to_string();
    let rewrite = |val: &str| -> String {
        if val == src_prefix || val.starts_with(&format!("{src_prefix}/")) || val.starts_with(&format!("{src_prefix}\\")) {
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

fn render_sfx_cue_mono(cue: &SfxCueInput, seed_idx: usize, sr: f64) -> Vec<f32> {
    let kind = cue.kind.trim().to_lowercase();
    let pitch = cue.pitch.unwrap_or(1.0).clamp(0.35, 3.0);
    let gain = cue.gain.unwrap_or(0.85).clamp(0.05, 1.5);
    let mut rng_state = 1337u32
        .wrapping_add((seed_idx as u32).wrapping_mul(7919))
        .wrapping_add((cue.time_sec.max(0.0) * 1000.0) as u32);
    let default_dur = match kind.as_str() {
        "riser" | "swell" => 1.4,
        "chime" | "resolve" => 1.15,
        "whoosh" | "wipe" => 0.38,
        "thump" | "sub_hit" => 0.42,
        "bounce" | "boing" => 0.28,
        "pop" | "morph" => 0.16,
        "glitch" => 0.14,
        _ => 0.075,
    };
    let dur = cue.duration_sec.unwrap_or(default_dur).clamp(0.03, 4.0);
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

fn synthesize_sfx_blocking(
    project_dir: String,
    name: Option<String>,
    duration_sec: Option<f64>,
    cues: Vec<SfxCueInput>,
) -> Result<SynthesizeSfxResponse, String> {
    if cues.is_empty() {
        return Err("synthesize_sfx requires at least one cue".to_string());
    }
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let sr = 48_000.0f64;
    let mut sorted = cues;
    sorted.truncate(128);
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

    let mut max_end = duration_sec.unwrap_or(0.0).max(0.5);
    for (c, mono) in &rendered {
        let end = c.time_sec.max(0.0) + mono.len() as f64 / sr + 0.15;
        if end > max_end {
            max_end = end;
        }
    }
    max_end = ((max_end * 10.0).ceil() / 10.0).min(300.0);
    let total_samples = ((max_end * sr).round() as usize).max(24_000);
    let mut left = vec![0.0f32; total_samples];
    let mut right = vec![0.0f32; total_samples];

    for (c, mono) in &rendered {
        let start_idx = (c.time_sec.max(0.0) * sr).round() as usize;
        let pan = c.pan.unwrap_or(0.0).clamp(-1.0, 1.0);
        let angle = (pan + 1.0) * std::f64::consts::FRAC_PI_4;
        let g_l = angle.cos() as f32;
        let g_r = angle.sin() as f32;
        for (i, sample) in mono.iter().enumerate() {
            let dst = start_idx + i;
            if dst >= total_samples {
                break;
            }
            left[dst] += *sample * g_l;
            right[dst] += *sample * g_r;
        }
    }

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
    cues: Vec<SfxCueInput>,
) -> Result<SynthesizeSfxResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        synthesize_sfx_blocking(project_dir, name, duration_sec, cues)
    })
    .await
    .map_err(|e| format!("SFX synthesis task failed: {e}"))?
}

#[tauri::command]
fn get_health(app: tauri::AppHandle) -> HealthResponse {
    let root = projects_root_dir(&app);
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
}

#[tauri::command]
fn create_blank_project(
    app: tauri::AppHandle,
    name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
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
    }
    save_project(&project).map_err(|e| e.to_string())?;
    Ok(project)
}

#[tauri::command]
async fn index_folder(
    app: tauri::AppHandle,
    root_dir: String,
    project_dir: Option<String>,
    name: Option<String>,
    min_name: Option<String>,
    max_files: Option<usize>,
) -> Result<Project, String> {
    let root_path = PathBuf::from(&root_dir);
    let out_dir = match project_dir.filter(|s| !s.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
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
        index_project_folder(root_path.as_path(), out_dir.as_path(), name, &opts)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Index folder task failed: {e}"))?
}

#[tauri::command]
fn open_project(project_dir: String) -> Result<Project, String> {
    load_project(PathBuf::from(project_dir).as_path()).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_project(project: Project) -> Result<(), String> {
    save_project(&project).map_err(|e| e.to_string())
}

const MAX_BASE64_FILE_BYTES: u64 = 25 * 1024 * 1024;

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

fn normalize_path_for_check(s: &str) -> String {
    let replaced = s.replace('\\', "/");
    let stripped = replaced.strip_prefix("//?/").unwrap_or(&replaced);
    stripped.trim_end_matches('/').to_lowercase()
}

fn is_blocked_sensitive_path(p: &Path) -> bool {
    let raw_norm = normalize_path_for_check(&p.to_string_lossy());
    let canon_norm = fs::canonicalize(p)
        .ok()
        .map(|cp| normalize_path_for_check(&cp.to_string_lossy()));
    let mut candidates = vec![raw_norm];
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
                "library/keychains",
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

#[tauri::command]
fn read_project_data_asset(
    project_dir: String,
    asset_id: String,
    start_line: Option<usize>,
    limit: Option<usize>,
    query: Option<String>,
) -> Result<DataAssetReadResponse, String> {
    let pdir = PathBuf::from(&project_dir);
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let asset = proj
        .assets
        .iter()
        .find(|a| a.id == asset_id)
        .ok_or_else(|| format!("Asset '{asset_id}' not found"))?;
    let extracted_path = pdir.join("uploads").join(format!("{}_extracted.txt", asset.id));
    let full_text = if extracted_path.exists() {
        fs::read_to_string(&extracted_path).unwrap_or_default()
    } else if !asset.path.is_empty() && Path::new(&asset.path).exists() {
        let ext = Path::new(&asset.path)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "pdf" {
            Command::new("pdftotext")
                .args(["-enc", "UTF-8", "--", &asset.path, "-"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| asset.data_preview.clone().unwrap_or_default())
        } else if cfg!(target_os = "macos") && matches!(ext.as_str(), "docx" | "doc" | "rtf" | "odt") {
            Command::new("textutil")
                .args(["-convert", "txt", "-stdout", "--", &asset.path])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                .unwrap_or_else(|| asset.data_preview.clone().unwrap_or_default())
        } else {
            fs::read_to_string(&asset.path).unwrap_or_else(|_| asset.data_preview.clone().unwrap_or_default())
        }
    } else {
        asset.data_preview.clone().unwrap_or_default()
    };

    let all_lines: Vec<&str> = full_text.lines().collect();
    let total_lines = all_lines.len();
    let s_line = start_line.unwrap_or(1).max(1);
    let lim = limit.unwrap_or(120).clamp(1, 300);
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

    Ok(DataAssetReadResponse {
        ok: true,
        filename: asset.filename.clone(),
        total_lines,
        start_line: s_line,
        end_line,
        content,
        matched_lines,
    })
}

#[tauri::command]
fn browse_local_folder(dir_path: String) -> Result<BrowseFolderResponse, String> {
    let expanded = if let Some(rest) = dir_path.trim().strip_prefix('~') {
        let home = resolve_home_dir().ok_or_else(|| "Home directory unavailable".to_string())?;
        format!("{home}{rest}")
    } else {
        dir_path.trim().to_string()
    };
    let resolved = PathBuf::from(&expanded)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(&expanded));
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
    let pdir = PathBuf::from(&project_dir);
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let asset = proj
        .assets
        .iter()
        .find(|a| a.id == asset_id)
        .ok_or_else(|| format!("Asset '{asset_id}' not found"))?;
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
            .filter(|k| !k.thumb_path.is_empty() && PathBuf::from(&k.thumb_path).exists())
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
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid audio URL".to_string());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "Invalid audio URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http(s) URLs are allowed".to_string());
    }
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let downloaded =
        fetch_audio_from_url(parsed.as_str(), &pdir.join("audio")).map_err(|e| e.to_string())?;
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

#[tauri::command]
fn add_audio_file(project_dir: String, file_path: String) -> Result<MediaAsset, String> {
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let src = PathBuf::from(&file_path);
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

fn upload_project_file_blocking(
    project_dir: String,
    filename: String,
    mime_type: Option<String>,
    base64_data: String,
) -> Result<UploadFileResponse, String> {
    let pdir = PathBuf::from(&project_dir);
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
            let text = String::from_utf8_lossy(&bytes);
            let excerpt: String = text.chars().take(4000).collect();
            let id = next_unique_asset_id(&proj.assets, "d");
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
                signals: AssetSignals::default(),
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
        "csv" | "tsv" | "txt" | "md" | "json" | "srt" | "vtt" | "pdf" => Some(MediaKind::Data),
        _ => None,
    }
}

fn import_project_paths_blocking(
    project_dir: String,
    paths: Vec<String>,
) -> Result<ImportPathsResponse, String> {
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let upload_dir = pdir.join("uploads");
    fs::create_dir_all(&upload_dir).map_err(|e| e.to_string())?;

    // Expand dropped files & top-level directory contents (skipping macOS hidden/junk files)
    let mut candidate_files: Vec<PathBuf> = Vec::new();
    for raw in paths {
        let p = PathBuf::from(raw.trim());
        if !p.exists() {
            continue;
        }
        if p.is_dir() {
            if let Ok(entries) = fs::read_dir(&p) {
                let mut children: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|cp| cp.is_file())
                    .collect();
                children.sort();
                candidate_files.extend(children);
            }
        } else if p.is_file() {
            candidate_files.push(p);
        }
    }

    let mut media_batch: Vec<(PathBuf, MediaKind, String)> = Vec::new();
    let mut added_assets: Vec<MediaAsset> = Vec::new();
    let base_ts = now_millis();

    for (idx, src) in candidate_files.into_iter().enumerate() {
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
                let text = String::from_utf8_lossy(&bytes);
                let excerpt: String = text.chars().take(4000).collect();
                let id = next_unique_asset_id(&proj.assets, "d");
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
    let pdir = PathBuf::from(&project_dir);
    let canon_pdir = fs::canonicalize(&pdir)
        .map_err(|e| format!("Invalid project directory: {e}"))?;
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
    let valid_url = (!raw_url.is_empty()
        && !raw_url.chars().any(|c| c.is_control() || c.is_whitespace()))
        .then(|| tauri::Url::parse(&raw_url).ok())
        .flatten()
        .filter(|u| u.scheme() == "http" || u.scheme() == "https");
    let Some(parsed_url) = valid_url else {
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
            error: Some("Invalid reference video URL".to_string()),
        };
    };

    let output = Command::new("yt-dlp")
        .args(["--dump-json", "--no-download", "--no-playlist", "--", parsed_url.as_str()])
        .output();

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
        Err(_) => ReferenceVideoAnalysis {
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
    }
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

fn lint_and_fix_blocking(project_dir: String, autofix: bool) -> Result<(Project, LintReport), String> {
    let pdir = PathBuf::from(&project_dir);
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
) -> Result<String, String> {
    let pdir = PathBuf::from(&project_dir);
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let tl = proj.active_timeline().ok_or("Missing active branch")?;
    let out = render_timeline_to_mp4(
        tl,
        &proj.assets,
        &RenderOptions {
            out_path: PathBuf::from(out_path),
            work_dir: pdir.join("render_cache").join(&tl.name),
            crf: crf.unwrap_or(19),
            skip_overlays: false,
            audio_master_loudnorm: audio_master_loudnorm.unwrap_or(true),
            ..Default::default()
        },
    )
    .map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().to_string())
}

#[tauri::command]
async fn render_mp4(
    project_dir: String,
    out_path: String,
    crf: Option<u8>,
    audio_master_loudnorm: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        render_mp4_blocking(project_dir, out_path, crf, audio_master_loudnorm)
    })
    .await
    .map_err(|e| format!("Render task failed: {e}"))?
}

#[tauri::command]
fn export_xml(project_dir: String, out_path: String) -> Result<String, String> {
    let pdir = PathBuf::from(&project_dir);
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let tl = proj.active_timeline().ok_or("Missing active branch")?;
    let out = PathBuf::from(&out_path);
    export_fcpxml(tl, &proj.assets, &out).map_err(|e| e.to_string())?;
    Ok(out_path)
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

#[cfg(desktop)]
#[tauri::command]
async fn install_channel_update(app: tauri::AppHandle) -> Result<(), String> {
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

    update.install(&bytes).map_err(|e| e.to_string())?;
    Ok(())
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
    #[cfg(target_os = "macos")]
    let status = Command::new("open")
        .args(["-R", "--", &canonical.to_string_lossy()])
        .status();
    #[cfg(target_os = "windows")]
    let status = {
        let win_path = canonical.to_string_lossy().replace('/', "\\");
        let clean_win = win_path.strip_prefix(r"\\?\").unwrap_or(&win_path);
        Command::new("explorer")
            .arg(format!("/select,{clean_win}"))
            .status()
    };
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
    let view_cards = MenuItem::with_id(
        app,
        "menu.view_cards",
        "Cards View",
        true,
        Some("CmdOrCtrl+2"),
    )?;
    let view_transcript = MenuItem::with_id(
        app,
        "menu.view_transcript",
        "Transcript View",
        true,
        Some("CmdOrCtrl+3"),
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
            &view_cards,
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
            upload_project_file,
            import_project_paths,
            remove_project_asset,
            analyze_reference_video,
            lint_and_fix,
            render_mp4,
            export_xml,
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
        let small = tmp.join("hello.txt");
        fs::write(&small, b"hello").unwrap();
        let encoded = read_file_base64(small.to_string_lossy().to_string()).unwrap();
        assert_eq!(encoded, "aGVsbG8=");

        // Sparse/oversized file > 25 MB must be rejected
        let big = tmp.join("too_big.bin");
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
}
