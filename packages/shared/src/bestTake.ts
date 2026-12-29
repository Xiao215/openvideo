import { repackV1Timeline } from "./diffUtils";
import { isFillerWord } from "./studioFeatures";
import type {
  DuelCard,
  MediaAsset,
  Timeline,
  TranscriptWord,
  VideoClip,
} from "./types";

export interface TakeGroup {
  id: string;
  label: string;
  source: "metadata" | "transcript_similarity";
  asset_ids: string[];
  similarity_score: number;
}

export interface TakeScoreBreakdown {
  filler_ratio: number;
  filler_score: number;
  long_pause_count: number;
  stutter_count: number;
  fluency_score: number;
  wpm: number | null;
  pace_score: number;
  visual_score: number;
  word_count: number;
  speech_duration_sec: number;
}

export interface TakeScoreResult {
  asset_id: string;
  score: number;
  breakdown: TakeScoreBreakdown;
  reason: string;
}

export interface RankedTakeGroup extends TakeGroup {
  ranked: TakeScoreResult[];
  best_asset_id: string;
  runner_up_ids: string[];
  clip_id?: string;
}

export interface ClusterMultiTakesOptions {
  /** Minimum combined unigram/bigram Jaccard similarity (0..1) to merge two takes (default 0.38). */
  similarityThreshold?: number;
}

export interface AssembleBestTakesOptions extends ClusterMultiTakesOptions {
  /** Include single-take spoken groups in the assembled V1 sequence (default true). */
  includeSingleTakeGroups?: boolean;
  /** Preserve upper video tracks V2+ when assembling V1 (default true). */
  preserveOtherTracks?: boolean;
  /** Prefix for newly created V1 clip IDs (default "take_"). */
  clipPrefix?: string;
}

export interface BestTakesPlan {
  groups: RankedTakeGroup[];
  multi_take_group_count: number;
  selected_asset_ids: string[];
  proposed_timeline: Timeline;
  duel_cards: DuelCard[];
  summary: string;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function extractAssetTranscriptText(asset: MediaAsset): string {
  const raw = asset.signals?.transcript;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  const words = asset.signals?.transcript_words;
  if (Array.isArray(words) && words.length > 0) {
    return words
      .map((w) => (typeof w?.word === "string" ? w.word.trim() : ""))
      .filter(Boolean)
      .join(" ")
      .trim();
  }
  return "";
}

/**
 * Normalizes Latin & CJK transcript text into comparable tokens for multi-take similarity.
 * CJK text without spaces is segmented into overlapping 2-character shingles (or single chars if short).
 */
function tokenizeForSimilarity(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const tokens: string[] = [];
  for (const part of cleaned.split(" ")) {
    if (!part) continue;
    const hasCjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(part);
    if (hasCjk) {
      const chars = Array.from(part);
      if (chars.length <= 2) {
        tokens.push(part);
      } else {
        for (let i = 0; i < chars.length - 1; i++) {
          tokens.push(chars[i]! + chars[i + 1]!);
        }
      }
    } else if (!isFillerWord(part)) {
      tokens.push(part);
    }
  }
  return tokens;
}

function buildBigrams(tokens: string[]): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < tokens.length - 1; i++) {
    set.add(`${tokens[i]}|${tokens[i + 1]}`);
  }
  return set;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function computeTranscriptSimilarity(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const uniA = new Set(tokensA);
  const uniB = new Set(tokensB);
  const uniSim = jaccardSimilarity(uniA, uniB);

  if (tokensA.length >= 2 && tokensB.length >= 2) {
    const biA = buildBigrams(tokensA);
    const biB = buildBigrams(tokensB);
    const biSim = jaccardSimilarity(biA, biB);
    return round3(0.55 * uniSim + 0.45 * biSim);
  }
  return round3(uniSim);
}

function sanitizeGroupSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "group";
}

function stripLeadingFillerWords(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";

  const cjkLeadingFiller = /^(?:嗯|呃|啊|那个)[，,、.。…!！?？\s]+/;
  let candidate = clean;

  while (candidate) {
    const prev = candidate;

    // 1. Strip leading CJK filler + punctuation/whitespace (e.g. "嗯，uh welcome")
    if (cjkLeadingFiller.test(candidate)) {
      candidate = candidate.replace(cjkLeadingFiller, "").trim();
    }

    // 2. Strip leading whitespace-delimited filler tokens or pure punctuation tokens
    if (candidate) {
      const tokens = candidate.split(" ");
      let startIdx = 0;
      while (startIdx < tokens.length) {
        const tok = tokens[startIdx]!;
        const strippedPunct = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
        if (!strippedPunct || isFillerWord(tok)) {
          startIdx += 1;
          continue;
        }
        break;
      }
      candidate = startIdx < tokens.length ? tokens.slice(startIdx).join(" ").trim() : "";
    }

    if (candidate === prev) break;
  }

  return candidate || clean;
}

function buildTakeLabel(text: string, fallback: string): string {
  const clean = stripLeadingFillerWords(text);
  if (!clean) return fallback;
  if (clean.length <= 42) return clean;
  return `${clean.slice(0, 39).trimEnd()}...`;
}

function assetSortKey(asset: MediaAsset, origIdx: number): [string, number, string] {
  const captured = typeof asset.captured_at === "string" && asset.captured_at.trim()
    ? asset.captured_at.trim()
    : "";
  return [captured, origIdx, asset.id];
}

function compareAssetEntries(
  a: { asset: MediaAsset; origIdx: number },
  b: { asset: MediaAsset; origIdx: number }
): number {
  const [capA, idxA, idA] = assetSortKey(a.asset, a.origIdx);
  const [capB, idxB, idB] = assetSortKey(b.asset, b.origIdx);
  if (capA && capB && capA !== capB) return capA.localeCompare(capB);
  return idxA - idxB || idA.localeCompare(idB);
}

/**
 * Clusters talking-head / narrated video assets into deterministic take groups using
 * explicit `signals.take_group` metadata or normalized transcript unigram+bigram similarity.
 * Strictly ignores non-video assets and silent/untranscribed assets without `take_group`.
 */
export function clusterMultiTakes(
  assets: MediaAsset[],
  opts?: ClusterMultiTakesOptions
): TakeGroup[] {
  const threshold = clamp(
    opts?.similarityThreshold !== undefined && Number.isFinite(opts.similarityThreshold)
      ? opts.similarityThreshold
      : 0.38,
    0.1,
    0.95
  );

  const indexedVideos = assets
    .map((asset, origIdx) => ({ asset, origIdx }))
    .filter(({ asset }) => asset && asset.kind === "video");

  const metadataGroups = new Map<
    string,
    { rawName: string; entries: Array<{ asset: MediaAsset; origIdx: number }> }
  >();
  const transcriptCandidates: Array<{
    asset: MediaAsset;
    origIdx: number;
    text: string;
    tokens: string[];
  }> = [];

  for (const entry of indexedVideos) {
    const rawGroup = entry.asset.signals?.take_group;
    if (typeof rawGroup === "string" && rawGroup.trim().length > 0) {
      const key = rawGroup.trim().toLowerCase();
      const bucket = metadataGroups.get(key) ?? {
        rawName: rawGroup.trim(),
        entries: [],
      };
      bucket.entries.push(entry);
      metadataGroups.set(key, bucket);
      continue;
    }

    const text = extractAssetTranscriptText(entry.asset);
    const tokens = tokenizeForSimilarity(text);
    // Require meaningful spoken content (>= 3 normalized tokens) so silent or 1-word noise clips never falsely merge
    if (tokens.length >= 3) {
      transcriptCandidates.push({ ...entry, text, tokens });
    }
  }

  const groupsWithOrder: Array<{ firstOrder: number; group: TakeGroup }> = [];
  const usedIds = new Set<string>();

  const allocGroupId = (base: string): string => {
    let cand = base;
    let n = 2;
    while (usedIds.has(cand)) {
      cand = `${base}-${n}`;
      n += 1;
    }
    usedIds.add(cand);
    return cand;
  };

  // 1. Metadata-tagged take groups
  for (const bucket of metadataGroups.values()) {
    const sorted = [...bucket.entries].sort(compareAssetEntries);
    const firstOrder = Math.min(...sorted.map((e) => e.origIdx));
    const repText = sorted
      .map((e) => extractAssetTranscriptText(e.asset))
      .find((t) => t.length > 0);
    groupsWithOrder.push({
      firstOrder,
      group: {
        id: allocGroupId(`take-${sanitizeGroupSlug(bucket.rawName)}`),
        label: repText ? `${bucket.rawName}: ${buildTakeLabel(repText, bucket.rawName)}` : bucket.rawName,
        source: "metadata",
        asset_ids: sorted.map((e) => e.asset.id),
        similarity_score: 1,
      },
    });
  }

  // 2. Transcript-similarity take groups (deterministic greedy centroid/max-link clustering)
  const sortedCandidates = [...transcriptCandidates].sort(compareAssetEntries);
  const clusters: Array<{
    members: typeof sortedCandidates;
    pairSims: number[];
  }> = [];

  for (const cand of sortedCandidates) {
    let bestClusterIdx = -1;
    let bestSim = -1;
    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[i]!;
      // Compare against all members and take average similarity so drift doesn't chain unrelated clips
      let simSum = 0;
      for (const m of cluster.members) {
        simSum += computeTranscriptSimilarity(cand.tokens, m.tokens);
      }
      const avgSim = simSum / cluster.members.length;
      if (avgSim >= threshold && avgSim > bestSim) {
        bestSim = avgSim;
        bestClusterIdx = i;
      }
    }

    if (bestClusterIdx >= 0) {
      clusters[bestClusterIdx]!.members.push(cand);
      clusters[bestClusterIdx]!.pairSims.push(bestSim);
    } else {
      clusters.push({ members: [cand], pairSims: [] });
    }
  }

  clusters.forEach((cluster, idx) => {
    const sortedMembers = [...cluster.members].sort(compareAssetEntries);
    const firstOrder = Math.min(...sortedMembers.map((m) => m.origIdx));
    const avgSim =
      cluster.pairSims.length > 0
        ? round3(
            cluster.pairSims.reduce((acc, s) => acc + s, 0) /
              cluster.pairSims.length
          )
        : 1;
    const rep = sortedMembers[0]!;
    groupsWithOrder.push({
      firstOrder,
      group: {
        id: allocGroupId(`take-group-${idx + 1}`),
        label: buildTakeLabel(rep.text, `Take Group ${idx + 1}`),
        source: "transcript_similarity",
        asset_ids: sortedMembers.map((m) => m.asset.id),
        similarity_score: avgSim,
      },
    });
  });

  return groupsWithOrder
    .sort((a, b) => a.firstOrder - b.firstOrder || a.group.id.localeCompare(b.group.id))
    .map((item) => item.group);
}

function normalizeWordToken(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function countSpokenUnits(words: string[]): number {
  let units = 0;
  for (const w of words) {
    const clean = normalizeWordToken(w);
    if (!clean) continue;
    const cjkChars = clean.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
    if (cjkChars && cjkChars.length > 0) {
      // ~1.75 CJK characters ≈ 1 English spoken word (so 200-300 CPM maps cleanly to 115-175 WPM)
      const nonCjk = clean.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, "").trim();
      units += cjkChars.length / 1.75 + (nonCjk ? 1 : 0);
    } else {
      units += 1;
    }
  }
  return units;
}

/**
 * Computes a transparent, deterministic 0..100 delivery & technical quality score for a take asset:
 * - Filler-word cleanliness (0..25)
 * - Fluency: long-pause & stutter penalties (0..25)
 * - Speaking pace: optimal 115–175 WPM band (0..25)
 * - Visual quality: sharpness, balanced exposure, quality_score (0..25)
 */
export function scoreTakeAsset(asset: MediaAsset): TakeScoreResult {
  const sig = asset.signals;
  const rawWords: TranscriptWord[] = Array.isArray(sig?.transcript_words)
    ? sig.transcript_words
        .filter(
          (w) =>
            w &&
            typeof w.word === "string" &&
            w.word.trim().length > 0 &&
            Number.isFinite(w.start) &&
            Number.isFinite(w.end)
        )
        .sort((a, b) => a.start - b.start)
    : [];

  const transcriptText = extractAssetTranscriptText(asset);
  const textTokens = transcriptText ? transcriptText.split(/\s+/).filter(Boolean) : [];
  const wordCount = rawWords.length > 0 ? rawWords.length : textTokens.length;

  // 1. Filler-word score (0..25)
  let fillerCount = 0;
  if (rawWords.length > 0) {
    for (const w of rawWords) {
      if (w.filler === true || isFillerWord(w.word)) fillerCount += 1;
    }
  } else {
    for (const tok of textTokens) {
      if (isFillerWord(tok)) fillerCount += 1;
    }
  }
  const fillerRatio = wordCount > 0 ? round3(fillerCount / wordCount) : 0;
  const fillerScore =
    wordCount > 0 ? round1(25 * clamp(1 - fillerRatio * 3.5, 0, 1)) : 12;

  // 2. Fluency: long pauses & stutters (0..25)
  let longPauseCount = 0;
  let pausePenalty = 0;
  let stutterCount = 0;

  if (rawWords.length >= 2) {
    for (let i = 0; i < rawWords.length - 1; i++) {
      const curr = rawWords[i]!;
      const next = rawWords[i + 1]!;
      const gap = next.start - curr.end;
      if (Number.isFinite(gap) && gap > 0.75) {
        longPauseCount += 1;
        pausePenalty += gap > 1.5 ? 6.5 : 4.0;
      }
      const nCurr = normalizeWordToken(curr.word);
      const nNext = normalizeWordToken(next.word);
      if (nCurr.length >= 2 && nCurr === nNext && gap < 1.0) {
        stutterCount += 1;
      }
    }
  } else if (textTokens.length >= 2) {
    for (let i = 0; i < textTokens.length - 1; i++) {
      const nCurr = normalizeWordToken(textTokens[i]!);
      const nNext = normalizeWordToken(textTokens[i + 1]!);
      if (nCurr.length >= 2 && nCurr === nNext) {
        stutterCount += 1;
      }
    }
  }
  const fluencyScore =
    wordCount > 0
      ? round1(clamp(25 - pausePenalty - stutterCount * 3.5, 0, 25))
      : 12;

  // 3. Speaking pace score (0..25, optimal 115..175 WPM)
  let speechDurationSec = 0;
  if (rawWords.length >= 2) {
    const first = rawWords[0]!;
    const last = rawWords[rawWords.length - 1]!;
    speechDurationSec = Math.max(0.2, last.end - first.start);
  } else if (Array.isArray(sig?.speech_segments) && sig.speech_segments.length > 0) {
    speechDurationSec = sig.speech_segments.reduce((sum, seg) => {
      if (!seg || !Number.isFinite(seg.start) || !Number.isFinite(seg.end)) return sum;
      return sum + Math.max(0, seg.end - seg.start);
    }, 0);
  } else if (Number.isFinite(asset.duration_sec) && asset.duration_sec > 0) {
    speechDurationSec = asset.duration_sec;
  }

  let wpm: number | null = null;
  let paceScore = 12;
  if (wordCount > 0 && speechDurationSec > 0.2) {
    const unitSource =
      rawWords.length > 0 ? rawWords.map((w) => w.word) : textTokens;
    const spokenUnits = countSpokenUnits(unitSource);
    wpm = round1((spokenUnits / speechDurationSec) * 60);
    if (wpm >= 115 && wpm <= 175) {
      paceScore = 25;
    } else if (wpm < 115) {
      paceScore = round1(25 * clamp((wpm - 55) / (115 - 55), 0, 1));
    } else {
      paceScore = round1(25 * clamp((265 - wpm) / (265 - 175), 0, 1));
    }
  }

  // 4. Visual sharpness, exposure & quality score (0..25)
  const qualityNorm = clamp((Number.isFinite(sig?.quality_score) ? sig.quality_score : 60) / 100, 0, 1);
  const sharpnessNorm = clamp((Number.isFinite(sig?.sharpness) ? sig.sharpness : 60) / 100, 0, 1);
  const brightness = clamp(Number.isFinite(sig?.brightness) ? sig.brightness : 0.48, 0, 1);
  // Balanced exposure peaks around 0.48; severe under/overexposure penalizes steeply
  const exposureNorm = clamp(1 - Math.abs(brightness - 0.48) / 0.42, 0, 1);
  const culledPenalty = sig?.culled ? 0.55 : 1;
  const visualScore = round1(
    25 * clamp(0.45 * qualityNorm + 0.35 * sharpnessNorm + 0.2 * exposureNorm, 0, 1) * culledPenalty
  );

  const totalScore = round1(
    clamp(fillerScore + fluencyScore + paceScore + visualScore, 0, 100)
  );

  const reasonParts: string[] = [];
  if (wordCount > 0) {
    reasonParts.push(
      fillerCount === 0
        ? "0 fillers"
        : `${fillerCount} filler${fillerCount === 1 ? "" : "s"} (${Math.round(fillerRatio * 100)}%)`
    );
    if (longPauseCount > 0) {
      reasonParts.push(`${longPauseCount} long pause${longPauseCount === 1 ? "" : "s"}`);
    }
    if (stutterCount > 0) {
      reasonParts.push(`${stutterCount} stutter${stutterCount === 1 ? "" : "s"}`);
    }
    if (wpm !== null) {
      reasonParts.push(`${Math.round(wpm)} WPM`);
    }
  } else {
    reasonParts.push("no transcript");
  }
  reasonParts.push(`visual ${Math.round((visualScore / 25) * 100)}%`);

  return {
    asset_id: asset.id,
    score: totalScore,
    breakdown: {
      filler_ratio: fillerRatio,
      filler_score: fillerScore,
      long_pause_count: longPauseCount,
      stutter_count: stutterCount,
      fluency_score: fluencyScore,
      wpm,
      pace_score: paceScore,
      visual_score: visualScore,
      word_count: wordCount,
      speech_duration_sec: round2(speechDurationSec),
    },
    reason: reasonParts.join(", "),
  };
}

function makeDefaultVideoClip(
  id: string,
  asset: MediaAsset,
  timelineStart: number,
  label: string,
  alternatives: string[]
): VideoClip {
  const duration = round2(
    Math.max(0.5, Number.isFinite(asset.duration_sec) && asset.duration_sec > 0 ? asset.duration_sec : 3)
  );
  return {
    id,
    asset_id: asset.id,
    track: 1,
    timeline_start: round2(timelineStart),
    duration,
    source_in: 0,
    motion: {
      start_scale: 1,
      end_scale: 1,
      start_x: 0.5,
      start_y: 0.5,
      end_x: 0.5,
      end_y: 0.5,
      easing: "ease_in_out",
    },
    transition_in: "cut",
    transition_sec: 0,
    color: {
      brightness: 0,
      contrast: 1,
      saturation: 1,
    },
    speed: 1,
    volume: 1,
    label,
    alternatives,
  };
}

/**
 * Clusters video takes, scores every take transparently, picks the best take per group,
 * constructs a proposed V1 sequence with runner-ups attached in `VideoClip.alternatives`,
 * and emits `DuelCard[]` for 1-click A/B take comparisons.
 */
export function assembleBestTakesPlan(
  assets: MediaAsset[],
  timeline: Timeline,
  opts?: AssembleBestTakesOptions
): BestTakesPlan {
  const includeSingleTakeGroups = opts?.includeSingleTakeGroups !== false;
  const preserveOtherTracks = opts?.preserveOtherTracks !== false;
  const clipPrefix = opts?.clipPrefix?.trim() || "take_";

  const assetMap = new Map<string, MediaAsset>(assets.map((a) => [a.id, a]));
  const rawGroups = clusterMultiTakes(assets, opts);

  const rankedGroups: RankedTakeGroup[] = [];
  const v1Clips: VideoClip[] = [];
  const duelCards: DuelCard[] = [];
  let cursor = 0;

  for (const group of rawGroups) {
    const scored = group.asset_ids
      .map((id) => assetMap.get(id))
      .filter((a): a is MediaAsset => Boolean(a))
      .map((a) => scoreTakeAsset(a))
      .sort((a, b) => b.score - a.score || a.asset_id.localeCompare(b.asset_id));

    if (scored.length === 0) continue;
    const winner = scored[0]!;
    const runnerUps = scored.slice(1);
    const winnerAsset = assetMap.get(winner.asset_id)!;

    const bestTranscript =
      extractAssetTranscriptText(winnerAsset) ||
      scored
        .slice(1)
        .map((s) => {
          const asset = assetMap.get(s.asset_id);
          return asset ? extractAssetTranscriptText(asset) : "";
        })
        .find((t) => t.length > 0) ||
      "";
    const metaGroupName =
      group.source === "metadata"
        ? winnerAsset.signals?.take_group?.trim() ||
          group.label.split(":")[0]?.trim() ||
          group.label
        : "";
    const resolvedLabel =
      group.source === "metadata"
        ? bestTranscript
          ? `${metaGroupName}: ${buildTakeLabel(bestTranscript, metaGroupName)}`
          : metaGroupName
        : buildTakeLabel(bestTranscript, winnerAsset.filename || group.label);

    let clipId: string | undefined;
    if (includeSingleTakeGroups || scored.length >= 2) {
      clipId = `${clipPrefix}${String(v1Clips.length + 1).padStart(2, "0")}`;
      const clip = makeDefaultVideoClip(
        clipId,
        winnerAsset,
        cursor,
        resolvedLabel,
        runnerUps.map((r) => r.asset_id)
      );
      v1Clips.push(clip);
      cursor += clip.duration;

      if (runnerUps.length > 0) {
        const runnerUp = runnerUps[0]!;
        const runnerUpAsset = assetMap.get(runnerUp.asset_id)!;
        duelCards.push({
          id: `duel-take-${duelCards.length + 1}`,
          title: `Best Take: ${resolvedLabel}`,
          reason: `Top take scored ${winner.score}/100 vs runner-up ${runnerUp.score}/100 (${winner.reason})`,
          clip_id: clipId,
          option_a: {
            asset_id: winner.asset_id,
            label: `${winnerAsset.filename} (${winner.score}/100)`,
            note: winner.reason,
          },
          option_b: {
            asset_id: runnerUp.asset_id,
            label: `${runnerUpAsset.filename} (${runnerUp.score}/100)`,
            note: runnerUp.reason,
          },
          resolved: null,
        });
      }
    }

    rankedGroups.push({
      ...group,
      label: resolvedLabel,
      ranked: scored,
      best_asset_id: winner.asset_id,
      runner_up_ids: runnerUps.map((r) => r.asset_id),
      ...(clipId ? { clip_id: clipId } : {}),
    });
  }

  const otherVideoClips = preserveOtherTracks
    ? timeline.video_clips.filter((c) => c.track !== 1)
    : [];

  const nextTimelineBase: Timeline = {
    ...JSON.parse(JSON.stringify(timeline)),
    video_clips: [...v1Clips, ...otherVideoClips],
  };
  const proposedTimeline = repackV1Timeline(nextTimelineBase, true);

  const multiTakeCount = rankedGroups.filter((g) => g.ranked.length >= 2).length;
  const selectedIds = v1Clips.map((c) => c.asset_id);
  const summary =
    v1Clips.length === 0
      ? "No spoken or take-grouped video clips found to assemble."
      : `Assembled ${v1Clips.length} best-take V1 clip${v1Clips.length === 1 ? "" : "s"} across ${rankedGroups.length} group${rankedGroups.length === 1 ? "" : "s"} (${multiTakeCount} multi-take comparison${multiTakeCount === 1 ? "" : "s"}).`;

  return {
    groups: rankedGroups,
    multi_take_group_count: multiTakeCount,
    selected_asset_ids: selectedIds,
    proposed_timeline: proposedTimeline,
    duel_cards: duelCards,
    summary,
  };
}
