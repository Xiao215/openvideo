/**
 * Modular route handler for `/api/ai/proxy` (JSON + SSE streaming pass-through).
 */
export async function handleAiProxyRoute(req, res, pathname, deps) {
  if (!(req.method === "POST" && pathname === "/api/ai/proxy")) return false;
  const { readJsonBody, sendJson, resolveCorsOrigin } = deps;

  const body = await readJsonBody(req);
  const targetUrl = String(body.url || "");
  const method = body.method === "GET" ? "GET" : "POST";
  if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
    sendJson(res, 400, { error: "Invalid target URL" });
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
