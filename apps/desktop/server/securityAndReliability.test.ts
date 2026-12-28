import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "./jsonAtomic.mjs";
import { renderOAuthCallbackHtml } from "./googleOAuth.mjs";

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
  body?: string;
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
});
