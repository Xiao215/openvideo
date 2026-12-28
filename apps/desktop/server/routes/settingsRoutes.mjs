/**
 * Modular route handlers for Studio Settings, Render Cache management, and TTS provider probe/preview.
 */
export async function handleSettingsAndUtilityRoutes(req, res, url, pathname, deps) {
  const {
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
  } = deps;

  if (req.method === "GET" && pathname === "/api/settings") {
    const projectDir = url.searchParams.get("projectDir") || "";
    sendJson(res, 200, {
      user: loadUserSettingsRaw(),
      project: projectDir ? loadProjectSettingsRaw(projectDir) : null,
      settingsPath: USER_SETTINGS_FILE,
      projectSettingsPath: projectDir ? projectSettingsPath(projectDir) : "",
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/settings") {
    const body = await readJsonBody(req);
    if (body.user !== undefined) {
      saveUserSettingsRaw(body.user);
    }
    if (body.projectDir && body.project !== undefined) {
      saveProjectSettingsRaw(String(body.projectDir), body.project);
    }
    sendJson(res, 200, {
      ok: true,
      user: loadUserSettingsRaw(),
      project: body.projectDir ? loadProjectSettingsRaw(String(body.projectDir)) : null,
      settingsPath: USER_SETTINGS_FILE,
      projectSettingsPath: body.projectDir ? projectSettingsPath(String(body.projectDir)) : "",
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/cache/stats") {
    const projectDir = url.searchParams.get("projectDir") || "";
    sendJson(res, 200, getRenderCacheStats(REPO_ROOT, projectDir));
    return true;
  }

  if (req.method === "POST" && pathname === "/api/cache/clear") {
    const body = await readJsonBody(req);
    sendJson(res, 200, clearRenderCache(REPO_ROOT, String(body.projectDir || "")));
    return true;
  }

  if (req.method === "POST" && pathname === "/api/audio/tts-probe") {
    const body = await readJsonBody(req);
    const probed = await probeTtsProvider({
      provider: body.provider,
      baseUrl: body.baseUrl,
      apiKey: body.apiKey,
    });
    sendJson(res, 200, probed);
    return true;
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
    sendJson(res, 200, preview);
    return true;
  }

  return false;
}
