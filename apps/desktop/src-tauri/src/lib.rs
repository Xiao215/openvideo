use std::path::PathBuf;
use video_core::linter::{auto_fix_timeline, lint_timeline};
use video_core::media::{fetch_audio_from_url, prepare_assets, IndexOptions};
use video_core::render::{export_fcpxml, render_timeline_to_mp4, RenderOptions};
use video_core::schema::{LintReport, MediaAsset, MediaKind, Project};
use video_core::signals::analyze_all_signals;
use video_core::{index_project_folder, load_project, save_project};

#[tauri::command]
fn index_folder(
    root_dir: String,
    project_dir: String,
    name: Option<String>,
    min_name: Option<String>,
    max_files: Option<usize>,
) -> Result<Project, String> {
    let opts = IndexOptions {
        min_filename: min_name,
        max_files,
        include_audio: true,
    };
    index_project_folder(
        PathBuf::from(root_dir).as_path(),
        PathBuf::from(project_dir).as_path(),
        name,
        &opts,
    )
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
fn add_audio_url(project_dir: String, url: String) -> Result<MediaAsset, String> {
    let pdir = PathBuf::from(&project_dir);
    let mut proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let downloaded =
        fetch_audio_from_url(&url, &pdir.join("audio")).map_err(|e| e.to_string())?;
    let mut new_assets =
        prepare_assets(&[(downloaded, MediaKind::Audio)], &pdir).map_err(|e| e.to_string())?;
    let next_num = proj
        .assets
        .iter()
        .filter(|a| a.kind == MediaKind::Audio)
        .count()
        + 1;
    new_assets[0].id = format!("a{next_num:02}");
    analyze_all_signals(&mut new_assets).map_err(|e| e.to_string())?;
    let added = new_assets.remove(0);
    proj.assets.push(added.clone());
    save_project(&proj).map_err(|e| e.to_string())?;
    Ok(added)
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            index_folder,
            open_project,
            write_project,
            add_audio_url,
            lint_and_fix,
            render_mp4,
            export_xml,
        ])
        .run(tauri::generate_context!())
        .expect("error while running OpenVideo Studio");
}
