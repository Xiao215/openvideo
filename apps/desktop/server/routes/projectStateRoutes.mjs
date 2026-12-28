import fs from "node:fs";
import path from "node:path";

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
    fs.mkdirSync(safeDir, { recursive: true });
    fs.writeFileSync(path.join(safeDir, "project.json"), safeJsonStringify(proj, 2));
    sendJson(res, 200, { ok: true }, req);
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
    if (!fs.existsSync(pfile)) {
      sendJson(res, 404, { error: "project.json not found" }, req);
      return true;
    }
    const parsed = JSON.parse(fs.readFileSync(pfile, "utf8"));
    parsed.name = nextName;
    fs.writeFileSync(pfile, safeJsonStringify(parsed, 2));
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
    const dstDir = path.join(REPO_ROOT, "eval", "output", `${slug}_${Date.now()}.vproj`);
    fs.cpSync(srcDir, dstDir, { recursive: true });
    const rewritePath = (val) =>
      typeof val === "string" && (val === srcDir || val.startsWith(srcDir + path.sep))
        ? dstDir + val.slice(srcDir.length)
        : val;
    const nextProj = {
      ...parsed,
      id: `proj_${Date.now()}`,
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
    fs.writeFileSync(path.join(dstDir, "project.json"), safeJsonStringify(nextProj, 2));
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
    const safeDir = resolveRealPathSafe(rawDir);
    const managedRoot = resolveRealPathSafe(path.join(REPO_ROOT, "eval", "output"));
    // Strictly allow deleting managed *.vproj directories directly inside eval/output
    if (
      path.dirname(safeDir) !== managedRoot ||
      !path.basename(safeDir).endsWith(".vproj") ||
      !fs.existsSync(path.join(safeDir, "project.json"))
    ) {
      sendJson(res, 403, { error: "Only managed .vproj projects can be deleted" }, req);
      return true;
    }
    fs.rmSync(safeDir, { recursive: true, force: true });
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
                      const ext =
                        dataMatch[1].toLowerCase() === "png"
                          ? "png"
                          : dataMatch[1].toLowerCase() === "webp"
                          ? "webp"
                          : "jpg";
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
    sendJson(res, 200, { ok: true, memoryPath, chatPath }, req);
    return true;
  }

  return false;
}
