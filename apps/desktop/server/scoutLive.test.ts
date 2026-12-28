import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Project } from "@video-editor/shared";
// @ts-expect-error ESM server module exercised directly by the live harness
import * as server from "./resourceScout.mjs";
import { createScoutMediaHost, type ScoutSearchApi } from "../src/scout/scoutMediaHost";

/**
 * Live end-to-end Resource Scout harness (real search providers, yt-dlp downloads, Rust ingest).
 *
 * Skipped by default so offline CI stays deterministic. Run with:
 *   OPENVIDEO_LIVE_SCOUT=1 pnpm --filter @video-editor/desktop exec vitest run server/scoutLive.test.ts
 * Optional: OPENVIDEO_LIVE_SCOUT_OUT=<dir> keeps the downloaded project for manual inspection.
 * Optional: OPENAI_BASE_URL + OPENAI_MODEL (+ OPENAI_API_KEY) enables real VLM ranking/QC.
 */
const env: Record<string, string | undefined> =
  (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const LIVE = env.OPENVIDEO_LIVE_SCOUT === "1";
const REPO_ROOT = path.resolve(__dirname, "../../..");
const CLI = path.join(REPO_ROOT, "target", "release", "video-cli");

function runCli(args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(CLI, args, { maxBuffer: 25 * 1024 * 1024 }, (err: Error | null, stdout: string) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(e);
      }
    });
  });
}

function readProject(dir: string): Project {
  return JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8")) as Project;
}

describe.skipIf(!LIVE)("Live Resource Scout end-to-end", () => {
  it(
    "searches, ranks, dedups, downloads, ingests and gates real media across kinds and orientations",
    async () => {
      const root = env.OPENVIDEO_LIVE_SCOUT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "ov-live-scout-"));
      const mediaDir = path.join(root, "empty_media");
      const projectDir = path.join(root, "live.vproj");
      fs.mkdirSync(mediaDir, { recursive: true });
      if (!fs.existsSync(path.join(projectDir, "project.json"))) {
        await runCli(["index", "--dir", mediaDir, "--out", projectDir, "--name", "live_scout"]);
      }
      let project = readProject(projectDir);

      const baseUrl = (env.OPENAI_BASE_URL || "").trim();
      const model = (env.OPENAI_MODEL || "").trim();
      const aiConnected = Boolean(baseUrl && model);

      const api: ScoutSearchApi = {
        searchOnlineResources: async (p) => ({ ok: true, ...(await server.searchOnlineResources(p)) }),
        fetchCandidateThumbnails: (urls) => server.fetchCandidateThumbnailsDataUrls(urls),
        importOnlineResource: (p) => server.importOnlineResource({ ...p, runCli }),
        readThumbBase64: async (p) => fs.readFileSync(p).toString("base64"),
      };
      const log: string[] = [];
      const host = createScoutMediaHost({
        projectDir,
        aiConfig: aiConnected
          ? { baseUrl, model, apiKey: env.OPENAI_API_KEY || "" }
          : { baseUrl: "http://127.0.0.1:9", model: "offline", apiKey: "" },
        aiConnected,
        signal: new AbortController().signal,
        briefContext: "A calm travel montage with voiceover narration",
        progress: { step: (l) => log.push(`STEP ${l}`), reasoning: (t) => log.push(`WHY  ${t}`) },
        api,
        isStale: () => false,
        initialProject: project,
        pexelsKey: env.PEXELS_API_KEY || "",
        pixabayKey: env.PIXABAY_API_KEY || "",
        commitAsset: async () => {
          project = { ...readProject(projectDir) };
          return project;
        },
        discardAsset: async () => readProject(projectDir),
      });

      const started = Date.now();
      const res = await host([
        { kind: "video", query: "Kyoto temple autumn", role: "Kyoto establishing", search_mode: "stock_broll" },
        { kind: "video", query: "Genshin Impact Liyue scenery", role: "Liyue harbor", search_mode: "named_subject" },
        { kind: "video", query: "Tokyo street night", role: "Tokyo vertical", orientation: "portrait" },
        { kind: "photo", query: "Eiffel Tower", role: "Paris still", search_mode: "named_subject" },
        { kind: "audio_bgm", query: "warm acoustic instrumental", role: "Soundtrack" },
      ]);
      const elapsedSec = (Date.now() - started) / 1000;

      const finalProject = readProject(projectDir);
      const report = res.imported.map((r) => {
        const a = finalProject.assets.find((x) => x.id === r.assetId);
        return {
          role: r.role,
          title: r.title,
          source: r.source,
          kind: a?.kind,
          res: a ? `${a.width}x${a.height}` : "?",
          duration: a?.duration_sec,
          sharpness: a?.signals.sharpness,
          tags: a?.signals.tags,
          hasVocals: r.hasVocals,
          suggestedSourceInSec: r.suggestedSourceInSec,
          reason: r.reason,
        };
      });
      fs.writeFileSync(
        path.join(root, "live_report.json"),
        JSON.stringify({ elapsedSec, aiConnected, report, notes: res.notes, log }, null, 2)
      );
      console.log(JSON.stringify({ root, elapsedSec, aiConnected, report, notes: res.notes }, null, 2));

      // Invariants that must hold for real media
      const urls = finalProject.assets.map((a) => a.attribution?.url).filter(Boolean);
      expect(new Set(urls).size).toBe(urls.length);
      expect(res.imported.length).toBeGreaterThanOrEqual(3);
      for (const a of finalProject.assets) {
        if (a.kind === "video" || a.kind === "photo") {
          expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(720);
        }
        if (a.kind === "audio") expect(a.duration_sec).toBeLessThanOrEqual(152);
      }
    },
    15 * 60 * 1000
  );
});
