pub mod diff;
pub mod graphics;
pub mod linter;
pub mod media;
pub mod render;
pub mod schema;
pub mod signals;

use anyhow::Result;
use schema::Project;
use std::fs;
use std::path::Path;

pub fn index_project_folder(
    root_dir: &Path,
    project_dir: &Path,
    name: Option<String>,
    opts: &media::IndexOptions,
) -> Result<Project> {
    fs::create_dir_all(project_dir)?;
    let proj_name = name.unwrap_or_else(|| {
        root_dir
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled Project".to_string())
    });

    let mut project = Project::new(
        proj_name,
        root_dir.to_string_lossy().to_string(),
        project_dir.to_string_lossy().to_string(),
    );

    let files = media::discover_media_files(root_dir, opts);
    let mut assets = media::prepare_assets(&files, project_dir)?;
    signals::analyze_all_signals(&mut assets)?;
    project.assets = assets;

    save_project(&project)?;
    Ok(project)
}

pub fn save_project(project: &Project) -> Result<()> {
    let dir = Path::new(&project.project_dir);
    fs::create_dir_all(dir)?;
    let json = serde_json::to_string_pretty(project)?;
    fs::write(dir.join("project.json"), json)?;
    Ok(())
}

pub fn load_project(project_dir: &Path) -> Result<Project> {
    let raw = fs::read_to_string(project_dir.join("project.json"))?;
    let proj: Project = serde_json::from_str(&raw)?;
    Ok(proj)
}
