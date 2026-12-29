import { assetById, findActiveOverlaysAt, timelineDuration } from "./diffUtils";
import type { MediaAsset, OverlayClip, Project, Timeline, VideoClip } from "./types";

export interface CoverFrameCandidate {
  time_sec: number;
  label: string;
  clip_id: string;
  asset_id: string;
  score: number;
  reason: string;
}

export interface ChapterTimestamp {
  time_sec: number;
  timestamp: string;
  title: string;
  source: "chapter_bumper" | "marker" | "clip_boundary" | "fallback";
}

export interface PublishTitleHook {
  angle: "direct" | "curiosity" | "value";
  title: string;
}

export interface PublishKit {
  project_name: string;
  duration_sec: number;
  aspect_ratio: string;
  title_hooks: PublishTitleHook[];
  description: string;
  chapters: ChapterTimestamp[];
  tags: string[];
  cover_candidates: CoverFrameCandidate[];
}

export interface GenerateChapterOptions {
  /** Minimum spacing in seconds between consecutive chapters (default 3). */
  minGapSec?: number;
  /** Maximum number of chapters to output (default 20). */
  maxChapters?: number;
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "your",
  "about",
  "have",
  "will",
  "just",
  "more",
  "when",
  "what",
  "how",
  "why",
  "are",
  "was",
  "were",
  "been",
  "being",
  "they",
  "them",
  "their",
  "then",
  "than",
  "also",
  "here",
  "there",
  "very",
  "only",
  "over",
  "under",
  "between",
  "after",
  "before",
  "video",
  "clip",
  "main",
  "timeline",
  "untitled",
]);

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function formatChapterTimestamp(timeSec: number): string {
  const totalSec = Math.max(0, Math.floor(finiteOr(timeSec, 0) + 1e-6));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function inferAspectRatioLabel(tl: Timeline): string {
  const w = finiteOr(tl.width, 1920);
  const h = finiteOr(tl.height, 1080);
  if (w <= 0 || h <= 0) return "16:9";
  const r = w / h;
  if (Math.abs(r - 16 / 9) < 0.08) return "16:9";
  if (Math.abs(r - 9 / 16) < 0.08) return "9:16";
  if (Math.abs(r - 1) < 0.08) return "1:1";
  if (Math.abs(r - 4 / 3) < 0.08) return "4:3";
  if (Math.abs(r - 4 / 5) < 0.08) return "4:5";
  return `${Math.round(w)}x${Math.round(h)}`;
}

interface RawCoverSample {
  time_sec: number;
  clip_id: string;
  asset_id: string;
  score: number;
  reason: string;
}

function scoreCoverSample(
  timeSec: number,
  clip: VideoClip,
  asset: MediaAsset,
  timeline: Timeline,
  sharpnessVal: number,
  brightnessVal: number
): { score: number; reason: string } {
  const sig = asset.signals;
  const sharpness = clamp(sharpnessVal, 0, 100);
  const brightness = clamp(brightnessVal, 0, 1);
  const quality = clamp(finiteOr(sig?.quality_score, 60), 0, 100);
  const hookScore =
    sig?.hook_score !== undefined && sig?.hook_score !== null && Number.isFinite(sig.hook_score)
      ? clamp(sig.hook_score, 0, 100)
      : null;

  // Sharpness component (0..40)
  const sharpnessPts = (sharpness / 100) * 40;

  // Exposure balance (0..35): peak around 0.48, heavy drop for near-black (<0.14) or blown-out (>0.86)
  let exposurePts = 35 * clamp(1 - Math.abs(brightness - 0.48) / 0.42, 0, 1);
  if (brightness < 0.14) {
    exposurePts = Math.min(exposurePts, 4);
  } else if (brightness > 0.86) {
    exposurePts = Math.min(exposurePts, 6);
  }

  // Quality & hook component (0..25)
  const qualityBase = hookScore !== null ? 0.65 * quality + 0.35 * hookScore : quality;
  let qualityPts = (qualityBase / 100) * 25;
  if (sig?.culled) qualityPts *= 0.4;

  // Overlay & fade penalties
  let penalty = 0;
  const activeOverlays = findActiveOverlaysAt(timeline, timeSec);
  const hasStinger = activeOverlays.some((o) => o.kind === "stinger_wipe");
  if (hasStinger) penalty += 60;

  const hasLargeRedaction = activeOverlays.some(
    (o) =>
      o.kind === "privacy_blur" &&
      finiteOr(o.box_width, 0.2) * finiteOr(o.box_height, 0.2) > 0.35
  );
  if (hasLargeRedaction) penalty += 25;

  // Avoid dip-to-black / flash-white transition edges
  const localT = timeSec - clip.timeline_start;
  const transDur = clamp(finiteOr(clip.transition_sec, 0), 0, clip.duration * 0.5);
  if (
    (clip.transition_in === "dip_black" || clip.transition_in === "flash_white") &&
    localT < Math.max(0.35, transDur)
  ) {
    penalty += 45;
  }

  // Prefer moderate contrast / non-flat frames
  const contrast = clamp(finiteOr(sig?.contrast, 0.5), 0, 1);
  if (contrast < 0.08) penalty += 20;

  const total = round1(clamp(sharpnessPts + exposurePts + qualityPts - penalty, 0, 100));

  const tags: string[] = [];
  tags.push(`sharpness ${Math.round(sharpness)}`);
  if (brightness < 0.16) tags.push("dark frame");
  else if (brightness > 0.84) tags.push("bright highlight");
  else tags.push(`balanced exposure (${round2(brightness)})`);
  tags.push(`quality ${Math.round(quality)}`);
  if (hasStinger) tags.push("stinger overlap");

  return { score: total, reason: tags.join(", ") };
}

function coverSlotLabels(count: number): string[] {
  if (count === 1) return ["Hero Cover"];
  if (count === 2) return ["Hook", "Peak Moment"];
  if (count === 3) return ["Hook", "Mid-Peak", "Finale"];
  return Array.from({ length: count }, (_, idx) => {
    if (idx === 0) return "Hook";
    if (idx === count - 1) return "Finale";
    return `Mid-Peak ${idx}`;
  });
}

/**
 * Ranks timeline timestamps for thumbnail/cover extraction by visual sharpness,
 * balanced exposure (avoiding black fades/blown highlights), non-stinger cleanliness,
 * and temporal spread across the edit (Hook, Mid-Peak, Finale).
 */
export function selectCoverFrameCandidates(
  timeline: Timeline,
  assets: MediaAsset[],
  count = 3
): CoverFrameCandidate[] {
  const targetCount = Math.max(0, Math.min(12, Math.floor(finiteOr(count, 3))));
  if (targetCount === 0) return [];

  const visualClips = timeline.video_clips
    .filter(
      (c) =>
        !c.is_adjustment_layer &&
        Number.isFinite(c.timeline_start) &&
        Number.isFinite(c.duration) &&
        c.duration > 0.1
    )
    .sort((a, b) => a.track - b.track || a.timeline_start - b.timeline_start || a.id.localeCompare(b.id));

  // Prefer V1 clips when present; fall back to upper visual clips if V1 is empty
  const v1Clips = visualClips.filter((c) => c.track === 1);
  const candidateClips = v1Clips.length > 0 ? v1Clips : visualClips;
  if (candidateClips.length === 0) return [];

  const totalDur = Math.max(
    0.5,
    candidateClips.reduce((m, c) => Math.max(m, c.timeline_start + c.duration), 0)
  );

  const samples: RawCoverSample[] = [];

  for (const clip of candidateClips) {
    const asset = assetById(assets, clip.asset_id);
    if (!asset || (asset.kind !== "video" && asset.kind !== "photo")) continue;

    const speed = clamp(finiteOr(clip.speed, 1), 0.25, 4);
    const sourceIn = Math.max(0, finiteOr(clip.source_in, 0));
    const sourceOut = sourceIn + clip.duration * speed;

    const safeMargin =
      clip.transition_in === "dip_black" || clip.transition_in === "flash_white"
        ? Math.min(clip.duration * 0.4, Math.max(0.4, finiteOr(clip.transition_sec, 0)))
        : Math.min(0.25, clip.duration * 0.15);
    const usableStart = clip.timeline_start + safeMargin;
    const usableEnd = Math.max(usableStart, clip.timeline_start + clip.duration - 0.1);

    // 1. Keyframe-level samples when available on the asset (real measured frame metrics)
    const keyframes = Array.isArray(asset.keyframes) ? asset.keyframes : [];
    let keyframeSampleCount = 0;
    for (const kf of keyframes) {
      if (!kf || !Number.isFinite(kf.time)) continue;
      if (kf.time < sourceIn || kf.time > sourceOut) continue;
      const tlTime = round2(clip.timeline_start + (kf.time - sourceIn) / speed);
      if (tlTime < clip.timeline_start || tlTime > clip.timeline_start + clip.duration) continue;

      const sharp = finiteOr(kf.sharpness, finiteOr(asset.signals?.sharpness, 60));
      const bright = finiteOr(kf.brightness, finiteOr(asset.signals?.brightness, 0.48));
      const evaluated = scoreCoverSample(tlTime, clip, asset, timeline, sharp, bright);
      samples.push({
        time_sec: tlTime,
        clip_id: clip.id,
        asset_id: asset.id,
        score: evaluated.score,
        reason: evaluated.reason,
      });
      keyframeSampleCount += 1;
    }

    // 2. Fall back to synthetic interior clip samples only when no measured keyframes exist in range
    if (keyframeSampleCount === 0) {
      const fracs = clip.duration >= 4 ? [0.25, 0.5, 0.75] : [0.5];
      for (const f of fracs) {
        const tlTime = round2(usableStart + (usableEnd - usableStart) * f);
        const sharp = finiteOr(asset.signals?.sharpness, 60);
        const bright = finiteOr(asset.signals?.brightness, 0.48);
        const evaluated = scoreCoverSample(tlTime, clip, asset, timeline, sharp, bright);
        samples.push({
          time_sec: tlTime,
          clip_id: clip.id,
          asset_id: asset.id,
          score: evaluated.score,
          reason: evaluated.reason,
        });
      }
    }
  }

  if (samples.length === 0) return [];

  // Deduplicate very close timestamps (within 0.15s), keeping highest score
  const deduped: RawCoverSample[] = [];
  const sortedByScore = [...samples].sort(
    (a, b) => b.score - a.score || a.time_sec - b.time_sec || a.clip_id.localeCompare(b.clip_id)
  );
  for (const s of sortedByScore) {
    if (!deduped.some((d) => Math.abs(d.time_sec - s.time_sec) < 0.15)) {
      deduped.push(s);
    }
  }

  // Spread selections across `targetCount` temporal buckets (Hook, Mid-Peak, Finale...)
  const minSeparation = Math.min(1.5, Math.max(0.35, totalDur / (targetCount * 3.2)));
  const picked: RawCoverSample[] = [];

  for (let b = 0; b < targetCount; b++) {
    const bucketStart = (b / targetCount) * totalDur;
    const bucketEnd = ((b + 1) / targetCount) * totalDur + (b === targetCount - 1 ? 0.05 : 0);
    const inBucket = deduped
      .filter(
        (s) =>
          s.time_sec >= bucketStart &&
          s.time_sec <= bucketEnd &&
          !picked.some((p) => Math.abs(p.time_sec - s.time_sec) < minSeparation)
      )
      .sort((a, b2) => b2.score - a.score || a.time_sec - b2.time_sec);

    if (inBucket.length > 0) {
      picked.push(inBucket[0]!);
    }
  }

  // Fill any remaining slots with best globally separated candidates
  if (picked.length < targetCount) {
    for (const s of deduped) {
      if (picked.length >= targetCount) break;
      if (picked.some((p) => Math.abs(p.time_sec - s.time_sec) < minSeparation)) continue;
      picked.push(s);
    }
  }

  // Final fallback if timeline is very short and separation filtered out slots
  if (picked.length < targetCount) {
    for (const s of deduped) {
      if (picked.length >= targetCount) break;
      if (picked.some((p) => Math.abs(p.time_sec - s.time_sec) < 0.05)) continue;
      picked.push(s);
    }
  }

  picked.sort((a, b) => a.time_sec - b.time_sec || b.score - a.score);
  const labels = coverSlotLabels(picked.length);

  return picked.map((p, idx) => ({
    time_sec: round2(p.time_sec),
    label: labels[idx] ?? `Frame ${idx + 1}`,
    clip_id: p.clip_id,
    asset_id: p.asset_id,
    score: p.score,
    reason: p.reason,
  }));
}

function cleanChapterTitle(raw: string, fallback: string): string {
  const cleaned = raw.replace(/\s+/g, " ").replace(/^[-:|•·\d.\s]+/, "").trim();
  if (!cleaned) return fallback;
  return cleaned.length > 64 ? `${cleaned.slice(0, 61).trimEnd()}...` : cleaned;
}

const IGNORED_PUBLISH_OVERLAY_KINDS = new Set<OverlayClip["kind"]>([
  "privacy_blur",
  "stinger_wipe",
  "viewfinder",
  "spotlight",
  "route_progress",
  "stat_counter",
]);

const EDITORIAL_OVERLAY_PRIORITY: Partial<Record<OverlayClip["kind"], number>> = {
  title: 5,
  kinetic_intro: 5,
  chapter_bumper: 4,
  lower_third: 3,
  callout: 2,
  custom_canvas: 2,
  subtitle: 1,
};

function extractTemplateHumanProps(ov: OverlayClip): { heading: string; subheading: string } {
  if (!ov.template_id || !ov.template_props || typeof ov.template_props !== "object") {
    return { heading: "", subheading: "" };
  }
  const tp = ov.template_props;
  let heading = "";
  for (const key of ["title", "headline", "heading"]) {
    const val = tp[key];
    if (typeof val === "string" && val.trim().length > 0) {
      heading = val.trim();
      break;
    }
  }
  let subheading = "";
  for (const key of ["subtitle", "subheadline", "subline"]) {
    const val = tp[key];
    if (typeof val === "string" && val.trim().length > 0) {
      subheading = val.trim();
      break;
    }
  }
  if (!heading && subheading) {
    heading = subheading;
    subheading = "";
  }
  return { heading, subheading };
}

function extractOverlayHeading(ov: OverlayClip): string {
  if (!ov || IGNORED_PUBLISH_OVERLAY_KINDS.has(ov.kind)) return "";
  if (ov.kind === "custom_canvas") {
    // Only read human-facing headline/title props from typed Motion Templates;
    // never fall back to raw ov.text on arbitrary custom_canvas layers (often internal names like "Sensitive Card").
    return extractTemplateHumanProps(ov).heading;
  }
  if (typeof ov.text === "string" && ov.text.trim().length > 0) {
    return ov.text.trim();
  }
  return "";
}

function extractOverlayEditorialLine(ov: OverlayClip): string {
  if (!ov || IGNORED_PUBLISH_OVERLAY_KINDS.has(ov.kind)) return "";
  if (ov.kind === "custom_canvas") {
    const { heading, subheading } = extractTemplateHumanProps(ov);
    return [heading, subheading].filter(Boolean).join(" — ");
  }
  const head = typeof ov.text === "string" ? ov.text.trim() : "";
  const sub = typeof ov.subtext === "string" ? ov.subtext.trim() : "";
  return [head, sub].filter(Boolean).join(" — ");
}

/**
 * Generates clean `00:00` YouTube/Bilibili chapter timestamps from `chapter_bumper` overlays,
 * `markers`, or scene/clip boundaries — always starting at `00:00`, sorted, deduplicated,
 * and respecting minimum chapter spacing.
 */
export function generateChapterTimestamps(
  timeline: Timeline,
  assets: MediaAsset[],
  opts?: GenerateChapterOptions
): ChapterTimestamp[] {
  const minGapSec = Math.max(0.5, finiteOr(opts?.minGapSec, 3));
  const maxChapters = Math.max(1, Math.min(50, Math.floor(finiteOr(opts?.maxChapters, 20))));

  interface RawChapter {
    time_sec: number;
    title: string;
    source: ChapterTimestamp["source"];
    priority: number;
  }

  const raw: RawChapter[] = [];

  // Priority 3: chapter_bumper overlays and chapter_card templates
  for (const ov of timeline.overlays) {
    const isChapterCard = ov.kind === "custom_canvas" && ov.template_id === "chapter_card";
    if (ov.kind !== "chapter_bumper" && !isChapterCard) continue;
    const title = cleanChapterTitle(extractOverlayHeading(ov), "");
    if (!title) continue;
    raw.push({
      time_sec: Math.max(0, round2(finiteOr(ov.timeline_start, 0))),
      title,
      source: "chapter_bumper",
      priority: 3,
    });
  }

  // Priority 2: explicit timeline markers
  for (const mk of timeline.markers ?? []) {
    if (!mk || !Number.isFinite(mk.time)) continue;
    const title = cleanChapterTitle(mk.label ?? "", "");
    if (!title) continue;
    raw.push({
      time_sec: Math.max(0, round2(mk.time)),
      title,
      source: "marker",
      priority: 2,
    });
  }

  // Priority 1: V1 scene/clip boundaries if explicit chapters are sparse (< 2)
  if (raw.length < 2) {
    const v1 = timeline.video_clips
      .filter((c) => c.track === 1 && !c.is_adjustment_layer)
      .sort((a, b) => a.timeline_start - b.timeline_start || a.id.localeCompare(b.id));

    let lastSceneGroup: number | null = null;
    let lastLabelNorm = "";
    for (let i = 0; i < v1.length; i++) {
      const clip = v1[i]!;
      const asset = assetById(assets, clip.asset_id);
      const sceneGroup = asset?.signals?.scene_group ?? null;
      const candidateLabel =
        cleanChapterTitle(clip.label || "", "") ||
        cleanChapterTitle(asset?.signals?.visual_caption || "", "") ||
        cleanChapterTitle((asset?.filename || "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "), "");
      const labelNorm = candidateLabel.toLowerCase();

      const isBoundary =
        i === 0 ||
        (sceneGroup !== null && sceneGroup !== lastSceneGroup) ||
        (labelNorm.length > 0 && labelNorm !== lastLabelNorm);

      if (isBoundary && candidateLabel) {
        raw.push({
          time_sec: Math.max(0, round2(finiteOr(clip.timeline_start, 0))),
          title: candidateLabel,
          source: "clip_boundary",
          priority: 1,
        });
        lastSceneGroup = sceneGroup;
        lastLabelNorm = labelNorm;
      }
    }
  }

  // Sort chronologically; higher priority wins at same timestamp
  raw.sort((a, b) => a.time_sec - b.time_sec || b.priority - a.priority || a.title.localeCompare(b.title));

  // Enforce minimum spacing & deduplicate repeated consecutive titles
  const filtered: RawChapter[] = [];
  for (const item of raw) {
    if (filtered.length === 0) {
      filtered.push(item);
      continue;
    }
    const prev = filtered[filtered.length - 1]!;
    const tooClose = item.time_sec - prev.time_sec < minGapSec;
    const sameTitle = item.title.toLowerCase() === prev.title.toLowerCase();

    if (tooClose) {
      if (item.priority > prev.priority && prev.time_sec > 0) {
        filtered[filtered.length - 1] = item;
      }
      continue;
    }
    if (sameTitle) continue;
    filtered.push(item);
  }

  // Guarantee a 00:00 opening entry
  const isOpeningTitleOverlay = (o: OverlayClip, allowLowerThird: boolean): boolean =>
    o.kind === "title" ||
    o.kind === "kinetic_intro" ||
    (allowLowerThird && o.kind === "lower_third") ||
    (o.kind === "custom_canvas" && o.template_id === "kinetic_title");

  if (filtered.length === 0) {
    const openingOverlay = [...timeline.overlays]
      .filter((o) => isOpeningTitleOverlay(o, true))
      .sort((a, b) => a.timeline_start - b.timeline_start)[0];
    const fallbackTitle = cleanChapterTitle(
      (openingOverlay ? extractOverlayHeading(openingOverlay) : "") || timeline.name || "",
      "Opening"
    );
    filtered.push({
      time_sec: 0,
      title: fallbackTitle,
      source: "fallback",
      priority: 0,
    });
  } else if (filtered[0]!.time_sec <= 2.0) {
    filtered[0] = { ...filtered[0]!, time_sec: 0 };
  } else {
    const openingOverlay = [...timeline.overlays]
      .filter((o) => o.timeline_start <= 2.5 && isOpeningTitleOverlay(o, false))
      .sort((a, b) => a.timeline_start - b.timeline_start)[0];
    const introTitle = cleanChapterTitle(
      openingOverlay ? extractOverlayHeading(openingOverlay) : "",
      "Opening"
    );
    filtered.unshift({
      time_sec: 0,
      title: introTitle,
      source: "fallback",
      priority: 0,
    });
  }

  return filtered.slice(0, maxChapters).map((c) => ({
    time_sec: round2(c.time_sec),
    timestamp: formatChapterTimestamp(c.time_sec),
    title: c.title,
    source: c.source,
  }));
}

function extractKeywordsFromTexts(texts: string[], explicitTags: string[], limit = 12): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const pushTag = (raw: string) => {
    const clean = raw
      .trim()
      .toLowerCase()
      .replace(/^#+/, "")
      .replace(/[^\p{L}\p{N}\s-]+/gu, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean || clean.length < 2 || STOPWORDS.has(clean) || seen.has(clean)) return;
    seen.add(clean);
    result.push(clean);
  };

  for (const t of explicitTags) {
    pushTag(t);
    if (result.length >= limit) return result;
  }

  // Term frequency across overlays, chapters, transcripts
  const freq = new Map<string, number>();
  for (const text of texts) {
    const tokens = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, " ")
      .split(/\s+/)
      .filter(Boolean);
    for (const tok of tokens) {
      const isCjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(tok);
      if ((!isCjk && tok.length < 3) || (isCjk && tok.length < 2)) continue;
      if (STOPWORDS.has(tok) || /^\d+$/.test(tok)) continue;
      freq.set(tok, (freq.get(tok) ?? 0) + 1);
    }
  }

  const ranked = [...freq.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
  );
  for (const [term] of ranked) {
    pushTag(term);
    if (result.length >= limit) break;
  }

  return result;
}

/**
 * Deterministic offline publishing copy generator derived strictly from the project's
 * actual title, overlays, chapters, and clip transcripts (zero hardcoded topic/brand clichés).
 */
export function buildFallbackPublishCopy(
  project: Project,
  timeline: Timeline
): PublishKit {
  const assets = project.assets ?? [];
  const durationSec = round2(timelineDuration(timeline));
  const aspectRatio = inferAspectRatioLabel(timeline);
  const chapters = generateChapterTimestamps(timeline, assets);
  const coverCandidates = selectCoverFrameCandidates(timeline, assets, 3);

  // Gather real human-facing editorial text signals (strictly ignoring privacy_blur, stinger_wipe, viewfinder, and non-template custom_canvas)
  const editorialOverlays = [...timeline.overlays]
    .filter((o) => !IGNORED_PUBLISH_OVERLAY_KINDS.has(o.kind))
    .map((o) => ({
      overlay: o,
      priority: EDITORIAL_OVERLAY_PRIORITY[o.kind] ?? 0,
      heading: extractOverlayHeading(o),
      line: extractOverlayEditorialLine(o),
    }))
    .filter((entry) => entry.priority > 0 && entry.line.length > 0)
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        a.overlay.timeline_start - b.overlay.timeline_start ||
        a.overlay.id.localeCompare(b.overlay.id)
    );

  const overlayTexts = [...editorialOverlays]
    .sort(
      (a, b) =>
        a.overlay.timeline_start - b.overlay.timeline_start ||
        a.overlay.id.localeCompare(b.overlay.id)
    )
    .map((e) => e.line);

  const heroOverlayTitle = [...timeline.overlays]
    .sort((a, b) => a.timeline_start - b.timeline_start || a.id.localeCompare(b.id))
    .filter(
      (o) =>
        o.kind === "title" ||
        o.kind === "kinetic_intro" ||
        (o.kind === "custom_canvas" &&
          (o.template_id === "kinetic_title" || o.template_id === "chapter_card"))
    )
    .map((o) => extractOverlayHeading(o))
    .find((s) => s.length > 0);

  const usedAssetIds = new Set([
    ...timeline.video_clips.map((c) => c.asset_id),
    ...timeline.audio_clips.map((a) => a.asset_id),
  ]);
  const usedAssets = assets.filter((a) => usedAssetIds.has(a.id));

  const transcripts = usedAssets
    .map((a) => (typeof a.signals?.transcript === "string" ? a.signals.transcript.trim() : ""))
    .filter(Boolean);

  const explicitTags = usedAssets.flatMap((a) =>
    Array.isArray(a.signals?.tags) ? a.signals.tags : []
  );

  const baseTitle =
    (heroOverlayTitle && heroOverlayTitle.trim()) ||
    (project.story_plan?.title && project.story_plan.title.trim()) ||
    (project.name && project.name.trim()) ||
    (timeline.name && timeline.name.trim()) ||
    "Untitled Edit";

  const nonOpeningChapters = chapters.filter((c) => c.time_sec > 0);
  const secondaryEditorialOverlay = editorialOverlays
    .filter((e) => e.priority >= 2 && e.heading.length > 0)
    .map((e) => e.heading)
    .find((t) => t.toLowerCase() !== baseTitle.toLowerCase());
  const secondaryTopic =
    nonOpeningChapters[0]?.title ||
    secondaryEditorialOverlay ||
    "";

  const directTitle = baseTitle;
  const curiosityTitle = secondaryTopic
    ? `${baseTitle}: Inside ${secondaryTopic}`
    : `Behind the Cut: ${baseTitle}`;
  const valueTitle =
    chapters.length >= 3
      ? `${baseTitle} (${chapters.length} Key Moments)`
      : durationSec > 0
        ? `${baseTitle} in ${formatChapterTimestamp(durationSec)}`
        : `${baseTitle} — Complete Highlights`;

  const titleHooks: PublishTitleHook[] = [
    { angle: "direct", title: directTitle },
    { angle: "curiosity", title: curiosityTitle },
    { angle: "value", title: valueTitle },
  ];

  // Build description from actual story_plan, transcript excerpt, and overlays
  const descParagraphs: string[] = [];
  if (project.story_plan?.logline && project.story_plan.logline.trim()) {
    descParagraphs.push(project.story_plan.logline.trim());
  } else if (transcripts.length > 0) {
    const excerpt = transcripts.join(" ").replace(/\s+/g, " ").trim();
    descParagraphs.push(
      excerpt.length > 260 ? `${excerpt.slice(0, 257).trimEnd()}...` : excerpt
    );
  } else if (overlayTexts.length > 0) {
    descParagraphs.push(overlayTexts.slice(0, 4).join(" | "));
  } else {
    descParagraphs.push(
      `${baseTitle} (${formatChapterTimestamp(durationSec)}, ${aspectRatio}).`
    );
  }

  if (chapters.length > 0) {
    const chapterBlock = chapters
      .map((c) => `${c.timestamp} ${c.title}`)
      .join("\n");
    descParagraphs.push(`Chapters:\n${chapterBlock}`);
  }

  const tags = extractKeywordsFromTexts(
    [
      baseTitle,
      project.name || "",
      project.story_plan?.logline || "",
      ...chapters.map((c) => c.title),
      ...overlayTexts,
      ...transcripts,
    ],
    explicitTags,
    12
  );

  return {
    project_name: project.name || baseTitle,
    duration_sec: durationSec,
    aspect_ratio: aspectRatio,
    title_hooks: titleHooks,
    description: descParagraphs.join("\n\n"),
    chapters,
    tags,
    cover_candidates: coverCandidates,
  };
}

/**
 * Formats a `PublishKit` into a clean, paste-ready Markdown document (`publish_kit.md`).
 */
export function formatPublishKitMarkdown(kit: PublishKit): string {
  const lines: string[] = [];
  lines.push(`# Publish Kit: ${kit.project_name}`);
  lines.push("");
  lines.push(
    `- **Duration:** ${formatChapterTimestamp(kit.duration_sec)} (${round2(kit.duration_sec)}s)`
  );
  lines.push(`- **Aspect Ratio:** ${kit.aspect_ratio}`);
  lines.push("");

  lines.push("## Title Options");
  lines.push("");
  for (const hook of kit.title_hooks) {
    lines.push(`- **[${hook.angle}]** ${hook.title}`);
  }
  lines.push("");

  lines.push("## Description");
  lines.push("");
  lines.push(kit.description);
  lines.push("");

  lines.push("## Chapters");
  lines.push("");
  if (kit.chapters.length === 0) {
    lines.push("- `00:00` Opening");
  } else {
    for (const ch of kit.chapters) {
      lines.push(`- \`${ch.timestamp}\` ${ch.title}`);
    }
  }
  lines.push("");

  lines.push("## Tags");
  lines.push("");
  lines.push(kit.tags.length > 0 ? kit.tags.join(", ") : "_No tags extracted_");
  lines.push("");

  lines.push("## Cover Frame Candidates");
  lines.push("");
  if (kit.cover_candidates.length === 0) {
    lines.push("_No visual cover frame candidates available._");
  } else {
    lines.push("| Slot | Timestamp | Score | Clip / Asset | Reason |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const c of kit.cover_candidates) {
      lines.push(
        `| ${c.label} | \`${formatChapterTimestamp(c.time_sec)}\` (${round2(c.time_sec)}s) | ${round1(c.score)}/100 | \`${c.clip_id}\` / \`${c.asset_id}\` | ${c.reason} |`
      );
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
