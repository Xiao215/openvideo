import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error ESM route module without .d.ts
import { handleReferenceBlueprintRoutes } from "./routes/referenceBlueprintRoutes.mjs";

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

async function jsonPost(
  port: number,
  reqPath: string,
  payload: unknown,
  extraHeaders: Record<string, string> = {}
) {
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

async function jsonGet(
  port: number,
  reqPath: string,
  extraHeaders: Record<string, string> = {}
) {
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
      // retry until server starts listening
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`devServer did not become healthy on port ${port}`);
}

describe("referenceBlueprintRoutes HTTP integration and security boundaries", () => {
  let port = 0;
  let serverProc: ChildProcess | null = null;
  let isolatedHome = "";
  let scratchDir = "";

  beforeAll(async () => {
    port = await findFreePort();
    isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-refbp-home-"));
    scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-refbp-scratch-"));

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
    if (isolatedHome) fs.rmSync(isolatedHome, { recursive: true, force: true });
    if (scratchDir) fs.rmSync(scratchDir, { recursive: true, force: true });
  });

  describe("POST /api/reference/analyze-local security & validation", () => {
    it("rejects sensitive paths, NUL bytes, and symlink escapes with 403", async () => {
      const blockedCases = [
        "/etc/passwd",
        "/proc/self/environ",
        "~/.ssh/id_rsa",
        `${path.join(scratchDir, "clip.mp4")}\0.txt`,
      ];
      for (const filePath of blockedCases) {
        const res = await jsonPost(
          port,
          "/api/reference/analyze-local",
          { filePath },
          { Origin: "tauri://localhost" }
        );
        expect(res.status, `blocked path ${JSON.stringify(filePath)}`).toBe(403);
        expect(res.headers["access-control-allow-origin"]).toBe("tauri://localhost");
      }

      // Symlink masquerading as .mp4 pointing at /etc/passwd must also be rejected with 403
      const evilLink = path.join(scratchDir, "disguised.mp4");
      fs.symlinkSync("/etc/passwd", evilLink);
      const linkRes = await jsonPost(port, "/api/reference/analyze-local", { filePath: evilLink });
      expect(linkRes.status).toBe(403);
    });

    it("rejects empty path (400), non-video .txt file (400), missing file (404), and directory (404)", async () => {
      const emptyRes = await jsonPost(port, "/api/reference/analyze-local", { filePath: "   " });
      expect(emptyRes.status).toBe(400);

      const txtFile = path.join(scratchDir, "notes.txt");
      fs.writeFileSync(txtFile, "plain text", "utf8");
      const txtRes = await jsonPost(port, "/api/reference/analyze-local", { filePath: txtFile });
      expect(txtRes.status).toBe(400);

      const missingRes = await jsonPost(port, "/api/reference/analyze-local", {
        filePath: path.join(scratchDir, "nonexistent_clip.mp4"),
      });
      expect(missingRes.status).toBe(404);

      const dirRes = await jsonPost(port, "/api/reference/analyze-local", {
        filePath: scratchDir,
      });
      expect(dirRes.status).toBe(404);
    });

    it("enforces JSON body & Content-Type guards on analyze-local", async () => {
      const missingCt = await rawRequest({
        port,
        method: "POST",
        reqPath: "/api/reference/analyze-local",
        headers: { "Content-Length": "2" },
        body: "{}",
      });
      expect(missingCt.status).toBe(415);

      const arrBody = await rawRequest({
        port,
        method: "POST",
        reqPath: "/api/reference/analyze-local",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": "2",
        },
        body: "[]",
      });
      expect(arrBody.status).toBe(400);
    });
  });

  describe("Style Blueprint recipes CRUD and symlink / traversal defenses", () => {
    it("supports GET empty -> POST save -> GET sorted round-trip -> POST delete -> GET empty", async () => {
      const initial = await jsonGet(port, "/api/reference/recipes", {
        Origin: "http://localhost:1425",
      });
      expect(initial.status).toBe(200);
      expect(initial.headers["access-control-allow-origin"]).toBe("http://localhost:1425");
      expect(initial.json).toEqual({ ok: true, recipes: [] });

      // Validation errors
      const badBody = await jsonPost(port, "/api/reference/recipes", { recipe: null });
      expect(badBody.status).toBe(400);
      const missingName = await jsonPost(port, "/api/reference/recipes", {
        recipe: { id: "valid_id", name: "   " },
      });
      expect(missingName.status).toBe(400);

      // Save older recipe with explicit valid ID
      const saveOld = await jsonPost(port, "/api/reference/recipes", {
        recipe: {
          id: "editorial_minimal_01",
          name: "Editorial Minimal",
          created_at: "2026-01-01T10:00:00.000Z",
          pacing: { median_shot_sec: 2.8 },
        },
      });
      expect(saveOld.status).toBe(200);
      expect(saveOld.json?.ok).toBe(true);
      expect(saveOld.json?.recipe?.id).toBe("editorial_minimal_01");

      // Save newer recipe with invalid traversal ID -> server sanitizes by generating bp_*
      const saveNew = await jsonPost(port, "/api/reference/recipes", {
        recipe: {
          id: "../escape_attempt",
          name: "Kinetic Launch",
          created_at: "2026-06-15T12:00:00.000Z",
          pacing: { median_shot_sec: 1.1 },
        },
      });
      expect(saveNew.status).toBe(200);
      expect(saveNew.json?.ok).toBe(true);
      const generatedId = String(saveNew.json?.recipe?.id || "");
      expect(generatedId).toMatch(/^bp_\d+_[a-f0-9]{8}$/);

      // Place corrupt JSON and non-.json file in style_recipes -> GET should skip both gracefully
      const recipesDir = path.join(isolatedHome, ".openvideo", "style_recipes");
      fs.writeFileSync(path.join(recipesDir, "corrupt.json"), "{broken json", "utf8");
      fs.writeFileSync(path.join(recipesDir, "readme.txt"), "ignore me", "utf8");

      const listed = await jsonGet(port, "/api/reference/recipes");
      expect(listed.status).toBe(200);
      expect(listed.json?.ok).toBe(true);
      expect(listed.json?.recipes.map((r: any) => r.id)).toEqual([
        generatedId,
        "editorial_minimal_01",
      ]);

      // Verify restrictive file permissions on POSIX
      if (process.platform !== "win32") {
        const mode = fs.statSync(path.join(recipesDir, "editorial_minimal_01.json")).mode & 0o777;
        expect(mode).toBe(0o600);
      }

      // Delete first recipe and verify idempotent second delete
      const del1 = await jsonPost(port, "/api/reference/recipes/delete", {
        id: "editorial_minimal_01",
      });
      expect(del1.status).toBe(200);
      expect(del1.json).toEqual({ ok: true, deleted: true });

      const del1Again = await jsonPost(port, "/api/reference/recipes/delete", {
        id: "editorial_minimal_01",
      });
      expect(del1Again.status).toBe(200);
      expect(del1Again.json).toEqual({ ok: true, deleted: false });

      // Delete second recipe
      const del2 = await jsonPost(port, "/api/reference/recipes/delete", { id: generatedId });
      expect(del2.status).toBe(200);
      expect(del2.json).toEqual({ ok: true, deleted: true });

      // Clean up corrupt/txt fixtures before final empty check
      fs.rmSync(path.join(recipesDir, "corrupt.json"), { force: true });
      fs.rmSync(path.join(recipesDir, "readme.txt"), { force: true });

      const emptyAgain = await jsonGet(port, "/api/reference/recipes");
      expect(emptyAgain.status).toBe(200);
      expect(emptyAgain.json).toEqual({ ok: true, recipes: [] });
    });

    it("rejects path-traversal and Windows reserved device IDs on delete (400) and sanitizes reserved IDs on save", async () => {
      for (const badId of [
        "../evil",
        "..\\evil",
        "sub/id",
        ".dotstart",
        "",
        "id with spaces",
        "CON",
        "con",
        "NUL",
        "PRN",
        "AUX",
        "COM1",
        "lpt9",
      ]) {
        const res = await jsonPost(port, "/api/reference/recipes/delete", { id: badId });
        expect(res.status, `bad id ${JSON.stringify(badId)}`).toBe(400);
      }

      // Reserved Windows names on save are sanitized into bp_* IDs rather than creating CON.json / NUL.json
      for (const reserved of ["CON", "NUL"]) {
        const saved = await jsonPost(port, "/api/reference/recipes", {
          recipe: { id: reserved, name: `Safe ${reserved}` },
        });
        expect(saved.status).toBe(200);
        const generatedId = String(saved.json?.recipe?.id || "");
        expect(generatedId).toMatch(/^bp_\d+_[a-f0-9]{8}$/);
        const del = await jsonPost(port, "/api/reference/recipes/delete", { id: generatedId });
        expect(del.status).toBe(200);
      }
    });

    it("refuses to read, overwrite, or delete symlinked recipe files (403) without touching outside target", async () => {
      const recipesDir = path.join(isolatedHome, ".openvideo", "style_recipes");
      fs.mkdirSync(recipesDir, { recursive: true, mode: 0o700 });

      const outsideSentinel = path.join(scratchDir, "outside-secret.json");
      const originalContent = JSON.stringify({ secret: "DO_NOT_TOUCH", name: "Outside" });
      fs.writeFileSync(outsideSentinel, originalContent, "utf8");

      const symlinkRecipe = path.join(recipesDir, "linked_recipe.json");
      fs.symlinkSync(outsideSentinel, symlinkRecipe);

      // GET skips symlinked recipe
      const listed = await jsonGet(port, "/api/reference/recipes");
      expect(listed.status).toBe(200);
      expect(listed.json?.recipes.some((r: any) => r.secret === "DO_NOT_TOUCH")).toBe(false);

      // POST refuses to overwrite symlinked recipe file
      const overwriteRes = await jsonPost(port, "/api/reference/recipes", {
        recipe: { id: "linked_recipe", name: "Attempted Overwrite" },
      });
      expect(overwriteRes.status).toBe(403);
      expect(fs.readFileSync(outsideSentinel, "utf8")).toBe(originalContent);

      // POST delete refuses to delete symlinked recipe file
      const deleteRes = await jsonPost(port, "/api/reference/recipes/delete", {
        id: "linked_recipe",
      });
      expect(deleteRes.status).toBe(403);
      expect(fs.existsSync(outsideSentinel)).toBe(true);
      expect(fs.readFileSync(outsideSentinel, "utf8")).toBe(originalContent);
      expect(fs.lstatSync(symlinkRecipe).isSymbolicLink()).toBe(true);

      // Dangling symlink is also blocked on overwrite and delete
      const danglingLink = path.join(recipesDir, "dangling_recipe.json");
      fs.symlinkSync(path.join(scratchDir, "does-not-exist.json"), danglingLink);

      const danglingSave = await jsonPost(port, "/api/reference/recipes", {
        recipe: { id: "dangling_recipe", name: "Dangling" },
      });
      expect(danglingSave.status).toBe(403);

      const danglingDel = await jsonPost(port, "/api/reference/recipes/delete", {
        id: "dangling_recipe",
      });
      expect(danglingDel.status).toBe(403);
    });

    it("rejects GET, POST, and delete with 403 when ~/.openvideo or style_recipes directory is a symlink", async () => {
      const openvideoDir = path.join(isolatedHome, ".openvideo");
      const recipesDir = path.join(openvideoDir, "style_recipes");
      const outsideDir = path.join(scratchDir, "outside-recipes-target");
      fs.mkdirSync(outsideDir, { recursive: true });

      // 1) style_recipes directory itself is a symlink -> 403 on GET, POST, delete
      fs.rmSync(recipesDir, { recursive: true, force: true });
      fs.mkdirSync(openvideoDir, { recursive: true, mode: 0o700 });
      fs.symlinkSync(outsideDir, recipesDir);

      expect((await jsonGet(port, "/api/reference/recipes")).status).toBe(403);
      expect(
        (
          await jsonPost(port, "/api/reference/recipes", {
            recipe: { id: "dir_link_test", name: "Blocked Dir Link" },
          })
        ).status
      ).toBe(403);
      expect(
        (await jsonPost(port, "/api/reference/recipes/delete", { id: "dir_link_test" })).status
      ).toBe(403);
      expect(fs.readdirSync(outsideDir)).toEqual([]);

      // 2) ~/.openvideo parent directory itself is a symlink -> 403 on GET, POST, delete
      fs.rmSync(openvideoDir, { recursive: true, force: true });
      fs.symlinkSync(outsideDir, openvideoDir);

      expect((await jsonGet(port, "/api/reference/recipes")).status).toBe(403);
      expect(
        (
          await jsonPost(port, "/api/reference/recipes", {
            recipe: { id: "parent_link_test", name: "Blocked Parent Link" },
          })
        ).status
      ).toBe(403);
      expect(
        (await jsonPost(port, "/api/reference/recipes/delete", { id: "parent_link_test" })).status
      ).toBe(403);

      // Restore clean state inside isolatedHome
      fs.rmSync(openvideoDir, { recursive: true, force: true });
    });
  });
});

describe("handleReferenceBlueprintRoutes analyze-local unit happy path & cleanup", () => {
  let unitTempDir = "";
  let unitHomeDir = "";

  beforeAll(() => {
    unitTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-refbp-unit-"));
    unitHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), "openvideo-refbp-unithome-"));
  });

  afterAll(() => {
    if (unitTempDir) fs.rmSync(unitTempDir, { recursive: true, force: true });
    if (unitHomeDir) fs.rmSync(unitHomeDir, { recursive: true, force: true });
  });

  function resolveRealPathSafe(targetPath: string) {
    const abs = path.resolve(String(targetPath || ""));
    try {
      return fs.realpathSync(abs);
    } catch {
      return abs;
    }
  }

  function isPathInside(childPath: string, rootDir: string, allowSelf = false) {
    const realChild = resolveRealPathSafe(childPath);
    const realRoot = resolveRealPathSafe(rootDir);
    const rel = path.relative(realRoot, realChild);
    if (rel === "") return allowSelf;
    return !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  it("analyzes ~/video.mp4 with mocked runCli, nullifies deleted temp contact_sheet_path, and does not mis-expand ~otheruser", async () => {
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    process.env.HOME = unitHomeDir;
    process.env.USERPROFILE = unitHomeDir;
    try {
      const sampleVideo = path.join(unitHomeDir, "ref_sample.mp4");
      fs.writeFileSync(sampleVideo, Buffer.from("fake-mp4-bytes"));

      // ~otheruser/ref_sample.mp4 must NOT be expanded to homedir (returns 404)
      const otherUserResponses: Array<{ status: number; payload: any }> = [];
      await handleReferenceBlueprintRoutes(
        { method: "POST" },
        {},
        new URL("http://127.0.0.1:4242/api/reference/analyze-local"),
        "/api/reference/analyze-local",
        {
          readJsonBody: async () => ({ filePath: "~otheruser/ref_sample.mp4" }),
          sendJson: (_res: any, status: number, payload: any) => {
            otherUserResponses.push({ status, payload });
          },
          runCli: async () => {
            throw new Error("should not invoke CLI for ~otheruser");
          },
          isBlockedSensitivePath: () => false,
          isPathInside,
          isAllowedProjectDir: () => false,
          resolveRealPathSafe,
        }
      );
      expect(otherUserResponses[0]?.status).toBe(404);

      const capturedCalls: string[][] = [];
      let receivedSignal: AbortSignal | undefined;
      let createdSheetPath = "";
      const fakeJpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

      const responses: Array<{ status: number; payload: any; reqObj: any }> = [];
      const mockReq = { method: "POST" };
      const mockRes = {};
      const handled = await handleReferenceBlueprintRoutes(
        mockReq,
        mockRes,
        new URL("http://127.0.0.1:4242/api/reference/analyze-local"),
        "/api/reference/analyze-local",
        {
          readJsonBody: async () => ({ filePath: "~/ref_sample.mp4" }),
          sendJson: (_res: any, status: number, payload: any, reqObj: any) => {
            responses.push({ status, payload, reqObj });
          },
          runCli: async (args: string[], opts?: { signal?: AbortSignal }) => {
            capturedCalls.push(args);
            receivedSignal = opts?.signal;
            const outIdx = args.indexOf("--out-sheet");
            createdSheetPath = args[outIdx + 1];
            fs.writeFileSync(createdSheetPath, fakeJpegBytes);
            return {
              duration_sec: 14.5,
              width: 1920,
              height: 1080,
              fps: 30,
              shot_count: 6,
              median_shot_sec: 2.3,
              contact_sheet_path: createdSheetPath,
            };
          },
          isBlockedSensitivePath: () => false,
          isPathInside,
          isAllowedProjectDir: () => false,
          resolveRealPathSafe,
        }
      );

      expect(handled).toBe(true);
      expect(receivedSignal).toBeInstanceOf(AbortSignal);
      expect(responses).toHaveLength(1);
      expect(responses[0].status).toBe(200);
      expect(responses[0].reqObj).toBe(mockReq);
      // Temp contact_sheet_path MUST be nullified before returning so JSON never leaks a deleted temp path
      expect(responses[0].payload).toEqual({
        ok: true,
        fingerprint: {
          duration_sec: 14.5,
          width: 1920,
          height: 1080,
          fps: 30,
          shot_count: 6,
          median_shot_sec: 2.3,
          contact_sheet_path: null,
        },
        contactSheetDataUrl: `data:image/jpeg;base64,${fakeJpegBytes.toString("base64")}`,
      });

      expect(capturedCalls).toHaveLength(1);
      expect(capturedCalls[0][0]).toBe("analyze-reference");
      expect(capturedCalls[0][1]).toBe("--file");
      expect(capturedCalls[0][2]).toBe(resolveRealPathSafe(sampleVideo));
      expect(capturedCalls[0][3]).toBe("--out-sheet");
      expect(capturedCalls[0][5]).toBe("--max-frames");
      // Default maxFrames aligns to Rust default 8
      expect(capturedCalls[0][6]).toBe("8");

      // Temp contact sheet inside os.tmpdir() MUST be removed in finally block
      expect(isPathInside(createdSheetPath, os.tmpdir(), false)).toBe(true);
      expect(fs.existsSync(createdSheetPath)).toBe(false);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
    }
  });

  it("stores contact sheet inside projectDir/cache when valid projectDir is given and clamps maxFrames to 3..12", async () => {
    const projectDir = path.join(unitTempDir, "demo.vproj");
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, "project.json"), "{}", "utf8");

    const sampleMov = path.join(unitTempDir, "clip.mov");
    fs.writeFileSync(sampleMov, Buffer.from("fake-mov-bytes"));

    let createdSheetPath = "";
    let passedMaxFrames = "";
    const responses: Array<{ status: number; payload: any }> = [];

    const handled = await handleReferenceBlueprintRoutes(
      { method: "POST" },
      {},
      new URL("http://127.0.0.1:4242/api/reference/analyze-local"),
      "/api/reference/analyze-local",
      {
        readJsonBody: async () => ({
          filePath: sampleMov,
          projectDir,
          maxFrames: 999,
        }),
        sendJson: (_res: any, status: number, payload: any) => {
          responses.push({ status, payload });
        },
        runCli: async (args: string[]) => {
          createdSheetPath = args[args.indexOf("--out-sheet") + 1];
          passedMaxFrames = args[args.indexOf("--max-frames") + 1];
          fs.writeFileSync(createdSheetPath, Buffer.from("jpeg-data"));
          return { duration_sec: 5.0, contact_sheet_path: createdSheetPath };
        },
        isBlockedSensitivePath: () => false,
        isPathInside,
        isAllowedProjectDir: (dir: string, mustExist: boolean) =>
          mustExist ? fs.existsSync(path.join(dir, "project.json")) : true,
        resolveRealPathSafe,
      }
    );

    expect(handled).toBe(true);
    expect(responses[0].status).toBe(200);
    expect(passedMaxFrames).toBe("12");
    expect(isPathInside(createdSheetPath, path.join(projectDir, "cache"), false)).toBe(true);
    expect(fs.existsSync(createdSheetPath)).toBe(true);
    // Persistent project cache path is preserved on fingerprint
    expect(responses[0].payload.fingerprint.contact_sheet_path).toBe(createdSheetPath);
    expect(responses[0].payload.contactSheetDataUrl).toBe(
      `data:image/jpeg;base64,${Buffer.from("jpeg-data").toString("base64")}`
    );

    // Lower clamp check: maxFrames=1 clamps to 3
    let lowMaxFrames = "";
    await handleReferenceBlueprintRoutes(
      { method: "POST" },
      {},
      new URL("http://127.0.0.1:4242/api/reference/analyze-local"),
      "/api/reference/analyze-local",
      {
        readJsonBody: async () => ({ filePath: sampleMov, maxFrames: 1 }),
        sendJson: () => {},
        runCli: async (args: string[]) => {
          lowMaxFrames = args[args.indexOf("--max-frames") + 1];
          return { duration_sec: 5.0 };
        },
        isBlockedSensitivePath: () => false,
        isPathInside,
        isAllowedProjectDir: () => false,
        resolveRealPathSafe,
      }
    );
    expect(lowMaxFrames).toBe("3");
  });

  it("falls back cleanly to os.tmpdir() when projectDir/cache exists as a regular file and skips >8 MiB contact sheets", async () => {
    const fileCacheProj = path.join(unitTempDir, "filecache.vproj");
    fs.mkdirSync(fileCacheProj, { recursive: true });
    fs.writeFileSync(path.join(fileCacheProj, "project.json"), "{}", "utf8");
    // Blocking regular file where cache/ directory would normally live
    fs.writeFileSync(path.join(fileCacheProj, "cache"), "not-a-directory", "utf8");

    const sampleMkv = path.join(unitTempDir, "oversize.mkv");
    fs.writeFileSync(sampleMkv, Buffer.from("fake-mkv-bytes"));

    let createdSheetPath = "";
    const responses: Array<{ status: number; payload: any }> = [];

    const handled = await handleReferenceBlueprintRoutes(
      { method: "POST" },
      {},
      new URL("http://127.0.0.1:4242/api/reference/analyze-local"),
      "/api/reference/analyze-local",
      {
        readJsonBody: async () => ({
          filePath: sampleMkv,
          projectDir: fileCacheProj,
        }),
        sendJson: (_res: any, status: number, payload: any) => {
          responses.push({ status, payload });
        },
        runCli: async (args: string[]) => {
          createdSheetPath = args[args.indexOf("--out-sheet") + 1];
          // Write a >8 MiB contact sheet to test size guard
          fs.writeFileSync(createdSheetPath, Buffer.alloc(8 * 1024 * 1024 + 64, 0xaa));
          return { duration_sec: 9.0, contact_sheet_path: createdSheetPath };
        },
        isBlockedSensitivePath: () => false,
        isPathInside,
        isAllowedProjectDir: (dir: string, mustExist: boolean) =>
          mustExist ? fs.existsSync(path.join(dir, "project.json")) : true,
        resolveRealPathSafe,
      }
    );

    expect(handled).toBe(true);
    expect(responses[0].status).toBe(200);
    expect(isPathInside(createdSheetPath, os.tmpdir(), false)).toBe(true);
    expect(responses[0].payload.contactSheetDataUrl).toBeNull();
    expect(responses[0].payload.fingerprint.contact_sheet_path).toBeNull();
    expect(fs.existsSync(createdSheetPath)).toBe(false);
  });

  it("cleans up partial contact sheet in both os.tmpdir() and projectDir/cache when runCli rejects", async () => {
    const sampleWebm = path.join(unitTempDir, "broken.webm");
    fs.writeFileSync(sampleWebm, Buffer.from("fake-webm-bytes"));

    // 1) Failure with temp sheet
    let tmpSheetPath = "";
    await expect(
      handleReferenceBlueprintRoutes(
        { method: "POST" },
        {},
        new URL("http://127.0.0.1:4242/api/reference/analyze-local"),
        "/api/reference/analyze-local",
        {
          readJsonBody: async () => ({ filePath: sampleWebm }),
          sendJson: () => {},
          runCli: async (args: string[]) => {
            tmpSheetPath = args[args.indexOf("--out-sheet") + 1];
            fs.writeFileSync(tmpSheetPath, Buffer.from("partial"));
            throw new Error("CLI failed mid-run");
          },
          isBlockedSensitivePath: () => false,
          isPathInside,
          isAllowedProjectDir: () => false,
          resolveRealPathSafe,
        }
      )
    ).rejects.toThrow("CLI failed mid-run");
    expect(tmpSheetPath).toBeTruthy();
    expect(fs.existsSync(tmpSheetPath)).toBe(false);

    // 2) Failure with projectDir/cache sheet also removes partial artifact
    const failProj = path.join(unitTempDir, "failproj.vproj");
    fs.mkdirSync(failProj, { recursive: true });
    fs.writeFileSync(path.join(failProj, "project.json"), "{}", "utf8");
    let cacheSheetPath = "";
    await expect(
      handleReferenceBlueprintRoutes(
        { method: "POST" },
        {},
        new URL("http://127.0.0.1:4242/api/reference/analyze-local"),
        "/api/reference/analyze-local",
        {
          readJsonBody: async () => ({ filePath: sampleWebm, projectDir: failProj }),
          sendJson: () => {},
          runCli: async (args: string[]) => {
            cacheSheetPath = args[args.indexOf("--out-sheet") + 1];
            fs.writeFileSync(cacheSheetPath, Buffer.from("partial-cache"));
            throw new Error("CLI crashed after writing partial cache");
          },
          isBlockedSensitivePath: () => false,
          isPathInside,
          isAllowedProjectDir: (dir: string, mustExist: boolean) =>
            mustExist ? fs.existsSync(path.join(dir, "project.json")) : true,
          resolveRealPathSafe,
        }
      )
    ).rejects.toThrow("CLI crashed after writing partial cache");
    expect(isPathInside(cacheSheetPath, path.join(failProj, "cache"), false)).toBe(true);
    expect(fs.existsSync(cacheSheetPath)).toBe(false);
  });
});
