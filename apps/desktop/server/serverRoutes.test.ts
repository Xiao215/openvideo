import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_SERVER_PATH = path.join(__dirname, "devServer.mjs");
const REPO_ROOT = path.resolve(__dirname, "../../..");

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

function rawRequest({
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
        res.on("end", () =>
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function jsonPost(port: number, reqPath: string, payload: unknown, extraHeaders: Record<string, string> = {}) {
  const raw = JSON.stringify(payload);
  const res = await rawRequest({
    port,
    method: "POST",
    reqPath,
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(raw)),
      ...extraHeaders,
    },
    body: raw,
  });
  let json: any = null;
  try {
    json = JSON.parse(res.body.toString("utf8"));
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, raw: res.body.toString("utf8") };
}

async function jsonGet(port: number, reqPath: string, extraHeaders: Record<string, string> = {}) {
  const res = await rawRequest({
    port,
    method: "GET",
    reqPath,
    headers: extraHeaders,
  });
  let json: any = null;
  try {
    json = JSON.parse(res.body.toString("utf8"));
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, raw: res.body.toString("utf8") };
}

async function waitForHealth(port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await rawRequest({ port, reqPath: "/api/health" });
      if (res.status === 200) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`devServer did not become healthy on port ${port}`);
}

describe("devServer route contracts and security boundaries", () => {
  let port = 0;
  let serverProc: ChildProcess | null = null;
  let isolatedHome = "";
  let scratchDir = "";
  const createdProjectDirs = new Set<string>();

  beforeAll(async () => {
    port = await findFreePort();
    isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-routes-home-"));
    scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-routes-scratch-"));

    serverProc = spawn(process.execPath, [DEV_SERVER_PATH], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        STUDIO_API_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForHealth(port);
  }, 20_000);

  afterAll(async () => {
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          serverProc?.kill("SIGKILL");
          resolve();
        }, 3000);
        serverProc?.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    for (const dir of createdProjectDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (isolatedHome) fs.rmSync(isolatedHome, { recursive: true, force: true });
    if (scratchDir) fs.rmSync(scratchDir, { recursive: true, force: true });
  });

  describe("JSON body parsing and media-type guards", () => {
    it("rejects null, array, primitive, and malformed JSON bodies with 400 and missing Content-Type with 415", async () => {
      for (const raw of ["null", "[]", '"hello"', "123", "{not-json"]) {
        const res = await rawRequest({
          port,
          method: "POST",
          reqPath: "/api/local/browse-folder",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": String(Buffer.byteLength(raw)),
          },
          body: raw,
        });
        expect(res.status, `payload ${raw}`).toBe(400);
      }

      const missingCt = await rawRequest({
        port,
        method: "POST",
        reqPath: "/api/local/browse-folder",
        headers: {
          "Content-Length": "15",
        },
        body: '{"dirPath":"/"}',
      });
      expect(missingCt.status).toBe(415);
    });
  });

  describe("projectStateRoutes lifecycle and symlink defense", () => {
    it("supports create-blank -> load -> save -> rename -> duplicate -> state -> delete cleanly", async () => {
      const created = await jsonPost(port, "/api/project/create-blank", {
        name: "Routes Test Project",
        width: 1280,
        height: 720,
        fps: 24,
      });
      expect(created.status).toBe(200);
      const projDir = String(created.json?.project_dir || "");
      expect(projDir).toMatch(/\.vproj$/);
      createdProjectDirs.add(projDir);
      expect(created.json?.branches?.main?.fps).toBe(24);

      const loaded = await jsonPost(port, "/api/project/load", { projectDir: projDir });
      expect(loaded.status).toBe(200);
      expect(loaded.json?.name).toBe("Routes Test Project");

      const saved = await jsonPost(port, "/api/project/save", {
        project: { ...loaded.json, name: "Saved Project" },
      });
      expect(saved.status).toBe(200);
      expect(saved.json?.ok).toBe(true);

      const renamed = await jsonPost(port, "/api/project/rename", {
        projectDir: projDir,
        name: "Renamed Project",
      });
      expect(renamed.status).toBe(200);
      expect(renamed.json?.project?.name).toBe("Renamed Project");

      // Duplicate concurrently to confirm random suffix prevents same-millisecond directory collisions
      const [dupA, dupB] = await Promise.all([
        jsonPost(port, "/api/project/duplicate", { projectDir: projDir, name: "Dup Run" }),
        jsonPost(port, "/api/project/duplicate", { projectDir: projDir, name: "Dup Run" }),
      ]);
      expect(dupA.status).toBe(200);
      expect(dupB.status).toBe(200);
      const dirA = String(dupA.json?.project?.project_dir || "");
      const dirB = String(dupB.json?.project?.project_dir || "");
      createdProjectDirs.add(dirA);
      createdProjectDirs.add(dirB);
      expect(dirA).not.toBe(dirB);
      expect(fs.existsSync(path.join(dirA, "project.json"))).toBe(true);
      expect(fs.existsSync(path.join(dirB, "project.json"))).toBe(true);

      // State round-trip (chat + OPENVIDEO.md memory + sessionMemory)
      const saveState = await jsonPost(port, "/api/project/state", {
        projectDir: projDir,
        messages: [{ id: "m1", role: "user", text: "Trim intro", ts: 1 }],
        memory: "# Project Memory\nKeep cuts crisp.",
        sessionMemory: { version: 1, summaries: ["trimmed intro"] },
      });
      expect(saveState.status).toBe(200);

      const loadState = await jsonGet(port, `/api/project/state?projectDir=${encodeURIComponent(projDir)}`);
      expect(loadState.status).toBe(200);
      expect(loadState.json?.messages).toHaveLength(1);
      expect(loadState.json?.memory).toContain("Keep cuts crisp.");
      expect(loadState.json?.sessionMemory?.summaries).toEqual(["trimmed intro"]);

      // Symlinked OPENVIDEO.md must be refused instead of overwritten
      const memoryFile = path.join(projDir, "OPENVIDEO.md");
      const victimFile = path.join(scratchDir, "victim.txt");
      fs.writeFileSync(victimFile, "UNTOUCHED", "utf8");
      fs.rmSync(memoryFile, { force: true });
      fs.symlinkSync(victimFile, memoryFile);

      const symWrite = await jsonPost(port, "/api/project/state", {
        projectDir: projDir,
        memory: "OVERWRITTEN",
      });
      expect(symWrite.status).toBe(403);
      expect(fs.readFileSync(victimFile, "utf8")).toBe("UNTOUCHED");

      // Delete normal project succeeds and removes directory
      const delA = await jsonPost(port, "/api/project/delete", { projectDir: dirA });
      expect(delA.status).toBe(200);
      expect(fs.existsSync(dirA)).toBe(false);
      createdProjectDirs.delete(dirA);

      // Symlinked .vproj directory must be rejected by /api/project/delete without touching target
      const realTargetDir = path.join(scratchDir, "precious_dir");
      fs.mkdirSync(realTargetDir, { recursive: true });
      fs.writeFileSync(path.join(realTargetDir, "keep.txt"), "safe");
      const symlinkProj = path.join(REPO_ROOT, "eval", "output", `symlink_guard_${Date.now()}.vproj`);
      fs.mkdirSync(path.dirname(symlinkProj), { recursive: true });
      fs.symlinkSync(realTargetDir, symlinkProj);
      createdProjectDirs.add(symlinkProj);

      const delSymlink = await jsonPost(port, "/api/project/delete", { projectDir: symlinkProj });
      expect(delSymlink.status).toBe(403);
      expect(fs.existsSync(path.join(realTargetDir, "keep.txt"))).toBe(true);
    });
  });

  describe("localMediaRoutes, thumbnail cap, and /api/index path guards", () => {
    it("blocks sensitive paths (/etc, /proc, NUL) and enforces safe remove-asset + thumb size caps", async () => {
      // browse-folder blocks Linux sensitive paths and NUL bytes
      for (const badDir of ["/etc", "/proc", "/sys", `${scratchDir}\0evil`]) {
        const res = await jsonPost(port, "/api/local/browse-folder", { dirPath: badDir });
        expect(res.status, `browse-folder ${badDir}`).toBe(403);
      }

      // browse-folder lists normal media/data files and skips dotfiles
      const mediaFolder = path.join(scratchDir, "browse_ok");
      fs.mkdirSync(mediaFolder, { recursive: true });
      fs.writeFileSync(path.join(mediaFolder, "notes.txt"), "line1\nline2\nkeyword line3\n", "utf8");
      fs.writeFileSync(path.join(mediaFolder, ".hidden.txt"), "secret", "utf8");
      const okBrowse = await jsonPost(port, "/api/local/browse-folder", { dirPath: mediaFolder });
      expect(okBrowse.status).toBe(200);
      expect(okBrowse.json?.files?.map((f: any) => f.name)).toEqual(["notes.txt"]);

      // /api/index blocks sensitive paths BEFORE existsSync and rejects root "/"
      const idxProc = await jsonPost(port, "/api/index", { rootDir: "/proc/nonexistent_dir_xyz" });
      expect(idxProc.status).toBe(403);
      const idxRoot = await jsonPost(port, "/api/index", { rootDir: "/" });
      expect([400, 403]).toContain(idxRoot.status);

      // /api/thumb-base64: 403 sensitive, 404 missing, 413 oversized (>12 MiB), 200 valid small image
      const thumbEtc = await jsonGet(port, `/api/thumb-base64?path=${encodeURIComponent("/etc/passwd")}`);
      expect(thumbEtc.status).toBe(403);
      const thumbMissing = await jsonGet(
        port,
        `/api/thumb-base64?path=${encodeURIComponent(path.join(scratchDir, "missing.png"))}`
      );
      expect(thumbMissing.status).toBe(404);

      const smallPng = path.join(scratchDir, "small.png");
      fs.writeFileSync(smallPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const thumbOk = await jsonGet(port, `/api/thumb-base64?path=${encodeURIComponent(smallPng)}`);
      expect(thumbOk.status).toBe(200);
      expect(thumbOk.json?.base64).toBe(fs.readFileSync(smallPng).toString("base64"));

      const hugePng = path.join(scratchDir, "huge.png");
      const fd = fs.openSync(hugePng, "w");
      fs.ftruncateSync(fd, 13 * 1024 * 1024);
      fs.closeSync(fd);
      const thumbHuge = await jsonGet(port, `/api/thumb-base64?path=${encodeURIComponent(hugePng)}`);
      expect(thumbHuge.status).toBe(413);

      // read-data-asset + remove-asset (does NOT delete external file outside projectDir)
      const created = await jsonPost(port, "/api/project/create-blank", { name: "Media Guard Test" });
      const projDir = String(created.json?.project_dir || "");
      createdProjectDirs.add(projDir);
      const externalDoc = path.join(scratchDir, "external_notes.txt");
      fs.writeFileSync(externalDoc, "alpha\nbeta match\ngamma\n", "utf8");
      const pfile = path.join(projDir, "project.json");
      const proj = JSON.parse(fs.readFileSync(pfile, "utf8"));
      proj.assets.push({
        id: "doc-ext",
        filename: "external_notes.txt",
        path: externalDoc,
        kind: "data",
      });
      fs.writeFileSync(pfile, JSON.stringify(proj, null, 2));

      const readRes = await jsonPost(port, "/api/project/read-data-asset", {
        projectDir: projDir,
        assetId: "doc-ext",
        query: "match",
      });
      expect(readRes.status).toBe(200);
      expect(readRes.json?.matchedLines).toBe(1);
      expect(readRes.json?.content).toContain("beta match");

      const rmRes = await jsonPost(port, "/api/project/remove-asset", {
        projectDir: projDir,
        assetId: "doc-ext",
      });
      expect(rmRes.status).toBe(200);
      expect(rmRes.json?.project?.assets).toHaveLength(0);
      // External file must remain intact on disk
      expect(fs.existsSync(externalDoc)).toBe(true);
    });
  });

  describe("aiProxyRoute and settingsRoutes", () => {
    it("enforces AI proxy path allowlist and passive probe behavior", async () => {
      const badPath = await jsonPost(port, "/api/ai/proxy", {
        url: "http://127.0.0.1:11434/admin/shutdown",
        method: "POST",
      });
      expect(badPath.status).toBe(403);

      // Passive probe against an unused standard local LLM port returns 200 { reachable: false }
      const deadPort = await findFreePort();
      // Configure the ephemeral port in settings so loopback origin policy allows probing it
      const saveSettings = await jsonPost(port, "/api/settings", {
        user: { ai: { baseUrl: `http://127.0.0.1:${deadPort}/v1` } },
      });
      expect(saveSettings.status).toBe(200);

      const probe = await jsonPost(port, "/api/ai/proxy", {
        url: `http://127.0.0.1:${deadPort}/v1/models`,
        method: "GET",
        probe: true,
      });
      expect(probe.status).toBe(200);
      expect(probe.json?.reachable).toBe(false);
    });

    it("persists settings in isolated HOME and rejects cross-site Origins", async () => {
      const save = await jsonPost(port, "/api/settings", {
        user: { ai: { model: "test-model-r2" } },
      });
      expect(save.status).toBe(200);
      expect(save.json?.user?.ai?.model).toBe("test-model-r2");

      const load = await jsonGet(port, "/api/settings");
      expect(load.status).toBe(200);
      expect(load.json?.user?.ai?.model).toBe("test-model-r2");
      expect(String(load.json?.settingsPath || "")).toContain(isolatedHome);

      const crossSite = await jsonPost(
        port,
        "/api/settings",
        { user: { ai: { model: "evil" } } },
        { Origin: "https://evil.example" }
      );
      expect(crossSite.status).toBe(403);
    });
  });
});
