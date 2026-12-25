import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const CACHE_DIR = path.join(os.tmpdir(), "openvideo_map_cache");

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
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
 * Fetch and stitch a crisp 4x3 (1024x768) real watermark-free street/dark/terrain map backdrop PNG,
 * cached on disk so repeated preview renders & 1080p MP4 exports are instant.
 */
export async function getMapSnapshotPng({ lat, lon, zoom = 11, style = "voyager" }) {
  const cLat = clamp(Number(lat) || 43.653, -80, 80);
  const cLon = clamp(Number(lon) || -79.383, -180, 180);
  const z = Math.round(clamp(Number(zoom) || 11, 3, 15));
  const cleanStyle =
    style === "dark" || style === "light" || style === "terrain" ? style : "voyager";

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const key = `map_v2_${cLat.toFixed(2)}_${cLon.toFixed(2)}_z${z}_${cleanStyle}.png`;
  const cachedPath = path.join(CACHE_DIR, key);
  if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 8192) {
    return cachedPath;
  }

  const { x: cx, y: cy, n } = latLonToTile(cLat, cLon, z);
  const coords = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -2; dx <= 1; dx++) {
      coords.push([(((cx + dx) % n) + n) % n, clamp(cy + dy, 0, n - 1)]);
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-tile-"));
  try {
    const tilePaths = await Promise.all(
      coords.map(async ([tx, ty], idx) => {
        const url = tileUrl(cleanStyle, z, tx, ty);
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
      })
    );

    const ffArgs = ["-y", "-loglevel", "error"];
    tilePaths.forEach((p) => ffArgs.push("-i", p));
    ffArgs.push(
      "-filter_complex",
      "[0:v][1:v][2:v][3:v]hstack=inputs=4[r0];[4:v][5:v][6:v][7:v]hstack=inputs=4[r1];[8:v][9:v][10:v][11:v]hstack=inputs=4[r2];[r0][r1][r2]vstack=inputs=3[out]",
      "-map",
      "[out]",
      cachedPath
    );
    await execFileAsync("ffmpeg", ffArgs, { timeout: 15000 });
    return cachedPath;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
