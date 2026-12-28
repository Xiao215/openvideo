import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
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
import { renderCustomCanvasBatchMovs } from "./render3dScene.mjs";
import { synthesizeMotionSfxWav } from "./synthDocumentarySfx.mjs";
import {
  synthesizeVoiceoverTrack,
  synthesizeVoicePreviewBase64,
  probeTtsProvider,
} from "./ttsSynth.mjs";
import { alignWordsToWindows, transcribeMediaAsset } from "./transcribeAudio.mjs";
import { getMapSnapshotPng } from "./mapSnapshot.mjs";
import { importOnlineResource, searchOnlineResources } from "./resourceScout.mjs";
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

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const PORT = Number(process.env.STUDIO_API_PORT || 4242);

function resolveCliBinary() {
  const release = path.join(REPO_ROOT, "target/release/video-cli");
  if (fs.existsSync(release)) return release;
  const debug = path.join(REPO_ROOT, "target/debug/video-cli");
  if (fs.existsSync(debug)) return debug;
  throw new Error("video-cli binary not built. Run `cargo build --release -p video-cli`.");
}

async function runCli(args) {
  const bin = resolveCliBinary();
  const { stdout, stderr } = await execFileAsync(bin, args, {
    maxBuffer: 25 * 1024 * 1024,
  });
  if (stderr && stderr.trim()) {
    console.warn("[video-cli]", stderr.trim());
  }
  return JSON.parse(stdout);
}

const MAX_JSON_BODY_BYTES = 32 * 1024 * 1024;

/**
 * Real document text extraction for PDF (pdftotext -> Python pypdf/fitz -> pure-Node FlateDecode stream decoder)
 * and Office/RTF docs (macOS textutil), avoiding garbled Latin-1 regex stubs!
 */
async function extractDocumentText(filePath, ext, buf) {
  const lower = String(ext || "").toLowerCase();
  if (lower === "pdf") {
    try {
      const { stdout } = await execFileAsync("pdftotext", ["-enc", "UTF-8", filePath, "-"], {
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
    let pos = 0;
    const streamToken = Buffer.from("stream");
    const endStreamToken = Buffer.from("endstream");
    while (pos < buf.length && extractedRuns.length < 2500) {
      const sIdx = buf.indexOf(streamToken, pos);
      if (sIdx < 0) break;
      let dataStart = sIdx + streamToken.length;
      if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
      else if (buf[dataStart] === 0x0a) dataStart += 1;
      const eIdx = buf.indexOf(endStreamToken, dataStart);
      if (eIdx < 0) break;
      const slice = buf.subarray(dataStart, eIdx);
      try {
        const inflated = zlib.inflateSync(slice).toString("latin1");
        if (inflated.includes("BT") || inflated.includes("Tj") || inflated.includes("TJ")) {
          extractTjText(inflated);
        }
      } catch {
        // non-deflate or image stream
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
      const { stdout } = await execFileAsync("textutil", ["-convert", "txt", "-stdout", filePath], {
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

function isBlockedSensitivePath(resolvedPath) {
  const norm = path.resolve(resolvedPath).toLowerCase();
  const home = os.homedir().toLowerCase();
  const blockedPrefixes = [
    "/etc",
    "/private/etc",
    "/system",
    "/sbin",
    "/usr/sbin",
    "/var/db",
    path.join(home, ".ssh"),
    path.join(home, ".aws"),
    path.join(home, ".gnupg"),
    path.join(home, ".kube"),
    path.join(home, "library", "keychains"),
  ];
  return blockedPrefixes.some((p) => norm === p || norm.startsWith(`${p}${path.sep}`));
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

function resolveCorsOrigin(req) {
  const origin = req?.headers?.origin;
  if (!origin) return "http://localhost:1425";
  if (
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    /^tauri:\/\/localhost$/i.test(origin) ||
    /^https?:\/\/tauri\.localhost$/i.test(origin)
  ) {
    return origin;
  }
  return "http://localhost:1425";
}

async function readJsonBody(req) {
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
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Malformed JSON request body");
    err.statusCode = 400;
    throw err;
  }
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

function runFfmpegWithProgress(args, totalDurationSec, onProgress) {
  return new Promise((resolve, reject) => {
    const fullArgs = ["-progress", "pipe:1", "-nostats", ...args];
    const child = spawn("ffmpeg", fullArgs, { stdio: ["ignore", "pipe", "pipe"] });
    let stdoutBuf = "";
    let stderrBuf = "";
    let curSpeed = "";
    const safeDur = Math.max(0.5, Number(totalDurationSec) || 10);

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
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}${stderrBuf ? `: ${stderrBuf.trim().slice(-400)}` : ""}`));
    });
  });
}

function safeJsonStringify(obj, space = 2) {
  return JSON.stringify(
    obj,
    (_k, v) =>
      typeof v === "string"
        ? v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
        : v,
    space
  );
}

function sendJson(res, status, data, req) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": resolveCorsOrigin(req),
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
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
  };
  return map[ext] || "application/octet-stream";
}

function serveMediaFile(req, res, filePath, download = false) {
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const realPath = fs.realpathSync(filePath);
  const stat = fs.statSync(realPath);
  const mime = mimeForPath(realPath);
  const range = req.headers.range;
  const safeDownloadName = path.basename(realPath).replace(/["\\\r\n]/g, "_");
  const baseHeaders = {
    "Content-Type": mime,
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": resolveCorsOrigin(req),
    "Vary": "Origin",
    "Cache-Control": "no-cache",
    ...(download ? { "Content-Disposition": `attachment; filename="${safeDownloadName}"` } : {}),
  };

  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, "").split("-");
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= stat.size ||
      end < start ||
      end >= stat.size
    ) {
      res.writeHead(416, {
        ...baseHeaders,
        "Content-Range": `bytes */${stat.size}`,
      });
      res.end();
      return;
    }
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
    fs.createReadStream(realPath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      ...baseHeaders,
      "Content-Length": stat.size,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(realPath).pipe(res);
  }
}

function listAvailableProjects() {
  const outRoot = path.join(REPO_ROOT, "eval/output");
  const found = [];
  if (fs.existsSync(outRoot)) {
    for (const entry of fs.readdirSync(outRoot)) {
      if (!entry.endsWith(".vproj")) continue;
      const pdir = path.join(outRoot, entry);
      const pfile = path.join(pdir, "project.json");
      if (fs.existsSync(pfile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(pfile, "utf8"));
          found.push({
            name: parsed.name || entry.replace(/\.vproj$/, ""),
            projectDir: pdir,
            assetCount: Array.isArray(parsed.assets) ? parsed.assets.length : 0,
          });
        } catch {
          // skip unreadable project
        }
      }
    }
  }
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

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": resolveCorsOrigin(req),
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  try {
    if (req.method === "GET" && pathname === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        cli: resolveCliBinary(),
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
      if (!target || !fs.existsSync(target)) {
        return sendJson(res, 404, { error: "Thumbnail not found" });
      }
      const b64 = fs.readFileSync(target).toString("base64");
      return sendJson(res, 200, { base64: b64 });
    }

    if (req.method === "POST" && pathname === "/api/index") {
      const body = await readJsonBody(req);
      const rootDir = body.rootDir;
      if (!rootDir || !fs.existsSync(rootDir)) {
        return sendJson(res, 400, { error: `Folder not found: ${rootDir}` });
      }
      const projectDir =
        body.projectDir ||
        path.join(REPO_ROOT, "eval/output", `${path.basename(rootDir)}.vproj`);
      const args = ["index", "--dir", rootDir, "--out", projectDir];
      if (body.name) args.push("--name", body.name);
      if (body.minName) args.push("--min-name", body.minName);
      if (body.maxFiles) args.push("--max-files", String(body.maxFiles));
      if (body.audioPath) args.push("--audio", body.audioPath);
      const project = await runCli(args);
      const reqW = Number(body.width);
      const reqH = Number(body.height);
      const reqFps = Number(body.fps);
      if (
        project?.branches?.[project.active_branch] &&
        ((Number.isFinite(reqW) && reqW >= 320 && Number.isFinite(reqH) && reqH >= 320) ||
          (Number.isFinite(reqFps) && reqFps >= 24 && reqFps <= 60))
      ) {
        const tl = project.branches[project.active_branch];
        if (Number.isFinite(reqW) && reqW >= 320 && Number.isFinite(reqH) && reqH >= 320) {
          tl.width = Math.round(reqW);
          tl.height = Math.round(reqH);
        }
        if (Number.isFinite(reqFps) && reqFps >= 24 && reqFps <= 60) {
          tl.fps = Math.round(reqFps);
        }
        fs.writeFileSync(path.join(project.project_dir, "project.json"), safeJsonStringify(project, 2));
      }
      return sendJson(res, 200, project);
    }

    if (req.method === "POST" && pathname === "/api/project/load") {
      const body = await readJsonBody(req);
      const pfile = path.join(body.projectDir, "project.json");
      if (!fs.existsSync(pfile)) {
        return sendJson(res, 404, { error: "project.json not found" });
      }
      const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
      return sendJson(res, 200, project);
    }

    if (req.method === "POST" && pathname === "/api/project/create-blank") {
      const body = await readJsonBody(req);
      const rawName = String(body.name || "Untitled Cut").trim() || "Untitled Cut";
      const slug = rawName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "") || "untitled";
      const projectDir = path.join(REPO_ROOT, "eval", "output", `${slug}_${Date.now()}.vproj`);
      fs.mkdirSync(path.join(projectDir, "uploads"), { recursive: true });
      fs.mkdirSync(path.join(projectDir, "exports"), { recursive: true });
      const project = {
        version: 1,
        id: `proj_${Date.now()}`,
        name: rawName,
        root_dir: path.join(projectDir, "uploads"),
        project_dir: projectDir,
        assets: [],
        branches: {
          main: {
            id: "tl-main",
            name: "main",
            width: Number(body.width) || 1920,
            height: Number(body.height) || 1080,
            fps: [24, 30, 60].includes(Number(body.fps)) ? Number(body.fps) : 30,
            video_clips: [],
            audio_clips: [],
            overlays: [],
            markers: [],
          },
        },
        active_branch: "main",
        story_plan: null,
        pending_diff: null,
        duel_cards: [],
        lint_report: null,
      };
      fs.writeFileSync(path.join(projectDir, "project.json"), safeJsonStringify(project, 2));
      return sendJson(res, 200, project);
    }

    if (req.method === "POST" && pathname === "/api/project/save") {
      const body = await readJsonBody(req);
      const proj = body.project;
      if (!proj?.project_dir) {
        return sendJson(res, 400, { error: "Missing project.project_dir" });
      }
      fs.mkdirSync(proj.project_dir, { recursive: true });
      fs.writeFileSync(
        path.join(proj.project_dir, "project.json"),
        safeJsonStringify(proj, 2)
      );
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET" && pathname === "/api/project/state") {
      const projectDir = String(url.searchParams.get("projectDir") || "").trim();
      if (!projectDir) {
        return sendJson(res, 400, { error: "Missing projectDir" });
      }
      const chatPath = path.join(projectDir, "chat_history.json");
      const memoryPath = path.join(projectDir, "OPENVIDEO.md");
      const sessionMemoryPath = path.join(projectDir, "session_memory.json");
      let messages = [];
      let memory = "";
      let sessionMemory = null;
      try {
        if (fs.existsSync(chatPath)) {
          const parsed = JSON.parse(fs.readFileSync(chatPath, "utf8"));
          if (Array.isArray(parsed)) messages = parsed;
        }
      } catch {
        messages = [];
      }
      try {
        if (fs.existsSync(memoryPath)) {
          memory = fs.readFileSync(memoryPath, "utf8");
        }
      } catch {
        memory = "";
      }
      try {
        if (fs.existsSync(sessionMemoryPath)) {
          const parsed = JSON.parse(fs.readFileSync(sessionMemoryPath, "utf8"));
          if (parsed && typeof parsed === "object") sessionMemory = parsed;
        }
      } catch {
        sessionMemory = null;
      }
      return sendJson(res, 200, { messages, memory, sessionMemory, memoryPath, chatPath });
    }

    if (req.method === "POST" && pathname === "/api/project/state") {
      const body = await readJsonBody(req);
      const projectDir = String(body.projectDir || "").trim();
      if (!projectDir) {
        return sendJson(res, 400, { error: "Missing projectDir" });
      }
      fs.mkdirSync(projectDir, { recursive: true });
      const chatPath = path.join(projectDir, "chat_history.json");
      const memoryPath = path.join(projectDir, "OPENVIDEO.md");
      if (Array.isArray(body.messages)) {
        const sanitized = body.messages.slice(-100).map((m) => {
          if (!m || typeof m !== "object") return m;
          const copy = { ...m };
          if (Array.isArray(copy.attachments)) {
            copy.attachments = copy.attachments.map((att) =>
              att && typeof att === "object" && typeof att.dataUrl === "string" && att.dataUrl.length > 2048
                ? { ...att, dataUrl: undefined }
                : att
            );
          }
          if (copy.visual_review && typeof copy.visual_review === "object") {
            const safeMsgId = String(copy.id || Date.now()).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
            const reviewDir = path.join(projectDir, "review_frames");
            copy.visual_review = {
              ...copy.visual_review,
              sampled_frames: Array.isArray(copy.visual_review.sampled_frames)
                ? copy.visual_review.sampled_frames.map((f, idx) => {
                    const rawUrl = typeof f?.data_url === "string" ? f.data_url : "";
                    const dataMatch = rawUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i);
                    if (dataMatch) {
                      try {
                        fs.mkdirSync(reviewDir, { recursive: true });
                        const ext = dataMatch[1].toLowerCase() === "png" ? "png" : dataMatch[1].toLowerCase() === "webp" ? "webp" : "jpg";
                        const outFile = path.join(reviewDir, `rv_${safeMsgId}_${idx}.${ext}`);
                        fs.writeFileSync(outFile, Buffer.from(dataMatch[2], "base64"));
                        return { ...f, data_url: outFile };
                      } catch {
                        return { ...f, data_url: "" };
                      }
                    }
                    return {
                      ...f,
                      data_url: rawUrl.length > 2048 ? "" : rawUrl,
                    };
                  })
                : [],
            };
          }
          if (Array.isArray(copy.review_history)) {
            copy.review_history = copy.review_history.map((rep) => ({
              ...rep,
              sampled_frames: Array.isArray(rep?.sampled_frames)
                ? rep.sampled_frames.map((f) => ({
                    ...f,
                    data_url: typeof f?.data_url === "string" && f.data_url.length > 2048 ? "" : f?.data_url,
                  }))
                : [],
            }));
          }
          return copy;
        });
        fs.writeFileSync(chatPath, safeJsonStringify(sanitized, 2));
      }
      if (typeof body.memory === "string") {
        fs.writeFileSync(memoryPath, body.memory, "utf8");
      }
      if (body.sessionMemory && typeof body.sessionMemory === "object") {
        const sessionMemoryPath = path.join(projectDir, "session_memory.json");
        fs.writeFileSync(sessionMemoryPath, safeJsonStringify(body.sessionMemory, 2));
      }
      return sendJson(res, 200, { ok: true, memoryPath, chatPath });
    }

    if (req.method === "POST" && pathname === "/api/audio/url") {
      const body = await readJsonBody(req);
      const added = await runCli([
        "fetch-audio",
        "--url",
        body.url,
        "--project",
        body.projectDir,
      ]);
      return sendJson(res, 200, added);
    }

    if (req.method === "POST" && pathname === "/api/audio/file") {
      const body = await readJsonBody(req);
      const added = await runCli([
        "add-audio",
        "--file",
        body.filePath,
        "--project",
        body.projectDir,
      ]);
      return sendJson(res, 200, added);
    }

    if (req.method === "POST" && pathname === "/api/lint") {
      const body = await readJsonBody(req);
      const args = ["lint", "--project", body.projectDir];
      if (body.autofix) args.push("--autofix");
      const report = await runCli(args);
      const project = JSON.parse(
        fs.readFileSync(path.join(body.projectDir, "project.json"), "utf8")
      );
      return sendJson(res, 200, { project, report });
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

    if (req.method === "POST" && pathname === "/api/render") {
      const body = await readJsonBody(req);
      const renderId = typeof body.renderId === "string" && body.renderId.trim() ? body.renderId.trim() : null;
      const renderStartedAt = Date.now();
      const customExportDir = expandHomePath(body.exportDir);
      const exportBaseDir = customExportDir || path.join(body.projectDir, "exports");
      fs.mkdirSync(exportBaseDir, { recursive: true });
      const outPath =
        body.outPath || path.join(exportBaseDir, `cut_${Date.now()}.mp4`);
      const pfile = path.join(body.projectDir, "project.json");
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
          if (/fx\.(paperBg|auroraBg)\s*\(/.test(code)) return 0;
        }
        return 1;
      };
      const allValidOverlays = (activeTl?.overlays ?? []).filter((o) => {
        if (!o) return false;
        if (o.kind === "custom_canvas") {
          return typeof o.render_code === "string" && o.render_code.trim().length > 10;
        }
        return true;
      });
      const hasCustomCanvas = allValidOverlays.some((o) => o.kind === "custom_canvas");
      // Whenever custom_canvas layers exist OR the timeline is pure-motion (0 V1 clips),
      // composite ALL overlays through the Canvas2D harness in exact PreviewCanvas Z-order
      // (and pass --skip-overlays to Rust) so custom backdrops NEVER bury built-in titles/subtitles!
      const customOverlays =
        hasCustomCanvas || (v1Clips.length === 0 && allValidOverlays.length > 0)
          ? [...allValidOverlays].sort((a, b) => overlayZRank(a) - overlayZRank(b))
          : [];
      const estimatedTotalDur = Math.max(
        1,
        ...v1Clips.map((c) => (Number(c.timeline_start) || 0) + (Number(c.duration) || 0)),
        ...allValidOverlays.map((o) => (Number(o.timeline_start) || 0) + (Number(o.duration) || 3))
      );
      const hasCustom = customOverlays.length > 0;
      updateRenderJob(renderId, {
        status: "running",
        percent: 3,
        stage: hasCustom ? "Rendering base video & audio mix…" : "Rendering MP4 timeline…",
        detail: `${v1Clips.length} clip${v1Clips.length === 1 ? "" : "s"} · ${estimatedTotalDur.toFixed(1)}s`,
        etaSec: null,
      });

      const baseOut =
        customOverlays.length > 0
          ? outPath.replace(/\.mp4$/i, "_base.mp4")
          : outPath;

      let result;
      try {
      if (v1Clips.length === 0 && customOverlays.length > 0) {
        // Pure-animation / zero-footage documentary mode: synthesize obsidian base canvas + optional audio bed!
        const w = Number(activeTl?.width) || 1920;
        const h = Number(activeTl?.height) || 1080;
        const fps = Number(activeTl?.fps) || 30;
        const totalDur = Math.max(
          1,
          ...customOverlays.map((o) => (Number(o.timeline_start) || 0) + (Number(o.duration) || 3))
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
              ? "alimiter=limit=0.95"
              : "loudnorm=I=-14:TP=-1.5:LRA=11";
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
          await runFfmpegWithProgress(baseArgs, totalDur, ({ curSec, totalSec, frac }) => {
            updateRenderJob(renderId, {
              percent: Math.round(4 + frac * 21),
              stage: "Synthesizing base canvas & audio mix…",
              detail: `${curSec.toFixed(1)}s / ${totalSec.toFixed(1)}s`,
            });
          });
        } finally {
          if (sfxWavToClean) fs.rmSync(sfxWavToClean, { force: true });
        }
        result = { output: outPath, mode: "pure_motion_canvas", duration_sec: totalDur };
      } else {
        const args = [
          "render",
          "--project",
          body.projectDir,
          "--out",
          baseOut,
          "--crf",
          String(body.crf ?? 19),
          ...(hasCustom ? ["--skip-overlays"] : []),
          ...(body.audioMasterLoudnorm === false ? ["--no-loudnorm"] : []),
        ];
        result = await runCli(args);
        updateRenderJob(renderId, {
          percent: hasCustom ? 25 : 96,
          stage: hasCustom ? "Base video ready — preparing graphics…" : "Finalizing MP4…",
          detail: hasCustom
            ? `${customOverlays.length} motion graphic layer${customOverlays.length === 1 ? "" : "s"} queued`
            : `${estimatedTotalDur.toFixed(1)}s rendered`,
        });
      }

      // Composite any AI-authored `custom_canvas` animations (motion graphics, maps, stingers, VFX) with full alpha!
      if (customOverlays.length > 0 && fs.existsSync(baseOut)) {
        const w = Number(activeTl?.width) || 1920;
        const h = Number(activeTl?.height) || 1080;
        const fps = Number(activeTl?.fps) || 30;
        const tmpDir = path.join(body.projectDir, "exports", `.custom_ov_${Date.now()}`);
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
          await runFfmpegWithProgress(ffArgs, finalDur, ({ curSec, totalSec, frac, speed }) => {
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
          });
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
      return sendJson(res, 200, result);
      } catch (renderErr) {
        updateRenderJob(renderId, {
          status: "error",
          stage: "Export failed",
          detail: renderErr instanceof Error ? renderErr.message : String(renderErr),
          etaSec: null,
        });
        throw renderErr;
      }
    }

    if (req.method === "POST" && pathname === "/api/ai/proxy") {
      const body = await readJsonBody(req);
      const targetUrl = String(body.url || "");
      const method = body.method === "GET" ? "GET" : "POST";
      if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
        return sendJson(res, 400, { error: "Invalid target URL" });
      }
      const headers = {};
      if (body.apiKey) {
        headers["Authorization"] = `Bearer ${body.apiKey}`;
      } else {
        headers["Authorization"] = "Bearer local-bridge";
      }
      if (method === "POST") {
        headers["Content-Type"] = "application/json";
      }
      const proxyAbort = new AbortController();
      req.on("close", () => {
        if (!res.writableEnded) proxyAbort.abort();
      });
      const upstream = await fetch(targetUrl, {
        method,
        headers,
        body: method === "POST" ? JSON.stringify(body.payload ?? {}) : undefined,
        signal: proxyAbort.signal,
      });
      const contentType = upstream.headers.get("content-type") || "application/json";
      const extraHeaders = {};
      const openaiModel = upstream.headers.get("openai-model");
      const xModel = upstream.headers.get("x-model");
      if (openaiModel) extraHeaders["openai-model"] = openaiModel;
      if (xModel) extraHeaders["x-model"] = xModel;

      // Pass through Server-Sent Events (SSE) incrementally for live agent streaming
      if (upstream.ok && contentType.toLowerCase().includes("text/event-stream") && upstream.body) {
        res.writeHead(upstream.status, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive",
          "X-Accel-Buffering": "no",
          "Access-Control-Allow-Origin": resolveCorsOrigin(req),
          "Vary": "Origin",
          ...extraHeaders,
        });
        try {
          for await (const chunk of upstream.body) {
            if (res.writableEnded) break;
            res.write(chunk);
          }
        } catch {
          // Client aborted or upstream closed cleanly
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      const text = await upstream.text();
      res.writeHead(upstream.status, {
        "Content-Type": contentType,
        "Access-Control-Allow-Origin": resolveCorsOrigin(req),
        "Vary": "Origin",
        ...extraHeaders,
      });
      res.end(text);
      return;
    }

    if (req.method === "POST" && pathname === "/api/export-fcpxml") {
      const body = await readJsonBody(req);
      const customExportDir = expandHomePath(body.exportDir);
      const exportBaseDir = customExportDir || path.join(body.projectDir, "exports");
      fs.mkdirSync(exportBaseDir, { recursive: true });
      const outPath =
        body.outPath || path.join(exportBaseDir, `cut_${Date.now()}.fcpxml`);
      const result = await runCli([
        "export-fcpxml",
        "--project",
        body.projectDir,
        "--out",
        outPath,
      ]);
      return sendJson(res, 200, result);
    }

    // ── Drag-and-Drop / Attach Document, Image, or Media Upload into Project ──
    if (req.method === "POST" && pathname === "/api/project/upload") {
      const body = await readJsonBody(req);
      const projectDir = body.projectDir;
      const rawName = String(body.filename || `upload_${Date.now()}.txt`);
      const safeName = rawName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff ]/g, "_");
      const mime = String(body.mimeType || "application/octet-stream").toLowerCase();
      const b64 = String(body.base64 || "");
      if (!projectDir || !fs.existsSync(path.join(projectDir, "project.json"))) {
        return sendJson(res, 400, { error: "Active project not found" });
      }
      const uploadDir = path.join(projectDir, "uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      const filePath = path.join(uploadDir, `${Date.now()}_${safeName}`);
      const buf = Buffer.from(b64, "base64");
      fs.writeFileSync(filePath, buf);

      const pfile = path.join(projectDir, "project.json");
      const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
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

      const nextUniqueAssetId = (prefix) => {
        const existing = new Set((project.assets || []).map((a) => a.id));
        let n = (project.assets || []).filter((a) => a.id?.startsWith(prefix)).length + 1;
        while (existing.has(`${prefix}${String(n).padStart(2, "0")}`)) n++;
        return `${prefix}${String(n).padStart(2, "0")}`;
      };

      const probeMedia = async (targetPath) => {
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
        } catch {
          return { width: 0, height: 0, duration: 0, fps: 30, hasAudio: false };
        }
      };

      let asset;
      let textExcerpt = "";

      if (isImage) {
        // Unified single-source-of-truth Rust ingestion (real sharpness, brightness, color, HEIC proxy, scene_group!)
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
          if (ingested?.asset && ingested?.project) {
            return sendJson(res, 200, { asset: ingested.asset, project: ingested.project, textExcerpt: "" }, req);
          }
        } catch {
          // fallback if video-cli is not built yet
        }
        const id = nextUniqueAssetId("p");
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
            } catch {
              // keep original path if neither converter is available
            }
          }
        }
        const meta = await probeMedia(proxyPath);
        const w = meta.width || Number(body.width) || 1920;
        const h = meta.height || Number(body.height) || 1080;
        const sceneNum = (project.assets || []).filter((a) => a.kind === "photo").length + 1;
        asset = {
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
      } else if (isAudio) {
        // Unified Rust ingestion for real duration, BPM, beats, energy curve & speech/music classification!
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
          if (ingested?.asset && ingested?.project) {
            return sendJson(res, 200, { asset: ingested.asset, project: ingested.project, textExcerpt: "" }, req);
          }
        } catch {
          const meta = await probeMedia(filePath);
          const id = nextUniqueAssetId("a");
          asset = {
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
        }
      } else if (isVideo) {
        // Unified Rust ingestion: fast scene-cut keyframes, multi-frame sharpness/exposure/motion & speech/ambient DSP!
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
          if (ingested?.asset && ingested?.project) {
            return sendJson(res, 200, { asset: ingested.asset, project: ingested.project, textExcerpt: "" }, req);
          }
        } catch {
          // fallback if video-cli is not built yet
        }
        const id = nextUniqueAssetId("v");
        const meta = await probeMedia(filePath);
        const w = meta.width || 1920;
        const h = meta.height || 1080;
        const dur = meta.duration || 10.0;
        const thumbDir = path.join(projectDir, "thumbs");
        fs.mkdirSync(thumbDir, { recursive: true });
        const thumbOut = path.join(thumbDir, `${id}_${Date.now()}.jpg`);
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
        } catch {
          // leave empty if ffmpeg frame extraction fails
        }
        const sceneNum = (project.assets || []).filter((a) => a.kind === "video").length + 1;
        asset = {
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
      } else {
        // Document / Data file (.csv, .md, .txt, .json, .pdf, .docx, .srt, .vtt, etc.)
        const id = nextUniqueAssetId("d");
        const decoded = await extractDocumentText(filePath, ext, buf);
        if (["pdf", "docx", "doc", "rtf", "odt"].includes(ext)) {
          fs.writeFileSync(path.join(uploadDir, `${id}_extracted.txt`), decoded, "utf8");
        }
        const totalLines = decoded.split("\n").length;
        textExcerpt = decoded.slice(0, 6000);
        const srtCues = ext === "srt" || ext === "vtt" ? parseSrtVttCues(decoded) : [];
        const caption =
          ext === "csv"
            ? `CSV dataset (${Math.max(0, totalLines - 1)} rows, ${(buf.length / 1024).toFixed(1)} KB)`
            : srtCues.length > 0
            ? `${ext.toUpperCase()} subtitles (${srtCues.length} cues)`
            : `${(ext || "DOC").toUpperCase()} document (${totalLines} lines, ${(buf.length / 1024).toFixed(1)} KB)`;
        asset = {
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
      }

      project.assets.push(asset);
      fs.writeFileSync(pfile, safeJsonStringify(project, 2));
      return sendJson(res, 200, { ok: true, asset, project, textExcerpt });
    }

    // ── MCP & External Connectors (Google OAuth 2.0 + PKCE, Drive, Gmail, Custom MCP) ──
    if (req.method === "GET" && pathname === "/api/connectors") {
      const appCfg = loadGoogleOAuthApp();
      return sendJson(res, 200, {
        connectors: loadConnectorConfigs(),
        googleOAuth: {
          configured: Boolean(appCfg.clientId),
          clientIdPreview: appCfg.clientId ? `${appCfg.clientId.slice(0, 14)}…` : "",
          redirectUri: appCfg.redirectUri,
        },
      });
    }

    if (req.method === "POST" && pathname === "/api/oauth/google/config") {
      const body = await readJsonBody(req);
      const saved = saveGoogleOAuthApp({
        clientId: body.clientId,
        clientSecret: body.clientSecret,
      });
      return sendJson(res, 200, {
        ok: true,
        configured: Boolean(saved.clientId),
        redirectUri: saved.redirectUri,
      });
    }

    if (req.method === "POST" && pathname === "/api/oauth/google/start") {
      const body = await readJsonBody(req);
      const kind = body.kind === "gmail" ? "gmail" : "gdrive";
      const session = createGoogleAuthSession(kind);
      return sendJson(res, 200, session);
    }

    if (req.method === "GET" && pathname === "/api/oauth/google/callback") {
      const code = url.searchParams.get("code") || "";
      const state = url.searchParams.get("state") || "";
      const errParam = url.searchParams.get("error") || "";
      try {
        const done = await completeGoogleAuthCallback({ code, state, error: errParam });
        const list = loadConnectorConfigs();
        const updated = list.map((c) =>
          c.kind === done.connectorKind
            ? {
                ...c,
                enabled: true,
                status: "connected",
                authToken: done.accessToken,
                refreshToken: done.refreshToken || c.refreshToken || "",
                expiresAt: done.expiresAt,
                accountEmail: done.profile.email || c.accountEmail || "",
                accountName: done.profile.name || c.accountName || "",
                accountPicture: done.profile.picture || c.accountPicture || "",
              }
            : c
        );
        saveConnectorConfigs(updated);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          renderOAuthCallbackHtml({
            ok: true,
            connectorKind: done.connectorKind,
            email: done.profile.email,
          })
        );
        return;
      } catch (oauthErr) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          renderOAuthCallbackHtml({
            ok: false,
            connectorKind: "gdrive",
            error: oauthErr instanceof Error ? oauthErr.message : String(oauthErr),
          })
        );
        return;
      }
    }

    if (req.method === "POST" && pathname === "/api/oauth/google/disconnect") {
      const body = await readJsonBody(req);
      const kind = body.kind === "gmail" ? "gmail" : "gdrive";
      const updated = loadConnectorConfigs().map((c) =>
        c.kind === kind
          ? {
              ...c,
              enabled: false,
              status: "disconnected",
              authToken: "",
              refreshToken: "",
              expiresAt: 0,
              accountEmail: "",
              accountName: "",
              accountPicture: "",
            }
          : c
      );
      saveConnectorConfigs(updated);
      return sendJson(res, 200, { ok: true, connectors: updated });
    }

    if (req.method === "POST" && pathname === "/api/connectors/save") {
      const body = await readJsonBody(req);
      const saved = saveConnectorConfigs(Array.isArray(body.connectors) ? body.connectors : []);
      return sendJson(res, 200, { ok: true, connectors: saved });
    }

    if (req.method === "POST" && pathname === "/api/mcp/test") {
      const body = await readJsonBody(req);
      const result = await testMcpServer(String(body.mcpUrl || ""), String(body.authToken || ""));
      return sendJson(res, 200, result);
    }

    if (req.method === "POST" && pathname === "/api/mcp/call") {
      const body = await readJsonBody(req);
      const called = await callMcpTool(
        String(body.mcpUrl || ""),
        String(body.toolName || ""),
        body.args || {},
        String(body.authToken || "")
      );
      return sendJson(res, 200, called);
    }

    if (
      req.method === "POST" &&
      (pathname === "/api/connectors/gdrive/import" || pathname === "/api/connectors/gmail/import")
    ) {
      const body = await readJsonBody(req);
      const isGmail = pathname.includes("/gmail/");
      const query = String(body.query || "");
      const mcpUrl = String(body.mcpUrl || "").trim();
      let authToken = String(body.authToken || "").trim();
      const projectDir = String(body.projectDir || "");

      // Auto-resolve & auto-refresh stored Google OAuth token if caller didn't pass an explicit token
      const savedConns = loadConnectorConfigs();
      const savedConn = savedConns.find((c) => c.kind === (isGmail ? "gmail" : "gdrive"));
      if (!authToken && savedConn?.authToken) {
        authToken = savedConn.authToken;
        if (
          savedConn.refreshToken &&
          savedConn.expiresAt &&
          Date.now() > Number(savedConn.expiresAt) - 60_000
        ) {
          const refreshed = await refreshGoogleAccessToken(savedConn.refreshToken);
          authToken = refreshed.accessToken;
          saveConnectorConfigs(
            savedConns.map((c) =>
              c.id === savedConn.id
                ? { ...c, authToken: refreshed.accessToken, expiresAt: refreshed.expiresAt }
                : c
            )
          );
        }
      }

      let imported;
      if (mcpUrl) {
        const listed = await testMcpServer(mcpUrl, authToken);
        const preferred = listed.tools.find((t) =>
          isGmail
            ? /search|list|message|email|gmail/i.test(t.name)
            : /search|list|read|drive|file/i.test(t.name)
        );
        if (!preferred) {
          throw new Error(`No matching search/read tool found on MCP server (${listed.tools.length} tools).`);
        }
        const callRes = await callMcpTool(mcpUrl, preferred.name, { query, q: query }, authToken);
        imported = {
          filename: `${isGmail ? "gmail" : "gdrive"}_mcp_${Date.now()}.md`,
          content: callRes.text,
          matchCount: 1,
        };
      } else if (isGmail) {
        imported = await queryGmailDirect(query, authToken);
      } else {
        imported = await queryGoogleDriveDirect(query, authToken);
      }

      if (projectDir && fs.existsSync(path.join(projectDir, "project.json"))) {
        const uploadDir = path.join(projectDir, "uploads");
        fs.mkdirSync(uploadDir, { recursive: true });
        const filePath = path.join(uploadDir, imported.filename);
        fs.writeFileSync(filePath, imported.content, "utf8");
        const pfile = path.join(projectDir, "project.json");
        const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
        const count = project.assets.filter((a) => a.kind === "data").length + 1;
        const asset = {
          id: `d${String(count).padStart(2, "0")}`,
          path: filePath,
          filename: imported.filename,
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
          data_preview: imported.content.slice(0, 6000),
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
            visual_caption: `${isGmail ? "Gmail" : "Google Drive"} import (${imported.matchCount} matches, ${(imported.content.length / 1024).toFixed(1)} KB)`,
            tags: ["data", isGmail ? "gmail" : "gdrive", "connector"],
          },
        };
        project.assets.push(asset);
        fs.writeFileSync(pfile, safeJsonStringify(project, 2));
        return sendJson(res, 200, { ok: true, asset, project, content: imported.content });
      }
      return sendJson(res, 200, { ok: true, ...imported });
    }

    if (req.method === "GET" && pathname === "/api/map/snapshot") {
      const lat = Number(url.searchParams.get("lat") || 43.653);
      const lon = Number(url.searchParams.get("lon") || -79.383);
      const zoom = Number(url.searchParams.get("zoom") || 11);
      const style = url.searchParams.get("style") || "voyager";
      const pngPath = await getMapSnapshotPng({ lat, lon, zoom, style });
      const data = fs.readFileSync(pngPath);
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": String(data.byteLength),
        "Cache-Control": "public, max-age=86400",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(data);
      return;
    }

    if (req.method === "POST" && pathname === "/api/audio/tts") {
      const body = await readJsonBody(req);
      const projectDir = String(body.projectDir || "");
      const pfile = path.join(projectDir, "project.json");
      if (!projectDir || !fs.existsSync(pfile)) {
        return sendJson(res, 400, { error: "Missing or invalid projectDir" });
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
      const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const audioCount = (proj.assets || []).filter((a) => a.kind === "audio").length + 1;
      const assetId = `a_vo_${String(audioCount).padStart(2, "0")}_${Date.now().toString(36).slice(-4)}`;
      const asset = {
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
      proj.assets = [...(proj.assets || []), asset];
      fs.writeFileSync(pfile, safeJsonStringify(proj, 2));
      return sendJson(res, 200, {
        ok: true,
        asset,
        project: proj,
        total_duration_sec: tts.totalDurationSec,
        cues: tts.cues,
      });
    }

    if (req.method === "POST" && pathname === "/api/audio/transcribe") {
      const body = await readJsonBody(req);
      const projectDir = String(body.projectDir || "");
      const assetId = String(body.assetId || "");
      const pfile = path.join(projectDir, "project.json");
      if (!projectDir || !fs.existsSync(pfile)) {
        return sendJson(res, 400, { error: "Project not found" });
      }
      const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const asset = (proj.assets || []).find((a) => a.id === assetId);
      if (!asset) {
        return sendJson(res, 404, { error: `Asset ${assetId} not found` });
      }
      const mediaPath =
        asset.path && fs.existsSync(asset.path)
          ? asset.path
          : asset.proxy_path && fs.existsSync(asset.proxy_path)
          ? asset.proxy_path
          : null;
      if (!mediaPath) {
        return sendJson(res, 404, { error: "Asset audio source not found on disk" });
      }
      const resT = await transcribeMediaAsset({
        mediaPath,
        durationSec: asset.duration_sec || 5,
        existingSpeechSegments: asset.signals?.speech_segments || [],
        scriptText: body.scriptText,
        openaiBaseUrl: body.openaiBaseUrl,
        openaiApiKey: body.openaiApiKey,
      });
      if (resT.text && resT.words.length > 0) {
        asset.signals = {
          ...(asset.signals || {}),
          speech_segments: resT.speechSegments,
          transcript: resT.text,
          transcript_words: resT.words,
        };
        fs.writeFileSync(pfile, safeJsonStringify(proj, 2));
      } else if (resT.speechSegments?.length > 0) {
        asset.signals = {
          ...(asset.signals || {}),
          speech_segments: resT.speechSegments,
        };
        fs.writeFileSync(pfile, safeJsonStringify(proj, 2));
      }
      return sendJson(res, 200, {
        ...resT,
        asset,
        project: proj,
      });
    }

    if (req.method === "POST" && pathname === "/api/resources/search") {
      const body = await readJsonBody(req);
      const resSearch = await searchOnlineResources({
        kind: body.kind || "video",
        query: body.query || "",
        orientation: body.orientation || "landscape",
        limit: body.limit || 6,
        pexelsKey: body.pexelsKey || "",
        pixabayKey: body.pixabayKey || "",
      });
      return sendJson(res, 200, { ok: true, ...resSearch }, req);
    }

    if (req.method === "POST" && pathname === "/api/project/read-data-asset") {
      const body = await readJsonBody(req);
      const projectDir = String(body.projectDir || "");
      const assetId = String(body.assetId || "").trim();
      const startLine = Math.max(1, Math.round(Number(body.startLine) || 1));
      const limit = Math.max(1, Math.min(300, Math.round(Number(body.limit) || 120)));
      const query = typeof body.query === "string" && body.query.trim() ? body.query.trim().toLowerCase() : "";
      const pfile = path.join(projectDir, "project.json");
      if (!projectDir || !assetId || !fs.existsSync(pfile)) {
        return sendJson(res, 400, { error: "Missing projectDir or assetId" }, req);
      }
      const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const asset = (proj.assets || []).find((a) => a.id === assetId);
      if (!asset) return sendJson(res, 404, { error: `Asset ${assetId} not found` }, req);

      const extractedPath = path.join(projectDir, "uploads", `${asset.id}_extracted.txt`);
      let fullText = "";
      if (fs.existsSync(extractedPath)) {
        fullText = fs.readFileSync(extractedPath, "utf8");
      } else if (asset.path && fs.existsSync(asset.path)) {
        const ext = path.extname(asset.path).replace(/^\./, "").toLowerCase();
        const buf = fs.readFileSync(asset.path);
        fullText = ["pdf", "docx", "doc", "rtf", "odt"].includes(ext)
          ? await extractDocumentText(asset.path, ext, buf)
          : buf.toString("utf8");
      } else {
        fullText = String(asset.data_preview || "");
      }

      const allLines = fullText.split(/\r?\n/);
      const filtered = query
        ? allLines
            .map((line, i) => ({ line, num: i + 1 }))
            .filter((x) => x.line.toLowerCase().includes(query))
        : allLines.map((line, i) => ({ line, num: i + 1 }));
      const slice = filtered.slice(startLine - 1, startLine - 1 + limit);
      const wantSubs = Boolean(body.parseSubtitles) || /\.(srt|vtt)$/i.test(asset.filename || "");
      const cues = wantSubs ? parseSrtVttCues(fullText).slice(0, 240) : undefined;
      return sendJson(
        res,
        200,
        {
          ok: true,
          filename: asset.filename,
          totalLines: allLines.length,
          matchedLines: query ? filtered.length : undefined,
          startLine,
          endLine: startLine + Math.max(0, slice.length - 1),
          content: slice.map((x) => (query ? `${x.num}: ${x.line}` : x.line)).join("\n").slice(0, 16000),
          cues,
        },
        req
      );
    }

    if (req.method === "POST" && pathname === "/api/local/browse-folder") {
      const body = await readJsonBody(req);
      let rawDir = String(body.dirPath || "").trim();
      if (!rawDir) return sendJson(res, 400, { error: "Missing dirPath" }, req);
      if (rawDir.startsWith("~")) rawDir = path.join(os.homedir(), rawDir.slice(1));
      const resolved = path.resolve(rawDir);
      if (isBlockedSensitivePath(resolved)) {
        return sendJson(res, 403, { error: "Access to sensitive system/credential directory is blocked." }, req);
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        return sendJson(res, 404, { error: `Folder not found: ${resolved}` }, req);
      }
      const entries = fs.readdirSync(resolved, { withFileTypes: true });
      const files = [];
      for (const ent of entries) {
        if (ent.name.startsWith(".") || !ent.isFile()) continue;
        const kind = classifyLocalFileKind(path.extname(ent.name));
        if (!kind) continue;
        const full = path.join(resolved, ent.name);
        try {
          const st = fs.statSync(full);
          files.push({
            name: ent.name,
            path: full,
            kind,
            sizeBytes: st.size,
            mtimeIso: st.mtime.toISOString(),
          });
        } catch {
          // ignore unreadable entry
        }
      }
      files.sort((a, b) => a.name.localeCompare(b.name));
      return sendJson(
        res,
        200,
        {
          ok: true,
          dirPath: resolved,
          files: files.slice(0, 120),
          truncated: files.length > 120,
        },
        req
      );
    }

    if (req.method === "POST" && pathname === "/api/project/import-local-media") {
      const body = await readJsonBody(req);
      const projectDir = String(body.projectDir || "");
      const rawPaths = Array.isArray(body.paths) ? body.paths.map(String).slice(0, 20) : [];
      const pfile = path.join(projectDir, "project.json");
      if (!projectDir || !fs.existsSync(pfile) || rawPaths.length === 0) {
        return sendJson(res, 400, { error: "Missing projectDir or paths" }, req);
      }
      const uploadDir = path.join(projectDir, "uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      const addedAssets = [];
      let latestProj = JSON.parse(fs.readFileSync(pfile, "utf8"));

      for (const rawP of rawPaths) {
        const expanded = rawP.startsWith("~") ? path.join(os.homedir(), rawP.slice(1)) : rawP;
        const resolved = path.resolve(expanded);
        if (isBlockedSensitivePath(resolved) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          continue;
        }
        const origName = path.basename(resolved);
        const ext = path.extname(origName).replace(/^\./, "").toLowerCase();
        const kind = classifyLocalFileKind(ext);
        if (!kind) continue;
        const safeName = origName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const dest = path.join(uploadDir, `${Date.now()}_${safeName}`);
        fs.copyFileSync(resolved, dest);

        if (kind === "data") {
          const buf = fs.readFileSync(dest);
          const decoded = await extractDocumentText(dest, ext, buf);
          const takenIds = new Set((latestProj.assets || []).map((a) => a.id));
          let n = 1;
          let id = `d01`;
          while (takenIds.has(id)) {
            n += 1;
            id = `d${String(n).padStart(2, "0")}`;
          }
          if (["pdf", "docx", "doc", "rtf", "odt"].includes(ext)) {
            fs.writeFileSync(path.join(uploadDir, `${id}_extracted.txt`), decoded, "utf8");
          }
          const dataAsset = {
            id,
            path: dest,
            filename: origName,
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
            data_preview: decoded.slice(0, 6000),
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
              visual_caption: `${ext.toUpperCase()} document (${decoded.split("\n").length} lines)`,
              tags: ["data", ext],
            },
          };
          latestProj.assets.push(dataAsset);
          fs.writeFileSync(pfile, JSON.stringify(latestProj, null, 2));
          addedAssets.push(dataAsset);
        } else {
          const ingested = await runCli([
            "ingest-media",
            "--file",
            dest,
            "--project",
            projectDir,
            "--filename",
            origName,
            "--kind",
            kind,
          ]);
          if (ingested?.asset && ingested?.project) {
            addedAssets.push(ingested.asset);
            latestProj = ingested.project;
          }
        }
      }
      return sendJson(res, 200, { ok: true, assets: addedAssets, project: latestProj }, req);
    }

    if (req.method === "POST" && pathname === "/api/media/contact-sheet") {
      const body = await readJsonBody(req);
      const projectDir = String(body.projectDir || "");
      const assetId = String(body.assetId || "");
      const startSec = Number(body.startSec) || 0;
      const endSec = Number(body.endSec) || 0;
      const count = Math.max(1, Math.min(9, Number(body.count) || 6));
      const pfile = path.join(projectDir, "project.json");
      const safeAssetId = assetId.replace(/[^a-zA-Z0-9_-]/g, "");
      if (!projectDir || !safeAssetId || !fs.existsSync(pfile)) {
        return sendJson(res, 400, { error: "Missing projectDir or valid assetId" }, req);
      }
      const outDir = path.join(projectDir, "thumbs", "contact_sheets");
      fs.mkdirSync(outDir, { recursive: true });
      const outPath = path.join(
        outDir,
        `${safeAssetId}_${Math.round(startSec * 10)}_${Math.round(endSec * 10)}_${count}.jpg`
      );
      const csRes = await runCli([
        "contact-sheet",
        "--project",
        projectDir,
        "--asset-id",
        assetId,
        "--out",
        outPath,
        "--start",
        String(startSec),
        "--end",
        String(endSec),
        "--count",
        String(count),
      ]);
      const base64 = fs.existsSync(outPath) ? fs.readFileSync(outPath).toString("base64") : "";
      return sendJson(
        res,
        200,
        {
          ok: Boolean(base64),
          base64,
          timestamps: Array.isArray(csRes?.timestamps) ? csRes.timestamps : [],
          width: csRes?.width || 1280,
          height: csRes?.height || 720,
        },
        req
      );
    }

    if (req.method === "POST" && pathname === "/api/resources/import") {
      const body = await readJsonBody(req);
      const imported = await importOnlineResource({
        projectDir: String(body.projectDir || ""),
        url: String(body.url || ""),
        kind: String(body.kind || "auto"),
        title: String(body.title || ""),
        source: String(body.source || "online"),
        creator: String(body.creator || ""),
        license: String(body.license || ""),
        pageUrl: String(body.pageUrl || ""),
        startSec: body.startSec,
        endSec: body.endSec,
        runCli,
      });
      return sendJson(res, 200, imported, req);
    }

    if (req.method === "POST" && pathname === "/api/project/remove-asset") {
      const body = await readJsonBody(req);
      const projectDir = String(body.projectDir || "");
      const assetId = String(body.assetId || "");
      const pfile = path.join(projectDir, "project.json");
      if (!projectDir || !assetId || !fs.existsSync(pfile)) {
        return sendJson(res, 400, { error: "Missing projectDir or assetId" }, req);
      }
      const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const target = (proj.assets || []).find((a) => a.id === assetId);
      if (target) {
        const cleanFile = (p) => {
          if (p && typeof p === "string" && p.startsWith(projectDir) && fs.existsSync(p)) {
            fs.rmSync(p, { force: true });
          }
        };
        cleanFile(target.path);
        cleanFile(target.proxy_path);
        cleanFile(target.thumb_path);
        for (const kf of target.keyframes || []) cleanFile(kf?.thumb_path);
        proj.assets = (proj.assets || []).filter((a) => a.id !== assetId);
        fs.writeFileSync(pfile, safeJsonStringify(proj, 2));
      }
      return sendJson(res, 200, { ok: true, project: proj }, req);
    }

    if (req.method === "POST" && pathname === "/api/reference/analyze") {
      const body = await readJsonBody(req);
      const rawUrl = String(body.url || "").trim();
      if (!/^https?:\/\/\S+/i.test(rawUrl)) {
        return sendJson(res, 400, { error: "Invalid reference video URL" });
      }
      try {
        const { stdout } = await execFileAsync(
          "yt-dlp",
          ["--dump-json", "--no-download", "--no-playlist", rawUrl],
          { timeout: 18000, maxBuffer: 10 * 1024 * 1024 }
        );
        const info = JSON.parse(stdout);
        let thumbnailDataUrl = null;
        if (typeof info.thumbnail === "string" && /^https?:\/\//i.test(info.thumbnail)) {
          try {
            const tRes = await fetch(info.thumbnail, {
              headers: { Referer: "https://www.bilibili.com/" },
            });
            if (tRes.ok) {
              const ab = await tRes.arrayBuffer();
              if (ab.byteLength > 0 && ab.byteLength <= 3 * 1024 * 1024) {
                const mime = tRes.headers.get("content-type") || "image/jpeg";
                thumbnailDataUrl = `data:${mime};base64,${Buffer.from(ab).toString("base64")}`;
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

    if (req.method === "GET" && pathname === "/api/settings") {
      const projectDir = url.searchParams.get("projectDir") || "";
      return sendJson(res, 200, {
        user: loadUserSettingsRaw(),
        project: projectDir ? loadProjectSettingsRaw(projectDir) : null,
        settingsPath: USER_SETTINGS_FILE,
        projectSettingsPath: projectDir ? projectSettingsPath(projectDir) : "",
      });
    }

    if (req.method === "POST" && pathname === "/api/settings") {
      const body = await readJsonBody(req);
      if (body.user !== undefined) {
        saveUserSettingsRaw(body.user);
      }
      if (body.projectDir && body.project !== undefined) {
        saveProjectSettingsRaw(String(body.projectDir), body.project);
      }
      return sendJson(res, 200, {
        ok: true,
        user: loadUserSettingsRaw(),
        project: body.projectDir ? loadProjectSettingsRaw(String(body.projectDir)) : null,
        settingsPath: USER_SETTINGS_FILE,
        projectSettingsPath: body.projectDir ? projectSettingsPath(String(body.projectDir)) : "",
      });
    }

    if (req.method === "GET" && pathname === "/api/cache/stats") {
      const projectDir = url.searchParams.get("projectDir") || "";
      return sendJson(res, 200, getRenderCacheStats(REPO_ROOT, projectDir));
    }

    if (req.method === "POST" && pathname === "/api/cache/clear") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, clearRenderCache(REPO_ROOT, String(body.projectDir || "")));
    }

    if (req.method === "POST" && pathname === "/api/audio/tts-probe") {
      const body = await readJsonBody(req);
      const probed = await probeTtsProvider({
        provider: body.provider,
        baseUrl: body.baseUrl,
        apiKey: body.apiKey,
      });
      return sendJson(res, 200, probed);
    }

    if (req.method === "POST" && pathname === "/api/audio/tts-preview") {
      const body = await readJsonBody(req);
      const preview = await synthesizeVoicePreviewBase64({
        text: body.text,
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
      return sendJson(res, 200, preview);
    }

    sendJson(res, 404, { error: `Unknown route ${pathname}` });
  } catch (err) {
    console.error("[devServer error]", err);
    const status = typeof err?.statusCode === "number" ? err.statusCode : 500;
    sendJson(res, status, { error: err instanceof Error ? err.message : String(err) }, req);
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[OpenVideo API] listening on http://127.0.0.1:${PORT}`);
});
