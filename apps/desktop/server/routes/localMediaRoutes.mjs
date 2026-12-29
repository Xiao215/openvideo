import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeJsonAtomic } from "../jsonAtomic.mjs";
import { withProjectLock } from "../projectLock.mjs";

/**
 * Modular route handlers for local media/document reading, folder browsing,
 * local import, contact-sheet extraction, and asset removal.
 */
export async function handleLocalMediaRoutes(req, res, pathname, deps) {
  const {
    readJsonBody,
    sendJson,
    runCli,
    extractDocumentText,
    parseSrtVttCues,
    isBlockedSensitivePath,
    isPathInside,
    isAllowedProjectDir,
    resolveRealPathSafe,
    classifyLocalFileKind,
  } = deps;

  const expandUserHome = (p) => {
    if (p === "~") return os.homedir();
    if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
    return p;
  };

  if (req.method === "POST" && pathname === "/api/project/read-data-asset") {
    const body = await readJsonBody(req);
    const rawProjectDir = String(body.projectDir || "").trim();
    const assetId = String(body.assetId || "").trim();
    const startLine = Math.max(1, Math.round(Number(body.startLine) || 1));
    const limit = Math.max(1, Math.min(500, Math.round(Number(body.limit) || 120)));
    const query =
      typeof body.query === "string" && body.query.trim() ? body.query.trim().toLowerCase() : "";
    if (!rawProjectDir || !assetId || !isAllowedProjectDir(rawProjectDir, true)) {
      sendJson(res, 400, { error: "Missing projectDir or assetId" }, req);
      return true;
    }
    const projectDir = resolveRealPathSafe(rawProjectDir);
    const pfile = path.join(projectDir, "project.json");
    if (!fs.existsSync(pfile)) {
      sendJson(res, 400, { error: "Missing projectDir or assetId" }, req);
      return true;
    }
    const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
    const asset = (proj.assets || []).find((a) => a.id === assetId);
    if (!asset) {
      sendJson(res, 404, { error: `Asset ${assetId} not found` }, req);
      return true;
    }

    const extractedPath = path.join(projectDir, "uploads", `${asset.id}_extracted.txt`);
    let fullText = "";
    if (fs.existsSync(extractedPath)) {
      fullText = fs.readFileSync(extractedPath, "utf8");
    } else if (asset.path && !isBlockedSensitivePath(asset.path) && fs.existsSync(asset.path)) {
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
    sendJson(
      res,
      200,
      {
        ok: true,
        filename: asset.filename,
        totalLines: allLines.length,
        matchedLines: query ? filtered.length : undefined,
        startLine,
        endLine: startLine + Math.max(0, slice.length - 1),
        content: slice
          .map((x) => (query ? `${x.num}: ${x.line}` : x.line))
          .join("\n")
          .slice(0, 16000),
        cues,
      },
      req
    );
    return true;
  }

  if (req.method === "POST" && pathname === "/api/local/browse-folder") {
    const body = await readJsonBody(req);
    let rawDir = String(body.dirPath || "").trim();
    if (!rawDir) {
      sendJson(res, 400, { error: "Missing dirPath" }, req);
      return true;
    }
    rawDir = expandUserHome(rawDir);
    if (isBlockedSensitivePath(rawDir)) {
      sendJson(
        res,
        403,
        { error: "Access to sensitive system/credential directory is blocked." },
        req
      );
      return true;
    }
    const resolved = path.resolve(rawDir);
    if (isBlockedSensitivePath(resolved)) {
      sendJson(
        res,
        403,
        { error: "Access to sensitive system/credential directory is blocked." },
        req
      );
      return true;
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      sendJson(res, 404, { error: `Folder not found: ${resolved}` }, req);
      return true;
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
    sendJson(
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
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/import-local-media") {
    const body = await readJsonBody(req);
    const rawProjectDir = String(body.projectDir || "").trim();
    const rawPaths = Array.isArray(body.paths) ? body.paths.map(String).slice(0, 20) : [];
    if (!rawProjectDir || !isAllowedProjectDir(rawProjectDir, true) || rawPaths.length === 0) {
      sendJson(res, 400, { error: "Missing or forbidden projectDir or paths" }, req);
      return true;
    }
    const projectDir = resolveRealPathSafe(rawProjectDir);
    const pfile = path.join(projectDir, "project.json");
    if (!fs.existsSync(pfile)) {
      sendJson(res, 400, { error: "Missing or forbidden projectDir or paths" }, req);
      return true;
    }
    const uploadDir = path.join(projectDir, "uploads");
    fs.mkdirSync(uploadDir, { recursive: true });
    const addedAssets = [];
    let latestProj = JSON.parse(fs.readFileSync(pfile, "utf8"));

    let fileIdx = 0;
    for (const rawP of rawPaths) {
      fileIdx += 1;
      const expanded = expandUserHome(rawP.trim());
      if (isBlockedSensitivePath(expanded)) {
        continue;
      }
      const resolved = path.resolve(expanded);
      if (
        isBlockedSensitivePath(resolved) ||
        !fs.existsSync(resolved) ||
        !fs.statSync(resolved).isFile()
      ) {
        continue;
      }
      const origName = path.basename(resolved);
      const ext = path.extname(origName).replace(/^\./, "").toLowerCase();
      const kind = classifyLocalFileKind(ext);
      if (!kind) continue;
      const safeName = origName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const uniqueTag = `${Date.now()}_${fileIdx}_${crypto.randomBytes(3).toString("hex")}`;
      const dest = path.join(uploadDir, `${uniqueTag}_${safeName}`);
      fs.copyFileSync(resolved, dest);

      if (kind === "data") {
        const buf = fs.readFileSync(dest);
        const decoded = await extractDocumentText(dest, ext, buf);
        const dataAsset = await withProjectLock(projectDir, async () => {
          const curProj = JSON.parse(fs.readFileSync(pfile, "utf8"));
          const takenIds = new Set((curProj.assets || []).map((a) => a.id));
          let n = 1;
          let id = "d01";
          while (takenIds.has(id)) {
            n += 1;
            id = `d${String(n).padStart(2, "0")}`;
          }
          if (["pdf", "docx", "doc", "rtf", "odt"].includes(ext)) {
            fs.writeFileSync(path.join(uploadDir, `${id}_extracted.txt`), decoded, "utf8");
          }
          const nextAsset = {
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
          curProj.assets = [...(curProj.assets || []), nextAsset];
          writeJsonAtomic(pfile, curProj);
          latestProj = curProj;
          return nextAsset;
        });
        addedAssets.push(dataAsset);
      } else {
        const ingested = await withProjectLock(projectDir, async () =>
          runCli([
            "ingest-media",
            "--file",
            dest,
            "--project",
            projectDir,
            "--filename",
            origName,
            "--kind",
            kind,
          ])
        );
        if (ingested?.asset && ingested?.project) {
          addedAssets.push(ingested.asset);
          latestProj = ingested.project;
        }
      }
    }
    sendJson(res, 200, { ok: true, assets: addedAssets, project: latestProj }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/media/contact-sheet") {
    const body = await readJsonBody(req);
    const rawProjectDir = String(body.projectDir || "").trim();
    const assetId = String(body.assetId || "");
    const startSec = Number(body.startSec) || 0;
    const endSec = Number(body.endSec) || 0;
    const count = Math.max(1, Math.min(9, Number(body.count) || 6));
    const safeAssetId = assetId.replace(/[^a-zA-Z0-9_-]/g, "");
    if (!rawProjectDir || !safeAssetId) {
      sendJson(res, 400, { error: "Missing projectDir or valid assetId" }, req);
      return true;
    }
    if (!isAllowedProjectDir(rawProjectDir, true)) {
      sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      return true;
    }
    const projectDir = resolveRealPathSafe(rawProjectDir);
    const pfile = path.join(projectDir, "project.json");
    if (!fs.existsSync(pfile)) {
      sendJson(res, 404, { error: "project.json not found" }, req);
      return true;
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
      safeAssetId,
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
    sendJson(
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
    return true;
  }

  if (req.method === "POST" && pathname === "/api/project/remove-asset") {
    const body = await readJsonBody(req);
    const rawProjectDir = String(body.projectDir || "").trim();
    const assetId = String(body.assetId || "").trim();
    if (!rawProjectDir || !assetId || !isAllowedProjectDir(rawProjectDir, true)) {
      sendJson(res, 400, { error: "Missing or forbidden projectDir or assetId" }, req);
      return true;
    }
    const projectDir = resolveRealPathSafe(rawProjectDir);
    const pfile = path.join(projectDir, "project.json");
    if (!fs.existsSync(pfile)) {
      sendJson(res, 400, { error: "Missing or forbidden projectDir or assetId" }, req);
      return true;
    }
    const proj = await withProjectLock(projectDir, async () => {
      const curProj = JSON.parse(fs.readFileSync(pfile, "utf8"));
      const target = (curProj.assets || []).find((a) => a.id === assetId);
      if (target) {
        const cleanFile = (p) => {
          if (p && typeof p === "string" && isPathInside(p, projectDir, false) && fs.existsSync(p)) {
            fs.rmSync(p, { force: true });
          }
        };
        cleanFile(target.path);
        cleanFile(target.proxy_path);
        cleanFile(target.thumb_path);
        for (const kf of target.keyframes || []) cleanFile(kf?.thumb_path);
        curProj.assets = (curProj.assets || []).filter((a) => a.id !== assetId);
        writeJsonAtomic(pfile, curProj);
      }
      return curProj;
    });
    sendJson(res, 200, { ok: true, project: proj }, req);
    return true;
  }

  return false;
}
