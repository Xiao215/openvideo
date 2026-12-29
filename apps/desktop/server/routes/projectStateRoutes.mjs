import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../jsonAtomic.mjs";
import { withProjectLock } from "../projectLock.mjs";

export const MAX_REVIEW_FRAMES_PER_REQUEST = 12;
export const MAX_REVIEW_FRAME_BYTES = 2 * 1024 * 1024;

function collectReferencedReviewFrames(messages, resolveRealPathSafe) {
  const referenced = new Set();
  const addRef = (rawUrl) => {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return;
    if (/^(?:data:|https?:)/i.test(rawUrl.trim())) return;
    referenced.add(path.resolve(rawUrl));
    if (typeof resolveRealPathSafe === "function") {
      referenced.add(resolveRealPathSafe(rawUrl));
    }
  };
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== "object") continue;
    if (Array.isArray(m.visual_review?.sampled_frames)) {
      for (const f of m.visual_review.sampled_frames) addRef(f?.data_url);
    }
    if (Array.isArray(m.review_history)) {
      for (const rep of m.review_history) {
        if (Array.isArray(rep?.sampled_frames)) {
          for (const f of rep.sampled_frames) addRef(f?.data_url);
        }
      }
    }
  }
  return referenced;
}

export function pruneOrphanedReviewFrames(projectDir, messages, resolveRealPathSafe) {
  const reviewDir = path.join(projectDir, "review_frames");
  if (!fs.existsSync(reviewDir)) return 0;
  const referenced = collectReferencedReviewFrames(messages, resolveRealPathSafe);
  let removed = 0;
  try {
    const entries = fs.readdirSync(reviewDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const fullPath = path.join(reviewDir, ent.name);
      const realFull =
        typeof resolveRealPathSafe === "function" ? resolveRealPathSafe(fullPath) : path.resolve(fullPath);
      if (!referenced.has(path.resolve(fullPath)) && !referenced.has(realFull)) {
        try {
          fs.rmSync(fullPath, { force: true });
          removed += 1;
        } catch {
          // ignore single-file removal error
        }
      }
    }
  } catch {
    // ignore readdir failure
  }
  return removed;
}

/**
 * Modular route handlers for project lifecycle and per-project persisted state:
 *  - POST /api/project/load
 *  - POST /api/project/create-blank
 *  - POST /api/project/save
 *  - GET  /api/project/state
 *  - POST /api/project/state
 */
export async function handleProjectStateRoutes(req, res, url, pathname, deps) {
  const {
    readJsonBody,
    sendJson,
    safeJsonStringify,
    REPO_ROOT,
    isAllowedProjectDir,
    resolveRealPathSafe,
  } = deps;

  if (req.method === "POST" && pathname === "/api/project/load") {
    const body = await readJsonBody(req);
    if (!isAllowedProjectDir(body.projectDir, true)) {
      sendJson(res, 403, { error: "Invalid or forbidden project directory" }, req);
      return true;
    }
    const pfile = path.join(resolveRealPathSafe(body.projectDir), "project.json");
    if (!fs.existsSync(pfile)) {
      sendJson(res, 404, { error: "project.json not found" }, req);
      return true;
    }
    const project = JSON.parse(fs.readFileSync(pfile, "utf8"));
    sendJson(res, 200, project, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/create-blank") {
    const body = await readJsonBody(req);
    const rawName = String(body.name || "Untitled Cut").trim() || "Untitled Cut";
    const slug =
      rawName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "") || "untitled";
    const uniq = `${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const projectDir = path.join(REPO_ROOT, "eval", "output", `${slug}_${uniq}.vproj`);
    fs.mkdirSync(path.join(projectDir, "uploads"), { recursive: true });
    fs.mkdirSync(path.join(projectDir, "exports"), { recursive: true });
    const project = {
      version: 1,
      id: `proj_${uniq}`,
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
    writeJsonAtomic(path.join(projectDir, "project.json"), project);
    sendJson(res, 200, project, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/save") {
    const body = await readJsonBody(req);
    const proj = body.project;
    if (!proj?.project_dir) {
      sendJson(res, 400, { error: "Missing project.project_dir" }, req);
      return true;
    }
    if (!isAllowedProjectDir(proj.project_dir)) {
      sendJson(res, 403, { error: "Forbidden project save path" }, req);
      return true;
    }
    const safeDir = resolveRealPathSafe(proj.project_dir);
    await withProjectLock(safeDir, async () => {
      writeJsonAtomic(path.join(safeDir, "project.json"), proj);
    });
    sendJson(res, 200, { ok: true }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/poster") {
    const body = await readJsonBody(req);
    const rawDir = String(body.projectDir || "").trim();
    const dataUrl = String(body.dataUrl || "").trim();
    if (!rawDir || !dataUrl) {
      sendJson(res, 400, { error: "Missing projectDir or dataUrl" }, req);
      return true;
    }
    if (!isAllowedProjectDir(rawDir, true)) {
      sendJson(res, 403, { error: "Forbidden project path" }, req);
      return true;
    }
    const match = /^data:image\/(?:jpeg|jpg|png);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      sendJson(res, 400, { error: "Invalid poster image data URL" }, req);
      return true;
    }
    const MAX_POSTER_BYTES = 600 * 1024;
    const maxBase64Chars = Math.ceil((MAX_POSTER_BYTES * 4) / 3) + 8;
    if (match[1].length > maxBase64Chars) {
      sendJson(res, 413, { error: "Poster image exceeds maximum size (600 KB)" }, req);
      return true;
    }
    const buf = Buffer.from(match[1], "base64");
    if (!buf.length || buf.length > MAX_POSTER_BYTES) {
      sendJson(res, 413, { error: "Poster image exceeds maximum size (600 KB)" }, req);
      return true;
    }
    const safeDir = resolveRealPathSafe(rawDir);
    const thumbsDir = path.join(safeDir, "thumbs");
    const posterPath = path.join(thumbsDir, "poster.jpg");
    const writeErr = await withProjectLock(safeDir, async () => {
      try {
        const tStat = fs.lstatSync(thumbsDir);
        if (tStat.isSymbolicLink() || !tStat.isDirectory()) {
          return { status: 403, error: "Invalid thumbs directory" };
        }
      } catch (err) {
        if (err?.code !== "ENOENT") {
          return { status: 403, error: "Invalid thumbs directory" };
        }
      }
      fs.mkdirSync(thumbsDir, { recursive: true });
      const realSafeDir = resolveRealPathSafe(safeDir);
      const realThumbsDir = resolveRealPathSafe(thumbsDir);
      const relThumbs = path.relative(realSafeDir, realThumbsDir);
      if (!relThumbs || relThumbs.startsWith("..") || path.isAbsolute(relThumbs)) {
        return { status: 403, error: "Invalid thumbs directory" };
      }
      try {
        const pStat = fs.lstatSync(posterPath);
        if (pStat.isSymbolicLink() || pStat.isDirectory() || !pStat.isFile()) {
          return { status: 403, error: "Invalid poster path" };
        }
      } catch (err) {
        if (err?.code !== "ENOENT") {
          return { status: 403, error: "Invalid poster path" };
        }
      }
      const tmpPath = path.join(
        thumbsDir,
        `.poster.jpg.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`
      );
      try {
        fs.writeFileSync(tmpPath, buf, { flag: "wx", mode: 0o600 });
        fs.renameSync(tmpPath, posterPath);
      } catch (err) {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
      return null;
    });
    if (writeErr) {
      sendJson(res, writeErr.status, { error: writeErr.error }, req);
      return true;
    }
    sendJson(res, 200, { ok: true, thumbPath: posterPath }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/discard-if-empty") {
    const body = await readJsonBody(req);
    const rawDir = String(body.projectDir || "").trim();
    if (!rawDir) {
      sendJson(res, 400, { error: "Missing projectDir" }, req);
      return true;
    }
    if (!isAllowedProjectDir(rawDir, true)) {
      sendJson(res, 403, { error: "Forbidden project path" }, req);
      return true;
    }
    const normalizedRawDir = path.resolve(rawDir);
    try {
      const dirStat = fs.lstatSync(normalizedRawDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        sendJson(res, 403, { error: "Only managed .vproj projects can be discarded" }, req);
        return true;
      }
    } catch {
      sendJson(res, 403, { error: "Only managed .vproj projects can be discarded" }, req);
      return true;
    }
    const safeDir = resolveRealPathSafe(normalizedRawDir);
    const managedRoot = resolveRealPathSafe(path.join(REPO_ROOT, "eval", "output"));
    if (
      path.dirname(safeDir) !== managedRoot ||
      !path.basename(safeDir).endsWith(".vproj")
    ) {
      sendJson(res, 403, { error: "Only managed .vproj projects can be discarded" }, req);
      return true;
    }
    const pfile = path.join(safeDir, "project.json");
    try {
      const pjStat = fs.lstatSync(pfile);
      if (pjStat.isSymbolicLink() || !pjStat.isFile()) {
        sendJson(res, 403, { error: "Only managed .vproj projects can be discarded" }, req);
        return true;
      }
    } catch {
      sendJson(res, 403, { error: "Only managed .vproj projects can be discarded" }, req);
      return true;
    }
    const discarded = await withProjectLock(safeDir, async () => {
      try {
        const pjStat = fs.lstatSync(pfile);
        if (pjStat.isSymbolicLink() || !pjStat.isFile()) return false;
        const parsed = JSON.parse(fs.readFileSync(pfile, "utf8"));
        if (
          !parsed ||
          typeof parsed !== "object" ||
          typeof parsed.version !== "number" ||
          !parsed.branches ||
          typeof parsed.branches !== "object" ||
          Array.isArray(parsed.branches)
        ) {
          return false;
        }
        const name = String(parsed.name || "").trim();
        if (name && name !== "Untitled Cut") return false;
        if (Array.isArray(parsed.assets) && parsed.assets.length > 0) return false;
        if (parsed.story_plan) return false;
        if (parsed.pending_diff && Array.isArray(parsed.pending_diff.hunks) && parsed.pending_diff.hunks.length > 0) {
          return false;
        }
        const branches = Object.values(parsed.branches);
        for (const tl of branches) {
          if (!tl || typeof tl !== "object") continue;
          if (Array.isArray(tl.video_clips) && tl.video_clips.length > 0) return false;
          if (Array.isArray(tl.audio_clips) && tl.audio_clips.length > 0) return false;
          if (Array.isArray(tl.overlays) && tl.overlays.length > 0) return false;
          if (Array.isArray(tl.markers) && tl.markers.length > 0) return false;
        }
        const chatPath = path.join(safeDir, "chat_history.json");
        if (fs.existsSync(chatPath)) {
          try {
            const chat = JSON.parse(fs.readFileSync(chatPath, "utf8"));
            if (Array.isArray(chat) && chat.length > 0) return false;
          } catch {
            // unreadable chat file — treat as empty
          }
        }
        const memPath = path.join(safeDir, "OPENVIDEO.md");
        if (fs.existsSync(memPath)) {
          try {
            if (fs.readFileSync(memPath, "utf8").trim().length > 0) return false;
          } catch {
            // ignore
          }
        }
        fs.rmSync(safeDir, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    });
    sendJson(res, 200, { ok: true, discarded }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/rename") {
    const body = await readJsonBody(req);
    const rawDir = String(body.projectDir || "").trim();
    const nextName = String(body.name || "").trim();
    if (!rawDir || !nextName) {
      sendJson(res, 400, { error: "Missing projectDir or name" }, req);
      return true;
    }
    if (!isAllowedProjectDir(rawDir, true)) {
      sendJson(res, 403, { error: "Forbidden project path" }, req);
      return true;
    }
    const safeDir = resolveRealPathSafe(rawDir);
    const pfile = path.join(safeDir, "project.json");
    const parsed = await withProjectLock(safeDir, async () => {
      if (!fs.existsSync(pfile)) return null;
      const cur = JSON.parse(fs.readFileSync(pfile, "utf8"));
      cur.name = nextName;
      writeJsonAtomic(pfile, cur);
      return cur;
    });
    if (!parsed) {
      sendJson(res, 404, { error: "project.json not found" }, req);
      return true;
    }
    sendJson(res, 200, { ok: true, project: parsed }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/duplicate") {
    const body = await readJsonBody(req);
    const rawDir = String(body.projectDir || "").trim();
    if (!rawDir || !isAllowedProjectDir(rawDir, true)) {
      sendJson(res, 403, { error: "Forbidden project path" }, req);
      return true;
    }
    const srcDir = resolveRealPathSafe(rawDir);
    const srcFile = path.join(srcDir, "project.json");
    if (!fs.existsSync(srcFile)) {
      sendJson(res, 404, { error: "project.json not found" }, req);
      return true;
    }
    const parsed = JSON.parse(fs.readFileSync(srcFile, "utf8"));
    const copyName = String(body.name || `${parsed.name || "Project"} Copy`).trim() || "Project Copy";
    const slug =
      copyName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "") || "project_copy";
    const uniq = `${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const dstDir = path.join(REPO_ROOT, "eval", "output", `${slug}_${uniq}.vproj`);
    fs.cpSync(srcDir, dstDir, { recursive: true });
    const rewritePath = (val) =>
      typeof val === "string" && (val === srcDir || val.startsWith(srcDir + path.sep))
        ? dstDir + val.slice(srcDir.length)
        : val;
    const nextProj = {
      ...parsed,
      id: `proj_${uniq}`,
      name: copyName,
      project_dir: dstDir,
      root_dir: rewritePath(parsed.root_dir),
      assets: Array.isArray(parsed.assets)
        ? parsed.assets.map((a) => ({
            ...a,
            path: rewritePath(a.path),
            proxy_path: rewritePath(a.proxy_path),
            thumb_path: rewritePath(a.thumb_path),
            keyframes: Array.isArray(a.keyframes)
              ? a.keyframes.map((kf) => ({ ...kf, thumb_path: rewritePath(kf.thumb_path) }))
              : a.keyframes,
          }))
        : [],
    };
    writeJsonAtomic(path.join(dstDir, "project.json"), nextProj);
    sendJson(res, 200, { ok: true, project: nextProj }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/delete") {
    const body = await readJsonBody(req);
    const rawDir = String(body.projectDir || "").trim();
    if (!rawDir || !isAllowedProjectDir(rawDir, true)) {
      sendJson(res, 403, { error: "Forbidden project path" }, req);
      return true;
    }
    const rawResolved = path.resolve(rawDir);
    const safeDir = resolveRealPathSafe(rawDir);
    const managedRoot = resolveRealPathSafe(path.join(REPO_ROOT, "eval", "output"));
    // Strictly allow deleting managed *.vproj directories directly inside eval/output (never follow symlinks!)
    try {
      if (fs.lstatSync(rawResolved).isSymbolicLink()) {
        sendJson(res, 403, { error: "Refusing to delete symlinked project directory" }, req);
        return true;
      }
      const pjsonPath = path.join(safeDir, "project.json");
      if (fs.existsSync(pjsonPath) && fs.lstatSync(pjsonPath).isSymbolicLink()) {
        sendJson(res, 403, { error: "Refusing to delete project with symlinked project.json" }, req);
        return true;
      }
    } catch {
      sendJson(res, 403, { error: "Forbidden project path" }, req);
      return true;
    }
    if (
      path.dirname(safeDir) !== managedRoot ||
      !path.basename(safeDir).endsWith(".vproj") ||
      !fs.existsSync(path.join(safeDir, "project.json"))
    ) {
      sendJson(res, 403, { error: "Only managed .vproj projects can be deleted" }, req);
      return true;
    }
    await withProjectLock(safeDir, async () => {
      fs.rmSync(safeDir, { recursive: true, force: true });
    });
    sendJson(res, 200, { ok: true }, req);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/project/state") {
    const projectDir = String(url.searchParams.get("projectDir") || "").trim();
    if (!projectDir) {
      sendJson(res, 400, { error: "Missing projectDir" }, req);
      return true;
    }
    if (!isAllowedProjectDir(projectDir)) {
      sendJson(res, 403, { error: "Forbidden projectDir" }, req);
      return true;
    }
    const safeDir = resolveRealPathSafe(projectDir);
    const chatPath = path.join(safeDir, "chat_history.json");
    const memoryPath = path.join(safeDir, "OPENVIDEO.md");
    const sessionMemoryPath = path.join(safeDir, "session_memory.json");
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
    sendJson(res, 200, { messages, memory, sessionMemory, memoryPath, chatPath }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/state") {
    const body = await readJsonBody(req);
    const rawProjectDir = String(body.projectDir || "").trim();
    if (!rawProjectDir) {
      sendJson(res, 400, { error: "Missing projectDir" }, req);
      return true;
    }
    if (!isAllowedProjectDir(rawProjectDir)) {
      sendJson(res, 403, { error: "Forbidden projectDir" }, req);
      return true;
    }
    const projectDir = resolveRealPathSafe(rawProjectDir);
    const chatPath = path.join(projectDir, "chat_history.json");
    const memoryPath = path.join(projectDir, "OPENVIDEO.md");
    await withProjectLock(projectDir, async () => {
      fs.mkdirSync(projectDir, { recursive: true });
      if (Array.isArray(body.messages)) {
        const reviewDir = path.join(projectDir, "review_frames");
        let decodedFramesInRequest = 0;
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
            const rawFrames = Array.isArray(copy.visual_review.sampled_frames)
              ? copy.visual_review.sampled_frames.slice(0, MAX_REVIEW_FRAMES_PER_REQUEST)
              : [];
            copy.visual_review = {
              ...copy.visual_review,
              sampled_frames: rawFrames.map((f, idx) => {
                const rawUrl = typeof f?.data_url === "string" ? f.data_url : "";
                const dataMatch = rawUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i);
                if (dataMatch) {
                  if (decodedFramesInRequest >= MAX_REVIEW_FRAMES_PER_REQUEST) {
                    return { ...f, data_url: "" };
                  }
                  const b64Payload = dataMatch[2];
                  const estimatedBytes = Math.ceil((b64Payload.length * 3) / 4);
                  if (estimatedBytes > MAX_REVIEW_FRAME_BYTES + 4) {
                    return { ...f, data_url: "" };
                  }
                  try {
                    const buf = Buffer.from(b64Payload, "base64");
                    if (buf.byteLength === 0 || buf.byteLength > MAX_REVIEW_FRAME_BYTES) {
                      return { ...f, data_url: "" };
                    }
                    if (fs.existsSync(reviewDir) && fs.lstatSync(reviewDir).isSymbolicLink()) {
                      return { ...f, data_url: "" };
                    }
                    fs.mkdirSync(reviewDir, { recursive: true });
                    const ext =
                      dataMatch[1].toLowerCase() === "png"
                        ? "png"
                        : dataMatch[1].toLowerCase() === "webp"
                        ? "webp"
                        : "jpg";
                    const outFile = path.join(reviewDir, `rv_${safeMsgId}_${idx}.${ext}`);
                    if (fs.existsSync(outFile) && fs.lstatSync(outFile).isSymbolicLink()) {
                      return { ...f, data_url: "" };
                    }
                    fs.writeFileSync(outFile, buf);
                    decodedFramesInRequest += 1;
                    return { ...f, data_url: outFile };
                  } catch {
                    return { ...f, data_url: "" };
                  }
                }
                return {
                  ...f,
                  data_url: rawUrl.length > 2048 ? "" : rawUrl,
                };
              }),
            };
          }
          if (Array.isArray(copy.review_history)) {
            copy.review_history = copy.review_history.map((rep) => ({
              ...rep,
              sampled_frames: Array.isArray(rep?.sampled_frames)
                ? rep.sampled_frames.slice(0, MAX_REVIEW_FRAMES_PER_REQUEST).map((f) => ({
                    ...f,
                    data_url: typeof f?.data_url === "string" && f.data_url.length > 2048 ? "" : f?.data_url,
                  }))
                : [],
            }));
          }
          return copy;
        });
        writeJsonAtomic(chatPath, sanitized);
        pruneOrphanedReviewFrames(projectDir, sanitized, resolveRealPathSafe);
      }
      if (typeof body.memory === "string") {
        if (fs.existsSync(memoryPath) && fs.lstatSync(memoryPath).isSymbolicLink()) {
          const err = new Error("Forbidden memory file symlink");
          err.statusCode = 403;
          throw err;
        }
        const tmpMem = `${memoryPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          fs.writeFileSync(tmpMem, body.memory, "utf8");
          fs.renameSync(tmpMem, memoryPath);
        } finally {
          if (fs.existsSync(tmpMem)) {
            try {
              fs.rmSync(tmpMem, { force: true });
            } catch {
              // ignore cleanup failure
            }
          }
        }
      }
      if (body.sessionMemory && typeof body.sessionMemory === "object") {
        const sessionMemoryPath = path.join(projectDir, "session_memory.json");
        writeJsonAtomic(sessionMemoryPath, body.sessionMemory);
      }
    });
    sendJson(res, 200, { ok: true, memoryPath, chatPath }, req);
    return true;
  }

  return false;
}
