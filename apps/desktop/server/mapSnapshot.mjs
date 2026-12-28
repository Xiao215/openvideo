import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const CACHE_DIR = path.join(os.tmpdir(), "openvideo_map_cache");
export const MAX_CACHE_FILES = 100;
export const MAX_CACHE_BYTES = 150 * 1024 * 1024;
const MIN_VALID_PNG_BYTES = 8192;

const inFlight = new Map();

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Parse a latitude, longitude, or zoom value without clobbering 0 (Equator / Prime Meridian).
 */
export function parseCoordinate(val, fallback) {
  if (val === null || val === undefined || typeof val === "boolean") return fallback;
  const trimmed = String(val).trim();
  if (trimmed === "") return fallback;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return fallback;
  return num === 0 ? 0 : num;
}

export function resolveMapSnapshotParams({ lat, lon, zoom = 11, style = "voyager" } = {}) {
  const cLat = clamp(parseCoordinate(lat, 43.653), -80, 80);
  const cLon = clamp(parseCoordinate(lon, -79.383), -180, 180);
  const z = Math.round(clamp(parseCoordinate(zoom, 11), 3, 15));
  const cleanStyle =
    style === "dark" || style === "light" || style === "terrain" ? style : "voyager";
  const key = `map_v2_${cLat.toFixed(2)}_${cLon.toFixed(2)}_z${z}_${cleanStyle}.png`;
  return { lat: cLat, lon: cLon, zoom: z, style: cleanStyle, key };
}

function latLonToTile(lat, lon, zoom) {
  const latRad = (lat * Math.PI) / 180;
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return { x, y, n };
}

function tileUrl(style, z, x, y) {
  // Free, zero-API-key, zero-watermark ArcGIS / Esri public basemaps (note /tile/{z}/{y}/{x} order!)
  if (style === "dark") {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`;
  }
  if (style === "light") {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/${z}/${y}/${x}`;
  }
  if (style === "terrain") {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/${z}/${y}/${x}`;
  }
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
}

/**
 * LRU eviction sweep over map cache directory (by mtimeMs ascending), capping total file count and byte footprint.
 * Ignores active sibling `.tmp.png` files so in-flight atomic renders are never disturbed.
 */
export function evictMapCache(
  cacheDir = CACHE_DIR,
  { maxFiles = MAX_CACHE_FILES, maxBytes = MAX_CACHE_BYTES, protectedFiles = new Set() } = {}
) {
  if (!cacheDir || !fs.existsSync(cacheDir)) {
    return { evicted: 0, remainingFiles: 0, remainingBytes: 0 };
  }
  const entries = [];
  let totalBytes = 0;
  for (const name of fs.readdirSync(cacheDir)) {
    if (!name.endsWith(".png") || name.endsWith(".tmp.png")) continue;
    const filePath = path.join(cacheDir, name);
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile()) continue;
      entries.push({ filePath, size: st.size, mtimeMs: st.mtimeMs });
      totalBytes += st.size;
    } catch {
      // File may have been unlinked concurrently
    }
  }

  let remainingFiles = entries.length;
  if (remainingFiles <= maxFiles && totalBytes <= maxBytes) {
    return { evicted: 0, remainingFiles, remainingBytes: totalBytes };
  }

  entries.sort((a, b) => a.mtimeMs - b.mtimeMs || a.filePath.localeCompare(b.filePath));
  let evicted = 0;
  for (const entry of entries) {
    if (remainingFiles <= maxFiles && totalBytes <= maxBytes) break;
    if (protectedFiles && protectedFiles.has(entry.filePath)) continue;
    try {
      fs.unlinkSync(entry.filePath);
      evicted += 1;
      remainingFiles -= 1;
      totalBytes -= entry.size;
    } catch {
      // Ignore concurrent deletion
    }
  }
  return { evicted, remainingFiles, remainingBytes: Math.max(0, totalBytes) };
}

async function defaultFetchTile(url, tmpDir, idx) {
  const res = await fetch(url, {
    headers: { "User-Agent": "OpenVideo/0.1 (https://github.com/Xiao215/openvideo)" },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`Tile HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = (res.headers.get("content-type") || "").includes("png") ? "png" : "jpg";
  const out = path.join(tmpDir, `t${idx}.${ext}`);
  fs.writeFileSync(out, buf);
  return out;
}

async function defaultStitchTiles(tilePaths, outPath) {
  const ffArgs = ["-y", "-loglevel", "error"];
  tilePaths.forEach((p) => ffArgs.push("-i", p));
  ffArgs.push(
    "-filter_complex",
    "[0:v][1:v][2:v][3:v]hstack=inputs=4[r0];[4:v][5:v][6:v][7:v]hstack=inputs=4[r1];[8:v][9:v][10:v][11:v]hstack=inputs=4[r2];[r0][r1][r2]vstack=inputs=3[out]",
    "-map",
    "[out]",
    outPath
  );
  await execFileAsync("ffmpeg", ffArgs, { timeout: 15000 });
}

/**
 * Fetch and stitch a crisp 4x3 (1024x768) real watermark-free street/dark/terrain map backdrop PNG,
 * cached on disk with concurrent deduplication, atomic temp-file writes, and bounded LRU eviction.
 */
export async function getMapSnapshotPng({
  lat,
  lon,
  zoom = 11,
  style = "voyager",
  cacheDir = CACHE_DIR,
  fetchTile = defaultFetchTile,
  stitchTiles = defaultStitchTiles,
  maxCacheFiles = MAX_CACHE_FILES,
  maxCacheBytes = MAX_CACHE_BYTES,
} = {}) {
  const { lat: cLat, lon: cLon, zoom: z, style: cleanStyle, key } = resolveMapSnapshotParams({
    lat,
    lon,
    zoom,
    style,
  });

  fs.mkdirSync(cacheDir, { recursive: true });
  const cachedPath = path.join(cacheDir, key);
  try {
    if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > MIN_VALID_PNG_BYTES) {
      const now = new Date();
      try {
        fs.utimesSync(cachedPath, now, now);
      } catch {
        // Best-effort LRU touch
      }
      return cachedPath;
    }
  } catch {
    // Re-render if stat races with eviction
  }

  if (inFlight.has(cachedPath)) {
    return inFlight.get(cachedPath);
  }

  const renderPromise = (async () => {
    const { x: cx, y: cy, n } = latLonToTile(cLat, cLon, z);
    const coords = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -2; dx <= 1; dx++) {
        coords.push([(((cx + dx) % n) + n) % n, clamp(cy + dy, 0, n - 1)]);
      }
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-tile-"));
    const tmpOutPath = `${cachedPath}.${process.pid}.${crypto.randomUUID()}.tmp.png`;
    try {
      const tilePaths = await Promise.all(
        coords.map(async ([tx, ty], idx) => {
          const url = tileUrl(cleanStyle, z, tx, ty);
          return fetchTile(url, tmpDir, idx);
        })
      );

      await stitchTiles(tilePaths, tmpOutPath);

      if (!fs.existsSync(tmpOutPath) || fs.statSync(tmpOutPath).size <= MIN_VALID_PNG_BYTES) {
        throw new Error(`Map snapshot render produced invalid PNG (<=${MIN_VALID_PNG_BYTES} bytes)`);
      }

      fs.renameSync(tmpOutPath, cachedPath);
      evictMapCache(cacheDir, {
        maxFiles: maxCacheFiles,
        maxBytes: maxCacheBytes,
        protectedFiles: new Set([cachedPath]),
      });
      return cachedPath;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      try {
        if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath);
      } catch {
        // Already renamed or cleaned up
      }
    }
  })();

  inFlight.set(cachedPath, renderPromise);
  const cleanupInFlight = () => {
    if (inFlight.get(cachedPath) === renderPromise) {
      inFlight.delete(cachedPath);
    }
  };
  renderPromise.then(cleanupInFlight, cleanupInFlight);
  return renderPromise;
}
