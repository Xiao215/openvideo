import { assertSafeOutboundUrl, readResponseText, safeFetch } from "../safeFetch.mjs";

const AI_PROXY_TIMEOUT_MS = 120_000;
const AI_PROXY_MAX_NON_STREAM_BYTES = 16 * 1024 * 1024;
const STANDARD_LOCAL_LLM_PORTS = new Set([
  "11434",
  "1234",
  "8317",
  "8000",
  "8080",
  "8787",
  "8880",
  "11435",
]);

/**
 * Modular route handler for `/api/ai/proxy` (JSON + SSE streaming pass-through).
 * Includes DNS-resolved SSRF protection via `safeFetch`: blocks link-local/cloud metadata,
 * RFC1918/ULA/CGNAT, `devServer` loopback self-calls, and malicious redirect hops.
 */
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

function collectAllowedLocalOrigins(loadUserSettingsRaw) {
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
  return allowedLocalOrigins;
}

function assertAiProxyPolicy(check, method, allowedLocalOrigins) {
  if (!isAllowedAiEndpointPath(check.parsed.pathname, method)) {
    const err = new Error(`Unsupported AI proxy endpoint path (${method} ${check.parsed.pathname})`);
    err.statusCode = 403;
    throw err;
  }

  // For loopback targets (already checked against self-port by assertSafeOutboundUrl),
  // require either an explicitly configured local origin in Settings or a standard local LLM bridge port.
  if (check.isLoopback) {
    const isStandardPort = STANDARD_LOCAL_LLM_PORTS.has(String(check.port));
    if (!allowedLocalOrigins.has(check.parsed.origin.toLowerCase()) && !isStandardPort) {
      const err = new Error(
        "Blocked private/local proxy target (configure baseUrl in Settings to allow a custom local AI server)"
      );
      err.statusCode = 403;
      throw err;
    }
  }
}

export async function handleAiProxyRoute(req, res, pathname, deps) {
  if (!(req.method === "POST" && pathname === "/api/ai/proxy")) return false;
  const { readJsonBody, sendJson, resolveCorsOrigin, serverPort, loadUserSettingsRaw } = deps;

  const body = await readJsonBody(req);
  const targetUrl = String(body.url || "");
  const method = body.method === "GET" ? "GET" : "POST";
  const isPassiveProbe = method === "GET" && body.probe === true;

  const allowedLocalOrigins = collectAllowedLocalOrigins(loadUserSettingsRaw);
  let check;
  try {
    check = await assertSafeOutboundUrl(targetUrl, {
      allowLocalhost: true,
      serverPort,
    });
    assertAiProxyPolicy(check, method, allowedLocalOrigins);
  } catch (err) {
    const status = err?.statusCode === 502 ? 502 : 403;
    sendJson(res, status, { error: err instanceof Error ? err.message : String(err) }, req);
    return true;
  }

  const headers = {};
  headers["Authorization"] = body.apiKey ? `Bearer ${body.apiKey}` : "Bearer local-bridge";
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
  }

  const proxyAbort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) proxyAbort.abort();
  });

  let upstream;
  try {
    upstream = await safeFetch(
      check.url,
      {
        method,
        headers,
        body: method === "POST" ? JSON.stringify(body.payload ?? {}) : undefined,
        signal: proxyAbort.signal,
      },
      {
        allowLocalhost: true,
        serverPort,
        maxRedirects: 5,
        timeoutMs: AI_PROXY_TIMEOUT_MS,
        bodyTimeoutMs: 0,
        validateHop: (hopCheck, hopIdx) => {
          if (hopIdx > 0) {
            assertAiProxyPolicy(hopCheck, method, allowedLocalOrigins);
          }
        },
      }
    );
  } catch (err) {
    if (proxyAbort.signal.aborted && (res.writableEnded || res.destroyed)) return true;
    const status = typeof err?.statusCode === "number" ? err.statusCode : 502;
    const message = err instanceof Error ? err.message : String(err);
    // Passive /models discovery probes should never spam 502 console errors when no local LLM is running;
    // still enforce strict 403 for any SSRF/policy violation on redirect hops.
    if (isPassiveProbe && status !== 403) {
      sendJson(res, 200, { data: [], reachable: false, error: message }, req);
      return true;
    }
    sendJson(res, status, { error: message }, req);
    return true;
  }

  const contentType = upstream.headers.get("content-type") || "application/json";
  const extraHeaders = {};
  const openaiModel = upstream.headers.get("openai-model");
  const xModel = upstream.headers.get("x-model");
  if (openaiModel) extraHeaders["openai-model"] = openaiModel;
  if (xModel) extraHeaders["x-model"] = xModel;

  if (isPassiveProbe && !upstream.ok) {
    sendJson(res, 200, { data: [], reachable: false, upstreamStatus: upstream.status }, req);
    return true;
  }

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

  let text;
  try {
    text = await readResponseText(upstream, AI_PROXY_MAX_NON_STREAM_BYTES);
  } catch (err) {
    const status = typeof err?.statusCode === "number" ? err.statusCode : 502;
    sendJson(res, status, { error: err instanceof Error ? err.message : String(err) }, req);
    return true;
  }
  if (isPassiveProbe && !upstream.ok) {
    sendJson(res, 200, { data: [], reachable: false, upstreamStatus: upstream.status }, req);
    return true;
  }
  res.writeHead(upstream.status, {
    "Content-Type": contentType,
    "Access-Control-Allow-Origin": resolveCorsOrigin(req),
    "Vary": "Origin",
    ...extraHeaders,
  });
  res.end(text);
  return true;
}
