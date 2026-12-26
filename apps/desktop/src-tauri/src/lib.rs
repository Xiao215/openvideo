use base64::Engine;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;
use video_core::linter::{auto_fix_timeline, lint_timeline};
use video_core::media::{fetch_audio_from_url, prepare_assets, IndexOptions};
use video_core::render::{export_fcpxml, render_timeline_to_mp4, RenderOptions};
use video_core::schema::{AssetSignals, LintReport, MediaAsset, MediaKind, Project};
use video_core::signals::analyze_all_signals;
use video_core::{index_project_folder, load_project, save_project};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSummary {
    name: String,
    project_dir: String,
    asset_count: usize,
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
struct RemoveAssetResponse {
    ok: bool,
    project: Project,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterStatus {
    current_version: String,
    native_updater_configured: bool,
    platform: String,
    arch: String,
}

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
            found.push(ProjectSummary {
                name: proj.name,
                project_dir: pdir.to_string_lossy().to_string(),
                asset_count: proj.assets.len(),
            });
        }
    }
    found.sort_by_key(|a| a.name.to_lowercase());
    found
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
fn index_folder(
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
    index_project_folder(root_path.as_path(), out_dir.as_path(), name, &opts)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_project(project_dir: String) -> Result<Project, String> {
    load_project(PathBuf::from(project_dir).as_path()).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_project(project: Project) -> Result<(), String> {
    save_project(&project).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_file_base64(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("Failed to read {path}: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
fn add_audio_url(project_dir: String, url: String) -> Result<MediaAsset, String> {
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let downloaded =
        fetch_audio_from_url(&url, &pdir.join("audio")).map_err(|e| e.to_string())?;
    let mut new_assets =
        prepare_assets(&[(downloaded, MediaKind::Audio)], &pdir).map_err(|e| e.to_string())?;
    if new_assets.is_empty() {
        return Err("Failed to prepare downloaded audio".to_string());
    }
    new_assets[0].id = next_unique_asset_id(&proj.assets, "a");
    analyze_all_signals(&mut new_assets).map_err(|e| e.to_string())?;
    let added = new_assets.remove(0);
    proj.assets.push(added.clone());
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(added)
}

#[tauri::command]
fn add_audio_file(project_dir: String, file_path: String) -> Result<MediaAsset, String> {
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let src = PathBuf::from(&file_path);
    if !src.exists() {
        return Err(format!("Audio file not found: {file_path}"));
    }
    let mut new_assets =
        prepare_assets(&[(src, MediaKind::Audio)], &pdir).map_err(|e| e.to_string())?;
    if new_assets.is_empty() {
        return Err("Failed to prepare audio file".to_string());
    }
    new_assets[0].id = next_unique_asset_id(&proj.assets, "a");
    analyze_all_signals(&mut new_assets).map_err(|e| e.to_string())?;
    let added = new_assets.remove(0);
    proj.assets.push(added.clone());
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(added)
}

#[tauri::command]
fn upload_project_file(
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
            let mut prepared = prepare_assets(&[(dest.clone(), kind)], &pdir)
                .map_err(|e| e.to_string())?;
            if prepared.is_empty() {
                return Err("Failed to index uploaded media".to_string());
            }
            let prefix = match kind {
                MediaKind::Video => "v",
                MediaKind::Photo => "p",
                MediaKind::Audio => "a",
                _ => "d",
            };
            prepared[0].id = next_unique_asset_id(&proj.assets, prefix);
            prepared[0].filename = raw_name;
            analyze_all_signals(&mut prepared).map_err(|e| e.to_string())?;
            (prepared.remove(0), None)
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
            (asset, Some(excerpt))
        }
    };

    proj.assets.push(asset.clone());
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(UploadFileResponse {
        ok: true,
        asset,
        project: proj,
        text_excerpt,
    })
}

#[tauri::command]
fn remove_project_asset(
    project_dir: String,
    asset_id: String,
) -> Result<RemoveAssetResponse, String> {
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;

    if let Some(target) = proj.assets.iter().find(|a| a.id == asset_id).cloned() {
        let clean_file = |p: &str| {
            if !p.is_empty() && p.starts_with(&project_dir) {
                let _ = fs::remove_file(p);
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

#[tauri::command]
fn analyze_reference_video(url: String) -> ReferenceVideoAnalysis {
    let raw_url = url.trim().to_string();
    if !(raw_url.starts_with("http://") || raw_url.starts_with("https://")) {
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
    }

    let output = Command::new("yt-dlp")
        .args(["--dump-json", "--no-download", "--no-playlist", &raw_url])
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
fn lint_and_fix(project_dir: String, autofix: bool) -> Result<(Project, LintReport), String> {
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
fn render_mp4(project_dir: String, out_path: String, crf: Option<u8>) -> Result<String, String> {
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
        },
    )
    .map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().to_string())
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
        native_updater_configured: configured_updater_pubkey(&app).is_some(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http(s) URLs can be opened externally".to_string());
    }
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(trimmed).status();
    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open").arg(trimmed).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("cmd").args(["/C", "start", "", trimmed]).status();

    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("Failed to open URL (exit code {:?})", s.code())),
        Err(e) => Err(format!("Failed to launch browser: {e}")),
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
        builder.plugin(updater_builder.build())
    };

    builder
        .invoke_handler(tauri::generate_handler![
            get_health,
            create_blank_project,
            index_folder,
            open_project,
            write_project,
            read_file_base64,
            add_audio_url,
            add_audio_file,
            upload_project_file,
            remove_project_asset,
            analyze_reference_video,
            lint_and_fix,
            render_mp4,
            export_xml,
            get_updater_status,
            open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running OpenVideo");
}
