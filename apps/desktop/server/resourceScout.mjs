import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stripLoneSurrogates, writeJsonAtomic } from "./jsonAtomic.mjs";
import { assertSafeOutboundUrl, readResponseBytes, safeFetch } from "./safeFetch.mjs";
import { withProjectLock } from "./projectLock.mjs";

const execFileAsync = promisify(execFile);
const USER_AGENT =
  "OpenVideo/1.0 (https://github.com/Xiao215/openvideo; local desktop studio)";

/**
 * Codepoint-safe truncation so astral Unicode characters (emoji, Mathematical Bold titles) are never cut in half.
 */
function safeSlice(str, maxLen) {
  return stripLoneSurrogates(Array.from(String(str ?? "")).slice(0, maxLen).join(""));
}

function safeSlug(str, fallback = "media") {
  const cleaned = safeSlice(
    String(str || "")
      .replace(/[^\w\u4e00-\u9fff-]+/g, "_")
      .replace(/^_+|_+$/g, ""),
    48
  );
  return cleaned || fallback;
}

function isYtDlpPlatformUrl(url) {
  return /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|bilibili\.com|b23\.tv|vimeo\.com|soundcloud\.com|dailymotion\.com|twitch\.tv|tiktok\.com|twitter\.com|x\.com)\//i.test(
    String(url || "").trim()
  );
}

function isBilibiliUrl(url) {
  return /^https?:\/\/(?:www\.|m\.)?(?:bilibili\.com|b23\.tv)\//i.test(String(url || "").trim());
}

function formatSectionTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = (s % 60).toFixed(1).replace(/\.0$/, "");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

async function fetchJsonWithTimeout(url, opts = {}, timeoutMs = 9000) {
  const res = await safeFetch(
    url,
    {
      ...opts,
      headers: {
        "User-Agent": USER_AGENT,
        ...(opts.headers || {}),
      },
    },
    { allowLocalhost: false, timeoutMs, maxBytes: 10 * 1024 * 1024 }
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

async function downloadFileDirect(url, destPath, maxBytes = 120 * 1024 * 1024, timeoutMs = 45000) {
  const headers = { "User-Agent": USER_AGENT };
  if (isBilibiliUrl(url)) headers.Referer = "https://www.bilibili.com/";
  const res = await safeFetch(
    url,
    { headers },
    { allowLocalhost: false, timeoutMs, maxBytes }
  );
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const buf = await readResponseBytes(res, maxBytes);
  if (buf.byteLength === 0) throw new Error("Downloaded empty file");
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  return {
    bytes: buf.byteLength,
    contentType: res.headers.get("content-type") || "",
  };
}

// ── Query Tokenization ─────────────────────────────────────────────────────

const BASE_STOPWORDS = ["the", "and", "for", "with", "from", "video", "clip", "clips", "footage", "cinematic", "broll", "scene", "scenes"];
/** Generic media words that never identify the subject of a YouTube search. */
const SEARCH_TOKEN_STOPWORDS = new Set([
  ...BASE_STOPWORDS,
  "drone", "aerial", "roll", "official", "trailer", "cutscene", "gameplay", "showcase", "walkthrough",
  "no", "commentary", "story", "quest", "music", "ost", "soundtrack", "theme", "instrumental",
]);
/** Generic role words that never identify a specific chapter. */
const CHAPTER_HINT_STOPWORDS = new Set([
  ...BASE_STOPWORDS,
  "shot", "scenery", "intro", "outro", "establishing", "overview",
]);

/** Lowercased latin/CJK tokens (>=3 chars) minus the given stopwords. */
export function tokenizeQuery(text, stopwords) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((t) => t.length >= 3 && !stopwords.has(t));
}

// ── Provider Search Functions ────────────────────────────────────────────────

/** Tag marking assets whose signals are neutral placeholders (Rust analysis unavailable), not measurements. */
export const ESTIMATED_SIGNALS_TAG = "signals_estimated";

async function searchOpenverseAudio(query, isSfx, limit = 6) {
  try {
    const u = `https://api.openverse.org/v1/audio/?q=${encodeURIComponent(query)}&page_size=${Math.min(12, limit * 2)}`;
    const data = await fetchJsonWithTimeout(u, {}, 8000);
    const results = Array.isArray(data.results) ? data.results : [];
    return results
      .filter((r) => {
        if (!r || typeof r.url !== "string" || !r.url.startsWith("http")) return false;
        const durSec = Number(r.duration || 0) / 1000;
        if (isSfx) return durSec > 0.3 && durSec <= 45;
        return durSec >= 12 && durSec <= 600;
      })
      .slice(0, limit)
      .map((r, idx) => ({
        id: `ov_a_${idx}_${String(r.id || "").slice(0, 8)}`,
        kind: "audio",
        title: String(r.title || query).trim().slice(0, 90),
        source: r.source ? `openverse/${r.source}` : "openverse",
        license: r.license ? `CC-${String(r.license).toUpperCase()}` : "CC",
        creator: String(r.creator || ""),
        durationSec: Math.round((Number(r.duration || 0) / 1000) * 10) / 10,
        downloadUrl: r.url,
        previewUrl: r.url,
        pageUrl: r.foreign_landing_url || r.url,
        thumbnailUrl: r.thumbnail || "",
        tags: Array.isArray(r.tags) ? r.tags.map((t) => String(t?.name || t)).slice(0, 5) : [],
      }));
  } catch {
    return [];
  }
}

const NON_PHOTO_GRAPHICS_RE =
  /\b(logo|icon|coat\s+of\s+arms|flag\s+of|seal\s+of|locator\s+map|diagram|flowchart|schematic|infographic|clipart|vector\s+icon|screenshot|screen\s+shot|meme|watermark|banner\s+ad|qr\s*code)\b/i;

function wantsNonPhotoGraphic(query) {
  return /\b(flag|seal|logo|coat of arms|emblem|map|diagram|chart|screenshot|ui|interface|poster|blueprint)\b/i.test(
    String(query || "")
  );
}

async function searchOpenverseImages(query, orientation = "landscape", limit = 6) {
  try {
    const aspect = orientation === "portrait" ? "&aspect_ratio=tall" : "&aspect_ratio=wide";
    const u = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}${aspect}&page_size=${Math.min(18, limit * 3)}`;
    const data = await fetchJsonWithTimeout(u, {}, 8000);
    const results = Array.isArray(data.results) ? data.results : [];
    const allowGraphic = wantsNonPhotoGraphic(query);
    return results
      .filter((r) => {
        if (!r || typeof r.url !== "string" || !r.url.startsWith("http")) return false;
        const w = Number(r.width) || 0;
        const h = Number(r.height) || 0;
        if (orientation === "portrait") {
          if (w < 640 || h < 720) return false;
        } else {
          if (w < 960 || h < 540) return false;
        }
        if (/\.(svg|gif|ico|bmp)(\?|$)/i.test(r.url)) return false;
        if (!allowGraphic && NON_PHOTO_GRAPHICS_RE.test(`${r.title || ""} ${r.url}`)) return false;
        return true;
      })
      .slice(0, limit)
      .map((r, idx) => ({
        id: `ov_i_${idx}_${String(r.id || "").slice(0, 8)}`,
        kind: "photo",
        title: String(r.title || query).trim().slice(0, 90),
        source: r.source ? `openverse/${r.source}` : "openverse",
        license: r.license ? `CC-${String(r.license).toUpperCase()}` : "CC",
        creator: String(r.creator || ""),
        width: Number(r.width) || 1280,
        height: Number(r.height) || 720,
        downloadUrl: r.url,
        thumbnailUrl: r.thumbnail || r.url,
        pageUrl: r.foreign_landing_url || r.url,
        tags: Array.isArray(r.tags) ? r.tags.map((t) => String(t?.name || t)).slice(0, 5) : [],
      }));
  } catch {
    return [];
  }
}

async function searchWikimediaImages(query, limit = 6) {
  const runOnce = async (q) => {
    const u =
      "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=" +
      encodeURIComponent(q) +
      `&gsrlimit=${Math.min(16, limit * 3)}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1600&format=json`;
    return fetchJsonWithTimeout(u, {}, 7500);
  };
  try {
    let data = await runOnce(query);
    if (data?.error?.code === "cirrussearch-too-busy-error") {
      await new Promise((r) => setTimeout(r, 450));
      data = await runOnce(query);
    }
    const allowGraphic = wantsNonPhotoGraphic(query);
    const pages = Object.values(data?.query?.pages || {});
    return pages
      .map((p) => {
        const info = Array.isArray(p?.imageinfo) ? p.imageinfo[0] : null;
        if (!info) return null;
        const mime = String(info.mime || "");
        if (!/^image\/(jpeg|png|webp)$/i.test(mime)) return null;
        const w = Number(info.width) || 0;
        const h = Number(info.height) || 0;
        if (!((w >= 960 && h >= 540) || (w >= 640 && h >= 640))) return null;
        const cleanTitle = String(p.title || "")
          .replace(/^File:/i, "")
          .replace(/\.[a-z0-9]+$/i, "")
          .replace(/_/g, " ")
          .trim();
        if (!allowGraphic && NON_PHOTO_GRAPHICS_RE.test(cleanTitle)) return null;
        const lic = info.extmetadata?.LicenseShortName?.value || "Wikimedia Commons";
        const artist = String(info.extmetadata?.Artist?.value || "")
          .replace(/<[^>]+>/g, "")
          .trim()
          .slice(0, 60);
        return {
          id: `wm_${p.pageid || Math.random().toString(36).slice(2, 8)}`,
          kind: "photo",
          title: cleanTitle.slice(0, 90),
          source: "wikimedia",
          license: String(lic).replace(/<[^>]+>/g, "").slice(0, 32),
          creator: artist,
          width: Number(info.thumbwidth) || w,
          height: Number(info.thumbheight) || h,
          downloadUrl: info.thumburl || info.url,
          thumbnailUrl: info.thumburl || info.url,
          pageUrl: info.descriptionurl || info.url,
          tags: ["wikimedia", "archival"],
        };
      })
      .filter(Boolean)
      .slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Zero-API-key Wikipedia lead/landmark/historical portrait photos via search + prefixsearch pageimages.
 * Immune to Commons CirrusSearch load errors and Openverse 10/day anonymous throttling!
 */
async function searchWikipediaPageImages(query, limit = 5) {
  const wantsSymbol = /\b(flag|seal|logo|coat of arms|emblem|map)\b/i.test(String(query || ""));
  const mapPages = (pages) =>
    Object.values(pages || {})
      .sort((a, b) => (Number(a?.index) || 999) - (Number(b?.index) || 999))
      .map((p) => {
        const thumb = p?.thumbnail;
        const orig = p?.original;
        const url = thumb?.source || orig?.source;
        if (!url || /\.(svg|gif|webp|tif|tiff)(?:\?|$)/i.test(url)) return null;
        if (!wantsSymbol && /(Flag_of_|Coat_of_arms|Seal_of_|_logo\.|_seal\.|Locator_map|Map_of_)/i.test(url)) {
          return null;
        }
        const w = Number(thumb?.width || orig?.width) || 0;
        const h = Number(thumb?.height || orig?.height) || 0;
        // Accept both landscape landmarks (>=640x380) and authentic archival portraits (>=480x480)
        if (!((w >= 640 && h >= 380) || (w >= 480 && h >= 480))) return null;
        return {
          id: `wp_${p.pageid || Math.random().toString(36).slice(2, 8)}`,
          kind: "photo",
          title: String(p.title || query).trim().slice(0, 90),
          source: "wikipedia",
          license: "Wikimedia / CC",
          creator: "Wikipedia Commons",
          width: w,
          height: h,
          downloadUrl: url,
          thumbnailUrl: url,
          pageUrl: `https://en.wikipedia.org/?curid=${p.pageid || ""}`,
          tags: ["wikipedia", "editorial"],
        };
      })
      .filter(Boolean);

  try {
    // Strip generic photo/stock adjectives so entity names like "Philibert Tsiranana" or
    // "Madagascar central highlands rice terraces" hit exact Wikipedia articles!
    const cleanEntity = String(query || "")
      .replace(
        /\b(portrait|archival|archive|historical|history|vintage|old|photo|photograph|picture|image|black and white|b&w|monochrome|president|leader|autumn|winter|summer|spring|street|skyline|landscape|aerial|drone|scenery|view|footage|stock|real|high resolution|hd|4k|cinematic|aesthetic)\b/gi,
        " "
      )
      .replace(/\s+/g, " ")
      .trim();
    const shortQ = cleanEntity.split(" ").slice(0, 4).join(" ");
    const queries = Array.from(new Set([cleanEntity, shortQ, query].filter((s) => s && s.length >= 2))).slice(0, 2);

    const lists = await Promise.all(
      queries.flatMap((q) => [
        // Full-text Wikipedia search (handles multi-word entities, historical figures & landscapes)
        (async () => {
          try {
            const u =
              "https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=" +
              encodeURIComponent(q) +
              `&gsrlimit=${Math.min(8, limit + 4)}&prop=pageimages&piprop=original|thumbnail&pithumbsize=1600&format=json`;
            const data = await fetchJsonWithTimeout(u, {}, 6500);
            return mapPages(data?.query?.pages);
          } catch {
            return [];
          }
        })(),
        // Prefix search for exact landmark/person title matches
        (async () => {
          try {
            const u =
              "https://en.wikipedia.org/w/api.php?action=query&generator=prefixsearch&gpssearch=" +
              encodeURIComponent(q) +
              `&gpslimit=${Math.min(6, limit + 2)}&prop=pageimages&piprop=original|thumbnail&pithumbsize=1600&format=json`;
            const data = await fetchJsonWithTimeout(u, {}, 6500);
            return mapPages(data?.query?.pages);
          } catch {
            return [];
          }
        })(),
      ])
    );
    const out = [];
    const seen = new Set();
    for (const list of lists) {
      for (const it of list) {
        if (seen.has(it.downloadUrl)) continue;
        seen.add(it.downloadUrl);
        out.push(it);
        if (out.length >= limit) return out;
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function searchNasaImages(query, limit = 5) {
  try {
    const u = `https://images-api.nasa.gov/search?q=${encodeURIComponent(query)}&media_type=image&page_size=${Math.min(12, limit * 2)}`;
    const data = await fetchJsonWithTimeout(u, {}, 7500);
    const items = data?.collection?.items || [];
    const out = [];
    for (const item of items) {
      if (out.length >= limit) break;
      const meta = item?.data?.[0];
      const thumb = (item?.links || []).find((l) => l.rel === "preview")?.href || "";
      if (!meta || !thumb) continue;
      // NASA preview JPEGs can be small; upgrade ~thumb.jpg -> ~medium.jpg or ~orig.jpg when available via href
      let bestUrl = thumb;
      if (item.href) {
        try {
          const assetList = await fetchJsonWithTimeout(item.href, {}, 4000);
          const list = Array.isArray(assetList) ? assetList : [];
          bestUrl =
            list.find((u2) => typeof u2 === "string" && /~medium\.jpe?g$|~large\.jpe?g$/i.test(u2)) ||
            list.find((u2) => typeof u2 === "string" && /~orig\.jpe?g$|~orig\.png$/i.test(u2)) ||
            thumb;
        } catch {
          bestUrl = thumb;
        }
      }
      out.push({
        id: `nasa_i_${safeSlug(meta.nasa_id, String(out.length))}`,
        kind: "photo",
        title: String(meta.title || query).trim().slice(0, 90),
        source: "nasa",
        license: "Public Domain (NASA)",
        creator: String(meta.center || "NASA"),
        width: 1600,
        height: 1000,
        downloadUrl: bestUrl,
        thumbnailUrl: thumb,
        pageUrl: `https://images.nasa.gov/details/${encodeURIComponent(meta.nasa_id || "")}`,
        tags: Array.isArray(meta.keywords) ? meta.keywords.slice(0, 5).map(String) : ["nasa", "space"],
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function searchNasaVideos(query, limit = 4) {
  try {
    const u = `https://images-api.nasa.gov/search?q=${encodeURIComponent(query)}&media_type=video&page_size=${limit}`;
    const data = await fetchJsonWithTimeout(u, {}, 7000);
    const items = data?.collection?.items || [];
    const out = [];
    for (const item of items.slice(0, limit)) {
      const meta = item?.data?.[0];
      const thumb = (item?.links || []).find((l) => l.rel === "preview")?.href || "";
      if (!meta || !item.href) continue;
      try {
        const assetList = await fetchJsonWithTimeout(item.href, {}, 5000);
        const mp4 =
          (Array.isArray(assetList) ? assetList : []).find(
            (u2) => typeof u2 === "string" && /~medium\.mp4$|~orig\.mp4$/i.test(u2)
          ) ||
          (Array.isArray(assetList) ? assetList : []).find(
            (u2) => typeof u2 === "string" && /\.mp4$/i.test(u2)
          );
        if (!mp4) continue;
        out.push({
          id: `nasa_${safeSlug(meta.nasa_id, String(out.length))}`,
          kind: "video",
          title: String(meta.title || query).slice(0, 90),
          source: "nasa",
          license: "Public Domain (NASA)",
          creator: "NASA",
          durationSec: 15,
          downloadUrl: mp4,
          thumbnailUrl: thumb,
          pageUrl: mp4,
          clipStartSec: 0,
          clipEndSec: 14,
          tags: Array.isArray(meta.keywords) ? meta.keywords.slice(0, 5).map(String) : ["nasa"],
        });
      } catch {
        // skip item if manifest fails
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function searchPexels(query, kind, orientation, apiKey, limit = 6) {
  const key = (apiKey || process.env.PEXELS_API_KEY || "").trim();
  if (!key) return [];
  try {
    const orientParam = orientation === "portrait" ? "portrait" : "landscape";
    const endpoint =
      kind === "video"
        ? `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=${orientParam}&per_page=${limit}`
        : `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=${orientParam}&per_page=${limit}`;
    const data = await fetchJsonWithTimeout(endpoint, { headers: { Authorization: key } }, 8000);
    if (kind === "video") {
      return (data.videos || [])
        .map((v) => {
          const files = (Array.isArray(v.video_files) ? v.video_files : []).filter(
            (f) => f?.link && f.file_type === "video/mp4"
          );
          // Pick the sharpest rendition whose short side is <=1080 (1080p landscape or 1080x1920 portrait)
          const shortSide = (f) => Math.min(Number(f.width) || 0, Number(f.height) || 0);
          const pick =
            [...files]
              .filter((f) => shortSide(f) > 0 && shortSide(f) <= 1080)
              .sort((a, b) => shortSide(b) - shortSide(a))[0] ||
            files[0] ||
            (Array.isArray(v.video_files) ? v.video_files[0] : undefined);
          if (!pick?.link) return null;
          return {
            id: `pexels_v_${v.id}`,
            kind: "video",
            title: `${query} — Pexels #${v.id}`,
            source: "pexels",
            license: "Pexels Free License",
            creator: String(v.user?.name || ""),
            width: Number(pick.width) || Number(v.width) || 1920,
            height: Number(pick.height) || Number(v.height) || 1080,
            durationSec: Number(v.duration) || 10,
            downloadUrl: pick.link,
            thumbnailUrl: v.image || "",
            pageUrl: v.url || pick.link,
            tags: ["pexels", "stock"],
          };
        })
        .filter(Boolean);
    }
    return (data.photos || []).map((p) => ({
      id: `pexels_p_${p.id}`,
      kind: "photo",
      title: String(p.alt || query).slice(0, 90),
      source: "pexels",
      license: "Pexels Free License",
      creator: String(p.photographer || ""),
      width: Number(p.width) || 1920,
      height: Number(p.height) || 1080,
      downloadUrl: p.src?.large2x || p.src?.large || p.src?.original,
      thumbnailUrl: p.src?.medium || p.src?.small || "",
      pageUrl: p.url || "",
      tags: ["pexels", "stock"],
    }));
  } catch {
    return [];
  }
}

async function searchPixabay(query, kind, apiKey, limit = 6) {
  const key = (apiKey || process.env.PIXABAY_API_KEY || "").trim();
  if (!key) return [];
  try {
    const endpoint =
      kind === "video"
        ? `https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&per_page=${limit}`
        : `https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&image_type=photo&per_page=${limit}`;
    const data = await fetchJsonWithTimeout(endpoint, {}, 8000);
    if (kind === "video") {
      return (data.hits || [])
        .map((h) => {
          const vid = h.videos?.large?.url ? h.videos.large : h.videos?.medium || h.videos?.small;
          if (!vid?.url) return null;
          return {
            id: `pixabay_v_${h.id}`,
            kind: "video",
            title: String(h.tags || query).slice(0, 90),
            source: "pixabay",
            license: "Pixabay Free License",
            creator: String(h.user || ""),
            width: Number(vid.width) || 1280,
            height: Number(vid.height) || 720,
            durationSec: Number(h.duration) || 12,
            downloadUrl: vid.url,
            thumbnailUrl: vid.thumbnail || "",
            pageUrl: h.pageURL || vid.url,
            tags: String(h.tags || "")
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, 5),
          };
        })
        .filter(Boolean);
    }
    return (data.hits || []).map((h) => ({
      id: `pixabay_p_${h.id}`,
      kind: "photo",
      title: String(h.tags || query).slice(0, 90),
      source: "pixabay",
      license: "Pixabay Free License",
      creator: String(h.user || ""),
      width: Number(h.imageWidth) || 1920,
      height: Number(h.imageHeight) || 1080,
      downloadUrl: h.largeImageURL || h.webformatURL,
      thumbnailUrl: h.previewURL || h.webformatURL || "",
      pageUrl: h.pageURL || "",
      tags: String(h.tags || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5),
    }));
  } catch {
    return [];
  }
}

const NAMED_SUBJECT_MEDIA_HINT_RE =
  /\b(gameplay|cutscene|trailer|walkthrough|showcase|playthrough|boss|quest|ost|soundtrack|anime|movie|film|tv\s*show|series|episode|character|keynote|demo|official\s*(?:trailer|video|teaser|pv|mv)|concert|interview|speech|documentary|archive|footage\s+of|scene\s+from)\b/i;

const GENERIC_STOCK_ADJECTIVES = new Set([
  "aerial",
  "ambient",
  "autumn",
  "background",
  "beach",
  "beautiful",
  "blue",
  "broll",
  "calm",
  "chill",
  "cinematic",
  "city",
  "cityscape",
  "clouds",
  "coastal",
  "coffee",
  "dark",
  "dawn",
  "desert",
  "dramatic",
  "drone",
  "dusk",
  "epic",
  "evening",
  "fast",
  "fire",
  "flow",
  "forest",
  "golden",
  "green",
  "happy",
  "harbor",
  "high",
  "instrumental",
  "lake",
  "landscape",
  "light",
  "lo-fi",
  "lofi",
  "minimal",
  "misty",
  "modern",
  "morning",
  "mountain",
  "mountains",
  "music",
  "nature",
  "neon",
  "night",
  "ocean",
  "office",
  "peaceful",
  "people",
  "piano",
  "rain",
  "relaxing",
  "river",
  "road",
  "rock",
  "sea",
  "sky",
  "skyline",
  "slow",
  "snow",
  "soft",
  "sound",
  "spring",
  "stock",
  "street",
  "summer",
  "sunrise",
  "sunset",
  "tech",
  "technology",
  "timelapse",
  "traffic",
  "travel",
  "trees",
  "upbeat",
  "urban",
  "valley",
  "video",
  "warm",
  "water",
  "waterfall",
  "waves",
  "wind",
  "winter",
  "woods",
  "working",
]);

/**
 * Determine whether a resource search targets a specific named subject (game, film, anime,
 * product, landmark, event, public figure) vs. generic stock B-roll / mood music.
 */
export function inferResourceSearchMode(query, kind = "video", explicitMode = "auto") {
  if (explicitMode === "named_subject" || explicitMode === "stock_broll") {
    return explicitMode;
  }
  const q = String(query || "").trim();
  if (!q || kind === "audio_sfx") return "stock_broll";
  if (NAMED_SUBJECT_MEDIA_HINT_RE.test(q)) return "named_subject";

  // Non-generic capitalized proper-noun tokens (e.g. "Genshin Impact Liyue", "Kyoto Fushimi Inari", "Apollo 11")
  const words = q.split(/\s+/).filter(Boolean);
  let properCount = 0;
  for (const w of words) {
    const clean = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
    if (clean.length < 2) continue;
    const isCapitalized = /^[A-Z][a-z0-9'-]+$/.test(clean) || /^[A-Z0-9]{2,}$/.test(clean);
    if (isCapitalized && !GENERIC_STOCK_ADJECTIVES.has(clean.toLowerCase()) && !/^(4K|8K|HD|UHD|BGM|SFX|POV|DJI)$/.test(clean)) {
      properCount++;
    }
  }
  if (properCount >= 2) return "named_subject";

  // Also catch lowercase multi-word non-stock entity terms (e.g. "genshin liyue") where most tokens aren't generic stock vocabulary
  if (kind === "video" && words.length >= 2) {
    const nonGeneric = words
      .map((w) => w.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, ""))
      .filter((w) => w.length >= 3 && !GENERIC_STOCK_ADJECTIVES.has(w) && !/^(the|and|for|with|from|into|of|in|on|at|to|4k|hd|clip|clips|footage|roll|scene|scenes|view|shot|shots)$/.test(w));
    if (nonGeneric.length >= 2 && nonGeneric.length >= Math.ceil(words.length * 0.6)) {
      return "named_subject";
    }
  }

  return "stock_broll";
}

/**
 * Choose the highest-impact 16s visual clip window from YouTube metadata:
 * 1. Exact chapter match against the requested role/query (skips 2s chapter fade-in).
 * 2. YouTube "Most Replayed" heatmap peak (excluding first 8% logo/intro and last 10% outro/end-screen).
 * 3. Golden-third fallback (~22% into the video, safely past studio intros & black fade-ins).
 */
export function chooseSmartClipWindow(info, roleHint = "", targetLenSec = DEFAULT_SOURCE_WINDOW_SEC) {
  const dur = Number(info?.duration) || 0;
  if (dur <= 22) return { startSec: 0, endSec: dur > 0 ? dur : undefined, reason: "short_full" };
  const clipLen = Math.min(targetLenSec, Math.max(10, dur * 0.45));

  // 1. Chapter title match against roleHint tokens
  const chapters = Array.isArray(info?.chapters) ? info.chapters : [];
  const hintTokens = tokenizeQuery(roleHint, CHAPTER_HINT_STOPWORDS);
  if (chapters.length > 0 && hintTokens.length > 0) {
    let bestChap = null;
    let bestHits = 0;
    for (const ch of chapters) {
      const title = String(ch?.title || "").toLowerCase();
      const chStart = Number(ch?.start_time);
      const chEnd = Number(ch?.end_time);
      if (!title || !Number.isFinite(chStart)) continue;
      if (/\b(intro|logo|credits|outro|subscribe|sponsor|disclaimer)\b/i.test(title)) continue;
      const hits = hintTokens.filter((tok) => title.includes(tok)).length;
      if (hits > bestHits && (!Number.isFinite(chEnd) || chEnd - chStart >= 6)) {
        bestHits = hits;
        bestChap = ch;
      }
    }
    if (bestChap && bestHits > 0) {
      const chStart = Number(bestChap.start_time) || 0;
      const chEnd = Number(bestChap.end_time) || dur;
      const st = Math.min(Math.max(0, chStart + 2), Math.max(0, dur - clipLen));
      const en = Math.min(dur, Math.max(st + 6, Math.min(chEnd, st + clipLen)));
      return { startSec: Math.round(st * 10) / 10, endSec: Math.round(en * 10) / 10, reason: `chapter:${bestChap.title}` };
    }
  }

  // 2. YouTube Most Replayed heatmap peak (skips opening 8% intro and closing 10% end-screen)
  const heatmap = Array.isArray(info?.heatmap) ? info.heatmap : [];
  if (heatmap.length >= 4) {
    const safeMin = Math.max(6, dur * 0.08);
    const safeMax = Math.max(safeMin + 6, dur * 0.88);
    let bestSeg = null;
    let bestVal = -1;
    for (const seg of heatmap) {
      const st = Number(seg?.start_time);
      const val = Number(seg?.value);
      if (!Number.isFinite(st) || !Number.isFinite(val)) continue;
      if (st < safeMin || st > safeMax) continue;
      if (val > bestVal) {
        bestVal = val;
        bestSeg = seg;
      }
    }
    if (bestSeg && bestVal >= 0.35) {
      const peakMid = ((Number(bestSeg.start_time) || 0) + (Number(bestSeg.end_time) || Number(bestSeg.start_time) || 0)) / 2;
      const st = Math.max(safeMin, Math.min(dur - clipLen, peakMid - clipLen * 0.35));
      const en = Math.min(dur, st + clipLen);
      return { startSec: Math.round(st * 10) / 10, endSec: Math.round(en * 10) / 10, reason: "heatmap_peak" };
    }
  }

  // 3. Golden-third fallback (~22% into video, cleanly past intros/logos/black fades)
  const st = dur > 45 ? Math.min(Math.max(12, dur * 0.22), Math.max(0, dur - clipLen)) : Math.min(6, Math.max(0, dur - clipLen));
  const en = Math.min(dur, st + clipLen);
  return { startSec: Math.round(st * 10) / 10, endSec: Math.round(en * 10) / 10, reason: "golden_third" };
}

/** Sources at least this long yield two distinct highlight windows instead of one contiguous span. */
export const MULTI_WINDOW_MIN_SOURCE_SEC = 240;

/**
 * Choose 1-2 non-overlapping highlight windows totalling ~`totalLenSec`. Long sources (>= 4 min) split
 * the budget across two distinct moments (best chapter/heatmap match + the next strongest, well-separated
 * heatmap peak or a later golden-ratio point) so one import offers real shot variety at equal download cost.
 */
export function chooseSmartClipWindows(info, roleHint = "", totalLenSec = LONG_SOURCE_WINDOW_SEC) {
  const dur = Number(info?.duration) || 0;
  if (dur < MULTI_WINDOW_MIN_SOURCE_SEC) {
    return [chooseSmartClipWindow(info, roleHint, totalLenSec)];
  }
  const half = Math.max(10, totalLenSec / 2);
  const primary = chooseSmartClipWindow(info, roleHint, half);
  const minGap = 20;
  const overlaps = (st) =>
    st < (primary.endSec ?? 0) + minGap && st + half > primary.startSec - minGap;
  const safeMin = Math.max(6, dur * 0.08);
  const safeMax = dur * 0.88 - half;

  let secondStart = null;
  let secondReason = "";
  const heatmap = Array.isArray(info?.heatmap) ? info.heatmap : [];
  const peaks = heatmap
    .map((seg) => ({ st: Number(seg?.start_time), en: Number(seg?.end_time), val: Number(seg?.value) }))
    .filter((p) => Number.isFinite(p.st) && Number.isFinite(p.val) && p.val >= 0.3)
    .sort((a, b) => b.val - a.val);
  for (const pk of peaks) {
    const mid = (pk.st + (Number.isFinite(pk.en) ? pk.en : pk.st)) / 2;
    const st = Math.max(safeMin, Math.min(safeMax, mid - half * 0.35));
    if (!overlaps(st)) {
      secondStart = st;
      secondReason = "heatmap_peak_2";
      break;
    }
  }
  if (secondStart == null) {
    for (const frac of [0.62, 0.4, 0.75]) {
      const st = Math.max(safeMin, Math.min(safeMax, dur * frac));
      if (!overlaps(st)) {
        secondStart = st;
        secondReason = "golden_ratio";
        break;
      }
    }
  }
  if (secondStart == null) return [chooseSmartClipWindow(info, roleHint, totalLenSec)];
  const second = {
    startSec: Math.round(secondStart * 10) / 10,
    endSec: Math.round(Math.min(dur, secondStart + half) * 10) / 10,
    reason: secondReason,
  };
  return [primary, second].sort((a, b) => a.startSec - b.startSec);
}

function detectImageMimeFromMagicBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.byteLength < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * Fetch up to 6 remote candidate thumbnails server-side (SSRF-safe, capped bytes/timeout)
 * so the Vision Ranker can visually inspect lighting, framing & cleanliness before downloading.
 */
export async function fetchCandidateThumbnailsDataUrls(urls = [], fetchOpts = {}) {
  const unique = Array.from(
    new Set(
      (Array.isArray(urls) ? urls : [])
        .map((u) => String(u || "").trim())
        .filter((u) => /^https?:\/\//i.test(u))
    )
  ).slice(0, 6);
  const out = {};
  await Promise.all(
    unique.map(async (u) => {
      let res = null;
      let bodyHandled = false;
      try {
        res = await safeFetch(
          u,
          { headers: { "User-Agent": USER_AGENT } },
          {
            allowLocalhost: false,
            timeoutMs: 4500,
            maxBytes: 600 * 1024,
            ...(fetchOpts.fetchImpl ? { fetchImpl: fetchOpts.fetchImpl } : {}),
            ...(fetchOpts.lookupFn ? { lookupFn: fetchOpts.lookupFn } : {}),
          }
        );
        if (!res.ok) {
          bodyHandled = true;
          await res.body?.cancel?.().catch(() => {});
          return;
        }
        const ct = String(res.headers.get("content-type") || "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (!/^image\/(jpeg|jpg|png|webp)$/.test(ct)) {
          bodyHandled = true;
          await res.body?.cancel?.().catch(() => {});
          return;
        }
        bodyHandled = true;
        const buf = await readResponseBytes(res, 600 * 1024);
        if (buf.byteLength < 512) return;
        const detectedMime = detectImageMimeFromMagicBytes(buf);
        if (!detectedMime) return;
        out[u] = `data:${detectedMime};base64,${buf.toString("base64")}`;
      } catch {
        // skip single thumbnail error cleanly
      } finally {
        if (res && !bodyHandled) {
          await res.body?.cancel?.().catch(() => {});
        }
      }
    })
  );
  return out;
}

export const BGM_AUDIO_CAP_SEC = 150;
export const DEFAULT_SOURCE_WINDOW_SEC = 16;
export const LONG_SOURCE_WINDOW_SEC = 30;

const LOW_CRAFT_NOISE_RE =
  /\btop\s*\d+\b|places\s+to\s+visit|travel\s+guide|itinerary|things\s+to\s+do|\bvlog\b|reaction|reacts\s+to|podcast|interview|unboxing|tier\s*list|pulling|gacha|summon|build\s+guide|let'?s\s*play|stream\s*vod|twitch|fps\s*test|benchmark|mobile\s*gameplay|phone\s*test|how\s+to\b|tutorial|explained|ambient\s+relaxation|sleep\s+music|study\s+music|relaxing\s+loop|hd\s+loop|4k\s+loop|ai\s+generated/i;
const PURE_BROLL_RE =
  /\b(?:4k|8k|uhd|hdr|60fps|cinematic|timelapse|time[\s-]?lapse|scenic|aerial|drone|ambient|film|relaxing)\b/i;
const CLEAN_SUBJECT_MEDIA_RE =
  /\b(?:cutscene|trailer|teaser|showcase|scenery|cinematic|no\s*commentary|official|ost|theme|4k|8k|uhd|60fps|hdr|all\s*cutscenes)\b/i;
/** YouTube Shorts marker ("#shorts" / "shorts") — deliberately not matching "short film". */
const SHORTS_TITLE_RE = /(?:^|[\s#|])shorts\b/i;
const PORTRAIT_SIGNAL_RE = /\b(?:vertical|9[:x]16|portrait)\b/i;

/**
 * Score a YouTube search entry by subject fidelity, production craft (views + verified/official),
 * low-craft noise filtering, and orientation match (landscape penalizes Shorts; portrait welcomes vertical/Shorts).
 */
export function scoreYouTubeCandidate(
  e,
  { qTokens = [], isNamedSubject = false, orientation = "landscape" } = {}
) {
  const isPortrait = orientation === "portrait";

  const title = String(e?.title || "").toLowerCase();
  const uploader = String(e?.uploader || e?.channel || "").toLowerCase();
  const entryUrl = String(e?.url || e?.webpage_url || "").toLowerCase();
  const meta = `${title} ${uploader}`;
  let sc = 0;
  let matchedTokens = 0;
  for (const tok of qTokens) {
    if (meta.includes(tok)) {
      sc += isNamedSubject ? 44 : 28;
      matchedTokens++;
    }
  }
  if (isNamedSubject && qTokens.length >= 2 && matchedTokens >= Math.min(2, qTokens.length)) {
    sc += 34;
  }
  // High-craft production signals: view popularity & verified/official channels
  const views = Number(e?.view_count) || 0;
  if (views >= 10_000) {
    sc += Math.min(36, Math.log10(views) * 5.2);
  } else if (views > 0 && views < 1_000) {
    sc -= 18;
  }
  if (e?.channel_is_verified || /\bofficial\b/i.test(uploader)) {
    sc += 22;
  }
  if (isNamedSubject) {
    if (CLEAN_SUBJECT_MEDIA_RE.test(title)) sc += 20;
    // Penalize unrelated real-world stock/drone clips on named-subject queries
    if (/\b(stock\s*footage|royalty\s*free|dji\s*phantom|mavic)\b/i.test(title)) sc -= 35;
  } else {
    if (PURE_BROLL_RE.test(title)) sc += 20;
  }
  const isShort = SHORTS_TITLE_RE.test(title) || entryUrl.includes("/shorts/");
  if (isPortrait) {
    if (isShort || PORTRAIT_SIGNAL_RE.test(title)) sc += 18;
  } else if (isShort) {
    sc -= 66;
  }
  if (LOW_CRAFT_NOISE_RE.test(title)) sc -= 46;
  const dur = Number(e?.duration) || 0;
  if (dur >= 15 && dur <= 360) sc += 12;
  else if (dur > 1200) sc -= 12;
  return sc;
}

async function searchYouTubeWithYtDlp(
  query,
  kind,
  limit = 6,
  searchMode = "stock_broll",
  orientation = "landscape"
) {
  const isNamedSubject = searchMode === "named_subject";
  const isPortrait = orientation === "portrait";
  const runSearch = async (qStr) => {
    let suffix = "";
    if (kind === "audio_bgm") {
      // Prioritize high-craft soundtracks & instrumental scores rather than forcing low-craft "no copyright music"
      suffix =
        isNamedSubject || /\b(ost|soundtrack|theme|score|orchestra|symphony|instrumental|music|piano|ambient)\b/i.test(qStr)
          ? ""
          : "instrumental soundtrack";
    } else if (kind === "audio_sfx") {
      suffix = "sound effect";
    } else if (!isNamedSubject) {
      if (isPortrait) {
        suffix = /\b(vertical|portrait|shorts?|9[:x]16)\b/i.test(qStr) ? "" : "4k vertical";
      } else {
        // "4k cinematic" avoids low-effort "FREE STOCK B-ROLL" drone spam while surfacing high-craft cinematography
        suffix = /\b(4k|8k|cinematic|hdr|timelapse|aerial)\b/i.test(qStr) ? "" : "4k cinematic";
      }
    }
    const finalQuery = suffix ? `${qStr} ${suffix}` : qStr;
    const searchExpr = `ytsearch${Math.min(16, limit + 10)}:${finalQuery}`;
    const { stdout } = await execFileAsync(
      "yt-dlp",
      ["--dump-single-json", "--flat-playlist", "--no-warnings", "--", searchExpr],
      { timeout: 14000, maxBuffer: 8 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout);
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    const maxDur = kind === "audio_sfx" ? 90 : 3600;
    const minDur = kind === "audio_sfx" ? 1 : kind === "audio_bgm" ? 20 : 4;
    const watermarkedRe =
      /motionplaces|shutterstock|getty\s*images?|istock|pond5|storyblocks|adobe\s*stock|alamy|envato|vecteezy|videezy|123rf|depositphotos|dreamstime|artgrid|filmpac|criticalpast|british\s*path[eé]|ap\s*archive|reuters\s*archive|periscopefilm|motionelements|footage\s*island|\bb[\s-]?roll\s*[-:]|watermark\s*preview|preview\s*only|promo\s*video/i;

    const qTokens = tokenizeQuery(qStr, SEARCH_TOKEN_STOPWORDS);

    const filtered = entries.filter((e) => {
      if (!e || !e.id) return false;
      if (e.is_live || e.live_status === "is_live") return false;
      const d = Number(e.duration) || 0;
      if (d > 0 && (d < minDur || d > maxDur)) return false;
      const metaStr = `${e.title || ""} ${e.uploader || ""} ${e.channel || ""}`;
      if (watermarkedRe.test(metaStr)) return false;
      if (/\b24\/7\b|\blive\s*(?:radio|stream)\b/i.test(metaStr)) return false;
      // For named subjects, reject entries whose title/channel share ZERO core entity tokens
      if (isNamedSubject && qTokens.length > 0) {
        const lowerMeta = metaStr.toLowerCase();
        const hits = qTokens.filter((tok) => lowerMeta.includes(tok)).length;
        if (hits === 0) return false;
      }
      return true;
    });

    if (kind === "video" || kind === "audio_bgm" || isNamedSubject) {
      filtered.sort(
        (a, b) =>
          scoreYouTubeCandidate(b, { qTokens, isNamedSubject, orientation }) -
          scoreYouTubeCandidate(a, { qTokens, isNamedSubject, orientation })
      );
    }

    return filtered
      .slice(0, limit)
      .map((e) => {
        const dur = Number(e.duration) || 0;
        const ytUrl = `https://www.youtube.com/watch?v=${e.id}`;
        const thumb =
          (Array.isArray(e.thumbnails) && e.thumbnails[e.thumbnails.length - 1]?.url) ||
          `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`;
        const isAudio = kind === "audio_bgm" || kind === "audio_sfx";
        const views = Number(e.view_count) || undefined;
        const verified = Boolean(e.channel_is_verified);
        return {
          id: `yt_${e.id}`,
          kind: isAudio ? "audio" : "video",
          title: safeSlice(String(e.title || query).trim(), 90),
          source: "youtube",
          license: "YouTube",
          creator: safeSlice(String(e.uploader || e.channel || "").trim(), 60),
          durationSec: dur,
          downloadUrl: ytUrl,
          thumbnailUrl: thumb,
          pageUrl: ytUrl,
          // Leave clipStartSec/clipEndSec undefined for auto-scouted videos so importOnlineResource
          // picks the exact best chapter / Most-Replayed heatmap moment instead of blind 4s..18s!
          clipStartSec: isAudio ? 0 : undefined,
          clipEndSec: isAudio && dur > BGM_AUDIO_CAP_SEC + 5 ? BGM_AUDIO_CAP_SEC : undefined,
          viewCount: views,
          channelVerified: verified || undefined,
          tags: [isAudio ? "bgm" : isNamedSubject ? "subject" : "cinematic", "youtube"],
        };
      });
  };
  try {
    const first = await runSearch(query);
    if (first.length > 0) return first;
    // Retry with shorter 3-word query if overly specific terms returned 0 hits
    const shortQ = String(query || "").trim().split(/\s+/).slice(0, 3).join(" ");
    if (shortQ && shortQ !== query.trim()) {
      return await runSearch(shortQ);
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Multi-provider online resource search (zero API keys required; automatically boosts with Pexels/Pixabay if configured).
 * Routes named-subject queries to entity-capable providers (YouTube / Wikipedia / Wikimedia) instead of generic stock!
 */
export async function searchOnlineResources({
  kind = "video",
  query = "",
  orientation = "landscape",
  limit = 6,
  searchMode = "auto",
  pexelsKey = "",
  pixabayKey = "",
}) {
  const q = String(query || "").trim();
  if (!q) return { query: "", kind, searchMode: "stock_broll", candidates: [] };
  const cap = Math.max(2, Math.min(12, Number(limit) || 6));
  const resolvedMode = inferResourceSearchMode(q, kind, searchMode);

  const wantsSpace =
    /space|earth|planet|nasa|rocket|orbit|galaxy|cosmos|satellite|moon|mars|jupiter|ganymede|mercury|saturn|europa|io|callisto|crater|nebula|solar\s*system|astronomy|hubble|james\s*webb|galileo|juno|太空|宇宙|地球|火箭|星球|木卫|木星|水星|撞击坑|星云|太阳系/i.test(
      q
    );

  let batches = [];
  if (kind === "audio_bgm" || kind === "audio") {
    // Lead with high-craft YouTube soundtracks/scores ahead of Openverse hobby audio
    batches = await Promise.all([
      searchYouTubeWithYtDlp(q, "audio_bgm", cap, resolvedMode),
      searchOpenverseAudio(q, false, Math.max(2, Math.floor(cap * 0.35))),
    ]);
  } else if (kind === "audio_sfx") {
    batches = await Promise.all([
      searchOpenverseAudio(q, true, cap),
      searchYouTubeWithYtDlp(q, "audio_sfx", Math.max(2, Math.floor(cap / 2)), "stock_broll"),
    ]);
  } else if (kind === "photo") {
    if (resolvedMode === "named_subject") {
      batches = await Promise.all([
        wantsSpace ? searchNasaImages(q, Math.ceil(cap * 0.7)) : Promise.resolve([]),
        searchWikipediaPageImages(q, Math.ceil(cap * 0.7)),
        searchWikimediaImages(q, Math.ceil(cap * 0.6)),
        searchOpenverseImages(q, orientation, Math.ceil(cap * 0.5)),
      ]);
    } else {
      batches = await Promise.all([
        wantsSpace ? searchNasaImages(q, Math.ceil(cap * 0.7)) : Promise.resolve([]),
        searchPexels(q, "photo", orientation, pexelsKey, Math.ceil(cap * 0.5)),
        searchPixabay(q, "photo", pixabayKey, Math.ceil(cap * 0.5)),
        searchWikipediaPageImages(q, Math.ceil(cap * 0.6)),
        searchWikimediaImages(q, Math.ceil(cap * 0.6)),
        searchOpenverseImages(q, orientation, Math.ceil(cap * 0.5)),
      ]);
    }
  } else if (resolvedMode === "named_subject") {
    // Named-subject video: skip generic stock agencies (Pexels/Pixabay) so authentic subject footage is never crowded out
    batches = await Promise.all([
      wantsSpace ? searchNasaVideos(q, 4) : Promise.resolve([]),
      searchYouTubeWithYtDlp(q, "video", cap, "named_subject", orientation),
    ]);
  } else {
    // Generic scenic/lifestyle video B-roll
    batches = await Promise.all([
      wantsSpace ? searchNasaVideos(q, 4) : Promise.resolve([]),
      searchPexels(q, "video", orientation, pexelsKey, Math.ceil(cap * 0.5)),
      searchPixabay(q, "video", pixabayKey, Math.ceil(cap * 0.5)),
      searchYouTubeWithYtDlp(q, "video", cap, "stock_broll", orientation),
    ]);
  }

  // Interleave results across providers so top picks show diversity
  const merged = [];
  const seenUrls = new Set();
  const maxLen = Math.max(0, ...batches.map((b) => b.length));
  for (let i = 0; i < maxLen; i++) {
    for (const list of batches) {
      const item = list[i];
      if (!item || !item.downloadUrl || seenUrls.has(item.downloadUrl)) continue;
      seenUrls.add(item.downloadUrl);
      merged.push(item);
      if (merged.length >= cap) break;
    }
    if (merged.length >= cap) break;
  }

  return { query: q, kind, searchMode: resolvedMode, candidates: merged };
}

// ── Media Probing, Keyframe Extraction & Project Registration ────────────────

async function probeMediaFile(filePath) {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,width,height,r_frame_rate",
        "-of",
        "json",
        filePath,
      ],
      { maxBuffer: 5 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout);
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === "video");
    const aStream = streams.find((s) => s.codec_type === "audio");
    let fps = 30;
    if (vStream?.r_frame_rate && String(vStream.r_frame_rate).includes("/")) {
      const [num, den] = String(vStream.r_frame_rate).split("/").map(Number);
      if (num > 0 && den > 0) fps = Math.round((num / den) * 100) / 100;
    }
    const duration = Number(parsed.format?.duration);
    return {
      width: Number(vStream?.width) || 0,
      height: Number(vStream?.height) || 0,
      duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
      fps: Number.isFinite(fps) && fps >= 1 && fps <= 120 ? fps : 30,
      hasAudio: Boolean(aStream),
    };
  } catch (err) {
    if (err && err.code === "ENOENT") {
      const msg =
        "ffprobe was not found on PATH. Install FFmpeg (e.g. `brew install ffmpeg` on macOS or `apt install ffmpeg` on Linux) so OpenVideo can inspect and render media.";
      console.error(`[resourceScout] ${msg}`);
      const missingErr = new Error(msg);
      missingErr.code = "FFPROBE_MISSING";
      missingErr.statusCode = 500;
      throw missingErr;
    }
    return { width: 0, height: 0, duration: 0, fps: 30, hasAudio: false };
  }
}

async function extractVideoKeyframes(videoPath, thumbDir, assetId, durationSec) {
  fs.mkdirSync(thumbDir, { recursive: true });
  const fractions = durationSec >= 25 ? [0.08, 0.24, 0.42, 0.58, 0.76, 0.9] : [0.12, 0.36, 0.62, 0.85];
  const keyframes = [];
  for (let i = 0; i < fractions.length; i++) {
    const t = Math.max(0, Math.min(Math.max(0, durationSec - 0.15), durationSec * fractions[i]));
    const kfOut = path.join(thumbDir, `${assetId}_kf${i}.jpg`);
    try {
      await execFileAsync("ffmpeg", [
        "-y",
        "-loglevel",
        "error",
        "-ss",
        t.toFixed(2),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-vf",
        "scale='min(420,iw)':-2",
        "-q:v",
        "4",
        kfOut,
      ]);
      if (fs.existsSync(kfOut)) {
        keyframes.push({
          time: Math.round(t * 10) / 10,
          thumb_path: kfOut,
          caption: null,
        });
      }
    } catch {
      // skip single frame error
    }
  }
  return keyframes;
}

function nextAssetId(project, prefix) {
  const existing = new Set((project.assets || []).map((a) => a.id));
  let n = (project.assets || []).filter((a) => a.id?.startsWith(prefix)).length + 1;
  while (existing.has(`${prefix}${String(n).padStart(2, "0")}`)) n++;
  return `${prefix}${String(n).padStart(2, "0")}`;
}

/**
 * Join yt-dlp section downloads (`<prefix><n>.<ext>`, same source stream) into one MP4 via the concat
 * demuxer, falling back to the first section if stream parameters differ. Section files are removed.
 */
export async function concatSectionFiles(dir, prefix, outPath, execFileImpl = execFileAsync) {
  const parts = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix))
    .sort((a, b) => (parseInt(a.slice(prefix.length), 10) || 0) - (parseInt(b.slice(prefix.length), 10) || 0))
    .map((f) => path.join(dir, f));
  if (parts.length === 0) throw new Error("Video sections could not be saved locally.");
  const listPath = path.join(dir, `${prefix}list.txt`);
  try {
    if (parts.length === 1) {
      fs.renameSync(parts[0], outPath);
      return;
    }
    fs.writeFileSync(listPath, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"));
    try {
      await execFileImpl(
        "ffmpeg",
        ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", "-movflags", "+faststart", outPath],
        { timeout: 60000, maxBuffer: 4 * 1024 * 1024 }
      );
    } catch {
      fs.copyFileSync(parts[0], outPath);
    }
  } finally {
    fs.rmSync(listPath, { force: true });
    for (const p of parts) fs.rmSync(p, { force: true });
  }
}

/**
 * Resolve the effective clip window for a yt-dlp video download.
 * Falls back to a bounded 6s..22s window if `--dump-json` fails for an unsliced video
 * so a metadata lookup failure can never download & transcode a 1-hour video.
 */
export async function resolveYtDlpVideoWindow({
  url,
  clipStart = null,
  clipEnd = null,
  roleHint = "",
  title = "",
  execFileImpl = execFileAsync,
}) {
  let effStart = clipStart;
  let effEnd = clipEnd;
  let resolvedTitle = title;
  /** Disjoint highlight windows to download (1 for short sources / explicit ranges, up to 2 for long ones). */
  let sections = [];
  const hasExplicitRange = effStart != null && effEnd != null && effEnd > effStart;
  if (!hasExplicitRange) {
    try {
      const { stdout: infoRaw } = await execFileImpl(
        "yt-dlp",
        ["--dump-json", "--no-download", "--no-playlist", "--no-warnings", "--", url],
        { timeout: 14000, maxBuffer: 8 * 1024 * 1024 }
      );
      const info = JSON.parse(infoRaw);
      if (!resolvedTitle && info.title) resolvedTitle = String(info.title);
      const dur = Number(info.duration) || 0;
      if (dur > 24) {
        // Pick the highest-craft visual window using chapter matching -> Most-Replayed heatmap -> golden third.
        // Long sources yield a wider window so the editor can cut several distinct shots from one import.
        const targetLen = dur >= 120 ? LONG_SOURCE_WINDOW_SEC : DEFAULT_SOURCE_WINDOW_SEC;
        const windows = chooseSmartClipWindows(info, roleHint || title, targetLen);
        sections = windows.map((w) => ({
          startSec: w.startSec,
          endSec: w.endSec ?? Math.min(dur, w.startSec + targetLen / windows.length),
        }));
        effStart = sections[0].startSec;
        effEnd = sections[sections.length - 1].endSec;
      }
    } catch {
      if (effStart == null && effEnd == null) {
        effStart = 6;
        effEnd = 22;
      }
    }
  }
  if (sections.length === 0 && effStart != null && effEnd != null && effEnd > effStart) {
    sections = [{ startSec: effStart, endSec: effEnd }];
  }
  return { startSec: effStart, endSec: effEnd, sections, title: resolvedTitle };
}

/**
 * Normalize VP9/AV1 or non-yuv420p MP4 downloads to bounded H.264 BT.709 MP4,
 * guaranteeing explicit process limits and temp-file cleanup on failure.
 */
export async function normalizeVideoToH264(localVideoPath, execFileImpl = execFileAsync) {
  if (!localVideoPath || !fs.existsSync(localVideoPath)) return false;
  try {
    const { stdout: codecOut } = await execFileImpl(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,pix_fmt",
        "-of",
        "csv=p=0",
        localVideoPath,
      ],
      { timeout: 10000, maxBuffer: 2 * 1024 * 1024 }
    );
    const [vCodec = "", pixFmt = ""] = String(codecOut || "").trim().split(",");
    if (vCodec && (vCodec !== "h264" || (pixFmt && pixFmt !== "yuv420p"))) {
      const normPath = localVideoPath.replace(/\.mp4$/i, "_h264.mp4");
      let renamed = false;
      try {
        await execFileImpl(
          "ffmpeg",
          [
            "-y",
            "-loglevel",
            "error",
            "-i",
            localVideoPath,
            "-vf",
            "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            normPath,
          ],
          { timeout: 60000, maxBuffer: 4 * 1024 * 1024 }
        );
        if (fs.existsSync(normPath) && fs.statSync(normPath).size > 1024) {
          fs.renameSync(normPath, localVideoPath);
          renamed = true;
          return true;
        }
      } finally {
        if (!renamed) {
          fs.rmSync(normPath, { force: true });
        }
      }
    }
  } catch {
    // keep original mp4 if normalization fails
  }
  return false;
}

/**
 * Download & index an online video, photo, audio track, or YouTube/Bilibili URL (with optional start/end clipping!)
 * straight into an active OpenVideo `.vproj` project.
 */
export async function importOnlineResource({
  projectDir,
  url,
  kind = "auto",
  title = "",
  source = "online",
  creator = "",
  license = "",
  pageUrl = "",
  startSec,
  endSec,
  roleHint = "",
  runCli,
}) {
  const checked = await assertSafeOutboundUrl(url, { allowLocalhost: false });
  const cleanUrl = checked.url;
  const pfile = path.join(projectDir, "project.json");
  if (!projectDir || !fs.existsSync(pfile)) {
    throw new Error("Active project not found.");
  }

  const uploadDir = path.join(projectDir, "uploads");
  const thumbDir = path.join(projectDir, "thumbs");
  const proxyDir = path.join(projectDir, "proxies");
  fs.mkdirSync(uploadDir, { recursive: true });
  fs.mkdirSync(thumbDir, { recursive: true });
  fs.mkdirSync(proxyDir, { recursive: true });

  const hasRange =
    Number.isFinite(Number(startSec)) &&
    Number.isFinite(Number(endSec)) &&
    Number(endSec) > Number(startSec);
  const clipStart = hasRange ? Math.max(0, Number(startSec)) : null;
  const clipEnd = hasRange ? Math.max(clipStart + 1, Number(endSec)) : null;

  // Resolve "auto" kind from URL extension or platform
  let resolvedKind = kind;
  if (resolvedKind === "auto") {
    if (/\.(mp3|wav|m4a|ogg|flac|aac)(\?|$)/i.test(cleanUrl)) resolvedKind = "audio";
    else if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(cleanUrl)) resolvedKind = "photo";
    else if (/\.(mp4|mov|webm|m4v)(\?|$)/i.test(cleanUrl)) resolvedKind = "video";
    else resolvedKind = "video";
  }
  if (resolvedKind === "audio_bgm" || resolvedKind === "audio_sfx") resolvedKind = "audio";

  const stamp = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const slug = safeSlug(title || path.basename(new URL(cleanUrl).pathname), resolvedKind);
  const buildAttribution = (resolvedTitle) => ({
    source: String(source || "online"),
    title: String(resolvedTitle || title || slug).slice(0, 120),
    creator: creator ? String(creator).slice(0, 80) : null,
    license: license ? String(license).slice(0, 60) : null,
    url: String(pageUrl || cleanUrl).slice(0, 300),
  });

  // ── 1. AUDIO IMPORT (direct MP3/WAV OR YouTube/Bilibili via yt-dlp) ──
  if (resolvedKind === "audio") {
    let localAudioPath = "";
    let finalTitle = title;
    if (isYtDlpPlatformUrl(cleanUrl)) {
      const outTpl = path.join(uploadDir, `${slug}_${stamp}.%(ext)s`);
      const args = [
        "--no-playlist",
        "--no-warnings",
        "-x",
        "--audio-format",
        "mp3",
        "--audio-quality",
        "2",
        "--print",
        "after_move:filepath",
        "-o",
        outTpl,
      ];
      if (isBilibiliUrl(cleanUrl)) {
        args.push(
          "--referer",
          "https://www.bilibili.com/",
          "--user-agent",
          USER_AGENT,
          "--downloader-args",
          "ffmpeg_i:-headers 'Referer: https://www.bilibili.com/\r\n'"
        );
      }
      if (hasRange) {
        args.push("--download-sections", `*${formatSectionTime(clipStart)}-${formatSectionTime(clipEnd)}`);
      } else {
        // Cap anonymous YouTube audio downloads at 150s (2m30s) so 90-150s edits never loop awkwardly
        args.push("--download-sections", "*0:00-2:30");
      }
      args.push("--", cleanUrl);
      try {
        const { stdout } = await execFileAsync("yt-dlp", args, {
          timeout: 60000,
          maxBuffer: 10 * 1024 * 1024,
        });
        localAudioPath = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .pop();
      } catch (err) {
        const msg = err?.stderr || err?.message || String(err);
        if (
          isBilibiliUrl(cleanUrl) &&
          /412|567|403|cookie|login|vip|no video formats|unable to extract/i.test(msg)
        ) {
          throw new Error(
            "Bilibili blocked anonymous audio download for this URL (requires login/region access). Try a YouTube/Openverse track or ask Resource Scout to find a similar royalty-free BGM."
          );
        }
        const cleanMsg = String(msg).split("; please report this issue")[0].trim();
        throw new Error(`Audio download failed: ${cleanMsg.slice(0, 220)}`);
      }
    } else {
      const extMatch = cleanUrl.match(/\.(mp3|wav|m4a|ogg|flac|aac)(?:\?|$)/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : "mp3";
      localAudioPath = path.join(uploadDir, `${slug}_${stamp}.${ext}`);
      await downloadFileDirect(cleanUrl, localAudioPath, 40 * 1024 * 1024);
      if (hasRange) {
        const trimmed = path.join(uploadDir, `${slug}_${stamp}_trim.mp3`);
        await execFileAsync("ffmpeg", [
          "-y",
          "-loglevel",
          "error",
          "-ss",
          String(clipStart),
          "-to",
          String(clipEnd),
          "-i",
          localAudioPath,
          "-c:a",
          "libmp3lame",
          "-b:a",
          "192k",
          trimmed,
        ]);
        fs.rmSync(localAudioPath, { force: true });
        localAudioPath = trimmed;
      }
    }

    if (!localAudioPath || !fs.existsSync(localAudioPath)) {
      throw new Error("Audio file could not be saved locally.");
    }

    const meta = await probeMediaFile(localAudioPath);
    return await withProjectLock(projectDir, async () => {
      // Use Rust video-cli add-audio to compute real BPM, beat grid, energy curve & speech segments!
      if (typeof runCli === "function") {
        try {
          const analyzed = await runCli([
            "add-audio",
            "--file",
            localAudioPath,
            "--project",
            projectDir,
          ]);
          const refreshed = JSON.parse(fs.readFileSync(pfile, "utf8"));
          const target = refreshed.assets.find((a) => a.id === analyzed.id);
          if (target) {
            target.attribution = buildAttribution(finalTitle || target.filename);
            target.signals.visual_caption = `${finalTitle || target.filename} (${source}${license ? ` · ${license}` : ""})`;
            target.signals.tags = Array.from(
              new Set([...(target.signals.tags || []), "sourced", source, "audio"])
            );
            writeJsonAtomic(pfile, refreshed);
          }
          return { ok: true, asset: target || analyzed, project: refreshed };
        } catch {
          // fall through to ffprobe registration
        }
      }

      const freshProject = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const id = nextAssetId(freshProject, "a");
      const asset = {
        id,
        path: localAudioPath,
        filename: path.basename(localAudioPath),
        kind: "audio",
        width: 0,
        height: 0,
        duration_sec: Math.round((meta.duration || 30) * 100) / 100,
        fps: 0,
        has_audio: true,
        proxy_path: localAudioPath,
        thumb_path: "",
        keyframes: [],
        captured_at: null,
        data_preview: null,
        scene_config: null,
        attribution: buildAttribution(finalTitle || path.basename(localAudioPath)),
        signals: {
          sharpness: 50,
          brightness: 0.5,
          contrast: 0.5,
          saturation: 0.4,
          quality_score: 50,
          orientation: "landscape",
          scene_group: 0,
          culled: false,
          cull_reason: null,
          dominant_hex: "#20242c",
          beats: [],
          bpm: null,
          energy_curve: [],
          speech_segments: [],
          transcript: null,
          visual_caption: `${finalTitle || path.basename(localAudioPath)} (${source}${license ? ` · ${license}` : ""})`,
          tags: ["sourced", source, "audio", ESTIMATED_SIGNALS_TAG],
        },
      };
      freshProject.assets = [...(freshProject.assets || []), asset];
      writeJsonAtomic(pfile, freshProject);
      return { ok: true, asset, project: freshProject };
    });
  }

  // ── 2. PHOTO IMPORT (Openverse / Wikimedia / Pexels / direct image URL) ──
  if (resolvedKind === "photo") {
    const rawPath = path.join(uploadDir, `p_${slug}_${stamp}.img`);
    await downloadFileDirect(cleanUrl, rawPath, 25 * 1024 * 1024);

    const proxyPath = path.join(proxyDir, `p_${slug}_${stamp}.jpg`);
    const thumbPath = path.join(thumbDir, `p_${slug}_${stamp}.jpg`);
    await execFileAsync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      rawPath,
      "-vf",
      "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease",
      "-frames:v",
      "1",
      "-q:v",
      "2",
      proxyPath,
    ]);
    await execFileAsync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      proxyPath,
      "-vf",
      "scale='min(360,iw)':'min(360,ih)':force_original_aspect_ratio=decrease",
      "-frames:v",
      "1",
      "-q:v",
      "4",
      thumbPath,
    ]);
    fs.rmSync(rawPath, { force: true });

    const meta = await probeMediaFile(proxyPath);
    const w = meta.width || 1920;
    const h = meta.height || 1080;

    return await withProjectLock(projectDir, async () => {
      // Upgrade sourced photo with real Rust visual signal analysis when video-cli is available
      if (typeof runCli === "function") {
        try {
          const ingested = await runCli([
            "ingest-media",
            "--file",
            proxyPath,
            "--project",
            projectDir,
            "--filename",
            `${slug}.jpg`,
            "--kind",
            "photo",
          ]);
          if (ingested?.asset && ingested?.project) {
            const pNext = ingested.project;
            const hit = pNext.assets.find((a) => a.id === ingested.asset.id);
            if (hit) {
              hit.attribution = buildAttribution(title || slug);
              hit.signals.tags = Array.from(new Set([...(hit.signals.tags || []), "sourced", source, "photo"]));
              writeJsonAtomic(pfile, pNext);
              return { ok: true, asset: hit, project: pNext };
            }
          }
        } catch {
          // fall back to inline record below
        }
      }
      const freshProject = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const id = nextAssetId(freshProject, "p");
      const sceneNum =
        Math.max(0, ...(freshProject.assets || []).map((a) => Number(a.signals?.scene_group) || 0)) + 1;
      const asset = {
        id,
        path: proxyPath,
        filename: `${slug}.jpg`,
        kind: "photo",
        width: w,
        height: h,
        duration_sec: 3.0,
        fps: 30,
        has_audio: false,
        proxy_path: proxyPath,
        thumb_path: thumbPath,
        keyframes: [],
        captured_at: null,
        data_preview: null,
        scene_config: null,
        attribution: buildAttribution(title || slug),
        signals: {
          sharpness: 50,
          brightness: 0.5,
          contrast: 0.5,
          saturation: 0.5,
          quality_score: 50,
          orientation: h > w ? "portrait" : "landscape",
          scene_group: sceneNum,
          culled: false,
          cull_reason: null,
          dominant_hex: "#20242c",
          beats: [],
          bpm: null,
          energy_curve: [],
          speech_segments: [],
          transcript: null,
          visual_caption: null,
          visual_indexed: false,
          tags: ["sourced", source, "photo", ESTIMATED_SIGNALS_TAG],
        },
      };
      freshProject.assets = [...(freshProject.assets || []), asset];
      writeJsonAtomic(pfile, freshProject);
      return { ok: true, asset, project: freshProject };
    });
  }

  // ── 3. VIDEO B-ROLL / URL CLIP IMPORT (yt-dlp OR direct MP4) ──
  const localVideoPath = path.join(uploadDir, `v_${slug}_${stamp}.mp4`);
  let finalTitle = title;

  if (isYtDlpPlatformUrl(cleanUrl)) {
    const resolvedWin = await resolveYtDlpVideoWindow({
      url: cleanUrl,
      clipStart,
      clipEnd,
      roleHint,
      title: finalTitle,
    });
    const sections = resolvedWin.sections;
    const multiSection = sections.length > 1;
    finalTitle = resolvedWin.title;

    const buildYtDlpArgs = (outPath, section) => {
      const a = [
        "--no-playlist",
        "--no-warnings",
        // Prefer the sharpest stream whose SHORT side is <=1080 (so vertical 1080x1920 is kept instead of
        // downgrading to 608x1080), avoiding AV1 when an equivalent VP9/H.264 stream exists.
        "-f",
        "bv*[vcodec!*=av01]+ba/bv*+ba/b",
        "-S",
        "res:1080,fps",
        "--merge-output-format",
        "mp4",
        "-o",
        outPath,
      ];
      if (isBilibiliUrl(cleanUrl)) {
        a.push("--referer", "https://www.bilibili.com/", "--user-agent", USER_AGENT);
      }
      if (section) {
        a.push(
          "--download-sections",
          `*${formatSectionTime(section.startSec)}-${formatSectionTime(section.endSec)}`,
          "--force-keyframes-at-cuts"
        );
      }
      a.push("--", cleanUrl);
      return a;
    };

    try {
      if (multiSection) {
        // Download each highlight window to its own explicit file in parallel so yt-dlp never overwrites
        // or collapses sections regardless of yt-dlp version, then join via concat demuxer.
        await Promise.all(
          sections.map((sec, idx) =>
            execFileAsync(
              "yt-dlp",
              buildYtDlpArgs(path.join(uploadDir, `v_${slug}_${stamp}.sec${idx + 1}.mp4`), sec),
              { timeout: 90000, maxBuffer: 12 * 1024 * 1024 }
            )
          )
        );
      } else {
        await execFileAsync("yt-dlp", buildYtDlpArgs(localVideoPath, sections[0] || null), {
          timeout: 90000,
          maxBuffer: 12 * 1024 * 1024,
        });
      }
    } catch (err) {
      if (multiSection) {
        // Clean up any partial section files if one parallel download failed
        for (let idx = 0; idx < sections.length; idx++) {
          fs.rmSync(path.join(uploadDir, `v_${slug}_${stamp}.sec${idx + 1}.mp4`), { force: true });
        }
      }
      const msg = err?.stderr || err?.message || String(err);
      if (
        isBilibiliUrl(cleanUrl) &&
        /412|567|403|cookie|login|vip|no video formats|unable to extract/i.test(msg)
      ) {
        throw new Error(
          "Bilibili blocked anonymous video download for this URL (requires login/region access). OpenVideo can still use it as a style reference or scout online footage instead."
        );
      }
      const cleanMsg = String(msg).split("; please report this issue")[0].trim();
      throw new Error(`Video download failed: ${cleanMsg.slice(0, 220)}`);
    }

    if (multiSection) {
      await concatSectionFiles(uploadDir, `v_${slug}_${stamp}.sec`, localVideoPath);
    }
    // Normalize VP9/AV1 downloads to crisp high-bitrate H.264 BT.709 MP4 so WebView & FFmpeg playback is 100% native
    await normalizeVideoToH264(localVideoPath);
  } else {
    const rawTmp = path.join(uploadDir, `v_${slug}_${stamp}_raw.mp4`);
    await downloadFileDirect(cleanUrl, rawTmp, 120 * 1024 * 1024);
    if (hasRange) {
      await execFileAsync("ffmpeg", [
        "-y",
        "-loglevel",
        "error",
        "-ss",
        String(clipStart),
        "-to",
        String(clipEnd),
        "-i",
        rawTmp,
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
        localVideoPath,
      ]);
      fs.rmSync(rawTmp, { force: true });
    } else {
      fs.renameSync(rawTmp, localVideoPath);
    }
  }

  if (!fs.existsSync(localVideoPath)) {
    throw new Error("Video clip could not be saved locally.");
  }

  // Primary path: unified Rust scene-cut keyframes, multi-frame sharpness & audio-class DSP!
  if (typeof runCli === "function") {
    const cliResult = await withProjectLock(projectDir, async () => {
      try {
        const ingested = await runCli([
          "ingest-media",
          "--file",
          localVideoPath,
          "--project",
          projectDir,
          "--filename",
          `${slug}.mp4`,
          "--kind",
          "video",
        ]);
        if (ingested?.asset && ingested?.project) {
          const pNext = ingested.project;
          const hit = pNext.assets.find((a) => a.id === ingested.asset.id);
          if (hit) {
            hit.attribution = buildAttribution(finalTitle || slug);
            hit.signals.tags = Array.from(new Set([...(hit.signals.tags || []), "sourced", source, "video", "broll"]));
            writeJsonAtomic(pfile, pNext);
            return { ok: true, asset: hit, project: pNext };
          }
        }
      } catch {
        // fall back to inline JS extraction below
      }
      return null;
    });
    if (cliResult) return cliResult;
  }

  const meta = await probeMediaFile(localVideoPath);
  const w = meta.width || 1280;
  const h = meta.height || 720;
  const dur = Math.round((meta.duration || 8.0) * 100) / 100;
  const keyframes = await extractVideoKeyframes(localVideoPath, thumbDir, `v_${slug}_${stamp}`, dur);
  const thumbPath = keyframes[0]?.thumb_path || "";

  return await withProjectLock(projectDir, async () => {
    const freshProject = JSON.parse(fs.readFileSync(pfile, "utf8"));
    const id = nextAssetId(freshProject, "v");
    const sceneNum =
      Math.max(0, ...(freshProject.assets || []).map((a) => Number(a.signals?.scene_group) || 0)) + 1;

    const asset = {
      id,
      path: localVideoPath,
      filename: `${slug}.mp4`,
      kind: "video",
      width: w,
      height: h,
      duration_sec: dur,
      fps: meta.fps || 30,
      has_audio: meta.hasAudio,
      proxy_path: localVideoPath,
      thumb_path: thumbPath,
      keyframes,
      captured_at: null,
      data_preview: null,
      scene_config: null,
      attribution: buildAttribution(finalTitle || slug),
      signals: {
        sharpness: 50,
        brightness: 0.5,
        contrast: 0.5,
        saturation: 0.5,
        quality_score: 50,
        orientation: h > w ? "portrait" : "landscape",
        scene_group: sceneNum,
        culled: false,
        cull_reason: null,
        dominant_hex: "#1c2230",
        beats: [],
        bpm: null,
        energy_curve: [],
        speech_segments: [],
        transcript: null,
        visual_caption: null,
        visual_indexed: false,
        tags: ["sourced", source, "video", "broll", ESTIMATED_SIGNALS_TAG],
      },
    };
    freshProject.assets = [...(freshProject.assets || []), asset];
    writeJsonAtomic(pfile, freshProject);
    return { ok: true, asset, project: freshProject };
  });
}
