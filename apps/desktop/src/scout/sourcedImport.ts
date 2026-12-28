import {
  enrichSourcedAssetWithQc,
  inspectSourcedAssetQuality,
  isSourcedQcHardFail,
  pickSourcedQcFramePaths,
  summarizeSourcedAudio,
  wantsVocalMusic,
  type MediaAsset,
  type OpenAiConfig,
  type ResourceCandidate,
  type SourcedQualityCheck,
  type SourcedResourceSummary,
} from "@video-editor/shared";
import type { importOnlineResource, readThumbBase64 } from "../api/studioApi";

/** Network/file operations the sourced-import pipeline needs (injectable for tests). */
export interface SourcedImportApi {
  importOnlineResource: typeof importOnlineResource;
  readThumbBase64: typeof readThumbBase64;
}

export interface ProgressReporter {
  step: (label: string) => void;
  reasoning: (text: string) => void;
}

/** Progress sink for background imports that don't stream a thinking trace. */
export const SILENT_PROGRESS: ProgressReporter = { step: () => {}, reasoning: () => {} };

export interface SourcedImportContext {
  projectDir: string;
  aiConfig: OpenAiConfig;
  aiConnected: boolean;
  signal: AbortSignal;
  /** Overall user brief, used for subject-match QC and vocal-music intent. */
  briefContext: string;
  progress: ProgressReporter;
  api: SourcedImportApi;
  /** Remove a rejected download from disk and in-memory project state. */
  discardAsset: (assetId: string) => Promise<void>;
  /** True once the active project changed, so results must not be applied. */
  isStale: () => boolean;
}

/**
 * - `strict`: automatic scouting — any QC miss moves on to the next candidate; hard fails are never kept.
 * - `lenient`: explicit user choice — only hard fails move on while alternates remain; the final
 *   candidate is kept with its warning attached so the user's decision is respected.
 */
export type SourcedImportPolicy = "strict" | "lenient";

export interface ImportCandidatesOptions {
  /** Candidates in try order (first = preferred). */
  candidates: ResourceCandidate[];
  role: string;
  roleHint?: string;
  policy: SourcedImportPolicy;
  /** Prefer instrumental beds unless the brief explicitly asks for a song. */
  auditBgmVocals?: boolean;
  /** Reject silent or over-long sound effects while alternates remain. */
  auditSfx?: boolean;
  /** Requested framing; mismatched visuals move on to an alternate while one remains. */
  orientation?: "landscape" | "portrait";
  /** Atomically claim a candidate before downloading; return false to skip it (e.g. duplicate URL). */
  claim?: (candidate: ResourceCandidate) => boolean;
}

export interface AcceptedSourcedImport {
  asset: MediaAsset;
  candidate: ResourceCandidate;
  qc: SourcedQualityCheck | null;
  reason: string;
}

export interface ImportCandidatesResult {
  accepted: AcceptedSourcedImport | null;
  rejectedIds: Set<string>;
  lastError?: string;
}

export function candidateImportParams(candidate: ResourceCandidate, roleHint?: string) {
  return {
    url: candidate.downloadUrl,
    kind: candidate.kind,
    title: candidate.title,
    source: candidate.source,
    creator: candidate.creator,
    license: candidate.license,
    pageUrl: candidate.pageUrl,
    startSec: candidate.clipStartSec,
    endSec: candidate.clipEndSec,
    roleHint,
  };
}

/** Max usable length for a sourced sound effect (longer files are ambience beds or full tracks). */
export const SFX_MAX_DURATION_SEC = 45;

/** Non-QC audits on measured asset facts; returns a reason when the asset should yield to an alternate. */
export function auditImportedAsset(
  asset: MediaAsset,
  opts: Pick<ImportCandidatesOptions, "auditSfx" | "orientation">,
  allowVocals: boolean
): string | null {
  if (asset.kind === "audio") {
    if (!allowVocals && asset.signals.bgm_has_vocals === true) {
      return "contains vocals that would compete with narration/dialogue";
    }
    if (opts.auditSfx) {
      if (asset.signals.audio_class === "silent") return "sound effect is silent";
      if (asset.duration_sec > SFX_MAX_DURATION_SEC) {
        return `sound effect is ${Math.round(asset.duration_sec)}s long (likely a bed/track, not a one-shot)`;
      }
    }
    return null;
  }
  if (
    opts.orientation &&
    (asset.kind === "video" || asset.kind === "photo") &&
    asset.width > 0 &&
    asset.height > 0
  ) {
    const isPortrait = asset.height > asset.width;
    if ((opts.orientation === "portrait") !== isPortrait) {
      return `framing is ${asset.width}x${asset.height} but ${opts.orientation} was requested`;
    }
  }
  return null;
}

function rejectionLabel(qc: SourcedQualityCheck): string {
  if (qc.technicalIssue) return "technical: ";
  if (qc.hasWatermark) return "watermark: ";
  if (qc.hasClutter) return "clutter/HUD: ";
  if (!qc.matchesBrief) return "off-topic: ";
  return "";
}

type QcContext = Pick<SourcedImportContext, "aiConfig" | "aiConnected" | "signal" | "briefContext" | "api">;

async function runVisualQc(
  ctx: QcContext,
  asset: MediaAsset,
  role: string
): Promise<SourcedQualityCheck> {
  const frames = (
    await Promise.all(
      pickSourcedQcFramePaths(asset).map((fp) => ctx.api.readThumbBase64(fp).catch(() => ""))
    )
  ).filter(Boolean);
  return inspectSourcedAssetQuality(ctx.aiConfig, asset, frames, role, ctx.signal, ctx.briefContext);
}

/**
 * QC + enrich an asset that was already imported by the caller (e.g. a pasted URL with auto kind
 * detection). Never rejects — the user asked for this exact media — but attaches caption, lighting,
 * letterbox and technical facts plus the QC verdict so warnings can be surfaced.
 */
export async function inspectAndEnrichImportedAsset(
  ctx: QcContext,
  asset: MediaAsset,
  role: string
): Promise<{ asset: MediaAsset; qc: SourcedQualityCheck | null }> {
  if (!ctx.aiConnected || (asset.kind !== "video" && asset.kind !== "photo")) {
    return { asset, qc: null };
  }
  const qc = await runVisualQc(ctx, asset, role);
  return { asset: enrichSourcedAssetWithQc(asset, qc), qc };
}

/**
 * Single download → technical/VLM QC → discard-or-accept → enrich loop shared by automatic scouting,
 * the user resource picker, and alternate swaps, so every entry point applies the same quality bar.
 */
export async function importCandidatesWithQc(
  ctx: SourcedImportContext,
  opts: ImportCandidatesOptions
): Promise<ImportCandidatesResult> {
  const rejectedIds = new Set<string>();
  const allowVocals =
    !opts.auditBgmVocals || wantsVocalMusic(`${opts.roleHint ?? opts.role} ${ctx.briefContext}`);
  const tag = opts.role.slice(0, 24);
  let lastError: string | undefined;

  for (let ci = 0; ci < opts.candidates.length; ci++) {
    const cand = opts.candidates[ci]!;
    const hasNext = ci < opts.candidates.length - 1;
    if (ctx.signal.aborted || ctx.isStale()) break;
    if (opts.claim && !opts.claim(cand)) continue;

    ctx.progress.step(`[${tag}] Downloading "${cand.title.slice(0, 30)}"...`);
    let asset: MediaAsset;
    try {
      const res = await ctx.api.importOnlineResource({
        projectDir: ctx.projectDir,
        ...candidateImportParams(cand, opts.roleHint),
      });
      asset = res.asset;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }

    if (ctx.signal.aborted || ctx.isStale()) {
      await ctx.discardAsset(asset.id).catch(() => {});
      break;
    }

    let qc: SourcedQualityCheck | null = null;
    if (ctx.aiConnected && (asset.kind === "video" || asset.kind === "photo")) {
      ctx.progress.step(`[${tag}] Checking "${cand.title.slice(0, 26)}" for quality & subject match...`);
      qc = await runVisualQc(ctx, asset, opts.role);
      if (ctx.signal.aborted || ctx.isStale()) {
        await ctx.discardAsset(asset.id).catch(() => {});
        break;
      }
      const reject =
        opts.policy === "strict"
          ? !qc.passed && (hasNext || isSourcedQcHardFail(qc))
          : isSourcedQcHardFail(qc) && hasNext;
      if (reject) {
        ctx.progress.reasoning(
          `Rejected "${cand.title}" (${rejectionLabel(qc)}${qc.reason})${hasNext ? " — trying next candidate." : " — skipped to keep the Media Bin clean."}`
        );
        rejectedIds.add(cand.id);
        await ctx.discardAsset(asset.id);
        continue;
      }
    }

    const auditIssue = auditImportedAsset(asset, opts, allowVocals);
    if (auditIssue && hasNext) {
      ctx.progress.reasoning(`"${cand.title}": ${auditIssue} — trying next candidate.`);
      rejectedIds.add(cand.id);
      await ctx.discardAsset(asset.id);
      continue;
    }

    const reason = [
      !qc
        ? "Imported"
        : qc.passed
        ? `QC ${qc.qualityScore}/10 · ${qc.reason}`
        : `Kept despite QC warning (${qc.qualityScore}/10 · ${qc.reason})`,
      auditIssue ? `note: ${auditIssue}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      accepted: { asset: enrichSourcedAssetWithQc(asset, qc), candidate: cand, qc, reason },
      rejectedIds,
      lastError,
    };
  }
  return { accepted: null, rejectedIds, lastError };
}

export function buildSourcedResourceSummary(
  accepted: AcceptedSourcedImport,
  role: string,
  alternates: ResourceCandidate[]
): SourcedResourceSummary {
  const { asset, candidate, qc, reason } = accepted;
  return {
    assetId: asset.id,
    kind: candidate.kind,
    role,
    title: candidate.title,
    source: candidate.source,
    license: candidate.license,
    reason,
    visualCaption: qc?.visualCaption,
    lighting: qc?.lighting,
    hasSubtleBars: qc?.hasSubtleBars || undefined,
    ...summarizeSourcedAudio(asset),
    thumbnailUrl: candidate.thumbnailUrl,
    durationSec: asset.duration_sec,
    alternates,
  };
}

/** Compact bracketed facts appended to agent-facing import notes. */
export function describeSourcedSummary(s: SourcedResourceSummary): string {
  return [
    s.visualCaption ? ` — ${s.visualCaption}` : "",
    s.hasSubtleBars ? " [subtle cinema letterbox bars]" : "",
    s.hasVocals ? " [contains vocals]" : "",
    s.suggestedSourceInSec ? ` [music starts ~${s.suggestedSourceInSec}s — used as default source_in]` : "",
  ].join("");
}
