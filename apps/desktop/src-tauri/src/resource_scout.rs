use base64::Engine;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use video_core::media::ingest_media_batch;
use video_core::schema::{MediaAsset, MediaAttribution, MediaKind, Project};
use video_core::{load_project, save_project};

use crate::{
    run_command_obj_with_timeout as run_command_with_timeout, validate_safe_outbound_url_rust,
    validate_safe_project_dir, TimedCmdError,
};

const USER_AGENT: &str =
    "OpenVideo/1.0 (https://github.com/Xiao215/openvideo; local desktop studio)";
pub const BGM_AUDIO_CAP_SEC: f64 = 150.0;
pub const DEFAULT_SOURCE_WINDOW_SEC: f64 = 16.0;
pub const LONG_SOURCE_WINDOW_SEC: f64 = 30.0;
pub const MULTI_WINDOW_MIN_SOURCE_SEC: f64 = 240.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceCandidate {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub source: String,
    pub license: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    pub download_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clip_start_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clip_end_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_verified: Option<bool>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOnlineResourcesResponse {
    pub ok: bool,
    pub query: String,
    pub kind: String,
    pub search_mode: String,
    pub candidates: Vec<ResourceCandidate>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchThumbnailsResponse {
    pub ok: bool,
    pub thumbnails: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOnlineResourceResponse {
    pub ok: bool,
    pub asset: MediaAsset,
    pub project: Project,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOnlineResourceParams {
    pub project_dir: String,
    pub url: String,
    pub kind: Option<String>,
    pub title: Option<String>,
    pub source: Option<String>,
    pub creator: Option<String>,
    pub license: Option<String>,
    pub page_url: Option<String>,
    pub start_sec: Option<f64>,
    pub end_sec: Option<f64>,
    pub role_hint: Option<String>,
}

/// Per-project mutex registry so parallel resource imports never race on `project.json`.
pub fn with_project_lock<T, F>(project_dir: &Path, f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String>,
{
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let canonical = fs::canonicalize(project_dir).unwrap_or_else(|_| project_dir.to_path_buf());
    let lock_arc = {
        let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
        let mut guard = map.lock().map_err(|_| "Project lock poisoned".to_string())?;
        guard
            .entry(canonical)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _proj_guard = lock_arc
        .lock()
        .map_err(|_| "Project write lock poisoned".to_string())?;
    f()
}

fn encode_query_component(s: &str) -> String {
    utf8_percent_encode(s, NON_ALPHANUMERIC).to_string()
}

fn safe_slice(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

fn safe_slug(s: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut last_us = false;
    for ch in s.chars() {
        let ok = ch.is_ascii_alphanumeric()
            || ch == '_'
            || ch == '-'
            || ('\u{4e00}'..='\u{9fff}').contains(&ch);
        if ok {
            out.push(ch);
            last_us = false;
        } else if !last_us && !out.is_empty() {
            out.push('_');
            last_us = true;
        }
        if out.chars().count() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

fn stamp_id() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let rand_hex = &uuid::Uuid::new_v4().simple().to_string()[..6];
    format!("{ms:x}_{rand_hex}")
}

fn is_yt_dlp_platform_url(url: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^https?://(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|bilibili\.com|b23\.tv|vimeo\.com|soundcloud\.com|dailymotion\.com|twitch\.tv|tiktok\.com|twitter\.com|x\.com)/")
            .unwrap()
    });
    re.is_match(url.trim())
}

fn is_bilibili_url(url: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^https?://(?:www\.|m\.)?(?:bilibili\.com|b23\.tv)/").unwrap()
    });
    re.is_match(url.trim())
}

fn format_section_time(sec: f64) -> String {
    let s = sec.max(0.0);
    let h = (s / 3600.0).floor() as u64;
    let m = ((s % 3600.0) / 60.0).floor() as u64;
    let rem_raw = format!("{:.1}", s % 60.0);
    let rem = rem_raw.strip_suffix(".0").unwrap_or(&rem_raw);
    let rem_padded = if rem.find('.').unwrap_or(rem.len()) == 1 {
        format!("0{rem}")
    } else {
        rem.to_string()
    };
    if h > 0 {
        format!("{h}:{m:02}:{rem_padded}")
    } else {
        format!("{m}:{rem_padded}")
    }
}

/// Build a reqwest client that disables automatic redirects so every redirect hop can be SSRF-validated.
pub fn build_no_redirect_http_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(timeout)
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

/// SSRF-safe HTTP GET with manual redirect validation and strict byte cap.
pub async fn safe_http_get(
    raw_url: &str,
    extra_headers: &[(&str, &str)],
    timeout: Duration,
    max_bytes: usize,
) -> Result<(Vec<u8>, String), String> {
    let client = build_no_redirect_http_client(timeout)?;
    let mut current_url = raw_url.trim().to_string();

    for _hop in 0..=5 {
        let parsed = validate_safe_outbound_url_rust(&current_url)?;
        let mut req = client.get(parsed.as_str());
        for (k, v) in extra_headers {
            req = req.header(*k, *v);
        }
        let mut resp = req
            .send()
            .await
            .map_err(|e| format!("HTTP request failed: {e}"))?;
        let status = resp.status();
        if status.is_redirection() {
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| format!("Redirect HTTP {} missing Location header", status.as_u16()))?;
            let next = parsed
                .join(loc)
                .map_err(|e| format!("Invalid redirect URL: {e}"))?;
            current_url = next.to_string();
            continue;
        }
        if !status.is_success() {
            return Err(format!("HTTP {}", status.as_u16()));
        }
        if let Some(cl) = resp.content_length() {
            if cl as usize > max_bytes {
                return Err(format!("Response too large ({cl} bytes > {max_bytes})"));
            }
        }
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let mut out = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("Failed reading response body: {e}"))?
        {
            if out.len() + chunk.len() > max_bytes {
                return Err(format!("Response exceeded byte cap ({max_bytes} bytes)"));
            }
            out.extend_from_slice(&chunk);
        }
        return Ok((out, ct));
    }

    Err("Too many HTTP redirects".to_string())
}

async fn fetch_json_safe(
    url: &str,
    extra_headers: &[(&str, &str)],
    timeout_ms: u64,
) -> Result<serde_json::Value, String> {
    let (bytes, _) = safe_http_get(
        url,
        extra_headers,
        Duration::from_millis(timeout_ms),
        10 * 1024 * 1024,
    )
    .await?;
    serde_json::from_slice(&bytes).map_err(|e| format!("Invalid JSON response: {e}"))
}

// ── Query Tokenization & Mode Inference ──────────────────────────────────────

const BASE_STOPWORDS: &[&str] = &[
    "the", "and", "for", "with", "from", "video", "clip", "clips", "footage", "cinematic",
    "broll", "scene", "scenes",
];

const SEARCH_EXTRA_STOPWORDS: &[&str] = &[
    "drone",
    "aerial",
    "roll",
    "official",
    "trailer",
    "cutscene",
    "gameplay",
    "showcase",
    "walkthrough",
    "no",
    "commentary",
    "story",
    "quest",
    "music",
    "ost",
    "soundtrack",
    "theme",
    "instrumental",
];

const CHAPTER_EXTRA_STOPWORDS: &[&str] = &[
    "shot",
    "scenery",
    "intro",
    "outro",
    "establishing",
    "overview",
];

pub fn tokenize_query(text: &str, is_chapter: bool) -> Vec<String> {
    let mut stop: HashSet<&str> = BASE_STOPWORDS.iter().copied().collect();
    if is_chapter {
        stop.extend(CHAPTER_EXTRA_STOPWORDS.iter().copied());
    } else {
        stop.extend(SEARCH_EXTRA_STOPWORDS.iter().copied());
    }
    let lower = text.to_lowercase();
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in lower.chars() {
        let keep = ch.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&ch);
        if keep {
            cur.push(ch);
        } else if !cur.is_empty() {
            if cur.chars().count() >= 3 && !stop.contains(cur.as_str()) {
                tokens.push(std::mem::take(&mut cur));
            } else {
                cur.clear();
            }
        }
    }
    if cur.chars().count() >= 3 && !stop.contains(cur.as_str()) {
        tokens.push(cur);
    }
    tokens
}

fn generic_stock_adjectives() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| {
        [
            "abstract", "aerial", "ambient", "ancient", "architecture", "autumn", "background",
            "beach", "beautiful", "blue", "broll", "calm", "chill", "cinematic", "city",
            "cityscape", "clouds", "coastal", "coffee", "dark", "dawn", "desert", "dramatic",
            "drone", "dusk", "epic", "evening", "fast", "fire", "flow", "forest", "golden",
            "green", "happy", "harbor", "high", "instrumental", "lake", "landscape", "light",
            "lo-fi", "lofi", "minimal", "misty", "modern", "morning", "mountain", "mountains",
            "music", "nature", "neon", "night", "ocean", "office", "peaceful", "people", "piano",
            "rain", "relaxing", "river", "road", "rock", "sea", "sky", "skyline", "slow", "snow",
            "soft", "sound", "spring", "stock", "street", "summer", "sunrise", "sunset", "tech",
            "technology", "timelapse", "traffic", "travel", "trees", "upbeat", "urban", "valley",
            "video", "warm", "water", "waterfall", "waves", "wind", "winter", "woods", "working",
        ]
        .into_iter()
        .collect()
    })
}

pub fn infer_resource_search_mode(query: &str, kind: &str, explicit_mode: &str) -> String {
    if explicit_mode == "named_subject" || explicit_mode == "stock_broll" {
        return explicit_mode.to_string();
    }
    let q = query.trim();
    if q.is_empty() || kind == "audio_sfx" {
        return "stock_broll".to_string();
    }
    static HINT_RE: OnceLock<Regex> = OnceLock::new();
    let hint_re = HINT_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(gameplay|cutscene|trailer|teaser|anime|ost|soundtrack|character|boss|quest|walkthrough|genshin|zelda|minecraft|pokemon|elden\s+ring|final\s+fantasy|honkai|star\s+rail|cyberpunk|valorant|league\s+of\s+legends|fortnite|mario|naruto|one\s+piece|studio\s+ghibli|pixar|marvel|star\s+wars|iphone|macbook|tesla|spacex|nasa|apollo)\b").unwrap()
    });
    if hint_re.is_match(q) {
        return "named_subject".to_string();
    }

    let generics = generic_stock_adjectives();
    let words: Vec<&str> = q.split_whitespace().collect();
    let mut proper_count = 0usize;
    static CAP_RE: OnceLock<Regex> = OnceLock::new();
    let cap_re = CAP_RE.get_or_init(|| Regex::new(r"^(?:[A-Z][a-z0-9'-]+|[A-Z0-9]{2,})$").unwrap());
    static ACRONYM_SKIP_RE: OnceLock<Regex> = OnceLock::new();
    let acronym_skip =
        ACRONYM_SKIP_RE.get_or_init(|| Regex::new(r"^(?:4K|8K|HD|UHD|BGM|SFX|POV|DJI)$").unwrap());

    for w in &words {
        let clean = w.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if clean.len() < 2 {
            continue;
        }
        let lower = clean.to_lowercase();
        if cap_re.is_match(clean)
            && !generics.contains(lower.as_str())
            && !acronym_skip.is_match(clean)
        {
            proper_count += 1;
        }
    }
    if proper_count >= 2 {
        return "named_subject".to_string();
    }

    if kind == "video" && words.len() >= 2 {
        static FILLER_RE: OnceLock<Regex> = OnceLock::new();
        let filler = FILLER_RE.get_or_init(|| {
            Regex::new(r"^(?:the|and|for|with|from|into|of|in|on|at|to|4k|hd|clip|clips|footage|roll|scene|scenes|view|shot|shots)$").unwrap()
        });
        let non_generic = words
            .iter()
            .map(|w| {
                w.to_lowercase()
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(c))
                    .collect::<String>()
            })
            .filter(|w| {
                w.chars().count() >= 3
                    && !generics.contains(w.as_str())
                    && !filler.is_match(w.as_str())
            })
            .count();
        let threshold = ((words.len() as f64) * 0.6).ceil() as usize;
        if non_generic >= 2 && non_generic >= threshold {
            return "named_subject".to_string();
        }
    }

    "stock_broll".to_string()
}

fn wants_non_photo_graphic(query: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)\b(flag|seal|logo|coat of arms|emblem|map|diagram|chart|screenshot|ui|interface|poster|blueprint)\b").unwrap()
    });
    re.is_match(query)
}

fn is_non_photo_graphic_text(text: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)\b(logo|icon|coat\s+of\s+arms|flag\s+of|seal\s+of|locator\s+map|diagram|flowchart|schematic|infographic|clipart|vector\s+icon|screenshot|screen\s+shot|meme|watermark|banner\s+ad|qr\s*code)\b").unwrap()
    });
    re.is_match(text)
}

// ── YouTube Candidate Scoring & Search ───────────────────────────────────────

pub fn score_youtube_candidate(
    entry: &serde_json::Value,
    q_tokens: &[String],
    is_named_subject: bool,
    orientation: &str,
) -> f64 {
    static LOW_CRAFT_RE: OnceLock<Regex> = OnceLock::new();
    let low_craft_re = LOW_CRAFT_RE.get_or_init(|| {
        Regex::new(r"(?i)\btop\s*\d+\b|places\s+to\s+visit|travel\s+guide|itinerary|things\s+to\s+do|\bvlog\b|reaction|reacts\s+to|podcast|interview|unboxing|tier\s*list|pulling|gacha|summon|build\s+guide|let'?s\s*play|stream\s*vod|twitch|fps\s*test|benchmark|mobile\s*gameplay|phone\s*test|how\s+to\b|tutorial|explained|ambient\s+relaxation|sleep\s+music|study\s+music|relaxing\s+loop|hd\s+loop|4k\s+loop|ai\s+generated").unwrap()
    });
    static PURE_BROLL_RE: OnceLock<Regex> = OnceLock::new();
    let pure_broll_re = PURE_BROLL_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:4k|8k|uhd|hdr|60fps|cinematic|timelapse|time[\s-]?lapse|scenic|aerial|drone|ambient|film|relaxing)\b").unwrap()
    });
    static CLEAN_SUBJECT_RE: OnceLock<Regex> = OnceLock::new();
    let clean_subject_re = CLEAN_SUBJECT_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:cutscene|trailer|teaser|showcase|scenery|cinematic|no\s*commentary|official|ost|theme|4k|8k|uhd|60fps|hdr|all\s*cutscenes)\b").unwrap()
    });
    static SHORTS_RE: OnceLock<Regex> = OnceLock::new();
    let shorts_re = SHORTS_RE.get_or_init(|| Regex::new(r"(?i)(?:^|[\s#|])shorts\b").unwrap());
    static PORTRAIT_RE: OnceLock<Regex> = OnceLock::new();
    let portrait_re =
        PORTRAIT_RE.get_or_init(|| Regex::new(r"(?i)\b(?:vertical|9[:x]16|portrait)\b").unwrap());
    static STOCK_PENALTY_RE: OnceLock<Regex> = OnceLock::new();
    let stock_penalty_re = STOCK_PENALTY_RE
        .get_or_init(|| Regex::new(r"(?i)\b(stock\s*footage|royalty\s*free|dji\s*phantom|mavic)\b").unwrap());

    let is_portrait = orientation == "portrait";
    let title = entry
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    let uploader = entry
        .get("uploader")
        .or_else(|| entry.get("channel"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    let entry_url = entry
        .get("url")
        .or_else(|| entry.get("webpage_url"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    let meta = format!("{title} {uploader}");

    let mut sc = 0.0f64;
    let mut matched = 0usize;
    for tok in q_tokens {
        if meta.contains(tok.as_str()) {
            sc += if is_named_subject { 44.0 } else { 28.0 };
            matched += 1;
        }
    }
    if is_named_subject && q_tokens.len() >= 2 && matched >= q_tokens.len().min(2) {
        sc += 34.0;
    }

    let views = entry
        .get("view_count")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    if views >= 10_000 {
        sc += ((views as f64).log10() * 5.2).min(36.0);
    } else if views > 0 && views < 1_000 {
        sc -= 18.0;
    }

    let verified = entry
        .get("channel_is_verified")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if verified || uploader.contains("official") {
        sc += 22.0;
    }

    if is_named_subject {
        if clean_subject_re.is_match(&title) {
            sc += 20.0;
        }
        if stock_penalty_re.is_match(&title) {
            sc -= 35.0;
        }
    } else if pure_broll_re.is_match(&title) {
        sc += 20.0;
    }

    let is_short = shorts_re.is_match(&title) || entry_url.contains("/shorts/");
    if is_portrait {
        if is_short || portrait_re.is_match(&title) {
            sc += 18.0;
        }
    } else if is_short {
        sc -= 66.0;
    }

    if low_craft_re.is_match(&title) {
        sc -= 46.0;
    }

    let dur = entry
        .get("duration")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if (15.0..=360.0).contains(&dur) {
        sc += 12.0;
    } else if dur > 1200.0 {
        sc -= 12.0;
    }

    sc
}

fn search_youtube_once_blocking(
    q_str: &str,
    orig_query: &str,
    kind: &str,
    limit: usize,
    search_mode: &str,
    orientation: &str,
) -> Result<Vec<ResourceCandidate>, String> {
    let is_named_subject = search_mode == "named_subject";
    let is_portrait = orientation == "portrait";

    static BGM_HINT_RE: OnceLock<Regex> = OnceLock::new();
    let bgm_hint = BGM_HINT_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(ost|soundtrack|theme|score|orchestra|symphony|instrumental|music|piano|ambient)\b").unwrap()
    });
    static VERT_HINT_RE: OnceLock<Regex> = OnceLock::new();
    let vert_hint = VERT_HINT_RE
        .get_or_init(|| Regex::new(r"(?i)\b(vertical|portrait|shorts?|9[:x]16)\b").unwrap());
    static CIN_HINT_RE: OnceLock<Regex> = OnceLock::new();
    let cin_hint = CIN_HINT_RE
        .get_or_init(|| Regex::new(r"(?i)\b(4k|8k|cinematic|hdr|timelapse|aerial)\b").unwrap());
    static WATERMARK_RE: OnceLock<Regex> = OnceLock::new();
    let watermark_re = WATERMARK_RE.get_or_init(|| {
        Regex::new(r"(?i)motionplaces|shutterstock|getty\s*images?|istock|pond5|storyblocks|adobe\s*stock|alamy|envato|vecteezy|videezy|123rf|depositphotos|dreamstime|artgrid|filmpac|criticalpast|british\s*path[eé]|ap\s*archive|reuters\s*archive|periscopefilm|motionelements|footage\s*island|\bb[\s-]?roll\s*[-:]|watermark\s*preview|preview\s*only|promo\s*video").unwrap()
    });
    static LIVE_RE: OnceLock<Regex> = OnceLock::new();
    let live_re = LIVE_RE
        .get_or_init(|| Regex::new(r"(?i)\b24/7\b|\blive\s*(?:radio|stream)\b").unwrap());

    let suffix = if kind == "audio_bgm" || kind == "audio" {
        if is_named_subject || bgm_hint.is_match(q_str) {
            ""
        } else {
            "instrumental soundtrack"
        }
    } else if kind == "audio_sfx" {
        "sound effect"
    } else if !is_named_subject {
        if is_portrait {
            if vert_hint.is_match(q_str) {
                ""
            } else {
                "4k vertical"
            }
        } else if cin_hint.is_match(q_str) {
            ""
        } else {
            "4k cinematic"
        }
    } else {
        ""
    };

    let final_query = if suffix.is_empty() {
        q_str.to_string()
    } else {
        format!("{q_str} {suffix}")
    };
    let fetch_n = (limit + 10).min(16);
    let search_expr = format!("ytsearch{fetch_n}:{final_query}");

    let mut cmd = Command::new("yt-dlp");
    cmd.args([
        "--dump-single-json",
        "--flat-playlist",
        "--no-warnings",
        "--",
        &search_expr,
    ]);
    let output = run_command_with_timeout(cmd, Duration::from_secs(16), 8 * 1024 * 1024).map_err(
        |e| match e {
            TimedCmdError::NotFound => {
                "yt-dlp is not installed. Install it (e.g. `brew install yt-dlp`) to scout online video & music.".to_string()
            }
            TimedCmdError::Timeout(s) => format!("yt-dlp search timed out after {s}s"),
            TimedCmdError::Io(m) => format!("yt-dlp search failed: {m}"),
        },
    )?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("yt-dlp exited non-zero: {}", stderr.trim()));
    }

    let parsed: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|e| format!("Bad yt-dlp JSON: {e}"))?;
    let entries = parsed
        .get("entries")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let max_dur = if kind == "audio_sfx" { 90.0 } else { 3600.0 };
    let min_dur = if kind == "audio_sfx" {
        1.0
    } else if kind == "audio_bgm" || kind == "audio" {
        20.0
    } else {
        4.0
    };

    let q_tokens = tokenize_query(q_str, false);

    let mut filtered: Vec<serde_json::Value> = entries
        .into_iter()
        .filter(|e| {
            let Some(id) = e.get("id").and_then(|v| v.as_str()) else {
                return false;
            };
            if id.is_empty() {
                return false;
            }
            if e.get("is_live").and_then(|v| v.as_bool()).unwrap_or(false)
                || e.get("live_status").and_then(|v| v.as_str()) == Some("is_live")
            {
                return false;
            }
            let d = e.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if d > 0.0 && (d < min_dur || d > max_dur) {
                return false;
            }
            let meta_str = format!(
                "{} {} {}",
                e.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                e.get("uploader").and_then(|v| v.as_str()).unwrap_or(""),
                e.get("channel").and_then(|v| v.as_str()).unwrap_or("")
            );
            if watermark_re.is_match(&meta_str) || live_re.is_match(&meta_str) {
                return false;
            }
            if is_named_subject && !q_tokens.is_empty() {
                let lower = meta_str.to_lowercase();
                if !q_tokens.iter().any(|tok| lower.contains(tok.as_str())) {
                    return false;
                }
            }
            true
        })
        .collect();

    if kind == "video" || kind == "audio_bgm" || kind == "audio" || is_named_subject {
        filtered.sort_by(|a, b| {
            let sb = score_youtube_candidate(b, &q_tokens, is_named_subject, orientation);
            let sa = score_youtube_candidate(a, &q_tokens, is_named_subject, orientation);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });
    }

    let is_audio = kind == "audio_bgm" || kind == "audio_sfx" || kind == "audio";
    let candidates = filtered
        .into_iter()
        .take(limit)
        .map(|e| {
            let id = e.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let dur = e.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let yt_url = format!("https://www.youtube.com/watch?v={id}");
            let thumb = e
                .get("thumbnails")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|u| u.as_str())
                .map(String::from)
                .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));
            let title = safe_slice(
                e.get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or(orig_query)
                    .trim(),
                90,
            );
            let creator = safe_slice(
                e.get("uploader")
                    .or_else(|| e.get("channel"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim(),
                60,
            );
            let views = e.get("view_count").and_then(|v| v.as_u64());
            let verified = e.get("channel_is_verified").and_then(|v| v.as_bool());
            ResourceCandidate {
                id: format!("yt_{id}"),
                kind: if is_audio { "audio" } else { "video" }.to_string(),
                title,
                source: "youtube".to_string(),
                license: "YouTube".to_string(),
                creator: if creator.is_empty() {
                    None
                } else {
                    Some(creator)
                },
                duration_sec: if dur > 0.0 { Some(dur) } else { None },
                width: None,
                height: None,
                download_url: yt_url.clone(),
                preview_url: None,
                thumbnail_url: Some(thumb),
                page_url: Some(yt_url),
                clip_start_sec: if is_audio { Some(0.0) } else { None },
                clip_end_sec: if is_audio && dur > BGM_AUDIO_CAP_SEC + 5.0 {
                    Some(BGM_AUDIO_CAP_SEC)
                } else {
                    None
                },
                view_count: views,
                channel_verified: if verified == Some(true) {
                    Some(true)
                } else {
                    None
                },
                tags: vec![
                    if is_audio {
                        "bgm"
                    } else if is_named_subject {
                        "subject"
                    } else {
                        "cinematic"
                    }
                    .to_string(),
                    "youtube".to_string(),
                ],
            }
        })
        .collect();

    Ok(candidates)
}

async fn search_youtube_with_yt_dlp(
    query: String,
    kind: String,
    limit: usize,
    search_mode: String,
    orientation: String,
) -> (Vec<ResourceCandidate>, Option<String>) {
    let q_clone = query.clone();
    let k_clone = kind.clone();
    let m_clone = search_mode.clone();
    let o_clone = orientation.clone();
    let res = tokio::task::spawn_blocking(move || {
        match search_youtube_once_blocking(&q_clone, &q_clone, &k_clone, limit, &m_clone, &o_clone)
        {
            Ok(first) if !first.is_empty() => Ok(first),
            Ok(_) => {
                let short_q: String = q_clone
                    .split_whitespace()
                    .take(3)
                    .collect::<Vec<_>>()
                    .join(" ");
                if !short_q.is_empty() && short_q != q_clone.trim() {
                    search_youtube_once_blocking(
                        &short_q, &q_clone, &k_clone, limit, &m_clone, &o_clone,
                    )
                } else {
                    Ok(Vec::new())
                }
            }
            Err(e) => Err(e),
        }
    })
    .await;

    match res {
        Ok(Ok(items)) => (items, None),
        Ok(Err(e)) => (Vec::new(), Some(e)),
        Err(e) => (Vec::new(), Some(format!("yt-dlp task error: {e}"))),
    }
}

// ── Openverse / Wikimedia / Wikipedia / NASA / Pexels / Pixabay ──────────────

async fn search_openverse_audio(query: &str, is_sfx: bool, limit: usize) -> Vec<ResourceCandidate> {
    let page_size = (limit * 2).min(12);
    let url = format!(
        "https://api.openverse.org/v1/audio/?q={}&page_size={page_size}",
        encode_query_component(query)
    );
    let Ok(data) = fetch_json_safe(&url, &[], 8000).await else {
        return Vec::new();
    };
    let Some(results) = data.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    results
        .iter()
        .filter_map(|r| {
            let u = r.get("url")?.as_str()?;
            if !u.starts_with("http") {
                return None;
            }
            let dur_sec = r.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) / 1000.0;
            if is_sfx {
                if !(dur_sec > 0.3 && dur_sec <= 45.0) {
                    return None;
                }
            } else if !(12.0..=600.0).contains(&dur_sec) {
                return None;
            }
            let id_raw = r.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let source = r
                .get("source")
                .and_then(|v| v.as_str())
                .map(|s| format!("openverse/{s}"))
                .unwrap_or_else(|| "openverse".to_string());
            let license = r
                .get("license")
                .and_then(|v| v.as_str())
                .map(|l| format!("CC-{}", l.to_uppercase()))
                .unwrap_or_else(|| "CC".to_string());
            let tags = r
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|t| {
                            t.get("name")
                                .and_then(|n| n.as_str())
                                .or_else(|| t.as_str())
                                .map(String::from)
                        })
                        .take(5)
                        .collect()
                })
                .unwrap_or_default();
            Some(ResourceCandidate {
                id: format!("ov_a_{}", safe_slice(id_raw, 10)),
                kind: "audio".to_string(),
                title: safe_slice(r.get("title").and_then(|v| v.as_str()).unwrap_or(query).trim(), 90),
                source,
                license,
                creator: r
                    .get("creator")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                duration_sec: Some((dur_sec * 10.0).round() / 10.0),
                width: None,
                height: None,
                download_url: u.to_string(),
                preview_url: Some(u.to_string()),
                thumbnail_url: r
                    .get("thumbnail")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                page_url: Some(
                    r.get("foreign_landing_url")
                        .and_then(|v| v.as_str())
                        .unwrap_or(u)
                        .to_string(),
                ),
                clip_start_sec: None,
                clip_end_sec: None,
                view_count: None,
                channel_verified: None,
                tags,
            })
        })
        .take(limit)
        .collect()
}

async fn search_openverse_images(
    query: &str,
    orientation: &str,
    limit: usize,
) -> Vec<ResourceCandidate> {
    let aspect = if orientation == "portrait" {
        "&aspect_ratio=tall"
    } else {
        "&aspect_ratio=wide"
    };
    let page_size = (limit * 3).min(18);
    let url = format!(
        "https://api.openverse.org/v1/images/?q={}{aspect}&page_size={page_size}",
        encode_query_component(query)
    );
    let Ok(data) = fetch_json_safe(&url, &[], 8000).await else {
        return Vec::new();
    };
    let Some(results) = data.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let allow_graphic = wants_non_photo_graphic(query);
    static SKIP_EXT_RE: OnceLock<Regex> = OnceLock::new();
    let skip_ext = SKIP_EXT_RE.get_or_init(|| Regex::new(r"(?i)\.(svg|gif|ico|bmp)(\?|$)").unwrap());

    results
        .iter()
        .filter_map(|r| {
            let u = r.get("url")?.as_str()?;
            if !u.starts_with("http") || skip_ext.is_match(u) {
                return None;
            }
            let w = r.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let h = r.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if orientation == "portrait" {
                if w < 640 || h < 720 {
                    return None;
                }
            } else if w < 960 || h < 540 {
                return None;
            }
            let title = r.get("title").and_then(|v| v.as_str()).unwrap_or(query);
            if !allow_graphic && is_non_photo_graphic_text(&format!("{title} {u}")) {
                return None;
            }
            let id_raw = r.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let source = r
                .get("source")
                .and_then(|v| v.as_str())
                .map(|s| format!("openverse/{s}"))
                .unwrap_or_else(|| "openverse".to_string());
            let license = r
                .get("license")
                .and_then(|v| v.as_str())
                .map(|l| format!("CC-{}", l.to_uppercase()))
                .unwrap_or_else(|| "CC".to_string());
            Some(ResourceCandidate {
                id: format!("ov_i_{}", safe_slice(id_raw, 10)),
                kind: "photo".to_string(),
                title: safe_slice(title.trim(), 90),
                source,
                license,
                creator: r
                    .get("creator")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                duration_sec: None,
                width: Some(if w > 0 { w } else { 1280 }),
                height: Some(if h > 0 { h } else { 720 }),
                download_url: u.to_string(),
                preview_url: None,
                thumbnail_url: Some(
                    r.get("thumbnail")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(u)
                        .to_string(),
                ),
                page_url: Some(
                    r.get("foreign_landing_url")
                        .and_then(|v| v.as_str())
                        .unwrap_or(u)
                        .to_string(),
                ),
                clip_start_sec: None,
                clip_end_sec: None,
                view_count: None,
                channel_verified: None,
                tags: vec!["openverse".to_string()],
            })
        })
        .take(limit)
        .collect()
}

async fn search_wikimedia_images(query: &str, limit: usize) -> Vec<ResourceCandidate> {
    let gsrlimit = (limit * 3).min(16);
    let url = format!(
        "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch={}&gsrlimit={gsrlimit}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1600&format=json",
        encode_query_component(query)
    );
    let mut data = match fetch_json_safe(&url, &[], 7500).await {
        Ok(d) => d,
        Err(_) => return Vec::new(),
    };
    if data
        .pointer("/error/code")
        .and_then(|v| v.as_str())
        == Some("cirrussearch-too-busy-error")
    {
        tokio::time::sleep(Duration::from_millis(450)).await;
        data = match fetch_json_safe(&url, &[], 7500).await {
            Ok(d) => d,
            Err(_) => return Vec::new(),
        };
    }
    let Some(pages) = data.pointer("/query/pages").and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let allow_graphic = wants_non_photo_graphic(query);
    static HTML_TAG_RE: OnceLock<Regex> = OnceLock::new();
    let html_re = HTML_TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    static EXT_RE: OnceLock<Regex> = OnceLock::new();
    let ext_re = EXT_RE.get_or_init(|| Regex::new(r"(?i)\.[a-z0-9]+$").unwrap());

    pages
        .values()
        .filter_map(|p| {
            let info = p.get("imageinfo")?.as_array()?.first()?;
            let mime = info.get("mime").and_then(|v| v.as_str()).unwrap_or("");
            if !matches!(
                mime.to_lowercase().as_str(),
                "image/jpeg" | "image/png" | "image/webp"
            ) {
                return None;
            }
            let w = info.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let h = info.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if !((w >= 960 && h >= 540) || (w >= 640 && h >= 640)) {
                return None;
            }
            let raw_title = p.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let stripped = raw_title
                .strip_prefix("File:")
                .or_else(|| raw_title.strip_prefix("file:"))
                .unwrap_or(raw_title);
            let clean_title = ext_re.replace(stripped, "").replace('_', " ").trim().to_string();
            if !allow_graphic && is_non_photo_graphic_text(&clean_title) {
                return None;
            }
            let dl = info
                .get("thumburl")
                .or_else(|| info.get("url"))
                .and_then(|v| v.as_str())?
                .to_string();
            let lic_raw = info
                .pointer("/extmetadata/LicenseShortName/value")
                .and_then(|v| v.as_str())
                .unwrap_or("Wikimedia Commons");
            let artist_raw = info
                .pointer("/extmetadata/Artist/value")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let page_id = p
                .get("pageid")
                .and_then(|v| v.as_u64())
                .map(|n| n.to_string())
                .unwrap_or_else(stamp_id);
            Some(ResourceCandidate {
                id: format!("wm_{page_id}"),
                kind: "photo".to_string(),
                title: safe_slice(&clean_title, 90),
                source: "wikimedia".to_string(),
                license: safe_slice(html_re.replace_all(lic_raw, "").trim(), 32),
                creator: {
                    let c = safe_slice(html_re.replace_all(artist_raw, "").trim(), 60);
                    if c.is_empty() { None } else { Some(c) }
                },
                duration_sec: None,
                width: Some(
                    info.get("thumbwidth")
                        .and_then(|v| v.as_u64())
                        .map(|v| v as u32)
                        .unwrap_or(w),
                ),
                height: Some(
                    info.get("thumbheight")
                        .and_then(|v| v.as_u64())
                        .map(|v| v as u32)
                        .unwrap_or(h),
                ),
                download_url: dl.clone(),
                preview_url: None,
                thumbnail_url: Some(dl.clone()),
                page_url: Some(
                    info.get("descriptionurl")
                        .or_else(|| info.get("url"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(&dl)
                        .to_string(),
                ),
                clip_start_sec: None,
                clip_end_sec: None,
                view_count: None,
                channel_verified: None,
                tags: vec!["wikimedia".to_string(), "archival".to_string()],
            })
        })
        .take(limit)
        .collect()
}

async fn search_wikipedia_page_images(query: &str, limit: usize) -> Vec<ResourceCandidate> {
    static SYMBOL_RE: OnceLock<Regex> = OnceLock::new();
    let wants_symbol = SYMBOL_RE
        .get_or_init(|| Regex::new(r"(?i)\b(flag|seal|logo|coat of arms|emblem|map)\b").unwrap())
        .is_match(query);
    static SKIP_SYM_RE: OnceLock<Regex> = OnceLock::new();
    let skip_sym = SKIP_SYM_RE.get_or_init(|| {
        Regex::new(r"(?i)(Flag_of_|Coat_of_arms|Seal_of_|_logo\.|_seal\.|Locator_map|Map_of_)")
            .unwrap()
    });
    static SKIP_EXT_RE: OnceLock<Regex> = OnceLock::new();
    let skip_ext = SKIP_EXT_RE
        .get_or_init(|| Regex::new(r"(?i)\.(svg|gif|webp|tif|tiff)(?:\?|$)").unwrap());
    static CLEAN_RE: OnceLock<Regex> = OnceLock::new();
    let clean_re = CLEAN_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(portrait|archival|archive|historical|history|vintage|old|photo|photograph|picture|image|black and white|b&w|monochrome|president|leader|autumn|winter|summer|spring|street|skyline|landscape|aerial|drone|scenery|view|footage|stock|real|high resolution|hd|4k|cinematic|aesthetic)\b").unwrap()
    });

    let clean_entity = clean_re
        .replace_all(query, " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let short_q = clean_entity
        .split_whitespace()
        .take(4)
        .collect::<Vec<_>>()
        .join(" ");
    let mut queries = Vec::new();
    for cand in [clean_entity, short_q, query.trim().to_string()] {
        if cand.len() >= 2 && !queries.contains(&cand) {
            queries.push(cand);
        }
        if queries.len() >= 2 {
            break;
        }
    }

    let map_pages = |data: &serde_json::Value| -> Vec<ResourceCandidate> {
        let Some(pages) = data.pointer("/query/pages").and_then(|v| v.as_object()) else {
            return Vec::new();
        };
        let mut vals: Vec<&serde_json::Value> = pages.values().collect();
        vals.sort_by_key(|p| p.get("index").and_then(|v| v.as_u64()).unwrap_or(999));
        vals.into_iter()
            .filter_map(|p| {
                let thumb = p.get("thumbnail");
                let orig = p.get("original");
                let url = thumb
                    .and_then(|t| t.get("source"))
                    .or_else(|| orig.and_then(|o| o.get("source")))
                    .and_then(|v| v.as_str())?;
                if skip_ext.is_match(url) || (!wants_symbol && skip_sym.is_match(url)) {
                    return None;
                }
                let w = thumb
                    .and_then(|t| t.get("width"))
                    .or_else(|| orig.and_then(|o| o.get("width")))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as u32;
                let h = thumb
                    .and_then(|t| t.get("height"))
                    .or_else(|| orig.and_then(|o| o.get("height")))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as u32;
                if !((w >= 640 && h >= 380) || (w >= 480 && h >= 480)) {
                    return None;
                }
                let page_id = p
                    .get("pageid")
                    .and_then(|v| v.as_u64())
                    .map(|n| n.to_string())
                    .unwrap_or_default();
                Some(ResourceCandidate {
                    id: format!(
                        "wp_{}",
                        if page_id.is_empty() {
                            stamp_id()
                        } else {
                            page_id.clone()
                        }
                    ),
                    kind: "photo".to_string(),
                    title: safe_slice(
                        p.get("title").and_then(|v| v.as_str()).unwrap_or(query).trim(),
                        90,
                    ),
                    source: "wikipedia".to_string(),
                    license: "Wikimedia / CC".to_string(),
                    creator: Some("Wikipedia Commons".to_string()),
                    duration_sec: None,
                    width: Some(w),
                    height: Some(h),
                    download_url: url.to_string(),
                    preview_url: None,
                    thumbnail_url: Some(url.to_string()),
                    page_url: Some(format!("https://en.wikipedia.org/?curid={page_id}")),
                    clip_start_sec: None,
                    clip_end_sec: None,
                    view_count: None,
                    channel_verified: None,
                    tags: vec!["wikipedia".to_string(), "editorial".to_string()],
                })
            })
            .collect()
    };

    let mut urls = Vec::new();
    for q in &queries {
        urls.push(format!(
            "https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch={}&gsrlimit={}&prop=pageimages&piprop=original|thumbnail&pithumbsize=1600&format=json",
            encode_query_component(q),
            (limit + 4).min(8)
        ));
        urls.push(format!(
            "https://en.wikipedia.org/w/api.php?action=query&generator=prefixsearch&gpssearch={}&gpslimit={}&prop=pageimages&piprop=original|thumbnail&pithumbsize=1600&format=json",
            encode_query_component(q),
            (limit + 2).min(6)
        ));
    }

    let responses = futures_util::future::join_all(
        urls.into_iter()
            .map(|u| async move { fetch_json_safe(&u, &[], 6500).await.ok() }),
    )
    .await;
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for resp in responses.into_iter().flatten() {
        for item in map_pages(&resp) {
            if seen.insert(item.download_url.clone()) {
                out.push(item);
                if out.len() >= limit {
                    return out;
                }
            }
        }
    }
    out
}

async fn search_nasa_images(query: &str, limit: usize) -> Vec<ResourceCandidate> {
    let url = format!(
        "https://images-api.nasa.gov/search?q={}&media_type=image&page_size={}",
        encode_query_component(query),
        (limit * 2).min(12)
    );
    let Ok(data) = fetch_json_safe(&url, &[], 7500).await else {
        return Vec::new();
    };
    let Some(items) = data.pointer("/collection/items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        if out.len() >= limit {
            break;
        }
        let Some(meta) = item
            .get("data")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
        else {
            continue;
        };
        let thumb = item
            .get("links")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|l| l.get("rel").and_then(|r| r.as_str()) == Some("preview"))
                    .and_then(|l| l.get("href"))
                    .and_then(|h| h.as_str())
            })
            .unwrap_or("");
        if thumb.is_empty() {
            continue;
        }
        let mut best_url = thumb.to_string();
        if let Some(href) = item.get("href").and_then(|v| v.as_str()) {
            if let Ok(list_val) = fetch_json_safe(href, &[], 4000).await {
                if let Some(arr) = list_val.as_array() {
                    if let Some(found) = arr
                        .iter()
                        .filter_map(|v| v.as_str())
                        .find(|s| {
                            let l = s.to_lowercase();
                            l.ends_with("~medium.jpg")
                                || l.ends_with("~medium.jpeg")
                                || l.ends_with("~large.jpg")
                                || l.ends_with("~large.jpeg")
                        })
                        .or_else(|| {
                            arr.iter().filter_map(|v| v.as_str()).find(|s| {
                                let l = s.to_lowercase();
                                l.ends_with("~orig.jpg")
                                    || l.ends_with("~orig.jpeg")
                                    || l.ends_with("~orig.png")
                            })
                        })
                    {
                        best_url = found.to_string();
                    }
                }
            }
        }
        let nasa_id = meta.get("nasa_id").and_then(|v| v.as_str()).unwrap_or("");
        out.push(ResourceCandidate {
            id: format!("nasa_i_{}", safe_slug(nasa_id, &out.len().to_string())),
            kind: "photo".to_string(),
            title: safe_slice(
                meta.get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or(query)
                    .trim(),
                90,
            ),
            source: "nasa".to_string(),
            license: "Public Domain (NASA)".to_string(),
            creator: Some(
                meta.get("center")
                    .and_then(|v| v.as_str())
                    .unwrap_or("NASA")
                    .to_string(),
            ),
            duration_sec: None,
            width: Some(1600),
            height: Some(1000),
            download_url: best_url,
            preview_url: None,
            thumbnail_url: Some(thumb.to_string()),
            page_url: Some(format!(
                "https://images.nasa.gov/details/{}",
                encode_query_component(nasa_id)
            )),
            clip_start_sec: None,
            clip_end_sec: None,
            view_count: None,
            channel_verified: None,
            tags: vec!["nasa".to_string(), "space".to_string()],
        });
    }
    out
}

async fn search_nasa_videos(query: &str, limit: usize) -> Vec<ResourceCandidate> {
    let url = format!(
        "https://images-api.nasa.gov/search?q={}&media_type=video&page_size={limit}",
        encode_query_component(query)
    );
    let Ok(data) = fetch_json_safe(&url, &[], 7000).await else {
        return Vec::new();
    };
    let Some(items) = data.pointer("/collection/items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items.iter().take(limit) {
        let Some(meta) = item
            .get("data")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
        else {
            continue;
        };
        let Some(href) = item.get("href").and_then(|v| v.as_str()) else {
            continue;
        };
        let thumb = item
            .get("links")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|l| l.get("rel").and_then(|r| r.as_str()) == Some("preview"))
                    .and_then(|l| l.get("href"))
                    .and_then(|h| h.as_str())
            })
            .unwrap_or("");
        if let Ok(list_val) = fetch_json_safe(href, &[], 5000).await {
            if let Some(arr) = list_val.as_array() {
                let mp4 = arr
                    .iter()
                    .filter_map(|v| v.as_str())
                    .find(|s| {
                        let l = s.to_lowercase();
                        l.ends_with("~medium.mp4") || l.ends_with("~orig.mp4")
                    })
                    .or_else(|| {
                        arr.iter()
                            .filter_map(|v| v.as_str())
                            .find(|s| s.to_lowercase().ends_with(".mp4"))
                    });
                if let Some(mp4_url) = mp4 {
                    let nasa_id = meta.get("nasa_id").and_then(|v| v.as_str()).unwrap_or("");
                    out.push(ResourceCandidate {
                        id: format!("nasa_{}", safe_slug(nasa_id, &out.len().to_string())),
                        kind: "video".to_string(),
                        title: safe_slice(
                            meta.get("title").and_then(|v| v.as_str()).unwrap_or(query),
                            90,
                        ),
                        source: "nasa".to_string(),
                        license: "Public Domain (NASA)".to_string(),
                        creator: Some("NASA".to_string()),
                        duration_sec: Some(15.0),
                        width: None,
                        height: None,
                        download_url: mp4_url.to_string(),
                        preview_url: None,
                        thumbnail_url: if thumb.is_empty() {
                            None
                        } else {
                            Some(thumb.to_string())
                        },
                        page_url: Some(mp4_url.to_string()),
                        clip_start_sec: Some(0.0),
                        clip_end_sec: Some(14.0),
                        view_count: None,
                        channel_verified: None,
                        tags: vec!["nasa".to_string()],
                    });
                }
            }
        }
    }
    out
}

async fn search_pexels(
    query: &str,
    kind: &str,
    orientation: &str,
    api_key: &str,
    limit: usize,
) -> Vec<ResourceCandidate> {
    let key = if !api_key.trim().is_empty() {
        api_key.trim().to_string()
    } else {
        std::env::var("PEXELS_API_KEY").unwrap_or_default().trim().to_string()
    };
    if key.is_empty() {
        return Vec::new();
    }
    let orient = if orientation == "portrait" {
        "portrait"
    } else {
        "landscape"
    };
    let url = if kind == "video" {
        format!(
            "https://api.pexels.com/videos/search?query={}&orientation={orient}&per_page={limit}",
            encode_query_component(query)
        )
    } else {
        format!(
            "https://api.pexels.com/v1/search?query={}&orientation={orient}&per_page={limit}",
            encode_query_component(query)
        )
    };
    let Ok(data) = fetch_json_safe(&url, &[("Authorization", &key)], 8000).await else {
        return Vec::new();
    };
    if kind == "video" {
        let Some(videos) = data.get("videos").and_then(|v| v.as_array()) else {
            return Vec::new();
        };
        return videos
            .iter()
            .filter_map(|v| {
                let files: Vec<&serde_json::Value> = v
                    .get("video_files")
                    .and_then(|f| f.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter(|f| {
                                f.get("link").and_then(|l| l.as_str()).is_some()
                                    && f.get("file_type").and_then(|t| t.as_str())
                                        == Some("video/mp4")
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let short_side = |f: &&serde_json::Value| -> u64 {
                    let w = f.get("width").and_then(|x| x.as_u64()).unwrap_or(0);
                    let h = f.get("height").and_then(|x| x.as_u64()).unwrap_or(0);
                    w.min(h)
                };
                let pick = files
                    .iter()
                    .filter(|f| {
                        let s = short_side(f);
                        s > 0 && s <= 1080
                    })
                    .max_by_key(|f| short_side(f))
                    .or_else(|| files.first())?;
                let link = pick.get("link")?.as_str()?;
                let id = v.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
                Some(ResourceCandidate {
                    id: format!("pexels_v_{id}"),
                    kind: "video".to_string(),
                    title: format!("{query} — Pexels #{id}"),
                    source: "pexels".to_string(),
                    license: "Pexels Free License".to_string(),
                    creator: v
                        .pointer("/user/name")
                        .and_then(|x| x.as_str())
                        .map(String::from),
                    duration_sec: Some(v.get("duration").and_then(|x| x.as_f64()).unwrap_or(10.0)),
                    width: Some(
                        pick.get("width")
                            .or_else(|| v.get("width"))
                            .and_then(|x| x.as_u64())
                            .unwrap_or(1920) as u32,
                    ),
                    height: Some(
                        pick.get("height")
                            .or_else(|| v.get("height"))
                            .and_then(|x| x.as_u64())
                            .unwrap_or(1080) as u32,
                    ),
                    download_url: link.to_string(),
                    preview_url: None,
                    thumbnail_url: v.get("image").and_then(|x| x.as_str()).map(String::from),
                    page_url: Some(
                        v.get("url")
                            .and_then(|x| x.as_str())
                            .unwrap_or(link)
                            .to_string(),
                    ),
                    clip_start_sec: None,
                    clip_end_sec: None,
                    view_count: None,
                    channel_verified: None,
                    tags: vec!["pexels".to_string(), "stock".to_string()],
                })
            })
            .collect();
    }
    let Some(photos) = data.get("photos").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    photos
        .iter()
        .filter_map(|p| {
            let dl = p
                .pointer("/src/large2x")
                .or_else(|| p.pointer("/src/large"))
                .or_else(|| p.pointer("/src/original"))
                .and_then(|x| x.as_str())?;
            let id = p.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            Some(ResourceCandidate {
                id: format!("pexels_p_{id}"),
                kind: "photo".to_string(),
                title: safe_slice(p.get("alt").and_then(|x| x.as_str()).unwrap_or(query), 90),
                source: "pexels".to_string(),
                license: "Pexels Free License".to_string(),
                creator: p
                    .get("photographer")
                    .and_then(|x| x.as_str())
                    .map(String::from),
                duration_sec: None,
                width: Some(p.get("width").and_then(|x| x.as_u64()).unwrap_or(1920) as u32),
                height: Some(p.get("height").and_then(|x| x.as_u64()).unwrap_or(1080) as u32),
                download_url: dl.to_string(),
                preview_url: None,
                thumbnail_url: p
                    .pointer("/src/medium")
                    .or_else(|| p.pointer("/src/small"))
                    .and_then(|x| x.as_str())
                    .map(String::from),
                page_url: p.get("url").and_then(|x| x.as_str()).map(String::from),
                clip_start_sec: None,
                clip_end_sec: None,
                view_count: None,
                channel_verified: None,
                tags: vec!["pexels".to_string(), "stock".to_string()],
            })
        })
        .collect()
}

async fn search_pixabay(
    query: &str,
    kind: &str,
    api_key: &str,
    limit: usize,
) -> Vec<ResourceCandidate> {
    let key = if !api_key.trim().is_empty() {
        api_key.trim().to_string()
    } else {
        std::env::var("PIXABAY_API_KEY").unwrap_or_default().trim().to_string()
    };
    if key.is_empty() {
        return Vec::new();
    }
    let url = if kind == "video" {
        format!(
            "https://pixabay.com/api/videos/?key={}&q={}&per_page={limit}",
            encode_query_component(&key),
            encode_query_component(query)
        )
    } else {
        format!(
            "https://pixabay.com/api/?key={}&q={}&image_type=photo&per_page={limit}",
            encode_query_component(&key),
            encode_query_component(query)
        )
    };
    let Ok(data) = fetch_json_safe(&url, &[], 8000).await else {
        return Vec::new();
    };
    let Some(hits) = data.get("hits").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    if kind == "video" {
        return hits
            .iter()
            .filter_map(|h| {
                let vid = h
                    .pointer("/videos/large")
                    .filter(|v| v.get("url").and_then(|u| u.as_str()).is_some_and(|s| !s.is_empty()))
                    .or_else(|| h.pointer("/videos/medium"))
                    .or_else(|| h.pointer("/videos/small"))?;
                let dl = vid.get("url")?.as_str()?;
                let id = h.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
                Some(ResourceCandidate {
                    id: format!("pixabay_v_{id}"),
                    kind: "video".to_string(),
                    title: safe_slice(h.get("tags").and_then(|x| x.as_str()).unwrap_or(query), 90),
                    source: "pixabay".to_string(),
                    license: "Pixabay Free License".to_string(),
                    creator: h.get("user").and_then(|x| x.as_str()).map(String::from),
                    duration_sec: Some(h.get("duration").and_then(|x| x.as_f64()).unwrap_or(12.0)),
                    width: Some(vid.get("width").and_then(|x| x.as_u64()).unwrap_or(1280) as u32),
                    height: Some(vid.get("height").and_then(|x| x.as_u64()).unwrap_or(720) as u32),
                    download_url: dl.to_string(),
                    preview_url: None,
                    thumbnail_url: vid
                        .get("thumbnail")
                        .and_then(|x| x.as_str())
                        .map(String::from),
                    page_url: Some(
                        h.get("pageURL")
                            .and_then(|x| x.as_str())
                            .unwrap_or(dl)
                            .to_string(),
                    ),
                    clip_start_sec: None,
                    clip_end_sec: None,
                    view_count: None,
                    channel_verified: None,
                    tags: vec!["pixabay".to_string(), "stock".to_string()],
                })
            })
            .collect();
    }
    hits.iter()
        .filter_map(|h| {
            let dl = h
                .get("largeImageURL")
                .or_else(|| h.get("webformatURL"))
                .and_then(|x| x.as_str())?;
            let id = h.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            Some(ResourceCandidate {
                id: format!("pixabay_p_{id}"),
                kind: "photo".to_string(),
                title: safe_slice(h.get("tags").and_then(|x| x.as_str()).unwrap_or(query), 90),
                source: "pixabay".to_string(),
                license: "Pixabay Free License".to_string(),
                creator: h.get("user").and_then(|x| x.as_str()).map(String::from),
                duration_sec: None,
                width: Some(
                    h.get("imageWidth").and_then(|x| x.as_u64()).unwrap_or(1920) as u32,
                ),
                height: Some(
                    h.get("imageHeight")
                        .and_then(|x| x.as_u64())
                        .unwrap_or(1080) as u32,
                ),
                download_url: dl.to_string(),
                preview_url: None,
                thumbnail_url: h
                    .get("previewURL")
                    .or_else(|| h.get("webformatURL"))
                    .and_then(|x| x.as_str())
                    .map(String::from),
                page_url: h.get("pageURL").and_then(|x| x.as_str()).map(String::from),
                clip_start_sec: None,
                clip_end_sec: None,
                view_count: None,
                channel_verified: None,
                tags: vec!["pixabay".to_string(), "stock".to_string()],
            })
        })
        .collect()
}

// ── Public Tauri Command Implementations ─────────────────────────────────────

pub async fn search_online_resources_impl(
    kind: String,
    query: String,
    orientation: String,
    limit: usize,
    search_mode: String,
    pexels_key: String,
    pixabay_key: String,
) -> Result<SearchOnlineResourcesResponse, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(SearchOnlineResourcesResponse {
            ok: true,
            query: String::new(),
            kind,
            search_mode: "stock_broll".to_string(),
            candidates: Vec::new(),
        });
    }
    let cap = limit.clamp(2, 12);
    let resolved_mode = infer_resource_search_mode(&q, &kind, &search_mode);
    static SPACE_RE: OnceLock<Regex> = OnceLock::new();
    let wants_space = SPACE_RE
        .get_or_init(|| {
            Regex::new(r"(?i)space|earth|planet|nasa|rocket|orbit|galaxy|cosmos|satellite|moon|mars|jupiter|ganymede|mercury|saturn|europa|io|callisto|crater|nebula|solar\s*system|astronomy|hubble|james\s*webb|galileo|juno|太空|宇宙|地球|火箭|星球|木卫|木星|水星|撞击坑|星云|太阳系").unwrap()
        })
        .is_match(&q);

    let mut yt_err: Option<String> = None;
    let batches: Vec<Vec<ResourceCandidate>> = if kind == "audio_bgm" || kind == "audio" {
        let (yt_res, ov_res) = tokio::join!(
            search_youtube_with_yt_dlp(
                q.clone(),
                "audio_bgm".to_string(),
                cap,
                resolved_mode.clone(),
                orientation.clone()
            ),
            search_openverse_audio(&q, false, ((cap as f64 * 0.35).floor() as usize).max(2)),
        );
        yt_err = yt_res.1;
        vec![yt_res.0, ov_res]
    } else if kind == "audio_sfx" {
        let (ov_res, yt_res) = tokio::join!(
            search_openverse_audio(&q, true, cap),
            search_youtube_with_yt_dlp(
                q.clone(),
                "audio_sfx".to_string(),
                (cap / 2).max(2),
                "stock_broll".to_string(),
                orientation.clone()
            ),
        );
        yt_err = yt_res.1;
        vec![ov_res, yt_res.0]
    } else if kind == "photo" {
        if resolved_mode == "named_subject" {
            let (nasa, wp, wm, ov) = tokio::join!(
                async {
                    if wants_space {
                        search_nasa_images(&q, ((cap as f64 * 0.7).ceil() as usize).max(2)).await
                    } else {
                        Vec::new()
                    }
                },
                search_wikipedia_page_images(&q, ((cap as f64 * 0.7).ceil() as usize).max(2)),
                search_wikimedia_images(&q, ((cap as f64 * 0.6).ceil() as usize).max(2)),
                search_openverse_images(
                    &q,
                    &orientation,
                    ((cap as f64 * 0.5).ceil() as usize).max(2)
                ),
            );
            vec![nasa, wp, wm, ov]
        } else {
            let (nasa, px, pb, wp, wm, ov) = tokio::join!(
                async {
                    if wants_space {
                        search_nasa_images(&q, ((cap as f64 * 0.7).ceil() as usize).max(2)).await
                    } else {
                        Vec::new()
                    }
                },
                search_pexels(
                    &q,
                    "photo",
                    &orientation,
                    &pexels_key,
                    ((cap as f64 * 0.5).ceil() as usize).max(2)
                ),
                search_pixabay(
                    &q,
                    "photo",
                    &pixabay_key,
                    ((cap as f64 * 0.5).ceil() as usize).max(2)
                ),
                search_wikipedia_page_images(&q, ((cap as f64 * 0.6).ceil() as usize).max(2)),
                search_wikimedia_images(&q, ((cap as f64 * 0.6).ceil() as usize).max(2)),
                search_openverse_images(
                    &q,
                    &orientation,
                    ((cap as f64 * 0.5).ceil() as usize).max(2)
                ),
            );
            vec![nasa, px, pb, wp, wm, ov]
        }
    } else if resolved_mode == "named_subject" {
        let (nasa, yt_res) = tokio::join!(
            async {
                if wants_space {
                    search_nasa_videos(&q, 4).await
                } else {
                    Vec::new()
                }
            },
            search_youtube_with_yt_dlp(
                q.clone(),
                "video".to_string(),
                cap,
                "named_subject".to_string(),
                orientation.clone()
            ),
        );
        yt_err = yt_res.1;
        vec![nasa, yt_res.0]
    } else {
        let (nasa, px, pb, yt_res) = tokio::join!(
            async {
                if wants_space {
                    search_nasa_videos(&q, 4).await
                } else {
                    Vec::new()
                }
            },
            search_pexels(
                &q,
                "video",
                &orientation,
                &pexels_key,
                ((cap as f64 * 0.5).ceil() as usize).max(2)
            ),
            search_pixabay(
                &q,
                "video",
                &pixabay_key,
                ((cap as f64 * 0.5).ceil() as usize).max(2)
            ),
            search_youtube_with_yt_dlp(
                q.clone(),
                "video".to_string(),
                cap,
                "stock_broll".to_string(),
                orientation.clone()
            ),
        );
        yt_err = yt_res.1;
        vec![nasa, px, pb, yt_res.0]
    };

    // Interleave results across providers with URL deduplication
    let mut merged = Vec::new();
    let mut seen = HashSet::new();
    let max_len = batches.iter().map(|b| b.len()).max().unwrap_or(0);
    for i in 0..max_len {
        for batch in &batches {
            if let Some(item) = batch.get(i) {
                if !item.download_url.is_empty() && seen.insert(item.download_url.clone()) {
                    merged.push(item.clone());
                    if merged.len() >= cap {
                        break;
                    }
                }
            }
        }
        if merged.len() >= cap {
            break;
        }
    }

    // Surface missing yt-dlp explicitly when zero candidates were found and yt-dlp was not installed
    if merged.is_empty() {
        if let Some(err) = yt_err {
            if err.contains("yt-dlp is not installed") {
                return Err(err);
            }
        }
    }

    Ok(SearchOnlineResourcesResponse {
        ok: true,
        query: q,
        kind,
        search_mode: resolved_mode,
        candidates: merged,
    })
}

fn detect_image_mime(buf: &[u8]) -> Option<&'static str> {
    if buf.len() < 12 {
        return None;
    }
    if buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
        return Some("image/jpeg");
    }
    if buf[0] == 0x89 && buf[1] == 0x50 && buf[2] == 0x4e && buf[3] == 0x47 {
        return Some("image/png");
    }
    if &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

pub async fn fetch_candidate_thumbnails_impl(
    urls: Vec<String>,
) -> Result<FetchThumbnailsResponse, String> {
    let mut unique = Vec::new();
    let mut seen = HashSet::new();
    for raw in urls {
        let u = raw.trim().to_string();
        if (u.starts_with("http://") || u.starts_with("https://")) && seen.insert(u.clone()) {
            unique.push(u);
            if unique.len() >= 6 {
                break;
            }
        }
    }

    let futs = unique.into_iter().map(|u| async move {
        let res = safe_http_get(&u, &[], Duration::from_millis(4500), 600 * 1024).await;
        match res {
            Ok((bytes, ct)) => {
                let ct_base = ct.split(';').next().unwrap_or("").trim().to_lowercase();
                if !matches!(
                    ct_base.as_str(),
                    "image/jpeg" | "image/jpg" | "image/png" | "image/webp" | ""
                ) {
                    return None;
                }
                if bytes.len() < 512 {
                    return None;
                }
                let mime = detect_image_mime(&bytes)?;
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                Some((u, format!("data:{mime};base64,{b64}")))
            }
            Err(_) => None,
        }
    });

    let results = futures_util::future::join_all(futs).await;
    let thumbnails = results.into_iter().flatten().collect();
    Ok(FetchThumbnailsResponse {
        ok: true,
        thumbnails,
    })
}

// ── Smart Clip Window Selection & Video/Audio/Photo Import ──────────────────

#[derive(Debug, Clone)]
pub struct ClipWindow {
    pub start_sec: f64,
    pub end_sec: Option<f64>,
}

pub fn choose_smart_clip_window(
    info: &serde_json::Value,
    role_hint: &str,
    target_len_sec: f64,
) -> ClipWindow {
    let dur = info.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if dur <= 22.0 {
        return ClipWindow {
            start_sec: 0.0,
            end_sec: if dur > 0.0 { Some(dur) } else { None },
        };
    }
    let clip_len = target_len_sec.min((dur * 0.45).max(10.0));

    // 1. Chapter title match
    let hint_tokens = tokenize_query(role_hint, true);
    static SKIP_CHAP_RE: OnceLock<Regex> = OnceLock::new();
    let skip_chap = SKIP_CHAP_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(intro|logo|credits|outro|subscribe|sponsor|disclaimer)\b").unwrap()
    });
    if let Some(chapters) = info.get("chapters").and_then(|v| v.as_array()) {
        if !hint_tokens.is_empty() {
            let mut best: Option<(f64, f64, usize)> = None;
            for ch in chapters {
                let title = ch
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let Some(ch_st) = ch.get("start_time").and_then(|v| v.as_f64()) else {
                    continue;
                };
                if title.is_empty() || skip_chap.is_match(&title) {
                    continue;
                }
                let ch_en = ch
                    .get("end_time")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(dur);
                if ch_en - ch_st < 6.0 {
                    continue;
                }
                let hits = hint_tokens
                    .iter()
                    .filter(|t| title.contains(t.as_str()))
                    .count();
                if hits > best.map(|b| b.2).unwrap_or(0) {
                    best = Some((ch_st, ch_en, hits));
                }
            }
            if let Some((ch_st, ch_en, _)) = best {
                let st = (ch_st + 2.0).max(0.0).min((dur - clip_len).max(0.0));
                let en = ch_en.min(st + clip_len).max(st + 6.0).min(dur);
                return ClipWindow {
                    start_sec: (st * 10.0).round() / 10.0,
                    end_sec: Some((en * 10.0).round() / 10.0),
                };
            }
        }
    }

    // 2. YouTube Most Replayed heatmap peak
    if let Some(heatmap) = info.get("heatmap").and_then(|v| v.as_array()) {
        if heatmap.len() >= 4 {
            let safe_min = (dur * 0.08).max(6.0);
            let safe_max = (dur * 0.88).max(safe_min + 6.0);
            let mut best: Option<(f64, f64, f64)> = None;
            for seg in heatmap {
                let Some(st) = seg.get("start_time").and_then(|v| v.as_f64()) else {
                    continue;
                };
                let Some(val) = seg.get("value").and_then(|v| v.as_f64()) else {
                    continue;
                };
                if st < safe_min || st > safe_max {
                    continue;
                }
                if val > best.map(|b| b.2).unwrap_or(-1.0) {
                    let en = seg.get("end_time").and_then(|v| v.as_f64()).unwrap_or(st);
                    best = Some((st, en, val));
                }
            }
            if let Some((seg_st, seg_en, val)) = best {
                if val >= 0.35 {
                    let mid = (seg_st + seg_en) / 2.0;
                    let st = (mid - clip_len * 0.35)
                        .max(safe_min)
                        .min((dur - clip_len).max(0.0));
                    let en = (st + clip_len).min(dur);
                    return ClipWindow {
                        start_sec: (st * 10.0).round() / 10.0,
                        end_sec: Some((en * 10.0).round() / 10.0),
                    };
                }
            }
        }
    }

    // 3. Golden-third fallback
    let st = if dur > 45.0 {
        (dur * 0.22).max(12.0).min((dur - clip_len).max(0.0))
    } else {
        6.0_f64.min((dur - clip_len).max(0.0))
    };
    let en = (st + clip_len).min(dur);
    ClipWindow {
        start_sec: (st * 10.0).round() / 10.0,
        end_sec: Some((en * 10.0).round() / 10.0),
    }
}

pub fn choose_smart_clip_windows(
    info: &serde_json::Value,
    role_hint: &str,
    total_len_sec: f64,
) -> Vec<ClipWindow> {
    let dur = info.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if dur < MULTI_WINDOW_MIN_SOURCE_SEC {
        return vec![choose_smart_clip_window(info, role_hint, total_len_sec)];
    }
    let half = (total_len_sec / 2.0).max(10.0);
    let primary = choose_smart_clip_window(info, role_hint, half);
    let min_gap = 20.0;
    let overlaps = |st: f64| -> bool {
        st < primary.end_sec.unwrap_or(0.0) + min_gap && st + half > primary.start_sec - min_gap
    };
    let safe_min = (dur * 0.08).max(6.0);
    let safe_max = (dur * 0.88 - half).max(safe_min);

    let mut second_start: Option<f64> = None;
    if let Some(heatmap) = info.get("heatmap").and_then(|v| v.as_array()) {
        let mut peaks: Vec<(f64, f64, f64)> = heatmap
            .iter()
            .filter_map(|seg| {
                let st = seg.get("start_time")?.as_f64()?;
                let val = seg.get("value")?.as_f64()?;
                if val < 0.3 {
                    return None;
                }
                let en = seg.get("end_time").and_then(|v| v.as_f64()).unwrap_or(st);
                Some((st, en, val))
            })
            .collect();
        peaks.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
        for (pst, pen, _) in peaks {
            let mid = (pst + pen) / 2.0;
            let st = (mid - half * 0.35).clamp(safe_min, safe_max);
            if !overlaps(st) {
                second_start = Some(st);
                break;
            }
        }
    }
    if second_start.is_none() {
        for frac in [0.62, 0.40, 0.75] {
            let st = (dur * frac).clamp(safe_min, safe_max);
            if !overlaps(st) {
                second_start = Some(st);
                break;
            }
        }
    }
    let Some(s2) = second_start else {
        return vec![choose_smart_clip_window(info, role_hint, total_len_sec)];
    };
    let second = ClipWindow {
        start_sec: (s2 * 10.0).round() / 10.0,
        end_sec: Some(((s2 + half).min(dur) * 10.0).round() / 10.0),
    };
    let mut out = vec![primary, second];
    out.sort_by(|a, b| {
        a.start_sec
            .partial_cmp(&b.start_sec)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out
}

fn normalize_video_to_h264(local_video_path: &Path) {
    let mut probe = Command::new("ffprobe");
    probe.args([
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,pix_fmt",
        "-of",
        "csv=p=0",
        &local_video_path.to_string_lossy(),
    ]);
    let Ok(out) = run_command_with_timeout(probe, Duration::from_secs(10), 64 * 1024) else {
        return;
    };
    let info = String::from_utf8_lossy(&out.stdout).trim().to_lowercase();
    if info.starts_with("h264,yuv420p") {
        return;
    }
    let tmp_path = local_video_path.with_extension("h264.mp4");
    let mut ff = Command::new("ffmpeg");
    ff.args([
        "-y",
        "-loglevel",
        "error",
        "-i",
        &local_video_path.to_string_lossy(),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-colorspace",
        "bt709",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        &tmp_path.to_string_lossy(),
    ]);
    if let Ok(r) = run_command_with_timeout(ff, Duration::from_secs(90), 256 * 1024) {
        if r.status.success() && tmp_path.exists() {
            let _ = fs::rename(&tmp_path, local_video_path);
            return;
        }
    }
    let _ = fs::remove_file(&tmp_path);
}

fn build_yt_dlp_video_args(
    clean_url: &str,
    out_path: &Path,
    section: Option<&ClipWindow>,
) -> Vec<String> {
    let mut args = vec![
        "--no-playlist".to_string(),
        "--no-warnings".to_string(),
        "-f".to_string(),
        "bv*[vcodec!*=av01]+ba/bv*+ba/b".to_string(),
        "-S".to_string(),
        "res:1080,fps".to_string(),
        "--merge-output-format".to_string(),
        "mp4".to_string(),
        "-o".to_string(),
        out_path.to_string_lossy().to_string(),
    ];
    if is_bilibili_url(clean_url) {
        args.push("--referer".to_string());
        args.push("https://www.bilibili.com/".to_string());
        args.push("--user-agent".to_string());
        args.push(USER_AGENT.to_string());
    }
    if let Some(sec) = section {
        if let Some(end_sec) = sec.end_sec {
            args.push("--download-sections".to_string());
            args.push(format!(
                "*{}-{}",
                format_section_time(sec.start_sec),
                format_section_time(end_sec)
            ));
            args.push("--force-keyframes-at-cuts".to_string());
        }
    }
    args.push("--".to_string());
    args.push(clean_url.to_string());
    args
}

pub async fn import_online_resource_impl(
    params: ImportOnlineResourceParams,
) -> Result<ImportOnlineResourceResponse, String> {
    let pdir = validate_safe_project_dir(&params.project_dir, true)?;
    let parsed = validate_safe_outbound_url_rust(&params.url)?;
    let clean_url = parsed.to_string();

    let upload_dir = pdir.join("uploads");
    let proxy_dir = pdir.join("proxies");
    fs::create_dir_all(&upload_dir).map_err(|e| format!("Failed creating uploads dir: {e}"))?;
    fs::create_dir_all(&proxy_dir).map_err(|e| format!("Failed creating proxies dir: {e}"))?;

    let has_range = matches!(
        (params.start_sec, params.end_sec),
        (Some(s), Some(e)) if s.is_finite() && e.is_finite() && e > s
    );
    let clip_start = if has_range {
        Some(params.start_sec.unwrap_or(0.0).max(0.0))
    } else {
        None
    };
    let clip_end = if has_range {
        Some(params.end_sec.unwrap_or(0.0).max(clip_start.unwrap_or(0.0) + 1.0))
    } else {
        None
    };

    let raw_kind = params.kind.as_deref().unwrap_or("auto");
    let resolved_kind = match raw_kind {
        "audio" | "audio_bgm" | "audio_sfx" => "audio",
        "photo" => "photo",
        "video" => "video",
        _ => {
            let lower_path = parsed.path().to_lowercase();
            if [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac"]
                .iter()
                .any(|e| lower_path.ends_with(e))
            {
                "audio"
            } else if [".jpg", ".jpeg", ".png", ".webp", ".gif"]
                .iter()
                .any(|e| lower_path.ends_with(e))
            {
                "photo"
            } else {
                "video"
            }
        }
    };

    let stamp = stamp_id();
    let title_input = params.title.clone().unwrap_or_default();
    let path_base = parsed
        .path_segments()
        .and_then(|mut s| s.next_back())
        .unwrap_or(resolved_kind);
    let slug = safe_slug(
        if title_input.trim().is_empty() {
            path_base
        } else {
            &title_input
        },
        resolved_kind,
    );
    let source = params
        .source
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "online".to_string());
    let creator = params.creator.clone().filter(|s| !s.trim().is_empty());
    let license = params.license.clone().filter(|s| !s.trim().is_empty());
    let page_url = params
        .page_url
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| clean_url.clone());

    let make_attribution = |resolved_title: &str| MediaAttribution {
        source: source.clone(),
        title: Some(safe_slice(
            if resolved_title.trim().is_empty() {
                &slug
            } else {
                resolved_title
            },
            120,
        )),
        creator: creator.as_ref().map(|c| safe_slice(c, 80)),
        license: license.as_ref().map(|l| safe_slice(l, 60)),
        url: Some(safe_slice(&page_url, 300)),
    };

    // ── 1. AUDIO IMPORT ──────────────────────────────────────────────────────
    if resolved_kind == "audio" {
        let local_audio_path: PathBuf = if is_yt_dlp_platform_url(&clean_url) {
            let out_tpl = upload_dir.join(format!("{slug}_{stamp}.%(ext)s"));
            let url_c = clean_url.clone();
            tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
                let mut args = vec![
                    "--no-playlist".to_string(),
                    "--no-warnings".to_string(),
                    "-x".to_string(),
                    "--audio-format".to_string(),
                    "mp3".to_string(),
                    "--audio-quality".to_string(),
                    "2".to_string(),
                    "--print".to_string(),
                    "after_move:filepath".to_string(),
                    "-o".to_string(),
                    out_tpl.to_string_lossy().to_string(),
                ];
                if is_bilibili_url(&url_c) {
                    args.push("--referer".to_string());
                    args.push("https://www.bilibili.com/".to_string());
                    args.push("--user-agent".to_string());
                    args.push(USER_AGENT.to_string());
                }
                if let (Some(st), Some(en)) = (clip_start, clip_end) {
                    args.push("--download-sections".to_string());
                    args.push(format!("*{}-{}", format_section_time(st), format_section_time(en)));
                } else {
                    args.push("--download-sections".to_string());
                    args.push("*0:00-2:30".to_string());
                }
                args.push("--".to_string());
                args.push(url_c);

                let mut cmd = Command::new("yt-dlp");
                cmd.args(&args);
                let out = run_command_with_timeout(cmd, Duration::from_secs(75), 10 * 1024 * 1024)
                    .map_err(|e| match e {
                        TimedCmdError::NotFound => "yt-dlp is not installed.".to_string(),
                        TimedCmdError::Timeout(s) => format!("Audio download timed out after {s}s"),
                        TimedCmdError::Io(m) => format!("Audio download failed: {m}"),
                    })?;
                if !out.status.success() {
                    let msg = String::from_utf8_lossy(&out.stderr);
                    return Err(format!("Audio download failed: {}", safe_slice(msg.trim(), 220)));
                }
                let path_str = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(str::trim)
                    .rfind(|l| !l.is_empty())
                    .ok_or_else(|| "yt-dlp did not report output audio file".to_string())?
                    .to_string();
                Ok(PathBuf::from(path_str))
            })
            .await
            .map_err(|e| format!("Audio download task panicked: {e}"))??
        } else {
            let ext = parsed
                .path()
                .rsplit('.')
                .next()
                .map(|e| e.to_lowercase())
                .filter(|e| matches!(e.as_str(), "mp3" | "wav" | "m4a" | "ogg" | "flac" | "aac"))
                .unwrap_or_else(|| "mp3".to_string());
            let mut dst = upload_dir.join(format!("{slug}_{stamp}.{ext}"));
            let extra_headers = if is_bilibili_url(&clean_url) {
                vec![("Referer", "https://www.bilibili.com/")]
            } else {
                Vec::new()
            };
            let (bytes, _) = safe_http_get(
                &clean_url,
                &extra_headers,
                Duration::from_secs(45),
                40 * 1024 * 1024,
            )
            .await?;
            if bytes.is_empty() {
                return Err("Downloaded empty audio file".to_string());
            }
            fs::write(&dst, &bytes).map_err(|e| format!("Failed saving audio: {e}"))?;
            if let (Some(st), Some(en)) = (clip_start, clip_end) {
                let trimmed = upload_dir.join(format!("{slug}_{stamp}_trim.mp3"));
                let mut ff = Command::new("ffmpeg");
                ff.args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-ss",
                    &st.to_string(),
                    "-to",
                    &en.to_string(),
                    "-i",
                    &dst.to_string_lossy(),
                    "-c:a",
                    "libmp3lame",
                    "-b:a",
                    "192k",
                    &trimmed.to_string_lossy(),
                ]);
                let res = run_command_with_timeout(ff, Duration::from_secs(30), 256 * 1024)
                    .map_err(|e| format!("ffmpeg trim failed: {e:?}"))?;
                if res.status.success() && trimmed.exists() {
                    let _ = fs::remove_file(&dst);
                    dst = trimmed;
                }
            }
            dst
        };

        if !local_audio_path.exists() {
            return Err("Audio file could not be saved locally.".to_string());
        }

        let pdir_c = pdir.clone();
        let src_c = source.clone();
        let lic_c = license.clone();
        let title_c = title_input.clone();
        let attr = make_attribution(&title_input);
        return tokio::task::spawn_blocking(move || {
            with_project_lock(&pdir_c, || {
                let mut proj = load_project(&pdir_c).map_err(|e| e.to_string())?;
                let added = ingest_media_batch(&mut proj, &[(local_audio_path, MediaKind::Audio, None)])
                    .map_err(|e| e.to_string())?
                    .into_iter()
                    .next()
                    .ok_or_else(|| "Failed to analyze downloaded audio".to_string())?;
                let asset_id = added.id.clone();
                if let Some(target) = proj.assets.iter_mut().find(|a| a.id == asset_id) {
                    target.attribution = Some(attr);
                    let display = if title_c.trim().is_empty() {
                        target.filename.clone()
                    } else {
                        title_c
                    };
                    target.signals.visual_caption = Some(format!(
                        "{display} ({src_c}{})",
                        lic_c.map(|l| format!(" · {l}")).unwrap_or_default()
                    ));
                    for tag in ["sourced", src_c.as_str(), "audio"] {
                        if !target.signals.tags.iter().any(|t| t == tag) {
                            target.signals.tags.push(tag.to_string());
                        }
                    }
                }
                save_project(&proj).map_err(|e| e.to_string())?;
                let final_asset = proj
                    .assets
                    .iter()
                    .find(|a| a.id == asset_id)
                    .cloned()
                    .unwrap_or(added);
                Ok(ImportOnlineResourceResponse {
                    ok: true,
                    asset: final_asset,
                    project: proj,
                })
            })
        })
        .await
        .map_err(|e| format!("Audio ingest task panicked: {e}"))?;
    }

    // ── 2. PHOTO IMPORT ──────────────────────────────────────────────────────
    if resolved_kind == "photo" {
        let raw_path = upload_dir.join(format!("p_{slug}_{stamp}.img"));
        let (bytes, _) =
            safe_http_get(&clean_url, &[], Duration::from_secs(30), 25 * 1024 * 1024).await?;
        if bytes.is_empty() {
            return Err("Downloaded empty image file".to_string());
        }
        fs::write(&raw_path, &bytes).map_err(|e| format!("Failed saving image: {e}"))?;

        let normalized_jpg = upload_dir.join(format!("p_{slug}_{stamp}.jpg"));
        let raw_c = raw_path.clone();
        let norm_c = normalized_jpg.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut ff = Command::new("ffmpeg");
            ff.args([
                "-y",
                "-loglevel",
                "error",
                "-i",
                &raw_c.to_string_lossy(),
                "-vf",
                "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease",
                "-frames:v",
                "1",
                "-q:v",
                "2",
                &norm_c.to_string_lossy(),
            ]);
            let out = run_command_with_timeout(ff, Duration::from_secs(20), 256 * 1024)
                .map_err(|e| format!("Image conversion failed: {e:?}"))?;
            let _ = fs::remove_file(&raw_c);
            if !out.status.success() || !norm_c.exists() {
                return Err(format!(
                    "Image conversion failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("Photo conversion panicked: {e}"))??;

        let pdir_c = pdir.clone();
        let src_c = source.clone();
        let slug_c = slug.clone();
        let attr = make_attribution(&title_input);
        return tokio::task::spawn_blocking(move || {
            with_project_lock(&pdir_c, || {
                let mut proj = load_project(&pdir_c).map_err(|e| e.to_string())?;
                let added = ingest_media_batch(
                    &mut proj,
                    &[(normalized_jpg, MediaKind::Photo, Some(format!("{slug_c}.jpg")))],
                )
                .map_err(|e| e.to_string())?
                .into_iter()
                .next()
                .ok_or_else(|| "Failed to ingest downloaded photo".to_string())?;
                let asset_id = added.id.clone();
                if let Some(target) = proj.assets.iter_mut().find(|a| a.id == asset_id) {
                    target.attribution = Some(attr);
                    for tag in ["sourced", src_c.as_str(), "photo"] {
                        if !target.signals.tags.iter().any(|t| t == tag) {
                            target.signals.tags.push(tag.to_string());
                        }
                    }
                }
                save_project(&proj).map_err(|e| e.to_string())?;
                let final_asset = proj
                    .assets
                    .iter()
                    .find(|a| a.id == asset_id)
                    .cloned()
                    .unwrap_or(added);
                Ok(ImportOnlineResourceResponse {
                    ok: true,
                    asset: final_asset,
                    project: proj,
                })
            })
        })
        .await
        .map_err(|e| format!("Photo ingest task panicked: {e}"))?;
    }

    // ── 3. VIDEO IMPORT ──────────────────────────────────────────────────────
    let local_video_path = upload_dir.join(format!("v_{slug}_{stamp}.mp4"));
    let mut final_title = title_input.clone();

    if is_yt_dlp_platform_url(&clean_url) {
        let url_c = clean_url.clone();
        let role_hint = params.role_hint.clone().unwrap_or_default();
        let title_init = final_title.clone();
        let (sections, resolved_title) =
            tokio::task::spawn_blocking(move || -> (Vec<ClipWindow>, String) {
                if let (Some(st), Some(en)) = (clip_start, clip_end) {
                    return (
                        vec![ClipWindow {
                            start_sec: st,
                            end_sec: Some(en),
                        }],
                        title_init,
                    );
                }
                let mut cmd = Command::new("yt-dlp");
                cmd.args([
                    "--dump-single-json",
                    "--no-playlist",
                    "--no-warnings",
                    "--",
                    &url_c,
                ]);
                if let Ok(out) =
                    run_command_with_timeout(cmd, Duration::from_secs(16), 8 * 1024 * 1024)
                {
                    if out.status.success() {
                        if let Ok(info) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                            let dur = info
                                .get("duration")
                                .and_then(|v| v.as_f64())
                                .unwrap_or(0.0);
                            let t_out = if title_init.trim().is_empty() {
                                info.get("title")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string()
                            } else {
                                title_init
                            };
                            if dur > 22.0 {
                                let target_len = if dur >= 120.0 {
                                    LONG_SOURCE_WINDOW_SEC
                                } else {
                                    DEFAULT_SOURCE_WINDOW_SEC
                                };
                                return (
                                    choose_smart_clip_windows(&info, &role_hint, target_len),
                                    t_out,
                                );
                            }
                            return (Vec::new(), t_out);
                        }
                    }
                }
                (
                    vec![ClipWindow {
                        start_sec: 4.0,
                        end_sec: Some(20.0),
                    }],
                    title_init,
                )
            })
            .await
            .map_err(|e| format!("Window resolver panicked: {e}"))?;

        if !resolved_title.trim().is_empty() {
            final_title = resolved_title;
        }

        if sections.len() > 1 {
            // Download highlight windows in parallel, then concat
            let mut handles = Vec::new();
            let mut sec_paths = Vec::new();
            for (idx, sec) in sections.iter().enumerate() {
                let sec_path = upload_dir.join(format!("v_{slug}_{stamp}.sec{}.mp4", idx + 1));
                sec_paths.push(sec_path.clone());
                let args = build_yt_dlp_video_args(&clean_url, &sec_path, Some(sec));
                handles.push(tokio::task::spawn_blocking(move || {
                    let mut cmd = Command::new("yt-dlp");
                    cmd.args(&args);
                    let out = run_command_with_timeout(
                        cmd,
                        Duration::from_secs(90),
                        12 * 1024 * 1024,
                    )
                    .map_err(|e| format!("yt-dlp section download failed: {e:?}"))?;
                    if !out.status.success() {
                        return Err(format!(
                            "Video download failed: {}",
                            safe_slice(String::from_utf8_lossy(&out.stderr).trim(), 220)
                        ));
                    }
                    Ok(())
                }));
            }
            let results = futures_util::future::join_all(handles).await;
            let mut first_err = None;
            for r in results {
                match r {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                    }
                    Err(e) => {
                        if first_err.is_none() {
                            first_err = Some(format!("Section task panicked: {e}"));
                        }
                    }
                }
            }
            if let Some(err) = first_err {
                for sp in &sec_paths {
                    let _ = fs::remove_file(sp);
                }
                return Err(err);
            }

            let lv_c = local_video_path.clone();
            let list_path = upload_dir.join(format!("v_{slug}_{stamp}.concat.txt"));
            let list_c = list_path.clone();
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let existing: Vec<&PathBuf> = sec_paths.iter().filter(|p| p.exists()).collect();
                if existing.is_empty() {
                    return Err("Downloaded section files missing".to_string());
                }
                if existing.len() == 1 {
                    fs::rename(existing[0], &lv_c)
                        .map_err(|e| format!("Rename video failed: {e}"))?;
                    return Ok(());
                }
                let content = existing
                    .iter()
                    .map(|p| {
                        format!(
                            "file '{}'",
                            p.to_string_lossy().replace('\'', "'\\''")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                fs::write(&list_c, content)
                    .map_err(|e| format!("Write concat list failed: {e}"))?;
                let mut ff = Command::new("ffmpeg");
                ff.args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    &list_c.to_string_lossy(),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    &lv_c.to_string_lossy(),
                ]);
                let res = run_command_with_timeout(ff, Duration::from_secs(45), 256 * 1024);
                let _ = fs::remove_file(&list_c);
                for sp in &sec_paths {
                    let _ = fs::remove_file(sp);
                }
                match res {
                    Ok(o) if o.status.success() && lv_c.exists() => Ok(()),
                    Ok(o) => Err(format!(
                        "Concat failed: {}",
                        String::from_utf8_lossy(&o.stderr).trim()
                    )),
                    Err(e) => Err(format!("Concat failed: {e:?}")),
                }
            })
            .await
            .map_err(|e| format!("Concat task panicked: {e}"))??;
        } else {
            let args = build_yt_dlp_video_args(&clean_url, &local_video_path, sections.first());
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let mut cmd = Command::new("yt-dlp");
                cmd.args(&args);
                let out = run_command_with_timeout(cmd, Duration::from_secs(90), 12 * 1024 * 1024)
                    .map_err(|e| match e {
                        TimedCmdError::NotFound => "yt-dlp is not installed.".to_string(),
                        TimedCmdError::Timeout(s) => format!("Video download timed out after {s}s"),
                        TimedCmdError::Io(m) => format!("Video download failed: {m}"),
                    })?;
                if !out.status.success() {
                    let msg = String::from_utf8_lossy(&out.stderr);
                    return Err(format!("Video download failed: {}", safe_slice(msg.trim(), 220)));
                }
                Ok(())
            })
            .await
            .map_err(|e| format!("Video download panicked: {e}"))??;
        }

        let lv_norm = local_video_path.clone();
        tokio::task::spawn_blocking(move || normalize_video_to_h264(&lv_norm))
            .await
            .map_err(|e| format!("Normalize panicked: {e}"))?;
    } else {
        let raw_tmp = upload_dir.join(format!("v_{slug}_{stamp}_raw.mp4"));
        let (bytes, _) =
            safe_http_get(&clean_url, &[], Duration::from_secs(60), 120 * 1024 * 1024).await?;
        if bytes.is_empty() {
            return Err("Downloaded empty video file".to_string());
        }
        fs::write(&raw_tmp, &bytes).map_err(|e| format!("Failed saving video: {e}"))?;
        if let (Some(st), Some(en)) = (clip_start, clip_end) {
            let lv_c = local_video_path.clone();
            let raw_c = raw_tmp.clone();
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let mut ff = Command::new("ffmpeg");
                ff.args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-ss",
                    &st.to_string(),
                    "-to",
                    &en.to_string(),
                    "-i",
                    &raw_c.to_string_lossy(),
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "22",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-movflags",
                    "+faststart",
                    &lv_c.to_string_lossy(),
                ]);
                let res = run_command_with_timeout(ff, Duration::from_secs(60), 256 * 1024)
                    .map_err(|e| format!("ffmpeg trim failed: {e:?}"))?;
                let _ = fs::remove_file(&raw_c);
                if !res.status.success() || !lv_c.exists() {
                    return Err("Failed trimming downloaded video".to_string());
                }
                Ok(())
            })
            .await
            .map_err(|e| format!("Video trim panicked: {e}"))??;
        } else {
            fs::rename(&raw_tmp, &local_video_path)
                .map_err(|e| format!("Failed moving downloaded video: {e}"))?;
        }
    }

    if !local_video_path.exists() {
        return Err("Video clip could not be saved locally.".to_string());
    }

    let pdir_c = pdir.clone();
    let src_c = source.clone();
    let slug_c = slug.clone();
    let attr = make_attribution(&final_title);
    tokio::task::spawn_blocking(move || {
        with_project_lock(&pdir_c, || {
            let mut proj = load_project(&pdir_c).map_err(|e| e.to_string())?;
            let added = ingest_media_batch(
                &mut proj,
                &[(local_video_path, MediaKind::Video, Some(format!("{slug_c}.mp4")))],
            )
            .map_err(|e| e.to_string())?
            .into_iter()
            .next()
            .ok_or_else(|| "Failed to ingest downloaded video".to_string())?;
            let asset_id = added.id.clone();
            if let Some(target) = proj.assets.iter_mut().find(|a| a.id == asset_id) {
                target.attribution = Some(attr);
                for tag in ["sourced", src_c.as_str(), "video", "broll"] {
                    if !target.signals.tags.iter().any(|t| t == tag) {
                        target.signals.tags.push(tag.to_string());
                    }
                }
            }
            save_project(&proj).map_err(|e| e.to_string())?;
            let final_asset = proj
                .assets
                .iter()
                .find(|a| a.id == asset_id)
                .cloned()
                .unwrap_or(added);
            Ok(ImportOnlineResourceResponse {
                ok: true,
                asset: final_asset,
                project: proj,
            })
        })
    })
    .await
    .map_err(|e| format!("Video ingest task panicked: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_named_subject_for_genshin_liyue() {
        assert_eq!(
            infer_resource_search_mode("Genshin Impact Liyue", "video", "auto"),
            "named_subject"
        );
        assert_eq!(
            infer_resource_search_mode("genshin liyue", "video", "auto"),
            "named_subject"
        );
        assert_eq!(
            infer_resource_search_mode("Liyue Harbor cutscene", "video", "auto"),
            "named_subject"
        );
        assert_eq!(
            infer_resource_search_mode("golden sunset ocean waves", "video", "auto"),
            "stock_broll"
        );
    }

    #[test]
    fn smart_clip_window_prefers_matching_chapter_and_splits_long_sources() {
        let info = serde_json::json!({
            "duration": 320.0,
            "chapters": [
                { "title": "Intro", "start_time": 0.0, "end_time": 12.0 },
                { "title": "Liyue Harbor Overview", "start_time": 40.0, "end_time": 90.0 },
                { "title": "Jueyun Karst", "start_time": 180.0, "end_time": 240.0 }
            ],
            "heatmap": [
                { "start_time": 200.0, "end_time": 215.0, "value": 0.92 }
            ]
        });
        let wins = choose_smart_clip_windows(&info, "Liyue Harbor establishing", 30.0);
        assert_eq!(wins.len(), 2);
        assert!((wins[0].start_sec - 42.0).abs() < 0.2);
        assert!(wins[1].start_sec >= 180.0);
    }

    #[test]
    fn detects_image_magic_bytes() {
        assert_eq!(
            detect_image_mime(&[0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]),
            Some("image/jpeg")
        );
        assert_eq!(
            detect_image_mime(&[0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]),
            Some("image/png")
        );
        assert_eq!(detect_image_mime(b"RIFF1234WEBP"), Some("image/webp"));
        assert_eq!(detect_image_mime(b"<html>not an image</html>"), None);
    }

    #[tokio::test]
    #[ignore = "Live network test: verifies yt-dlp + thumbnail fetch for named subjects"]
    async fn live_smoke_search_genshin_liyue_and_ost() {
        crate::ensure_tool_path();
        let vids = search_online_resources_impl(
            "video".to_string(),
            "Genshin Impact Liyue cutscene".to_string(),
            "landscape".to_string(),
            4,
            "auto".to_string(),
            String::new(),
            String::new(),
        )
        .await
        .expect("video search failed");
        println!(
            "VIDEO ({}) count={}: {:?}",
            vids.search_mode,
            vids.candidates.len(),
            vids.candidates.iter().map(|c| (&c.title, &c.source)).collect::<Vec<_>>()
        );
        assert_eq!(vids.search_mode, "named_subject");
        assert!(!vids.candidates.is_empty(), "expected Genshin Liyue video candidates");

        let ost = search_online_resources_impl(
            "audio_bgm".to_string(),
            "Genshin Impact Liyue OST".to_string(),
            "landscape".to_string(),
            4,
            "auto".to_string(),
            String::new(),
            String::new(),
        )
        .await
        .expect("ost search failed");
        println!(
            "OST ({}) count={}: {:?}",
            ost.search_mode,
            ost.candidates.len(),
            ost.candidates.iter().map(|c| (&c.title, &c.source)).collect::<Vec<_>>()
        );
        assert!(!ost.candidates.is_empty(), "expected Liyue OST candidates");

        let thumb_urls: Vec<String> = vids
            .candidates
            .iter()
            .filter_map(|c| c.thumbnail_url.clone())
            .take(2)
            .collect();
        let thumbs = fetch_candidate_thumbnails_impl(thumb_urls)
            .await
            .expect("thumb fetch failed");
        println!("THUMBNAILS fetched={}", thumbs.thumbnails.len());
        assert!(!thumbs.thumbnails.is_empty(), "expected fetched thumbnails");
    }
}
