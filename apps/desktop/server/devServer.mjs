import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { safeJsonStringify, writeJsonAtomic } from "./jsonAtomic.mjs";
import { tryAcquireRenderLock, withProjectLock } from "./projectLock.mjs";
import { assertSafeOutboundUrl, readResponseBytes, safeFetch } from "./safeFetch.mjs";
import {
  callMcpTool,
  loadConnectorConfigs,
  queryGmailDirect,
  queryGoogleDriveDirect,
  saveConnectorConfigs,
  testMcpServer,
} from "./mcpBridge.mjs";
import {
  completeGoogleAuthCallback,
  createGoogleAuthSession,
  loadGoogleOAuthApp,
  refreshGoogleAccessToken,
  renderOAuthCallbackHtml,
  saveGoogleOAuthApp,
} from "./googleOAuth.mjs";
import {
  buildPrivacyBlurFfmpegFilter,
  filterCanvasCompositedOverlays,
  hasChromeExecutable,
  renderCustomCanvasBatchMovs,
} from "./render3dScene.mjs";
import { synthesizeMotionSfxWav } from "./synthDocumentarySfx.mjs";
import { synthesizeSfxTrack } from "./sfxSynth.mjs";
import {
  synthesizeVoiceoverTrack,
  synthesizeVoicePreviewBase64,
  probeTtsProvider,
} from "./ttsSynth.mjs";
import { alignWordsToWindows, transcribeMediaAsset } from "./transcribeAudio.mjs";
import { getMapSnapshotPng } from "./mapSnapshot.mjs";
import {
  fetchCandidateThumbnailsDataUrls,
  importOnlineResource,
  searchOnlineResources,
} from "./resourceScout.mjs";
import {
  USER_SETTINGS_FILE,
  clearRenderCache,
  expandHomePath,
  getRenderCacheStats,
  loadProjectSettingsRaw,
  loadUserSettingsRaw,
  projectSettingsPath,
  saveProjectSettingsRaw,
  saveUserSettingsRaw,
} from "./settingsStore.mjs";
import { handleAiProxyRoute } from "./routes/aiProxyRoute.mjs";
import { handleConnectorRoutes } from "./routes/connectorRoutes.mjs";
import { handleLocalMediaRoutes } from "./routes/localMediaRoutes.mjs";
import { handleProjectStateRoutes } from "./routes/projectStateRoutes.mjs";
import { handleReferenceBlueprintRoutes } from "./routes/referenceBlueprintRoutes.mjs";
import { handleSettingsAndUtilityRoutes } from "./routes/settingsRoutes.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const PORT = Number(process.env.STUDIO_API_PORT || 4242);

function resolveCliBinary() {
  const binName = process.platform === "win32" ? "video-cli.exe" : "video-cli";
  const release = path.join(REPO_ROOT, "target", "release", binName);
  if (fs.existsSync(release)) return release;
  const debug = path.join(REPO_ROOT, "target", "debug", binName);
  if (fs.existsSync(debug)) return debug;
  throw new Error("video-cli binary not built. Run `cargo build --release -p video-cli`.");
}

const activeRenderChildren = new Set();
const activeRenderAbortControllers = new Set();

function killChildGracefully(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const forceTimer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 2000);
  forceTimer.unref?.();
}

function runCli(args, opts = {}) {
  const bin = resolveCliBinary();
  const { signal, trackChild = false, childSet = null } = opts;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("CLI operation aborted"));
      return;
    }
    const child = execFile(
      bin,
      args,
      { maxBuffer: 25 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (stderr && stderr.trim()) {
          console.warn("[video-cli]", stderr.trim());
        }
        if (err) {
          reject(err);
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseErr) {
          reject(parseErr);
        }
      }
    );
    if (trackChild) activeRenderChildren.add(child);
    if (childSet) childSet.add(child);
    const onAbort = () => killChildGracefully(child);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => {
      if (trackChild) activeRenderChildren.delete(child);
      if (childSet) childSet.delete(child);
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    child.once("close", cleanup);
    child.once("error", cleanup);
  });
}

async function probeMedia(targetPath) {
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
        targetPath,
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
      console.error(`[devServer] ${msg}`);
      const missingErr = new Error(msg);
      missingErr.code = "FFPROBE_MISSING";
      missingErr.statusCode = 500;
      throw missingErr;
    }
    console.warn(
      `[devServer] ffprobe failed for ${path.basename(String(targetPath || ""))}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return { width: 0, height: 0, duration: 0, fps: 30, hasAudio: false };
  }
}

const MAX_JSON_BODY_BYTES = 32 * 1024 * 1024;
const MAX_RAW_UPLOAD_BYTES = 512 * 1024 * 1024;
const ALLOWED_CORS_HEADERS =
  "Content-Type, X-Project-Dir, X-File-Name, X-OpenVideo-Upload, X-Mime-Type, X-File-Width, X-File-Height";

function decodeHeaderValue(rawVal, checkPathExists = false) {
  const str = String(rawVal || "").trim();
  if (!str) return "";
  if (checkPathExists && fs.existsSync(str)) return str;
  if (/%[0-9a-fA-F]{2}/.test(str)) {
    try {
      return decodeURIComponent(str);
    } catch {
      return str;
    }
  }
  return str;
}

function streamRequestToFile(req, destPath, maxBytes) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    let settled = false;
    const ws = fs.createWriteStream(destPath);

    const cleanupFile = () => {
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // Ignore cleanup failure
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onReqError);
      req.off("aborted", onAborted);
      req.off("close", onReqClose);
      if (ws.closed) {
        cleanupFile();
        reject(err);
      } else {
        let finalized = false;
        const finishFail = () => {
          if (finalized) return;
          finalized = true;
          cleanupFile();
          reject(err);
        };
        ws.once("close", finishFail);
        ws.destroy();
      }
    };

    const onData = (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.pause();
        const err = new Error(`Upload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`);
        err.statusCode = 413;
        fail(err);
        return;
      }
      if (!ws.write(chunk)) {
        req.pause();
        ws.once("drain", () => {
          if (!settled) req.resume();
        });
      }
    };

    const onEnd = () => {
      ws.end();
    };

    const onReqError = (err) => fail(err);
    const onAborted = () => {
      const err = new Error("Upload aborted by client");
      err.statusCode = 499;
      fail(err);
    };
    const onReqClose = () => {
      if (!settled && !req.complete) onAborted();
    };

    ws.on("error", fail);
    ws.on("finish", () => {
      if (settled) return;
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onReqError);
      req.off("aborted", onAborted);
      req.off("close", onReqClose);
      resolve(totalBytes);
    });

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onReqError);
    req.on("aborted", onAborted);
    req.on("close", onReqClose);
  });
}

/**
 * Real document text extraction for PDF (pdftotext -> Python pypdf/fitz -> pure-Node FlateDecode stream decoder)
 * and Office/RTF docs (macOS textutil), avoiding garbled Latin-1 regex stubs!
 */
async function extractDocumentText(filePath, ext, buf) {
  const lower = String(ext || "").toLowerCase();
  if (lower === "pdf") {
    try {
      const { stdout } = await execFileAsync("pdftotext", ["-enc", "UTF-8", "--", filePath, "-"], {
        timeout: 12000,
        maxBuffer: 10 * 1024 * 1024,
      });
      if (stdout && stdout.trim().length >= 20) return stdout.trim();
    } catch {
      // fall through
    }
    try {
      const pyScript = `
import sys
p = sys.argv[1]
txt = ""
try:
    import pypdf
    r = pypdf.PdfReader(p)
    txt = "\\n".join((pg.extract_text() or "") for pg in r.pages)
except Exception:
    try:
        import fitz
        doc = fitz.open(p)
        txt = "\\n".join(pg.get_text() for pg in doc)
    except Exception:
        pass
sys.stdout.write(txt)
`;
      const { stdout } = await execFileAsync("python3", ["-c", pyScript, filePath], {
        timeout: 12000,
        maxBuffer: 10 * 1024 * 1024,
      });
      if (stdout && stdout.trim().length >= 20) return stdout.trim();
    } catch {
      // fall through to pure-Node FlateDecode PDF extractor
    }

    const extractedRuns = [];
    const extractTjText = (str) => {
      const literalMatches = str.match(/\((?:\\.|[^\\()])+\)/g) || [];
      for (const m of literalMatches) {
        if (extractedRuns.length >= 2500) break;
        const inner = m
          .slice(1, -1)
          .replace(/\\n/g, "\n")
          .replace(/\\r/g, "")
          .replace(/\\t/g, " ")
          .replace(/\\\(/g, "(")
          .replace(/\\\)/g, ")")
          .replace(/\\\\/g, "\\");
        if (/[a-zA-Z0-9\u4e00-\u9fff]{2}/.test(inner)) extractedRuns.push(inner);
      }
    };
    const MAX_PDF_STREAM_INFLATE_BYTES = 4 * 1024 * 1024;
    const MAX_PDF_CUMULATIVE_INFLATE_BYTES = 16 * 1024 * 1024;
    const MAX_PDF_STREAMS = 128;
    let cumulativeInflatedBytes = 0;
    let streamCount = 0;
    let pos = 0;
    const streamToken = Buffer.from("stream");
    const endStreamToken = Buffer.from("endstream");
    while (
      pos < buf.length &&
      extractedRuns.length < 2500 &&
      streamCount < MAX_PDF_STREAMS &&
      cumulativeInflatedBytes < MAX_PDF_CUMULATIVE_INFLATE_BYTES
    ) {
      const sIdx = buf.indexOf(streamToken, pos);
      if (sIdx < 0) break;
      let dataStart = sIdx + streamToken.length;
      if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
      else if (buf[dataStart] === 0x0a) dataStart += 1;
      const eIdx = buf.indexOf(endStreamToken, dataStart);
      if (eIdx < 0) break;
      streamCount += 1;
      const slice = buf.subarray(dataStart, eIdx);
      const streamCap = Math.min(
        MAX_PDF_STREAM_INFLATE_BYTES,
        MAX_PDF_CUMULATIVE_INFLATE_BYTES - cumulativeInflatedBytes
      );
      if (streamCap <= 0) break;
      try {
        const inflatedBuf = zlib.inflateSync(slice, { maxOutputLength: streamCap });
        cumulativeInflatedBytes += inflatedBuf.byteLength;
        const inflated = inflatedBuf.toString("latin1");
        if (inflated.includes("BT") || inflated.includes("Tj") || inflated.includes("TJ")) {
          extractTjText(inflated);
        }
      } catch (err) {
        // non-deflate, image stream, or exceeded zip-bomb output cap
        if (err?.code === "ERR_BUFFER_TOO_LARGE") {
          cumulativeInflatedBytes += streamCap;
          if (cumulativeInflatedBytes >= MAX_PDF_CUMULATIVE_INFLATE_BYTES) break;
        }
      }
      pos = eIdx + endStreamToken.length;
    }
    if (extractedRuns.length === 0) {
      extractTjText(buf.toString("latin1"));
    }
    const joined = extractedRuns.join(" ").replace(/\s+/g, " ").trim();
    return joined || `[PDF Document: ${path.basename(filePath)}, ${(buf.length / 1024).toFixed(1)} KB]`;
  }

  if (["docx", "doc", "rtf", "odt"].includes(lower) && process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("textutil", ["-convert", "txt", "-stdout", "--", filePath], {
        timeout: 12000,
        maxBuffer: 10 * 1024 * 1024,
      });
      if (stdout && stdout.trim().length > 0) return stdout.trim();
    } catch {
      // fall through
    }
  }

  return buf.toString("utf8");
}

function resolveRealPathSafe(targetPath) {
  const abs = path.resolve(String(targetPath || ""));
  try {
    return fs.realpathSync(abs);
  } catch {
    // Walk up until an existing ancestor is found so symlinks in parent dirs are still resolved
    const tail = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      if (fs.existsSync(cur)) {
        try {
          return path.join(fs.realpathSync(cur), ...tail);
        } catch {
          return abs;
        }
      }
    }
  }
}

function isPathInside(childPath, rootDir, allowSelf = false) {
  if (!childPath || !rootDir) return false;
  const realChild = resolveRealPathSafe(childPath);
  const realRoot = resolveRealPathSafe(rootDir);
  const rel = path.relative(realRoot, realChild);
  if (rel === "") return allowSelf;
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isBlockedSensitivePath(targetPath) {
  if (!targetPath || typeof targetPath !== "string" || targetPath.includes("\0")) return true;
  const expanded = expandHomePath(targetPath);
  const candidates = [
    path.resolve(targetPath),
    path.resolve(expanded),
    resolveRealPathSafe(expanded),
  ];
  const home = os.homedir().toLowerCase();
  const realHome = resolveRealPathSafe(os.homedir()).toLowerCase();
  const homes = home === realHome ? [home] : [home, realHome];
  const blockedPrefixes = [
    "/etc",
    "/private/etc",
    "/proc",
    "/sys",
    "/dev",
    "/root",
    "/system",
    "/sbin",
    "/usr/sbin",
    "/var/db",
    "/private/var/db",
  ];
  for (const h of homes) {
    blockedPrefixes.push(
      path.join(h, ".ssh"),
      path.join(h, ".aws"),
      path.join(h, ".gnupg"),
      path.join(h, ".kube"),
      path.join(h, ".docker"),
      path.join(h, ".config"),
      path.join(h, ".cutgraph"),
      path.join(h, ".openvideo"),
      path.join(h, ".env"),
      path.join(h, ".npmrc"),
      path.join(h, ".netrc"),
      path.join(h, ".pypirc"),
      path.join(h, ".git-credentials"),
      path.join(h, ".zshrc"),
      path.join(h, ".bashrc"),
      path.join(h, ".profile"),
      path.join(h, ".bash_profile"),
      path.join(h, ".zprofile"),
      path.join(h, "library", "keychains"),
      path.join(h, "library", "launchagents")
    );
  }
  const blockedBasenames = new Set([
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "known_hosts",
    "authorized_keys",
    ".npmrc",
    ".netrc",
    ".git-credentials",
  ]);
  for (const raw of candidates) {
    const norm = raw.toLowerCase();
    const base = path.basename(norm);
    if (blockedBasenames.has(base)) return true;
    if (blockedPrefixes.some((p) => norm === p || norm.startsWith(`${p}${path.sep}`))) {
      return true;
    }
  }
  return false;
}

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  ".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi",
  ".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif",
  ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus",
  ".srt", ".vtt", ".fcpxml",
]);

const ALLOWED_THUMB_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);

function isAllowedProjectDir(projectDir, mustExist = false) {
  const dir = String(projectDir || "").trim();
  if (!dir || isBlockedSensitivePath(dir)) return false;
  const resolved = resolveRealPathSafe(dir);
  if (isBlockedSensitivePath(resolved)) return false;
  if (mustExist && !fs.existsSync(path.join(resolved, "project.json"))) return false;
  const inWorkspace =
    isPathInside(resolved, REPO_ROOT, false) ||
    isPathInside(resolved, os.tmpdir(), false);
  const isVprojName = path.basename(resolved).toLowerCase().endsWith(".vproj");
  const hasProjectJson = fs.existsSync(path.join(resolved, "project.json"));
  return inWorkspace || isVprojName || hasProjectJson;
}

function classifyLocalFileKind(ext) {
  const e = String(ext || "").toLowerCase().replace(/^\./, "");
  if (["mp4", "mov", "m4v", "mkv", "webm", "avi"].includes(e)) return "video";
  if (["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"].includes(e)) return "photo";
  if (["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus"].includes(e)) return "audio";
  if (["csv", "json", "md", "txt", "pdf", "docx", "doc", "rtf", "srt", "vtt"].includes(e)) return "data";
  return null;
}

function parseSrtVttCues(raw) {
  const normalized = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const parseTs = (ts) => {
    const parts = ts.trim().replace(",", ".").split(":").map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return NaN;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0];
  };
  const cues = [];
  for (const block of normalized.split(/\n{2,}/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const tcIdx = lines.findIndex((l) => l.includes("-->"));
    if (tcIdx < 0) continue;
    const [sRaw, ePart] = lines[tcIdx].split("-->");
    const start = parseTs(sRaw || "");
    const end = parseTs((ePart || "").trim().split(/\s+/)[0] || "");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const text = lines.slice(tcIdx + 1).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (text) cues.push({ start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100, text });
  }
  return cues;
}

function hasPathTraversalSegment(rawPath) {
  return String(rawPath || "")
    .split(/[\\/]/)
    .includes("..");
}

function isAllowedHost(hostHeader) {
  const h = String(hostHeader || "").trim().toLowerCase();
  return (
    h === `127.0.0.1:${PORT}` ||
    h === `localhost:${PORT}` ||
    h === `[::1]:${PORT}`
  );
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  return (
    /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin) ||
    /^tauri:\/\/localhost$/i.test(origin) ||
    /^https?:\/\/tauri\.localhost$/i.test(origin)
  );
}

function resolveCorsOrigin(req) {
  const origin = req?.headers?.origin;
  if (!origin) return "http://localhost:1425";
  if (isAllowedOrigin(origin)) {
    return origin;
  }
  return "http://localhost:1425";
}

function validateExportTargets({ rawProjectDir, rawExportDir, rawOutPath, requiredExt }) {
  if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
    const err = new Error("Forbidden or invalid projectDir");
    err.statusCode = 403;
    throw err;
  }
  const projectDir = resolveRealPathSafe(rawProjectDir);

  let exportBaseDir = path.join(projectDir, "exports");
  if (rawExportDir !== undefined && rawExportDir !== null && String(rawExportDir).trim()) {
    const dirStr = String(rawExportDir).trim();
    if (hasPathTraversalSegment(dirStr)) {
      const err = new Error("Path traversal is not allowed in exportDir");
      err.statusCode = 403;
      throw err;
    }
    const expandedDir = expandHomePath(dirStr);
    if (isBlockedSensitivePath(expandedDir) || isBlockedSensitivePath(resolveRealPathSafe(expandedDir))) {
      const err = new Error("Forbidden exportDir path");
      err.statusCode = 403;
      throw err;
    }
    exportBaseDir = resolveRealPathSafe(expandedDir);
  }

  let explicitOutPath = "";
  if (rawOutPath !== undefined && rawOutPath !== null && String(rawOutPath).trim()) {
    const outStr = String(rawOutPath).trim();
    if (hasPathTraversalSegment(outStr)) {
      const err = new Error("Path traversal is not allowed in outPath");
      err.statusCode = 403;
      throw err;
    }
    const expandedOut = expandHomePath(outStr);
    const resolvedOut = resolveRealPathSafe(expandedOut);
    if (
      isBlockedSensitivePath(expandedOut) ||
      isBlockedSensitivePath(resolvedOut) ||
      isBlockedSensitivePath(path.dirname(resolvedOut))
    ) {
      const err = new Error("Forbidden outPath");
      err.statusCode = 403;
      throw err;
    }
    if (requiredExt && path.extname(resolvedOut).toLowerCase() !== requiredExt.toLowerCase()) {
      const err = new Error(`outPath must end with ${requiredExt}`);
      err.statusCode = 400;
      throw err;
    }
    explicitOutPath = resolvedOut;
  }

  return { projectDir, exportBaseDir, explicitOutPath };
}

async function readJsonBody(req) {
  const ct = String(req.headers["content-type"] || "")
    .toLowerCase()
    .split(";")[0]
    .trim();
  const declaredLen = Number(req.headers["content-length"] || 0);
  if ((ct && ct !== "application/json") || (!ct && Number.isFinite(declaredLen) && declaredLen > 0)) {
    const err = new Error("Unsupported Media Type: Content-Type must be application/json");
    err.statusCode = 415;
    throw err;
  }
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      const err = new Error("Request body exceeds 32 MB limit");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  if (ct !== "application/json") {
    const err = new Error("Unsupported Media Type: Content-Type must be application/json");
    err.statusCode = 415;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const err = new Error("Malformed JSON request body");
    err.statusCode = 400;
    throw err;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const err = new Error("JSON request body must be an object");
    err.statusCode = 400;
    throw err;
  }
  return parsed;
}

const renderJobs = new Map();

function updateRenderJob(renderId, patch) {
  if (!renderId) return;
  const now = Date.now();
  const prev = renderJobs.get(renderId) || {
    id: renderId,
    startedAt: now,
    status: "running",
    percent: 0,
    stage: "Starting export…",
    detail: "",
    etaSec: null,
  };
  const next = {
    ...prev,
    ...patch,
    updatedAt: now,
  };
  renderJobs.set(renderId, next);
  // Prune completed jobs older than 10 minutes
  if (renderJobs.size > 40) {
    for (const [k, v] of renderJobs.entries()) {
      if (now - (v.updatedAt || now) > 10 * 60 * 1000) renderJobs.delete(k);
    }
  }
}

function runFfmpegWithProgress(args, totalDurationSec, onProgress, opts = {}) {
  const { signal, childSet = null } = opts;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Render cancelled"));
      return;
    }
    const fullArgs = ["-progress", "pipe:1", "-nostats", ...args];
    const child = spawn("ffmpeg", fullArgs, { stdio: ["ignore", "pipe", "pipe"] });
    activeRenderChildren.add(child);
    if (childSet) childSet.add(child);

    let stdoutBuf = "";
    let stderrBuf = "";
    let curSpeed = "";
    let settled = false;
    const safeDur = Math.max(0.5, Number(totalDurationSec) || 10);

    const onAbort = () => {
      killChildGracefully(child);
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      activeRenderChildren.delete(child);
      if (childSet) childSet.delete(child);
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        const idx = line.indexOf("=");
        if (idx === -1) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k === "speed" && v && v !== "N/A") {
          curSpeed = v;
        } else if (k === "out_time_us" || k === "out_time_ms") {
          const us = Number(v);
          if (Number.isFinite(us) && us >= 0) {
            const curSec = us / 1_000_000;
            const frac = Math.max(0, Math.min(1, curSec / safeDur));
            if (onProgress) onProgress({ curSec, totalSec: safeDur, frac, speed: curSpeed });
          }
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
      if (stderrBuf.length > 16000) stderrBuf = stderrBuf.slice(-16000);
    });
    child.on("error", (err) => {
      cleanup();
      if (settled) return;
      settled = true;
      if (err && err.code === "ENOENT") {
        const msg =
          "ffmpeg was not found on PATH. Install FFmpeg (e.g. `brew install ffmpeg` on macOS or `apt install ffmpeg` on Linux) so OpenVideo can render and process media.";
        console.error(`[devServer] ${msg}`);
        const missingErr = new Error(msg);
        missingErr.code = "FFMPEG_MISSING";
        missingErr.statusCode = 500;
        reject(missingErr);
        return;
      }
      reject(err);
    });
    child.on("close", (code, sig) => {
      cleanup();
      if (settled) return;
      settled = true;
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new Error("Render cancelled"));
      } else if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `ffmpeg exited with code ${code ?? sig}${stderrBuf ? `: ${stderrBuf.trim().slice(-400)}` : ""}`
          )
        );
      }
    });
  });
}

function sendJson(res, status, data, req) {
  const actualReq = req || res.req;
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": resolveCorsOrigin(actualReq),
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": ALLOWED_CORS_HEADERS,
  });
  res.end(JSON.stringify(data));
}

function mimeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".fcpxml": "application/xml",
    ".srt": "text/plain; charset=utf-8",
    ".vtt": "text/vtt; charset=utf-8",
  };
  return map[ext] || "application/octet-stream";
}

function parseByteRange(rangeHeader, fileSize) {
  if (!Number.isFinite(fileSize) || fileSize <= 0) return null;
  const match = String(rangeHeader || "").trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (startStr === "" && endStr === "") return null;

  if (startStr === "") {
    // Suffix byte range: bytes=-N (last N bytes per RFC 9110 §14.1.2)
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    const start = Math.max(0, fileSize - suffixLen);
    return { start, end: fileSize - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= fileSize) return null;

  if (endStr === "") {
    return { start, end: fileSize - 1 };
  }

  const parsedEnd = Number.parseInt(endStr, 10);
  if (!Number.isFinite(parsedEnd) || parsedEnd < start) return null;
  // Clamp over-range end to fileSize - 1 per RFC 9110 §14.1.2
  return { start, end: Math.min(parsedEnd, fileSize - 1) };
}

function serveMediaFile(req, res, filePath, download = false) {
  const corsHeaders = {
    "Access-Control-Allow-Origin": resolveCorsOrigin(req),
    "Vary": "Origin",
  };
  if (!filePath || isBlockedSensitivePath(filePath) || !fs.existsSync(filePath)) {
    const blocked = Boolean(filePath) && isBlockedSensitivePath(filePath);
    res.writeHead(blocked ? 403 : 404, corsHeaders);
    res.end(blocked ? "Forbidden" : "Not found");
    return;
  }
  const realPath = fs.realpathSync(filePath);
  const ext = path.extname(realPath).toLowerCase();
  if (isBlockedSensitivePath(realPath) || !ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
    res.writeHead(403, corsHeaders);
    res.end("Forbidden media file type");
    return;
  }
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    res.writeHead(403, corsHeaders);
    res.end("Forbidden");
    return;
  }
  const mime = mimeForPath(realPath);
  const range = req.headers.range;
  const safeDownloadName = path.basename(realPath).replace(/["\\\r\n]/g, "_");
  const baseHeaders = {
    ...corsHeaders,
    "Content-Type": mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
    ...(download ? { "Content-Disposition": `attachment; filename="${safeDownloadName}"` } : {}),
  };

  const pipeMediaStream = (streamOpts) => {
    const stream = fs.createReadStream(realPath, streamOpts);
    res.on("close", () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on("error", (err) => {
      console.error("[serveMediaFile stream error]", err);
      if (!res.headersSent) {
        res.writeHead(500, corsHeaders);
        res.end("Failed to read media file");
      } else if (!res.writableEnded) {
        res.destroy(err);
      }
    });
    stream.pipe(res);
  };

  if (range) {
    const parsedRange = parseByteRange(range, stat.size);
    if (!parsedRange) {
      res.writeHead(416, {
        ...baseHeaders,
        "Content-Range": `bytes */${stat.size}`,
      });
      res.end();
      return;
    }
    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Content-Length": chunkSize,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    pipeMediaStream({ start, end });
  } else {
    res.writeHead(200, {
      ...baseHeaders,
      "Content-Length": stat.size,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    pipeMediaStream();
  }
}

const projectMetaCache = new Map();

function listAvailableProjects() {
  const outRoot = path.join(REPO_ROOT, "eval/output");
  const found = [];
  const seenFiles = new Set();
  if (fs.existsSync(outRoot)) {
    for (const entry of fs.readdirSync(outRoot)) {
      if (!entry.endsWith(".vproj")) continue;
      const pdir = path.join(outRoot, entry);
      const pfile = path.join(pdir, "project.json");
      try {
        const st = fs.statSync(pfile);
        if (!st.isFile()) continue;
        seenFiles.add(pfile);
        const thumbsDir = path.join(pdir, "thumbs");
        const posterPath = path.join(thumbsDir, "poster.jpg");
        let posterMtimeMs = 0;
        try {
          const tst = fs.lstatSync(thumbsDir);
          if (!tst.isSymbolicLink() && tst.isDirectory()) {
            const pst = fs.lstatSync(posterPath);
            if (!pst.isSymbolicLink() && pst.isFile() && pst.size > 0) {
              posterMtimeMs = pst.mtimeMs;
            }
          }
        } catch {
          posterMtimeMs = 0;
        }
        const reviewFramesDir = path.join(pdir, "review_frames");
        let reviewDirMtimeMs = 0;
        try {
          const rst = fs.lstatSync(reviewFramesDir);
          if (!rst.isSymbolicLink() && rst.isDirectory()) {
            reviewDirMtimeMs = rst.mtimeMs;
          }
        } catch {
          reviewDirMtimeMs = 0;
        }
        const cached = projectMetaCache.get(pfile);
        if (
          cached &&
          cached.mtimeMs === st.mtimeMs &&
          cached.size === st.size &&
          cached.posterMtimeMs === posterMtimeMs &&
          cached.reviewDirMtimeMs === reviewDirMtimeMs
        ) {
          found.push(cached.summary);
          continue;
        }
        const parsed = JSON.parse(fs.readFileSync(pfile, "utf8"));
        const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
        const activeBranch = parsed.active_branch || "main";
        const tl = parsed.branches?.[activeBranch] || Object.values(parsed.branches || {})[0] || null;
        const vClips = Array.isArray(tl?.video_clips) ? tl.video_clips : [];
        const aClips = Array.isArray(tl?.audio_clips) ? tl.audio_clips : [];
        const overlays = Array.isArray(tl?.overlays) ? tl.overlays : [];
        const v1Sorted = vClips
          .filter((c) => (c?.track ?? 1) === 1)
          .sort((a, b) => (a?.timeline_start ?? 0) - (b?.timeline_start ?? 0));
        const vOtherSorted = vClips
          .filter((c) => (c?.track ?? 1) !== 1)
          .sort((a, b) => (a?.timeline_start ?? 0) - (b?.timeline_start ?? 0));
        let durationSec = 0;
        for (const c of vClips) {
          const end = Number(c?.timeline_start || 0) + Number(c?.duration || 0);
          if (end > durationSec) durationSec = end;
        }
        for (const ov of overlays) {
          const end = Number(ov?.timeline_start || 0) + Number(ov?.duration || 0);
          if (end > durationSec) durationSec = end;
        }
        if (durationSec <= 0) {
          for (const a of aClips) {
            const end = Number(a?.timeline_start || 0) + Number(a?.duration || 0);
            if (end > durationSec) durationSec = end;
          }
        }
        const assetMap = new Map(assets.map((a) => [a?.id, a]));
        const resolveValidThumb = (candidate) => {
          if (!candidate || typeof candidate !== "string") return null;
          return fs.existsSync(candidate) ? candidate : null;
        };
        const hasPoster = posterMtimeMs > 0;
        let thumbPath = hasPoster ? posterPath : null;
        if (!thumbPath) {
          for (const c of [...v1Sorted, ...vOtherSorted]) {
            const a = assetMap.get(c?.asset_id);
            const hit = resolveValidThumb(a?.thumb_path) || resolveValidThumb(a?.keyframes?.[0]?.thumb_path);
            if (hit) {
              thumbPath = hit;
              break;
            }
          }
        }
        // For pure-motion projects that haven't saved thumbs/poster.jpg yet, reuse a rendered
        // frame from review_frames/ if present (preferring frame _1 over _0 fade-in).
        if (!thumbPath && overlays.length > 0 && reviewDirMtimeMs > 0) {
          try {
            const rst = fs.lstatSync(reviewFramesDir);
            if (!rst.isSymbolicLink() && rst.isDirectory()) {
              const frames = fs
                .readdirSync(reviewFramesDir)
                .filter((f) => /\.(?:jpe?g|png)$/i.test(f))
                .map((f) => {
                  try {
                    const full = path.join(reviewFramesDir, f);
                    const fst = fs.lstatSync(full);
                    return !fst.isSymbolicLink() && fst.isFile() && fst.size > 0
                      ? { name: f, full, mtimeMs: fst.mtimeMs }
                      : null;
                  } catch {
                    return null;
                  }
                })
                .filter(Boolean)
                .sort((a, b) => b.mtimeMs - a.mtimeMs);
              if (frames.length > 0) {
                const midFrame = frames.find((f) => /_[12]\.(?:jpe?g|png)$/i.test(f.name));
                thumbPath = (midFrame || frames[0]).full;
              }
            }
          } catch {
            // ignore review_frames read errors
          }
        }
        // Only fall back to an unused bin asset when the timeline is completely empty
        // (no video clips AND no motion/title overlays). Never pull an unused or pasted
        // chat screenshot as the poster for a pure-motion project.
        if (!thumbPath && vClips.length === 0 && overlays.length === 0) {
          const visualCandidates = assets.filter((a) => {
            if (!a || a.kind === "audio" || a.kind === "data") return false;
            if (a.signals?.culled) return false;
            return Boolean(resolveValidThumb(a.thumb_path) || resolveValidThumb(a.keyframes?.[0]?.thumb_path));
          });
          const isLikelyChatUiCapture = (a) => {
            const tags = Array.isArray(a?.signals?.tags) ? a.signals.tags.map((t) => String(t).toLowerCase()) : [];
            return tags.includes("chat-input") || tags.includes("screen-capture");
          };
          const picked =
            visualCandidates.find((a) => !isLikelyChatUiCapture(a)) || visualCandidates[0] || null;
          if (picked) {
            thumbPath = resolveValidThumb(picked.thumb_path) || resolveValidThumb(picked.keyframes?.[0]?.thumb_path);
          }
        }
        let thumbUpdatedAt = hasPoster && thumbPath === posterPath ? Math.round(posterMtimeMs) : undefined;
        if (!thumbUpdatedAt && thumbPath) {
          try {
            thumbUpdatedAt = Math.round(fs.statSync(thumbPath).mtimeMs);
          } catch {
            thumbUpdatedAt = undefined;
          }
        }
        const summary = {
          name: parsed.name || entry.replace(/\.vproj$/, ""),
          projectDir: pdir,
          assetCount: assets.length,
          clipCount: vClips.length,
          overlayCount: overlays.length,
          hasPoster,
          durationSec: Math.round(durationSec * 10) / 10,
          width: Number(tl?.width) || 1920,
          height: Number(tl?.height) || 1080,
          fps: Number(tl?.fps) || 30,
          branchCount: parsed.branches && typeof parsed.branches === "object" ? Object.keys(parsed.branches).length : 1,
          updatedAt: Math.round(st.mtimeMs),
          thumbPath,
          ...(thumbUpdatedAt ? { thumbUpdatedAt } : {}),
        };
        projectMetaCache.set(pfile, {
          mtimeMs: st.mtimeMs,
          size: st.size,
          posterMtimeMs,
          reviewDirMtimeMs,
          summary,
        });
        found.push(summary);
      } catch {
        // skip unreadable or missing project.json
      }
    }
  }
  for (const key of projectMetaCache.keys()) {
    if (!seenFiles.has(key)) projectMetaCache.delete(key);
  }
  found.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return found;
}

function discoverDefaultProject() {
  const candidates = [
    path.join(REPO_ROOT, "eval/output/showcase_mixed.vproj"),
    path.join(REPO_ROOT, "eval/output/screen_demo.vproj"),
    path.join(REPO_ROOT, "eval/output/benchmark.vproj"),
    path.join(REPO_ROOT, ".vproj"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "project.json"))) {
      return dir;
    }
  }
  const available = listAvailableProjects();
  return available.length > 0 ? available[0].projectDir : null;
}

async function preResolveYtDlpUrl(rawUrl) {
  const checked = await assertSafeOutboundUrl(rawUrl, {
    allowLocalhost: false,
    serverPort: PORT,
  });
  let finalUrl = checked.url;
  const isSecurityErr = (err) =>
    err?.statusCode === 400 ||
    err?.statusCode === 403 ||
    String(err?.code || "").startsWith("SSRF_") ||
    err?.code === "TOO_MANY_REDIRECTS";

  const runGetRangeProbe = async (targetUrl) => {
    const getProbe = await safeFetch(
      targetUrl,
      { method: "GET", headers: { Range: "bytes=0-0" } },
      {
        allowLocalhost: false,
        serverPort: PORT,
        maxRedirects: 5,
        timeoutMs: 8_000,
        maxBytes: 64 * 1024,
        validateHop: (hopCheck) => {
          finalUrl = hopCheck.url;
        },
      }
    );
    getProbe.body?.cancel?.().catch(() => {});
    if (getProbe.url) finalUrl = getProbe.url;
  };

  try {
    const headProbe = await safeFetch(
      checked.url,
      { method: "HEAD" },
      {
        allowLocalhost: false,
        serverPort: PORT,
        maxRedirects: 5,
        timeoutMs: 8_000,
        validateHop: (hopCheck) => {
          finalUrl = hopCheck.url;
        },
      }
    );
    headProbe.body?.cancel?.().catch(() => {});
    if (headProbe.status === 405 || headProbe.status === 501) {
      await runGetRangeProbe(finalUrl);
    } else if (headProbe.url) {
      finalUrl = headProbe.url;
    }
  } catch (headErr) {
    if (isSecurityErr(headErr)) throw headErr;
    try {
      await runGetRangeProbe(checked.url);
    } catch (getErr) {
      if (isSecurityErr(getErr)) throw getErr;
    }
  }

  const finalCheck = await assertSafeOutboundUrl(finalUrl, {
    allowLocalhost: false,
    serverPort: PORT,
  });
  return finalCheck.url;
}

const server = http.createServer(async (req, res) => {
  // DNS rebinding protection: strictly require a local Host matching this server port
  if (!isAllowedHost(req.headers.host)) {
    return sendJson(res, 403, { error: "Forbidden host header" }, req);
  }

  let url;
  try {
    url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  } catch {
    return sendJson(res, 400, { error: "Malformed request URL" }, req);
  }
  const pathname = url.pathname;

  // Localhost CSRF protection: block cross-origin / cross-site browser requests
  // (exempting only GET /api/oauth/google/callback which receives redirects from Google)
  const isOAuthCallback = req.method === "GET" && pathname === "/api/oauth/google/callback";
  const reqOrigin = req.headers.origin;
  const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (!isOAuthCallback) {
    if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
      return sendJson(res, 403, { error: "Forbidden cross-origin request" }, req);
    }
    if (secFetchSite === "cross-site" && !isAllowedOrigin(reqOrigin)) {
      return sendJson(res, 403, { error: "Forbidden cross-site request" }, req);
    }
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": resolveCorsOrigin(req),
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": ALLOWED_CORS_HEADERS,
    });
    res.end();
    return;
  }

  try {
    if (req.method === "GET" && pathname === "/api/health") {
      let cli = null;
      try {
        cli = resolveCliBinary();
      } catch {
        // Optional in pure-web / CI environments where Rust video-cli isn't compiled
      }
      return sendJson(res, 200, {
        ok: true,
        cli,
        defaultProjectDir: discoverDefaultProject(),
        projects: listAvailableProjects(),
      });
    }

    if ((req.method === "GET" || req.method === "HEAD") && pathname === "/api/media") {
      const target = url.searchParams.get("path");
      const download = url.searchParams.get("download") === "1";
      return serveMediaFile(req, res, target, download);
    }

    if (req.method === "GET" && pathname === "/api/thumb-base64") {
      const target = url.searchParams.get("path");
      if (!target || isBlockedSensitivePath(target)) {
        return sendJson(res, 403, { error: "Forbidden thumbnail path" }, req);
      }
      if (!fs.existsSync(target)) {
        return sendJson(res, 404, { error: "Thumbnail not found" }, req);
      }
      const realTarget = fs.realpathSync(target);
      const ext = path.extname(realTarget).toLowerCase();
      const st = fs.statSync(realTarget);
      if (isBlockedSensitivePath(realTarget) || !ALLOWED_THUMB_EXTENSIONS.has(ext) || !st.isFile()) {
        return sendJson(res, 403, { error: "Forbidden thumbnail file type" }, req);
      }
      const MAX_THUMB_BYTES = 12 * 1024 * 1024;
      if (st.size > MAX_THUMB_BYTES) {
        return sendJson(res, 413, { error: "Thumbnail file exceeds 12 MB limit" }, req);
      }
      const b64 = fs.readFileSync(realTarget).toString("base64");
      return sendJson(res, 200, { base64: b64 }, req);
    }

    if (req.method === "POST" && pathname === "/api/index") {
      const body = await readJsonBody(req);
      const rootDir = String(body.rootDir || "").trim();
      if (!rootDir) {
        return sendJson(res, 400, { error: "Missing rootDir" }, req);
      }
      if (isBlockedSensitivePath(rootDir)) {
        return sendJson(res, 403, { error: "Forbidden rootDir" }, req);
      }
      if (!fs.existsSync(rootDir)) {
        return sendJson(res, 400, { error: `Folder not found: ${rootDir}` }, req);
      }
      const resolvedRootDir = resolveRealPathSafe(rootDir);
      if (isBlockedSensitivePath(resolvedRootDir)) {
        return sendJson(res, 403, { error: "Forbidden rootDir" }, req);
      }
      const defaultSlug = path.basename(resolvedRootDir);
      if (!body.projectDir && !defaultSlug) {
        return sendJson(res, 400, { error: "Invalid rootDir" }, req);
      }
      const projectDir = body.projectDir
        ? String(body.projectDir).trim()
        : path.join(REPO_ROOT, "eval/output", `${defaultSlug}.vproj`);
      if (!isAllowedProjectDir(projectDir)) {
        return sendJson(res, 403, { error: "Forbidden projectDir" }, req);
      }
      if (body.audioPath && isBlockedSensitivePath(String(body.audioPath))) {
        return sendJson(res, 403, { error: "Forbidden audioPath" }, req);
      }
      const resolvedOutDir = resolveRealPathSafe(projectDir);
      const args = ["index", "--dir", resolvedRootDir, "--out", resolvedOutDir];
      if (body.name) args.push("--name", String(body.name));
      if (body.minName) args.push("--min-name", String(body.minName));
      if (body.maxFiles) args.push("--max-files", String(body.maxFiles));
      if (body.audioPath) args.push("--audio", resolveRealPathSafe(String(body.audioPath)));
      const project = await withProjectLock(resolvedOutDir, async () => {
        const indexed = await runCli(args);
        const reqW = Number(body.width);
        const reqH = Number(body.height);
        const reqFps = Number(body.fps);
        if (
          indexed?.branches?.[indexed.active_branch] &&
          ((Number.isFinite(reqW) && reqW >= 320 && Number.isFinite(reqH) && reqH >= 320) ||
            (Number.isFinite(reqFps) && reqFps >= 24 && reqFps <= 60))
        ) {
          const tl = indexed.branches[indexed.active_branch];
          if (Number.isFinite(reqW) && reqW >= 320 && Number.isFinite(reqH) && reqH >= 320) {
            tl.width = Math.round(reqW);
            tl.height = Math.round(reqH);
          }
          if (Number.isFinite(reqFps) && reqFps >= 24 && reqFps <= 60) {
            tl.fps = Math.round(reqFps);
          }
          writeJsonAtomic(path.join(indexed.project_dir, "project.json"), indexed);
        }
        return indexed;
      });
      return sendJson(res, 200, project, req);
    }

    if (
      await handleProjectStateRoutes(req, res, url, pathname, {
        readJsonBody,
        sendJson,
        safeJsonStringify,
        REPO_ROOT,
        isAllowedProjectDir,
        resolveRealPathSafe,
      })
    ) {
      return;
    }

    if (req.method === "POST" && pathname === "/api/audio/url") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const resolvedUrl = await preResolveYtDlpUrl(body.url);
      const projectDir = resolveRealPathSafe(rawProjectDir);
      const added = await withProjectLock(projectDir, async () =>
        runCli([
          "fetch-audio",
          "--url",
          resolvedUrl,
          "--project",
          projectDir,
        ])
      );
      return sendJson(res, 200, added, req);
    }

    if (req.method === "POST" && pathname === "/api/audio/file") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      const rawFilePath = String(body.filePath || "").trim();
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      if (!rawFilePath || isBlockedSensitivePath(rawFilePath)) {
        return sendJson(res, 403, { error: "Forbidden audio filePath" }, req);
      }
      const projectDir = resolveRealPathSafe(rawProjectDir);
      const added = await withProjectLock(projectDir, async () =>
        runCli([
          "add-audio",
          "--file",
          resolveRealPathSafe(rawFilePath),
          "--project",
          projectDir,
        ])
      );
      return sendJson(res, 200, added, req);
    }

    if (req.method === "POST" && pathname === "/api/lint") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const projectDir = resolveRealPathSafe(rawProjectDir);
      const args = ["lint", "--project", projectDir];
      if (body.autofix) args.push("--autofix");
      const { project, report } = await withProjectLock(projectDir, async () => {
        const lintReport = await runCli(args);
        const refreshed = JSON.parse(
          fs.readFileSync(path.join(projectDir, "project.json"), "utf8")
        );
        return { project: refreshed, report: lintReport };
      });
      return sendJson(res, 200, { project, report }, req);
    }

    if (req.method === "GET" && pathname === "/api/render/progress") {
      const renderId = url.searchParams.get("id") || "";
      const job = renderId ? renderJobs.get(renderId) : null;
      if (!job) {
        return sendJson(res, 200, {
          ok: true,
          found: false,
          status: "running",
          percent: 0,
          stage: "Starting export…",
          detail: "",
          elapsedSec: 0,
          etaSec: null,
        });
      }
      const elapsedSec = Math.max(0, (Date.now() - job.startedAt) / 1000);
      return sendJson(res, 200, {
        ok: true,
        found: true,
        id: job.id,
        status: job.status,
        percent: job.percent,
        stage: job.stage,
        detail: job.detail || "",
        elapsedSec: Math.round(elapsedSec * 10) / 10,
        etaSec: job.etaSec ?? null,
      });
    }

    if (req.method === "POST" && pathname === "/api/reveal-file") {
      const body = await readJsonBody(req);
      const rawPath = String(body.path || "").trim();
      if (!rawPath || isBlockedSensitivePath(rawPath)) {
        return sendJson(res, 403, { error: "Forbidden file path" }, req);
      }
      let targetPath = rawPath;
      if (body.preferDownloads) {
        const base = path.basename(rawPath);
        const dlCandidate = path.join(os.homedir(), "Downloads", base);
        try {
          const st = fs.statSync(dlCandidate);
          if (st.isFile() && Date.now() - st.mtimeMs < 180_000) {
            targetPath = dlCandidate;
          }
        } catch {
          // fall back to rendered path
        }
      }
      if (!fs.existsSync(targetPath)) {
        return sendJson(res, 404, { error: "File not found" }, req);
      }
      const realTarget = fs.realpathSync(targetPath);
      if (isBlockedSensitivePath(realTarget)) {
        return sendJson(res, 403, { error: "Forbidden file path" }, req);
      }
      const plat = process.platform;
      const winTarget = realTarget.replace(/\//g, "\\");
      const child =
        plat === "darwin"
          ? spawn("open", ["-R", "--", realTarget], { detached: true, stdio: "ignore" })
          : plat === "win32"
          ? spawn("explorer", ["/select,", winTarget], { detached: true, stdio: "ignore" })
          : spawn("xdg-open", [path.dirname(realTarget)], { detached: true, stdio: "ignore" });
      child.on("error", (err) => {
        console.warn("[reveal-file spawn error]", err instanceof Error ? err.message : String(err));
      });
      child.unref();
      return sendJson(res, 200, { ok: true, revealed: realTarget }, req);
    }

    if (req.method === "POST" && pathname === "/api/render") {
      const body = await readJsonBody(req);
      const renderId = typeof body.renderId === "string" && body.renderId.trim() ? body.renderId.trim() : null;
      const renderStartedAt = Date.now();
      const { projectDir, exportBaseDir, explicitOutPath } = validateExportTargets({
        rawProjectDir: body.projectDir,
        rawExportDir: body.exportDir,
        rawOutPath: body.outPath,
        requiredExt: ".mp4",
      });
      const releaseRenderLock = tryAcquireRenderLock(projectDir, { renderId });
      if (!releaseRenderLock) {
        return sendJson(
          res,
          409,
          {
            error:
              "A render is already in progress for this project. Please wait for it to finish before starting another export.",
          },
          req
        );
      }

      const renderAbort = new AbortController();
      const renderChildren = new Set();
      activeRenderAbortControllers.add(renderAbort);
      const onClientAbort = () => {
        if (!res.writableEnded && !renderAbort.signal.aborted) {
          renderAbort.abort(new Error("Render cancelled: client disconnected"));
          for (const ch of renderChildren) killChildGracefully(ch);
        }
      };
      res.on("close", onClientAbort);
      req.on("aborted", onClientAbort);

      let outPath = "";
      let baseOut = "";
      try {
      fs.mkdirSync(explicitOutPath ? path.dirname(explicitOutPath) : exportBaseDir, { recursive: true });
      const rawFileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
      const safeStem = rawFileName
        .replace(/\.mp4$/i, "")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .replace(/\s+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 80);
      outPath =
        explicitOutPath ||
        path.join(exportBaseDir, safeStem ? `${safeStem}.mp4` : `cut_${Date.now()}.mp4`);
      const pfile = path.join(projectDir, "project.json");
      const proj = fs.existsSync(pfile) ? JSON.parse(fs.readFileSync(pfile, "utf8")) : null;
      const activeTl = proj?.branches?.[proj.active_branch];
      const v1Clips = (activeTl?.video_clips ?? []).filter((c) => c && c.track === 1);
      const overlayZRank = (o) => {
        if (o?.kind === "stinger_wipe") return 4;
        if (o?.kind === "subtitle") return 3;
        if (o?.kind === "viewfinder") return 2;
        const code = typeof o?.render_code === "string" ? o.render_code : "";
        if (o?.kind === "custom_canvas" && code) {
          if (/fx\.stinger\s*\(/.test(code)) return 4;
          if (/fx\.(subtitleBar|wordCaption|wordPop)\s*\(/.test(code)) return 3;
          if (/fx\.(sourceCredit|docHeader|chapterRail)\s*\(/.test(code)) return 2;
          if (/fx\.(paperBg|auroraBg|ambientField)\s*\(/.test(code)) return 0;
        }
        return 1;
      };
      const allTimelineOverlays = Array.isArray(activeTl?.overlays) ? activeTl.overlays : [];
      const privacyOverlays = allTimelineOverlays.filter(
        (o) =>
          o &&
          o.kind === "privacy_blur" &&
          Number.isFinite(Number(o.duration)) &&
          Number(o.duration) > 0
      );
      const allValidOverlays = filterCanvasCompositedOverlays(allTimelineOverlays);
      const hasCustomCanvas = allValidOverlays.some((o) => o.kind === "custom_canvas");
      // Whenever custom_canvas layers exist, timeline is pure-motion, OR local Chrome is available,
      // composite ALL overlays through the unified Canvas2D harness in exact PreviewCanvas Z-order
      // so built-in titles/lower-thirds/chapter cards match live preview pixel-for-pixel on export
      // (falling back to Rust graphics.rs only when Chrome is unavailable).
      const customOverlays =
        allValidOverlays.length > 0 &&
        (hasCustomCanvas || v1Clips.length === 0 || hasChromeExecutable())
          ? [...allValidOverlays].sort((a, b) => overlayZRank(a) - overlayZRank(b))
          : [];
      const estimatedTotalDur = Math.max(
        1,
        ...v1Clips.map((c) => (Number(c.timeline_start) || 0) + (Number(c.duration) || 0)),
        ...allTimelineOverlays
          .filter((o) => o && typeof o === "object")
          .map((o) => (Number(o.timeline_start) || 0) + (Number(o.duration) || 3))
      );
      const hasCustom = customOverlays.length > 0;
      updateRenderJob(renderId, {
        status: "running",
        percent: 3,
        stage: hasCustom ? "Rendering base video & audio mix…" : "Rendering MP4 timeline…",
        detail: `${v1Clips.length} clip${v1Clips.length === 1 ? "" : "s"} · ${estimatedTotalDur.toFixed(1)}s`,
        etaSec: null,
      });

      baseOut =
        customOverlays.length > 0
          ? outPath.replace(/\.mp4$/i, "_base.mp4")
          : outPath;

      let result;
      if (v1Clips.length === 0 && customOverlays.length > 0) {
        // Pure-animation / zero-footage documentary mode: synthesize obsidian base canvas + optional audio bed!
        const w = Math.max(320, Math.floor(Number(activeTl?.width) || 1920) & ~1);
        const h = Math.max(320, Math.floor(Number(activeTl?.height) || 1080) & ~1);
        const fps = Number(activeTl?.fps) || 30;
        const totalDur = Math.max(
          1,
          ...customOverlays.map((o) => (Number(o.timeline_start) || 0) + (Number(o.duration) || 3)),
          ...privacyOverlays.map((o) => (Number(o.timeline_start) || 0) + (Number(o.duration) || 0))
        );
        fs.mkdirSync(path.dirname(baseOut), { recursive: true });
        const baseArgs = [
          "-y",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=c=0x0c0d10:s=${w}x${h}:r=${fps}:d=${totalDur.toFixed(3)}`,
        ];
        const trackStates = activeTl?.track_states ?? {};
        const isTrackMuted = (key) => Boolean(trackStates?.[key]?.muted);
        const audioClips = Array.isArray(activeTl?.audio_clips) ? activeTl.audio_clips : [];
        const resolvedAudio = audioClips
          .map((ac) => {
            if (isTrackMuted(`A${ac.track}`)) return null;
            if ((Number(ac.volume ?? 0.85) || 0) <= 0.01) return null;
            const asset = (proj?.assets ?? []).find((a) => a.id === ac.asset_id);
            return asset && fs.existsSync(asset.path) ? { ac, asset } : null;
          })
          .filter(Boolean);
        const videoClips = Array.isArray(activeTl?.video_clips) ? activeTl.video_clips : [];
        const resolvedVideoAudio = videoClips
          .map((vc) => {
            if (vc.is_adjustment_layer || vc.freeze_frame || vc.reverse) return null;
            if (isTrackMuted(`V${vc.track}`)) return null;
            const vol = Number(vc.volume ?? 0);
            if (!Number.isFinite(vol) || vol <= 0.02) return null;
            const asset = (proj?.assets ?? []).find((a) => a.id === vc.asset_id);
            if (!asset || asset.kind !== "video" || !asset.has_audio || !fs.existsSync(asset.path)) {
              return null;
            }
            return { vc, asset };
          })
          .filter(Boolean);
        const hasVoiceover = resolvedAudio.some(
          ({ ac, asset }) => ac.track === 1 && asset.kind !== "video"
        );
        const reqDuck = Number(body.duckMultiplier);
        const activeDuck = Number.isFinite(reqDuck) && reqDuck > 0.04 && reqDuck <= 1 ? reqDuck : 0.26;
        const buildAtempoFilters = (rawSpeed) => {
          const sp = Math.max(0.25, Math.min(4.0, Number(rawSpeed) || 1));
          if (Math.abs(sp - 1) < 0.02) return [];
          const filters = [];
          let rem = sp;
          while (rem > 2.0) {
            filters.push("atempo=2.0");
            rem /= 2.0;
          }
          while (rem < 0.5) {
            filters.push("atempo=0.5");
            rem /= 0.5;
          }
          filters.push(`atempo=${rem.toFixed(3)}`);
          return filters;
        };
        let sfxWavToClean = null;
        if (resolvedAudio.length > 0 || resolvedVideoAudio.length > 0) {
          const ffFilterParts = [];
          const mixLabels = [];
          let inIdx = 1;
          for (const { ac, asset } of resolvedAudio) {
            const aStart = Math.max(0, Number(ac.source_in) || 0);
            const tlStartMs = Math.max(0, Math.round((Number(ac.timeline_start) || 0) * 1000));
            const aDur = Math.max(0.5, Number(ac.duration) || totalDur);
            const baseVol = Math.max(0, Math.min(2, Number(ac.volume ?? 0.85)));
            const duckMul = hasVoiceover && ac.track !== 1 && ac.duck_under_speech !== false ? activeDuck : 1.0;
            const effVol = baseVol * duckMul;
            const fIn = Math.max(0, Number(ac.fade_in) || 0);
            const fOut = Math.max(0, Number(ac.fade_out) || 0);
            const af = [`volume=${effVol.toFixed(3)}`];
            if (fIn > 0.05) af.push(`afade=t=in:st=0:d=${fIn.toFixed(2)}`);
            if (fOut > 0.05) {
              af.push(`afade=t=out:st=${Math.max(0, Math.min(aDur, totalDur) - fOut).toFixed(2)}:d=${fOut.toFixed(2)}`);
            }
            if (tlStartMs > 0) af.push(`adelay=${tlStartMs}|${tlStartMs}`);
            baseArgs.push("-ss", aStart.toFixed(3), "-t", Math.min(aDur, totalDur).toFixed(3), "-i", asset.path);
            ffFilterParts.push(`[${inIdx}:a]${af.join(",")}[am${inIdx}]`);
            mixLabels.push(`[am${inIdx}]`);
            inIdx++;
          }
          // Mix intentionally unmuted embedded V1/V2 video clip audio for 100% Preview <-> Export parity
          for (const { vc, asset } of resolvedVideoAudio) {
            const speed = Math.max(0.25, Math.min(4.0, Number(vc.speed) || 1));
            const vStart = Math.max(0, Number(vc.source_in) || 0);
            const tlStartSec = Math.max(0, Number(vc.timeline_start) || 0);
            const tlDur = Math.max(0.2, Math.min(Number(vc.duration) || 1, totalDur - tlStartSec));
            if (tlDur <= 0.05) continue;
            const srcDur = Math.max(0.2, tlDur * speed);
            const hasSpeech =
              (asset.signals?.speech_segments?.length ?? 0) > 0 ||
              Boolean(asset.signals?.transcript && String(asset.signals.transcript).trim());
            const baseVol = Math.max(0, Math.min(2, Number(vc.volume ?? 0.85)));
            const duckMul = hasVoiceover && !hasSpeech ? activeDuck : 1.0;
            const effVol = baseVol * duckMul;
            const af = [...buildAtempoFilters(speed), `volume=${effVol.toFixed(3)}`];
            if (tlDur > 0.2) {
              af.push("afade=t=in:st=0:d=0.04");
              af.push(`afade=t=out:st=${Math.max(0, tlDur - 0.05).toFixed(2)}:d=0.05`);
            }
            const tlStartMs = Math.round(tlStartSec * 1000);
            if (tlStartMs > 0) af.push(`adelay=${tlStartMs}|${tlStartMs}`);
            baseArgs.push("-ss", vStart.toFixed(3), "-t", srcDur.toFixed(3), "-i", asset.path);
            ffFilterParts.push(`[${inIdx}:a]${af.join(",")}[am${inIdx}]`);
            mixLabels.push(`[am${inIdx}]`);
            inIdx++;
          }
          // Add crisp transition Foley SFX subtly alongside voiceover/music when sound_fx is enabled
          if (activeTl?.sound_fx) {
            sfxWavToClean = path.join(path.dirname(baseOut), `.sfx_${Date.now()}.wav`);
            synthesizeMotionSfxWav(sfxWavToClean, activeTl, totalDur, !hasVoiceover && resolvedAudio.length === 0);
            baseArgs.push("-i", sfxWavToClean);
            ffFilterParts.push(`[${inIdx}:a]volume=${hasVoiceover ? "0.52" : "0.75"}[am${inIdx}]`);
            mixLabels.push(`[am${inIdx}]`);
            inIdx++;
          }
          const audioMasterStage =
            body.audioMasterLoudnorm === false
              ? "alimiter=limit=0.95,aresample=48000"
              : "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000";
          const mixComplex =
            mixLabels.length === 1
              ? `${ffFilterParts[0]};${mixLabels[0]}${audioMasterStage}[aout]`
              : `${ffFilterParts.join(";")};${mixLabels.join("")}amix=inputs=${mixLabels.length}:duration=longest:normalize=0,${audioMasterStage}[aout]`;
          baseArgs.push(
            "-filter_complex",
            mixComplex,
            "-map",
            "0:v",
            "-map",
            "[aout]",
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-b:a",
            "192k"
          );
        } else if (activeTl?.sound_fx !== false) {
          // Synthesize crisp documentary Foley SFX + subtle editorial pulse bed so pure-motion exports never feel dead silent!
          sfxWavToClean = path.join(path.dirname(baseOut), `.sfx_${Date.now()}.wav`);
          synthesizeMotionSfxWav(sfxWavToClean, activeTl, totalDur, true);
          baseArgs.push(
            "-i",
            sfxWavToClean,
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c:a",
            "aac",
            "-b:a",
            "192k"
          );
        }
        baseArgs.push(
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-shortest",
          baseOut
        );
        try {
          await runFfmpegWithProgress(
            baseArgs,
            totalDur,
            ({ curSec, totalSec, frac }) => {
              updateRenderJob(renderId, {
                percent: Math.round(4 + frac * 21),
                stage: "Synthesizing base canvas & audio mix…",
                detail: `${curSec.toFixed(1)}s / ${totalSec.toFixed(1)}s`,
              });
            },
            { signal: renderAbort.signal, childSet: renderChildren }
          );
        } finally {
          if (sfxWavToClean) fs.rmSync(sfxWavToClean, { force: true });
        }
        result = { output: outPath, mode: "pure_motion_canvas", duration_sec: totalDur };
      } else {
        const args = [
          "render",
          "--project",
          projectDir,
          "--out",
          baseOut,
          "--crf",
          String(body.crf ?? 19),
          ...(hasCustom ? ["--skip-overlays"] : []),
          ...(hasCustom && privacyOverlays.length > 0 ? ["--skip-privacy-blur"] : []),
          ...(body.audioMasterLoudnorm === false ? ["--no-loudnorm"] : []),
        ];
        result = await runCli(args, {
          signal: renderAbort.signal,
          trackChild: true,
          childSet: renderChildren,
        });
        updateRenderJob(renderId, {
          percent: hasCustom ? 25 : 96,
          stage: hasCustom ? "Base video ready — preparing graphics…" : "Finalizing MP4…",
          detail: hasCustom
            ? `${customOverlays.length} motion graphic layer${customOverlays.length === 1 ? "" : "s"} queued`
            : `${estimatedTotalDur.toFixed(1)}s rendered`,
        });
      }

      // Composite any AI-authored `custom_canvas` animations (motion graphics, maps, stingers, VFX) with full alpha!
      if (renderAbort.signal.aborted) {
        throw renderAbort.signal.reason instanceof Error
          ? renderAbort.signal.reason
          : new Error("Render cancelled");
      }
      if (customOverlays.length > 0 && fs.existsSync(baseOut)) {
        const w = Math.max(320, Math.floor(Number(activeTl?.width) || 1920) & ~1);
        const h = Math.max(320, Math.floor(Number(activeTl?.height) || 1080) & ~1);
        const fps = Number(activeTl?.fps) || 30;
        const tmpDir = path.join(projectDir, "exports", `.custom_ov_${Date.now()}`);
        fs.mkdirSync(tmpDir, { recursive: true });
        try {
          // Build local media URLs for project photos/video thumbs so custom_canvas (`fx.photoCard({ assetId })`) renders real user photos!
          const assetUrls = {};
          for (const a of proj?.assets ?? []) {
            if (a && (a.kind === "photo" || a.kind === "video")) {
              const p = a.kind === "video" ? a.thumb_path : a.proxy_path || a.thumb_path || a.path;
              if (p && fs.existsSync(p)) {
                assetUrls[a.id] = `http://127.0.0.1:${PORT}/api/media?path=${encodeURIComponent(p)}`;
              }
            }
          }
          // Preload any real geo map backdrops referenced via `geo: { lat, lon, zoom, style }` in custom_canvas
          const geoRe =
            /geo\s*:\s*\{\s*[^}]*lat\s*:\s*(-?\d+(?:\.\d+)?)[^}]*lon\s*:\s*(-?\d+(?:\.\d+)?)[^}]*\}/g;
          for (const ov of customOverlays) {
            const code = String(ov.render_code || "");
            let m;
            while ((m = geoRe.exec(code)) !== null) {
              const block = m[0];
              const lat = Number(m[1]);
              const lon = Number(m[2]);
              const zm = block.match(/zoom\s*:\s*(\d+(?:\.\d+)?)/);
              const sm = block.match(/style\s*:\s*['"](dark|light|voyager|terrain)['"]/);
              const z = Math.round(Math.max(3, Math.min(15, Number(zm?.[1] ?? 11))));
              const st = sm?.[1] || "voyager";
              const key = `__map_${lat.toFixed(2)}_${lon.toFixed(2)}_z${z}_${st}`;
              assetUrls[key] = `http://127.0.0.1:${PORT}/api/map/snapshot?lat=${lat}&lon=${lon}&zoom=${z}&style=${st}`;
            }
          }
          const gfxStartMs = Date.now();
          const movs = await renderCustomCanvasBatchMovs({
            overlays: customOverlays,
            tmpDir,
            width: w,
            height: h,
            fps,
            assetUrls,
            concurrency: 4,
            signal: renderAbort.signal,
            childSet: renderChildren,
            globalChildSet: activeRenderChildren,
            onProgress: ({ completedFrames, totalFrames, completedOverlays, totalOverlays, currentLabel }) => {
              const frac = Math.max(0, Math.min(1, completedFrames / Math.max(1, totalFrames)));
              const pct = Math.min(60, Math.round(25 + frac * 35));
              const gfxElapsed = (Date.now() - gfxStartMs) / 1000;
              const etaSec =
                completedFrames >= 12 && frac > 0.04
                  ? Math.max(2, Math.round((gfxElapsed / frac) * (1 - frac) + estimatedTotalDur * 1.6))
                  : null;
              updateRenderJob(renderId, {
                percent: pct,
                stage: `Rendering graphics (${completedOverlays}/${totalOverlays} layers)…`,
                detail: `${completedFrames.toLocaleString()} / ${totalFrames.toLocaleString()} frames${currentLabel ? ` · ${currentLabel}` : ""}`,
                etaSec,
              });
            },
          });
          const ffArgs = ["-y", "-loglevel", "error", "-i", baseOut];
          const filters = [];
          let curV = "[0:v]";
          movs.forEach(({ ov, movPath, isStaticPng }, idx) => {
            const st = Math.max(0, Number(ov.timeline_start) || 0);
            const en = st + Math.max(0.35, Number(ov.duration) || 3);
            if (isStaticPng) {
              ffArgs.push("-loop", "1", "-t", (en + 0.15).toFixed(3), "-i", movPath);
            } else {
              ffArgs.push("-itsoffset", st.toFixed(3), "-i", movPath);
            }
            const inIdx = idx + 1;
            const outV = idx + 1 === movs.length ? "[vout]" : `[cv${idx}]`;
            filters.push(
              `${curV}[${inIdx}:v]overlay=0:0:enable='between(t,${st.toFixed(3)},${en.toFixed(3)})':eof_action=pass${outV}`
            );
            curV = outV;
          });
          if (privacyOverlays.length > 0) {
            const pbChain = buildPrivacyBlurFfmpegFilter(privacyOverlays, w, h, curV);
            if (pbChain.filterParts.length > 0) {
              filters.push(...pbChain.filterParts);
              curV = pbChain.outputLabel;
            }
          }
          filters.push(
            `${curV}format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv[v709]`
          );
          curV = "[v709]";
          ffArgs.push(
            "-filter_complex",
            filters.join(";"),
            "-map",
            curV,
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            String(body.crf ?? 19),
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
            "copy",
            "-movflags",
            "+faststart",
            outPath
          );
          const encStartMs = Date.now();
          const finalDur = Number(result?.duration_sec) || estimatedTotalDur;
          updateRenderJob(renderId, {
            percent: 61,
            stage: "Compositing & encoding final MP4…",
            detail: `0.0s / ${finalDur.toFixed(1)}s`,
            etaSec: null,
          });
          await runFfmpegWithProgress(
            ffArgs,
            finalDur,
            ({ curSec, totalSec, frac, speed }) => {
              const encElapsed = (Date.now() - encStartMs) / 1000;
              const etaSec =
                frac > 0.05 && encElapsed > 0.6
                  ? Math.max(1, Math.round((encElapsed / frac) * (1 - frac)))
                  : null;
              updateRenderJob(renderId, {
                percent: Math.min(99, Math.round(61 + frac * 38)),
                stage: "Compositing & encoding final MP4…",
                detail: `${curSec.toFixed(1)}s / ${totalSec.toFixed(1)}s encoded${speed ? ` · ${speed}` : ""}`,
                etaSec,
              });
            },
            { signal: renderAbort.signal, childSet: renderChildren }
          );
          fs.rmSync(baseOut, { force: true });
          result.output = outPath;
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
      updateRenderJob(renderId, {
        status: "done",
        percent: 100,
        stage: "Export complete",
        detail: `${((Date.now() - renderStartedAt) / 1000).toFixed(1)}s total`,
        etaSec: 0,
      });
      return sendJson(res, 200, result, req);
      } catch (renderErr) {
        updateRenderJob(renderId, {
          status: renderAbort.signal.aborted ? "cancelled" : "error",
          stage: renderAbort.signal.aborted ? "Export cancelled" : "Export failed",
          detail: renderErr instanceof Error ? renderErr.message : String(renderErr),
          etaSec: null,
        });
        if (renderAbort.signal.aborted && (res.writableEnded || res.destroyed)) {
          return;
        }
        throw renderErr;
      } finally {
        activeRenderAbortControllers.delete(renderAbort);
        res.off("close", onClientAbort);
        req.off("aborted", onClientAbort);
        for (const ch of renderChildren) killChildGracefully(ch);
        releaseRenderLock();
        if (baseOut && baseOut !== outPath) {
          fs.rmSync(baseOut, { force: true });
        }
      }
    }

    if (
      await handleAiProxyRoute(req, res, pathname, {
        readJsonBody,
        sendJson,
        resolveCorsOrigin,
        serverPort: PORT,
        loadUserSettingsRaw,
      })
    ) {
      return;
    }

    if (req.method === "POST" && pathname === "/api/export-fcpxml") {
      const body = await readJsonBody(req);
      const { projectDir, exportBaseDir, explicitOutPath } = validateExportTargets({
        rawProjectDir: body.projectDir,
        rawExportDir: body.exportDir,
        rawOutPath: body.outPath,
        requiredExt: ".fcpxml",
      });
      fs.mkdirSync(explicitOutPath ? path.dirname(explicitOutPath) : exportBaseDir, { recursive: true });
      const outPath =
        explicitOutPath || path.join(exportBaseDir, `cut_${Date.now()}.fcpxml`);
      const result = await runCli([
        "export-fcpxml",
        "--project",
        projectDir,
        "--out",
        outPath,
      ]);
      return sendJson(res, 200, result, req);
    }

    const ingestUploadedFile = async ({
      projectDir,
      uploadDir,
      filePath,
      rawName,
      safeName,
      mime,
      byteSize,
      rawBuf = null,
      widthHint = 0,
      heightHint = 0,
    }) => {
      const pfile = path.join(projectDir, "project.json");
      const ext = path.extname(safeName).toLowerCase().replace(/^\./, "");

      const isImage =
        mime.startsWith("image/") ||
        ["png", "jpg", "jpeg", "webp", "gif", "heic", "heif"].includes(ext);
      const isAudio =
        mime.startsWith("audio/") ||
        ["mp3", "wav", "m4a", "aac", "flac", "ogg"].includes(ext);
      const isVideo =
        mime.startsWith("video/") ||
        ["mp4", "mov", "m4v", "mkv", "webm"].includes(ext);

      const nextUniqueAssetId = (projObj, prefix) => {
        const existing = new Set((projObj.assets || []).map((a) => a.id));
        let n = (projObj.assets || []).filter((a) => a.id?.startsWith(prefix)).length + 1;
        while (existing.has(`${prefix}${String(n).padStart(2, "0")}`)) n++;
        return `${prefix}${String(n).padStart(2, "0")}`;
      };

      let textExcerpt = "";

      if (isImage) {
        // Unified single-source-of-truth Rust ingestion (real sharpness, brightness, color, HEIC proxy, scene_group!)
        const cliIngested = await withProjectLock(projectDir, async () => {
          try {
            const ingested = await runCli([
              "ingest-media",
              "--file",
              filePath,
              "--project",
              projectDir,
              "--filename",
              rawName,
              "--kind",
              "photo",
            ]);
            if (ingested?.asset && ingested?.project) return ingested;
          } catch {
            // fallback if video-cli is not built yet
          }
          return null;
        });
        if (cliIngested) {
          return { ok: true, asset: cliIngested.asset, project: cliIngested.project, textExcerpt: "" };
        }

        let proxyPath = filePath;
        let thumbPath = filePath;
        if (ext === "heic" || ext === "heif") {
          const jpgOut = filePath.replace(/\.(heic|heif)$/i, ".jpg");
          try {
            await execFileAsync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "88", filePath, "--out", jpgOut]);
            if (fs.existsSync(jpgOut)) {
              proxyPath = jpgOut;
              thumbPath = jpgOut;
            }
          } catch {
            try {
              await execFileAsync("ffmpeg", ["-y", "-loglevel", "error", "-i", filePath, "-q:v", "3", jpgOut]);
              if (fs.existsSync(jpgOut)) {
                proxyPath = jpgOut;
                thumbPath = jpgOut;
              }
            } catch (ffErr) {
              if (ffErr?.code === "ENOENT") {
                console.error(
                  "[devServer] ffmpeg was not found on PATH while converting HEIC image. Install FFmpeg to enable full media processing."
                );
              }
            }
          }
        }
        const meta = await probeMedia(proxyPath);
        const w = meta.width || Number(widthHint) || 1920;
        const h = meta.height || Number(heightHint) || 1080;
        const saved = await withProjectLock(projectDir, async () => {
          const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
          const id = nextUniqueAssetId(project, "p");
          const sceneNum = (project.assets || []).filter((a) => a.kind === "photo").length + 1;
          const nextAsset = {
            id,
            path: proxyPath,
            filename: rawName,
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
              tags: ["uploaded", "image"],
            },
          };
          project.assets = [...(project.assets || []), nextAsset];
          writeJsonAtomic(pfile, project);
          return { asset: nextAsset, project };
        });
        return { ok: true, asset: saved.asset, project: saved.project, textExcerpt };
      } else if (isAudio) {
        // Unified Rust ingestion for real duration, BPM, beats, energy curve & speech/music classification!
        const cliIngested = await withProjectLock(projectDir, async () => {
          try {
            const ingested = await runCli([
              "ingest-media",
              "--file",
              filePath,
              "--project",
              projectDir,
              "--filename",
              rawName,
              "--kind",
              "audio",
            ]);
            if (ingested?.asset && ingested?.project) return ingested;
          } catch {
            // fall through to ffprobe
          }
          return null;
        });
        if (cliIngested) {
          return { ok: true, asset: cliIngested.asset, project: cliIngested.project, textExcerpt: "" };
        }
        const meta = await probeMedia(filePath);
        const saved = await withProjectLock(projectDir, async () => {
          const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
          const id = nextUniqueAssetId(project, "a");
          const nextAsset = {
            id,
            path: filePath,
            filename: rawName,
            kind: "audio",
            width: 0,
            height: 0,
            duration_sec: meta.duration || 30.0,
            fps: 0,
            has_audio: true,
            proxy_path: filePath,
            thumb_path: "",
            keyframes: [],
            captured_at: null,
            data_preview: null,
            scene_config: null,
            signals: {
              sharpness: 0,
              brightness: 0,
              contrast: 0,
              saturation: 0,
              quality_score: 90,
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
              visual_caption: null,
              visual_indexed: false,
              tags: ["uploaded", "audio"],
            },
          };
          project.assets = [...(project.assets || []), nextAsset];
          writeJsonAtomic(pfile, project);
          return { asset: nextAsset, project };
        });
        return { ok: true, asset: saved.asset, project: saved.project, textExcerpt };
      } else if (isVideo) {
        // Unified Rust ingestion: fast scene-cut keyframes, multi-frame sharpness/exposure/motion & speech/ambient DSP!
        const cliIngested = await withProjectLock(projectDir, async () => {
          try {
            const ingested = await runCli([
              "ingest-media",
              "--file",
              filePath,
              "--project",
              projectDir,
              "--filename",
              rawName,
              "--kind",
              "video",
            ]);
            if (ingested?.asset && ingested?.project) return ingested;
          } catch {
            // fallback if video-cli is not built yet
          }
          return null;
        });
        if (cliIngested) {
          return { ok: true, asset: cliIngested.asset, project: cliIngested.project, textExcerpt: "" };
        }
        const meta = await probeMedia(filePath);
        const w = meta.width || 1920;
        const h = meta.height || 1080;
        const dur = meta.duration || 10.0;
        const thumbDir = path.join(projectDir, "thumbs");
        fs.mkdirSync(thumbDir, { recursive: true });
        const thumbOut = path.join(thumbDir, `v_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.jpg`);
        let thumbPath = "";
        try {
          const seekSec = Math.min(0.5, Math.max(0, dur * 0.15)).toFixed(2);
          await execFileAsync("ffmpeg", [
            "-y",
            "-loglevel",
            "error",
            "-ss",
            seekSec,
            "-i",
            filePath,
            "-vframes",
            "1",
            "-vf",
            "scale=480:-2",
            "-q:v",
            "4",
            thumbOut,
          ]);
          if (fs.existsSync(thumbOut)) thumbPath = thumbOut;
        } catch (ffErr) {
          if (ffErr?.code === "ENOENT") {
            console.error(
              "[devServer] ffmpeg was not found on PATH while extracting video thumbnail. Install FFmpeg to enable thumbnail generation and rendering."
            );
          }
        }
        const saved = await withProjectLock(projectDir, async () => {
          const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
          const id = nextUniqueAssetId(project, "v");
          const sceneNum = (project.assets || []).filter((a) => a.kind === "video").length + 1;
          const nextAsset = {
            id,
            path: filePath,
            filename: rawName,
            kind: "video",
            width: w,
            height: h,
            duration_sec: Math.round(dur * 100) / 100,
            fps: meta.fps || 30,
            has_audio: meta.hasAudio,
            proxy_path: filePath,
            thumb_path: thumbPath,
            keyframes: [],
            captured_at: null,
            data_preview: null,
            scene_config: null,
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
              tags: ["uploaded", "video"],
            },
          };
          project.assets = [...(project.assets || []), nextAsset];
          writeJsonAtomic(pfile, project);
          return { asset: nextAsset, project };
        });
        return { ok: true, asset: saved.asset, project: saved.project, textExcerpt };
      } else {
        // Document / Data file (.csv, .md, .txt, .json, .pdf, .docx, .srt, .vtt, etc.)
        const totalSize = Number.isFinite(byteSize) ? byteSize : fs.statSync(filePath).size;
        let docBuf = rawBuf;
        if (!docBuf) {
          if (totalSize <= MAX_JSON_BODY_BYTES) {
            docBuf = fs.readFileSync(filePath);
          } else {
            // Bounded prefix read for very large binary/data uploads so RAM stays capped
            const readLen = Math.min(totalSize, 2 * 1024 * 1024);
            docBuf = Buffer.alloc(readLen);
            const fd = fs.openSync(filePath, "r");
            try {
              fs.readSync(fd, docBuf, 0, readLen, 0);
            } finally {
              fs.closeSync(fd);
            }
          }
        }
        const decoded = await extractDocumentText(filePath, ext, docBuf);
        const totalLines = decoded.split("\n").length;
        textExcerpt = decoded.slice(0, 6000);
        const srtCues = ext === "srt" || ext === "vtt" ? parseSrtVttCues(decoded) : [];
        const caption =
          ext === "csv"
            ? `CSV dataset (${Math.max(0, totalLines - 1)} rows, ${(totalSize / 1024).toFixed(1)} KB)`
            : srtCues.length > 0
            ? `${ext.toUpperCase()} subtitles (${srtCues.length} cues)`
            : `${(ext || "DOC").toUpperCase()} document (${totalLines} lines, ${(totalSize / 1024).toFixed(1)} KB)`;
        const saved = await withProjectLock(projectDir, async () => {
          const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
          const id = nextUniqueAssetId(project, "d");
          if (["pdf", "docx", "doc", "rtf", "odt"].includes(ext)) {
            fs.writeFileSync(path.join(uploadDir, `${id}_extracted.txt`), decoded, "utf8");
          }
          const nextAsset = {
            id,
            path: filePath,
            filename: rawName,
            kind: "data",
            width: 0,
            height: 0,
            duration_sec: 0,
            fps: 0,
            has_audio: false,
            proxy_path: "",
            thumb_path: "",
            keyframes: [],
            captured_at: null,
            data_preview: textExcerpt,
            scene_config: null,
            signals: {
              sharpness: 100,
              brightness: 0.5,
              contrast: 0.5,
              saturation: 0.5,
              quality_score: 100,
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
              visual_caption: caption,
              tags: ["data", ext || "doc", "uploaded"],
            },
          };
          project.assets = [...(project.assets || []), nextAsset];
          writeJsonAtomic(pfile, project);
          return { asset: nextAsset, project };
        });
        return { ok: true, asset: saved.asset, project: saved.project, textExcerpt };
      }
    };

    // ── Streaming Raw Binary Media Upload (avoids 1.33x base64 RAM bloat & 32 MB JSON cap) ──
    if (req.method === "POST" && pathname === "/api/project/upload-raw") {
      const rawCt = String(req.headers["content-type"] || "")
        .toLowerCase()
        .split(";")[0]
        .trim();
      const hasUploadMarker = String(req.headers["x-openvideo-upload"] || "").trim() === "1";
      const isAllowedRawContentType =
        rawCt === "application/octet-stream" ||
        rawCt.startsWith("video/") ||
        rawCt.startsWith("audio/") ||
        rawCt.startsWith("image/") ||
        rawCt === "application/pdf";
      if (!hasUploadMarker && !isAllowedRawContentType) {
        return sendJson(
          res,
          415,
          {
            error:
              "Unsupported Media Type: /api/project/upload-raw requires Content-Type: application/octet-stream (or media MIME) or X-OpenVideo-Upload: 1",
          },
          req
        );
      }

      const rawProjectDir =
        decodeHeaderValue(req.headers["x-project-dir"], true) ||
        String(url.searchParams.get("projectDir") || "").trim();
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const projectDir = resolveRealPathSafe(rawProjectDir);
      if (!fs.existsSync(path.join(projectDir, "project.json"))) {
        return sendJson(res, 400, { error: "Active project not found" }, req);
      }

      const declaredLen = Number(req.headers["content-length"]);
      if (Number.isFinite(declaredLen) && declaredLen > MAX_RAW_UPLOAD_BYTES) {
        return sendJson(
          res,
          413,
          { error: `Upload exceeds ${Math.round(MAX_RAW_UPLOAD_BYTES / (1024 * 1024))} MB limit` },
          req
        );
      }

      const rawName =
        decodeHeaderValue(req.headers["x-file-name"]) ||
        String(url.searchParams.get("fileName") || url.searchParams.get("filename") || "").trim() ||
        `upload_${Date.now()}.bin`;
      const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff ]/g, "_");
      const mime = String(
        req.headers["x-mime-type"] ||
          url.searchParams.get("mimeType") ||
          rawCt ||
          "application/octet-stream"
      )
        .toLowerCase()
        .split(";")[0]
        .trim();

      const uploadDir = path.join(projectDir, "uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      const filePath = path.join(
        uploadDir,
        `${Date.now()}_${crypto.randomBytes(3).toString("hex")}_${safeName}`
      );
      const tmpPartPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.part`;

      let byteSize = 0;
      try {
        byteSize = await streamRequestToFile(req, tmpPartPath, MAX_RAW_UPLOAD_BYTES);
        fs.renameSync(tmpPartPath, filePath);
      } catch (streamErr) {
        try {
          if (fs.existsSync(tmpPartPath)) fs.unlinkSync(tmpPartPath);
        } catch {
          // ignore cleanup failure
        }
        throw streamErr;
      }

      const result = await ingestUploadedFile({
        projectDir,
        uploadDir,
        filePath,
        rawName,
        safeName,
        mime,
        byteSize,
        widthHint: Number(req.headers["x-file-width"]) || 0,
        heightHint: Number(req.headers["x-file-height"]) || 0,
      });
      return sendJson(res, 200, result, req);
    }

    // ── Drag-and-Drop / Attach Document, Image, or Media Upload into Project ──
    if (req.method === "POST" && pathname === "/api/project/upload") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      const rawName = String(body.filename || `upload_${Date.now()}.txt`);
      const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff ]/g, "_");
      const mime = String(body.mimeType || "application/octet-stream").toLowerCase();
      const b64 = String(body.base64 || "");
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const projectDir = resolveRealPathSafe(rawProjectDir);
      if (!fs.existsSync(path.join(projectDir, "project.json"))) {
        return sendJson(res, 400, { error: "Active project not found" }, req);
      }
      const uploadDir = path.join(projectDir, "uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      const filePath = path.join(
        uploadDir,
        `${Date.now()}_${crypto.randomBytes(3).toString("hex")}_${safeName}`
      );
      const buf = Buffer.from(b64, "base64");
      fs.writeFileSync(filePath, buf);

      const result = await ingestUploadedFile({
        projectDir,
        uploadDir,
        filePath,
        rawName,
        safeName,
        mime,
        byteSize: buf.length,
        rawBuf: buf,
        widthHint: Number(body.width) || 0,
        heightHint: Number(body.height) || 0,
      });
      return sendJson(res, 200, result, req);
    }

    // ── MCP & External Connectors (delegated to routes/connectorRoutes.mjs) ──
    if (
      await handleConnectorRoutes(req, res, url, pathname, {
        readJsonBody,
        sendJson,
        safeJsonStringify,
        resolveCorsOrigin,
        isAllowedProjectDir,
        resolveRealPathSafe,
        loadGoogleOAuthApp,
        saveGoogleOAuthApp,
        createGoogleAuthSession,
        completeGoogleAuthCallback,
        refreshGoogleAccessToken,
        renderOAuthCallbackHtml,
        loadConnectorConfigs,
        saveConnectorConfigs,
        testMcpServer,
        callMcpTool,
        queryGmailDirect,
        queryGoogleDriveDirect,
      })
    ) {
      return;
    }

    if (req.method === "GET" && pathname === "/api/map/snapshot") {
      const lat = url.searchParams.get("lat");
      const lon = url.searchParams.get("lon");
      const zoom = url.searchParams.get("zoom");
      const style = url.searchParams.get("style") || "voyager";
      const pngPath = await getMapSnapshotPng({ lat, lon, zoom, style });
      const data = fs.readFileSync(pngPath);
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": String(data.byteLength),
        "Cache-Control": "public, max-age=86400",
        "Access-Control-Allow-Origin": resolveCorsOrigin(req),
        "Vary": "Origin",
      });
      res.end(data);
      return;
    }

    if (req.method === "POST" && pathname === "/api/audio/tts") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const projectDir = resolveRealPathSafe(rawProjectDir);
      const pfile = path.join(projectDir, "project.json");
      if (!fs.existsSync(pfile)) {
        return sendJson(res, 400, { error: "Missing or invalid projectDir" }, req);
      }
      const tts = await synthesizeVoiceoverTrack({
        projectDir,
        segments: body.segments,
        provider: body.provider,
        baseUrl: body.baseUrl,
        apiKey: body.apiKey,
        model: body.model,
        voice: body.voice || "",
        style: body.style || "",
        speed: body.speed || 1.0,
        openaiBaseUrl: body.openaiBaseUrl,
        openaiApiKey: body.openaiApiKey,
      });
      const { asset, proj } = await withProjectLock(projectDir, async () => {
        const curProj = JSON.parse(fs.readFileSync(pfile, "utf8"));
        const audioCount = (curProj.assets || []).filter((a) => a.kind === "audio").length + 1;
        const assetId = `a_vo_${String(audioCount).padStart(2, "0")}_${Date.now().toString(36).slice(-4)}`;
        const nextAsset = {
          id: assetId,
          path: tts.filePath,
          filename: tts.filename,
          kind: "audio",
          width: 0,
          height: 0,
          duration_sec: tts.totalDurationSec,
          fps: 0,
          has_audio: true,
          proxy_path: "",
          thumb_path: "",
          keyframes: [],
          captured_at: null,
          data_preview: null,
          scene_config: null,
          signals: {
            sharpness: 100,
            brightness: 0.5,
            contrast: 0.5,
            saturation: 0.5,
            quality_score: 100,
            orientation: "landscape",
            scene_group: 0,
            culled: false,
            cull_reason: null,
            dominant_hex: "#38bdf8",
            beats: [],
            bpm: null,
            energy_curve: [],
            speech_segments: tts.cues.map((c) => ({ start: c.start_sec, end: c.end_sec })),
            transcript: tts.cues.map((c) => c.text).join(" "),
            transcript_words: tts.cues.flatMap((c) =>
              alignWordsToWindows(c.text, [{ start: c.start_sec, end: c.end_sec }], c.duration_sec)
            ),
            visual_caption: `AI Voiceover (${tts.cues.length} cues, ${tts.totalDurationSec.toFixed(1)}s)`,
            tags: ["audio", "voiceover", "tts"],
          },
        };
        curProj.assets = [...(curProj.assets || []), nextAsset];
        writeJsonAtomic(pfile, curProj);
        return { asset: nextAsset, proj: curProj };
      });
      return sendJson(res, 200, {
        ok: true,
        asset,
        project: proj,
        total_duration_sec: tts.totalDurationSec,
        cues: tts.cues,
      }, req);
    }

    if (req.method === "POST" && pathname === "/api/audio/sfx") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const projectDir = resolveRealPathSafe(rawProjectDir);
      const pfile = path.join(projectDir, "project.json");
      if (!fs.existsSync(pfile)) {
        return sendJson(res, 404, { error: "project.json not found" }, req);
      }
      const sfx = synthesizeSfxTrack({
        projectDir,
        name: body.name,
        durationSec: body.durationSec,
        roomReverb: body.roomReverb,
        cues: body.cues,
      });
      const { asset, proj } = await withProjectLock(projectDir, async () => {
        const curProj = JSON.parse(fs.readFileSync(pfile, "utf8"));
        const audioCount = (curProj.assets || []).filter((a) => a.kind === "audio").length + 1;
        const assetId = `a_sfx_${String(audioCount).padStart(2, "0")}_${Date.now().toString(36).slice(-4)}`;
        const nextAsset = {
          id: assetId,
          path: sfx.path,
          filename: sfx.filename,
          kind: "audio",
          width: 0,
          height: 0,
          duration_sec: sfx.duration_sec,
          fps: 0,
          has_audio: true,
          proxy_path: "",
          thumb_path: "",
          keyframes: [],
          captured_at: null,
          data_preview: null,
          scene_config: null,
          signals: {
            sharpness: 100,
            brightness: 0.5,
            contrast: 0.5,
            saturation: 0.5,
            quality_score: 100,
            orientation: "landscape",
            scene_group: 0,
            culled: false,
            cull_reason: null,
            dominant_hex: "#a855f7",
            beats: Array.isArray(body.cues)
              ? body.cues
                  .map((c) => Number(c?.time_sec))
                  .filter((t) => Number.isFinite(t) && t >= 0)
              : [],
            bpm: null,
            energy_curve: [],
            speech_segments: [],
            transcript: null,
            transcript_words: [],
            visual_caption: `Procedural Motion SFX (${sfx.cue_count} synced cues, ${sfx.duration_sec.toFixed(1)}s)`,
            tags: ["audio", "sfx", "motion_sfx", "foley"],
          },
        };
        curProj.assets = [...(curProj.assets || []), nextAsset];
        writeJsonAtomic(pfile, curProj);
        return { asset: nextAsset, proj: curProj };
      });
      return sendJson(res, 200, {
        ok: true,
        asset,
        project: proj,
        duration_sec: sfx.duration_sec,
        cue_count: sfx.cue_count,
      }, req);
    }

    if (req.method === "POST" && pathname === "/api/audio/transcribe") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      const assetId = String(body.assetId || "");
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const projectDir = resolveRealPathSafe(rawProjectDir);
      const pfile = path.join(projectDir, "project.json");
      if (!fs.existsSync(pfile)) {
        return sendJson(res, 400, { error: "Project not found" }, req);
      }
      const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const asset = (proj.assets || []).find((a) => a.id === assetId);
      if (!asset) {
        return sendJson(res, 404, { error: `Asset ${assetId} not found` }, req);
      }
      const candidatePath =
        asset.path && fs.existsSync(asset.path)
          ? asset.path
          : asset.proxy_path && fs.existsSync(asset.proxy_path)
          ? asset.proxy_path
          : null;
      if (!candidatePath) {
        return sendJson(res, 404, { error: "Asset audio source not found on disk" }, req);
      }
      const mediaPath = resolveRealPathSafe(candidatePath);
      if (isBlockedSensitivePath(candidatePath) || isBlockedSensitivePath(mediaPath)) {
        return sendJson(res, 403, { error: "Forbidden audio source path" }, req);
      }
      const resT = await transcribeMediaAsset({
        mediaPath,
        durationSec: asset.duration_sec || 5,
        existingSpeechSegments: asset.signals?.speech_segments || [],
        scriptText: body.scriptText,
        openaiBaseUrl: body.openaiBaseUrl,
        openaiApiKey: body.openaiApiKey,
        geminiApiKey: body.geminiApiKey,
        model: body.model,
      });
      const updated = await withProjectLock(projectDir, async () => {
        const freshProj = JSON.parse(fs.readFileSync(pfile, "utf8"));
        const freshAsset = (freshProj.assets || []).find((a) => a.id === assetId);
        if (freshAsset) {
          if (resT.text && resT.words.length > 0) {
            freshAsset.signals = {
              ...(freshAsset.signals || {}),
              speech_segments: resT.speechSegments,
              transcript: resT.text,
              transcript_words: resT.words,
            };
            writeJsonAtomic(pfile, freshProj);
          } else if (resT.speechSegments?.length > 0) {
            freshAsset.signals = {
              ...(freshAsset.signals || {}),
              speech_segments: resT.speechSegments,
            };
            writeJsonAtomic(pfile, freshProj);
          }
        }
        return { asset: freshAsset || asset, project: freshProj };
      });
      return sendJson(res, 200, {
        ...resT,
        asset: updated.asset,
        project: updated.project,
      }, req);
    }

    if (req.method === "POST" && pathname === "/api/resources/search") {
      const body = await readJsonBody(req);
      const resSearch = await searchOnlineResources({
        kind: body.kind || "video",
        query: body.query || "",
        orientation: body.orientation || "landscape",
        limit: body.limit || 6,
        searchMode: body.searchMode || "auto",
        pexelsKey: body.pexelsKey || "",
        pixabayKey: body.pixabayKey || "",
      });
      return sendJson(res, 200, { ok: true, ...resSearch }, req);
    }

    if (req.method === "POST" && pathname === "/api/resources/thumbnails") {
      const body = await readJsonBody(req);
      const thumbnails = await fetchCandidateThumbnailsDataUrls(body.urls || []);
      return sendJson(res, 200, { ok: true, thumbnails }, req);
    }

    if (
      await handleLocalMediaRoutes(req, res, pathname, {
        readJsonBody,
        sendJson,
        safeJsonStringify,
        runCli,
        extractDocumentText,
        parseSrtVttCues,
        isBlockedSensitivePath,
        isPathInside,
        isAllowedProjectDir,
        resolveRealPathSafe,
        classifyLocalFileKind,
      })
    ) {
      return;
    }

    if (req.method === "POST" && pathname === "/api/resources/import") {
      const body = await readJsonBody(req);
      const rawProjectDir = String(body.projectDir || "").trim();
      if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true)) {
        return sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      }
      const imported = await importOnlineResource({
        projectDir: resolveRealPathSafe(rawProjectDir),
        url: String(body.url || ""),
        kind: String(body.kind || "auto"),
        title: String(body.title || ""),
        source: String(body.source || "online"),
        creator: String(body.creator || ""),
        license: String(body.license || ""),
        pageUrl: String(body.pageUrl || ""),
        startSec: body.startSec,
        endSec: body.endSec,
        roleHint: String(body.roleHint || ""),
        runCli,
      });
      return sendJson(res, 200, imported, req);
    }

    if (req.method === "POST" && pathname === "/api/reference/analyze") {
      const body = await readJsonBody(req);
      const rawUrl = await preResolveYtDlpUrl(body.url);
      try {
        const { stdout } = await execFileAsync(
          "yt-dlp",
          ["--dump-json", "--no-download", "--no-playlist", "--", rawUrl],
          { timeout: 18000, maxBuffer: 10 * 1024 * 1024 }
        );
        const info = JSON.parse(stdout);
        let thumbnailDataUrl = null;
        if (typeof info.thumbnail === "string" && /^https?:\/\//i.test(info.thumbnail)) {
          try {
            const tRes = await safeFetch(
              info.thumbnail,
              { headers: { Referer: "https://www.bilibili.com/" } },
              {
                allowLocalhost: false,
                serverPort: PORT,
                timeoutMs: 10_000,
                maxBytes: 3 * 1024 * 1024,
              }
            );
            if (tRes.ok) {
              const buf = await readResponseBytes(tRes, 3 * 1024 * 1024);
              if (buf.byteLength > 0 && buf.byteLength <= 3 * 1024 * 1024) {
                const mime = tRes.headers.get("content-type") || "image/jpeg";
                thumbnailDataUrl = `data:${mime};base64,${buf.toString("base64")}`;
              }
            }
          } catch {
            // Optional thumbnail fetch
          }
        }
        return sendJson(res, 200, {
          ok: true,
          url: rawUrl,
          title: String(info.title || ""),
          uploader: String(info.uploader || info.channel || ""),
          duration_sec: Number(info.duration) || 0,
          tags: Array.isArray(info.tags) ? info.tags.map(String).slice(0, 14) : [],
          chapters: Array.isArray(info.chapters)
            ? info.chapters.slice(0, 14).map((c) => ({
                title: String(c.title || ""),
                start_time: Number(c.start_time) || 0,
                end_time: Number(c.end_time) || 0,
              }))
            : [],
          description: String(info.description || "").slice(0, 1200),
          thumbnailDataUrl,
        });
      } catch (refErr) {
        return sendJson(res, 200, {
          ok: false,
          url: rawUrl,
          error: refErr instanceof Error ? refErr.message : String(refErr),
        });
      }
    }

    if (
      await handleReferenceBlueprintRoutes(req, res, url, pathname, {
        readJsonBody,
        sendJson,
        runCli,
        isBlockedSensitivePath,
        isPathInside,
        isAllowedProjectDir,
        resolveRealPathSafe,
      })
    ) {
      return;
    }

    if (
      await handleSettingsAndUtilityRoutes(req, res, url, pathname, {
        readJsonBody,
        sendJson,
        REPO_ROOT,
        USER_SETTINGS_FILE,
        projectSettingsPath,
        loadUserSettingsRaw,
        saveUserSettingsRaw,
        loadProjectSettingsRaw,
        saveProjectSettingsRaw,
        getRenderCacheStats,
        clearRenderCache,
        probeTtsProvider,
        synthesizeVoicePreviewBase64,
        isAllowedProjectDir,
        resolveRealPathSafe,
      })
    ) {
      return;
    }

    sendJson(res, 404, { error: `Unknown route ${pathname}` }, req);
  } catch (err) {
    console.error("[devServer error]", err);
    const status = typeof err?.statusCode === "number" ? err.statusCode : 500;
    if (!res.headersSent && !res.destroyed) {
      sendJson(res, status, { error: err instanceof Error ? err.message : String(err) }, req);
    } else if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error(
      `[OpenVideo API] Port ${PORT} is already in use on 127.0.0.1. Stop the existing server or set STUDIO_API_PORT to a free port.`
    );
    process.exit(1);
  }
  console.error("[OpenVideo API] Server error:", err);
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[OpenVideo API] listening on http://127.0.0.1:${PORT}`);
});

let shuttingDown = false;
function shutdownServer() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const ctrl of activeRenderAbortControllers) {
    if (!ctrl.signal.aborted) {
      ctrl.abort(new Error("Render cancelled: server shutting down"));
    }
  }
  for (const child of activeRenderChildren) {
    killChildGracefully(child);
  }
  server.close(() => {
    process.exit(0);
  });
  const forceExit = setTimeout(() => process.exit(0), 2500);
  forceExit.unref?.();
}

process.on("SIGINT", shutdownServer);
process.on("SIGTERM", shutdownServer);
