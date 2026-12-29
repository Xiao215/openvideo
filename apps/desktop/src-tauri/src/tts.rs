use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use video_core::schema::{
    AssetSignals, MediaAsset, MediaKind, Orientation, Project, TimeRange, TranscriptWord,
};
use video_core::{load_project, save_project};

use crate::resource_scout::with_project_lock;
use crate::{
    is_blocked_outbound_ip, run_command_obj_with_timeout as run_command_with_timeout,
    validate_safe_project_dir, TimedCmdError,
};

const EDGE_TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_WSS_URL: &str =
    "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const EDGE_VOICES_URL: &str =
    "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_COPYRIGHT: &str = "Copyright (C) Microsoft Corporation. All rights reserved.";
const EDGE_GEC_VERSION: &str = "2-143.0.3650.96";
const EDGE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const EDGE_ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";

static EDGE_CLOCK_OFFSET_MS: AtomicI64 = AtomicI64::new(0);

#[derive(Debug, Clone, Deserialize)]
pub struct TtsSegmentInput {
    pub text: String,
    #[serde(default)]
    pub start_sec: Option<f64>,
    #[serde(default)]
    pub start: Option<f64>,
    #[serde(default)]
    pub voice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceoverCue {
    pub text: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SynthesizeVoiceoverResponse {
    pub ok: bool,
    pub asset: MediaAsset,
    pub project: Project,
    pub total_duration_sec: f64,
    pub cues: Vec<VoiceoverCue>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TtsVoiceOption {
    pub value: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsProbeResponse {
    pub ok: bool,
    pub connected: bool,
    pub provider: String,
    pub provider_label: String,
    pub status_text: String,
    pub models: Vec<String>,
    pub voices: Vec<TtsVoiceOption>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsPreviewResponse {
    pub ok: bool,
    pub mime_type: String,
    pub base64: String,
    pub duration_sec: f64,
    pub engine: String,
    pub engine_label: String,
    pub voice_used: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizeVoiceoverParams {
    pub project_dir: String,
    pub segments: Vec<TtsSegmentInput>,
    pub provider: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub model: Option<String>,
    pub voice: Option<String>,
    pub style: Option<String>,
    pub speed: Option<f64>,
    pub openai_base_url: Option<String>,
    pub openai_api_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewVoiceoverParams {
    pub text: Option<String>,
    pub provider: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub model: Option<String>,
    pub voice: Option<String>,
    pub style: Option<String>,
    pub speed: Option<f64>,
    pub openai_base_url: Option<String>,
    pub openai_api_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeVoiceoverParams {
    pub provider: String,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
}

fn has_cjk(text: &str) -> bool {
    text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn normalize_tts_provider(provider: Option<&str>, _voice: Option<&str>) -> String {
    let raw = provider.unwrap_or("").trim().to_lowercase();
    match raw.as_str() {
        "gemini" => "gemini".to_string(),
        "openai" | "openai_compat" => "openai_compat".to_string(),
        "elevenlabs" => "elevenlabs".to_string(),
        "fish_audio" | "fish" => "fish_audio".to_string(),
        "edge" => "edge".to_string(),
        "macos" | "local" | "system" => "macos".to_string(),
        _ => "edge".to_string(),
    }
}

fn format_engine_label(provider: &str) -> &'static str {
    match provider {
        "gemini" => "Gemini Native TTS",
        "openai_compat" => "OpenAI-Compatible TTS",
        "elevenlabs" => "ElevenLabs",
        "fish_audio" => "Fish Audio",
        "edge" => "Microsoft Edge Neural",
        "macos" => "Local OS Voice",
        _ => "Voiceover TTS",
    }
}

fn edge_featured_voices() -> Vec<TtsVoiceOption> {
    [
        ("en-US-AvaMultilingualNeural", "Ava (Multilingual)", "EN / ZH · Female"),
        ("en-US-AndrewMultilingualNeural", "Andrew (Multilingual)", "EN / ZH · Male"),
        ("en-US-BrianMultilingualNeural", "Brian (Narrator)", "EN / ZH · Warm"),
        ("en-US-EmmaMultilingualNeural", "Emma (Multilingual)", "EN / ZH · Clear"),
        ("en-GB-SoniaNeural", "Sonia (UK)", "en-GB · Crisp"),
        ("en-GB-RyanNeural", "Ryan (UK)", "en-GB · Narrator"),
        ("zh-CN-XiaoxiaoNeural", "Xiaoxiao (晓晓)", "zh-CN · Female"),
        ("zh-CN-YunxiNeural", "Yunxi (云希)", "zh-CN · Male"),
        ("zh-CN-YunjianNeural", "Yunjian (云健)", "zh-CN · Documentary"),
    ]
    .into_iter()
    .map(|(v, l, m)| TtsVoiceOption {
        value: v.to_string(),
        label: l.to_string(),
        meta: Some(m.to_string()),
    })
    .collect()
}

fn gemini_voices() -> Vec<TtsVoiceOption> {
    [
        ("Kore", "Kore", "Firm · Clear"),
        ("Puck", "Puck", "Upbeat · Conversational"),
        ("Charon", "Charon", "Informative · Documentary"),
        ("Zephyr", "Zephyr", "Bright · Warm"),
        ("Fenrir", "Fenrir", "Excitable · Energetic"),
        ("Aoede", "Aoede", "Breezy · Natural"),
        ("Leda", "Leda", "Youthful · Crisp"),
        ("Orus", "Orus", "Firm · Authoritative"),
        ("Sulafat", "Sulafat", "Warm · Storytelling"),
        ("Achernar", "Achernar", "Soft · Calm"),
    ]
    .into_iter()
    .map(|(v, l, m)| TtsVoiceOption {
        value: v.to_string(),
        label: l.to_string(),
        meta: Some(m.to_string()),
    })
    .collect()
}

fn openai_voices() -> Vec<TtsVoiceOption> {
    [
        ("nova", "Nova", "Warm · Natural"),
        ("alloy", "Alloy", "Neutral · Balanced"),
        ("onyx", "Onyx", "Deep · Narrator"),
        ("echo", "Echo", "Clear · Male"),
        ("fable", "Fable", "Expressive · Story"),
        ("shimmer", "Shimmer", "Bright · Crisp"),
        ("ash", "Ash", "Conversational"),
        ("coral", "Coral", "Friendly · Warm"),
        ("sage", "Sage", "Calm · Measured"),
    ]
    .into_iter()
    .map(|(v, l, m)| TtsVoiceOption {
        value: v.to_string(),
        label: l.to_string(),
        meta: Some(m.to_string()),
    })
    .collect()
}

fn pick_edge_voice(text: &str, voice: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$").unwrap());
    let v = voice.trim();
    if re.is_match(v) {
        return v.to_string();
    }
    if has_cjk(text) {
        "zh-CN-XiaoxiaoNeural".to_string()
    } else {
        "en-US-AvaMultilingualNeural".to_string()
    }
}

#[cfg(target_os = "macos")]
fn pick_mac_voice(text: &str, voice: &str) -> String {
    let v = voice.trim();
    if !v.is_empty() && v != "auto" && !v.ends_with("Neural") {
        return v.to_string();
    }
    if has_cjk(text) {
        "Tingting".to_string()
    } else {
        "Samantha".to_string()
    }
}

fn speed_to_edge_rate(speed: f64) -> String {
    let clamped = speed.clamp(0.5, 2.0);
    let pct = ((clamped - 1.0) * 100.0).round() as i64;
    if pct >= 0 {
        format!("+{pct}%")
    } else {
        format!("{pct}%")
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

// ── Microsoft Edge Sec-MS-GEC v2 Token Generator ────────────────────────────

fn swap_halves(value: u32) -> u32 {
    value.rotate_left(16)
}

fn swap_term(word: u32, key: u32, swapped_word: u32, swapped_sum: u32, swapped_product: u32) -> u32 {
    let sum = word
        .wrapping_mul(key)
        .wrapping_add(swap_halves(word).wrapping_mul(swapped_word));
    let product = swap_halves(sum).wrapping_mul(swapped_sum);
    swap_halves(product)
        .wrapping_mul(swapped_product)
        .wrapping_add(product)
}

fn swap_and_multiply(mut value: u32, multipliers: [u32; 4]) -> u32 {
    for m in multipliers {
        value = swap_halves(value).wrapping_mul(m);
    }
    value
}

fn cs64(message: &[u8], digest: &[u8]) -> [u8; 8] {
    let first_key = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let second_key = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;

    let padded_len = message.len().div_ceil(8) * 8;
    let mut padded = vec![0u8; padded_len];
    padded[..message.len()].copy_from_slice(message);

    let mut swap_sum = 0u32;
    let mut last_swap = 0u32;
    let mut mix = 0u32;
    let mut mix_sum = 0u32;

    const MIX_FIRST: [u32; 4] = [0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83];
    const MIX_SECOND: [u32; 4] = [0xA27416F5, 0xD38396FF, 0x7C932B89, 0xBFA49F69];

    for chunk in padded.as_chunks::<8>().0 {
        let first_word = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        let second_word = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
        let first_swap = swap_term(first_word, first_key, 0xEF0569FB, 0x76F50F34, 0xC3EFEA97);
        last_swap = swap_term(second_word, second_key, 0xC31713DB, 0x1881CE3C, 0x35BD1EC9);
        swap_sum = swap_sum.wrapping_add(first_swap).wrapping_add(last_swap);
        mix = swap_and_multiply(mix.wrapping_add(first_word).wrapping_mul(first_key), MIX_FIRST);
        mix_sum = mix_sum.wrapping_add(mix);
        mix = swap_and_multiply(
            mix.wrapping_add(second_word).wrapping_mul(second_key),
            MIX_SECOND,
        );
        mix_sum = mix_sum.wrapping_add(mix);
    }

    let mut checksum = [0u8; 8];
    checksum[0..4].copy_from_slice(&(last_swap ^ mix).to_le_bytes());
    checksum[4..8].copy_from_slice(&(swap_sum ^ mix_sum).to_le_bytes());
    checksum
}

fn to_upper_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02X}");
    }
    s
}

pub fn hash_sec_ms_gec_v2(ticks_and_token: &str) -> String {
    let msg = format!("{EDGE_COPYRIGHT}{ticks_and_token}");
    let digest = Sha256::digest(msg.as_bytes());
    let checksum = cs64(msg.as_bytes(), &digest);
    format!("{}-{}", to_upper_hex(&checksum), to_upper_hex(&digest))
}

fn generate_sec_ms_gec_now() -> String {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
        + EDGE_CLOCK_OFFSET_MS.load(Ordering::Relaxed);
    let secs = (now_ms / 1000) + 11_644_473_600;
    let rounded = secs - (secs % 300);
    let windows_ticks = rounded * 10_000_000;
    hash_sec_ms_gec_v2(&format!("{windows_ticks}{EDGE_TRUSTED_CLIENT_TOKEN}"))
}

async fn synth_edge_ws_once(
    text: &str,
    voice: &str,
    rate: &str,
) -> Result<Vec<u8>, (String, Option<String>)> {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let conn_id = uuid::Uuid::new_v4().to_string();
    let sec_ms_gec = generate_sec_ms_gec_now();
    let url = format!(
        "{EDGE_WSS_URL}?TrustedClientToken={EDGE_TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC={sec_ms_gec}&Sec-MS-GEC-Version={EDGE_GEC_VERSION}&ConnectionId={conn_id}"
    );

    let mut req = url
        .into_client_request()
        .map_err(|e| (format!("Invalid Edge WS request: {e}"), None))?;
    req.headers_mut()
        .insert("User-Agent", HeaderValue::from_static(EDGE_USER_AGENT));
    req.headers_mut()
        .insert("Origin", HeaderValue::from_static(EDGE_ORIGIN));

    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(12),
        tokio_tungstenite::connect_async(req),
    )
    .await
    .map_err(|_| ("Edge TTS connection timed out".to_string(), None))?
    .map_err(|e| {
        let server_date = match &e {
            tokio_tungstenite::tungstenite::Error::Http(resp) if resp.status().as_u16() == 403 => {
                resp.headers()
                    .get("date")
                    .and_then(|v| v.to_str().ok())
                    .map(String::from)
            }
            _ => None,
        };
        (format!("Edge TTS WebSocket connect failed: {e}"), server_date)
    })?;

    let config_msg = concat!(
        "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n",
        r#"{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-96kbitrate-mono-mp3"}}}}"#
    );
    ws.send(Message::Text(config_msg.into()))
        .await
        .map_err(|e| (format!("Edge TTS send config failed: {e}"), None))?;

    let locale = voice
        .split('-')
        .take(2)
        .collect::<Vec<_>>()
        .join("-");
    let locale = if locale.is_empty() {
        "en-US".to_string()
    } else {
        locale
    };
    let req_id = uuid::Uuid::new_v4().simple().to_string();
    let escaped = xml_escape(text);
    let ssml = format!(
        "<speak version=\"1.0\" xmlns=\"http://www.w3.org/2001/10/synthesis\" xmlns:mstts=\"https://www.w3.org/2001/mstts\" xml:lang=\"{locale}\"><voice name=\"{voice}\"><prosody pitch=\"+0Hz\" rate=\"{rate}\" volume=\"+0%\">{escaped}</prosody></voice></speak>"
    );
    let ssml_msg = format!(
        "X-RequestId:{req_id}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n{ssml}"
    );
    ws.send(Message::Text(ssml_msg.into()))
        .await
        .map_err(|e| (format!("Edge TTS send SSML failed: {e}"), None))?;

    let mut audio_bytes = Vec::new();
    let audio_delim = b"Path:audio\r\n";
    let deadline = tokio::time::Instant::now() + Duration::from_secs(25);

    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(("Edge TTS synthesis timed out".to_string(), None));
        }
        let next = tokio::time::timeout(remaining, ws.next())
            .await
            .map_err(|_| ("Edge TTS synthesis timed out".to_string(), None))?;
        match next {
            Some(Ok(Message::Text(txt))) => {
                if txt.contains("Path:turn.end") {
                    break;
                }
            }
            Some(Ok(Message::Binary(bin))) => {
                if let Some(pos) = bin
                    .windows(audio_delim.len())
                    .position(|w| w == audio_delim)
                {
                    let start = pos + audio_delim.len();
                    if start < bin.len() {
                        audio_bytes.extend_from_slice(&bin[start..]);
                    }
                }
            }
            Some(Ok(Message::Close(_))) | None => break,
            Some(Ok(_)) => {}
            Some(Err(e)) => {
                return Err((format!("Edge TTS stream error: {e}"), None));
            }
        }
    }
    let _ = ws.close(None).await;
    if audio_bytes.len() < 128 {
        return Err(("Edge TTS returned empty audio".to_string(), None));
    }
    Ok(audio_bytes)
}

fn parse_http_date_unix_ms(date_str: &str) -> Option<i64> {
    // Minimal RFC 7231 HTTP-date parser: "Tue, 29 Dec 2026 19:30:00 GMT"
    let parts: Vec<&str> = date_str.split_whitespace().collect();
    if parts.len() < 5 {
        return None;
    }
    let day: i64 = parts[1].parse().ok()?;
    let month: i64 = match parts[2].to_ascii_lowercase().as_str() {
        "jan" => 1,
        "feb" => 2,
        "mar" => 3,
        "apr" => 4,
        "may" => 5,
        "jun" => 6,
        "jul" => 7,
        "aug" => 8,
        "sep" => 9,
        "oct" => 10,
        "nov" => 11,
        "dec" => 12,
        _ => return None,
    };
    let year: i64 = parts[3].parse().ok()?;
    let time_parts: Vec<&str> = parts[4].split(':').collect();
    if time_parts.len() != 3 {
        return None;
    }
    let h: i64 = time_parts[0].parse().ok()?;
    let m: i64 = time_parts[1].parse().ok()?;
    let s: i64 = time_parts[2].parse().ok()?;
    // Civil date to Unix days (Howard Hinnant algorithm)
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let secs = days * 86400 + h * 3600 + m * 60 + s;
    Some(secs * 1000)
}

async fn synth_edge_neural(
    text: &str,
    tmp_dir: &Path,
    prefix: &str,
    voice: &str,
    speed: f64,
) -> Result<(PathBuf, String, bool), String> {
    let edge_voice = pick_edge_voice(text, voice);
    let rate = speed_to_edge_rate(speed);

    let bytes = match synth_edge_ws_once(text, &edge_voice, &rate).await {
        Ok(b) => b,
        Err((_err, Some(server_date))) => {
            if let Some(server_ms) = parse_http_date_unix_ms(&server_date) {
                let now_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                EDGE_CLOCK_OFFSET_MS.store(server_ms - now_ms, Ordering::Relaxed);
                synth_edge_ws_once(text, &edge_voice, &rate)
                    .await
                    .map_err(|(e, _)| e)?
            } else {
                return Err("Edge TTS rejected handshake (HTTP 403)".to_string());
            }
        }
        Err((err, None)) => return Err(err),
    };

    let out_path = tmp_dir.join(format!("{prefix}_edge.mp3"));
    fs::write(&out_path, &bytes).map_err(|e| format!("Write Edge TTS audio failed: {e}"))?;
    Ok((out_path, edge_voice, false))
}

// ── Cloud & Local OS TTS Providers ───────────────────────────────────────────

fn validate_tts_endpoint_url(raw: &str, allow_loopback: bool) -> Result<url::Url, String> {
    let parsed = url::Url::parse(raw.trim()).map_err(|e| format!("Invalid TTS URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("TTS base URL must use http or https".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "TTS URL missing host".to_string())?;
    let is_loopback_name = host.eq_ignore_ascii_case("localhost")
        || host == "127.0.0.1"
        || host == "::1"
        || host == "[::1]";
    if is_loopback_name {
        if allow_loopback {
            return Ok(parsed);
        }
        return Err("Loopback target blocked for cloud TTS provider".to_string());
    }
    if let Ok(ip) = host.trim_matches(|c| c == '[' || c == ']').parse::<IpAddr>() {
        if ip.is_loopback() && allow_loopback {
            return Ok(parsed);
        }
        if is_blocked_outbound_ip(ip) {
            return Err(format!("Blocked private outbound IP {ip}"));
        }
    }
    Ok(parsed)
}

fn build_tts_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn pcm16_to_wav(pcm: &[u8], sample_rate: u32, channels: u16) -> Vec<u8> {
    let data_size = pcm.len() as u32;
    let byte_rate = sample_rate * (channels as u32) * 2;
    let block_align = channels * 2;
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_size).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_size.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

#[allow(clippy::too_many_arguments)]
async fn synth_openai_compat(
    text: &str,
    tmp_dir: &Path,
    prefix: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    speed: f64,
    style: &str,
) -> Result<(PathBuf, String, bool), String> {
    let base_raw = if base_url.trim().is_empty() {
        "https://api.openai.com/v1"
    } else {
        base_url.trim().trim_end_matches('/')
    };
    let parsed_base = validate_tts_endpoint_url(base_raw, true)?;
    let key = api_key.trim();
    if parsed_base
        .host_str()
        .is_some_and(|h| h.eq_ignore_ascii_case("api.openai.com"))
        && key.is_empty()
    {
        return Err(
            "API key is required for api.openai.com. Add it in Settings → Voice & Captions."
                .to_string(),
        );
    }
    let endpoint = if base_raw.ends_with("/audio/speech") {
        base_raw.to_string()
    } else if base_raw.ends_with("/v1") {
        format!("{base_raw}/audio/speech")
    } else {
        format!("{base_raw}/v1/audio/speech")
    };
    let model_id = if model.trim().is_empty() {
        "gpt-4o-mini-tts"
    } else {
        model.trim()
    };
    let voice_id = if voice.trim().is_empty() || voice.trim() == "auto" {
        "nova"
    } else {
        voice.trim()
    };
    let mut payload = serde_json::json!({
        "model": model_id,
        "voice": voice_id,
        "input": text,
        "speed": speed.clamp(0.25, 4.0),
        "response_format": "mp3"
    });
    if !style.trim().is_empty() && model_id.to_lowercase().contains("gpt-4o-mini-tts") {
        payload["instructions"] = serde_json::Value::String(style.trim().to_string());
    }
    let client = build_tts_http_client(45)?;
    let mut req = client.post(&endpoint).json(&payload);
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("OpenAI-compat TTS request failed: {e}"))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("OpenAI-compat TTS HTTP {code}: {}", body.chars().take(180).collect::<String>()));
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading TTS audio: {e}"))?;
    if bytes.len() < 128 {
        return Err("OpenAI-compat TTS returned empty audio".to_string());
    }
    let ext = if ct.contains("wav") { "wav" } else { "mp3" };
    let out_path = tmp_dir.join(format!("{prefix}_openai.{ext}"));
    fs::write(&out_path, &bytes).map_err(|e| format!("Write TTS audio failed: {e}"))?;
    Ok((out_path, voice_id.to_string(), false))
}

#[allow(clippy::too_many_arguments)]
async fn synth_gemini(
    text: &str,
    tmp_dir: &Path,
    prefix: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    style: &str,
) -> Result<(PathBuf, String, bool), String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err(
            "API key is required for Gemini Native TTS. Add it in Settings → Voice & Captions."
                .to_string(),
        );
    }
    let base = if base_url.trim().is_empty() {
        "https://generativelanguage.googleapis.com/v1beta"
    } else {
        base_url.trim().trim_end_matches('/')
    };
    let _ = validate_tts_endpoint_url(base, false)?;
    let model_id = model
        .trim()
        .strip_prefix("models/")
        .unwrap_or(model.trim());
    let model_id = if model_id.is_empty() {
        "gemini-2.5-flash-preview-tts"
    } else {
        model_id
    };
    let voice_name = if voice.trim().is_empty() || voice.trim() == "auto" {
        "Kore"
    } else {
        voice.trim()
    };
    let prompt_text = if style.trim().is_empty() {
        text.to_string()
    } else {
        format!(
            "Speak in the following style ({}). Read the exact text below aloud naturally:\n{text}",
            style.trim()
        )
    };
    let url = format!(
        "{base}/models/{}:generateContent",
        utf8_percent_encode(model_id, NON_ALPHANUMERIC)
    );
    let payload = serde_json::json!({
        "contents": [{ "role": "user", "parts": [{ "text": prompt_text }] }],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": voice_name } }
            }
        }
    });
    let client = build_tts_http_client(45)?;
    let resp = client
        .post(&url)
        .header("x-goog-api-key", key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Gemini TTS request failed: {e}"))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gemini TTS HTTP {code}: {}", body.chars().take(180).collect::<String>()));
    }
    let data: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Gemini TTS JSON error: {e}"))?;
    let parts = data
        .pointer("/candidates/0/content/parts")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Gemini TTS returned no audio parts".to_string())?;
    let audio_part = parts
        .iter()
        .find(|p| p.pointer("/inlineData/data").and_then(|v| v.as_str()).is_some())
        .ok_or_else(|| "Gemini TTS returned empty audio".to_string())?;
    let b64 = audio_part
        .pointer("/inlineData/data")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let mime = audio_part
        .pointer("/inlineData/mimeType")
        .and_then(|v| v.as_str())
        .unwrap_or("audio/L16;codec=pcm;rate=24000");
    let raw = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid base64 audio from Gemini: {e}"))?;
    if raw.len() < 64 {
        return Err("Gemini TTS returned empty audio".to_string());
    }
    let lower_mime = mime.to_lowercase();
    if lower_mime.contains("pcm") || lower_mime.contains("l16") {
        let rate: u32 = lower_mime
            .split("rate=")
            .nth(1)
            .and_then(|s| s.split(|c: char| !c.is_ascii_digit()).next())
            .and_then(|s| s.parse().ok())
            .unwrap_or(24000);
        let wav = pcm16_to_wav(&raw, rate, 1);
        let out_path = tmp_dir.join(format!("{prefix}_gemini.wav"));
        fs::write(&out_path, wav).map_err(|e| format!("Write Gemini WAV failed: {e}"))?;
        return Ok((out_path, voice_name.to_string(), true));
    }
    let ext = if lower_mime.contains("wav") { "wav" } else { "mp3" };
    let out_path = tmp_dir.join(format!("{prefix}_gemini.{ext}"));
    fs::write(&out_path, raw).map_err(|e| format!("Write Gemini audio failed: {e}"))?;
    Ok((out_path, voice_name.to_string(), true))
}

#[allow(clippy::too_many_arguments)]
async fn synth_elevenlabs(
    text: &str,
    tmp_dir: &Path,
    prefix: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    speed: f64,
) -> Result<(PathBuf, String, bool), String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("ElevenLabs API key is required.".to_string());
    }
    let base = if base_url.trim().is_empty() {
        "https://api.elevenlabs.io/v1"
    } else {
        base_url.trim().trim_end_matches('/')
    };
    let _ = validate_tts_endpoint_url(base, false)?;
    let voice_id = if voice.trim().is_empty() || voice.trim() == "auto" {
        "JBFqnCBsd6RMkjVDRZzb"
    } else {
        voice.trim()
    };
    let model_id = if model.trim().is_empty() {
        "eleven_multilingual_v2"
    } else {
        model.trim()
    };
    let url = format!(
        "{base}/text-to-speech/{}?output_format=mp3_44100_128",
        utf8_percent_encode(voice_id, NON_ALPHANUMERIC)
    );
    let client = build_tts_http_client(45)?;
    let resp = client
        .post(&url)
        .header("xi-api-key", key)
        .json(&serde_json::json!({
            "text": text,
            "model_id": model_id,
            "voice_settings": {
                "stability": 0.5,
                "similarity_boost": 0.75,
                "speed": speed.clamp(0.7, 1.2)
            }
        }))
        .send()
        .await
        .map_err(|e| format!("ElevenLabs request failed: {e}"))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("ElevenLabs HTTP {code}: {}", body.chars().take(180).collect::<String>()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("ElevenLabs read error: {e}"))?;
    if bytes.len() < 128 {
        return Err("ElevenLabs returned empty audio".to_string());
    }
    let out_path = tmp_dir.join(format!("{prefix}_elevenlabs.mp3"));
    fs::write(&out_path, &bytes).map_err(|e| format!("Write ElevenLabs audio failed: {e}"))?;
    Ok((out_path, voice_id.to_string(), false))
}

#[allow(clippy::too_many_arguments)]
async fn synth_fish_audio(
    text: &str,
    tmp_dir: &Path,
    prefix: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    speed: f64,
) -> Result<(PathBuf, String, bool), String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("Fish Audio API key is required.".to_string());
    }
    let base = if base_url.trim().is_empty() {
        "https://api.fish.audio"
    } else {
        base_url.trim().trim_end_matches('/')
    };
    let _ = validate_tts_endpoint_url(base, false)?;
    let url = if base.ends_with("/v1/tts") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/tts")
    } else {
        format!("{base}/v1/tts")
    };
    let model_id = if model.trim().is_empty() {
        "s3-pro"
    } else {
        model.trim()
    };
    let voice_id = voice.trim();
    let mut body = serde_json::json!({ "text": text, "format": "mp3" });
    if !voice_id.is_empty() && voice_id != "auto" {
        body["reference_id"] = serde_json::Value::String(voice_id.to_string());
    }
    let clamped = speed.clamp(0.5, 2.0);
    if (clamped - 1.0).abs() > 0.01 {
        body["prosody"] = serde_json::json!({ "speed": clamped, "volume": 0 });
    }
    let client = build_tts_http_client(45)?;
    let resp = client
        .post(&url)
        .bearer_auth(key)
        .header("model", model_id)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Fish Audio request failed: {e}"))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let txt = resp.text().await.unwrap_or_default();
        return Err(format!("Fish Audio HTTP {code}: {}", txt.chars().take(180).collect::<String>()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Fish Audio read error: {e}"))?;
    if bytes.len() < 128 {
        return Err("Fish Audio returned empty audio".to_string());
    }
    let out_path = tmp_dir.join(format!("{prefix}_fish.mp3"));
    fs::write(&out_path, &bytes).map_err(|e| format!("Write Fish Audio failed: {e}"))?;
    let used = if voice_id.is_empty() { model_id } else { voice_id };
    Ok((out_path, used.to_string(), false))
}

async fn synth_local_os(
    text: &str,
    tmp_dir: &Path,
    prefix: &str,
    voice: &str,
    speed: f64,
) -> Result<(PathBuf, String, bool), String> {
    let text_owned = text.to_string();
    let voice_owned = voice.to_string();
    let tmp_owned = tmp_dir.to_path_buf();
    let prefix_owned = prefix.to_string();
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let mac_voice = pick_mac_voice(&text_owned, &voice_owned);
            let base_wpm = if has_cjk(&text_owned) { 195.0 } else { 180.0 };
            let rate_wpm = (base_wpm * speed.clamp(0.5, 2.0)).clamp(120.0, 260.0).round() as u32;
            let out_path = tmp_owned.join(format!("{prefix_owned}_local.aiff"));
            let mut cmd = Command::new("say");
            cmd.args([
                "-v",
                &mac_voice,
                "-r",
                &rate_wpm.to_string(),
                "-o",
                &out_path.to_string_lossy(),
                "--",
                &text_owned,
            ]);
            let out = run_command_with_timeout(cmd, Duration::from_secs(30), 256 * 1024)
                .map_err(|e| format!("macOS say failed: {e:?}"))?;
            if !out.status.success() || !out_path.exists() {
                return Err(format!(
                    "macOS say failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            Ok((out_path, mac_voice, false))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (&voice_owned, speed);
            let wav_path = tmp_owned.join(format!("{prefix_owned}_local.wav"));
            let mut cmd = Command::new("espeak-ng");
            cmd.args(["-w", &wav_path.to_string_lossy(), "--", &text_owned]);
            let out = run_command_with_timeout(cmd, Duration::from_secs(30), 256 * 1024)
                .map_err(|e| format!("Local TTS failed (install espeak-ng): {e:?}"))?;
            if !out.status.success() || !wav_path.exists() {
                return Err("Local TTS failed".to_string());
            }
            Ok((wav_path, "espeak-ng".to_string(), false))
        }
    })
    .await
    .map_err(|e| format!("Local TTS panicked: {e}"))?
}

#[allow(clippy::too_many_arguments)]
async fn synthesize_chunk(
    provider: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    style: &str,
    speed: f64,
    text: &str,
    tmp_dir: &Path,
    prefix: &str,
) -> Result<(PathBuf, String, bool), String> {
    match provider {
        "edge" => synth_edge_neural(text, tmp_dir, prefix, voice, speed).await,
        "macos" => synth_local_os(text, tmp_dir, prefix, voice, speed).await,
        "openai_compat" => {
            synth_openai_compat(text, tmp_dir, prefix, base_url, api_key, model, voice, speed, style)
                .await
        }
        "gemini" => {
            synth_gemini(text, tmp_dir, prefix, base_url, api_key, model, voice, style).await
        }
        "elevenlabs" => {
            synth_elevenlabs(text, tmp_dir, prefix, base_url, api_key, model, voice, speed).await
        }
        "fish_audio" => {
            synth_fish_audio(text, tmp_dir, prefix, base_url, api_key, model, voice, speed).await
        }
        other => Err(format!("Unsupported TTS provider: {other}")),
    }
}

// ── Broadcast Audio Normalization, Probing & Word Alignment ──────────────────

fn normalize_to_broadcast_wav(
    src_path: &Path,
    dest_wav: &Path,
    speed: f64,
    needs_atempo: bool,
    trim_edges: bool,
) -> Result<(), String> {
    let mut filters = Vec::new();
    if trim_edges {
        filters.push("silenceremove=start_periods=1:start_silence=0.04:start_threshold=-48dB".to_string());
        filters.push("areverse".to_string());
        filters.push("silenceremove=start_periods=1:start_silence=0.05:start_threshold=-48dB".to_string());
        filters.push("areverse".to_string());
    }
    if needs_atempo && (speed - 1.0).abs() > 0.02 {
        filters.push(format!("atempo={:.3}", speed.clamp(0.5, 2.0)));
    }
    filters.extend([
        "highpass=f=80".to_string(),
        "equalizer=f=210:t=q:w=1.2:g=1.8".to_string(),
        "equalizer=f=3200:t=q:w=1.4:g=1.6".to_string(),
        "acompressor=threshold=-18dB:ratio=2.4:attack=6:release=65".to_string(),
        "alimiter=limit=0.92".to_string(),
    ]);

    let mut ff = Command::new("ffmpeg");
    ff.args([
        "-y",
        "-loglevel",
        "error",
        "-i",
        &src_path.to_string_lossy(),
        "-af",
        &filters.join(","),
        "-ar",
        "48000",
        "-ac",
        "2",
        &dest_wav.to_string_lossy(),
    ]);
    let out = run_command_with_timeout(ff, Duration::from_secs(30), 256 * 1024).map_err(|e| {
        match e {
            TimedCmdError::NotFound => "ffmpeg is not installed".to_string(),
            other => format!("ffmpeg normalize failed: {other:?}"),
        }
    })?;
    if !out.status.success() || !dest_wav.exists() {
        return Err(format!(
            "ffmpeg normalize failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

pub fn probe_duration_sec(file_path: &Path) -> f64 {
    let mut cmd = Command::new("ffprobe");
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=nw=1:nk=1",
        &file_path.to_string_lossy(),
    ]);
    if let Ok(out) = run_command_with_timeout(cmd, Duration::from_secs(10), 64 * 1024) {
        if out.status.success() {
            if let Ok(val) = String::from_utf8_lossy(&out.stdout).trim().parse::<f64>() {
                if val.is_finite() && val > 0.0 {
                    return val;
                }
            }
        }
    }
    1.5
}

pub fn align_words_to_windows(
    text: &str,
    windows: &[TimeRange],
    fallback_dur: f64,
) -> Vec<TranscriptWord> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let tokens: Vec<String> = if has_cjk(trimmed) && !trimmed.chars().any(char::is_whitespace) {
        let mut out = Vec::new();
        let mut buf = String::new();
        for ch in trimmed.chars() {
            buf.push(ch);
            if matches!(
                ch,
                '，' | '。' | '！' | '？' | '、' | '；' | '：' | ',' | '.' | '!' | '?' | ';' | ':'
            ) || buf.chars().count() >= 2
            {
                out.push(std::mem::take(&mut buf));
            }
        }
        if !buf.is_empty() {
            out.push(buf);
        }
        out
    } else {
        trimmed.split_whitespace().map(String::from).collect()
    };
    if tokens.is_empty() {
        return Vec::new();
    }

    let valid: Vec<TimeRange> = windows
        .iter()
        .filter(|w| w.start.is_finite() && w.end.is_finite() && w.end > w.start + 0.04)
        .cloned()
        .collect();
    let wins = if valid.is_empty() {
        vec![TimeRange {
            start: 0.0,
            end: fallback_dur.max(0.5),
        }]
    } else {
        valid
    };

    let total_speech: f64 = wins.iter().map(|w| (w.end - w.start).max(0.05)).sum();
    let weights: Vec<f64> = tokens
        .iter()
        .map(|t| (t.chars().count() as f64).max(1.0))
        .collect();
    let total_weight: f64 = weights.iter().sum::<f64>().max(1.0);

    let map_offset = |off: f64| -> f64 {
        let mut rem = off.clamp(0.0, total_speech);
        for w in &wins {
            let span = (w.end - w.start).max(0.05);
            if rem <= span {
                return w.start + rem;
            }
            rem -= span;
        }
        wins.last().map(|w| w.end).unwrap_or(fallback_dur)
    };

    let mut filler_set: HashSet<&str> = HashSet::new();
    for f in [
        "um", "umm", "uh", "uhh", "er", "erm", "ah", "ahh", "hmm", "hm", "basically", "literally",
        "嗯", "呃", "啊", "那个",
    ] {
        filler_set.insert(f);
    }

    let mut words = Vec::with_capacity(tokens.len());
    let mut acc = 0.0;
    for (tok, w) in tokens.into_iter().zip(weights) {
        let s_off = (acc / total_weight) * total_speech;
        acc += w;
        let e_off = (acc / total_weight) * total_speech;
        let st = round2(map_offset(s_off));
        let en = round2(map_offset(e_off).max(st + 0.05));
        let clean: String = tok
            .to_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(c))
            .collect();
        words.push(TranscriptWord {
            word: tok,
            start: st,
            end: en,
            filler: filler_set.contains(clean.as_str()),
        });
    }
    words
}

// ── Public Tauri Command Implementations ─────────────────────────────────────

pub async fn synthesize_voiceover_impl(
    params: SynthesizeVoiceoverParams,
) -> Result<SynthesizeVoiceoverResponse, String> {
    let pdir = validate_safe_project_dir(&params.project_dir, true)?;
    let clean_segments: Vec<(String, f64, String)> = params
        .segments
        .into_iter()
        .filter_map(|s| {
            let text = s.text.trim().to_string();
            if text.is_empty() {
                return None;
            }
            let start = s.start_sec.or(s.start).unwrap_or(0.0).max(0.0);
            let voice = s.voice.unwrap_or_default().trim().to_string();
            Some((text, start, voice))
        })
        .take(48)
        .collect();
    if clean_segments.is_empty() {
        return Err("No narration text segments provided".to_string());
    }

    let default_voice = params.voice.unwrap_or_default();
    let provider = normalize_tts_provider(params.provider.as_deref(), Some(&default_voice));
    let base_url = params
        .base_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if provider == "openai_compat" {
                params.openai_base_url
            } else {
                None
            }
        })
        .unwrap_or_default();
    let api_key = params
        .api_key
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if provider == "openai_compat" {
                params.openai_api_key
            } else {
                None
            }
        })
        .unwrap_or_default();
    let model = params.model.unwrap_or_default();
    let style = params.style.unwrap_or_default();
    let speed = params.speed.unwrap_or(1.0).clamp(0.5, 2.0);

    let audio_dir = pdir.join("audio");
    let cache_dir = audio_dir.join(".tts-cache");
    fs::create_dir_all(&cache_dir).map_err(|e| format!("Failed creating audio dir: {e}"))?;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!(
        "openvideo-tts-{}-{}",
        stamp,
        &uuid::Uuid::new_v4().simple().to_string()[..6]
    ));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("Failed creating temp dir: {e}"))?;

    let filename = format!("voiceover_{stamp}.mp3");
    let out_mp3 = audio_dir.join(&filename);

    let synth_result: Result<(Vec<VoiceoverCue>, f64), String> = async {
        let mut cues = Vec::new();
        let mut wav_files: Vec<(PathBuf, f64)> = Vec::new();
        let mut cursor_end = 0.0f64;

        for (idx, (text, req_start, seg_voice)) in clean_segments.iter().enumerate() {
            let chunk_voice = if seg_voice.is_empty() {
                default_voice.as_str()
            } else {
                seg_voice.as_str()
            };
            let cache_input = format!(
                "v2|{}|{}|{}|{}|{}|{:.3}|{}",
                provider, base_url, model, chunk_voice, style, speed, text
            );
            let cache_hash = to_upper_hex(&Sha256::digest(cache_input.as_bytes()));
            let cache_key = &cache_hash[..24];
            let cached_wav = cache_dir.join(format!("{cache_key}.wav"));
            let norm_wav = tmp_dir.join(format!("chunk_{idx}.wav"));

            let cached_ok = cached_wav
                .metadata()
                .map(|m| m.len() > 2048)
                .unwrap_or(false);
            if cached_ok {
                fs::copy(&cached_wav, &norm_wav)
                    .map_err(|e| format!("Failed copying cached TTS chunk: {e}"))?;
            } else {
                let (src_path, _voice_used, needs_atempo) = synthesize_chunk(
                    &provider,
                    &base_url,
                    &api_key,
                    &model,
                    chunk_voice,
                    &style,
                    speed,
                    text,
                    &tmp_dir,
                    &format!("chunk_{idx}"),
                )
                .await?;
                let src_c = src_path.clone();
                let norm_c = norm_wav.clone();
                tokio::task::spawn_blocking(move || {
                    normalize_to_broadcast_wav(&src_c, &norm_c, speed, needs_atempo, true)
                })
                .await
                .map_err(|e| format!("Normalize panicked: {e}"))??;
                let _ = fs::copy(&norm_wav, &cached_wav);
            }

            let nw_c = norm_wav.clone();
            let dur = tokio::task::spawn_blocking(move || probe_duration_sec(&nw_c))
                .await
                .unwrap_or(1.5);
            let start_sec = if idx == 0 {
                *req_start
            } else {
                req_start.max(round2(cursor_end + 0.28))
            };
            let end_sec = round2(start_sec + dur);
            cursor_end = end_sec;
            cues.push(VoiceoverCue {
                text: text.clone(),
                start_sec: round2(start_sec),
                end_sec,
                duration_sec: round2(dur),
            });
            wav_files.push((norm_wav, start_sec));
        }

        // Mix all chunks into one 48kHz stereo 192k MP3
        let out_mp3_c = out_mp3.clone();
        let total_dur = tokio::task::spawn_blocking(move || -> Result<f64, String> {
            let mut args = vec![
                "-y".to_string(),
                "-loglevel".to_string(),
                "error".to_string(),
            ];
            let mut filter_parts = Vec::new();
            let mut mix_inputs = Vec::new();
            for (idx, (wav, st)) in wav_files.iter().enumerate() {
                args.push("-i".to_string());
                args.push(wav.to_string_lossy().to_string());
                let delay_ms = (st * 1000.0).round().max(0.0) as u64;
                filter_parts.push(format!("[{idx}:a]adelay={delay_ms}|{delay_ms}[s{idx}]"));
                mix_inputs.push(format!("[s{idx}]"));
            }
            let filter_complex = if wav_files.len() == 1 {
                format!("{};[s0]apad=pad_dur=0.25[aout]", filter_parts[0])
            } else {
                format!(
                    "{};{}amix=inputs={}:duration=longest:normalize=0,alimiter=limit=0.95[aout]",
                    filter_parts.join(";"),
                    mix_inputs.join(""),
                    wav_files.len()
                )
            };
            args.extend([
                "-filter_complex".to_string(),
                filter_complex,
                "-map".to_string(),
                "[aout]".to_string(),
                "-ar".to_string(),
                "48000".to_string(),
                "-ac".to_string(),
                "2".to_string(),
                "-c:a".to_string(),
                "libmp3lame".to_string(),
                "-b:a".to_string(),
                "192k".to_string(),
                out_mp3_c.to_string_lossy().to_string(),
            ]);
            let mut ff = Command::new("ffmpeg");
            ff.args(&args);
            let out = run_command_with_timeout(ff, Duration::from_secs(60), 256 * 1024)
                .map_err(|e| format!("ffmpeg mix failed: {e:?}"))?;
            if !out.status.success() || !out_mp3_c.exists() {
                return Err(format!(
                    "Voiceover mix failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            Ok(round2(probe_duration_sec(&out_mp3_c)))
        })
        .await
        .map_err(|e| format!("Voiceover mix panicked: {e}"))??;

        Ok((cues, total_dur))
    }
    .await;

    let _ = fs::remove_dir_all(&tmp_dir);
    let (cues, total_duration_sec) = synth_result?;

    let pdir_c = pdir.clone();
    let cues_c = cues.clone();
    let out_mp3_str = out_mp3.to_string_lossy().to_string();
    let (asset, project) = tokio::task::spawn_blocking(move || {
        with_project_lock(&pdir_c, || {
            let mut proj = load_project(&pdir_c).map_err(|e| e.to_string())?;
            let audio_count = proj
                .assets
                .iter()
                .filter(|a| a.kind == MediaKind::Audio)
                .count()
                + 1;
            let suffix = &uuid::Uuid::new_v4().simple().to_string()[..4];
            let asset_id = format!("a_vo_{audio_count:02}_{suffix}");
            let speech_segments: Vec<TimeRange> = cues_c
                .iter()
                .map(|c| TimeRange {
                    start: c.start_sec,
                    end: c.end_sec,
                })
                .collect();
            let transcript = cues_c
                .iter()
                .map(|c| c.text.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let transcript_words: Vec<TranscriptWord> = cues_c
                .iter()
                .flat_map(|c| {
                    align_words_to_windows(
                        &c.text,
                        &[TimeRange {
                            start: c.start_sec,
                            end: c.end_sec,
                        }],
                        c.duration_sec,
                    )
                })
                .collect();
            let next_asset = MediaAsset {
                id: asset_id,
                path: out_mp3_str,
                filename,
                kind: MediaKind::Audio,
                width: 0,
                height: 0,
                duration_sec: total_duration_sec,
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
                    orientation: Orientation::Landscape,
                    dominant_hex: "#38bdf8".to_string(),
                    speech_segments,
                    transcript: Some(transcript),
                    transcript_words,
                    visual_caption: Some(format!(
                        "AI Voiceover ({} cues, {:.1}s)",
                        cues_c.len(),
                        total_duration_sec
                    )),
                    tags: vec![
                        "audio".to_string(),
                        "voiceover".to_string(),
                        "tts".to_string(),
                    ],
                    audio_class: Some("speech".to_string()),
                    ..AssetSignals::default()
                },
            };
            proj.assets.push(next_asset.clone());
            save_project(&proj).map_err(|e| e.to_string())?;
            Ok((next_asset, proj))
        })
    })
    .await
    .map_err(|e| format!("Save voiceover asset panicked: {e}"))??;

    Ok(SynthesizeVoiceoverResponse {
        ok: true,
        asset,
        project,
        total_duration_sec,
        cues,
    })
}

pub async fn preview_voiceover_tts_impl(
    params: PreviewVoiceoverParams,
) -> Result<TtsPreviewResponse, String> {
    let text = params
        .text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Welcome to OpenVideo. This is a preview of your narration voice.")
        .to_string();
    let voice = params.voice.unwrap_or_default();
    let provider = normalize_tts_provider(params.provider.as_deref(), Some(&voice));
    let base_url = params
        .base_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if provider == "openai_compat" {
                params.openai_base_url
            } else {
                None
            }
        })
        .unwrap_or_default();
    let api_key = params
        .api_key
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if provider == "openai_compat" {
                params.openai_api_key
            } else {
                None
            }
        })
        .unwrap_or_default();
    let model = params.model.unwrap_or_default();
    let style = params.style.unwrap_or_default();
    let speed = params.speed.unwrap_or(1.0).clamp(0.5, 2.0);

    let tmp_dir = std::env::temp_dir().join(format!(
        "openvideo-tts-prev-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("Create temp dir failed: {e}"))?;

    let result: Result<TtsPreviewResponse, String> = async {
        let (src_path, voice_used, needs_atempo) = synthesize_chunk(
            &provider, &base_url, &api_key, &model, &voice, &style, speed, &text, &tmp_dir,
            "preview",
        )
        .await?;
        let out_wav = tmp_dir.join("preview.wav");
        let out_mp3 = tmp_dir.join("preview.mp3");
        let ow_c = out_wav.clone();
        let om_c = out_mp3.clone();
        let dur = tokio::task::spawn_blocking(move || -> Result<f64, String> {
            normalize_to_broadcast_wav(&src_path, &ow_c, speed, needs_atempo, false)?;
            let mut ff = Command::new("ffmpeg");
            ff.args([
                "-y",
                "-loglevel",
                "error",
                "-i",
                &ow_c.to_string_lossy(),
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "160k",
                &om_c.to_string_lossy(),
            ]);
            let out = run_command_with_timeout(ff, Duration::from_secs(20), 256 * 1024)
                .map_err(|e| format!("Encode preview MP3 failed: {e:?}"))?;
            if !out.status.success() || !om_c.exists() {
                return Err("Failed encoding preview MP3".to_string());
            }
            Ok(round2(probe_duration_sec(&om_c)))
        })
        .await
        .map_err(|e| format!("Preview encode panicked: {e}"))??;
        let bytes = fs::read(&out_mp3).map_err(|e| format!("Read preview MP3 failed: {e}"))?;
        Ok(TtsPreviewResponse {
            ok: true,
            mime_type: "audio/mpeg".to_string(),
            base64: base64::engine::general_purpose::STANDARD.encode(bytes),
            duration_sec: dur,
            engine: provider.clone(),
            engine_label: format_engine_label(&provider).to_string(),
            voice_used,
        })
    }
    .await;

    let _ = fs::remove_dir_all(&tmp_dir);
    result
}

pub async fn probe_voiceover_provider_impl(
    params: ProbeVoiceoverParams,
) -> Result<TtsProbeResponse, String> {
    let provider = normalize_tts_provider(Some(&params.provider), None);
    let label = format_engine_label(&provider).to_string();
    let api_key = params.api_key.unwrap_or_default().trim().to_string();
    let base_url = params.base_url.unwrap_or_default().trim().to_string();

    match provider.as_str() {
        "edge" => {
            let client = build_tts_http_client(10)?;
            match client
                .get(EDGE_VOICES_URL)
                .header("User-Agent", EDGE_USER_AGENT)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => Ok(TtsProbeResponse {
                    ok: true,
                    connected: true,
                    provider,
                    provider_label: label,
                    status_text: "Connected · Microsoft Edge Neural TTS ready (free, no key needed)"
                        .to_string(),
                    models: Vec::new(),
                    voices: edge_featured_voices(),
                    error: None,
                }),
                Ok(resp) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Edge TTS returned HTTP {}", resp.status().as_u16()),
                    models: Vec::new(),
                    voices: edge_featured_voices(),
                    error: Some(format!("HTTP {}", resp.status().as_u16())),
                }),
                Err(e) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Unavailable ({e})"),
                    models: Vec::new(),
                    voices: edge_featured_voices(),
                    error: Some(e.to_string()),
                }),
            }
        }
        "macos" => {
            let voices = tokio::task::spawn_blocking(|| -> Result<Vec<TtsVoiceOption>, String> {
                #[cfg(target_os = "macos")]
                {
                    let mut cmd = Command::new("say");
                    cmd.args(["-v", "?"]);
                    let out = run_command_with_timeout(cmd, Duration::from_secs(15), 2 * 1024 * 1024)
                        .map_err(|e| format!("say probe failed: {e:?}"))?;
                    if !out.status.success() {
                        return Err("macOS say command unavailable".to_string());
                    }
                    let re = Regex::new(r"^(.+?)\s{2,}([a-z]{2}[_-][A-Z]{2})\s+#").unwrap();
                    let mut list = Vec::new();
                    for line in String::from_utf8_lossy(&out.stdout).lines() {
                        if let Some(caps) = re.captures(line) {
                            let name = caps[1].trim().to_string();
                            let locale = caps[2].trim().to_string();
                            list.push(TtsVoiceOption {
                                value: name.clone(),
                                label: name,
                                meta: Some(locale),
                            });
                        }
                    }
                    Ok(list)
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let mut cmd = Command::new("espeak-ng");
                    cmd.arg("--version");
                    run_command_with_timeout(cmd, Duration::from_secs(5), 64 * 1024)
                        .map_err(|_| "espeak-ng not installed".to_string())?;
                    Ok(vec![TtsVoiceOption {
                        value: "espeak-ng".to_string(),
                        label: "eSpeak NG Default".to_string(),
                        meta: Some("Offline".to_string()),
                    }])
                }
            })
            .await
            .map_err(|e| format!("Probe panicked: {e}"))?;
            match voices {
                Ok(v) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: true,
                    provider,
                    provider_label: label,
                    status_text: format!("Connected · {} local voices available", v.len()),
                    models: Vec::new(),
                    voices: v,
                    error: None,
                }),
                Err(e) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Unavailable ({e})"),
                    models: Vec::new(),
                    voices: Vec::new(),
                    error: Some(e),
                }),
            }
        }
        "gemini" => {
            let models = vec![
                "gemini-2.5-flash-preview-tts".to_string(),
                "gemini-2.5-pro-preview-tts".to_string(),
            ];
            if api_key.is_empty() {
                return Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: "Add your Google AI Studio API key to connect Gemini Native TTS"
                        .to_string(),
                    models,
                    voices: gemini_voices(),
                    error: None,
                });
            }
            let base = if base_url.is_empty() {
                "https://generativelanguage.googleapis.com/v1beta".to_string()
            } else {
                base_url.trim_end_matches('/').to_string()
            };
            let _ = validate_tts_endpoint_url(&base, false)?;
            let client = build_tts_http_client(12)?;
            match client
                .get(format!("{base}/models?pageSize=100"))
                .header("x-goog-api-key", &api_key)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => Ok(TtsProbeResponse {
                    ok: true,
                    connected: true,
                    provider,
                    provider_label: label,
                    status_text: "Connected · Gemini Native TTS ready".to_string(),
                    models,
                    voices: gemini_voices(),
                    error: None,
                }),
                Ok(resp) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Connection failed (HTTP {})", resp.status().as_u16()),
                    models,
                    voices: gemini_voices(),
                    error: Some(format!("HTTP {}", resp.status().as_u16())),
                }),
                Err(e) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Unavailable ({e})"),
                    models,
                    voices: gemini_voices(),
                    error: Some(e.to_string()),
                }),
            }
        }
        "openai_compat" => {
            let models = vec![
                "gpt-4o-mini-tts".to_string(),
                "tts-1-hd".to_string(),
                "tts-1".to_string(),
            ];
            let base = if base_url.is_empty() {
                "https://api.openai.com/v1".to_string()
            } else {
                base_url.trim_end_matches('/').to_string()
            };
            let parsed = validate_tts_endpoint_url(&base, true)?;
            let is_local = parsed
                .host_str()
                .is_some_and(|h| h == "localhost" || h == "127.0.0.1" || h == "::1");
            if !is_local && api_key.is_empty() {
                return Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: "Add an API key for this OpenAI-compatible TTS endpoint"
                        .to_string(),
                    models,
                    voices: openai_voices(),
                    error: None,
                });
            }
            let client = build_tts_http_client(10)?;
            let mut req = client.get(format!("{base}/models"));
            if !api_key.is_empty() {
                req = req.bearer_auth(&api_key);
            }
            match req.send().await {
                Ok(resp) if resp.status().is_success() => Ok(TtsProbeResponse {
                    ok: true,
                    connected: true,
                    provider,
                    provider_label: label,
                    status_text: "Connected · OpenAI-compatible TTS ready".to_string(),
                    models,
                    voices: openai_voices(),
                    error: None,
                }),
                Ok(resp) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Connection failed (HTTP {})", resp.status().as_u16()),
                    models,
                    voices: openai_voices(),
                    error: Some(format!("HTTP {}", resp.status().as_u16())),
                }),
                Err(e) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Unavailable ({e})"),
                    models,
                    voices: openai_voices(),
                    error: Some(e.to_string()),
                }),
            }
        }
        "elevenlabs" => {
            let models = vec![
                "eleven_multilingual_v2".to_string(),
                "eleven_turbo_v2_5".to_string(),
                "eleven_flash_v2_5".to_string(),
            ];
            if api_key.is_empty() {
                return Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: "Add your ElevenLabs API key".to_string(),
                    models,
                    voices: Vec::new(),
                    error: None,
                });
            }
            let base = if base_url.is_empty() {
                "https://api.elevenlabs.io/v1".to_string()
            } else {
                base_url.trim_end_matches('/').to_string()
            };
            let _ = validate_tts_endpoint_url(&base, false)?;
            let client = build_tts_http_client(12)?;
            match client
                .get(format!("{base}/voices"))
                .header("xi-api-key", &api_key)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    let data: serde_json::Value = resp.json().await.unwrap_or_default();
                    let voices: Vec<TtsVoiceOption> = data
                        .get("voices")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| {
                                    let id = v.get("voice_id")?.as_str()?.to_string();
                                    let name = v.get("name")?.as_str()?.to_string();
                                    Some(TtsVoiceOption {
                                        value: id,
                                        label: name,
                                        meta: v
                                            .get("category")
                                            .and_then(|c| c.as_str())
                                            .map(String::from),
                                    })
                                })
                                .take(40)
                                .collect()
                        })
                        .unwrap_or_default();
                    Ok(TtsProbeResponse {
                        ok: true,
                        connected: true,
                        provider,
                        provider_label: label,
                        status_text: format!("Connected · {} voices available", voices.len()),
                        models,
                        voices,
                        error: None,
                    })
                }
                Ok(resp) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Connection failed (HTTP {})", resp.status().as_u16()),
                    models,
                    voices: Vec::new(),
                    error: Some(format!("HTTP {}", resp.status().as_u16())),
                }),
                Err(e) => Ok(TtsProbeResponse {
                    ok: true,
                    connected: false,
                    provider,
                    provider_label: label,
                    status_text: format!("Unavailable ({e})"),
                    models,
                    voices: Vec::new(),
                    error: Some(e.to_string()),
                }),
            }
        }
        "fish_audio" => {
            let models = vec![
                "s3-pro".to_string(),
                "s2.1-pro".to_string(),
                "s1".to_string(),
            ];
            Ok(TtsProbeResponse {
                ok: true,
                connected: !api_key.is_empty(),
                provider,
                provider_label: label,
                status_text: if api_key.is_empty() {
                    "Add your Fish Audio API key".to_string()
                } else {
                    "Fish Audio API key configured".to_string()
                },
                models,
                voices: Vec::new(),
                error: None,
            })
        }
        _ => Ok(TtsProbeResponse {
            ok: true,
            connected: false,
            provider,
            provider_label: label,
            status_text: "Unsupported TTS provider".to_string(),
            models: Vec::new(),
            voices: Vec::new(),
            error: Some("Unsupported provider".to_string()),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sec_ms_gec_v2_matches_known_format() {
        let token = hash_sec_ms_gec_v2("1338000000000000006A5AA1D4EAFF4E9FB37E23D68491D6F4");
        let parts: Vec<&str> = token.split('-').collect();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].len(), 16); // 8 bytes CS64 hex
        assert_eq!(parts[1].len(), 64); // 32 bytes SHA-256 hex
        assert!(token.chars().all(|c| c == '-' || c.is_ascii_hexdigit()));
    }

    #[test]
    fn aligns_words_evenly_across_speech_windows() {
        let words = align_words_to_windows(
            "Welcome to Liyue Harbor",
            &[TimeRange {
                start: 1.0,
                end: 5.0,
            }],
            4.0,
        );
        assert_eq!(words.len(), 4);
        assert_eq!(words[0].word, "Welcome");
        assert!(words[0].start >= 1.0);
        assert!(words.last().unwrap().end <= 5.05);
    }

    #[test]
    fn parses_http_date_for_edge_clock_skew() {
        let ms = parse_http_date_unix_ms("Tue, 29 Dec 2026 19:30:00 GMT").unwrap();
        assert_eq!(ms, 1_798_572_600_000);
    }

    #[tokio::test]
    #[ignore = "Live network test: verifies native Rust Edge Neural TTS WebSocket"]
    async fn live_smoke_edge_tts_preview() {
        crate::ensure_tool_path();
        let res = preview_voiceover_tts_impl(PreviewVoiceoverParams {
            text: Some("Welcome to Liyue Harbor, the ancient nation of Geo and contracts.".to_string()),
            provider: Some("edge".to_string()),
            base_url: None,
            api_key: None,
            model: None,
            voice: Some("en-US-AvaMultilingualNeural".to_string()),
            style: None,
            speed: Some(1.0),
            openai_base_url: None,
            openai_api_key: None,
        })
        .await
        .expect("Edge TTS preview failed");
        println!(
            "EDGE TTS preview ok={} dur={}s voice={} b64_len={}",
            res.ok,
            res.duration_sec,
            res.voice_used,
            res.base64.len()
        );
        assert!(res.ok);
        assert!(res.duration_sec > 1.0);
        assert!(res.base64.len() > 2000);
    }
}
