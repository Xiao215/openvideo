import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../jsonAtomic.mjs";
import { withProjectLock } from "../projectLock.mjs";

function redactConnector(c) {
  if (!c || typeof c !== "object") return c;
  const { refreshToken: _rt, ...rest } = c;
  return {
    ...rest,
    authToken: "",
    hasAuthToken: Boolean(String(c.authToken || "").trim()),
    hasRefreshToken: Boolean(String(c.refreshToken || "").trim()),
  };
}

function resolveSavedMcpToken(mcpUrl, providedToken, loadConnectorConfigs) {
  const direct = String(providedToken || "").trim();
  if (direct) return direct;
  const target = String(mcpUrl || "").trim();
  if (!target) return "";
  const hit = loadConnectorConfigs().find(
    (c) =>
      String(c?.mcpUrl || "").trim() === target &&
      String(c?.authToken || "").trim() &&
      !String(c?.refreshToken || "").trim() &&
      !String(c?.accountEmail || "").trim()
  );
  return hit ? String(hit.authToken).trim() : "";
}

/**
 * Modular route handlers for MCP & External Connectors (Google OAuth 2.0 + PKCE, Drive, Gmail, Custom MCP).
 */
export async function handleConnectorRoutes(req, res, url, pathname, deps) {
  const {
    readJsonBody,
    sendJson,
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
  } = deps;

  if (req.method === "GET" && pathname === "/api/connectors") {
    const appCfg = loadGoogleOAuthApp();
    sendJson(
      res,
      200,
      {
        connectors: loadConnectorConfigs().map(redactConnector),
        googleOAuth: {
          configured: Boolean(appCfg.clientId),
          clientIdPreview: appCfg.clientId ? `${appCfg.clientId.slice(0, 14)}…` : "",
          redirectUri: appCfg.redirectUri,
        },
      },
      req
    );
    return true;
  }

  if (req.method === "POST" && pathname === "/api/oauth/google/config") {
    const body = await readJsonBody(req);
    const saved = saveGoogleOAuthApp({
      clientId: body.clientId,
      clientSecret: body.clientSecret,
    });
    sendJson(res, 200, {
      ok: true,
      configured: Boolean(saved.clientId),
      redirectUri: saved.redirectUri,
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/oauth/google/start") {
    const body = await readJsonBody(req);
    const kind = body.kind === "gmail" ? "gmail" : "gdrive";
    const openerOrigin = req.headers.origin || (resolveCorsOrigin ? resolveCorsOrigin(req) : undefined);
    const session = createGoogleAuthSession(kind, openerOrigin);
    sendJson(res, 200, session, req);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/oauth/google/callback") {
    const code = url.searchParams.get("code") || "";
    const state = url.searchParams.get("state") || "";
    const errParam = url.searchParams.get("error") || "";
    const nonce = crypto.randomBytes(16).toString("base64");
    const callbackHeaders = {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    };
    try {
      const done = await completeGoogleAuthCallback({ code, state, error: errParam });
      const list = loadConnectorConfigs();
      const updated = list.map((c) =>
        c.kind === done.connectorKind
          ? {
              ...c,
              enabled: true,
              status: "connected",
              mcpUrl: "",
              tools: [],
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
      res.writeHead(200, callbackHeaders);
      res.end(
        renderOAuthCallbackHtml({
          ok: true,
          connectorKind: done.connectorKind,
          email: done.profile.email,
          targetOrigin: done.targetOrigin,
          nonce,
        })
      );
      return true;
    } catch (oauthErr) {
      res.writeHead(400, callbackHeaders);
      res.end(
        renderOAuthCallbackHtml({
          ok: false,
          connectorKind: "gdrive",
          error: oauthErr instanceof Error ? oauthErr.message : String(oauthErr),
          targetOrigin: oauthErr?.targetOrigin,
          nonce,
        })
      );
      return true;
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
    sendJson(res, 200, { ok: true, connectors: updated.map(redactConnector) }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/connectors/save") {
    const body = await readJsonBody(req);
    const incoming = Array.isArray(body.connectors) ? body.connectors : [];
    const existingById = new Map(loadConnectorConfigs().map((c) => [c.id, c]));
    const merged = incoming.map((c) => {
      if (!c || typeof c !== "object") return c;
      const prev = existingById.get(c.id);
      const { hasAuthToken: _ha, hasRefreshToken: _hr, ...clean } = c;
      const nextMcpUrl = String(clean.mcpUrl || "").trim();
      const sameMcpUrl = nextMcpUrl === String(prev?.mcpUrl || "").trim();
      const nextAuthToken =
        String(clean.authToken || "").trim() || (sameMcpUrl ? prev?.authToken || "" : "");
      if (nextMcpUrl) {
        return {
          ...clean,
          mcpUrl: nextMcpUrl,
          authToken: nextAuthToken,
          refreshToken: "",
          expiresAt: 0,
          accountEmail: "",
          accountName: "",
          accountPicture: "",
        };
      }
      return {
        ...clean,
        authToken: nextAuthToken,
        refreshToken:
          String(clean.refreshToken || "").trim() || (sameMcpUrl ? prev?.refreshToken || "" : ""),
      };
    });
    const saved = saveConnectorConfigs(merged);
    sendJson(res, 200, { ok: true, connectors: saved.map(redactConnector) }, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/mcp/test") {
    const body = await readJsonBody(req);
    const mcpUrl = String(body.mcpUrl || "");
    const token = resolveSavedMcpToken(mcpUrl, body.authToken, loadConnectorConfigs);
    const result = await testMcpServer(mcpUrl, token);
    sendJson(res, 200, result, req);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/mcp/call") {
    const body = await readJsonBody(req);
    const mcpUrl = String(body.mcpUrl || "");
    const token = resolveSavedMcpToken(mcpUrl, body.authToken, loadConnectorConfigs);
    const called = await callMcpTool(
      mcpUrl,
      String(body.toolName || ""),
      body.args || {},
      token
    );
    sendJson(res, 200, called, req);
    return true;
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
    const rawProjectDir = String(body.projectDir || "").trim();
    if (rawProjectDir && !isAllowedProjectDir(rawProjectDir, true)) {
      sendJson(res, 403, { error: "Forbidden or invalid projectDir" }, req);
      return true;
    }
    const projectDir = rawProjectDir ? resolveRealPathSafe(rawProjectDir) : "";

    let imported;
    if (mcpUrl) {
      // Never hydrate Google OAuth tokens (whose saved mcpUrl is empty) onto arbitrary MCP servers;
      // only resolve a token explicitly provided or saved for this exact mcpUrl.
      const mcpToken = resolveSavedMcpToken(mcpUrl, authToken, loadConnectorConfigs);
      const listed = await testMcpServer(mcpUrl, mcpToken);
      const preferred = listed.tools.find((t) =>
        isGmail
          ? /search|list|message|email|gmail/i.test(t.name)
          : /search|list|read|drive|file/i.test(t.name)
      );
      if (!preferred) {
        throw new Error(`No matching search/read tool found on MCP server (${listed.tools.length} tools).`);
      }
      const callRes = await callMcpTool(mcpUrl, preferred.name, { query, q: query }, mcpToken);
      imported = {
        filename: `${isGmail ? "gmail" : "gdrive"}_mcp_${Date.now()}.md`,
        content: callRes.text,
        matchCount: 1,
      };
    } else {
      const savedConns = loadConnectorConfigs();
      const savedConn = savedConns.find(
        (c) => c.kind === (isGmail ? "gmail" : "gdrive") && !String(c?.mcpUrl || "").trim()
      );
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
      if (isGmail) {
        imported = await queryGmailDirect(query, authToken);
      } else {
        imported = await queryGoogleDriveDirect(query, authToken);
      }
    }

    if (projectDir && fs.existsSync(path.join(projectDir, "project.json"))) {
      const uploadDir = path.join(projectDir, "uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      const safeFile = path.basename(String(imported.filename || `import_${Date.now()}.md`)).replace(
        /[^a-zA-Z0-9._-]/g,
        "_"
      );
      const filePath = path.join(uploadDir, safeFile);
      fs.writeFileSync(filePath, imported.content, "utf8");
      const pfile = path.join(projectDir, "project.json");
      const { asset, project } = await withProjectLock(projectDir, async () => {
        const curProject = JSON.parse(fs.readFileSync(pfile, "utf8"));
        const takenIds = new Set((curProject.assets || []).map((a) => a.id));
        let nextNum = 1;
        let nextId = "d01";
        while (takenIds.has(nextId)) {
          nextNum += 1;
          nextId = `d${String(nextNum).padStart(2, "0")}`;
        }
        const nextAsset = {
          id: nextId,
          path: filePath,
          filename: safeFile,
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
        curProject.assets = [...(curProject.assets || []), nextAsset];
        writeJsonAtomic(pfile, curProject);
        return { asset: nextAsset, project: curProject };
      });
      sendJson(res, 200, { ok: true, asset, project, content: imported.content }, req);
      return true;
    }
    sendJson(res, 200, { ok: true, ...imported }, req);
    return true;
  }

  return false;
}
