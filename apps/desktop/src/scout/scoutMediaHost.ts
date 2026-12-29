import {
  selectBestResourceCandidate,
  type MediaAsset,
  type Project,
  type ResourceCandidate,
  type ScoutMediaTaskInput,
  type SourcedResourceSummary,
} from "@video-editor/shared";
import type { fetchCandidateThumbnails, searchOnlineResources } from "../api/studioApi";
import {
  buildSourcedResourceSummary,
  describeSourcedSummary,
  importCandidatesWithQc,
  type SourcedImportApi,
  type SourcedImportContext,
} from "./sourcedImport";

export interface ScoutSearchApi extends SourcedImportApi {
  searchOnlineResources: typeof searchOnlineResources;
  fetchCandidateThumbnails: typeof fetchCandidateThumbnails;
}

export const SCOUT_MAX_CONCURRENCY = 3;
const SCOUT_SEARCH_LIMIT = 6;
const SCOUT_DOWNLOAD_ATTEMPTS = 3;

type SearchMode = "stock_broll" | "named_subject";

function normalizeUrl(u?: string | null): string {
  return String(u || "")
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "");
}

/**
 * Tracks media URLs already in the Media Bin or claimed by an in-flight task so parallel scouting
 * never downloads the same clip twice. Claims are synchronous, so check-and-claim is atomic.
 */
export function createUrlClaimRegistry(existingAssets: ReadonlyArray<Pick<MediaAsset, "attribution">>) {
  const claimed = new Set<string>();
  for (const a of existingAssets) {
    const u = normalizeUrl(a.attribution?.url);
    if (u) claimed.add(u);
  }
  const keys = (c: Pick<ResourceCandidate, "downloadUrl" | "pageUrl">) =>
    [normalizeUrl(c.downloadUrl), normalizeUrl(c.pageUrl)].filter(Boolean);
  return {
    isClaimed: (c: Pick<ResourceCandidate, "downloadUrl" | "pageUrl">) =>
      keys(c).some((k) => claimed.has(k)),
    /** Claims the candidate; returns false if it was already claimed. */
    claim(c: Pick<ResourceCandidate, "downloadUrl" | "pageUrl">): boolean {
      const k = keys(c);
      if (k.some((x) => claimed.has(x))) return false;
      k.forEach((x) => claimed.add(x));
      return true;
    },
  };
}

/** Runs async mutations strictly one at a time (later calls wait for earlier ones, even on failure). */
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const next = tail.then(fn, fn);
      tail = next.catch(() => undefined);
      return next;
    },
    drain: () => tail.then(() => undefined),
  };
}

/** Process `count` items with at most `limit` in flight, stopping early when `shouldStop` returns true. */
export async function runWithConcurrency(
  count: number,
  limit: number,
  worker: (index: number) => Promise<void>,
  shouldStop: () => boolean = () => false
): Promise<void> {
  let next = 0;
  const lanes = Math.min(Math.max(1, limit), Math.max(1, count));
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      while (!shouldStop()) {
        const idx = next++;
        if (idx >= count) break;
        await worker(idx);
      }
    })
  );
}

function targetSlotFor(kind: ScoutMediaTaskInput["kind"]) {
  return kind === "audio_bgm"
    ? "soundtrack"
    : kind === "audio_sfx"
    ? "sfx"
    : kind === "photo"
    ? "photo_insert"
    : "v1_broll";
}

export interface ScoutMediaHostDeps extends Omit<SourcedImportContext, "discardAsset" | "api"> {
  api: ScoutSearchApi;
  initialProject: Project;
  pexelsKey: string;
  pixabayKey: string;
  /** Append an accepted asset to the live project and persist; returns the new project or null if stale. */
  commitAsset: (asset: MediaAsset) => Promise<Project | null>;
  /** Remove a rejected asset from disk/live state; returns the new project or null if stale. */
  discardAsset: (assetId: string) => Promise<Project | null>;
}

export interface ScoutMediaResult {
  project: Project;
  imported: SourcedResourceSummary[];
  notes: string[];
  error?: string;
}

/**
 * Director host hook for `scout_online_media`: search → rank (with one subject-preserving retry) →
 * deduplicated download + QC, running up to SCOUT_MAX_CONCURRENCY tasks in parallel while serializing
 * every project mutation.
 */
export function createScoutMediaHost(deps: ScoutMediaHostDeps) {
  return async (tasks: ScoutMediaTaskInput[]): Promise<ScoutMediaResult> => {
    let latestProject = deps.initialProject;
    const queue = createSerialQueue();
    const registry = createUrlClaimRegistry(latestProject.assets);
    const results: Array<{ imported?: SourcedResourceSummary; notes: string[]; fatalError?: string }> =
      tasks.map(() => ({
        notes: [],
      }));

    const mutate = (fn: () => Promise<Project | null>) =>
      queue.run(async () => {
        const next = await fn();
        if (next) latestProject = next;
      });
    const importCtx: SourcedImportContext = {
      ...deps,
      discardAsset: (assetId) => mutate(() => deps.discardAsset(assetId)),
    };

    const search = (t: ScoutMediaTaskInput, query: string, searchMode: SearchMode | "auto") =>
      deps.api.searchOnlineResources({
        kind: t.kind,
        query,
        orientation: t.orientation,
        limit: SCOUT_SEARCH_LIMIT,
        searchMode,
        pexelsKey: deps.pexelsKey,
        pixabayKey: deps.pixabayKey,
      });

    const rank = async (
      t: ScoutMediaTaskInput,
      query: string,
      mode: SearchMode | undefined,
      candidates: ResourceCandidate[]
    ) => {
      // Prefer unclaimed candidates so sibling tasks never converge on the same clip
      const fresh = candidates.filter((c) => !registry.isClaimed(c));
      const pool = fresh.length > 0 ? fresh : candidates;
      const isVisual = t.kind === "video" || t.kind === "photo";
      const thumbs =
        isVisual && deps.aiConnected
          ? await deps.api.fetchCandidateThumbnails(
              pool.slice(0, SCOUT_SEARCH_LIMIT).map((c) => c.thumbnailUrl || "")
            )
          : undefined;
      return selectBestResourceCandidate(
        deps.aiConfig,
        {
          kind: t.kind,
          query,
          role: t.role,
          targetSlot: targetSlotFor(t.kind),
          orientation: t.orientation,
          searchMode: mode,
        },
        pool,
        deps.signal,
        deps.briefContext,
        thumbs
      );
    };

    const processTask = async (idx: number) => {
      const t = tasks[idx]!;
      const out = results[idx]!;
      if (deps.signal.aborted || deps.isStale()) return;
      try {
        let query = t.query;
        let searchRes = await search(t, query, t.search_mode ?? "auto");
        if (searchRes.candidates.length === 0) {
          out.notes.push(`No matching online candidates found for "${query}".`);
          return;
        }
        const resolvedMode: SearchMode | undefined =
          searchRes.searchMode === "named_subject" || searchRes.searchMode === "stock_broll"
            ? searchRes.searchMode
            : t.search_mode;
        let picked = await rank(t, query, resolvedMode, searchRes.candidates);

        // Retry ONCE with a refined, subject-preserving query when every candidate was off-topic
        const retryQuery = picked?.rejectedAll ? picked.retryQuery : undefined;
        if (retryQuery && retryQuery.toLowerCase() !== query.toLowerCase() && !deps.signal.aborted) {
          deps.progress.reasoning(
            `Initial search for "${query}" was off-topic (${picked!.reason}) — retrying with "${retryQuery}".`
          );
          query = retryQuery;
          deps.progress.step(`[${t.role.slice(0, 24)}] Retrying "${query.slice(0, 32)}"...`);
          searchRes = await search(t, query, "named_subject");
          if (searchRes.candidates.length > 0) {
            picked = await rank(t, query, "named_subject", searchRes.candidates);
          }
        }

        const best = picked && !picked.rejectedAll ? picked.best : null;
        if (!picked || !best) {
          const why = picked?.reason || "candidates did not match the requested subject";
          deps.progress.reasoning(`Skipped "${t.role}" (${why}) — avoided importing unrelated footage.`);
          out.notes.push(
            `No authentic online footage matched "${t.query}" (${why}). Consider pasting a direct YouTube/Bilibili URL or uploading local clips.`
          );
          return;
        }

        const preferred = [best, ...picked.alternates];
        const preferredIds = new Set(preferred.map((c) => c.id));
        const tryOrder = [...preferred, ...searchRes.candidates.filter((c) => !preferredIds.has(c.id))]
          .filter((c) => !registry.isClaimed(c))
          .slice(0, SCOUT_DOWNLOAD_ATTEMPTS);
        if (tryOrder.length === 0) {
          out.notes.push(`Skipped duplicate download for "${t.role}" — matching clip already in Media Bin.`);
          return;
        }

        const { accepted, rejectedIds } = await importCandidatesWithQc(importCtx, {
          candidates: tryOrder,
          role: t.role,
          roleHint: `${t.role} ${query}`,
          policy: "strict",
          auditBgmVocals: t.kind === "audio_bgm",
          auditSfx: t.kind === "audio_sfx",
          orientation: t.kind === "video" || t.kind === "photo" ? t.orientation : undefined,
          claim: registry.claim,
        });
        if (!accepted) {
          out.notes.push(`No clean candidate passed QC for "${t.query}".`);
          return;
        }

        await mutate(() => deps.commitAsset(accepted.asset));
        const alternates = searchRes.candidates
          .filter((c) => c.id !== accepted.candidate.id && !rejectedIds.has(c.id))
          .slice(0, 3);
        const summary = buildSourcedResourceSummary(accepted, t.role, alternates);
        out.imported = summary;
        out.notes.push(
          `Imported ${accepted.asset.id} (${accepted.asset.kind}, ${accepted.asset.duration_sec.toFixed(1)}s) for "${t.role}"${describeSourcedSummary(summary)}.`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        out.fatalError = msg;
        out.notes.push(`Scout failed for "${t.query}": ${msg}`);
      }
    };

    await runWithConcurrency(
      tasks.length,
      SCOUT_MAX_CONCURRENCY,
      processTask,
      () => deps.signal.aborted
    );
    await queue.drain();

    const imported = results.flatMap((r) => (r.imported ? [r.imported] : []));
    const notes = results.flatMap((r) => r.notes);
    const fatalErrors = results.map((r) => r.fatalError).filter((e): e is string => Boolean(e));
    const allFailed = tasks.length > 0 && imported.length === 0 && fatalErrors.length === tasks.length;

    return {
      project: latestProject,
      imported,
      notes,
      ...(allFailed ? { error: fatalErrors[0] } : {}),
    };
  };
}
