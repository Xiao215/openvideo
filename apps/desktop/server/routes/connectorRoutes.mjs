import fs from "node:fs";
import path from "node:path";

/**
 * Modular route handlers for MCP & External Connectors (Google OAuth 2.0 + PKCE, Drive, Gmail, Custom MCP).
 */
export async function handleConnectorRoutes(req, res, url, pathname, deps) {
  const {
    readJsonBody,
    sendJson,
    safeJsonStringify,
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
    sendJson(res, 200, {
      connectors: loadConnectorConfigs(),
      googleOAuth: {
        configured: Boolean(appCfg.clientId),
        clientIdPreview: appCfg.clientId ? `${appCfg.clientId.slice(0, 14)}…` : "",
        redirectUri: appCfg.redirectUri,
      },
    });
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
    const session = createGoogleAuthSession(kind);
    sendJson(res, 200, session);
    return true;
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
      return true;
    } catch (oauthErr) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        renderOAuthCallbackHtml({
          ok: false,
          connectorKind: "gdrive",
          error: oauthErr instanceof Error ? oauthErr.message : String(oauthErr),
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
    sendJson(res, 200, { ok: true, connectors: updated });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/connectors/save") {
    const body = await readJsonBody(req);
    const saved = saveConnectorConfigs(Array.isArray(body.connectors) ? body.connectors : []);
    sendJson(res, 200, { ok: true, connectors: saved });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/mcp/test") {
    const body = await readJsonBody(req);
    const result = await testMcpServer(String(body.mcpUrl || ""), String(body.authToken || ""));
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/mcp/call") {
    const body = await readJsonBody(req);
    const called = await callMcpTool(
      String(body.mcpUrl || ""),
      String(body.toolName || ""),
      body.args || {},
      String(body.authToken || "")
    );
    sendJson(res, 200, called);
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
    const projectDir = String(body.projectDir || "");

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
      sendJson(res, 200, { ok: true, asset, project, content: imported.content });
      return true;
    }
    sendJson(res, 200, { ok: true, ...imported });
    return true;
  }

  return false;
}
