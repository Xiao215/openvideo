import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CONFIG_DIR = path.join(os.homedir(), ".cutgraph");
export const USER_SETTINGS_FILE = path.join(CONFIG_DIR, "settings.json");

export function expandHomePath(p) {
  const s = String(p || "").trim();
  if (!s) return "";
  if (s === "~") return os.homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

export function loadUserSettingsRaw() {
  try {
    if (fs.existsSync(USER_SETTINGS_FILE)) {
      return JSON.parse(fs.readFileSync(USER_SETTINGS_FILE, "utf8"));
    }
  } catch {
    // ignore malformed file, caller will sanitize defaults
  }
  return null;
}

export function saveUserSettingsRaw(settings) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(USER_SETTINGS_FILE, JSON.stringify(settings, null, 2));
  return settings;
}

export function projectSettingsPath(projectDir) {
  if (!projectDir) return "";
  return path.join(projectDir, "settings.json");
}

export function loadProjectSettingsRaw(projectDir) {
  const p = projectSettingsPath(projectDir);
  if (!p) return null;
  try {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, "utf8"));
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveProjectSettingsRaw(projectDir, override) {
  const p = projectSettingsPath(projectDir);
  if (!p) return null;
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(p, JSON.stringify(override ?? {}, null, 2));
  return override;
}

function listCacheTargets(repoRoot, activeProjectDir) {
  const vprojDirs = new Set();
  const outRoot = path.join(repoRoot, "eval", "output");
  if (fs.existsSync(outRoot)) {
    for (const entry of fs.readdirSync(outRoot)) {
      if (entry.endsWith(".vproj")) {
        vprojDirs.add(path.join(outRoot, entry));
      }
    }
  }
  if (activeProjectDir && fs.existsSync(activeProjectDir)) {
    vprojDirs.add(activeProjectDir);
  }
  const cacheDirs = [];
  for (const dir of vprojDirs) {
    for (const sub of ["render_cache", "work", "cache", "tmp"]) {
      const target = path.join(dir, sub);
      if (fs.existsSync(target)) {
        cacheDirs.push(target);
      }
    }
  }
  return cacheDirs;
}

function measureDir(dirPath) {
  let bytes = 0;
  let files = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = measureDir(full);
        bytes += sub.bytes;
        files += sub.files;
      } else if (entry.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          files += 1;
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  return { bytes, files };
}

export function getRenderCacheStats(repoRoot, activeProjectDir = "") {
  const dirs = listCacheTargets(repoRoot, activeProjectDir);
  let totalBytes = 0;
  let fileCount = 0;
  for (const d of dirs) {
    const m = measureDir(d);
    totalBytes += m.bytes;
    fileCount += m.files;
  }
  return { totalBytes, fileCount, directories: dirs.length };
}

export function clearRenderCache(repoRoot, activeProjectDir = "") {
  const dirs = listCacheTargets(repoRoot, activeProjectDir);
  let freedBytes = 0;
  let removedFiles = 0;
  for (const d of dirs) {
    const m = measureDir(d);
    freedBytes += m.bytes;
    removedFiles += m.files;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore locked files
    }
  }
  return {
    ok: true,
    freedBytes,
    removedFiles,
    stats: getRenderCacheStats(repoRoot, activeProjectDir),
  };
}
