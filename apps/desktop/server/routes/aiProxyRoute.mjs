/**
 * Modular route handler for `/api/ai/proxy` (JSON + SSE streaming pass-through).
 * Includes strict SSRF protection: blocks link-local/cloud metadata, `devServer` loopback
 * self-calls, arbitrary LAN probing, and 3xx redirect hopping.
 */
function isPrivateOrMetadataHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h === "0.0.0.0" || h === "::1" || h === "::") return true;
  if (h.startsWith("::ffff:")) return true;
  if (h.startsWith("169.254.") || h.startsWith("fe80:") || h.includes("169.254.")) return true;
  if (h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h.includes(":") && (h.startsWith("fc") || h.startsWith("fd"))) return true;
  return false;
}

function isMetadataHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "0.0.0.0" ||
    h.startsWith("169.254.") ||
    h.startsWith("fe80:") ||
    h.startsWith("::ffff:a9fe:") ||
    h.startsWith("::ffff:0:0") ||
    h.includes("169.254.") ||
    h === "metadata.google.internal" ||
    h === "metadata"
  );
}

function isAllowedAiEndpointPath(pathname, method) {
  const p = String(pathname || "").toLowerCase();
  if (method === "GET") {
    return /\/models(?:\/|$)/.test(p) || /\/tags(?:\/|$)/.test(p);
  }
  return (
    /\/chat\/completions\/?$/.test(p) ||
    /\/completions\/?$/.test(p) ||
    /\/responses\/?$/.test(p) ||
    /\/messages\/?$/.test(p) ||
    /\/embeddings\/?$/.test(p) ||
    /\/audio\/(?:speech|transcriptions|translations)\/?$/.test(p) ||
    /\/images\/(?:generations|edits)\/?$/.test(p) ||
    /\/api\/(?:chat|generate)\/?$/.test(p)
  );
}

function validateProxyTarget(targetUrl, method, serverPort, loadUserSettingsRaw) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { ok: false, error: "Invalid target URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// URLs are allowed" };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");

  // Always block cloud metadata / link-local addresses
  if (isMetadataHost(host)) {
    return { ok: false, error: "Blocked metadata/link-local proxy target" };
  }

  // Always block proxying back into OpenVideo devServer itself (including IPv4-mapped IPv6 ::ffff:7f00:1)
  const isLoopback =
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host.startsWith("127.") ||
    host.startsWith("::ffff:7f");
  if (isLoopback && String(port) === String(serverPort || 4242)) {
    return { ok: false, error: "Blocked proxy target pointing at local OpenVideo server" };
  }

  if (!isAllowedAiEndpointPath(parsed.pathname, method)) {
    return { ok: false, error: `Unsupported AI proxy endpoint path (${method} ${parsed.pathname})` };
  }

  // For private/loopback targets, only allow if origin matches configured AI baseUrl or standard local LLM bridges
  if (isPrivateOrMetadataHost(host)) {
    const allowedLocalOrigins = new Set();
    try {
      const settings = typeof loadUserSettingsRaw === "function" ? loadUserSettingsRaw() : null;
      const candidates = [
        settings?.ai?.baseUrl,
        settings?.audio?.ttsBaseUrl,
        settings?.audio?.asrBaseUrl,
        process.env.OPENAI_BASE_URL,
      ].filter((u) => typeof u === "string" && u.trim());
      for (const c of candidates) {
        try {
          allowedLocalOrigins.add(new URL(c.trim()).origin.toLowerCase());
        } catch {
          // ignore invalid configured URL
        }
      }
    } catch {
      // ignore settings read errors
    }
    const standardLocalLlmPorts = new Set(["11434", "1234", "8317", "8000", "8080", "11435"]);
    const isStandardLoopbackLlm = isLoopback && standardLocalLlmPorts.has(String(port));
    if (!allowedLocalOrigins.has(parsed.origin.toLowerCase()) && !isStandardLoopbackLlm) {
      return {
        ok: false,
        error: "Blocked private/LAN proxy target (configure baseUrl in Settings to allow a custom local AI server)",
      };
    }
  }

  return { ok: true, parsed };
}

export async function handleAiProxyRoute(req, res, pathname, deps) {
  if (!(req.method === "POST" && pathname === "/api/ai/proxy")) return false;
  const { readJsonBody, sendJson, resolveCorsOrigin, serverPort, loadUserSettingsRaw } = deps;

  const body = await readJsonBody(req);
  const targetUrl = String(body.url || "");
  const method = body.method === "GET" ? "GET" : "POST";

  const check = validateProxyTarget(targetUrl, method, serverPort, loadUserSettingsRaw);
  if (!check.ok) {
    sendJson(res, 403, { error: check.error }, req);
    return true;
  }

  const headers = {};
  headers["Authorization"] = body.apiKey ? `Bearer ${body.apiKey}` : "Bearer local-bridge";
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
  }

  const proxyAbort = new AbortController();
  req.on("close", () => {
    if (!res.writableEnded) proxyAbort.abort();
  });

  const upstream = await fetch(check.parsed.toString(), {
    method,
    headers,
    body: method === "POST" ? JSON.stringify(body.payload ?? {}) : undefined,
    redirect: "error",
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
    return true;
  }

  const text = await upstream.text();
  res.writeHead(upstream.status, {
    "Content-Type": contentType,
    "Access-Control-Allow-Origin": resolveCorsOrigin(req),
    "Vary": "Origin",
    ...extraHeaders,
  });
  res.end(text);
  return true;
}
