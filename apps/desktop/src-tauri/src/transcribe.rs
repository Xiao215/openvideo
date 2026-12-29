use regex::Regex;
use reqwest::multipart::{Form, Part};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use video_core::schema::{MediaAsset, Project, TimeRange, TranscriptWord};
use video_core::{load_project, save_project};

use crate::resource_scout::with_project_lock;
use crate::tts::align_words_to_windows;
use crate::{
    is_blocked_sensitive_path, resolve_real_path_safe,
    run_command_obj_with_timeout as run_command_with_timeout, validate_safe_project_dir,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeAssetParams {
    pub project_dir: String,
    pub asset_id: String,
    pub script_text: Option<String>,
    pub openai_base_url: Option<String>,
    pub openai_api_key: Option<String>,
    #[allow(dead_code)]
    pub gemini_api_key: Option<String>,
    #[allow(dead_code)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeAssetResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needs_script: Option<bool>,
    pub engine: String,
    pub text: String,
    pub words: Vec<TranscriptWord>,
    pub asset: MediaAsset,
    pub project: Project,
}

fn detect_speech_windows(media_path: &Path, duration_sec: f64) -> Vec<TimeRange> {
    let mut ff = Command::new("ffmpeg");
    ff.args([
        "-i",
        &media_path.to_string_lossy(),
        "-af",
        "silencedetect=noise=-34dB:d=0.22",
        "-f",
        "null",
        "-",
    ]);
    let Ok(out) = run_command_with_timeout(ff, Duration::from_secs(30), 4 * 1024 * 1024) else {
        return vec![TimeRange {
            start: 0.0,
            end: duration_sec.max(0.5),
        }];
    };
    let stderr = String::from_utf8_lossy(&out.stderr);
    let re_start = Regex::new(r"silence_start:\s*([0-9.]+)").unwrap();
    let re_end = Regex::new(r"silence_end:\s*([0-9.]+)").unwrap();

    let mut silences: Vec<(f64, f64)> = Vec::new();
    let mut cur_start: Option<f64> = None;
    for line in stderr.lines() {
        if let Some(c) = re_start.captures(line) {
            cur_start = c[1].parse::<f64>().ok();
        }
        if let Some(c) = re_end.captures(line) {
            if let (Some(st), Ok(en)) = (cur_start, c[1].parse::<f64>()) {
                silences.push((st, en));
                cur_start = None;
            }
        }
    }
    if let Some(st) = cur_start {
        silences.push((st, duration_sec));
    }

    let mut wins = Vec::new();
    let mut cursor = 0.0;
    for (st, en) in silences {
        if st > cursor + 0.08 {
            wins.push(TimeRange {
                start: (cursor * 100.0).round() / 100.0,
                end: (st * 100.0).round() / 100.0,
            });
        }
        cursor = cursor.max(en);
    }
    if duration_sec > cursor + 0.08 {
        wins.push(TimeRange {
            start: (cursor * 100.0).round() / 100.0,
            end: (duration_sec * 100.0).round() / 100.0,
        });
    }
    if wins.is_empty() {
        vec![TimeRange {
            start: 0.0,
            end: duration_sec.max(0.5),
        }]
    } else {
        wins
    }
}

fn build_whisper_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Missing OpenAI base URL".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("Invalid base URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Base URL must use http or https".to_string());
    }
    if trimmed.ends_with("/audio/transcriptions") {
        Ok(trimmed.to_string())
    } else if trimmed.ends_with("/v1") {
        Ok(format!("{trimmed}/audio/transcriptions"))
    } else {
        Ok(format!("{trimmed}/v1/audio/transcriptions"))
    }
}

async fn transcribe_via_whisper(
    mp3_path: &Path,
    base_url: &str,
    api_key: &str,
) -> Result<(String, Vec<TranscriptWord>), String> {
    let url = build_whisper_url(base_url)?;
    let bytes = fs::read(mp3_path).map_err(|e| format!("Read extracted audio failed: {e}"))?;
    let part = Part::bytes(bytes)
        .file_name("audio.mp3")
        .mime_str("audio/mpeg")
        .map_err(|e| format!("MIME error: {e}"))?;
    let form = Form::new()
        .part("file", part)
        .text("model", "whisper-1")
        .text("response_format", "verbose_json")
        .text("timestamp_granularities[]", "word");

    let client = reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let mut req = client.post(&url).multipart(form);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Whisper request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Whisper HTTP {}", resp.status().as_u16()));
    }
    let data: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Whisper JSON parse error: {e}"))?;
    let text = data
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let mut words = Vec::new();
    if let Some(arr) = data.get("words").and_then(|v| v.as_array()) {
        for w in arr {
            let word = w
                .get("word")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let start = w.get("start").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let end = w.get("end").and_then(|v| v.as_f64()).unwrap_or(start + 0.1);
            if !word.is_empty() {
                words.push(TranscriptWord {
                    word,
                    start: (start * 100.0).round() / 100.0,
                    end: (end * 100.0).round() / 100.0,
                    filler: false,
                });
            }
        }
    }
    Ok((text, words))
}

pub async fn transcribe_asset_impl(
    params: TranscribeAssetParams,
) -> Result<TranscribeAssetResponse, String> {
    let pdir = validate_safe_project_dir(&params.project_dir, true)?;
    let proj = load_project(&pdir).map_err(|e| e.to_string())?;
    let asset = proj
        .assets
        .iter()
        .find(|a| a.id == params.asset_id)
        .cloned()
        .ok_or_else(|| format!("Asset {} not found", params.asset_id))?;

    let candidate_path = if !asset.path.is_empty() && Path::new(&asset.path).exists() {
        PathBuf::from(&asset.path)
    } else if !asset.proxy_path.is_empty() && Path::new(&asset.proxy_path).exists() {
        PathBuf::from(&asset.proxy_path)
    } else {
        return Err("Asset audio source not found on disk".to_string());
    };
    let media_path = resolve_real_path_safe(&candidate_path);
    if is_blocked_sensitive_path(&candidate_path) || is_blocked_sensitive_path(&media_path) {
        return Err("Forbidden audio source path".to_string());
    }

    let duration_sec = if asset.duration_sec > 0.1 {
        asset.duration_sec
    } else {
        5.0
    };
    let existing_segs = asset.signals.speech_segments.clone();

    let mp_c = media_path.clone();
    let speech_windows = tokio::task::spawn_blocking(move || {
        if !existing_segs.is_empty() {
            existing_segs
        } else {
            detect_speech_windows(&mp_c, duration_sec)
        }
    })
    .await
    .unwrap_or_else(|_| {
        vec![TimeRange {
            start: 0.0,
            end: duration_sec,
        }]
    });

    let mut engine = "speech_windows_only".to_string();
    let mut text = String::new();
    let mut words: Vec<TranscriptWord> = Vec::new();
    let mut needs_script = None;

    if let Some(script) = params
        .script_text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        engine = "script_align".to_string();
        text = script.to_string();
        words = align_words_to_windows(script, &speech_windows, duration_sec);
    } else if let Some(base_url) = params
        .openai_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let tmp_mp3 = std::env::temp_dir().join(format!(
            "openvideo-asr-{}.mp3",
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        ));
        let mp_extract = media_path.clone();
        let tmp_c = tmp_mp3.clone();
        let extracted = tokio::task::spawn_blocking(move || {
            let mut ff = Command::new("ffmpeg");
            ff.args([
                "-y",
                "-loglevel",
                "error",
                "-i",
                &mp_extract.to_string_lossy(),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-b:a",
                "64k",
                &tmp_c.to_string_lossy(),
            ]);
            run_command_with_timeout(ff, Duration::from_secs(45), 256 * 1024)
                .map(|o| o.status.success() && tmp_c.exists())
                .unwrap_or(false)
        })
        .await
        .unwrap_or(false);

        if extracted {
            if let Ok((t, mut w)) = transcribe_via_whisper(
                &tmp_mp3,
                base_url,
                params.openai_api_key.as_deref().unwrap_or(""),
            )
            .await
            {
                if !t.is_empty() {
                    if w.is_empty() {
                        w = align_words_to_windows(&t, &speech_windows, duration_sec);
                    }
                    engine = "whisper".to_string();
                    text = t;
                    words = w;
                }
            }
        }
        let _ = fs::remove_file(&tmp_mp3);
    }

    if text.is_empty() {
        needs_script = Some(true);
    }

    let pdir_c = pdir.clone();
    let aid = params.asset_id.clone();
    let text_c = text.clone();
    let words_c = words.clone();
    let segs_c = speech_windows.clone();
    let (updated_asset, updated_project) = tokio::task::spawn_blocking(move || {
        with_project_lock(&pdir_c, || {
            let mut fresh = load_project(&pdir_c).map_err(|e| e.to_string())?;
            if let Some(a) = fresh.assets.iter_mut().find(|a| a.id == aid) {
                if !text_c.is_empty() && !words_c.is_empty() {
                    a.signals.speech_segments = segs_c;
                    a.signals.transcript = Some(text_c);
                    a.signals.transcript_words = words_c;
                    save_project(&fresh).map_err(|e| e.to_string())?;
                } else if !segs_c.is_empty() {
                    a.signals.speech_segments = segs_c;
                    save_project(&fresh).map_err(|e| e.to_string())?;
                }
            }
            let out_asset = fresh
                .assets
                .iter()
                .find(|a| a.id == aid)
                .cloned()
                .unwrap_or(asset);
            Ok((out_asset, fresh))
        })
    })
    .await
    .map_err(|e| format!("Save transcription panicked: {e}"))??;

    Ok(TranscribeAssetResponse {
        ok: true,
        needs_script,
        engine,
        text,
        words,
        asset: updated_asset,
        project: updated_project,
    })
}
