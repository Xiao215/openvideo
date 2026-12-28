import dns from "node:dns";
import net from "node:net";

const BLOCKED_METADATA_HOSTS = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "169.254.169.254",
  "fd00:ec2::254",
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const SENSITIVE_REDIRECT_HEADERS = [
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-api-key",
  "xi-api-key",
  "x-goog-api-key",
];

function makeError(message, statusCode = 403, code = "SSRF_BLOCKED") {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function parseIpv4Octets(ip) {
  const parts = String(ip || "").split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function classifyIpv4Octets([a, b, c, _d]) {
  if (a === 0) return "unspecified"; // 0.0.0.0/8
  if (a === 127) return "loopback"; // 127.0.0.0/8
  if (a === 169 && b === 254) return "link_local"; // 169.254.0.0/16 (incl. cloud metadata 169.254.169.254)
  if (a === 10) return "private"; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return "private"; // 172.16.0.0/12
  if (a === 192 && b === 168) return "private"; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return "cgnat"; // 100.64.0.0/10
  if (a === 192 && b === 0 && c === 0) return "reserved"; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return "reserved"; // 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return "reserved"; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return "reserved"; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return "reserved"; // 203.0.113.0/24
  if (a >= 224) return "reserved"; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return "public";
}

function parseIpv6Groups(rawIp) {
  const ip = String(rawIp || "").toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!ip || !ip.includes(":")) return null;

  let working = ip;
  let embeddedIpv4 = null;
  if (working.includes(".")) {
    const lastColon = working.lastIndexOf(":");
    if (lastColon === -1) return null;
    const v4Part = working.slice(lastColon + 1);
    const octets = parseIpv4Octets(v4Part);
    if (!octets) return null;
    embeddedIpv4 = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    working = working.slice(0, lastColon);
    if (working.endsWith(":")) {
      // e.g. "::127.0.0.1" -> working became ":" -> restore "::"
      working = `${working}:`;
    }
  }

  const dblParts = working.split("::");
  if (dblParts.length > 2) return null;

  const parseSide = (side) => {
    if (!side) return [];
    const segs = side.split(":");
    const nums = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      nums.push(Number.parseInt(seg, 16));
    }
    return nums;
  };

  const left = parseSide(dblParts[0]);
  if (!left) return null;

  let right = [];
  if (dblParts.length === 2) {
    const parsedRight = parseSide(dblParts[1]);
    if (!parsedRight) return null;
    right = parsedRight;
  }
  if (embeddedIpv4) {
    right = [...right, ...embeddedIpv4];
  }

  if (dblParts.length === 1) {
    const combined = [...left, ...right];
    return combined.length === 8 ? combined : null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function classifyIpv6Groups(g) {
  // :: (unspecified)
  if (g.every((x) => x === 0)) return "unspecified";

  // ::1 (loopback)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) {
    return "loopback";
  }

  // IPv4-mapped ::ffff:a.b.c.d
  const isV4Mapped =
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  // IPv4-compatible ::a.b.c.d (deprecated)
  const isV4Compat =
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  // IPv4-translated ::ffff:0:a.b.c.d
  const isV4Translated =
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0;
  // NAT64 well-known prefix 64:ff9b::/96
  const isNat64 =
    g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;

  if (isV4Mapped || isV4Compat || isV4Translated || isNat64) {
    const octets = [(g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff];
    return classifyIpv4Octets(octets);
  }

  // AWS EC2 IPv6 IMDS endpoint fd00:ec2::254
  if (
    g[0] === 0xfd00 &&
    g[1] === 0x0ec2 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0 &&
    g[6] === 0 &&
    g[7] === 0x0254
  ) {
    return "metadata";
  }

  // Link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfe80) return "link_local";

  // Unique Local Address fc00::/7 (fc00:: - fdff::)
  if ((g[0] & 0xfe00) === 0xfc00) return "ula";

  // Deprecated site-local fec0::/10
  if ((g[0] & 0xffc0) === 0xfec0) return "private";

  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return "reserved";

  // Documentation 2001:db8::/32
  if (g[0] === 0x2001 && g[1] === 0x0db8) return "reserved";

  // Teredo tunneling 2001:0000::/32
  if (g[0] === 0x2001 && g[1] === 0x0000) return "reserved";

  // 6to4 2002::/16 — check embedded IPv4 in g[1], g[2]
  if (g[0] === 0x2002) {
    const octets = [(g[1] >> 8) & 0xff, g[1] & 0xff, (g[2] >> 8) & 0xff, g[2] & 0xff];
    const v4Cat = classifyIpv4Octets(octets);
    if (v4Cat !== "public") return v4Cat;
  }

  return "public";
}

/**
 * Classify an IPv4 or IPv6 literal into one of:
 * "public" | "loopback" | "private" | "link_local" | "metadata" | "ula" | "cgnat" | "unspecified" | "reserved" | "invalid".
 */
export function classifyIpAddress(rawIp) {
  const cleaned = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!cleaned) return "invalid";
  const v4 = parseIpv4Octets(cleaned);
  if (v4) return classifyIpv4Octets(v4);
  const v6 = parseIpv6Groups(cleaned);
  if (v6) return classifyIpv6Groups(v6);
  return "invalid";
}

function assertIpAllowed(address, category, { allowLocalhost, port, selfPort }) {
  if (category === "public") return;

  if (category === "loopback") {
    if (Number.isFinite(selfPort) && port === selfPort) {
      throw makeError(
        `Blocked outbound target pointing at local OpenVideo server (port ${selfPort})`,
        403,
        "SSRF_SELF_PORT"
      );
    }
    if (!allowLocalhost) {
      throw makeError(`Blocked loopback outbound target (${address})`, 403, "SSRF_LOOPBACK");
    }
    return;
  }

  if (category === "unspecified") {
    if (Number.isFinite(selfPort) && port === selfPort) {
      throw makeError(
        `Blocked outbound target pointing at local OpenVideo server (port ${selfPort})`,
        403,
        "SSRF_SELF_PORT"
      );
    }
    throw makeError(`Blocked unspecified outbound address (${address})`, 403, "SSRF_UNSPECIFIED");
  }

  if (category === "link_local" || category === "metadata") {
    throw makeError(
      `Blocked link-local/cloud metadata target (${address})`,
      403,
      "SSRF_METADATA"
    );
  }

  throw makeError(
    `Blocked non-public outbound target (${address}, category=${category})`,
    403,
    "SSRF_PRIVATE_IP"
  );
}

/**
 * Validate and DNS-resolve an outbound URL against SSRF rules.
 *
 * Options:
 * - `allowLocalhost` (boolean, default false): allows loopback (`127.0.0.0/8`, `::1`, `localhost`)
 *   ONLY for explicit local provider endpoints (Ollama, local TTS/Whisper, local MCP) while STILL
 *   blocking OpenVideo's own API port, unspecified (`0.0.0.0`/`::`), cloud metadata, RFC1918, ULA, and CGNAT.
 * - `serverPort` (number, default `STUDIO_API_PORT || 4242`): OpenVideo API port that is ALWAYS blocked.
 * - `lookupFn` (function, default `dns.promises.lookup`): optional DNS resolver override for testing.
 */
export async function assertSafeOutboundUrl(rawUrl, opts = {}) {
  const s = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!s || /[\u0000-\u001f\u007f\s]/.test(s)) {
    throw makeError("Invalid outbound URL", 400, "INVALID_URL");
  }

  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw makeError("Invalid outbound URL", 400, "INVALID_URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw makeError("Only http:// and https:// URLs are allowed", 403, "SSRF_PROTOCOL");
  }

  if (parsed.username || parsed.password) {
    throw makeError("Outbound URLs with embedded credentials are not allowed", 403, "SSRF_CREDENTIALS");
  }

  const hostNoBrackets = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const hostNoZone = hostNoBrackets.split("%")[0];
  const hostNormalized = hostNoZone.replace(/\.+$/, "");
  if (!hostNormalized) {
    throw makeError("Invalid outbound URL host", 400, "INVALID_URL");
  }

  const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  const selfPort = Number(opts.serverPort ?? process.env.STUDIO_API_PORT ?? 4242);
  const allowLocalhost = Boolean(opts.allowLocalhost);
  const lookupFn = typeof opts.lookupFn === "function" ? opts.lookupFn : dns.promises.lookup;

  // Always block known cloud metadata hostnames before DNS resolution
  if (BLOCKED_METADATA_HOSTS.has(hostNormalized)) {
    throw makeError(`Blocked cloud metadata host (${hostNormalized})`, 403, "SSRF_METADATA");
  }

  // Handle direct IPv4 / IPv6 literals (WHATWG URL already canonicalizes hex/octal/decimal IPv4
  // and IPv4-mapped IPv6 forms into normalized strings)
  const ipVersion = net.isIP(hostNoZone);
  if (ipVersion === 4 || ipVersion === 6) {
    const category = classifyIpAddress(hostNoZone);
    if (category === "invalid") {
      throw makeError(`Invalid IP address (${hostNoZone})`, 400, "INVALID_URL");
    }
    assertIpAllowed(hostNoZone, category, { allowLocalhost, port, selfPort });
    return {
      url: parsed.toString(),
      parsed,
      port,
      isLoopback: category === "loopback",
      addresses: [{ address: hostNoZone, family: ipVersion, category }],
    };
  }

  // Explicitly guard localhost / *.localhost before DNS lookup
  const isLocalhostName =
    hostNormalized === "localhost" || hostNormalized.endsWith(".localhost");
  if (isLocalhostName) {
    if (Number.isFinite(selfPort) && port === selfPort) {
      throw makeError(
        `Blocked outbound target pointing at local OpenVideo server (port ${selfPort})`,
        403,
        "SSRF_SELF_PORT"
      );
    }
    if (!allowLocalhost) {
      throw makeError(`Blocked localhost outbound target (${hostNormalized})`, 403, "SSRF_LOOPBACK");
    }
  }

  // DNS resolution check across ALL returned A and AAAA records
  let records;
  try {
    records = await lookupFn(hostNormalized, { all: true, verbatim: true });
  } catch (dnsErr) {
    if (isLocalhostName && allowLocalhost) {
      return {
        url: parsed.toString(),
        parsed,
        port,
        isLoopback: true,
        addresses: [{ address: "127.0.0.1", family: 4, category: "loopback" }],
      };
    }
    const err = makeError(
      `DNS lookup failed for ${hostNormalized}: ${dnsErr instanceof Error ? dnsErr.message : String(dnsErr)}`,
      502,
      "DNS_LOOKUP_FAILED"
    );
    throw err;
  }

  const list = Array.isArray(records) ? records : records ? [records] : [];
  if (list.length === 0) {
    throw makeError(`DNS lookup returned no addresses for ${hostNormalized}`, 502, "DNS_LOOKUP_FAILED");
  }

  const classified = [];
  for (const rec of list) {
    const addr = String(rec?.address || "").trim();
    const category = classifyIpAddress(addr);
    if (category === "invalid") {
      throw makeError(`DNS resolved invalid IP for ${hostNormalized}`, 403, "SSRF_INVALID_IP");
    }
    assertIpAllowed(addr, category, { allowLocalhost, port, selfPort });
    classified.push({ address: addr, family: rec?.family || net.isIP(addr), category });
  }

  return {
    url: parsed.toString(),
    parsed,
    port,
    isLoopback: isLocalhostName || classified.some((a) => a.category === "loopback"),
    addresses: classified,
  };
}

/**
 * Read a fetch Response body into a Buffer while enforcing an upper byte cap.
 */
export async function readResponseBytes(res, maxBytes) {
  const cap = Number(maxBytes);
  const hasCap = Number.isFinite(cap) && cap > 0;
  if (hasCap) {
    const cl = Number(res.headers?.get?.("content-length") || 0);
    if (Number.isFinite(cl) && cl > cap) {
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
      throw makeError(
        `Response size (${cl} bytes) exceeds maximum allowed (${cap} bytes)`,
        413,
        "RESPONSE_TOO_LARGE"
      );
    }
  }

  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (hasCap && ab.byteLength > cap) {
      throw makeError(
        `Response body exceeded maximum allowed (${cap} bytes)`,
        413,
        "RESPONSE_TOO_LARGE"
      );
    }
    return Buffer.from(ab);
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (hasCap && total > cap) {
      try {
        await res.body.cancel?.();
      } catch {
        // ignore
      }
      throw makeError(
        `Response body exceeded maximum allowed (${cap} bytes)`,
        413,
        "RESPONSE_TOO_LARGE"
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Read a fetch Response body as UTF-8 text while enforcing an upper byte cap.
 */
export async function readResponseText(res, maxBytes) {
  const buf = await readResponseBytes(res, maxBytes);
  return buf.toString("utf8");
}

/**
 * Parse and validate an API provider base URL before appending endpoint paths.
 * Rejects non-http(s) protocols, embedded credentials, and any query (`?`) or fragment (`#`)
 * that could truncate or rewrite appended paths (e.g. `/v1/models`, `/voices`).
 */
export function parseSafeBaseUrl(rawUrl, defaultUrl = "") {
  const raw = String(rawUrl || defaultUrl || "").trim();
  if (!raw) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw makeError("Invalid base URL", 400, "INVALID_URL");
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw makeError("Invalid base URL", 400, "INVALID_URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw makeError("Only http:// and https:// base URLs are allowed", 403, "SSRF_PROTOCOL");
  }
  if (parsed.username || parsed.password) {
    throw makeError(
      "Base URLs with embedded credentials are not allowed",
      403,
      "SSRF_CREDENTIALS"
    );
  }
  if (parsed.search || parsed.hash || raw.includes("?") || raw.includes("#")) {
    throw makeError(
      "Base URL must not contain query parameters (?) or fragments (#)",
      400,
      "INVALID_BASE_URL"
    );
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  const base = `${parsed.origin}${pathname}`;
  return {
    parsed,
    origin: parsed.origin.toLowerCase(),
    pathname,
    base,
  };
}

function attachFinalUrl(res, finalUrl) {
  if (!finalUrl || res.url === finalUrl) return res;
  try {
    Object.defineProperty(res, "url", {
      value: finalUrl,
      enumerable: true,
      configurable: true,
    });
  } catch {
    // non-configurable response mock
  }
  return res;
}

function wrapResponseStream(res, { maxBytes, finalUrl, signal, onDone } = {}) {
  const cap = Number(maxBytes);
  const hasCap = Number.isFinite(cap) && cap > 0;
  if (hasCap) {
    const cl = Number(res.headers.get("content-length") || 0);
    if (Number.isFinite(cl) && cl > cap) {
      onDone?.();
      res.body?.cancel?.().catch(() => {});
      throw makeError(
        `Response size (${cl} bytes) exceeds maximum allowed (${cap} bytes)`,
        413,
        "RESPONSE_TOO_LARGE"
      );
    }
  }

  if (!res.body || NULL_BODY_STATUSES.has(res.status)) {
    onDone?.();
    return attachFinalUrl(res, finalUrl);
  }

  if (!hasCap && !onDone) {
    return attachFinalUrl(res, finalUrl);
  }

  let finished = false;
  let onAbort = null;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
      onAbort = null;
    }
    onDone?.();
  };

  let seen = 0;
  const limiter = new TransformStream({
    start(controller) {
      if (signal) {
        onAbort = () => {
          const reason =
            signal.reason instanceof Error
              ? signal.reason
              : makeError("Outbound response body timed out", 504, "ETIMEDOUT");
          finish();
          try {
            controller.error(reason);
          } catch {
            // stream already errored/closed
          }
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
    },
    transform(chunk, controller) {
      if (hasCap) {
        const len = chunk?.byteLength ?? chunk?.length ?? 0;
        seen += len;
        if (seen > cap) {
          finish();
          controller.error(
            makeError(
              `Response body exceeded maximum allowed (${cap} bytes)`,
              413,
              "RESPONSE_TOO_LARGE"
            )
          );
          return;
        }
      }
      controller.enqueue(chunk);
    },
    flush() {
      finish();
    },
    cancel() {
      finish();
    },
  });

  res.body.pipeTo(limiter.writable).then(finish, finish);
  const wrapped = new Response(limiter.readable, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers),
  });
  return attachFinalUrl(wrapped, finalUrl);
}

/**
 * SSRF-hardened fetch wrapper:
 * - Validates initial URL and EVERY redirect hop (max 5 redirects via `redirect: "manual"`).
 * - Strips sensitive auth headers across cross-origin redirects.
 * - Enforces configurable `timeoutMs` and `bodyTimeoutMs` (keeping the abort timer armed until the
 *   response body completes/errors/cancels, unless `bodyTimeoutMs: 0` is passed for SSE streams).
 * - Enforces optional `maxBytes` response body cap.
 */
export async function safeFetch(rawUrl, init = {}, opts = {}) {
  const {
    allowLocalhost = false,
    serverPort,
    lookupFn,
    maxRedirects = 5,
    timeoutMs = 30_000,
    bodyTimeoutMs,
    maxBytes,
    fetchImpl = globalThis.fetch,
    validateHop,
  } = opts;

  const assertOpts = { allowLocalhost, serverPort, lookupFn };

  let currentCheck = await assertSafeOutboundUrl(rawUrl, assertOpts);
  if (typeof validateHop === "function") {
    await validateHop(currentCheck, 0);
  }

  let currentUrl = currentCheck.url;
  let currentMethod = String(init.method || "GET").toUpperCase();
  let currentBody = init.body;
  let currentHeaders = new Headers(init.headers || {});

  const timeoutController = new AbortController();
  const externalSignal = init.signal;

  let combinedSignal = timeoutController.signal;
  let onExternalAbort = null;
  if (externalSignal) {
    if (typeof AbortSignal.any === "function") {
      combinedSignal = AbortSignal.any([externalSignal, timeoutController.signal]);
    } else {
      onExternalAbort = () => {
        timeoutController.abort(externalSignal.reason || new Error("Request aborted"));
      };
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
  }

  let timer = null;
  const armTimer = (ms) => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (Number.isFinite(ms) && ms > 0) {
      timer = setTimeout(() => {
        timeoutController.abort(
          makeError(`Outbound request timed out after ${ms}ms`, 504, "ETIMEDOUT")
        );
      }, ms);
    }
  };
  armTimer(timeoutMs);

  let cleaned = false;
  const cleanupTimers = () => {
    if (cleaned) return;
    cleaned = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener("abort", onExternalAbort);
      onExternalAbort = null;
    }
  };

  let handedOffToBody = false;
  const finalizeResponse = (res) => {
    const effectiveBodyTimeout = bodyTimeoutMs === undefined ? timeoutMs : bodyTimeoutMs;
    const keepBodyTimer =
      Number.isFinite(effectiveBodyTimeout) &&
      effectiveBodyTimeout > 0 &&
      Boolean(res.body) &&
      !NULL_BODY_STATUSES.has(res.status);

    if (!keepBodyTimer) {
      cleanupTimers();
      return wrapResponseStream(res, { maxBytes, finalUrl: currentUrl });
    }

    if (bodyTimeoutMs !== undefined && bodyTimeoutMs !== timeoutMs) {
      armTimer(effectiveBodyTimeout);
    }
    handedOffToBody = true;
    return wrapResponseStream(res, {
      maxBytes,
      finalUrl: currentUrl,
      signal: combinedSignal,
      onDone: cleanupTimers,
    });
  };

  try {
    let hops = 0;
    while (true) {
      const { signal: _origSignal, redirect: _origRedirect, ...restInit } = init;
      const res = await fetchImpl(currentUrl, {
        ...restInit,
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody,
        redirect: "manual",
        signal: combinedSignal,
      });

      if (REDIRECT_STATUSES.has(res.status)) {
        const location = res.headers.get("location");
        if (!location) {
          return finalizeResponse(res);
        }
        // Drain/cancel redirect response body before hopping
        res.body?.cancel?.().catch(() => {});

        hops += 1;
        if (hops > maxRedirects) {
          throw makeError(`Too many redirects (exceeded limit of ${maxRedirects})`, 502, "TOO_MANY_REDIRECTS");
        }

        let resolvedNext;
        try {
          resolvedNext = new URL(location, currentUrl).toString();
        } catch {
          throw makeError("Invalid redirect Location URL", 403, "SSRF_INVALID_REDIRECT");
        }

        const prevOrigin = currentCheck.parsed.origin;
        currentCheck = await assertSafeOutboundUrl(resolvedNext, assertOpts);
        if (typeof validateHop === "function") {
          await validateHop(currentCheck, hops);
        }
        currentUrl = currentCheck.url;

        // Strip sensitive credentials if redirect crosses origin boundary
        if (currentCheck.parsed.origin !== prevOrigin) {
          const nextHeaders = new Headers(currentHeaders);
          for (const h of SENSITIVE_REDIRECT_HEADERS) nextHeaders.delete(h);
          currentHeaders = nextHeaders;
        }

        // Standard HTTP redirect semantics for 303 or POST -> 301/302
        if (
          res.status === 303 ||
          ((res.status === 301 || res.status === 302) && currentMethod === "POST")
        ) {
          currentMethod = "GET";
          currentBody = undefined;
          const nextHeaders = new Headers(currentHeaders);
          nextHeaders.delete("content-type");
          nextHeaders.delete("content-length");
          currentHeaders = nextHeaders;
        }
        continue;
      }

      return finalizeResponse(res);
    }
  } finally {
    if (!handedOffToBody) {
      cleanupTimers();
    }
  }
}
