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
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    let dir = Path::new(&project.project_dir);
    fs::create_dir_all(dir)?;
    let json = serde_json::to_string_pretty(project)?;
    let target = dir.join("project.json");
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = dir.join(format!(
        ".project.json.tmp.{}.{}.{}",
        std::process::id(),
        seq,
        nanos
    ));

    let write_res = (|| -> Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(json.as_bytes())?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }
    Ok(())
}

pub fn load_project(project_dir: &Path) -> Result<Project> {
    let raw = fs::read_to_string(project_dir.join("project.json"))?;
    let proj: Project = serde_json::from_str(&raw)?;
    Ok(proj)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn save_project_writes_atomically_without_leaving_temp_files() {
        let dir = tempdir().unwrap();
        let proj_dir = dir.path().join("nested_proj");
        let mut proj = Project::new(
            "Atomic Test",
            dir.path().to_string_lossy().to_string(),
            proj_dir.to_string_lossy().to_string(),
        );
        save_project(&proj).unwrap();
        let loaded = load_project(&proj_dir).unwrap();
        assert_eq!(loaded.name, "Atomic Test");

        // Overwrite existing project.json atomically
        proj.name = "Atomic Test Updated".to_string();
        save_project(&proj).unwrap();
        let reloaded = load_project(&proj_dir).unwrap();
        assert_eq!(reloaded.name, "Atomic Test Updated");

        // Ensure no leftover temporary files remain
        let entries: Vec<String> = fs::read_dir(&proj_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["project.json".to_string()]);
    }
}
