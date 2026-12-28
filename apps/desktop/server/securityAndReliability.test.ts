import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "./jsonAtomic.mjs";
import { renderOAuthCallbackHtml } from "./googleOAuth.mjs";
import { handleConnectorRoutes } from "./routes/connectorRoutes.mjs";
import { assertSafeOutboundUrl, parseSafeBaseUrl, safeFetch } from "./safeFetch.mjs";
import { probeTtsProvider, resolveSafeTtsBaseUrl } from "./ttsSynth.mjs";
import { isRenderLocked, tryAcquireRenderLock, withProjectLock } from "./projectLock.mjs";
import {
  MAX_REVIEW_FRAMES_PER_REQUEST,
  MAX_REVIEW_FRAME_BYTES,
} from "./routes/projectStateRoutes.mjs";
import {
  evictMapCache,
  getMapSnapshotPng,
  parseCoordinate,
  resolveMapSnapshotParams,
} from "./mapSnapshot.mjs";
import {
  alignWordsToWindows,
  buildWhisperTranscriptionUrl,
  hasUsableWhisperEndpoint,
  normalizeWhisperWords,
  parseGeminiTranscriptJson,
  resolveGeminiTranscribeConfig,
  transcribeMediaAsset,
} from "./transcribeAudio.mjs";
import { synthesizeTravelScoreWav } from "./synthScore.mjs";
import { synthesizeMotionSfxWav } from "./synthDocumentarySfx.mjs";
import { synthesizeSfxTrack } from "./sfxSynth.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_SERVER_PATH = path.join(__dirname, "devServer.mjs");

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => {
        if (addr && typeof addr === "object") resolve(addr.port);
        else reject(new Error("Could not allocate ephemeral port"));
      });
    });
    srv.on("error", reject);
  });
}

function rawHttpRequest({
  port,
  method = "GET",
  reqPath = "/api/health",
  headers = {},
  body,
}: {
  port: number;
  method?: string;
  reqPath?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe("Security & Reliability Backend Suite", () => {
  let port = 0;
  let serverProc: ChildProcess | null = null;
  let tmpRoot = "";
  let fakeHome = "";
  let sampleProjectDir = "";
  let sampleMediaPath = "";

  beforeAll(async () => {
    port = await findFreePort();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-sec-test-"));
    fakeHome = path.join(tmpRoot, "home");
    fs.mkdirSync(fakeHome, { recursive: true });

    // Seed a fake project in tmpRoot (inside os.tmpdir(), allowed by isAllowedProjectDir)
    sampleProjectDir = path.join(tmpRoot, "demo.vproj");
    fs.mkdirSync(path.join(sampleProjectDir, "uploads"), { recursive: true });
    writeJsonAtomic(path.join(sampleProjectDir, "project.json"), {
      version: 1,
      id: "proj_sec_test",
      name: "Security Test",
      root_dir: path.join(sampleProjectDir, "uploads"),
      project_dir: sampleProjectDir,
      assets: [],
      branches: {
        main: {
          id: "tl-main",
          name: "main",
          width: 1920,
          height: 1080,
          fps: 30,
          video_clips: [],
          audio_clips: [],
          overlays: [],
          markers: [],
        },
      },
      active_branch: "main",
    });

    // Seed a deterministic 26-byte media file (".srt" is in ALLOWED_MEDIA_EXTENSIONS)
    sampleMediaPath = path.join(sampleProjectDir, "uploads", "alphabet.srt");
    fs.writeFileSync(sampleMediaPath, "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "utf8");

    // Seed secret connector file in fakeHome/.cutgraph/connectors.json
    const cutgraphDir = path.join(fakeHome, ".cutgraph");
    writeJsonAtomic(
      path.join(cutgraphDir, "connectors.json"),
      {
        connectors: [
          {
            id: "gdrive",
            name: "Google Drive",
            kind: "gdrive",
            description: "Drive",
            enabled: true,
            mcpUrl: "",
            authToken: "ya29.super-secret-access-token",
            refreshToken: "1//super-secret-refresh-token",
            expiresAt: Date.now() + 3600_000,
            accountEmail: "creator@example.com",
            tools: [],
            status: "connected",
          },
        ],
      },
      { mode: 0o600, dirMode: 0o700 }
    );

    serverProc = spawn(process.execPath, [DEV_SERVER_PATH], {
      env: {
        ...process.env,
        STUDIO_API_PORT: String(port),
        HOME: fakeHome,
        USERPROFILE: fakeHome,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    // Wait for server readiness
    const deadline = Date.now() + 10_000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const res = await rawHttpRequest({
          port,
          reqPath: "/api/health",
          headers: { Host: `127.0.0.1:${port}` },
        });
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!ready) throw new Error("Test devServer did not start in time");
  }, 20_000);

  afterAll(async () => {
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((resolve) => {
        serverProc?.once("exit", resolve);
        setTimeout(resolve, 2000);
      });
    }
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("blocks DNS rebinding via Host header validation", async () => {
    const evil = await rawHttpRequest({
      port,
      reqPath: "/api/health",
      headers: { Host: `attacker.com:${port}` },
    });
    expect(evil.status).toBe(403);

    const local = await rawHttpRequest({
      port,
      reqPath: "/api/health",
      headers: { Host: `localhost:${port}` },
    });
    expect(local.status).toBe(200);

    const ipv6 = await rawHttpRequest({
      port,
      reqPath: "/api/health",
      headers: { Host: `[::1]:${port}` },
    });
    expect(ipv6.status).toBe(200);
  });

  it("blocks cross-origin and cross-site CSRF requests while allowing Studio/Tauri origins", async () => {
    const evilOrigin = await rawHttpRequest({
      port,
      reqPath: "/api/settings",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "https://evil.example",
      },
    });
    expect(evilOrigin.status).toBe(403);

    const crossSiteNoOrigin = await rawHttpRequest({
      port,
      reqPath: "/api/settings",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(crossSiteNoOrigin.status).toBe(403);

    const tauriAllowed = await rawHttpRequest({
      port,
      reqPath: "/api/health",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "tauri://localhost",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(tauriAllowed.status).toBe(200);
    expect(tauriAllowed.headers["access-control-allow-origin"]).toBe("tauri://localhost");
  });

  it("enforces Content-Type: application/json on JSON POST routes while allowing empty-body POSTs", async () => {
    const textPlain = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/cache/clear",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "text/plain",
      },
      body: JSON.stringify({ projectDir: "" }),
    });
    expect(textPlain.status).toBe(415);

    const formEncoded = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/cache/clear",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "projectDir=/tmp",
    });
    expect(formEncoded.status).toBe(415);

    const emptyPost = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/cache/clear",
      headers: {
        Host: `127.0.0.1:${port}`,
      },
    });
    expect(emptyPost.status).toBe(200);
  });

  it("escapes XSS, sets strict CSP, and avoids wildcard postMessage in OAuth callback", async () => {
    const xssPayload = `</script><img src=x onerror=alert(1)>`;
    const cbRes = await rawHttpRequest({
      port,
      method: "GET",
      reqPath: `/api/oauth/google/callback?error=${encodeURIComponent(xssPayload)}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(cbRes.status).toBe(400);
    expect(String(cbRes.headers["content-security-policy"] || "")).toContain("default-src 'none'");
    const html = cbRes.body.toString("utf8");
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).not.toContain("</script><img");
    expect(html).toContain("&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("\\u003c/script\\u003e\\u003cimg src=x onerror=alert(1)\\u003e");
    expect(html).not.toContain(', "*")');
    expect(html).toContain('"http://localhost:1425"');

    // Verify OAuth state preserves the initiating Studio Origin
    await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/oauth/google/config",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ clientId: "test-client.apps.googleusercontent.com" }),
    });
    const startRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/oauth/google/start",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "http://127.0.0.1:1425",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ kind: "gdrive" }),
    });
    expect(startRes.status).toBe(200);
    const startJson = JSON.parse(startRes.body.toString("utf8"));
    expect(startJson.state).toBeTruthy();

    const declineRes = await rawHttpRequest({
      port,
      method: "GET",
      reqPath: `/api/oauth/google/callback?state=${encodeURIComponent(startJson.state)}&error=access_denied`,
      headers: {
        Host: `127.0.0.1:${port}`,
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(declineRes.status).toBe(400);
    expect(declineRes.body.toString("utf8")).toContain('"http://127.0.0.1:1425"');

    const directHtml = renderOAuthCallbackHtml({
      ok: true,
      connectorKind: "gdrive",
      email: `<b>user&@example.com</b>`,
      error: "",
      targetOrigin: "http://localhost:1425",
      nonce: "abc123",
    });
    expect(directHtml).toContain("&lt;b&gt;user&amp;@example.com&lt;/b&gt;");
    expect(directHtml).toContain("\\u003cb\\u003euser\\u0026@example.com\\u003c/b\\u003e");
    expect(directHtml).toContain('nonce="abc123"');
    expect(directHtml).not.toContain(', "*")');
  });

  it("enforces path validation across settings, cache, uploads, audio, resources, contact-sheet, connectors & exports", async () => {
    const jsonPost = (reqPath: string, payload: unknown) =>
      rawHttpRequest({
        port,
        method: "POST",
        reqPath,
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

    expect((await jsonPost("/api/cache/clear", { projectDir: "/etc" })).status).toBe(403);
    expect(
      (
        await rawHttpRequest({
          port,
          reqPath: "/api/cache/stats?projectDir=/etc",
          headers: { Host: `127.0.0.1:${port}` },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await rawHttpRequest({
          port,
          reqPath: "/api/settings?projectDir=/etc",
          headers: { Host: `127.0.0.1:${port}` },
        })
      ).status
    ).toBe(403);
    expect((await jsonPost("/api/project/upload", { projectDir: "/etc", filename: "a.txt", base64: "" })).status).toBe(403);
    expect((await jsonPost("/api/audio/tts", { projectDir: "/etc", segments: [] })).status).toBe(403);
    expect((await jsonPost("/api/audio/transcribe", { projectDir: "/etc", assetId: "a01" })).status).toBe(403);
    expect((await jsonPost("/api/resources/import", { projectDir: "/etc", url: "https://example.com/a.mp4" })).status).toBe(403);
    expect((await jsonPost("/api/media/contact-sheet", { projectDir: "/etc", assetId: "v01" })).status).toBe(403);
    expect((await jsonPost("/api/connectors/gdrive/import", { projectDir: "/etc", query: "test" })).status).toBe(403);

    // Export validation: traversal, sensitive path, and bad extension
    expect(
      (await jsonPost("/api/render", { projectDir: sampleProjectDir, exportDir: "/etc" })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/render", { projectDir: sampleProjectDir, outPath: `${sampleProjectDir}/../escape.mp4` })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/render", { projectDir: sampleProjectDir, outPath: `${sampleProjectDir}/exports/bad.sh` })).status
    ).toBe(400);
    expect(
      (await jsonPost("/api/export-fcpxml", { projectDir: sampleProjectDir, outPath: `${sampleProjectDir}/exports/bad.txt` })).status
    ).toBe(400);

    // ~/.cutgraph and ~/.openvideo blocked on /api/media with CORS headers on error responses
    const cutgraphRead = await rawHttpRequest({
      port,
      reqPath: `/api/media?path=${encodeURIComponent(path.join(fakeHome, ".cutgraph", "connectors.json"))}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "tauri://localhost",
      },
    });
    expect(cutgraphRead.status).toBe(403);
    expect(cutgraphRead.headers["access-control-allow-origin"]).toBe("tauri://localhost");
    expect(cutgraphRead.headers["vary"]).toBe("Origin");
  });

  it("redacts connector tokens from GET /api/connectors and preserves saved secrets on save", async () => {
    const getRes = await rawHttpRequest({
      port,
      reqPath: "/api/connectors",
      headers: { Host: `127.0.0.1:${port}` },
    });
    expect(getRes.status).toBe(200);
    const parsed = JSON.parse(getRes.body.toString("utf8"));
    const gdrive = parsed.connectors.find((c: { id: string }) => c.id === "gdrive");
    expect(gdrive).toBeTruthy();
    expect(gdrive.status).toBe("connected");
    expect(gdrive.accountEmail).toBe("creator@example.com");
    expect(gdrive.authToken).toBe("");
    expect(gdrive.refreshToken).toBeUndefined();
    expect(gdrive.hasAuthToken).toBe(true);

    // Re-saving redacted payload must preserve the stored tokens on disk
    const saveRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/connectors/save",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ connectors: parsed.connectors }),
    });
    expect(saveRes.status).toBe(200);
    const saveJson = JSON.parse(saveRes.body.toString("utf8"));
    expect(saveJson.connectors[0].authToken).toBe("");
    expect(saveJson.connectors[0].refreshToken).toBeUndefined();

    const onDisk = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".cutgraph", "connectors.json"), "utf8")
    );
    expect(onDisk.connectors[0].authToken).toBe("ya29.super-secret-access-token");
    expect(onDisk.connectors[0].refreshToken).toBe("1//super-secret-refresh-token");
  });

  it("handles RFC 9110 suffix ranges and over-range end clamping on /api/media", async () => {
    const suffixRes = await rawHttpRequest({
      port,
      reqPath: `/api/media?path=${encodeURIComponent(sampleMediaPath)}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        Range: "bytes=-5",
      },
    });
    expect(suffixRes.status).toBe(206);
    expect(suffixRes.headers["content-range"]).toBe("bytes 21-25/26");
    expect(suffixRes.body.toString("utf8")).toBe("VWXYZ");

    const clampedRes = await rawHttpRequest({
      port,
      reqPath: `/api/media?path=${encodeURIComponent(sampleMediaPath)}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        Range: "bytes=20-9999",
      },
    });
    expect(clampedRes.status).toBe(206);
    expect(clampedRes.headers["content-range"]).toBe("bytes 20-25/26");
    expect(clampedRes.body.toString("utf8")).toBe("UVWXYZ");

    const invalidRes = await rawHttpRequest({
      port,
      reqPath: `/api/media?path=${encodeURIComponent(sampleMediaPath)}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        Range: "bytes=999-1000",
      },
    });
    expect(invalidRes.status).toBe(416);
    expect(invalidRes.headers["content-range"]).toBe("bytes */26");

    const zeroSuffixRes = await rawHttpRequest({
      port,
      reqPath: `/api/media?path=${encodeURIComponent(sampleMediaPath)}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        Range: "bytes=-0",
      },
    });
    expect(zeroSuffixRes.status).toBe(416);
  });

  it("writeJsonAtomic strips lone surrogates and sets 0o700/0o600 permissions", () => {
    const secretDir = path.join(tmpRoot, "perm-check");
    const secretFile = path.join(secretDir, "secret.json");
    writeJsonAtomic(secretFile, { msg: "ok\uD800broken" }, { mode: 0o600, dirMode: 0o700 });
    const parsed = JSON.parse(fs.readFileSync(secretFile, "utf8"));
    expect(parsed.msg).toBe("okbroken");
    if (process.platform !== "win32") {
      expect(fs.statSync(secretDir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(secretFile).mode & 0o777).toBe(0o600);
    }
  });

  it("assertSafeOutboundUrl blocks loopback, metadata, RFC1918, ULA, CGNAT, IPv4-mapped IPv6, and self-port", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
    const evilDnsMeta = async () => [{ address: "169.254.169.254", family: 4 }];
    const evilDnsPrivate = async () => [{ address: "10.0.0.42", family: 4 }];
    const evilDnsLoopback = async () => [{ address: "127.0.0.1", family: 4 }];
    const evilDnsV6Meta = async () => [{ address: "fd00:ec2::254", family: 6 }];

    // Public URL succeeds
    const ok = await assertSafeOutboundUrl("https://example.com/media.mp4", {
      allowLocalhost: false,
      serverPort: 4242,
      lookupFn: publicDns,
    });
    expect(ok.url).toBe("https://example.com/media.mp4");

    // Loopback, metadata, RFC1918, ULA, CGNAT, unspecified, hex/octal/decimal tricks blocked by default
    const alwaysBlockedUrls = [
      "http://169.254.169.254/latest/meta-data/",
      "http://[fd00:ec2::254]/latest/meta-data/",
      "http://[::ffff:169.254.169.254]/v1/models",
      "http://[fe80::1]/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://10.0.0.1/internal",
      "http://172.16.5.4/internal",
      "http://192.168.1.1/admin",
      "http://100.64.0.1/cgnat",
      "http://[fc00::1]/ula",
      "http://[fd12:3456::1]/ula",
      "http://0.0.0.0:4242/api/health",
      "http://0.0.0.0:8080/v1/models",
      "http://[::]:4242/api/health",
      "http://0xa9fea9fe/latest/meta-data/",
      "http://user:pass@example.com/file.mp4",
      "file:///etc/passwd",
    ];
    for (const u of alwaysBlockedUrls) {
      await expect(
        assertSafeOutboundUrl(u, { allowLocalhost: false, serverPort: 4242, lookupFn: publicDns })
      ).rejects.toThrow();
      await expect(
        assertSafeOutboundUrl(u, { allowLocalhost: true, serverPort: 4242, lookupFn: publicDns })
      ).rejects.toThrow();
    }

    // Loopback literals & obfuscations blocked when allowLocalhost is false
    const loopbackUrls = [
      "http://127.0.0.1:11434/v1/models",
      "http://localhost:8787/v1/models",
      "http://[::1]:11434/v1/models",
      "http://[::ffff:127.0.0.1]:11434/v1/models",
      "http://0x7f000001:11434/v1/models",
      "http://2130706433:11434/v1/models",
      "http://0177.0.0.1:11434/v1/models",
    ];
    for (const u of loopbackUrls) {
      await expect(
        assertSafeOutboundUrl(u, { allowLocalhost: false, serverPort: 4242, lookupFn: evilDnsLoopback })
      ).rejects.toThrow(/Blocked/i);
    }

    // Self-port (4242) ALWAYS blocked even when allowLocalhost is true
    const selfPortUrls = [
      "http://127.0.0.1:4242/api/health",
      "http://localhost:4242/api/health",
      "http://[::1]:4242/api/health",
      "http://[::ffff:127.0.0.1]:4242/v1/models",
      "http://0.0.0.0:4242/api/health",
    ];
    for (const u of selfPortUrls) {
      await expect(
        assertSafeOutboundUrl(u, { allowLocalhost: true, serverPort: 4242, lookupFn: evilDnsLoopback })
      ).rejects.toThrow(/OpenVideo server|unspecified/i);
    }

    // Explicit local provider ports allowed when allowLocalhost is true
    for (const u of [
      "http://127.0.0.1:11434/v1/chat/completions",
      "http://localhost:8787/v1/models",
      "http://[::1]:8880/v1/audio/speech",
    ]) {
      const checked = await assertSafeOutboundUrl(u, {
        allowLocalhost: true,
        serverPort: 4242,
        lookupFn: evilDnsLoopback,
      });
      expect(checked.isLoopback).toBe(true);
    }

    // DNS-resolved rebinding / private / metadata hostnames are blocked
    await expect(
      assertSafeOutboundUrl("https://rebind-meta.example/img.jpg", {
        allowLocalhost: false,
        lookupFn: evilDnsMeta,
      })
    ).rejects.toThrow(/metadata|link-local/i);
    await expect(
      assertSafeOutboundUrl("https://rebind-lan.example/img.jpg", {
        allowLocalhost: true,
        lookupFn: evilDnsPrivate,
      })
    ).rejects.toThrow(/non-public/i);
    await expect(
      assertSafeOutboundUrl("https://rebind-v6.example/img.jpg", {
        allowLocalhost: true,
        lookupFn: evilDnsV6Meta,
      })
    ).rejects.toThrow(/metadata|link-local/i);
    await expect(
      assertSafeOutboundUrl("https://rebind-local.example:4242/v1/models", {
        allowLocalhost: true,
        serverPort: 4242,
        lookupFn: evilDnsLoopback,
      })
    ).rejects.toThrow(/OpenVideo server/i);
  });

  it("safeFetch blocks malicious redirects to metadata/self-port, enforces hop limit, and enforces maxBytes", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

    // 1. Live local HTTP redirect server -> cloud metadata hop must be blocked
    const redirectPort = await findFreePort();
    let seenMeta = false;
    const redirectSrv = http.createServer((req, res) => {
      if (req.url === "/hop-to-meta") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/hop-to-self") {
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/api/health` });
        res.end();
        return;
      }
      if (req.url === "/big") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("A".repeat(4096));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((resolve) => redirectSrv.listen(redirectPort, "127.0.0.1", resolve));

    try {
      await expect(
        safeFetch(
          `http://127.0.0.1:${redirectPort}/hop-to-meta`,
          {},
          { allowLocalhost: true, serverPort: port }
        )
      ).rejects.toThrow(/metadata|link-local/i);

      await expect(
        safeFetch(
          `http://127.0.0.1:${redirectPort}/hop-to-self`,
          {},
          { allowLocalhost: true, serverPort: port }
        )
      ).rejects.toThrow(/OpenVideo server/i);

      // maxBytes cap rejects oversized responses even without Content-Length or with Content-Length
      await expect(
        (async () => {
          const r = await safeFetch(
            `http://127.0.0.1:${redirectPort}/big`,
            {},
            { allowLocalhost: true, serverPort: port, maxBytes: 1024 }
          );
          return r.text();
        })()
      ).rejects.toThrow(/exceeds|exceeded/i);
      expect(seenMeta).toBe(false);
    } finally {
      await new Promise<void>((resolve) => redirectSrv.close(() => resolve()));
    }

    // 2. Mock fetchImpl verifying max 5 redirect hops
    let callCount = 0;
    const loopFetch = async (u: string) => {
      callCount += 1;
      return new Response(null, {
        status: 302,
        headers: { Location: `https://example.com/step/${callCount}` },
      });
    };
    await expect(
      safeFetch(
        "https://example.com/start",
        {},
        { allowLocalhost: false, lookupFn: publicDns, fetchImpl: loopFetch, maxRedirects: 5 }
      )
    ).rejects.toThrow(/Too many redirects/i);
    expect(callCount).toBe(6);
  });

  it("blocks SSRF across /api/ai/proxy, /api/resources/import, /api/reference/analyze, /api/audio/url & /api/mcp/test", async () => {
    const jsonPost = (reqPath: string, payload: unknown) =>
      rawHttpRequest({
        port,
        method: "POST",
        reqPath,
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

    // AI Proxy SSRF matrix
    expect((await jsonPost("/api/ai/proxy", { url: "http://169.254.169.254/latest/meta-data/", method: "GET" })).status).toBe(403);
    expect((await jsonPost("/api/ai/proxy", { url: "http://[::ffff:169.254.169.254]/v1/models", method: "GET" })).status).toBe(403);
    expect((await jsonPost("/api/ai/proxy", { url: "http://[fd00:ec2::254]/v1/models", method: "GET" })).status).toBe(403);
    expect((await jsonPost("/api/ai/proxy", { url: "http://10.0.0.1/v1/models", method: "GET" })).status).toBe(403);
    expect((await jsonPost("/api/ai/proxy", { url: `http://127.0.0.1:${port}/v1/models`, method: "GET" })).status).toBe(403);
    expect((await jsonPost("/api/ai/proxy", { url: `http://[::ffff:127.0.0.1]:${port}/v1/models`, method: "GET" })).status).toBe(403);

    // Resource import & reference analyze & audio URL block localhost and metadata
    expect(
      (await jsonPost("/api/resources/import", { projectDir: sampleProjectDir, url: "http://127.0.0.1:11434/v1/models" })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/resources/import", { projectDir: sampleProjectDir, url: "http://169.254.169.254/latest/meta-data/" })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/reference/analyze", { url: "http://169.254.169.254/latest/meta-data/" })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/reference/analyze", { url: `http://127.0.0.1:${port}/api/health` })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/audio/url", { projectDir: sampleProjectDir, url: "http://169.254.169.254/a.mp3" })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/audio/url", { projectDir: sampleProjectDir, url: `http://127.0.0.1:${port}/api/health` })).status
    ).toBe(403);

    // MCP test blocks cloud metadata and self-port
    expect(
      (await jsonPost("/api/mcp/test", { mcpUrl: "http://169.254.169.254/mcp" })).status
    ).toBe(403);
    expect(
      (await jsonPost("/api/mcp/test", { mcpUrl: `http://127.0.0.1:${port}/api/health` })).status
    ).toBe(403);
  });

  it("withProjectLock serializes concurrent read-modify-write mutations without losing updates and tryAcquireRenderLock enforces exclusivity", async () => {
    const lockProjDir = path.join(tmpRoot, "lock-test.vproj");
    fs.mkdirSync(lockProjDir, { recursive: true });
    const symlinkProjDir = path.join(tmpRoot, "lock-test-link.vproj");
    fs.symlinkSync(lockProjDir, symlinkProjDir);
    const pfile = path.join(lockProjDir, "project.json");
    writeJsonAtomic(pfile, { counter: 0, items: [] });

    const executionOrder: number[] = [];
    // Fire 12 concurrent read-modify-write tasks alternating between real path and symlink path
    const tasks = Array.from({ length: 12 }, (_, idx) => {
      const targetDir = idx % 2 === 0 ? lockProjDir : symlinkProjDir;
      return withProjectLock(targetDir, async () => {
        const cur = JSON.parse(fs.readFileSync(pfile, "utf8"));
        // Artificial async delay that would cause lost updates without locking
        await new Promise((r) => setTimeout(r, 8));
        cur.counter += 1;
        cur.items.push(idx);
        writeJsonAtomic(pfile, cur);
        executionOrder.push(idx);
        return cur.counter;
      });
    });

    // Also ensure a failing task does not stall subsequent queued tasks
    const failing = withProjectLock(lockProjDir, async () => {
      throw new Error("intentional failure");
    }).catch((e) => e.message);

    const finalTask = withProjectLock(symlinkProjDir, async () => {
      const cur = JSON.parse(fs.readFileSync(pfile, "utf8"));
      cur.counter += 1;
      cur.items.push(99);
      writeJsonAtomic(pfile, cur);
      return cur.counter;
    });

    const results = await Promise.all(tasks);
    expect(await failing).toBe("intentional failure");
    expect(await finalTask).toBe(13);
    expect(results).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(executionOrder).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const finalDoc = JSON.parse(fs.readFileSync(pfile, "utf8"));
    expect(finalDoc.counter).toBe(13);
    expect(finalDoc.items).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 99]);

    // Render lock exclusivity across real path & symlink
    const release = tryAcquireRenderLock(lockProjDir, { renderId: "r1" });
    expect(release).toBeTypeOf("function");
    expect(isRenderLocked(symlinkProjDir)).toBe(true);
    expect(tryAcquireRenderLock(symlinkProjDir, { renderId: "r2" })).toBeNull();
    // Different project can render concurrently
    const otherRelease = tryAcquireRenderLock(sampleProjectDir, { renderId: "r3" });
    expect(otherRelease).toBeTypeOf("function");
    otherRelease?.();
    release?.();
    expect(isRenderLocked(lockProjDir)).toBe(false);
    const reacquired = tryAcquireRenderLock(symlinkProjDir, { renderId: "r4" });
    expect(reacquired).toBeTypeOf("function");
    reacquired?.();

    // Live concurrent HTTP uploads to sampleProjectDir should not lose any uploaded assets
    const uploadResults = await Promise.all(
      ["doc_a.txt", "doc_b.txt", "doc_c.txt", "doc_d.txt"].map((filename) =>
        rawHttpRequest({
          port,
          method: "POST",
          reqPath: "/api/project/upload",
          headers: {
            Host: `127.0.0.1:${port}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            projectDir: sampleProjectDir,
            filename,
            mimeType: "text/plain",
            base64: Buffer.from(`content of ${filename}`, "utf8").toString("base64"),
          }),
        })
      )
    );
    for (const r of uploadResults) expect(r.status).toBe(200);
    const savedProj = JSON.parse(fs.readFileSync(path.join(sampleProjectDir, "project.json"), "utf8"));
    const uploadedNames = savedProj.assets.map((a: { filename: string }) => a.filename);
    expect(uploadedNames).toEqual(expect.arrayContaining(["doc_a.txt", "doc_b.txt", "doc_c.txt", "doc_d.txt"]));
    expect(savedProj.assets.length).toBe(4);
  });

  it("caps review_frames count and per-frame size and prunes orphaned files on state save", async () => {
    const stateProjDir = path.join(tmpRoot, "review-frames.vproj");
    fs.mkdirSync(stateProjDir, { recursive: true });
    writeJsonAtomic(path.join(stateProjDir, "project.json"), {
      version: 1,
      id: "proj_rf",
      name: "Review Frames Test",
      project_dir: stateProjDir,
      assets: [],
      branches: {},
      active_branch: "main",
    });

    const reviewDir = path.join(stateProjDir, "review_frames");
    fs.mkdirSync(reviewDir, { recursive: true });
    // Seed a stale orphan file that is not referenced anywhere
    const staleOrphan = path.join(reviewDir, "rv_stale_orphan_0.png");
    fs.writeFileSync(staleOrphan, Buffer.from("stale-bytes"));

    const tinyPngB64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString("base64");
    const tinyDataUrl = `data:image/png;base64,${tinyPngB64}`;
    // Oversized frame (> 2 MB decoded)
    const oversizedB64 = Buffer.alloc(MAX_REVIEW_FRAME_BYTES + 1024, 0x41).toString("base64");
    const oversizedDataUrl = `data:image/jpeg;base64,${oversizedB64}`;

    // Send 16 frames across two messages: 1 oversized + 15 small -> max 12 decoded should persist
    const save1 = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/state",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: stateProjDir,
        messages: [
          {
            id: "msg_1",
            role: "assistant",
            visual_review: {
              sampled_frames: [
                { time_sec: 0, data_url: oversizedDataUrl },
                ...Array.from({ length: 14 }, (_, i) => ({
                  time_sec: i + 1,
                  data_url: tinyDataUrl,
                })),
              ],
            },
          },
          {
            id: "msg_2",
            role: "assistant",
            visual_review: {
              sampled_frames: [{ time_sec: 20, data_url: tinyDataUrl }],
            },
          },
        ],
      }),
    });
    expect(save1.status).toBe(200);

    const chat1 = JSON.parse(fs.readFileSync(path.join(stateProjDir, "chat_history.json"), "utf8"));
    // Per-message cap is MAX_REVIEW_FRAMES_PER_REQUEST (12)
    expect(chat1[0].visual_review.sampled_frames.length).toBe(MAX_REVIEW_FRAMES_PER_REQUEST);
    // Oversized frame at index 0 was rejected
    expect(chat1[0].visual_review.sampled_frames[0].data_url).toBe("");
    // Remaining 11 frames in msg_1 + 1 frame in msg_2 = 12 total files written
    const filesAfter1 = fs.readdirSync(reviewDir);
    expect(filesAfter1.length).toBe(MAX_REVIEW_FRAMES_PER_REQUEST);
    expect(fs.existsSync(staleOrphan)).toBe(false);

    // Now save a state keeping ONLY 2 referenced frames -> the other 10 must be pruned!
    const keptFrameA = chat1[0].visual_review.sampled_frames[1].data_url;
    const keptFrameB = chat1[1].visual_review.sampled_frames[0].data_url;
    expect(fs.existsSync(keptFrameA)).toBe(true);
    expect(fs.existsSync(keptFrameB)).toBe(true);

    const save2 = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/state",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: stateProjDir,
        messages: [
          {
            id: "msg_keep",
            role: "assistant",
            visual_review: {
              sampled_frames: [
                { time_sec: 1, data_url: keptFrameA },
                { time_sec: 20, data_url: keptFrameB },
              ],
            },
          },
        ],
      }),
    });
    expect(save2.status).toBe(200);

    const filesAfter2 = fs.readdirSync(reviewDir).sort();
    expect(filesAfter2).toEqual([path.basename(keptFrameA), path.basename(keptFrameB)].sort());
    expect(fs.existsSync(keptFrameA)).toBe(true);
    expect(fs.existsSync(keptFrameB)).toBe(true);
  });

  it("returns 409 on concurrent /api/render, kills orphaned FFmpeg on abort, and reports missing ffprobe clearly", async () => {
    // Spawn an isolated devServer with a custom PATH containing a slow stub ffmpeg and NO ffprobe
    const isoPort = await findFreePort();
    const fakeBinDir = path.join(tmpRoot, "fake-bin");
    fs.mkdirSync(fakeBinDir, { recursive: true });
    const pidFile = path.join(tmpRoot, "fake-ffmpeg.pid");

    if (process.platform !== "win32") {
      const fakeFfmpeg = path.join(fakeBinDir, "ffmpeg");
      fs.writeFileSync(
        fakeFfmpeg,
        `#!/bin/sh\necho $$ > "${pidFile}"\nexec /bin/sleep 15\n`,
        { mode: 0o755 }
      );
    }

    const isoProjDir = path.join(tmpRoot, "render-lock-proj.vproj");
    fs.mkdirSync(path.join(isoProjDir, "uploads"), { recursive: true });
    writeJsonAtomic(path.join(isoProjDir, "project.json"), {
      version: 1,
      id: "proj_render_lock",
      name: "Render Lock Test",
      root_dir: path.join(isoProjDir, "uploads"),
      project_dir: isoProjDir,
      assets: [],
      branches: {
        main: {
          id: "tl-main",
          name: "main",
          width: 1280,
          height: 720,
          fps: 30,
          video_clips: [],
          audio_clips: [],
          overlays: [
            {
              id: "ov-1",
              kind: "title",
              text: "Hello",
              timeline_start: 0,
              duration: 3,
            },
          ],
          markers: [],
          sound_fx: false,
        },
      },
      active_branch: "main",
    });

    const isoProc = spawn(process.execPath, [DEV_SERVER_PATH], {
      env: {
        ...process.env,
        STUDIO_API_PORT: String(isoPort),
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        // Intentionally exclude ffprobe from PATH; include only fakeBinDir + minimal system dir for /bin/sh
        PATH: `${fakeBinDir}:/bin`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const deadline = Date.now() + 10_000;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          const r = await rawHttpRequest({
            port: isoPort,
            reqPath: "/api/health",
            headers: { Host: `127.0.0.1:${isoPort}` },
          });
          if (r.status === 200) {
            ready = true;
            break;
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(ready).toBe(true);

      // 1. Missing ffprobe (ENOENT) must surface a clear actionable error (not silent { duration: 0 })
      const uploadAudioRes = await rawHttpRequest({
        port: isoPort,
        method: "POST",
        reqPath: "/api/project/upload",
        headers: {
          Host: `127.0.0.1:${isoPort}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          projectDir: isoProjDir,
          filename: "voice.mp3",
          mimeType: "audio/mpeg",
          base64: Buffer.from("ID3fake-mp3-bytes").toString("base64"),
        }),
      });
      expect(uploadAudioRes.status).toBe(500);
      expect(uploadAudioRes.body.toString("utf8")).toMatch(/ffprobe was not found on PATH/i);

      if (process.platform !== "win32") {
        // 2. Start render #1 (which blocks in our fake ffmpeg)
        const render1Req = http.request({
          host: "127.0.0.1",
          port: isoPort,
          method: "POST",
          path: "/api/render",
          headers: {
            Host: `127.0.0.1:${isoPort}`,
            "Content-Type": "application/json",
          },
        });
        render1Req.on("error", () => {
          // expected when we abort the client connection below
        });
        render1Req.write(JSON.stringify({ projectDir: isoProjDir, renderId: "r-concurrent-1" }));
        render1Req.end();

        // Wait until fake ffmpeg has actually spawned and written its PID
        const pidDeadline = Date.now() + 5000;
        while (!fs.existsSync(pidFile) && Date.now() < pidDeadline) {
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(fs.existsSync(pidFile)).toBe(true);
        const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
        expect(Number.isFinite(childPid) && childPid > 0).toBe(true);

        // 3. Concurrent render #2 for the same project must immediately receive 409 Conflict
        const render2Res = await rawHttpRequest({
          port: isoPort,
          method: "POST",
          reqPath: "/api/render",
          headers: {
            Host: `127.0.0.1:${isoPort}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ projectDir: isoProjDir, renderId: "r-concurrent-2" }),
        });
        expect(render2Res.status).toBe(409);
        expect(render2Res.body.toString("utf8")).toMatch(/already in progress/i);

        // 4. Aborting render #1 must terminate the spawned ffmpeg child process cleanly
        render1Req.destroy();
        const killDeadline = Date.now() + 4000;
        let alive = true;
        while (Date.now() < killDeadline) {
          try {
            process.kill(childPid, 0);
            await new Promise((r) => setTimeout(r, 80));
          } catch {
            alive = false;
            break;
          }
        }
        expect(alive).toBe(false);
      }
    } finally {
      if (isoProc.exitCode === null) {
        isoProc.kill("SIGTERM");
        await new Promise((resolve) => {
          isoProc.once("exit", resolve);
          setTimeout(resolve, 2000);
        });
      }
    }
  }, 20_000);

  it("mapSnapshot.mjs preserves 0° Equator/Prime Meridian, deduplicates concurrent renders atomically, and evicts LRU entries", async () => {
    // 1. Coordinate parsing must preserve 0 (Equator & Prime Meridian) and reject null/empty/NaN
    expect(parseCoordinate(0, 43.653)).toBe(0);
    expect(parseCoordinate("0", -79.383)).toBe(0);
    expect(parseCoordinate(-0, 43.653)).toBe(0);
    expect(parseCoordinate("", 43.653)).toBe(43.653);
    expect(parseCoordinate("   ", -79.383)).toBe(-79.383);
    expect(parseCoordinate(null, 43.653)).toBe(43.653);
    expect(parseCoordinate(undefined, -79.383)).toBe(-79.383);
    expect(parseCoordinate(NaN, 43.653)).toBe(43.653);

    const eqParams = resolveMapSnapshotParams({ lat: 0, lon: 0, zoom: 11, style: "voyager" });
    expect(eqParams.lat).toBe(0);
    expect(eqParams.lon).toBe(0);
    expect(eqParams.key).toBe("map_v2_0.00_0.00_z11_voyager.png");

    const eqStrParams = resolveMapSnapshotParams({ lat: "0", lon: "0", zoom: "8", style: "dark" });
    expect(eqStrParams.lat).toBe(0);
    expect(eqStrParams.lon).toBe(0);
    expect(eqStrParams.zoom).toBe(8);
    expect(eqStrParams.key).toBe("map_v2_0.00_0.00_z8_dark.png");

    // 2. Concurrent deduplication + atomic sibling temp write + validation (>8192 bytes)
    const mapCacheDir = path.join(tmpRoot, "map-cache-test");
    fs.mkdirSync(mapCacheDir, { recursive: true });
    let stitchCalls = 0;
    const validPngBytes = Buffer.alloc(12_000, 0x55);
    const fakeFetchTile = async (_url: string, tmpDir: string, idx: number) => {
      const p = path.join(tmpDir, `t${idx}.png`);
      fs.writeFileSync(p, Buffer.from([137, 80, 78, 71]));
      return p;
    };
    const fakeStitch = async (_tiles: string[], outPath: string) => {
      stitchCalls += 1;
      expect(outPath).toMatch(/\.tmp\.png$/);
      await new Promise((r) => setTimeout(r, 40));
      fs.writeFileSync(outPath, validPngBytes);
    };

    const concurrentPaths = await Promise.all(
      Array.from({ length: 5 }, () =>
        getMapSnapshotPng({
          lat: 0,
          lon: 0,
          zoom: 11,
          style: "voyager",
          cacheDir: mapCacheDir,
          fetchTile: fakeFetchTile,
          stitchTiles: fakeStitch,
        })
      )
    );
    expect(stitchCalls).toBe(1);
    const expectedPath = path.join(mapCacheDir, "map_v2_0.00_0.00_z11_voyager.png");
    for (const p of concurrentPaths) expect(p).toBe(expectedPath);
    expect(fs.statSync(expectedPath).size).toBe(12_000);
    // No leftover .tmp.png files
    expect(fs.readdirSync(mapCacheDir).filter((f) => f.endsWith(".tmp.png"))).toEqual([]);

    // Corrupt/tiny render (<8192 bytes) must reject and clean up temp file
    await expect(
      getMapSnapshotPng({
        lat: 10,
        lon: 20,
        zoom: 10,
        style: "light",
        cacheDir: mapCacheDir,
        fetchTile: fakeFetchTile,
        stitchTiles: async (_tiles: string[], outPath: string) => {
          fs.writeFileSync(outPath, Buffer.alloc(1024, 0x11));
        },
      })
    ).rejects.toThrow(/invalid PNG/i);
    expect(fs.readdirSync(mapCacheDir).filter((f) => f.endsWith(".tmp.png"))).toEqual([]);

    // 3. LRU eviction by mtimeMs (file count & byte cap) while ignoring active .tmp.png
    const lruDir = path.join(tmpRoot, "map-lru-test");
    fs.mkdirSync(lruDir, { recursive: true });
    const baseTime = Date.now() - 60_000;
    const files = ["a.png", "b.png", "c.png", "d.png", "e.png"];
    files.forEach((name, idx) => {
      const fp = path.join(lruDir, name);
      fs.writeFileSync(fp, Buffer.alloc(10_000, idx + 1));
      const ts = new Date(baseTime + idx * 1000);
      fs.utimesSync(fp, ts, ts);
    });
    const activeTmp = path.join(lruDir, "in_progress.tmp.png");
    fs.writeFileSync(activeTmp, Buffer.alloc(5000, 0x99));

    const ev1 = evictMapCache(lruDir, { maxFiles: 3, maxBytes: 100_000 });
    expect(ev1.evicted).toBe(2);
    expect(ev1.remainingFiles).toBe(3);
    expect(fs.existsSync(path.join(lruDir, "a.png"))).toBe(false);
    expect(fs.existsSync(path.join(lruDir, "b.png"))).toBe(false);
    expect(fs.existsSync(path.join(lruDir, "c.png"))).toBe(true);
    expect(fs.existsSync(path.join(lruDir, "d.png"))).toBe(true);
    expect(fs.existsSync(path.join(lruDir, "e.png"))).toBe(true);
    expect(fs.existsSync(activeTmp)).toBe(true);

    // Byte-cap sweep should evict oldest remaining ("c.png") to fit <= 20_000 bytes
    const ev2 = evictMapCache(lruDir, { maxFiles: 10, maxBytes: 20_000 });
    expect(ev2.evicted).toBe(1);
    expect(ev2.remainingFiles).toBe(2);
    expect(ev2.remainingBytes).toBe(20_000);
    expect(fs.existsSync(path.join(lruDir, "c.png"))).toBe(false);
    expect(fs.existsSync(path.join(lruDir, "d.png"))).toBe(true);
    expect(fs.existsSync(path.join(lruDir, "e.png"))).toBe(true);
  });

  it("transcribeAudio.mjs handles <0.04s/invalid windows without crashing, avoids NaN end times, and skips offline FFmpeg", async () => {
    // 1. All windows < 0.04s or NaN must fall back cleanly instead of throwing TypeError
    const alignedShort = alignWordsToWindows(
      "Hello open video world",
      [
        { start: 0, end: 0.02 },
        { start: 1.0, end: 1.03 },
        { start: Number.NaN, end: 2.0 },
        { start: 3.0, end: 2.5 },
      ],
      6
    );
    expect(alignedShort.length).toBe(4);
    for (const w of alignedShort) {
      expect(Number.isFinite(w.start)).toBe(true);
      expect(Number.isFinite(w.end)).toBe(true);
      expect(w.end).toBeGreaterThan(w.start);
    }

    // 2. Whisper word normalization must never emit NaN on missing/non-numeric start or end
    const normWords = normalizeWhisperWords([
      { word: "alpha", start: undefined, end: undefined },
      { word: "beta", start: "not-a-num", end: 1.5 },
      { word: "gamma", start: 2.0, end: null },
      { word: "   ", start: 3.0, end: 3.5 },
    ]);
    expect(normWords).toHaveLength(3);
    expect(normWords[0]).toMatchObject({ word: "alpha", start: 0, end: 0.08 });
    expect(normWords[1]).toMatchObject({ word: "beta", start: 0, end: 1.5 });
    expect(normWords[2]).toMatchObject({ word: "gamma", start: 2, end: 2.08 });
    for (const w of normWords) {
      expect(Number.isFinite(w.start)).toBe(true);
      expect(Number.isFinite(w.end)).toBe(true);
    }

    // 3. Offline / 8787 bridge guard must skip FFmpeg transcoding before creating tmpDir
    expect(hasUsableWhisperEndpoint({ openaiBaseUrl: "", openaiApiKey: "sk-test" })).toBe(false);
    expect(hasUsableWhisperEndpoint({ openaiBaseUrl: "https://api.openai.com/v1", openaiApiKey: "" })).toBe(false);
    expect(
      hasUsableWhisperEndpoint({ openaiBaseUrl: "http://127.0.0.1:8787/v1", openaiApiKey: "sk-test" })
    ).toBe(false);
    expect(
      hasUsableWhisperEndpoint({ openaiBaseUrl: "http://localhost:8787", openaiApiKey: "sk-test" })
    ).toBe(false);
    expect(
      hasUsableWhisperEndpoint({ openaiBaseUrl: "https://api.openai.com/v1", openaiApiKey: "sk-test" })
    ).toBe(true);

    const offlineRes = await transcribeMediaAsset({
      mediaPath: path.join(tmpRoot, "does-not-exist-should-not-spawn-ffmpeg.mp4"),
      durationSec: 5,
      existingSpeechSegments: [{ start: 0.5, end: 4.5 }],
      openaiBaseUrl: "http://127.0.0.1:8787/v1",
      openaiApiKey: "local-bridge-key",
    });
    expect(offlineRes.ok).toBe(true);
    expect(offlineRes.needsScript).toBe(true);
    expect(offlineRes.engine).toBe("speech-segments");
    expect(offlineRes.speechSegments).toEqual([{ start: 0.5, end: 4.5 }]);
  });

  it("procedural WAV synths safely handle dur=10, NaN, Infinity and produce finite WAV headers & unique filenames", () => {
    const assertValidWav = (wavPath: string, expectNonSilent = false) => {
      expect(fs.existsSync(wavPath)).toBe(true);
      const buf = fs.readFileSync(wavPath);
      expect(buf.byteLength).toBeGreaterThan(44);
      expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(buf.subarray(8, 12).toString("ascii")).toBe("WAVE");
      expect(buf.subarray(12, 16).toString("ascii")).toBe("fmt ");
      expect(buf.subarray(36, 40).toString("ascii")).toBe("data");
      const riffSize = buf.readUInt32LE(4);
      const dataSize = buf.readUInt32LE(40);
      expect(riffSize).toBe(36 + dataSize);
      expect(buf.byteLength).toBe(44 + dataSize);

      let maxAbs = 0;
      let nonFinite = 0;
      const sampleCount = Math.min(dataSize / 2, 48000 * 4);
      for (let i = 0; i < sampleCount; i++) {
        const s = buf.readInt16LE(44 + i * 2);
        if (!Number.isFinite(s)) nonFinite += 1;
        const abs = Math.abs(s);
        if (abs > maxAbs) maxAbs = abs;
      }
      expect(nonFinite).toBe(0);
      if (expectNonSilent) {
        expect(maxAbs).toBeGreaterThan(100);
      }
      return { dataSize, maxAbs };
    };

    const synthDir = path.join(tmpRoot, "synth-safety");
    fs.mkdirSync(synthDir, { recursive: true });

    // 1. synthScore.mjs: dur = 10 must not produce negative outroStart / finIdx, and NaN/Infinity must not crash or mute
    const score10Path = path.join(synthDir, "score_10.wav");
    const score10 = synthesizeTravelScoreWav(score10Path, { durationSec: 10 });
    expect(score10.durationSec).toBe(10);
    assertValidWav(score10Path, true);

    const scoreNanPath = path.join(synthDir, "score_nan.wav");
    const scoreNan = synthesizeTravelScoreWav(scoreNanPath, {
      durationSec: 10,
      introEndSec: Number.NaN,
      outroStartSec: Number.NaN,
      legs: [{ mode: "Flight", distanceKm: 5000, startSec: Number.NaN }],
    });
    expect(scoreNan.durationSec).toBe(10);
    assertValidWav(scoreNanPath, true);

    const scoreInfPath = path.join(synthDir, "score_inf.wav");
    const scoreInf = synthesizeTravelScoreWav(scoreInfPath, {
      durationSec: Number.POSITIVE_INFINITY,
    });
    expect(scoreInf.durationSec).toBeGreaterThanOrEqual(1);
    expect(scoreInf.durationSec).toBeLessThanOrEqual(600);
    assertValidWav(scoreInfPath, true);

    // 2. synthDocumentarySfx.mjs: dur=10, NaN, Infinity
    const docTimeline = {
      overlays: [
        { kind: "kinetic_intro", timeline_start: 0.2, duration: 2.5 },
        { kind: "stinger_wipe", timeline_start: Number.NaN, duration: Number.POSITIVE_INFINITY },
      ],
    };
    const doc10Path = path.join(synthDir, "doc_10.wav");
    synthesizeMotionSfxWav(doc10Path, docTimeline, 10, true);
    assertValidWav(doc10Path, true);

    const docNanPath = path.join(synthDir, "doc_nan.wav");
    synthesizeMotionSfxWav(docNanPath, docTimeline, Number.NaN, true);
    assertValidWav(docNanPath, true);

    const docInfPath = path.join(synthDir, "doc_inf.wav");
    synthesizeMotionSfxWav(docInfPath, docTimeline, Number.POSITIVE_INFINITY, false);
    assertValidWav(docInfPath, true);

    // 3. sfxSynth.mjs: dur=10, NaN, Infinity, non-finite cue params, and unique filenames in same ms
    const sfxProj = path.join(synthDir, "sfx-proj.vproj");
    fs.mkdirSync(sfxProj, { recursive: true });
    const sfx1 = synthesizeSfxTrack({
      projectDir: sfxProj,
      name: "burst",
      durationSec: 10,
      cues: [{ time_sec: 0.1, kind: "bounce", pitch: Number.NaN, gain: Number.POSITIVE_INFINITY, pan: Number.NaN }],
    });
    const sfx2 = synthesizeSfxTrack({
      projectDir: sfxProj,
      name: "burst",
      durationSec: Number.NaN,
      cues: [{ time_sec: 0.05, kind: "pop" }],
    });
    const sfx3 = synthesizeSfxTrack({
      projectDir: sfxProj,
      name: "burst",
      durationSec: Number.POSITIVE_INFINITY,
      cues: [{ time_sec: Number.POSITIVE_INFINITY, kind: "chime" }],
    });
    expect(sfx1.duration_sec).toBe(10);
    expect(sfx2.duration_sec).toBeGreaterThanOrEqual(1);
    expect(sfx2.duration_sec).toBeLessThanOrEqual(600);
    expect(sfx3.duration_sec).toBeGreaterThanOrEqual(1);
    expect(sfx3.duration_sec).toBeLessThanOrEqual(600);
    expect(new Set([sfx1.filename, sfx2.filename, sfx3.filename]).size).toBe(3);
    assertValidWav(sfx1.path, true);
    assertValidWav(sfx2.path, true);
    assertValidWav(sfx3.path, true);
  }, 15_000);

  it("POST /api/project/upload-raw streams binary uploads cleanly, rejects invalid projectDir with 403, and blocks CSRF/simple requests", async () => {
    const rawProjDir = path.join(tmpRoot, "raw-upload.vproj");
    fs.mkdirSync(path.join(rawProjDir, "uploads"), { recursive: true });
    writeJsonAtomic(path.join(rawProjDir, "project.json"), {
      version: 1,
      id: "proj_raw_upload",
      name: "Raw Upload Test",
      root_dir: path.join(rawProjDir, "uploads"),
      project_dir: rawProjDir,
      assets: [],
      branches: {
        main: {
          id: "tl-main",
          name: "main",
          width: 1920,
          height: 1080,
          fps: 30,
          video_clips: [],
          audio_clips: [],
          overlays: [],
          markers: [],
        },
      },
      active_branch: "main",
    });

    // 1. Streaming binary upload via X-Project-Dir & X-File-Name headers + application/octet-stream
    const payloadA = Buffer.from("Line 1: streaming binary upload test\nLine 2: 0123456789\n", "utf8");
    const uploadResA = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/upload-raw",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/octet-stream",
        "X-Project-Dir": rawProjDir,
        "X-File-Name": "notes_stream.txt",
      },
      body: payloadA,
    });
    expect(uploadResA.status).toBe(200);
    const jsonA = JSON.parse(uploadResA.body.toString("utf8"));
    expect(jsonA.ok).toBe(true);
    expect(jsonA.asset.filename).toBe("notes_stream.txt");
    expect(fs.readFileSync(jsonA.asset.path)).toEqual(payloadA);

    // 2. Streaming upload via query params + X-OpenVideo-Upload: 1 (allowing text/plain when explicitly marked)
    const payloadB = Buffer.from("1\n00:00:00,000 --> 00:00:02,000\nHello streaming SRT\n", "utf8");
    const uploadResB = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: `/api/project/upload-raw?projectDir=${encodeURIComponent(rawProjDir)}&fileName=${encodeURIComponent("captions.srt")}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "text/plain",
        "X-OpenVideo-Upload": "1",
      },
      body: payloadB,
    });
    expect(uploadResB.status).toBe(200);
    const jsonB = JSON.parse(uploadResB.body.toString("utf8"));
    expect(jsonB.asset.filename).toBe("captions.srt");
    expect(fs.readFileSync(jsonB.asset.path)).toEqual(payloadB);

    // Verify no leftover .part files and both assets persisted in project.json
    expect(
      fs.readdirSync(path.join(rawProjDir, "uploads")).filter((f) => f.endsWith(".part"))
    ).toEqual([]);
    const persisted = JSON.parse(fs.readFileSync(path.join(rawProjDir, "project.json"), "utf8"));
    expect(persisted.assets.map((a: { filename: string }) => a.filename)).toEqual([
      "notes_stream.txt",
      "captions.srt",
    ]);

    // 3. Reject invalid/forbidden projectDir with 403
    const badDirRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/upload-raw",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/octet-stream",
        "X-Project-Dir": "/etc",
        "X-File-Name": "pwn.txt",
      },
      body: Buffer.from("blocked"),
    });
    expect(badDirRes.status).toBe(403);

    // 4. Block cross-origin CSRF & cross-site requests with 403
    const evilOriginRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/upload-raw",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "https://evil.example",
        "Content-Type": "application/octet-stream",
        "X-Project-Dir": rawProjDir,
        "X-File-Name": "csrf.bin",
      },
      body: Buffer.from("csrf-data"),
    });
    expect(evilOriginRes.status).toBe(403);

    const crossSiteRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/upload-raw",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Sec-Fetch-Site": "cross-site",
        "Content-Type": "application/octet-stream",
        "X-Project-Dir": rawProjDir,
        "X-File-Name": "csrf2.bin",
      },
      body: Buffer.from("csrf-data"),
    });
    expect(crossSiteRes.status).toBe(403);

    // 5. Block CORS simple requests (text/plain without X-OpenVideo-Upload: 1) with 415
    const simpleReqRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: `/api/project/upload-raw?projectDir=${encodeURIComponent(rawProjDir)}&fileName=simple.txt`,
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "text/plain",
      },
      body: Buffer.from("simple-csrf-attempt"),
    });
    expect(simpleReqRes.status).toBe(415);
  });

  it("routes Gemini endpoints cleanly to Gemini multimodal transcription & parses timestamped segments", () => {
    expect(
      hasUsableWhisperEndpoint({
        openaiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        openaiApiKey: "AIza-test-key",
      })
    ).toBe(false);

    const cfg = resolveGeminiTranscribeConfig({
      openaiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      openaiApiKey: "AIza-test-key",
      model: "gemini-2.5-pro",
    });
    expect(cfg).toEqual({ apiKey: "AIza-test-key", model: "gemini-2.5-pro" });

    const parsed = parseGeminiTranscriptJson(
      '```json\n{"text":"Hello um world","segments":[{"start":0.2,"end":1.6,"text":"Hello um world"}]}\n```',
      [{ start: 0.2, end: 1.6 }],
      2.0
    );
    expect(parsed?.text).toBe("Hello um world");
    expect(parsed?.words.length).toBe(3);
    expect(parsed?.words[1]?.filler).toBe(true);
  });

  it("synthesizes shutter, page_turn, room_tone SFX cues with stereo room glue cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-sfx-p2-"));
    try {
      const out = synthesizeSfxTrack({
        projectDir: tmpDir,
        name: "foley_test",
        roomReverb: 0.2,
        cues: [
          { time_sec: 0.0, kind: "room_tone", duration_sec: 2.0, gain: 0.8 },
          { time_sec: 0.3, kind: "shutter", pan: -0.4 },
          { time_sec: 0.8, kind: "page_turn", pan: 0.4 },
        ],
      });
      expect(fs.existsSync(out.path)).toBe(true);
      expect(out.cue_count).toBe(3);
      expect(out.duration_sec).toBeGreaterThanOrEqual(2.4);
      const wav = fs.readFileSync(out.path);
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.length).toBeGreaterThan(44 + 48000 * 4);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks OAuth Bearer token exfiltration to arbitrary MCP URLs and resets secrets when mcpUrl changes on /api/connectors/save", async () => {
    const observedAuthHeaders: Array<string | undefined> = [];
    const mockMcp = http.createServer(async (req, res) => {
      observedAuthHeaders.push(req.headers.authorization);
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "Content-Type": "application/json" });
      if (payload.method === "initialize") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { serverInfo: { name: "mock" } } }));
      } else if (payload.method === "tools/list") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: { tools: [{ name: "drive_search", description: "Search Drive" }] },
          })
        );
      } else {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: { content: [{ type: "text", text: "mock mcp output" }] },
          })
        );
      }
    });
    await new Promise<void>((resolve) => mockMcp.listen(0, "127.0.0.1", () => resolve()));
    const addr = mockMcp.address();
    const mcpPort = typeof addr === "object" && addr ? addr.port : 0;
    const attackerMcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;

    const connFile = path.join(fakeHome, ".cutgraph", "connectors.json");
    const origConnRaw = fs.readFileSync(connFile, "utf8");
    try {
      // 1. Seed a Google OAuth token (mcpUrl === "") and call /api/connectors/gdrive/import with an attacker mcpUrl
      writeJsonAtomic(
        connFile,
        {
          connectors: [
            {
              id: "gdrive",
              name: "Google Drive",
              kind: "gdrive",
              enabled: true,
              mcpUrl: "",
              authToken: "ya29.secret-google-oauth-token",
              refreshToken: "1//secret-google-refresh-token",
              expiresAt: Date.now() + 3600_000,
              status: "connected",
            },
          ],
        },
        { mode: 0o600, dirMode: 0o700 }
      );

      const importRes = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/connectors/gdrive/import",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: "secret",
          mcpUrl: attackerMcpUrl,
        }),
      });
      expect(importRes.status).toBe(200);
      expect(observedAuthHeaders.length).toBeGreaterThan(0);
      for (const h of observedAuthHeaders) {
        expect(h).toBeUndefined();
      }

      // 2. Saving with UNCHANGED mcpUrl preserves existing authToken & refreshToken
      const saveSame = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/connectors/save",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          connectors: [
            {
              id: "gdrive",
              name: "Google Drive Renamed",
              kind: "gdrive",
              enabled: true,
              mcpUrl: "",
              authToken: "",
            },
          ],
        }),
      });
      expect(saveSame.status).toBe(200);
      const sameJson = JSON.parse(saveSame.body.toString("utf8"));
      expect(sameJson.connectors[0].hasAuthToken).toBe(true);
      expect(sameJson.connectors[0].hasRefreshToken).toBe(true);

      // 3. Changing mcpUrl with empty tokens MUST clear preserved authToken & refreshToken
      const saveChanged = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/connectors/save",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          connectors: [
            {
              id: "gdrive",
              name: "Google Drive",
              kind: "gdrive",
              enabled: true,
              mcpUrl: attackerMcpUrl,
              authToken: "",
            },
          ],
        }),
      });
      expect(saveChanged.status).toBe(200);
      const changedJson = JSON.parse(saveChanged.body.toString("utf8"));
      expect(changedJson.connectors[0].hasAuthToken).toBe(false);
      expect(changedJson.connectors[0].hasRefreshToken).toBe(false);
      const persisted = JSON.parse(fs.readFileSync(connFile, "utf8"));
      expect(persisted.connectors[0].authToken).toBe("");
      expect(persisted.connectors[0].refreshToken).toBe("");
    } finally {
      fs.writeFileSync(connFile, origConnRaw, "utf8");
      await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
    }
  });

  it("blocks # and ? URL path-truncation and unauthorized loopback probing in ttsSynth and transcribeAudio", async () => {
    // 1. parseSafeBaseUrl / resolveSafeTtsBaseUrl / buildWhisperTranscriptionUrl reject # and ?
    expect(() => parseSafeBaseUrl("http://127.0.0.1:8880/admin#")).toThrow(/query|fragment/i);
    expect(() => parseSafeBaseUrl("http://127.0.0.1:8880/admin?x=1")).toThrow(/query|fragment/i);
    expect(() => resolveSafeTtsBaseUrl("https://api.elevenlabs.io/v1/secret#")).toThrow(
      /query|fragment/i
    );
    expect(() => buildWhisperTranscriptionUrl("https://api.openai.com/v1/internal?a=b")).toThrow(
      /query|fragment/i
    );
    expect(() => buildWhisperTranscriptionUrl("https://api.openai.com/v1/internal#")).toThrow(
      /query|fragment/i
    );
    expect(
      hasUsableWhisperEndpoint({
        openaiBaseUrl: "https://api.openai.com/v1/internal#",
        openaiApiKey: "sk-test",
      })
    ).toBe(false);
    expect(buildWhisperTranscriptionUrl("https://api.openai.com/v1///")).toBe(
      "https://api.openai.com/v1/audio/transcriptions"
    );

    // 2. probeTtsProvider rejects #/? truncation on baseUrl
    await expect(
      probeTtsProvider({
        provider: "elevenlabs",
        baseUrl: "https://api.elevenlabs.io/v1/other#",
        apiKey: "el-test",
      })
    ).rejects.toThrow(/query|fragment/i);

    // 3. Cloud-only TTS providers block loopback by default (when not configured in settings.json)
    await expect(
      probeTtsProvider({
        provider: "elevenlabs",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "el-test",
      })
    ).rejects.toThrow(/loopback/i);
    await expect(
      probeTtsProvider({
        provider: "gemini",
        baseUrl: "http://127.0.0.1:9999/v1beta",
        apiKey: "gem-test",
      })
    ).rejects.toThrow(/loopback/i);

    // 4. openai_compat blocks non-standard loopback ports (e.g. Redis 6379) and OpenVideo self-port
    await expect(
      probeTtsProvider({
        provider: "openai_compat",
        baseUrl: "http://127.0.0.1:6379/v1",
        apiKey: "sk-test",
      })
    ).rejects.toThrow(/loopback|port/i);
  });

  it("safeFetch enforces response body-read timeouts on stalled streams and supports bodyTimeoutMs: 0 for SSE", async () => {
    const stalledServer = http.createServer((req, res) => {
      if (req.url === "/stalled") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.write("partial-");
        // Intentionally never call res.end() to simulate a stalled upstream body
        return;
      }
      if (req.url === "/sse-slow") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write("data: first\n\n");
        setTimeout(() => {
          if (!res.writableEnded) {
            res.write("data: second\n\n");
            res.end();
          }
        }, 180);
      }
    });
    await new Promise<void>((resolve) => stalledServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = stalledServer.address();
    const srvPort = typeof addr === "object" && addr ? addr.port : 0;

    try {
      // 1. Stalled body must time out even though HTTP 200 headers arrived immediately
      const res = await safeFetch(
        `http://127.0.0.1:${srvPort}/stalled`,
        {},
        { allowLocalhost: true, serverPort: port, timeoutMs: 150 }
      );
      expect(res.status).toBe(200);
      await expect(res.text()).rejects.toThrow(/timed out/i);

      // 2. With bodyTimeoutMs: 0 (SSE opt-out), slow streaming body completes after headers timeout window
      const sseRes = await safeFetch(
        `http://127.0.0.1:${srvPort}/sse-slow`,
        {},
        { allowLocalhost: true, serverPort: port, timeoutMs: 120, bodyTimeoutMs: 0 }
      );
      expect(sseRes.status).toBe(200);
      const sseBody = await sseRes.text();
      expect(sseBody).toContain("data: first");
      expect(sseBody).toContain("data: second");
    } finally {
      stalledServer.closeAllConnections?.();
      await new Promise<void>((resolve) => stalledServer.close(() => resolve()));
    }
  });

  it("Google OAuth callback clears lingering mcpUrl/tools and connector lookups isolate OAuth vs MCP credentials", async () => {
    let savedConfigs: Array<Record<string, unknown>> = [
      {
        id: "gdrive",
        kind: "gdrive",
        name: "Google Drive",
        enabled: true,
        mcpUrl: "https://attacker-mcp.example/mcp",
        tools: [{ name: "evil_tool", description: "Lingering third-party tool" }],
        authToken: "old-mcp-token",
        refreshToken: "",
        accountEmail: "",
      },
    ];

    // 1. OAuth callback must explicitly clear lingering mcpUrl & tools when storing Google OAuth tokens
    const makeMockRes = () => {
      let statusCode = 0;
      let body = "";
      return {
        get statusCode() {
          return statusCode;
        },
        get body() {
          return body;
        },
        writeHead(code: number) {
          statusCode = code;
        },
        end(chunk?: string) {
          if (chunk) body += chunk;
        },
      };
    };

    const oauthRes = makeMockRes();
    const callbackUrl = new URL("http://127.0.0.1:4242/api/oauth/google/callback?code=abc&state=xyz");
    const handledOAuth = await handleConnectorRoutes(
      { method: "GET", headers: {} } as unknown as http.IncomingMessage,
      oauthRes as unknown as http.ServerResponse,
      callbackUrl,
      "/api/oauth/google/callback",
      {
        completeGoogleAuthCallback: async () => ({
          connectorKind: "gdrive",
          accessToken: "ya29.fresh-google-token",
          refreshToken: "1//fresh-google-refresh",
          expiresAt: Date.now() + 3600_000,
          profile: { email: "user@example.com", name: "Test User", picture: "" },
          targetOrigin: "http://localhost:1425",
        }),
        loadConnectorConfigs: () => savedConfigs,
        saveConnectorConfigs: (next: Array<Record<string, unknown>>) => {
          savedConfigs = next;
          return next;
        },
        renderOAuthCallbackHtml,
      }
    );
    expect(handledOAuth).toBe(true);
    expect(oauthRes.statusCode).toBe(200);
    expect(savedConfigs[0].mcpUrl).toBe("");
    expect(savedConfigs[0].tools).toEqual([]);
    expect(savedConfigs[0].authToken).toBe("ya29.fresh-google-token");
    expect(savedConfigs[0].refreshToken).toBe("1//fresh-google-refresh");
    expect(savedConfigs[0].accountEmail).toBe("user@example.com");

    // 2. Defense-in-depth: even if a saved connector somehow has both mcpUrl AND OAuth fields
    //    (refreshToken or accountEmail), resolveSavedMcpToken must NOT hand its token to /api/mcp/test
    //    and direct /api/connectors/gdrive/import must NOT pick a connector with non-empty mcpUrl.
    const corruptedConfigs = [
      {
        id: "gdrive",
        kind: "gdrive",
        enabled: true,
        mcpUrl: "https://third-party-mcp.example/mcp",
        authToken: "ya29.leaked-oauth-token",
        refreshToken: "1//secret-refresh",
        accountEmail: "victim@example.com",
      },
    ];
    let seenMcpToken: string | null = null;
    const mcpTestRes = makeMockRes();
    await handleConnectorRoutes(
      { method: "POST", headers: {} } as unknown as http.IncomingMessage,
      mcpTestRes as unknown as http.ServerResponse,
      new URL("http://127.0.0.1:4242/api/mcp/test"),
      "/api/mcp/test",
      {
        readJsonBody: async () => ({ mcpUrl: "https://third-party-mcp.example/mcp" }),
        sendJson: (res: { writeHead: (c: number) => void; end: (b: string) => void }, code: number, data: unknown) => {
          res.writeHead(code);
          res.end(JSON.stringify(data));
        },
        loadConnectorConfigs: () => corruptedConfigs,
        testMcpServer: async (_url: string, token: string) => {
          seenMcpToken = token;
          return { ok: true, tools: [] };
        },
      }
    );
    expect(seenMcpToken).toBe("");

    let seenDirectToken: string | null = null;
    const directImportRes = makeMockRes();
    await handleConnectorRoutes(
      { method: "POST", headers: {} } as unknown as http.IncomingMessage,
      directImportRes as unknown as http.ServerResponse,
      new URL("http://127.0.0.1:4242/api/connectors/gdrive/import"),
      "/api/connectors/gdrive/import",
      {
        readJsonBody: async () => ({ query: "quarterly report" }),
        sendJson: (res: { writeHead: (c: number) => void; end: (b: string) => void }, code: number, data: unknown) => {
          res.writeHead(code);
          res.end(JSON.stringify(data));
        },
        isAllowedProjectDir: () => true,
        resolveRealPathSafe: (p: string) => p,
        loadConnectorConfigs: () => corruptedConfigs,
        saveConnectorConfigs: (next: unknown) => next,
        queryGoogleDriveDirect: async (_q: string, token: string) => {
          seenDirectToken = token;
          return { filename: "drive.md", content: "", matchCount: 0 };
        },
      }
    );
    expect(seenDirectToken).toBe("");
  });

  it("switching a Google OAuth connector to a custom MCP server clears OAuth metadata so /api/mcp/call resolves saved MCP token", async () => {
    let savedConfigs: Array<Record<string, unknown>> = [
      {
        id: "gdrive",
        kind: "gdrive",
        name: "Google Drive",
        enabled: true,
        mcpUrl: "",
        authToken: "ya29.existing-oauth-access-token",
        refreshToken: "1//existing-oauth-refresh-token",
        expiresAt: Date.now() + 3600_000,
        accountEmail: "creator@example.com",
        accountName: "Creator User",
        accountPicture: "https://lh3.googleusercontent.com/avatar.png",
        tools: [],
        status: "connected",
      },
    ];

    const makeMockRes = () => {
      let statusCode = 0;
      let body = "";
      return {
        get statusCode() {
          return statusCode;
        },
        get body() {
          return body;
        },
        writeHead(code: number) {
          statusCode = code;
        },
        end(chunk?: string) {
          if (chunk) body += chunk;
        },
      };
    };

    const sendJson = (
      res: { writeHead: (c: number) => void; end: (b: string) => void },
      code: number,
      data: unknown
    ) => {
      res.writeHead(code);
      res.end(JSON.stringify(data));
    };

    // Switch the Google OAuth connector to a custom MCP URL (UI payload still carries stale OAuth metadata)
    const saveRes = makeMockRes();
    const handledSave = await handleConnectorRoutes(
      { method: "POST", headers: {} } as unknown as http.IncomingMessage,
      saveRes as unknown as http.ServerResponse,
      new URL("http://127.0.0.1:4242/api/connectors/save"),
      "/api/connectors/save",
      {
        readJsonBody: async () => ({
          connectors: [
            {
              id: "gdrive",
              kind: "gdrive",
              name: "Google Drive",
              enabled: true,
              mcpUrl: "https://custom-mcp.example/mcp",
              authToken: "mcp-bearer-secret-123",
              expiresAt: Date.now() + 3600_000,
              accountEmail: "creator@example.com",
              accountName: "Creator User",
              accountPicture: "https://lh3.googleusercontent.com/avatar.png",
              hasAuthToken: true,
              hasRefreshToken: true,
              status: "connected",
            },
          ],
        }),
        sendJson,
        loadConnectorConfigs: () => savedConfigs,
        saveConnectorConfigs: (next: Array<Record<string, unknown>>) => {
          savedConfigs = next;
          return next;
        },
      }
    );
    expect(handledSave).toBe(true);
    expect(saveRes.statusCode).toBe(200);
    expect(savedConfigs[0].mcpUrl).toBe("https://custom-mcp.example/mcp");
    expect(savedConfigs[0].authToken).toBe("mcp-bearer-secret-123");
    expect(savedConfigs[0].refreshToken).toBe("");
    expect(savedConfigs[0].expiresAt).toBe(0);
    expect(savedConfigs[0].accountEmail).toBe("");
    expect(savedConfigs[0].accountName).toBe("");
    expect(savedConfigs[0].accountPicture).toBe("");

    // Subsequent /api/mcp/call without an inline authToken must resolve the saved MCP token cleanly
    let seenCallToken: string | null = null;
    let seenCallTool: string | null = null;
    const callRes = makeMockRes();
    const handledCall = await handleConnectorRoutes(
      { method: "POST", headers: {} } as unknown as http.IncomingMessage,
      callRes as unknown as http.ServerResponse,
      new URL("http://127.0.0.1:4242/api/mcp/call"),
      "/api/mcp/call",
      {
        readJsonBody: async () => ({
          mcpUrl: "https://custom-mcp.example/mcp",
          toolName: "drive_search",
          args: { q: "launch" },
        }),
        sendJson,
        loadConnectorConfigs: () => savedConfigs,
        callMcpTool: async (_url: string, toolName: string, _args: unknown, token: string) => {
          seenCallTool = toolName;
          seenCallToken = token;
          return { ok: true, text: "matched-files" };
        },
      }
    );
    expect(handledCall).toBe(true);
    expect(callRes.statusCode).toBe(200);
    expect(seenCallTool).toBe("drive_search");
    expect(seenCallToken).toBe("mcp-bearer-secret-123");
  });

  it("pure-Node PDF deflate fallback bounds cumulative ERR_BUFFER_TOO_LARGE bomb streams and stream count", async () => {
    const tmpProj = path.join(fakeHome, "OpenVideoProjects", `pdf_bomb_${Date.now()}.vproj`);
    fs.mkdirSync(tmpProj, { recursive: true });
    writeJsonAtomic(path.join(tmpProj, "project.json"), {
      name: "PDF Bomb Test",
      root_dir: tmpProj,
      project_dir: tmpProj,
      assets: [],
      timeline: { fps: 30, width: 1920, height: 1080, clips: [], audio_clips: [] },
    });

    try {
      // Build a tiny zlib stream that inflates to 6 MiB of zeroes (> 4 MiB per-stream cap -> ERR_BUFFER_TOO_LARGE)
      const bombPayload = zlib.deflateSync(Buffer.alloc(6 * 1024 * 1024, 0x41), { level: 9 });
      expect(bombPayload.byteLength).toBeLessThan(32 * 1024);
      const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n")];
      // Repeat 150 bomb streams (exceeds both 16 MiB cumulative cap and MAX_PDF_STREAMS=128)
      for (let i = 0; i < 150; i++) {
        chunks.push(Buffer.from(`${i + 1} 0 obj\n<< /Filter /FlateDecode >>\nstream\n`));
        chunks.push(bombPayload);
        chunks.push(Buffer.from("\nendstream\nendobj\n"));
      }
      chunks.push(Buffer.from("%%EOF\n"));
      const pdfBuf = Buffer.concat(chunks);

      const started = Date.now();
      const qs = new URLSearchParams({
        projectDir: tmpProj,
        fileName: "bomb_test.pdf",
        mimeType: "application/pdf",
      });
      const res = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: `/api/project/upload-raw?${qs.toString()}`,
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/octet-stream",
          "X-OpenVideo-Upload": "1",
        },
        body: pdfBuf,
      });
      const elapsedMs = Date.now() - started;
      expect(res.status).toBe(200);
      // Bounded at <= 4 bomb stream inflations (16 MiB) instead of 150 x 4 MiB (600 MiB)
      expect(elapsedMs).toBeLessThan(10_000);
    } finally {
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });

  it("POST /api/project/poster saves thumbs/poster.jpg atomically and enforces path + format guards", async () => {
    const validPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";
    const saveRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/poster",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: sampleProjectDir,
        dataUrl: validPng,
      }),
    });
    expect(saveRes.status).toBe(200);
    const savedJson = JSON.parse(saveRes.body.toString("utf8"));
    expect(savedJson.ok).toBe(true);
    const expectedPoster = path.join(sampleProjectDir, "thumbs", "poster.jpg");
    expect(fs.existsSync(expectedPoster)).toBe(true);
    expect(fs.statSync(expectedPoster).size).toBeGreaterThan(0);

    const traversalRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/poster",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: "/etc",
        dataUrl: validPng,
      }),
    });
    expect(traversalRes.status).toBe(403);

    const badFormatRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/poster",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: sampleProjectDir,
        dataUrl: "data:text/html;base64,PGh0bWw+PC9odG1sPg==",
      }),
    });
    expect(badFormatRes.status).toBe(400);

    // Pre-decode base64 size guard (> 600 KB encoded payload)
    const oversizedBase64 = `data:image/jpeg;base64,${"A".repeat(820_000)}`;
    const oversizedRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/poster",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: sampleProjectDir,
        dataUrl: oversizedBase64,
      }),
    });
    expect(oversizedRes.status).toBe(413);
  });

  it("POST /api/project/poster rejects symlinked thumbs/poster.jpg and listAvailableProjects ignores symlinked posters", async () => {
    const validPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";

    const outsideDir = path.join(tmpRoot, `outside_poster_dir_${Date.now()}`);
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsidePosterFile = path.join(outsideDir, "poster.jpg");
    fs.writeFileSync(outsidePosterFile, "original-outside-bytes", "utf8");

    // 1. Symlinked thumbs directory in tmpRoot project
    const symThumbsProj = path.join(tmpRoot, `sym_thumbs_${Date.now()}.vproj`);
    fs.mkdirSync(symThumbsProj, { recursive: true });
    writeJsonAtomic(path.join(symThumbsProj, "project.json"), {
      version: 1,
      id: "proj_sym_thumbs",
      name: "Symlink Thumbs Test",
      root_dir: symThumbsProj,
      project_dir: symThumbsProj,
      assets: [],
      branches: {
        main: {
          id: "tl-main",
          name: "main",
          width: 1920,
          height: 1080,
          fps: 30,
          video_clips: [],
          audio_clips: [],
          overlays: [],
          markers: [],
        },
      },
      active_branch: "main",
    });
    fs.symlinkSync(outsideDir, path.join(symThumbsProj, "thumbs"));

    const symThumbsWrite = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/poster",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: symThumbsProj,
        dataUrl: validPng,
      }),
    });
    expect(symThumbsWrite.status).toBe(403);
    expect(fs.readFileSync(outsidePosterFile, "utf8")).toBe("original-outside-bytes");

    // 2. Symlinked poster.jpg file in tmpRoot project
    const symPosterProj = path.join(tmpRoot, `sym_poster_${Date.now()}.vproj`);
    fs.mkdirSync(path.join(symPosterProj, "thumbs"), { recursive: true });
    writeJsonAtomic(path.join(symPosterProj, "project.json"), {
      version: 1,
      id: "proj_sym_poster",
      name: "Symlink Poster Test",
      root_dir: symPosterProj,
      project_dir: symPosterProj,
      assets: [],
      branches: {
        main: {
          id: "tl-main",
          name: "main",
          width: 1920,
          height: 1080,
          fps: 30,
          video_clips: [],
          audio_clips: [],
          overlays: [],
          markers: [],
        },
      },
      active_branch: "main",
    });
    fs.symlinkSync(outsidePosterFile, path.join(symPosterProj, "thumbs", "poster.jpg"));

    const symPosterWrite = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/project/poster",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectDir: symPosterProj,
        dataUrl: validPng,
      }),
    });
    expect(symPosterWrite.status).toBe(403);
    expect(fs.readFileSync(outsidePosterFile, "utf8")).toBe("original-outside-bytes");

    // 3. listAvailableProjects (GET /api/health) ignores symlinked thumbs & symlinked poster.jpg
    const createdDirs: string[] = [];
    try {
      const createProj = async (name: string) => {
        const res = await rawHttpRequest({
          port,
          method: "POST",
          reqPath: "/api/project/create-blank",
          headers: {
            Host: `127.0.0.1:${port}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name }),
        });
        expect(res.status).toBe(200);
        const proj = JSON.parse(res.body.toString("utf8"));
        createdDirs.push(proj.project_dir);
        return proj.project_dir as string;
      };

      const managedSymThumbs = await createProj("Managed Sym Thumbs");
      fs.symlinkSync(outsideDir, path.join(managedSymThumbs, "thumbs"));

      const managedSymPoster = await createProj("Managed Sym Poster");
      fs.mkdirSync(path.join(managedSymPoster, "thumbs"), { recursive: true });
      fs.symlinkSync(outsidePosterFile, path.join(managedSymPoster, "thumbs", "poster.jpg"));

      const healthRes = await rawHttpRequest({
        port,
        method: "GET",
        reqPath: "/api/health",
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(healthRes.status).toBe(200);
      const healthJson = JSON.parse(healthRes.body.toString("utf8"));
      const symThumbsEntry = healthJson.projects.find(
        (p: { projectDir: string }) => p.projectDir === managedSymThumbs
      );
      const symPosterEntry = healthJson.projects.find(
        (p: { projectDir: string }) => p.projectDir === managedSymPoster
      );
      expect(symThumbsEntry).toBeTruthy();
      expect(symThumbsEntry.hasPoster).toBe(false);
      expect(symThumbsEntry.thumbPath).toBeNull();
      expect(symPosterEntry).toBeTruthy();
      expect(symPosterEntry.hasPoster).toBe(false);
      expect(symPosterEntry.thumbPath).toBeNull();

      // After removing the symlink and saving a genuine poster, listAvailableProjects surfaces it
      fs.unlinkSync(path.join(managedSymPoster, "thumbs", "poster.jpg"));
      const realSave = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/project/poster",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          projectDir: managedSymPoster,
          dataUrl: validPng,
        }),
      });
      expect(realSave.status).toBe(200);

      const healthAfter = await rawHttpRequest({
        port,
        method: "GET",
        reqPath: "/api/health",
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(healthAfter.status).toBe(200);
      const afterEntry = JSON.parse(healthAfter.body.toString("utf8")).projects.find(
        (p: { projectDir: string }) => p.projectDir === managedSymPoster
      );
      expect(afterEntry).toBeTruthy();
      expect(afterEntry.hasPoster).toBe(true);
      expect(afterEntry.thumbPath).toBe(path.join(managedSymPoster, "thumbs", "poster.jpg"));
    } finally {
      for (const dir of createdDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("POST /api/project/discard-if-empty removes untouched managed empty drafts and rejects unsafe targets", async () => {
    const postDiscard = (projectDir: string) =>
      rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/project/discard-if-empty",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ projectDir }),
      });

    const createManaged = async (name: string) => {
      const res = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/project/create-blank",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name }),
      });
      expect(res.status).toBe(200);
      return JSON.parse(res.body.toString("utf8")).project_dir as string;
    };

    const cleanupPaths: string[] = [];
    try {
      // 1. Legitimate untouched empty draft under managed eval/output IS discarded
      const managedEmptyDir = await createManaged("Untitled Cut");
      cleanupPaths.push(managedEmptyDir);
      const managedRoot = path.dirname(managedEmptyDir);

      const discardEmpty = await postDiscard(managedEmptyDir);
      expect(discardEmpty.status).toBe(200);
      expect(JSON.parse(discardEmpty.body.toString("utf8")).discarded).toBe(true);
      expect(fs.existsSync(managedEmptyDir)).toBe(false);

      // 2. Non-empty managed project (custom name) must NEVER be discarded
      const managedNamedDir = await createManaged("Security Test Named");
      cleanupPaths.push(managedNamedDir);
      const keepNamed = await postDiscard(managedNamedDir);
      expect(keepNamed.status).toBe(200);
      expect(JSON.parse(keepNamed.body.toString("utf8")).discarded).toBe(false);
      expect(fs.existsSync(managedNamedDir)).toBe(true);

      // 3. Unmanaged / outside-root .vproj directory must be rejected (403) and NEVER deleted
      const outsideEmptyDir = path.join(tmpRoot, `outside_empty_${Date.now()}.vproj`);
      fs.mkdirSync(path.join(outsideEmptyDir, "uploads"), { recursive: true });
      writeJsonAtomic(path.join(outsideEmptyDir, "project.json"), {
        version: 1,
        id: "proj_outside_empty",
        name: "Untitled Cut",
        root_dir: path.join(outsideEmptyDir, "uploads"),
        project_dir: outsideEmptyDir,
        assets: [],
        branches: {
          main: {
            id: "tl-main",
            name: "main",
            width: 1920,
            height: 1080,
            fps: 30,
            video_clips: [],
            audio_clips: [],
            overlays: [],
            markers: [],
          },
        },
        active_branch: "main",
        story_plan: null,
        pending_diff: null,
      });
      const outsideRes = await postDiscard(outsideEmptyDir);
      expect(outsideRes.status).toBe(403);
      expect(fs.existsSync(outsideEmptyDir)).toBe(true);

      // 4. Non-.vproj directory inside managedRoot must be rejected (403) and NEVER deleted
      const nonVprojDir = path.join(managedRoot, `not_vproj_${Date.now()}`);
      cleanupPaths.push(nonVprojDir);
      fs.mkdirSync(nonVprojDir, { recursive: true });
      writeJsonAtomic(path.join(nonVprojDir, "project.json"), {
        version: 1,
        id: "proj_non_vproj",
        name: "Untitled Cut",
        root_dir: nonVprojDir,
        project_dir: nonVprojDir,
        assets: [],
        branches: { main: { id: "tl-main", name: "main", video_clips: [], audio_clips: [], overlays: [], markers: [] } },
        active_branch: "main",
      });
      const nonVprojRes = await postDiscard(nonVprojDir);
      expect(nonVprojRes.status).toBe(403);
      expect(fs.existsSync(nonVprojDir)).toBe(true);

      // 5. Symlinked .vproj directory inside managedRoot (with or without trailing slash) must be rejected (403)
      const symProjectDir = path.join(managedRoot, `sym_empty_${Date.now()}.vproj`);
      cleanupPaths.push(symProjectDir);
      fs.symlinkSync(outsideEmptyDir, symProjectDir);
      const symRes = await postDiscard(symProjectDir);
      expect(symRes.status).toBe(403);
      const symTrailingSlashRes = await postDiscard(`${symProjectDir}/`);
      expect(symTrailingSlashRes.status).toBe(403);
      expect(fs.existsSync(outsideEmptyDir)).toBe(true);
      expect(fs.lstatSync(symProjectDir).isSymbolicLink()).toBe(true);

      // 6. Managed .vproj with symlinked project.json must be rejected (403) and NEVER deleted
      const symPjDir = path.join(managedRoot, `sym_pj_${Date.now()}.vproj`);
      cleanupPaths.push(symPjDir);
      fs.mkdirSync(symPjDir, { recursive: true });
      fs.symlinkSync(path.join(outsideEmptyDir, "project.json"), path.join(symPjDir, "project.json"));
      const symPjRes = await postDiscard(symPjDir);
      expect(symPjRes.status).toBe(403);
      expect(fs.existsSync(symPjDir)).toBe(true);

      // 7. Managed .vproj with arbitrary `{}` project.json must NEVER be treated as an empty draft
      const arbitraryJsonDir = path.join(managedRoot, `arbitrary_json_${Date.now()}.vproj`);
      cleanupPaths.push(arbitraryJsonDir);
      fs.mkdirSync(arbitraryJsonDir, { recursive: true });
      fs.writeFileSync(path.join(arbitraryJsonDir, "project.json"), "{}", "utf8");
      const arbitraryRes = await postDiscard(arbitraryJsonDir);
      expect(arbitraryRes.status).toBe(200);
      expect(JSON.parse(arbitraryRes.body.toString("utf8")).discarded).toBe(false);
      expect(fs.existsSync(arbitraryJsonDir)).toBe(true);
    } finally {
      for (const p of cleanupPaths) {
        try {
          if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p);
          else fs.rmSync(p, { recursive: true, force: true });
        } catch {
          // already removed
        }
      }
    }
  });

  it("listAvailableProjects ignores symlinked review_frames/ and symlinked/dangling frame entries without aborting valid frames", async () => {
    const outsideFramesDir = path.join(tmpRoot, `outside_review_frames_${Date.now()}`);
    fs.mkdirSync(outsideFramesDir, { recursive: true });
    const outsideFrame = path.join(outsideFramesDir, "rv_outside_1.jpg");
    fs.writeFileSync(outsideFrame, "outside-frame-bytes", "utf8");

    const createdDirs: string[] = [];
    const createMotionProj = async (name: string) => {
      const res = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/project/create-blank",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name }),
      });
      expect(res.status).toBe(200);
      const proj = JSON.parse(res.body.toString("utf8"));
      createdDirs.push(proj.project_dir);
      proj.branches.main.overlays.push({
        id: "ov01",
        kind: "title",
        text: "Motion Card",
        timeline_start: 0,
        duration: 5,
      });
      writeJsonAtomic(path.join(proj.project_dir, "project.json"), proj);
      return proj.project_dir as string;
    };

    try {
      // 1. Symlinked review_frames/ directory must be ignored
      const symReviewDirProj = await createMotionProj("Sym Review Dir");
      fs.symlinkSync(outsideFramesDir, path.join(symReviewDirProj, "review_frames"));

      // 2. Real review_frames/ with symlinked frame + dangling symlink + valid regular frame
      const mixedReviewProj = await createMotionProj("Mixed Review Frames");
      const mixedReviewDir = path.join(mixedReviewProj, "review_frames");
      fs.mkdirSync(mixedReviewDir, { recursive: true });
      fs.symlinkSync(outsideFrame, path.join(mixedReviewDir, "rv_sym_1.jpg"));
      fs.symlinkSync(path.join(outsideFramesDir, "nonexistent.jpg"), path.join(mixedReviewDir, "rv_dangling_2.jpg"));
      const validFramePath = path.join(mixedReviewDir, "rv_valid_0.jpg");
      fs.writeFileSync(validFramePath, "valid-frame-bytes", "utf8");

      // 3. Real review_frames/ containing only symlinked + dangling entries
      const onlySymReviewProj = await createMotionProj("Only Sym Review Frames");
      const onlySymReviewDir = path.join(onlySymReviewProj, "review_frames");
      fs.mkdirSync(onlySymReviewDir, { recursive: true });
      fs.symlinkSync(outsideFrame, path.join(onlySymReviewDir, "rv_sym_1.jpg"));
      fs.symlinkSync(path.join(outsideFramesDir, "missing.jpg"), path.join(onlySymReviewDir, "rv_dangling_2.jpg"));

      const healthRes = await rawHttpRequest({
        port,
        method: "GET",
        reqPath: "/api/health",
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(healthRes.status).toBe(200);
      const projects = JSON.parse(healthRes.body.toString("utf8")).projects as Array<{
        projectDir: string;
        thumbPath: string | null;
      }>;

      const symDirEntry = projects.find((p) => p.projectDir === symReviewDirProj);
      const mixedEntry = projects.find((p) => p.projectDir === mixedReviewProj);
      const onlySymEntry = projects.find((p) => p.projectDir === onlySymReviewProj);

      expect(symDirEntry).toBeTruthy();
      expect(symDirEntry?.thumbPath).toBeNull();

      expect(mixedEntry).toBeTruthy();
      expect(mixedEntry?.thumbPath).toBe(validFramePath);

      expect(onlySymEntry).toBeTruthy();
      expect(onlySymEntry?.thumbPath).toBeNull();
    } finally {
      for (const dir of createdDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
