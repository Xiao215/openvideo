import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeJsonAtomic } from "../jsonAtomic.mjs";

const ALLOWED_REFERENCE_VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".mkv",
  ".webm",
  ".m4v",
  ".avi",
]);

const MAX_CONTACT_SHEET_BYTES = 8 * 1024 * 1024;
const RECIPE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function isValidRecipeId(id) {
  return typeof id === "string" && RECIPE_ID_RE.test(id) && !WINDOWS_RESERVED_NAME_RE.test(id);
}

function expandUserHome(rawPath) {
  const p = String(rawPath || "");
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function getOpenVideoDir() {
  return path.join(os.homedir(), ".openvideo");
}

function getRecipesDir() {
  return path.join(getOpenVideoDir(), "style_recipes");
}

function isSymlinkPath(targetPath) {
  try {
    return fs.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function parseCreatedAt(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
    const asNum = Number(val);
    if (Number.isFinite(asNum)) return asNum;
  }
  return 0;
}

/**
 * Modular route handlers for Reference Style Blueprint local video analysis
 * and Style Recipe CRUD storage (~/.openvideo/style_recipes).
 */
export async function handleReferenceBlueprintRoutes(req, res, _url, pathname, deps) {
  const {
    readJsonBody,
    sendJson,
    runCli,
    isBlockedSensitivePath,
    isPathInside,
    isAllowedProjectDir,
    resolveRealPathSafe,
  } = deps;

  if (req.method === "POST" && pathname === "/api/reference/analyze-local") {
    const body = await readJsonBody(req);
    const rawFilePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
    if (!rawFilePath) {
      sendJson(res, 400, { error: "Missing filePath" }, req);
      return true;
    }

    if (rawFilePath.includes("\0")) {
      sendJson(res, 403, { error: "Forbidden reference file path" }, req);
      return true;
    }

    const expanded = expandUserHome(rawFilePath);
    if (isBlockedSensitivePath(rawFilePath) || isBlockedSensitivePath(expanded)) {
      sendJson(res, 403, { error: "Forbidden reference file path" }, req);
      return true;
    }

    const resolved = resolveRealPathSafe(expanded);
    if (isBlockedSensitivePath(resolved)) {
      sendJson(res, 403, { error: "Forbidden reference file path" }, req);
      return true;
    }

    let fileStat;
    try {
      fileStat = fs.statSync(resolved);
    } catch {
      sendJson(res, 404, { error: `Reference video file not found: ${resolved}` }, req);
      return true;
    }
    if (!fileStat.isFile()) {
      sendJson(res, 404, { error: `Reference path is not a regular file: ${resolved}` }, req);
      return true;
    }

    const ext = path.extname(resolved).toLowerCase();
    if (!ALLOWED_REFERENCE_VIDEO_EXTENSIONS.has(ext)) {
      sendJson(
        res,
        400,
        {
          error: `Unsupported reference video extension "${ext || "(none)"}". Supported formats: .mp4, .mov, .mkv, .webm, .m4v, .avi`,
        },
        req
      );
      return true;
    }

    const rawMaxFrames = Number(body.maxFrames);
    const clampedMaxFrames =
      Number.isFinite(rawMaxFrames) && rawMaxFrames > 0
        ? Math.max(3, Math.min(12, Math.round(rawMaxFrames)))
        : 8;

    const rawProjectDir = typeof body.projectDir === "string" ? body.projectDir.trim() : "";
    let sheetDir = os.tmpdir();
    let isTempSheet = true;
    if (rawProjectDir && isAllowedProjectDir(rawProjectDir, true)) {
      try {
        const resolvedProjectDir = resolveRealPathSafe(rawProjectDir);
        const cacheDir = path.join(resolvedProjectDir, "cache");
        if (!isSymlinkPath(cacheDir)) {
          if (!fs.existsSync(cacheDir)) {
            fs.mkdirSync(cacheDir, { recursive: true });
          }
          if (
            fs.statSync(cacheDir).isDirectory() &&
            isPathInside(cacheDir, resolvedProjectDir, false)
          ) {
            sheetDir = resolveRealPathSafe(cacheDir);
            isTempSheet = false;
          }
        }
      } catch {
        // Fall back cleanly to os.tmpdir() if cacheDir is unusable or a regular file
        sheetDir = os.tmpdir();
        isTempSheet = true;
      }
    }

    const sheetPath = path.join(
      sheetDir,
      `ref_sheet_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.jpg`
    );

    const abortCtrl = new AbortController();
    const onClientAbort = () => {
      if (!res?.writableEnded && !abortCtrl.signal.aborted) {
        abortCtrl.abort(new Error("Reference analysis cancelled: client disconnected"));
      }
    };
    const onReqClose = () => {
      if (!req?.complete) onClientAbort();
    };
    if (typeof res?.on === "function") res.on("close", onClientAbort);
    if (typeof req?.on === "function") {
      req.on("aborted", onClientAbort);
      req.on("close", onReqClose);
    }

    let fingerprint = null;
    let contactSheetDataUrl = null;
    let succeeded = false;
    try {
      fingerprint = await runCli(
        [
          "analyze-reference",
          "--file",
          resolved,
          "--out-sheet",
          sheetPath,
          "--max-frames",
          String(clampedMaxFrames),
        ],
        { signal: abortCtrl.signal }
      );

      try {
        const sheetStat = fs.lstatSync(sheetPath);
        if (
          sheetStat.isFile() &&
          !sheetStat.isSymbolicLink() &&
          sheetStat.size > 0 &&
          sheetStat.size <= MAX_CONTACT_SHEET_BYTES
        ) {
          const buf = fs.readFileSync(sheetPath);
          contactSheetDataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
        }
      } catch {
        // Optional contact sheet if CLI did not write one
      }

      if (isTempSheet && fingerprint && typeof fingerprint === "object") {
        fingerprint = { ...fingerprint, contact_sheet_path: null };
      }
      succeeded = true;
    } finally {
      if (typeof res?.off === "function") res.off("close", onClientAbort);
      if (typeof req?.off === "function") {
        req.off("aborted", onClientAbort);
        req.off("close", onReqClose);
      }
      if (isTempSheet || !succeeded) {
        try {
          if (fs.existsSync(sheetPath) || isSymlinkPath(sheetPath)) {
            fs.rmSync(sheetPath, { force: true });
          }
        } catch {
          // Ignore temp/partial cleanup failure
        }
      }
    }

    sendJson(res, 200, { ok: true, fingerprint, contactSheetDataUrl }, req);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/reference/recipes") {
    const openvideoDir = getOpenVideoDir();
    const recipesDir = getRecipesDir();
    if (isSymlinkPath(openvideoDir) || isSymlinkPath(recipesDir)) {
      sendJson(res, 403, { error: "Refusing to read from symlinked recipes directory" }, req);
      return true;
    }
    const recipes = [];

    if (fs.existsSync(recipesDir)) {
      let dirStat = null;
      try {
        dirStat = fs.lstatSync(recipesDir);
      } catch {
        dirStat = null;
      }
      if (dirStat && dirStat.isDirectory() && !dirStat.isSymbolicLink()) {
        const entries = fs.readdirSync(recipesDir);
        for (const entryName of entries) {
          if (!entryName.endsWith(".json")) continue;
          const fullPath = path.join(recipesDir, entryName);
          try {
            const st = fs.lstatSync(fullPath);
            if (st.isSymbolicLink() || !st.isFile()) continue;
            if (!isPathInside(fullPath, recipesDir, false)) continue;
            const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              recipes.push(parsed);
            }
          } catch {
            // Skip unreadable or corrupt recipe JSON gracefully
          }
        }
      }
    }

    recipes.sort((a, b) => {
      const tb = parseCreatedAt(b?.created_at);
      const ta = parseCreatedAt(a?.created_at);
      if (tb !== ta) return tb - ta;
      return String(b?.created_at || "").localeCompare(String(a?.created_at || ""));
    });

    sendJson(res, 200, { ok: true, recipes }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/reference/recipes") {
    const body = await readJsonBody(req);
    const recipe = body.recipe;
    if (!recipe || typeof recipe !== "object" || Array.isArray(recipe)) {
      sendJson(res, 400, { error: "Missing or invalid recipe object" }, req);
      return true;
    }

    const trimmedName = typeof recipe.name === "string" ? recipe.name.trim() : "";
    if (!trimmedName) {
      sendJson(res, 400, { error: "Recipe name is required" }, req);
      return true;
    }

    const rawId = typeof recipe.id === "string" ? recipe.id.trim() : "";
    const id = isValidRecipeId(rawId)
      ? rawId
      : `bp_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

    const nowIso = new Date().toISOString();
    const savedRecipe = {
      ...recipe,
      id,
      name: trimmedName,
      created_at:
        typeof recipe.created_at === "string" && recipe.created_at.trim()
          ? recipe.created_at.trim()
          : typeof recipe.created_at === "number" && Number.isFinite(recipe.created_at)
          ? recipe.created_at
          : nowIso,
      updated_at: nowIso,
    };

    const openvideoDir = getOpenVideoDir();
    const recipesDir = getRecipesDir();
    if (isSymlinkPath(openvideoDir) || isSymlinkPath(recipesDir)) {
      sendJson(res, 403, { error: "Refusing to write to symlinked recipes directory" }, req);
      return true;
    }

    fs.mkdirSync(recipesDir, { recursive: true, mode: 0o700 });
    const targetPath = path.join(recipesDir, `${id}.json`);
    if (isSymlinkPath(targetPath)) {
      sendJson(res, 403, { error: "Refusing to overwrite symlinked recipe file" }, req);
      return true;
    }
    if (!isPathInside(targetPath, recipesDir, false)) {
      sendJson(res, 403, { error: "Forbidden recipe path" }, req);
      return true;
    }

    try {
      const existingStat = fs.lstatSync(targetPath);
      if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
        sendJson(res, 403, { error: "Forbidden recipe target" }, req);
        return true;
      }
    } catch (err) {
      if (err?.code !== "ENOENT") {
        throw err;
      }
    }

    writeJsonAtomic(targetPath, savedRecipe, { mode: 0o600, dirMode: 0o700 });
    sendJson(res, 200, { ok: true, recipe: savedRecipe }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/reference/recipes/delete") {
    const body = await readJsonBody(req);
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id || !isValidRecipeId(id)) {
      sendJson(res, 400, { error: "Invalid recipe id" }, req);
      return true;
    }

    const openvideoDir = getOpenVideoDir();
    const recipesDir = getRecipesDir();
    if (isSymlinkPath(openvideoDir) || isSymlinkPath(recipesDir)) {
      sendJson(res, 403, { error: "Refusing to delete from symlinked recipes directory" }, req);
      return true;
    }

    const targetPath = path.join(recipesDir, `${id}.json`);
    let targetStat;
    try {
      targetStat = fs.lstatSync(targetPath);
    } catch (err) {
      if (err?.code === "ENOENT") {
        sendJson(res, 200, { ok: true, deleted: false }, req);
        return true;
      }
      throw err;
    }

    if (targetStat.isSymbolicLink()) {
      sendJson(res, 403, { error: "Refusing to delete symlinked recipe file" }, req);
      return true;
    }
    if (!isPathInside(targetPath, recipesDir, false) || !targetStat.isFile()) {
      sendJson(res, 403, { error: "Forbidden recipe path" }, req);
      return true;
    }

    fs.unlinkSync(targetPath);
    sendJson(res, 200, { ok: true, deleted: true }, req);
    return true;
  }

  return false;
}
