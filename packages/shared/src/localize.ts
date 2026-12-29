import { assetById } from "./diffUtils";
import { compileMotionTemplateToCode, MOTION_TEMPLATES } from "./motionTemplates";
import type {
  AudioClip,
  MediaAsset,
  OverlayClip,
  OverlayKind,
  Project,
  Timeline,
  TranscriptWord,
} from "./types";

const TRANSLATABLE_OVERLAY_KINDS = new Set<OverlayKind>([
  "title",
  "subtitle",
  "lower_third",
  "callout",
  "kinetic_intro",
  "chapter_bumper",
]);

const TRANSLATABLE_TEMPLATE_PROP_KEYS = new Set<string>([
  "title",
  "subtitle",
  "headline",
  "subheadline",
  "label",
  "caption",
  "eyebrow",
  "kicker",
  "badge",
  "description",
  "footer",
  "cta",
  "quote",
  "heading",
  "summary",
  "text",
  "subline",
  "sublabel",
  "highlightword",
  "lefttitle",
  "righttitle",
  "lefteyebrow",
  "righteyebrow",
  "leftsubtitle",
  "rightsubtitle",
  "centerbadge",
  "source",
]);

export interface LocalizableOverlayEntry {
  overlay_id: string;
  kind: OverlayKind;
  template_id?: string | null;
  timeline_start: number;
  duration_sec: number;
  text: string;
  subtext?: string | null;
  template_props_text?: Record<string, string>;
}

export interface LocalizableSpeechSegment {
  id: string;
  clip_id: string;
  asset_id: string;
  track: "a1" | "v1";
  timeline_start: number;
  timeline_end: number;
  duration_budget_sec: number;
  text: string;
}

export interface LocalizableContent {
  overlays: LocalizableOverlayEntry[];
  speech_segments: LocalizableSpeechSegment[];
  total_items: number;
}

export interface OverlayTranslationPatch {
  overlay_id: string;
  text?: string;
  subtext?: string | null;
  template_props?: Record<string, unknown>;
}

export interface LocalizedVoiceoverReplacement {
  /** Optional existing audio/speech clip ID being replaced (informational) */
  target_clip_id?: string;
  /** Asset ID of the localized voiceover audio clip */
  asset_id: string;
  timeline_start: number;
  /** Target timeline duration budget in seconds */
  target_duration_sec: number;
  /** Measured duration of the synthesized voiceover audio in seconds */
  audio_duration_sec?: number;
  volume?: number;
  fade_in?: number;
  fade_out?: number;
}

export interface ApplyLocalizedBranchOptions {
  targetLanguage: string;
  /** Explicit branch name override (sanitized automatically); defaults to `dub-<langSlug>` */
  branchName?: string;
  /** Source branch to fork from (defaults to `project.active_branch`) */
  sourceBranch?: string;
  overlayTranslations?: OverlayTranslationPatch[];
  voiceoverClips?: LocalizedVoiceoverReplacement[];
  /** Replace existing A1 audio clips when voiceoverClips are supplied (default true) */
  replaceExistingA1?: boolean;
  /** Mute V1 dialogue clips when localized A1 voiceover clips are attached (default true) */
  muteOriginalDialogueV1?: boolean;
  /** Optional new MediaAssets (e.g. synthesized localized TTS clips) to attach to `nextProject.assets` */
  newAssets?: MediaAsset[];
}

export interface LocalizedAudioFitInfo {
  clip_id: string;
  asset_id: string;
  timeline_start: number;
  duration: number;
  target_duration_sec: number;
  audio_duration_sec: number;
  recommended_speed_ratio: number;
  /** Alias of recommended_speed_ratio kept for backwards compatibility */
  clamped_speed_ratio: number;
}

export interface ApplyLocalizedBranchResult {
  nextProject: Project;
  branchName: string;
  updatedOverlays: number;
  updatedAudioClips: number;
  audioFits: LocalizedAudioFitInfo[];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function extractTranslatableTemplateProps(
  props: Record<string, unknown> | null | undefined
): Record<string, string> {
  if (!props || typeof props !== "object") return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(props)) {
    if (
      TRANSLATABLE_TEMPLATE_PROP_KEYS.has(key.toLowerCase()) &&
      typeof val === "string" &&
      val.trim().length > 0
    ) {
      out[key] = val.trim();
    }
  }
  return out;
}

function extractPrimaryTemplateDisplayText(
  props: Record<string, unknown> | null | undefined
): string | null {
  if (!props || typeof props !== "object") return null;
  for (const key of ["title", "headline", "label"]) {
    const val = props[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  const leftTitle =
    typeof props.leftTitle === "string" && props.leftTitle.trim().length > 0
      ? props.leftTitle.trim()
      : "";
  const rightTitle =
    typeof props.rightTitle === "string" && props.rightTitle.trim().length > 0
      ? props.rightTitle.trim()
      : "";
  if (leftTitle && rightTitle) return `${leftTitle} vs ${rightTitle}`;
  if (leftTitle || rightTitle) return leftTitle || rightTitle;
  return null;
}

function extractClipSpokenText(
  asset: MediaAsset | undefined,
  sourceIn: number,
  sourceDuration: number
): string {
  if (!asset) return "";
  const words: TranscriptWord[] = Array.isArray(asset.signals?.transcript_words)
    ? asset.signals.transcript_words
    : [];
  const safeIn = Math.max(0, finiteOr(sourceIn, 0));
  const safeEnd = safeIn + Math.max(0.1, finiteOr(sourceDuration, asset.duration_sec || 1));

  if (words.length > 0) {
    const sliced = words
      .filter(
        (w) =>
          w &&
          typeof w.word === "string" &&
          w.word.trim().length > 0 &&
          Number.isFinite(w.start) &&
          Number.isFinite(w.end) &&
          w.end > safeIn + 0.02 &&
          w.start < safeEnd - 0.02
      )
      .sort((a, b) => a.start - b.start)
      .map((w) => w.word.trim());
    if (sliced.length > 0) {
      return sliced.join(" ").trim();
    }
  }

  return typeof asset.signals?.transcript === "string"
    ? asset.signals.transcript.trim()
    : "";
}

function overlapRatio(
  startA: number,
  endA: number,
  startB: number,
  endB: number
): number {
  const lenA = Math.max(0, endA - startA);
  if (lenA <= 0) return 0;
  const ov = Math.max(0, Math.min(endA, endB) - Math.max(startA, startB));
  return ov / lenA;
}

/**
 * Extracts all translatable text overlays (standard text kinds + translatable `template_props` fields)
 * and spoken dialogue segments from A1 and V1 clips with their timeline duration budgets.
 */
export function extractLocalizableContent(
  timeline: Timeline,
  assets: MediaAsset[]
): LocalizableContent {
  const overlays: LocalizableOverlayEntry[] = [];

  const sortedOverlays = [...timeline.overlays].sort(
    (a, b) => a.timeline_start - b.timeline_start || a.id.localeCompare(b.id)
  );

  for (const ov of sortedOverlays) {
    if (!ov || ov.kind === "privacy_blur" || ov.kind === "stinger_wipe") continue;
    const isStandardText = TRANSLATABLE_OVERLAY_KINDS.has(ov.kind);
    const propTexts = extractTranslatableTemplateProps(ov.template_props);
    const hasPropTexts = Object.keys(propTexts).length > 0;
    const text = typeof ov.text === "string" ? ov.text.trim() : "";
    const subtext = typeof ov.subtext === "string" && ov.subtext.trim().length > 0
      ? ov.subtext.trim()
      : null;

    if (!isStandardText && !hasPropTexts) continue;
    if (!text && !subtext && !hasPropTexts) continue;

    const templateId =
      typeof ov.template_id === "string" && ov.template_id.trim().length > 0
        ? ov.template_id.trim()
        : null;

    overlays.push({
      overlay_id: ov.id,
      kind: ov.kind,
      ...(templateId !== null ? { template_id: templateId } : {}),
      timeline_start: round2(Math.max(0, finiteOr(ov.timeline_start, 0))),
      duration_sec: round2(Math.max(0.1, finiteOr(ov.duration, 1))),
      text,
      ...(subtext !== null ? { subtext } : {}),
      ...(hasPropTexts ? { template_props_text: propTexts } : {}),
    });
  }

  const speechSegments: LocalizableSpeechSegment[] = [];

  // 1. A1 voiceover / dialogue clips
  const a1Clips = timeline.audio_clips
    .filter((a) => a.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start || a.id.localeCompare(b.id));

  for (const ac of a1Clips) {
    const asset = assetById(assets, ac.asset_id);
    const dur = Math.max(0.1, finiteOr(ac.duration, asset?.duration_sec || 1));
    const start = Math.max(0, finiteOr(ac.timeline_start, 0));
    const spoken = extractClipSpokenText(asset, ac.source_in, dur);
    if (!spoken) continue;
    speechSegments.push({
      id: `loc_a1_${ac.id}`,
      clip_id: ac.id,
      asset_id: ac.asset_id,
      track: "a1",
      timeline_start: round2(start),
      timeline_end: round2(start + dur),
      duration_budget_sec: round2(dur),
      text: spoken,
    });
  }

  // 2. V1 talking-head / narrated clips (skip if already covered by an A1 speech clip)
  const v1Clips = timeline.video_clips
    .filter((c) => c.track === 1 && finiteOr(c.volume, 1) > 0.05)
    .sort((a, b) => a.timeline_start - b.timeline_start || a.id.localeCompare(b.id));

  for (const vc of v1Clips) {
    const asset = assetById(assets, vc.asset_id);
    if (!asset || !asset.has_audio) continue;
    const dur = Math.max(0.1, finiteOr(vc.duration, asset.duration_sec || 1));
    const speed = clamp(finiteOr(vc.speed, 1), 0.25, 4);
    const start = Math.max(0, finiteOr(vc.timeline_start, 0));
    const end = start + dur;

    const coveredByA1 = speechSegments.some(
      (seg) =>
        seg.track === "a1" &&
        (seg.asset_id === vc.asset_id ||
          overlapRatio(start, end, seg.timeline_start, seg.timeline_end) >= 0.7)
    );
    if (coveredByA1) continue;

    const spoken = extractClipSpokenText(asset, vc.source_in, dur * speed);
    if (!spoken) continue;
    speechSegments.push({
      id: `loc_v1_${vc.id}`,
      clip_id: vc.id,
      asset_id: vc.asset_id,
      track: "v1",
      timeline_start: round2(start),
      timeline_end: round2(end),
      duration_budget_sec: round2(dur),
      text: spoken,
    });
  }

  speechSegments.sort(
    (a, b) => a.timeline_start - b.timeline_start || a.id.localeCompare(b.id)
  );

  return {
    overlays,
    speech_segments: speechSegments,
    total_items: overlays.length + speechSegments.length,
  };
}

function sanitizeBranchSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}

function resolveUniqueBranchName(
  branches: Record<string, Timeline>,
  desiredBase: string
): string {
  const existingLower = new Set(Object.keys(branches).map((k) => k.toLowerCase()));
  const base = sanitizeBranchSlug(desiredBase) || "dub-localized";
  if (!existingLower.has(base)) return base;

  let suffix = 2;
  let candidate = `${base}-${suffix}`;
  while (existingLower.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  return candidate;
}

/**
 * Forks a clean target-language branch, applies translated overlay text & `template_props`,
 * and optionally replaces/attaches localized voiceover audio clips on A1 with clamped duration fit.
 * Pure & immutable: never mutates the input `project`.
 */
export function applyLocalizedBranch(
  project: Project,
  opts: ApplyLocalizedBranchOptions
): ApplyLocalizedBranchResult {
  const sourceKey =
    opts.sourceBranch && project.branches[opts.sourceBranch]
      ? opts.sourceBranch
      : project.active_branch;
  const sourceTimeline =
    project.branches[sourceKey] ?? Object.values(project.branches)[0];

  if (!sourceTimeline) {
    throw new Error(`No source timeline found on branch "${sourceKey}"`);
  }

  const langSlug = sanitizeBranchSlug(opts.targetLanguage) || "localized";
  const desiredBranch = opts.branchName
    ? sanitizeBranchSlug(opts.branchName)
    : `dub-${langSlug}`;
  const branchName = resolveUniqueBranchName(project.branches, desiredBranch);

  const clonedTimeline: Timeline = {
    ...JSON.parse(JSON.stringify(sourceTimeline)),
    id: `tl-${branchName}`,
    name: branchName,
  };

  // Merge any newly synthesized assets without duplicates
  const nextAssets: MediaAsset[] = [...project.assets];
  const knownAssetIds = new Set(nextAssets.map((a) => a.id));
  for (const extra of opts.newAssets ?? []) {
    if (extra && extra.id && !knownAssetIds.has(extra.id)) {
      nextAssets.push(extra);
      knownAssetIds.add(extra.id);
    }
  }

  // 1. Apply overlay translations
  let updatedOverlays = 0;
  const translationMap = new Map<string, OverlayTranslationPatch>();
  for (const patch of opts.overlayTranslations ?? []) {
    if (patch && patch.overlay_id) {
      translationMap.set(patch.overlay_id, patch);
    }
  }

  if (translationMap.size > 0) {
    clonedTimeline.overlays = clonedTimeline.overlays.map((ov): OverlayClip => {
      const patch = translationMap.get(ov.id);
      if (!patch) return ov;
      let changed = false;
      const nextOv: OverlayClip = { ...ov };

      if (typeof patch.text === "string" && patch.text !== ov.text) {
        nextOv.text = patch.text;
        changed = true;
      }
      if (patch.subtext !== undefined && patch.subtext !== ov.subtext) {
        nextOv.subtext = patch.subtext;
        changed = true;
      }
      if (patch.template_props && typeof patch.template_props === "object") {
        nextOv.template_props = {
          ...(ov.template_props ?? {}),
          ...patch.template_props,
        };
        if (
          ov.kind === "custom_canvas" &&
          ov.template_id &&
          Object.prototype.hasOwnProperty.call(MOTION_TEMPLATES, ov.template_id)
        ) {
          nextOv.render_code = compileMotionTemplateToCode(
            ov.template_id,
            nextOv.template_props
          );
        }
        if (patch.text === undefined) {
          const primaryDisplay = extractPrimaryTemplateDisplayText(
            nextOv.template_props
          );
          if (primaryDisplay) {
            nextOv.text = primaryDisplay;
          }
        }
        changed = true;
      }

      if (changed) updatedOverlays += 1;
      return nextOv;
    });
  }

  // 2. Attach / replace localized A1 voiceover audio clips (preserve full audio duration to avoid mid-sentence cutoff)
  const voiceoverSpecs = opts.voiceoverClips ?? [];
  const audioFits: LocalizedAudioFitInfo[] = [];
  let updatedAudioClips = 0;

  if (voiceoverSpecs.length > 0) {
    const replaceExistingA1 = opts.replaceExistingA1 !== false;
    const retainedAudio = replaceExistingA1
      ? clonedTimeline.audio_clips.filter((a) => a.track !== 1)
      : [...clonedTimeline.audio_clips];

    const usedAudioIds = new Set(retainedAudio.map((a) => a.id));
    const allocAudioId = (): string => {
      let seq = usedAudioIds.size + 1;
      let cand = `a_dub_${String(seq).padStart(2, "0")}`;
      while (usedAudioIds.has(cand)) {
        seq += 1;
        cand = `a_dub_${String(seq).padStart(2, "0")}`;
      }
      usedAudioIds.add(cand);
      return cand;
    };

    const newA1Clips: AudioClip[] = [];
    for (const spec of voiceoverSpecs) {
      if (!spec || !spec.asset_id) continue;
      const asset = assetById(nextAssets, spec.asset_id);
      const start = round2(Math.max(0, finiteOr(spec.timeline_start, 0)));
      const measuredAudioDur = finiteOr(
        spec.audio_duration_sec,
        finiteOr(asset?.duration_sec, 0)
      );
      const targetBudget = Math.max(
        0.25,
        finiteOr(spec.target_duration_sec, measuredAudioDur > 0 ? measuredAudioDur : 1)
      );
      const effectiveAudioDur =
        measuredAudioDur > 0 ? measuredAudioDur : targetBudget;

      // AudioClip plays at 1.0x runtime speed: keep full effectiveAudioDur so narration is never truncated mid-sentence,
      // while reporting recommended_speed_ratio (0.75..1.35) for TTS pacing diagnostics / adaptive re-synthesis.
      const fullDuration = round2(Math.max(0.25, effectiveAudioDur));
      const rawRatio = effectiveAudioDur / targetBudget;
      const recommendedSpeedRatio = round2(clamp(rawRatio, 0.75, 1.35));

      const clipId = allocAudioId();
      newA1Clips.push({
        id: clipId,
        asset_id: spec.asset_id,
        track: 1,
        timeline_start: start,
        duration: fullDuration,
        source_in: 0,
        volume: round2(clamp(finiteOr(spec.volume, 1), 0, 1.5)),
        fade_in: round2(clamp(finiteOr(spec.fade_in, 0.04), 0, Math.min(0.5, fullDuration * 0.25))),
        fade_out: round2(clamp(finiteOr(spec.fade_out, 0.06), 0, Math.min(0.5, fullDuration * 0.25))),
        duck_under_speech: false,
      });

      audioFits.push({
        clip_id: clipId,
        asset_id: spec.asset_id,
        timeline_start: start,
        duration: fullDuration,
        target_duration_sec: round2(targetBudget),
        audio_duration_sec: round2(effectiveAudioDur),
        recommended_speed_ratio: recommendedSpeedRatio,
        clamped_speed_ratio: recommendedSpeedRatio,
      });
      updatedAudioClips += 1;
    }

    clonedTimeline.audio_clips = [...newA1Clips, ...retainedAudio].sort(
      (a, b) => a.track - b.track || a.timeline_start - b.timeline_start
    );

    if (opts.muteOriginalDialogueV1 !== false) {
      clonedTimeline.video_clips = clonedTimeline.video_clips.map((vc) => {
        if (vc.track !== 1) return vc;
        const asset = assetById(nextAssets, vc.asset_id);
        const hasSpokenAudio = Boolean(
          asset?.has_audio &&
            (asset.signals?.transcript?.trim() ||
              (asset.signals?.transcript_words?.length ?? 0) > 0 ||
              (asset.signals?.speech_segments?.length ?? 0) > 0)
        );
        if (!hasSpokenAudio) return vc;
        return { ...vc, volume: 0 };
      });
    }
  }

  const nextProject: Project = {
    ...project,
    assets: nextAssets,
    branches: {
      ...project.branches,
      [branchName]: clonedTimeline,
    },
    active_branch: branchName,
    pending_diff: null,
  };

  return {
    nextProject,
    branchName,
    updatedOverlays,
    updatedAudioClips,
    audioFits,
  };
}
