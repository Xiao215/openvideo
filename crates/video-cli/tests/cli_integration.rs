use std::fs;
use std::path::Path;
use std::process::Command;
use tempfile::tempdir;

fn cli_bin() -> &'static str {
    env!("CARGO_BIN_EXE_video-cli")
}

// Minimal valid 1x1 RGBA PNG (zero external image crate dependency needed for CLI tests)
const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x04, 0x00, 0x00, 0x00, 0xb5, 0x1c, 0x0c,
    0x02, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xff, 0x1f, 0x00,
    0x03, 0x03, 0x02, 0x00, 0xee, 0x9a, 0xf1, 0xbf, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
];

fn write_test_png(path: &Path) {
    fs::write(path, TINY_PNG).expect("failed to write test png");
}

#[test]
fn cli_end_to_end_index_ingest_lint_autofix_fcpxml_and_fetch_audio_guard() {
    let tmp = tempdir().unwrap();
    let media_dir = tmp.path().join("media");
    let proj_dir = tmp.path().join("demo.vproj");
    fs::create_dir_all(&media_dir).unwrap();

    write_test_png(&media_dir.join("01_opening.png"));
    fs::write(media_dir.join("metrics.csv"), "city,score\nTokyo,95\nKyoto,92\n").unwrap();

    // 1. `index` subcommand builds .vproj and prints valid Project JSON
    let index_out = Command::new(cli_bin())
        .args(["index", "--dir"])
        .arg(&media_dir)
        .arg("--out")
        .arg(&proj_dir)
        .args(["--name", "CLI Integration"])
        .output()
        .expect("failed to run video-cli index");
    assert!(
        index_out.status.success(),
        "video-cli index failed: {}",
        String::from_utf8_lossy(&index_out.stderr)
    );
    let proj_json: serde_json::Value =
        serde_json::from_slice(&index_out.stdout).expect("index stdout must be JSON");
    assert_eq!(proj_json["name"], "CLI Integration");
    assert_eq!(proj_json["assets"].as_array().unwrap().len(), 2);
    assert!(proj_dir.join("project.json").exists());

    // 2. `ingest-media` appends a new photo with unique ID and returns updated project
    let extra_png = tmp.path().join("extra_shot.png");
    write_test_png(&extra_png);
    let ingest_out = Command::new(cli_bin())
        .args(["ingest-media", "--file"])
        .arg(&extra_png)
        .arg("--project")
        .arg(&proj_dir)
        .args(["--filename", "second_scene.png", "--kind", "photo"])
        .output()
        .expect("failed to run video-cli ingest-media");
    assert!(
        ingest_out.status.success(),
        "video-cli ingest-media failed: {}",
        String::from_utf8_lossy(&ingest_out.stderr)
    );
    let ingest_json: serde_json::Value =
        serde_json::from_slice(&ingest_out.stdout).expect("ingest stdout must be JSON");
    assert_eq!(ingest_json["ok"], true);
    let second_asset_id = ingest_json["asset"]["id"]
        .as_str()
        .expect("ingested asset id")
        .to_string();
    assert_eq!(second_asset_id, "p02");
    assert_eq!(ingest_json["asset"]["filename"], "second_scene.png");

    // 3. `lint` on empty timeline reports EMPTY_TIMELINE (passed: false)
    let lint_empty = Command::new(cli_bin())
        .args(["lint", "--project"])
        .arg(&proj_dir)
        .output()
        .expect("failed to run video-cli lint");
    assert!(lint_empty.status.success());
    let empty_report: serde_json::Value = serde_json::from_slice(&lint_empty.stdout).unwrap();
    assert_eq!(empty_report["passed"], false);
    assert!(empty_report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["code"] == "EMPTY_TIMELINE"));

    // Populate active branch with a deliberate gap between p01 and p02, then run `lint --autofix`
    let mut loaded = video_core::load_project(&proj_dir).unwrap();
    let tl = loaded.active_timeline_mut().unwrap();
    tl.video_clips.push(video_core::schema::VideoClip {
        id: "c1".into(),
        asset_id: "p01".into(),
        track: 1,
        timeline_start: 0.0,
        duration: 2.0,
        ..Default::default()
    });
    tl.video_clips.push(video_core::schema::VideoClip {
        id: "c2".into(),
        asset_id: second_asset_id,
        track: 1,
        timeline_start: 2.8, // 0.8s gap
        duration: 2.0,
        ..Default::default()
    });
    video_core::save_project(&loaded).unwrap();

    let lint_fix = Command::new(cli_bin())
        .args(["lint", "--project"])
        .arg(&proj_dir)
        .arg("--autofix")
        .output()
        .expect("failed to run video-cli lint --autofix");
    assert!(
        lint_fix.status.success(),
        "video-cli lint --autofix failed: {}",
        String::from_utf8_lossy(&lint_fix.stderr)
    );
    let fixed_report: serde_json::Value = serde_json::from_slice(&lint_fix.stdout).unwrap();
    assert_eq!(fixed_report["passed"], true);
    assert!(!fixed_report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["code"] == "TIMELINE_GAP"));

    // Verify autofix persisted closed gap back to project.json
    let reloaded = video_core::load_project(&proj_dir).unwrap();
    let c2 = reloaded
        .active_timeline()
        .unwrap()
        .video_clips
        .iter()
        .find(|c| c.id == "c2")
        .unwrap();
    assert!((c2.timeline_start - 2.0).abs() < 1e-6);

    // 4. `export-fcpxml` writes valid XML referencing the timeline
    let fcpxml_path = tmp.path().join("export.fcpxml");
    let export_out = Command::new(cli_bin())
        .args(["export-fcpxml", "--project"])
        .arg(&proj_dir)
        .arg("--out")
        .arg(&fcpxml_path)
        .output()
        .expect("failed to run video-cli export-fcpxml");
    assert!(
        export_out.status.success(),
        "video-cli export-fcpxml failed: {}",
        String::from_utf8_lossy(&export_out.stderr)
    );
    let xml = fs::read_to_string(&fcpxml_path).unwrap();
    assert!(xml.contains("<fcpxml"));
    assert!(xml.contains("01_opening.png"));

    // 5. `fetch-audio` rejects CLI flag injection & bad schemes with non-zero exit code
    for bad_url in ["--exec=id", "file:///etc/passwd", "https:///no-host"] {
        let bad_fetch = Command::new(cli_bin())
            .args(["fetch-audio", "--url", bad_url, "--project"])
            .arg(&proj_dir)
            .output()
            .expect("failed to run video-cli fetch-audio");
        assert!(
            !bad_fetch.status.success(),
            "fetch-audio must fail for malicious/invalid URL {bad_url:?}"
        );
    }
}

fn write_test_wav(path: &Path, duration_sec: f64) {
    let sample_rate = 16_000u32;
    let num_samples = (sample_rate as f64 * duration_sec) as usize;
    let data_bytes = (num_samples * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVEfmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    buf.extend_from_slice(&2u16.to_le_bytes());
    buf.extend_from_slice(&16u16.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..num_samples {
        let t = i as f32 / sample_rate as f32;
        let s = (2.0 * std::f32::consts::PI * 330.0 * t).sin() * 0.4;
        let pcm = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        buf.extend_from_slice(&pcm.to_le_bytes());
    }
    fs::write(path, buf).expect("failed to write test wav");
}

#[test]
fn cli_covers_index_filters_add_audio_contact_sheet_and_bare_relative_render() {
    let tmp = tempdir().unwrap();
    let media_dir = tmp.path().join("media");
    let proj_dir = tmp.path().join("filtered.vproj");
    let out_cwd = tmp.path().join("out_cwd");
    fs::create_dir_all(&media_dir).unwrap();
    fs::create_dir_all(&out_cwd).unwrap();

    write_test_png(&media_dir.join("a_01.png"));
    write_test_png(&media_dir.join("b_02.png"));
    write_test_png(&media_dir.join("c_03.png"));

    // 1. `index --min-name --max-files` filters deterministically
    let idx = Command::new(cli_bin())
        .args(["index", "--dir"])
        .arg(&media_dir)
        .arg("--out")
        .arg(&proj_dir)
        .args(["--min-name", "b_02.png", "--max-files", "1"])
        .output()
        .expect("failed to run video-cli index with filters");
    assert!(
        idx.status.success(),
        "index failed: {}",
        String::from_utf8_lossy(&idx.stderr)
    );
    let idx_json: serde_json::Value = serde_json::from_slice(&idx.stdout).unwrap();
    let assets = idx_json["assets"].as_array().unwrap();
    assert_eq!(assets.len(), 1);
    assert_eq!(assets[0]["filename"], "b_02.png");
    let photo_id = assets[0]["id"].as_str().unwrap().to_string();

    // 2. `add-audio` attaches a local WAV and indexes audio signals
    let wav_path = tmp.path().join("cue.wav");
    write_test_wav(&wav_path, 1.5);
    let add_audio = Command::new(cli_bin())
        .args(["add-audio", "--file"])
        .arg(&wav_path)
        .arg("--project")
        .arg(&proj_dir)
        .output()
        .expect("failed to run video-cli add-audio");
    assert!(
        add_audio.status.success(),
        "add-audio failed: {}",
        String::from_utf8_lossy(&add_audio.stderr)
    );
    let audio_json: serde_json::Value = serde_json::from_slice(&add_audio.stdout).unwrap();
    assert_eq!(audio_json["kind"], "audio");
    assert!(audio_json["duration_sec"].as_f64().unwrap_or(0.0) > 1.0);

    // 3. `contact-sheet` with bare relative `--out sheet.jpg` succeeds without ENOENT
    let cs_out = Command::new(cli_bin())
        .current_dir(&out_cwd)
        .args(["contact-sheet", "--project"])
        .arg(&proj_dir)
        .args(["--asset-id", &photo_id, "--out", "sheet.jpg"])
        .output()
        .expect("failed to run video-cli contact-sheet");
    assert!(
        cs_out.status.success(),
        "contact-sheet failed: {}",
        String::from_utf8_lossy(&cs_out.stderr)
    );
    assert!(out_cwd.join("sheet.jpg").exists());

    // 4. `render` on an empty timeline exits non-zero
    let render_empty = Command::new(cli_bin())
        .current_dir(&out_cwd)
        .args(["render", "--project"])
        .arg(&proj_dir)
        .args(["--out", "empty.mp4", "--no-loudnorm"])
        .output()
        .expect("failed to run video-cli render on empty timeline");
    assert!(!render_empty.status.success());

    // 5. Populate a short 1s clip and render to bare relative `out.mp4` with out-of-range `--crf 99`
    let mut proj = video_core::load_project(&proj_dir).unwrap();
    let tl = proj.active_timeline_mut().unwrap();
    tl.width = 320;
    tl.height = 180;
    tl.fps = 24;
    tl.video_clips.push(video_core::schema::VideoClip {
        id: "c1".into(),
        asset_id: photo_id,
        track: 1,
        timeline_start: 0.0,
        duration: 1.0,
        ..Default::default()
    });
    video_core::save_project(&proj).unwrap();

    let render_ok = Command::new(cli_bin())
        .current_dir(&out_cwd)
        .args(["render", "--project"])
        .arg(&proj_dir)
        .args(["--out", "out.mp4", "--crf", "99", "--no-loudnorm"])
        .output()
        .expect("failed to run video-cli render");
    assert!(
        render_ok.status.success(),
        "render failed: {}",
        String::from_utf8_lossy(&render_ok.stderr)
    );
    let rendered_mp4 = out_cwd.join("out.mp4");
    assert!(rendered_mp4.exists());
    assert!(fs::metadata(&rendered_mp4).unwrap().len() > 1000);
}

#[test]
fn cli_analyze_reference_generates_fingerprint_and_bare_relative_sheet() {
    let tmp = tempdir().unwrap();
    let ref_mp4 = tmp.path().join("sample_ref.mp4");
    let out_cwd = tmp.path().join("ref_cwd");
    fs::create_dir_all(&out_cwd).unwrap();

    // Generate a 6s multi-color synthetic MP4 (2s red -> 2s dark blue -> 2s green) with audio
    let gen = Command::new("ffmpeg")
        .args([
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=0xe82020:s=320x180:r=24:d=2.0",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x101c58:s=320x180:r=24:d=2.0",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x18c434:s=320x180:r=24:d=2.0",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=330:sample_rate=44100:duration=6.0",
            "-filter_complex",
            "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
            "-map",
            "[v]",
            "-map",
            "3:a",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "96k",
        ])
        .arg(&ref_mp4)
        .status()
        .expect("ffmpeg must be installed");
    assert!(gen.success(), "failed to generate multi-color reference mp4");

    // Run `video-cli analyze-reference` with bare relative `--out-sheet ref_sheet.jpg`
    let out = Command::new(cli_bin())
        .current_dir(&out_cwd)
        .args(["analyze-reference", "--file"])
        .arg(&ref_mp4)
        .args(["--out-sheet", "ref_sheet.jpg", "--max-frames", "6"])
        .output()
        .expect("failed to run video-cli analyze-reference");
    assert!(
        out.status.success(),
        "video-cli analyze-reference failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    let fp: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("analyze-reference stdout must be valid JSON");
    assert_eq!(fp["filename"], "sample_ref.mp4");
    assert_eq!(fp["width"], 320);
    assert_eq!(fp["height"], 180);
    assert_eq!(fp["aspect_ratio"], "16:9");
    assert_eq!(fp["shot_count"], 3);
    assert_eq!(fp["cut_timestamps"].as_array().unwrap().len(), 2);
    assert_eq!(fp["opening_5s_cuts"], 2);
    assert_eq!(fp["has_audio"], true);
    assert_eq!(fp["sampled_timestamps"].as_array().unwrap().len(), 6);
    assert!(fp["dominant_palette"].as_array().unwrap().len() >= 3);
    assert_eq!(fp["contact_sheet_path"], "ref_sheet.jpg");

    let sheet = out_cwd.join("ref_sheet.jpg");
    assert!(sheet.exists(), "bare relative ref_sheet.jpg must be created in cwd");
    assert!(fs::metadata(&sheet).unwrap().len() > 2000);
}

