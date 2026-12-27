use std::path::Path;
use std::process::Command;

fn resolve_git_commit() -> String {
    if let Ok(env_sha) = std::env::var("OPENVIDEO_BUILD_COMMIT") {
        let trimmed = env_sha.trim();
        if !trimmed.is_empty() {
            return trimmed.chars().take(7).collect();
        }
    }
    if let Ok(output) = Command::new("git")
        .args(["rev-parse", "--short=7", "HEAD"])
        .output()
    {
        if output.status.success() {
            let sha = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !sha.is_empty() {
                return sha;
            }
        }
    }
    "dev".to_string()
}

fn main() {
    println!("cargo:rerun-if-env-changed=OPENVIDEO_BUILD_COMMIT");
    let git_head = Path::new("../../../.git/HEAD");
    if git_head.exists() {
        println!("cargo:rerun-if-changed=../../../.git/HEAD");
        if let Ok(head_contents) = std::fs::read_to_string(git_head) {
            if let Some(ref_path) = head_contents.trim().strip_prefix("ref: ") {
                let target = Path::new("../../../.git").join(ref_path.trim());
                if target.exists() {
                    println!("cargo:rerun-if-changed={}", target.display());
                }
            }
        }
    }
    let commit = resolve_git_commit();
    println!("cargo:rustc-env=OPENVIDEO_BUILD_COMMIT={commit}");
    tauri_build::build()
}
