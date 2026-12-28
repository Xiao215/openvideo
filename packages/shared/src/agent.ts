import {
  computeTimelineDiff,
  materializeDiff,
  repackV1Timeline,
  snapTimelineToBeats,
} from "./diffUtils";
import {
  chatCompletionJson,
  type ChatContentPart,
  type ChatMessage,
} from "./openaiClient";
import { BUILTIN_SKILLS, recommendSkill } from "./skills";
import { detectMusicDrops, formatAssetAttribution } from "./studioFeatures";
import type {
  AudioClip,
  AutonomyMode,
  CameraMotion,
  ChatAttachment,
  ClarifyQuestion,
  DirectionProposal,
  DuelCard,
  EditorialRole,
  MediaAsset,
  MotionSpec,
  OpenAiConfig,
  OverlayClip,
  OverlayKind,
  Project,
  RecommendedSubclip,
  ShotScale,
  SkillId,
  SpatialPin,
  StoryPlan,
  TimeRange,
  Timeline,
  TimelineDiff,
  TransitionKind,
  UsabilityVerdict,
  VideoClip,
} from "./types";

export interface VisualCaptionResult {
  id: string;
  caption: string;
  tags: string[];
  hookScore: number;
  lighting?: "dark" | "balanced" | "bright";
  safeZone?: "top" | "bottom" | "left" | "right" | "center" | "full";
  focalPoint?: { x: number; y: number };
  usability?: UsabilityVerdict;
  usabilityReason?: string;
  editorialRole?: EditorialRole;
  shotScale?: ShotScale;
  cameraMotion?: CameraMotion;
  recommendedSubclips?: RecommendedSubclip[];
  frameCaptions?: Array<{ time: number; caption: string }>;
}

export interface VideoKeyframeCaptionResult {
  assetId: string;
  captions: Array<{ time: number; caption: string }>;
}

const VALID_USABILITY = new Set<UsabilityVerdict>(["hero", "usable", "marginal", "reject"]);
const VALID_ROLES = new Set<EditorialRole>([
  "establishing",
  "a_roll",
  "action",
  "detail",
  "screen",
  "cutaway",
  "title_plate",
  "junk",
]);
const VALID_SCALES = new Set<ShotScale>(["wide", "medium", "close_up", "aerial", "screen", "mixed"]);
const VALID_MOTIONS = new Set<CameraMotion>(["static", "smooth", "handheld", "shaky", "mixed"]);

/**
 * Detects legacy synthetic captions written by older upload/import stubs so old projects
 * are STILL recognized as needing real visual dailies inspection!
 */
export function isPlaceholderVisualCaption(caption?: string | null): boolean {
  const s = (caption ?? "").trim();
  if (!s) return true;
  return /^(?:Uploaded (?:video|image|photo|audio)|Sourced (?:video|photo)|AI Voiceover)\s*\(/i.test(s) ||
    /^Sourced photo from /i.test(s) ||
    /\(\d+(?:\.\d+)?s\s*·\s*(?:youtube|pexels|pixabay|wikimedia|bilibili|flickr)/i.test(s);
}

/** True when a visual asset (photo/video) has not yet been visually logged by the VLM dailies engine. */
export function needsVisualDailiesIndex(a: MediaAsset): boolean {
  if (a.kind !== "photo" && a.kind !== "video") return false;
  if (a.signals.culled) return false;
  if (a.signals.visual_indexed === true) return false;
  if (a.signals.usability && a.signals.editorial_role && !isPlaceholderVisualCaption(a.signals.visual_caption)) {
    return false;
  }
  return isPlaceholderVisualCaption(a.signals.visual_caption) || !a.signals.visual_indexed;
}

/**
 * Zero-LLM cross-take transcript similarity detector:
 * groups multiple A-roll clips where the speaker repeats the same talking point (>52% token overlap)
 * so the Director picks the cleanest take instead of repeating lines!
 */
export function detectRepeatedTakeGroups(assets: MediaAsset[]): Map<string, string> {
  const result = new Map<string, string>();
  const tokenize = (text: string): Set<string> => {
    const clean = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    return new Set(clean);
  };
  const spoken = assets
    .filter((a) => (a.kind === "video" || a.kind === "audio") && (a.signals.transcript ?? "").trim().length >= 20)
    .map((a) => ({ id: a.id, tokens: tokenize(a.signals.transcript!) }))
    .filter((x) => x.tokens.size >= 4);

  let groupIdx = 0;
  const assigned = new Map<string, string>();
  for (let i = 0; i < spoken.length; i++) {
    for (let j = i + 1; j < spoken.length; j++) {
      const a = spoken[i]!;
      const b = spoken[j]!;
      let inter = 0;
      for (const tok of a.tokens) {
        if (b.tokens.has(tok)) inter++;
      }
      const minSize = Math.min(a.tokens.size, b.tokens.size);
      const overlap = minSize > 0 ? inter / minSize : 0;
      if (overlap >= 0.52) {
        const g = assigned.get(a.id) ?? assigned.get(b.id) ?? `take_${++groupIdx}`;
        assigned.set(a.id, g);
        assigned.set(b.id, g);
      }
    }
  }
  for (const [id, g] of assigned) result.set(id, g);
  return result;
}

/** Merge a VisualCaptionResult cleanly into a MediaAsset without losing existing audio/speech/attribution metadata. */
export function applyVisualDailiesToAsset(asset: MediaAsset, hit: VisualCaptionResult): MediaAsset {
  const nextKeyframes =
    asset.keyframes && hit.frameCaptions && hit.frameCaptions.length > 0
      ? asset.keyframes.map((kf, idx) => ({
          ...kf,
          caption:
            hit.frameCaptions!.find((c) => Math.abs(c.time - kf.time) < 1.2)?.caption ??
            hit.frameCaptions![idx]?.caption ??
            kf.caption,
        }))
      : asset.keyframes;
  const mergedTags = Array.from(
    new Set([
      ...(asset.signals.tags ?? []).filter((t) => t === "sourced" || t === "youtube" || t === "pexels" || t === "pixabay"),
      ...hit.tags,
    ])
  ).slice(0, 8);
  return {
    ...asset,
    keyframes: nextKeyframes,
    signals: {
      ...asset.signals,
      visual_caption: hit.caption || asset.signals.visual_caption,
      tags: mergedTags.length > 0 ? mergedTags : asset.signals.tags,
      lighting: hit.lighting ?? asset.signals.lighting ?? null,
      safe_zone: hit.safeZone ?? asset.signals.safe_zone ?? null,
      focal_point:
        asset.signals.focal_point ??
        (hit.focalPoint ? { x: hit.focalPoint.x, y: hit.focalPoint.y } : null),
      visual_indexed: true,
      hook_score: hit.hookScore,
      usability: hit.usability ?? asset.signals.usability ?? "usable",
      usability_reason: hit.usabilityReason ?? asset.signals.usability_reason ?? null,
      editorial_role: hit.editorialRole ?? asset.signals.editorial_role ?? null,
      shot_scale: hit.shotScale ?? asset.signals.shot_scale ?? null,
      camera_motion: hit.cameraMotion ?? asset.signals.camera_motion ?? null,
      recommended_subclips:
        hit.recommendedSubclips && hit.recommendedSubclips.length > 0
          ? hit.recommendedSubclips
          : asset.signals.recommended_subclips,
    },
  };
}

function parseEditorialFields(
  raw: Record<string, unknown>,
  durationSec?: number
): Pick<
  VisualCaptionResult,
  | "lighting"
  | "safeZone"
  | "focalPoint"
  | "usability"
  | "usabilityReason"
  | "editorialRole"
  | "shotScale"
  | "cameraMotion"
  | "recommendedSubclips"
> {
  const lit =
    raw.lighting === "dark" || raw.lighting === "balanced" || raw.lighting === "bright"
      ? raw.lighting
      : undefined;
  const sz =
    raw.safeZone === "top" ||
    raw.safeZone === "bottom" ||
    raw.safeZone === "left" ||
    raw.safeZone === "right" ||
    raw.safeZone === "center" ||
    raw.safeZone === "full"
      ? raw.safeZone
      : undefined;
  const focalArr = Array.isArray(raw.focal) && raw.focal.length >= 2 ? raw.focal : null;
  const focalPoint =
    focalArr && Number.isFinite(Number(focalArr[0])) && Number.isFinite(Number(focalArr[1]))
      ? {
          x: Math.round(clamp(Number(focalArr[0]), 0.05, 0.95) * 100) / 100,
          y: Math.round(clamp(Number(focalArr[1]), 0.05, 0.95) * 100) / 100,
        }
      : undefined;
  const usability = VALID_USABILITY.has(raw.usability as UsabilityVerdict)
    ? (raw.usability as UsabilityVerdict)
    : undefined;
  const usabilityReason =
    typeof raw.usabilityReason === "string" && raw.usabilityReason.trim()
      ? raw.usabilityReason.trim().slice(0, 140)
      : undefined;
  const editorialRole = VALID_ROLES.has(raw.editorialRole as EditorialRole)
    ? (raw.editorialRole as EditorialRole)
    : undefined;
  const shotScale = VALID_SCALES.has(raw.shotScale as ShotScale)
    ? (raw.shotScale as ShotScale)
    : undefined;
  const cameraMotion = VALID_MOTIONS.has(raw.cameraMotion as CameraMotion)
    ? (raw.cameraMotion as CameraMotion)
    : undefined;
  const maxDur = durationSec && durationSec > 0 ? durationSec : 600;
  const recommendedSubclips: RecommendedSubclip[] | undefined = Array.isArray(raw.bestSubclips)
    ? (raw.bestSubclips as Array<Record<string, unknown>>)
        .map((sc) => {
          const s = Math.max(0, Math.min(maxDur - 0.5, Number(sc.start)));
          const e = Math.max(s + 0.5, Math.min(maxDur, Number(sc.end)));
          if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s + 0.3) return null;
          return {
            start: Math.round(s * 10) / 10,
            end: Math.round(e * 10) / 10,
            score: Math.round(clamp(Number(sc.score) || 7, 1, 10)),
            label: String(sc.label || "Best moment").trim().slice(0, 60),
            reason:
              typeof sc.reason === "string" && sc.reason.trim()
                ? sc.reason.trim().slice(0, 100)
                : undefined,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .slice(0, 3)
    : undefined;
  return {
    lighting: lit,
    safeZone: sz,
    focalPoint,
    usability,
    usabilityReason,
    editorialRole,
    shotScale,
    cameraMotion,
    recommendedSubclips,
  };
}

/**
 * Pass 0 (Photos / Single-Frame Shots): Multimodal VLM Film-Grammar Dailies Logger.
 * Evaluates visual content, usability verdict (hero/usable/marginal/reject), editorial role,
 * shot scale, hook impact, lighting mood, safe text zone, and subject focal point.
 */
export async function captionMediaBatch(
  cfg: OpenAiConfig,
  items: Array<{ asset: MediaAsset; thumbBase64: string }>,
  batchSize = 6
): Promise<VisualCaptionResult[]> {
  const results: VisualCaptionResult[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const parts: ChatContentPart[] = [
      {
        type: "text",
        text: `You are a seasoned assistant film editor screening raw dailies (some shots are great, some may be blurry, awkward, watermarked, accidental, or redundant).
For each numbered shot below, return:
- "id": exact shot ID
- "caption": concise, vivid 1-sentence visual description (subject, setting, lighting, composition)
- "tags": 2-4 lowercase tags
- "hookScore": 1-10 opening visual impact
- "usability": "hero" | "usable" | "marginal" | "reject" ("reject" if watermarked stock, pocket/ground accidental, severely blurry/obstructed, or dead unusable frame)
- "usabilityReason": brief reason if hero or marginal/reject (optional for normal usable)
- "editorialRole": "establishing" | "a_roll" | "action" | "detail" | "screen" | "cutaway" | "title_plate" | "junk"
- "shotScale": "wide" | "medium" | "close_up" | "aerial" | "screen" | "mixed"
- "lighting": "dark" | "balanced" | "bright"
- "safeZone": "top" | "bottom" | "left" | "right" | "center" | "full" (clearest open region for titles)
- "focal": [x, y] normalized 0..1 subject/face center
Return ONLY valid JSON: {"shots": [{"id": "p01", "caption": "...", "tags": ["..."], "hookScore": 8, "usability": "hero", "usabilityReason": "Crisp golden-hour landmark framing", "editorialRole": "establishing", "shotScale": "wide", "lighting": "balanced", "safeZone": "top", "focal": [0.5, 0.45]}]}`,
      },
    ];
    for (const item of chunk) {
      parts.push({
        type: "text",
        text: `Shot ${item.asset.id} (${item.asset.filename}, ${item.asset.signals.orientation}, quality ${item.asset.signals.quality_score.toFixed(0)}/100, scene_group ${item.asset.signals.scene_group}):`,
      });
      parts.push({
        type: "image_url",
        image_url: {
          url: `data:image/jpeg;base64,${item.thumbBase64}`,
          detail: cfg.visionDetail ?? "low",
        },
      });
    }

    const parsed = await chatCompletionJson<{
      shots?: Array<Record<string, unknown>>;
    }>(cfg, [{ role: "user", content: parts }], {
      modelOverride: cfg.visionModel || cfg.model,
      maxTokens: 2200,
    });
    if (Array.isArray(parsed.shots)) {
      for (const s of parsed.shots) {
        if (s && typeof s.id === "string") {
          const ed = parseEditorialFields(s);
          results.push({
            id: s.id,
            caption: String(s.caption || ""),
            tags: Array.isArray(s.tags) ? s.tags.map(String).slice(0, 5) : [],
            hookScore: Math.round(clamp(Number(s.hookScore) || 5, 1, 10)),
            ...ed,
          });
        }
      }
    }
  }
  return results;
}

/**
 * Contact-Sheet Video Dailies Logger (~6x fewer VLM image calls, sharp 1280px tiles):
 * Logs a video's entire temporal arc, usability verdict, editorial role, shot scale,
 * camera motion, grounded best sub-clips, and per-tile captions in ONE multimodal call per video!
 */
export async function logVideoDailiesContactSheet(
  cfg: OpenAiConfig,
  items: Array<{
    asset: MediaAsset;
    contactSheetBase64: string;
    timestamps: number[];
  }>,
  concurrency = 3
): Promise<VisualCaptionResult[]> {
  const results: VisualCaptionResult[] = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map(async (item): Promise<VisualCaptionResult | null> => {
        const tsList = item.timestamps.map((t, idx) => `#${idx + 1}@${t.toFixed(1)}s`).join(", ");
        const audioHint = item.asset.signals.audio_class
          ? `, audio_class=${item.asset.signals.audio_class}`
          : "";
        const transcriptHint = item.asset.signals.transcript
          ? `\nTranscript excerpt: "${item.asset.signals.transcript.slice(0, 220)}"`
          : "";
        const parts: ChatContentPart[] = [
          {
            type: "text",
            text: `You are an assistant film editor screening raw video clip "${item.asset.filename}" (id=${item.asset.id}, duration=${item.asset.duration_sec.toFixed(1)}s, ${item.asset.width}x${item.asset.height}, quality=${item.asset.signals.quality_score.toFixed(0)}/100${audioHint}).${transcriptHint}

Below is a timestamped contact sheet showing frames [${tsList}] in chronological order (top-left to bottom-right).
Evaluate the clip honestly — flag watermarks, shaky/accidental camera-raise intros, dead idle screens, or unusable takes!
Anchor every "bestSubclips" window strictly to the observed timestamps above (never invent action you didn't see).

Return ONLY valid JSON:
{
  "caption": "1-sentence vivid summary of what happens across this clip",
  "tags": ["subject", "setting", "mood"],
  "hookScore": 8,
  "usability": "hero" | "usable" | "marginal" | "reject",
  "usabilityReason": "why it is hero, marginal, or reject (e.g. 'Clean steady reveal after 2s', 'Stock watermark across center', 'Shaky ground walk')",
  "editorialRole": "establishing" | "a_roll" | "action" | "detail" | "screen" | "cutaway" | "title_plate" | "junk",
  "shotScale": "wide" | "medium" | "close_up" | "aerial" | "screen" | "mixed",
  "cameraMotion": "static" | "smooth" | "handheld" | "shaky" | "mixed",
  "lighting": "dark" | "balanced" | "bright",
  "safeZone": "top" | "bottom" | "left" | "right" | "center" | "full",
  "focal": [0.5, 0.45],
  "frames": [{"time": 1.2, "caption": "5-10 word description of tile #1"}],
  "bestSubclips": [{"start": 2.4, "end": 8.0, "score": 9, "label": "Steady landmark reveal", "reason": "Skips shaky opening"}]
}`,
          },
          {
            type: "image_url",
            image_url: {
              url: `data:image/jpeg;base64,${item.contactSheetBase64}`,
              detail: cfg.visionDetail === "low" ? "auto" : cfg.visionDetail ?? "auto",
            },
          },
        ];

        try {
          const parsed = await chatCompletionJson<Record<string, unknown>>(
            cfg,
            [{ role: "user", content: parts }],
            {
              modelOverride: cfg.visionModel || cfg.model,
              maxTokens: 1400,
            }
          );
          const ed = parseEditorialFields(parsed, item.asset.duration_sec);
          const frameCaptions = Array.isArray(parsed.frames)
            ? (parsed.frames as Array<{ time?: number; caption?: string }>)
                .map((f, idx) => ({
                  time: Number.isFinite(Number(f.time))
                    ? Number(f.time)
                    : item.timestamps[idx] ?? 0,
                  caption: String(f.caption || "").trim(),
                }))
                .filter((f) => f.caption.length > 0)
            : [];
          return {
            id: item.asset.id,
            caption: String(parsed.caption || ""),
            tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 5) : [],
            hookScore: Math.round(clamp(Number(parsed.hookScore) || 5, 1, 10)),
            ...ed,
            frameCaptions,
          };
        } catch {
          return null;
        }
      })
    );
    for (const r of settled) {
      if (r) results.push(r);
    }
  }
  return results;
}

/**
 * Temporal Video Tape Logging: captions timed keyframes inside multi-second video clips
 * so the Director knows what happens at each timestamp and can pick exact `source_in` sub-clips!
 */
export async function captionVideoKeyframes(
  cfg: OpenAiConfig,
  items: Array<{
    assetId: string;
    filename: string;
    durationSec: number;
    frames: Array<{ time: number; thumbBase64: string }>;
  }>
): Promise<VideoKeyframeCaptionResult[]> {
  const results: VideoKeyframeCaptionResult[] = [];
  for (const item of items) {
    if (item.frames.length === 0) continue;
    const parts: ChatContentPart[] = [
      {
        type: "text",
        text: `You are logging temporal scene beats inside video clip "${item.filename}" (${item.durationSec.toFixed(1)}s total).
For each timestamped frame below, write a crisp 5-10 word description of the action/subject/framing at that moment so an editor can pick the exact best source_in sub-clip.
Return ONLY valid JSON: {"frames": [{"time": 1.2, "caption": "..."}]}`,
      },
    ];
    for (const fr of item.frames.slice(0, 6)) {
      parts.push({ type: "text", text: `Frame @ ${fr.time.toFixed(1)}s:` });
      parts.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${fr.thumbBase64}`, detail: cfg.visionDetail ?? "low" },
      });
    }
    try {
      const parsed = await chatCompletionJson<{
        frames?: Array<{ time?: number; caption?: string }>;
      }>(cfg, [{ role: "user", content: parts }], {
        modelOverride: cfg.visionModel || cfg.model,
        maxTokens: 900,
      });
      if (Array.isArray(parsed.frames)) {
        const captions = parsed.frames
          .map((f, idx) => ({
            time: Number.isFinite(Number(f.time)) ? Number(f.time) : item.frames[idx]?.time ?? 0,
            caption: String(f.caption || "").trim(),
          }))
          .filter((f) => f.caption.length > 0);
        if (captions.length > 0) {
          results.push({ assetId: item.assetId, captions });
        }
      }
    } catch {
      // Non-fatal: continue with other video clips
    }
  }
  return results;
}

function inferLightingTag(a: MediaAsset): "dark" | "balanced" | "bright" {
  if (a.signals.lighting) return a.signals.lighting;
  if (a.signals.brightness < 0.28) return "dark";
  if (a.signals.brightness > 0.64) return "bright";
  return "balanced";
}

/**
 * Parse `.srt` or `.vtt` subtitle text into clean timed cues `{ start, end, text }`.
 * Handles both comma (`00:00:01,200`) and dot (`00:01.200`) decimal separators and strips HTML tags.
 */
export function parseSubtitleCues(
  raw: string
): Array<{ start: number; end: number; text: string }> {
  const normalized = (raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const parseTs = (ts: string): number => {
    const clean = ts.trim().replace(",", ".");
    const parts = clean.split(":").map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return NaN;
    if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
    if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
    return parts[0] ?? NaN;
  };
  const blocks = normalized.split(/\n{2,}/);
  const cues: Array<{ start: number; end: number; text: string }> = [];
  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    const tcIdx = lines.findIndex((l) => l.includes("-->"));
    if (tcIdx < 0) continue;
    const [rawStart, rawEndPart] = lines[tcIdx]!.split("-->");
    if (!rawStart || !rawEndPart) continue;
    const start = parseTs(rawStart);
    const end = parseTs(rawEndPart.trim().split(/\s+/)[0] || "");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const text = lines
      .slice(tcIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    cues.push({
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
      text,
    });
  }
  return cues;
}

export interface SearchProjectMediaOptions {
  query?: string;
  kind?: "video" | "photo" | "audio" | "data" | "any";
  usability?: "hero" | "usable" | "marginal" | "reject";
  editorial_role?: string;
  shot_scale?: string;
  audio_class?: "speech" | "music" | "ambient" | "silent";
  min_stability?: number;
  exclude_rejects?: boolean;
  limit?: number;
}

export function searchProjectMedia(
  assets: MediaAsset[],
  opts: SearchProjectMediaOptions = {}
): {
  total_matches: number;
  matches: Array<Record<string, unknown>>;
} {
  const takeGroups = detectRepeatedTakeGroups(assets);
  const rawChunks = (opts.query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .map((t) => t.trim())
    .filter(Boolean);
  const queryTokenSet = new Set<string>();
  for (const chunk of rawChunks) {
    // Separate CJK runs from Latin/numeric runs so mixed queries like "berlin夕阳" tokenize cleanly
    const parts = chunk.match(/[\u4e00-\u9fff]+|[a-z0-9]+/gi) ?? [];
    for (const part of parts) {
      if (/^[\u4e00-\u9fff]+$/.test(part)) {
        // Keep 1+ char CJK terms ("雪", "猫") AND add overlapping bigrams for unspaced CJK phrases ("夕阳海边冲浪")
        queryTokenSet.add(part);
        if (part.length >= 3) {
          for (let i = 0; i < part.length - 1; i++) {
            queryTokenSet.add(part.slice(i, i + 2));
          }
        }
      } else if (part.length >= 2) {
        queryTokenSet.add(part);
      }
    }
  }
  const queryTokens = Array.from(queryTokenSet);
  const wantKind = opts.kind && opts.kind !== "any" ? opts.kind : null;
  const excludeRejects =
    opts.exclude_rejects !== undefined
      ? opts.exclude_rejects
      : opts.usability !== "reject";
  const limit = Math.max(1, Math.min(40, Math.round(opts.limit ?? 15)));

  const scored: Array<{ asset: MediaAsset; score: number }> = [];
  for (const a of assets) {
    if (a.signals.culled) continue;
    if (wantKind && a.kind !== wantKind) continue;
    if (excludeRejects && a.signals.usability === "reject") continue;
    if (opts.usability && a.signals.usability !== opts.usability) continue;
    if (
      opts.editorial_role &&
      (a.signals.editorial_role || "").toLowerCase() !== opts.editorial_role.toLowerCase()
    ) {
      continue;
    }
    if (
      opts.shot_scale &&
      (a.signals.shot_scale || "").toLowerCase() !== opts.shot_scale.toLowerCase()
    ) {
      continue;
    }
    if (opts.audio_class && a.signals.audio_class !== opts.audio_class) continue;
    if (
      typeof opts.min_stability === "number" &&
      typeof a.signals.camera_stability === "number" &&
      a.signals.camera_stability < opts.min_stability
    ) {
      continue;
    }

    let score = 0;
    if (queryTokens.length > 0) {
      const titleHay = `${a.id} ${a.filename}`.toLowerCase();
      const captionHay = `${a.signals.visual_caption ?? ""} ${a.signals.tags.join(" ")} ${a.signals.editorial_role ?? ""} ${a.signals.audio_mood ?? ""}`.toLowerCase();
      const kfHay = (a.keyframes ?? [])
        .map((k) => k.caption ?? "")
        .join(" ")
        .toLowerCase();
      const transcriptHay = (a.signals.transcript ?? "").toLowerCase();
      const dataHay = (a.data_preview ?? "").slice(0, 1200).toLowerCase();

      let tokenHits = 0;
      for (const tok of queryTokens) {
        let hit = false;
        if (captionHay.includes(tok)) {
          score += 6;
          hit = true;
        }
        if (titleHay.includes(tok)) {
          score += 4;
          hit = true;
        }
        if (transcriptHay.includes(tok)) {
          score += 5;
          hit = true;
        }
        if (kfHay.includes(tok)) {
          score += 3;
          hit = true;
        }
        if (dataHay.includes(tok)) {
          score += 3;
          hit = true;
        }
        if (hit) tokenHits++;
      }
      if (tokenHits === 0) continue;
      score += (tokenHits / queryTokens.length) * 8;
    } else {
      score = 1;
    }

    // Editorial quality tie-breakers
    if (a.signals.usability === "hero") score += 4;
    else if (a.signals.usability === "usable") score += 1.5;
    score += Math.min(3, (a.signals.quality_score || 0) / 35);
    if (typeof a.signals.hook_score === "number") {
      score += Math.min(2, a.signals.hook_score / 5);
    }

    scored.push({ asset: a, score });
  }

  scored.sort((x, y) => y.score - x.score);

  const matches = scored.slice(0, limit).map(({ asset: a, score }) => ({
    id: a.id,
    file: a.filename,
    kind: a.kind,
    dur: a.duration_sec > 0 ? Number(a.duration_sec.toFixed(1)) : undefined,
    relevance: Math.round(score * 10) / 10,
    qual: Math.round(a.signals.quality_score),
    verdict: a.signals.usability || undefined,
    role: a.signals.editorial_role || undefined,
    scale: a.signals.shot_scale || undefined,
    stability:
      typeof a.signals.camera_stability === "number"
        ? Math.round(a.signals.camera_stability)
        : undefined,
    audio_class: a.signals.audio_class || undefined,
    audio_mood: a.signals.audio_mood || undefined,
    bgm_has_vocals: a.signals.bgm_has_vocals === true ? true : undefined,
    take_group: a.signals.take_group || takeGroups.get(a.id) || undefined,
    caption:
      a.signals.visual_caption && !isPlaceholderVisualCaption(a.signals.visual_caption)
        ? a.signals.visual_caption
        : undefined,
    best_windows:
      Array.isArray(a.signals.recommended_subclips) && a.signals.recommended_subclips.length > 0
        ? a.signals.recommended_subclips.slice(0, 3).map((sc) => [sc.start, sc.end, sc.label])
        : undefined,
    transcript: a.signals.transcript ? a.signals.transcript.slice(0, 220) : undefined,
  }));

  return { total_matches: scored.length, matches };
}

const LARGE_BIN_INLINE_LIMIT = 24;

export function summarizeMediaForPrompt(assets: MediaAsset[]): string {
  const takeGroups = detectRepeatedTakeGroups(assets);
  const visualRaw = assets.filter((a) => a.kind !== "audio" && a.kind !== "data" && !a.signals.culled);
  const unindexedCount = visualRaw.filter((a) => needsVisualDailiesIndex(a)).length;

  // For huge 25–300+ clip bins, send the top 24 highest-value clips inline and let the Director
  // query the full bin on demand via `search_project_media` to avoid prompt bloat!
  const isLargeBin = visualRaw.length > LARGE_BIN_INLINE_LIMIT;
  const visualSelected = isLargeBin
    ? [...visualRaw]
        .sort((a, b) => {
          const rank = (x: MediaAsset) =>
            (x.signals.usability === "hero" ? 40 : x.signals.usability === "reject" ? -30 : 0) +
            (needsVisualDailiesIndex(x) ? 15 : 0) +
            (x.signals.quality_score || 0) * 0.4 +
            (x.signals.hook_score || 0) * 0.3;
          return rank(b) - rank(a);
        })
        .slice(0, LARGE_BIN_INLINE_LIMIT)
    : visualRaw;

  const visual = visualSelected.map((a) => {
    const isUnindexed = needsVisualDailiesIndex(a);
    const hasSubclips =
      Array.isArray(a.signals.recommended_subclips) && a.signals.recommended_subclips.length > 0;
    const kfs =
      !hasSubclips && a.kind === "video" && Array.isArray(a.keyframes) && a.keyframes.length > 0
        ? a.keyframes
            .filter((k) => Boolean(k.caption))
            .slice(0, 6)
            .map((k) => ({
              t: Number(k.time.toFixed(1)),
              desc: k.caption || undefined,
            }))
        : undefined;
    const bestWindows = hasSubclips
      ? a.signals.recommended_subclips!.slice(0, 3).map((sc) => [sc.start, sc.end, sc.label])
      : undefined;
    const speechSegs =
      a.signals.speech_segments.length > 0
        ? a.signals.speech_segments.slice(0, 6).map((s) => [s.start, s.end])
        : undefined;
    const cleanCaption =
      a.signals.visual_caption && !isPlaceholderVisualCaption(a.signals.visual_caption)
        ? a.signals.visual_caption
        : undefined;
    return {
      id: a.id,
      file: a.filename,
      kind: a.kind,
      dur: a.kind === "video" || a.kind === "scene_3d" ? Number(a.duration_sec.toFixed(1)) : undefined,
      orient: a.signals.orientation,
      captured_at: a.captured_at ? a.captured_at.slice(0, 19) : undefined,
      qual: Math.round(a.signals.quality_score),
      scene: a.signals.scene_group,
      verdict: a.signals.usability || undefined,
      verdict_note:
        a.signals.usability && a.signals.usability !== "usable"
          ? a.signals.usability_reason || undefined
          : undefined,
      role: a.signals.editorial_role || undefined,
      scale: a.signals.shot_scale || undefined,
      motion: a.signals.camera_motion || undefined,
      stability:
        typeof a.signals.camera_stability === "number"
          ? Math.round(a.signals.camera_stability)
          : undefined,
      hook: a.signals.hook_score ?? undefined,
      color: a.signals.dominant_hex,
      lighting: inferLightingTag(a),
      safe_zone: a.signals.safe_zone || undefined,
      focal: a.signals.focal_point
        ? [
            Math.round(a.signals.focal_point.x * 100) / 100,
            Math.round(a.signals.focal_point.y * 100) / 100,
          ]
        : undefined,
      caption: cleanCaption,
      unindexed: isUnindexed ? true : undefined,
      tags: a.signals.tags.length > 0 ? a.signals.tags.slice(0, 5) : undefined,
      best_windows: bestWindows,
      keyframes: kfs && kfs.length > 0 ? kfs : undefined,
      audio_class: a.signals.audio_class || undefined,
      speech_sec: speechSegs,
      take_group: a.signals.take_group || takeGroups.get(a.id) || undefined,
      transcript: a.signals.transcript ? a.signals.transcript.slice(0, 200) : undefined,
      credit: formatAssetAttribution(a) || undefined,
    };
  });

  const data = assets
    .filter((a) => a.kind === "data")
    .map((a) => ({
      id: a.id,
      file: a.filename,
      caption: a.signals.visual_caption || undefined,
      preview: a.data_preview ? a.data_preview.slice(0, 300) : undefined,
    }));

  const audio = assets
    .filter((a) => a.kind === "audio")
    .map((a) => {
      const drops = detectMusicDrops(a);
      return {
        id: a.id,
        file: a.filename,
        dur: Number(a.duration_sec.toFixed(1)),
        audio_class: a.signals.audio_class || undefined,
        audio_mood: a.signals.audio_mood || undefined,
        bgm_has_vocals: a.signals.bgm_has_vocals === true ? true : undefined,
        bpm: a.signals.bpm,
        beat_count: a.signals.beats.length,
        sample_beats: a.signals.beats.slice(0, 8),
        music_drops_sec: drops.length > 0 ? drops : undefined,
        energy_peaks_sec: findEnergyPeaks(a.signals.energy_curve),
        take_group: a.signals.take_group || takeGroups.get(a.id) || undefined,
        transcript: a.signals.transcript ? a.signals.transcript.slice(0, 200) : undefined,
        credit: formatAssetAttribution(a) || undefined,
      };
    });

  return JSON.stringify({
    unindexed_visual_count: unindexedCount > 0 ? unindexedCount : undefined,
    total_visual_assets: isLargeBin ? visualRaw.length : undefined,
    omitted_visual_count: isLargeBin ? visualRaw.length - visualSelected.length : undefined,
    large_bin_hint: isLargeBin
      ? "Large Media Bin: only top 24 visual clips shown inline. Call search_project_media to retrieve clips by keyword, role, usability, scale, stability, or spoken transcript."
      : undefined,
    visual_assets: visual,
    data_assets: data.length > 0 ? data : undefined,
    audio_assets: audio,
  });
}

/**
 * Decide whether a fresh user prompt should enter the 2-pass Story Plan wizard
 * or go directly into the full Director Agent (which supports custom_canvas, VFX,
 * split-screen, charts, chapters, voiceover, attachments & Visual Self-Review).
 */
export function shouldUseStoryPlanFlow(
  prompt: string,
  project: Project,
  skill: SkillId
): boolean {
  const tl = project.branches[project.active_branch];
  const hasVisualAssets = project.assets.some(
    (a) => a.kind !== "audio" && a.kind !== "data" && !a.signals.culled
  );
  const hasTimelineContent =
    (tl?.video_clips.length ?? 0) > 0 || (tl?.overlays.length ?? 0) > 0;
  if (!hasVisualAssets || skill === "editorial_explainer" || hasTimelineContent) {
    return false;
  }
  if (project.story_plan) return false;
  // If user asks for specific graphics/effects/scenes/charts/split-screen/animations, route straight to full Director!
  const requestsDirectedGraphics =
    /split[\s-]?screen|diagonal|chart|bar\s*chart|graph|flowchart|process\s*flow|chapter\s*card|motion\s*graphic|animation|stinger|vfx|effect|radar|hud|subtitle|caption|voiceover|map\s*route|bento|terminal|分屏|斜切|柱状图|图表|流程图|章节|动画|特效|字幕|旁白|配音|数据|信息图|雷达|卡片/i.test(
      prompt
    );
  return !requestsDirectedGraphics;
}

function findEnergyPeaks(curve: number[]): number[] {
  if (curve.length < 3) return [];
  const peaks: number[] = [];
  for (let i = 1; i < curve.length - 1; i++) {
    if (curve[i]! > 0.65 && curve[i]! >= curve[i - 1]! && curve[i]! >= curve[i + 1]!) {
      peaks.push(i);
    }
  }
  return peaks.slice(0, 8);
}

const NON_GENERATIVE_CORE_RULE = `NON-GENERATIVE MEDIA PRINCIPLE (STRICT — NEVER VIOLATE IN PLANS, PROPOSALS, CLARIFICATIONS, OR EDITS):
- NEVER generate, request, or propose AI-generated images, AI-generated video clips, or fake external image URLs.
- Build EVERY visual exclusively from the user's real Media Bin footage + deterministic programmatic motion graphics (Canvas2D \`fx.*\`, WebGL2 3D, FFmpeg color/motion/transitions).
- When real visual assets exist on V1, layer deterministic code animations transparently or with a translucent \`backdropDim\` scrim over the user's real footage so their clips stay alive — never replace their footage with opaque slides unless they have 0 footage or explicitly ask for pure motion graphics.`;

/**
 * Pass 1: Propose an interactive Story Plan / Beat Sheet before touching the timeline.
 */
export async function generateStoryPlan(
  cfg: OpenAiConfig,
  project: Project,
  userPrompt: string,
  skillId?: SkillId,
  signal?: AbortSignal,
  styleRules?: string
): Promise<StoryPlan> {
  const resolvedSkill = skillId ?? "custom";
  const skill = BUILTIN_SKILLS[resolvedSkill];
  const mediaSummary = summarizeMediaForPrompt(project.assets);
  const rulesBlock = styleRules?.trim()
    ? `\n\nUSER STYLE RULES (ALWAYS HONOR — overrides generic aesthetic defaults):\n${styleRules.trim()}`
    : "";

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are OpenVideo, an award-winning Video Director Agent.
${skill.systemDirectives}${rulesBlock}

${NON_GENERATIVE_CORE_RULE}

Your task is Pass 1 (Story Plan): design a tight, emotionally resonant Beat Sheet BEFORE assembling the timeline so the human can review and steer it in 10 seconds.
Rules:
- Only reference asset IDs present in visual_assets / audio_assets.
- Pick 4 to 6 cohesive story beats totaling roughly the user's desired duration (default ~${skill.defaultDurationSec}s).
- Assign 2-4 distinct suggested_asset_ids per beat (never repeat the same scene_group consecutively).
- Return ONLY valid JSON matching:
{
  "title": "Short Punchy Title",
  "logline": "1-sentence creative vision",
  "skill": "${resolvedSkill}",
  "target_duration_sec": 30,
  "aspect_ratio": "16:9",
  "music_asset_id": "a01" | null,
  "beats": [
    {
      "id": "b1",
      "title": "Opening Hook",
      "goal": "What this beat communicates emotionally",
      "target_duration_sec": 6,
      "energy": "medium",
      "suggested_asset_ids": ["p01", "p04"]
    }
  ]
}`,
    },
    {
      role: "user",
      content: `USER BRIEF: ${userPrompt}\n\nINDEXED MEDIA SIGNALS:\n${mediaSummary}`,
    },
  ];

  const raw = await chatCompletionJson<Partial<StoryPlan>>(cfg, messages, {
    maxTokens: 2000,
    signal,
  });

  const validIds = new Set(
    project.assets.filter((a) => !a.signals.culled).map((a) => a.id)
  );
  const audioAsset = project.assets.find((a) => a.kind === "audio");

  const beats = Array.isArray(raw.beats)
    ? raw.beats
        .filter((b) => b && typeof b.title === "string")
        .map((b, i) => ({
          id: b.id || `b${i + 1}`,
          title: b.title,
          goal: b.goal || "",
          target_duration_sec: Math.max(2, Number(b.target_duration_sec) || 6),
          energy: b.energy || "medium",
          suggested_asset_ids: (b.suggested_asset_ids ?? []).filter((id) =>
            validIds.has(id)
          ),
        }))
    : [];

  if (beats.length === 0) {
    return buildDeterministicStoryPlan(project, userPrompt, resolvedSkill);
  }

  return {
    title: raw.title || project.name,
    logline: raw.logline || userPrompt,
    skill: resolvedSkill,
    target_duration_sec:
      Number(raw.target_duration_sec) ||
      beats.reduce((s, b) => s + b.target_duration_sec, 0),
    aspect_ratio: raw.aspect_ratio === "9:16" ? "9:16" : "16:9",
    music_asset_id:
      raw.music_asset_id && validIds.has(raw.music_asset_id)
        ? raw.music_asset_id
        : audioAsset?.id ?? null,
    beats,
  };
}

/**
 * Pass 2: Assemble a full Timeline + Runner-Up Alternatives + Close-Call Duel Cards from an approved Story Plan.
 */
export async function assembleTimelineFromPlan(
  cfg: OpenAiConfig,
  project: Project,
  plan: StoryPlan,
  userPrompt: string,
  signal?: AbortSignal,
  styleRules?: string
): Promise<{ proposed: Timeline; diff: TimelineDiff; duelCards: DuelCard[] }> {
  const skill = BUILTIN_SKILLS[(plan.skill as SkillId) || "custom"] ?? BUILTIN_SKILLS.custom;
  const mediaSummary = summarizeMediaForPrompt(project.assets);
  const base = project.branches[project.active_branch]!;
  const rulesBlock = styleRules?.trim()
    ? `\n\nUSER STYLE RULES (ALWAYS HONOR — overrides generic aesthetic defaults):\n${styleRules.trim()}`
    : "";

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are OpenVideo, an expert Video Assembly Agent.
${skill.systemDirectives}${rulesBlock}

${NON_GENERATIVE_CORE_RULE}

Your task is Pass 2 (Timeline Assembly): convert the approved Story Plan into a frame-accurate, rhythmically compelling Timeline JSON PLUS 1-3 Close-Call Duel Cards for genuinely competitive alternate shots.

CRITICAL RULES:
- Use ONLY valid asset IDs from visual_assets (never culled).
- Pack V1 clips contiguously starting at timeline_start=0 with zero black gaps.
- Choose 8 to 16 crisp shots (1.6s to 3.8s each for montage; match audio beat cadence if beats exist).
- NEVER place two clips from the same scene_group consecutively.
- Provide 1-2 runner-up asset_ids in "alternatives" on clips that have close contenders so the user can 1-click swap!
- Vary motion across photos: e.g. zoom-in (1.0->1.10), zoom-out (1.10->1.0), pan-right (start_x 0.44->end_x 0.56, scale 1.08), pan-left (0.56->0.44).
- Include 1 clean opening Title overlay (0.4s..3.6s, concise 2-5 words) and 1-2 subtle LowerThird mood/chapter overlays (never clutter the screen).
- Include the music audio_clip if an audio asset exists (fade_in: 0.6, fade_out: 1.8, volume: 0.85).
- Emit 2-3 Close-Call Duel Cards where two distinct shots compete for an important slot (like the Opening Hook or Climax).

Return ONLY valid JSON (use compact motion preset strings "zoom_in" | "zoom_out" | "pan_left" | "pan_right" unless a custom MotionSpec object is needed):
{
  "video_clips": [
    {
      "id": "c01",
      "asset_id": "p01",
      "timeline_start": 0.0,
      "duration": 2.6,
      "motion": "zoom_in",
      "transition_in": "cut",
      "transition_sec": 0.0,
      "label": "Opening Hook",
      "alternatives": ["p02"]
    }
  ],
  "overlays": [
    {
      "id": "ov01",
      "kind": "title",
      "timeline_start": 0.4,
      "duration": 3.0,
      "text": "OPENING TITLE",
      "x": 0.5,
      "y": 0.78,
      "font_size": 56
    }
  ],
  "audio_clips": [
    {
      "id": "au01",
      "asset_id": "a01",
      "track": 2,
      "timeline_start": 0.0,
      "duration": 30.0,
      "source_in": 0.0,
      "volume": 0.85,
      "fade_in": 0.6,
      "fade_out": 1.8,
      "duck_under_speech": true
    }
  ],
  "duel_cards": [
    {
      "id": "duel-1",
      "title": "Opening Hook Choice",
      "reason": "Both shots open strong — scenic wide vs warm close-up",
      "clip_id": "c01",
      "option_a": {"asset_id": "p01", "label": "Primary Pick", "note": "Sharp wide establishing frame"},
      "option_b": {"asset_id": "p02", "label": "Runner-Up", "note": "More intimate framing"}
    }
  ]
}`,
    },
    {
      role: "user",
      content: `USER BRIEF: ${userPrompt}\n\nAPPROVED STORY PLAN:\n${JSON.stringify(plan, null, 2)}\n\nMEDIA SIGNALS:\n${mediaSummary}`,
    },
  ];

  const raw = await chatCompletionJson<{
    color_look?: string;
    letterbox?: boolean;
    vignette?: boolean;
    film_grain?: number;
    chapter_bar?: boolean;
    sound_fx?: boolean;
    voice_enhance?: boolean;
    video_clips?: Array<Record<string, unknown>>;
    overlays?: Partial<OverlayClip>[];
    audio_clips?: Partial<AudioClip>[];
    duel_cards?: DuelCard[];
  }>(cfg, messages, { maxTokens: 12000, signal });

  const proposed = sanitizeProposedTimeline(base, project.assets, plan, raw);
  const duelCards = sanitizeDuelCards(raw.duel_cards ?? [], proposed, project.assets);
  const diff = computeTimelineDiff(`diff-${Date.now()}`, userPrompt, base, proposed);

  return { proposed, diff, duelCards };
}

export interface InlineEditOptions {
  skillId?: SkillId;
  styleRules?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  signal?: AbortSignal;
  autonomy?: AutonomyMode;
  forceExecute?: boolean;
  fullTimeline?: boolean;
  attachments?: ChatAttachment[];
  onReasoning?: (reasoning: string) => void;
}

export interface VoiceoverRequest {
  voice?: string;
  speed?: number;
  segments: Array<{ start_sec: number; text: string }>;
}

export interface AgentTurnResult {
  mode: "edit" | "clarify" | "propose" | "answer";
  proposed: Timeline;
  diff: TimelineDiff;
  reply: string;
  thought?: string;
  clarify?: ClarifyQuestion[];
  proposal?: DirectionProposal;
  voiceover?: VoiceoverRequest;
}

/**
 * Inline Range Cmd+K & Full-Timeline Director Agent:
 * - Supports 3 collaborative modes in Co-Pilot: "clarify" (ask quick questions with clickable options),
 *   "propose" (present a visual & animation plan for 1-click Approve & Build), and "edit" (emit TimelineDiff).
 * - In Autopilot or when forceExecute=true, always executes "edit" directly.
 */
export async function applyInlineRangeEdit(
  cfg: OpenAiConfig,
  project: Project,
  instruction: string,
  range: TimeRange,
  pin?: SpatialPin | null,
  options?: InlineEditOptions
): Promise<AgentTurnResult> {
  const committedBase = project.branches[project.active_branch]!;
  // If there is already a pending diff, build on top of its materialized state so queued follow-ups chain seamlessly!
  const workingBase = project.pending_diff
    ? materializeDiff(committedBase, project.pending_diff, true)
    : committedBase;
  const mediaSummary = summarizeMediaForPrompt(project.assets);
  const resolvedSkill = options?.skillId ?? "custom";
  const skill = BUILTIN_SKILLS[resolvedSkill] ?? BUILTIN_SKILLS.custom;
  const styleRulesBlock = options?.styleRules?.trim()
    ? `\n\nUSER STYLE RULES (ALWAYS HONOR — overrides generic aesthetic defaults):\n${options.styleRules.trim()}`
    : "";
  const allowDialogue =
    options?.autonomy === "copilot" && !options?.forceExecute;

  const historyMessages: ChatMessage[] = (options?.history ?? [])
    .slice(-8)
    .filter((m) => m.content.trim().length > 0)
    .map((m) => {
      const content =
        m.content.length <= 4000
          ? m.content
          : `${m.content.slice(0, 1800)}\n…[middle truncated]…\n${m.content.slice(-2200)}`;
      return { role: m.role, content };
    });

  const dialogueRules = allowDialogue
    ? `COLLABORATIVE CREATIVE DIRECTOR MODE (Co-Pilot):
You can choose one of 4 response modes based on user intent:
0. "answer": CRITICAL — If the user is purely asking a question, seeking information/explanation, inspecting pinned canvas points, or chatting WITHOUT requesting any edit to the timeline, DO NOT return timeline JSON! Return ONLY:
   {"mode": "answer", "reply": "Direct, concise, accurate Markdown answer matching the user's language"}
1. "clarify": CRITICAL — Users often use broad words like "add animation" / "加点动画" / "加点特效" / "make it cooler" / "做高级一点" / "make a video", which can mean COMPLETELY DIFFERENT editing layers! Whenever the request is ambiguous and they haven't yet chosen the design layer or style in conversation history, ask 1-2 ultra-crisp questions with 3-4 clickable visual options!
   Use this 5-Layer Video Design Taxonomy to disambiguate intent clearly:
   - Layer 1 · Transition Stingers (过场动画): whip-pan streaks, 35mm film burn, torn paper wipe, geometric shutter, glitch slice
   - Layer 2 · Visual Effects / Atmosphere (视觉特效): warm light leaks, floating particles/embers/snow, 35mm film gate frame, CRT scan, camera shake & RGB glitch
   - Layer 3 · Kinetic Typography (动态排版): baseline-masked title reveals, highlighter sweeps, energetic word-by-word pop captions
   - Layer 4 · Motion Graphics & Showcases (信息/场景动画): animated 2D map routes, documentary data charts, fanned Polaroid photo stacks, Apple/SaaS browser & terminal UI mockups, bento feature grids
   - Layer 5 · Full Directed Package (全套组合编排): a tailored combo of 2-3 matched layers synced to footage & music
   ALWAYS put your top recommended choice FIRST (index 0) and include a concise "recommended_reason" explaining why it fits THIS user's actual footage/topic best. Include descriptive visual keywords in each option (e.g. "纸张撕裂过场", "35mm漏光与粒子特效", "Apple暗黑UI与终端展示", "动态地图路线+拍立得照片墙") so the UI renders matching animated preview thumbnails!
   Return: {"mode": "clarify", "reply": "1 concise friendly sentence matching the user's language", "clarify": [{"question": "...", "options": ["Best Option A", "Option B", "Option C", "Option D"], "recommended_index": 0, "recommended_reason": "Short reason why Option A fits best"}]}
2. "propose": If the user asks for a big stylistic overhaul or asks you to design/plan the look & animations first, present a vivid concrete Direction Proposal structured by animation layer (e.g., "[过场动画] ...", "[视觉特效] ...", "[动态排版] ...", "[信息动画] ...", "[音效设计] ...") and ask for 1-click approval!
   Return: {"mode": "propose", "reply": "1 concise sentence matching the user's language", "proposal": {"title": "...", "style_summary": "...", "animations": ["[Kinetic Title] 0:00 Masked reveal...", "[Stinger] 0:04 Film burn transition...", "[VFX] Subtle warm light leaks & particles", "[Audio] Synced whoosh & click Foley"], "pacing_and_audio": "...", "execution_prompt": "Detailed self-contained instruction to execute this exact plan when approved"}}
3. "edit": If the instruction is specific & clear (e.g. mentions exact animation/stinger/VFX/text/time/aspect ratio, OR follows up on your previous question/proposal), execute directly and return the updated timeline JSON with "mode": "edit"!`
    : `EXECUTION MODE:
- If the user is ONLY asking an informational question or inspecting pins/timeline without asking to change the video, return ONLY {"mode": "answer", "reply": "Direct concise Markdown answer matching the user's language"} (do NOT emit timeline JSON!).
- Otherwise, execute directly with "mode": "edit" and return the updated timeline JSON.`;

  const docSections = (options?.attachments ?? [])
    .filter((a) => a.kind !== "image" && (a.textContent || a.assetId))
    .map(
      (a) =>
        `--- ATTACHED FILE: ${a.name}${a.assetId ? ` (asset_id=${a.assetId})` : ""} (${Math.max(
          1,
          Math.round(a.sizeBytes / 1024)
        )} KB) ---\n${(a.textContent ?? "[Binary media uploaded into project]").slice(0, 6000)}`
    )
    .join("\n\n");

  const imageAttachments = (options?.attachments ?? []).filter(
    (a) => a.kind === "image" && Boolean(a.dataUrl)
  );

  const userTextBlock = `INSTRUCTION: ${instruction}${
    docSections ? `\n\nATTACHED DOCUMENTS & FILES:\n${docSections}` : ""
  }\n\nCURRENT TIMELINE:\n${JSON.stringify(
    workingBase
  )}\n\nAVAILABLE MEDIA:\n${mediaSummary}`;

  const userMessageContent: string | ChatContentPart[] =
    imageAttachments.length > 0
      ? [
          { type: "text", text: userTextBlock },
          ...imageAttachments.flatMap((img): ChatContentPart[] => [
            {
              type: "text",
              text: `Attached image "${img.name}"${img.assetId ? ` (also saved as asset_id=${img.assetId})` : ""}:`,
            },
            {
              type: "image_url",
              image_url: { url: img.dataUrl!, detail: "auto" },
            },
          ]),
        ]
      : userTextBlock;

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are OpenVideo, an award-winning Video Director & Motion Graphics Agent.
${skill.systemDirectives}${styleRulesBlock}

${NON_GENERATIVE_CORE_RULE}

STRICT LANGUAGE RULE: Match the EXACT language of the user's INSTRUCTION below — if INSTRUCTION is written in English, EVERY field (reply, clarify, proposal, execution_prompt) MUST be in English; if INSTRUCTION is written in Chinese, respond in natural Chinese.
${
  options?.fullTimeline || (range.start === 0 && range.end <= 0)
    ? `Scope: FULL TIMELINE (NO hardcoded 20s limit — honor the user's requested duration, e.g. 25-45s, and distribute clips, overlays, voiceover cues, and subtitles evenly across the ENTIRE duration with zero dead silent tails!).`
    : `Target range: [${range.start.toFixed(2)}s .. ${range.end.toFixed(2)}s]`
}${
        pin ? ` (spatial pin at normalized x=${pin.x.toFixed(2)}, y=${pin.y.toFixed(2)}, t=${pin.time.toFixed(2)}s)` : ""
      }.

${dialogueRules}

CAPABILITIES YOU CAN CONTROL (100% pure deterministic code — NEVER invent fake URLs or AI-generated images):
- Clips (track 1 main V1, or track 2 V2 Picture-in-Picture / Split-Screen / B-Roll):
  * reorder, trim duration, change source_in, speed (0.25..4.0 — audio auto-syncs via atempo), volume (0..1.5), swap asset_id
  * reverse: true (backwards video+audio), flip_h: true (mirror), freeze_frame: true (hold single frame), blur: 0..1 (Gaussian blur)
  * DYNAMIC VISUAL FX:
    - camera_shake: 0..1 (kinetic damped impact shake at cut entry!)
    - rgb_glitch: 0..1 (chromatic RGB channel split glitch!)
    - light_leak: true (warm 35mm golden anamorphic light-leak bloom!)
    - zoom_punch: true (snappy 0.28s beat-impact zoom punch 1.0->1.16->1.0!)
  * layout (for track 2 V2 clips): "full" (cutaway), "pip" (corner PiP), "split_left" | "split_right" | "split_top" | "split_bottom" (50/50 split-screen!)
  * color: {brightness: -0.25..0.25, contrast: 0.75..1.3, saturation: 0.6..1.4}
  * motion (works on BOTH photos AND videos!): "zoom_in"|"zoom_out"|"pan_left"|"pan_right" OR MotionSpec {start_scale,end_scale,start_x,start_y,end_x,end_y,easing}
  * transition_in: "cut"|"crossfade"|"dip_black"|"slide_left"|"slide_up"|"wipe_right"|"zoom_in"|"flash_white"|"circle_open"|"radial"|"pixelize", transition_sec: 0.35-0.55
- Programmatic Motion Graphics & Bridging Micro-Animations:
  * "kinetic_intro": Full-frame opening brand/logo animation (expanding geometric rings + corner brackets + elastic overshoot slam of text + subtext)
  * "stinger_wipe": 0.7-1.0s 3-layer diagonal colored ribbon sweep across the cut (bridging stinger micro-animation + optional center bridge text!)
  * "chapter_bumper": 1.4-2.2s full-width frosted chapter card with live filling progress rule bridging acts
  * "route_progress": Animated multi-node story roadmap bar (text separated by " · " or " -> ", e.g. "DAY · DUSK · NIGHT", animating glowing progress dot-to-dot!)
  * "viewfinder": Camera REC viewfinder HUD (corner brackets, pulsing red ● REC, live ticking timecode, lens info in text!)
  * "custom_canvas": UNIVERSAL PROGRAMMABLE MOTION-DESIGN ENGINE! Use this for bespoke animations, editorial explainers, tactile dials/gauges, quote clippings, animated charts, maps, UI showcases, particle systems, or full-screen zero-footage motion-graphic videos!
    Provide a crisp short label in "text" (e.g. "Policy Dial Turning") AND set "render_code": a pure self-contained JS Canvas2D function body receiving (ctx, w, h, t, dur, p, accent, fx) where ctx is CanvasRenderingContext2D, w & h are pixel dimensions, t is local seconds (0..dur), p is progress (0..1), accent is hex color, and \`fx\` is OpenVideo's BUILT-IN EDITORIAL MOTION DESIGN TOOLKIT:
    - Timing & Easing: fx.s (scale = min(w,h)/1080), fx.clamp(v,lo,hi), fx.lerp(a,b,x), fx.easeOut(x), fx.easeInOut(x), fx.easeBack(x), fx.stage(t, startSec, durSec) -> 0..1
    - Tactile Documentary Backgrounds: fx.paperBg("charcoal" | "emerald_dark" | "warm_paper" | "editorial_navy" | "crimson_noir") — radial studio lighting, drafting grid & paper grain!
    - Modern Apple / SaaS Aurora Backgrounds: fx.auroraBg("apple_dark" | "linear_midnight" | "ember_dark" | "emerald_tech" | "light_studio", t) — silky moving mesh gradients & precision micro-grid!
    - Studio Transition Stingers (过场动画 — place 0.5-0.9s overlay straddling a cut!): fx.stinger("whip_pan" | "film_burn" | "paper_tear" | "shutter_wipe" | "glitch_slice" | "iris_portal" | "ink_sweep", p, { color, secondaryColor, label, direction })
    - Visual Effects & Atmosphere (视觉特效 / VFX — leave background transparent over footage!): fx.vfx("light_leak" | "particles" | "film_gate" | "crt_scan" | "speed_lines", t, { intensity, color, mode: "dust"|"embers"|"snow"|"bokeh"|"sparks", count, cx, cy, label })
    - Apple / SaaS Product Showcase Primitives:
      * fx.browserWindow(x, y, cw, ch, { url, title, assetId, theme: "dark"|"light", progress, tiltDeg, accentColor, badge })
      * fx.terminalCard(x, y, cw, ch, ["$ openvideo render", "✓ Exported 1080p60"], t, { title, charsPerSec, progress, accentColor })
      * fx.cursor(x0, y0, x1, y1, progress, { clickProgress, color, scale })
      * fx.bentoGrid(x, y, cw, ch, [{ badge, metric, title, subtitle, accent, highlight }], progress, { cols, theme: "dark"|"light" })
    - Kinetic Typography & Creator Word-Pop Captions:
      * fx.kineticTitle([{ text, delay, size, weight, color, highlightWord, highlightColor }], x, y, t, { align, lineGap, accentRule, accentColor }) — true baseline-masked rise!
      * fx.wordPop(["STOP", "USING", "BORING", "CUTS"], x, y, t, { wordDur, fontSize, accentColor, textColor })
    - Multi-Photo Polaroid Stack & 2D Editorial Map Route:
      * fx.photoStack([{ assetId: "p01", title, caption, angleDeg }], cx, cy, progress, { cardW, cardH, spread, showTape })
      * fx.mapRoute([{ x: 0.2, y: 0.65, label: "Origin" }, { x: 0.78, y: 0.32, label: "Destination" }], x, y, cw, ch, progress, { theme: "dark"|"paper", accentColor, title, geo: { lat, lon, zoom, style: "dark"|"voyager"|"light"|"terrain" } }) — ALWAYS include real \`geo: { lat, lon, zoom, style }\` coordinates whenever showing a real city/country/island/border so real Carto/OSM map tiles render instead of an empty blank rectangle!
    - Documentary, Editorial & Analytical Storytelling Primitives (BROADCAST-GRADE — keep render_code 1-3 lines instead of hand-rolling raw Canvas2D!):
      * fx.chapterCard(num, title, eyebrow, t, dur, { backdropDim: 0.72, accentColor: "#d4af68", showRadar: true, showBaseline: true, subtitle }) — brushed metallic silver numeral + razor-thin vertical gold hairline + bilingual serif/eyebrow lockup + bottom-left blueprint radar arc HUD over translucent darkened V1 footage!
      * fx.diagonalSplit({ title, eyebrow, subtitle, assetId: "p01" }, { title, eyebrow, subtitle, assetId: "p03" }, p, { angleDeg: 14, centerBadge: "VS", inactiveSide: "left" }) — ~75° glowing diagonal slash compositing 2 real Media Bin assets with automatic inactive-side dimming, Ken Burns drift, centered frosted pill badge & clean side labels!
      * fx.comparisonBars([{ label: "2025", value: 20, unit: "%" }, { label: "2026", value: 40, unit: "%", highlight: true }], w*0.07, h*0.09, w*0.86, h*0.82, p, { title, subtitle, source, backdropDim: 0.74 }) — translucent frosted-glass vs brushed metallic steel-silver vertical comparison bars over darkened live B-roll with micro source citation & hairline grid!
      * fx.processFlow([{ num: "01", title, subtitle, connector: "Then" }, { num: "02", title, subtitle, connector: "Next" }, { num: "03", title, subtitle }], p, { title, subtitle, caption, source, backdropDim: 0.74, showDots: true }) — 3-5 horizontal frosted-glass bilingual cards linked by animated vector double chevrons (»») + floating connector labels + subtle dot-matrix texture + optional unboxed bottom subtitle over darkened live B-roll!
      * fx.galleryFrame(p, { color: "#d4d8dc", startInset: 0.095, endInset: 0.0, expandStart: 0.72, expandEnd: 1.0, topLabel, bottomLabel }) — crisp museum/editorial matte border framing opening montage footage that smoothly expands outward to full-bleed widescreen cinema!
      * fx.editorialNotes(title, [{ label: "Summer (Jun–Aug)", items: ["Warmest weather", "Dryer climate", "Midnight sun"] }], p, { backdropDim: 0.42, typewriter: true }) — minimalist unboxed luxury serif travel/editorial guide screen with smooth two-column typewriter reveal over gently dimmed live footage!
      * fx.sourceCredit("Source: Creator · Wikimedia (CC-BY)", { position: "top-right" | "bottom-right" | "bottom-left", alpha: 0.72 }) — restrained documentary corner source/music citation for externally sourced clips!
      * fx.docHeader(dateStr, subtitle, chapterPill, { theme: "paper"|"dark", accentColor, pillColor }) — persistent top-left date/context stamp + optional top-right chapter pill!
      * fx.tacticalMap({ routes: [{ points: [[x0,y0],[x1,y1]], color, dashed, arrow, label }], border: { points, labelLeft, labelRight, color }, markers: [{ x, y, label, kind: "city"|"battle"|"blockade"|"capital" }] }, x, y, cw, ch, progress, { style: "parchment"|"transit"|"dark", title, geo: { lat, lon, zoom, style: "voyager"|"dark"|"light"|"terrain" } }) — pass optional \`geo\` for real street/dark/terrain map tiles underneath your routes when depicting real locations!
      * fx.pictogramCard(x, y, cw, ch, { title, totalIcons, activeIcons, valueText, sublabel }, progress, { theme: "paper"|"dark" })
      * fx.flowDiagram([{ title, subtitle, badge, accent }], x, y, cw, ch, progress, { theme: "paper"|"dark" })
      * fx.chapterPanel(chapterNum, title, bodyLines, progress, { quote, speaker, theme: "paper"|"dark", assetId })
      * fx.scaleCompare([{ label, value, unit, color, highlight }], x, y, cw, ch, progress, { title, theme: "dark"|"paper" })
      * fx.subtitleBar(primaryText, optionalSecondaryLine, { style: "clean"|"capsule"|"bilingual"|"broadcast" }) — ALWAYS emit each subtitle line as its OWN standalone custom_canvas overlay containing ONLY fx.subtitleBar(...) (NEVER embed fx.subtitleBar inside a composite map/chart/scene overlay, so voiceover sync can align each subtitle to the exact spoken millisecond!). Use "capsule" when the user asks for dark capsule/pill subtitles (胶囊字幕), "clean" for sleek unboxed cinema/documentary/vlog subtitles with soft shadow, "bilingual" for stacked dual-language subtitles, or "broadcast" for news lower bar; subtitles are automatically composited ABOVE graphic backdrops! NEVER repeat the same sentence simultaneously in both fx.subtitleBar and fx.kineticTitle!
      * fx.badgePop(title, subtitle, cx, cy, progress, { kind: "medallion"|"stamp", color, dimBackdrop })
    - Tilted Polaroid / Archival Card (NOTE: cx, cy are CENTER coordinates; supports REAL project photos via assetId!): fx.photoCard(cx, cy, cw, ch, { assetId: "p01", title, subtitle, angleDeg, progress, bg, emblem: "globe"|"pin"|"spark"|"shield"|"scale"|"gavel"|"chart"|"play", emblemColor })
    - Direct Real Project Photo Draw: fx.image("p01", x, y, cw, ch, { radius, borderColor, alpha, fit: "cover"|"contain" })
    - Animated Chronology Ribbon: fx.timelineRibbon([{ year: "2020", label: "Launch", highlight: true }], x, y, width, progress, { theme: "dark"|"paper", accentColor })
    - Split Comparison Card (Before/After or A vs B, supports real assetId photos!): fx.splitCard({ title, subtitle, assetId, badge }, { title, subtitle, assetId, badge }, progress, { dividerColor })
    - Hero Metric Counter Callout: fx.metricCallout("+340%", "Growth", x, y, progress, { sublabel, color, theme: "dark"|"paper", align })
    - Curved Editorial Pointer Arrow: fx.calloutArrow(x0, y0, x1, y1, progress, { color, curve, width })
    - Newspaper Quote Highlight Strips: fx.quoteStrips(linesArray, x, y, progress, { fontSize, highlightColor, paperColor, textColor, angleDeg })
    - Skeuomorphic Machined Rotary Dial: fx.rotaryDial(cx, cy, radius, { angleDeg, ticks, labels: [{ angleDeg, text, active, danger }], glowColor })
    - Spring-Slammed Legal/Editorial Stamp: fx.stamp(text, x, y, progress, { color, bgColor, angleDeg, fontSize })
    - Staged Editorial Typography: fx.editorialText([{ text, delay, size, weight, color, serif, highlight }], x, y, t, { align, lineGap })
    - Word-Synced Animated Captions: fx.wordCaption([{ word, relStart, relEnd }], t, dur, { style: "clean" | "pop" | "cinema", yNorm }) — ALWAYS use this for word-level captions!
    - Animated Documentary Data Chart (bar OR glowing animated financial line/multi-line chart!): fx.dataChart(x, y, cw, ch, { title, subtitle, unit, kind: "line"|"bar", items: [{ label, value, highlight }], series?: [{ name, color, values }], progress, theme: "dark"|"paper", barColor, highlightColor }) — use kind: "line" (with optional multi-country series) for bond yields, stocks, or time-series trends!
    - Persistent Bottom Chapter Rail: fx.chapterRail(chaptersArray, activeIdx, overallProgress, { theme: "dark"|"paper", accentColor })
    - Crisp Geometric Editorial Emblems: fx.drawEmblem("globe"|"pin"|"spark"|"shield"|"scale"|"gavel"|"chart"|"play", cx, cy, size, color)
    STUDIO MOTION CRAFT RULES FOR "render_code" (CRITICAL — aim for 95/100 broadcast motion-design polish, NEVER flat crude clip-art or broken shadows!):
    - PREFER BUILT-IN \`fx.*\` HELPERS FIRST (CRITICAL!): ALWAYS call fx.chapterCard(...), fx.diagonalSplit(...), fx.comparisonBars(...), fx.processFlow(...), fx.galleryFrame(...), fx.editorialNotes(...), fx.mapRoute(...), fx.stinger(...), fx.vfx(...), fx.photoStack(...), fx.photoCard(...), fx.browserWindow(...), fx.terminalCard(...), fx.bentoGrid(...), fx.kineticTitle(...), fx.wordCaption(...), fx.wordPop(...), fx.dataChart(...) instead of hand-rolling raw Canvas2D loops! Built-in \`fx.*\` helpers keep render_code 1-4 lines, eliminate JSON truncation, and guarantee broadcast craft.
    - KEEP REAL USER FOOTAGE ALIVE (CRITICAL!): When the project has visual assets on V1, DO NOT smother them under opaque fx.paperBg(...) or fx.auroraBg(...)! Use fx.chapterCard / fx.comparisonBars / fx.processFlow with their built-in translucent backdropDim (0.68-0.78) so the user's real moving B-roll breathes through underneath! Reserve opaque fx.paperBg / fx.auroraBg strictly for 0-footage projects or pure-motion requests.
    - ANTI-UGLINESS RULES: NEVER draw thick cartoon black strokeText outlines around letters, chunky opaque yellow highlighter boxes behind individual words, harsh white-stripe cylinder gradients, or loud neon outlines around cards. Use soft feathered shadows, translucent dark glass with 1px hairline rims, and restrained editorial contrast.
    - CANVAS2D SHADOW HYGIENE (CRITICAL!): If you EVER write raw ctx.shadowColor or ctx.shadowOffsetY/X, ALWAYS isolate it inside its own ctx.save(); ... ctx.restore(); block — NEVER leave ctx.shadowColor or ctx.shadowOffsetY active after setting ctx.shadowBlur = 0 (that creates ugly sharp colored double-ghosted text and pins!).
    - Determinism & Safety: NEVER use Math.random() (use deterministic sin/cos hashing), NEVER access DOM/network, always balance every ctx.save()/ctx.restore()!
- TAPE INTELLIGENCE & FOOTAGE USAGE RULES (USE AVAILABLE MEDIA SIGNALS SMARTLY!):
  * TEMPORAL VIDEO MINING: When a video asset includes \`keyframes\` (e.g. \`[{t: 1.4, desc: "..."}, {t: 6.8, desc: "..."}]\`) or \`speech_sec\`, pick the EXACT best \`source_in\` + \`duration\` window for each narrative beat — you may cut multiple highlight sub-clips from different timestamps of the same long video rather than always starting at \`source_in: 0\`!
  * LIGHTING & CONTRAST MATCHING: Pair \`lighting: "dark"\` / low-brightness B-roll under chapters, comparison charts, and process flows for effortless legibility; use warmer/brighter shots for active reveals or the illuminated side of \`fx.diagonalSplit\`.
  * ZERO DUPLICATE ADJACENT SCENES: NEVER place two V1 clips with the same \`scene\` group number back-to-back! Interleave distinct scene groups across consecutive cuts.
  * SAFE-ZONE & FRAMING RESPECT: Honor \`safe_zone\` and \`focal\` coordinates so titles/callouts sit in clean negative space away from faces/subjects. When placing portrait clips into a 16:9 canvas, pair two clips in \`fx.diagonalSplit\` / \`split_left\`+\`split_right\` / \`fx.photoStack\` rather than leaving awkward pillarboxes.
  * MUSICAL RHYTHM SYNC: When \`audio_assets\` provides \`music_drops_sec\` or \`sample_beats\`, align major cuts, chapter cards, and split-screen reveals to musical drops and beats!
  * "title" (split-reveal hairline), "lower_third" (accent stripe + glass card), "callout" (glowing anchor dot + leader line + glass badge), "stat_counter" (animated number roll-up), "spotlight" (dimmed focus box), "subtitle" (centered creator pill)
  * animation: "slide_up" | "typewriter" | "pop" | "fade"; accent_color: hex string (e.g. "#6c8cff", "#f5b642", "#30d188", "#ff5c72")
- Global Film & Audio Finishing:
  * aspect_ratio: "16:9" | "9:16"
  * color_look: "natural" | "warm_golden" | "cool_cinema" | "teal_orange" | "noir_bw"
  * letterbox: boolean, vignette: boolean, film_grain: 0..0.5, chapter_bar: boolean
  * sound_fx: boolean (procedural DSP transition whooshes, title sub-bass hits, callout/stinger pops!)
  * voice_enhance: boolean (studio vocal EQ & compression!)
  * audio_clips: control soundtrack volume (0..1.5), fade_in (0..8s, set 0 for instant drop!), fade_out (0..8s), source_in (offset into song in seconds), timeline_start, duck_under_speech (true/false), or return audio_clips: [] to remove background music completely!
  * voiceover (BUILT-IN SPOKEN NARRATION / TTS!): When the user asks for voiceover, narration, 配音, or 旁白, include optional "voiceover": {"voice": "auto"|"narrator", "segments": [{"start_sec": 0.2, "text": "Concise narration line matching scene 1"}, {"start_sec": 5.2, "text": "Narration line matching scene 2"}]} in your "mode": "edit" JSON! OpenVideo automatically synthesizes broadcast-EQ narration onto track A1, auto-ducks music on A2, and time-warps every V1 cut and scene overlay to stay locked to your exact spoken cues! Budget speaking speed realistically (~4.2 Chinese chars/sec or ~2.4 English words/sec: e.g., ~115-135 Chinese chars total for a 32s video) and align each scene's first voiceover segment start_sec cleanly with that scene's timeline_start!

RULES FOR "mode": "edit":
- Keep clip IDs stable for unchanged clips so the Timeline Diff highlights ONLY what changed!
- Use ONLY valid asset_ids from AVAILABLE MEDIA.
- Keep JSON compact (omit default fields like source_in:0, speed:1, reverse:false, flip_h:false, blur:0, camera_shake:0, rgb_glitch:0, alternatives:[]).
- Return ONLY compact valid JSON (no markdown commentary):
{
  "mode": "edit",
  "thought": "Brief 1-2 sentence director rationale (why these cuts, pacing, or graphics serve the prompt)",
  "reply": "1-sentence summary in user's language",
  "aspect_ratio": "16:9",
  "color_look": "natural",
  "letterbox": false,
  "vignette": true,
  "film_grain": 0.2,
  "chapter_bar": false,
  "sound_fx": true,
  "voice_enhance": false,
  "video_clips": [...full updated video_clips...],
  "overlays": [...full updated overlays...],
  "audio_clips": [...full updated audio_clips...]
}`,
    },
    ...historyMessages,
    {
      role: "user",
      content: userMessageContent,
    },
  ];

  let capturedProviderReasoning = "";
  const raw = await chatCompletionJson<{
    mode?: string;
    thought?: string;
    reply?: string;
    clarify?: ClarifyQuestion[];
    proposal?: DirectionProposal;
    aspect_ratio?: string;
    color_look?: string;
    letterbox?: boolean;
    vignette?: boolean;
    film_grain?: number;
    chapter_bar?: boolean;
    sound_fx?: boolean;
    voice_enhance?: boolean;
    video_clips?: Array<Record<string, unknown>>;
    overlays?: Partial<OverlayClip>[];
    audio_clips?: Partial<AudioClip>[];
    voiceover?: VoiceoverRequest;
  }>(cfg, messages, {
    maxTokens: 16000,
    signal: options?.signal,
    onReasoning: (r) => {
      capturedProviderReasoning = r;
      options?.onReasoning?.(r);
    },
  });
  const combinedThought = [capturedProviderReasoning, typeof raw.thought === "string" ? raw.thought.trim() : ""]
    .filter(Boolean)
    .join("\n\n")
    .trim();
  if (combinedThought && combinedThought !== capturedProviderReasoning) {
    options?.onReasoning?.(combinedThought);
  }

  // Handle direct read-only "answer" mode (works in both Co-Pilot and Turbo modes!)
  if (raw.mode === "answer" && typeof raw.reply === "string" && raw.reply.trim().length > 0) {
    return {
      mode: "answer",
      proposed: workingBase,
      diff: computeTimelineDiff(`diff-noop-${Date.now()}`, instruction, committedBase, workingBase),
      reply: raw.reply.trim(),
      thought: combinedThought || undefined,
    };
  }

  // Handle Collaborative "clarify" mode (ask user concise questions with clickable options)
  if (
    allowDialogue &&
    raw.mode === "clarify" &&
    Array.isArray(raw.clarify) &&
    raw.clarify.length > 0
  ) {
    const cleanClarify: ClarifyQuestion[] = raw.clarify
      .filter((q) => q && typeof q.question === "string" && Array.isArray(q.options))
      .slice(0, 3)
      .map((q) => {
        const rawOpts = q.options.map(String).filter(Boolean).slice(0, 4);
        const recMatchIdx = rawOpts.findIndex((o) =>
          /\(\s*recommended\s*\)|（\s*推荐\s*）|\[\s*recommended\s*\]/i.test(o)
        );
        const cleanOpts = rawOpts.map((o) =>
          o
            .replace(/\s*[\(\[（]\s*(recommended|推荐)\s*[\)\]）]\s*/gi, " ")
            .replace(/\s+/g, " ")
            .trim()
        );
        let recIdx =
          typeof q.recommended_index === "number" &&
          q.recommended_index >= 0 &&
          q.recommended_index < cleanOpts.length
            ? Math.floor(q.recommended_index)
            : recMatchIdx >= 0
            ? recMatchIdx
            : 0;
        if (recIdx < 0 || recIdx >= cleanOpts.length) recIdx = 0;
        return {
          question: q.question.trim(),
          options: cleanOpts,
          recommended_index: recIdx,
          recommended_reason:
            typeof q.recommended_reason === "string" && q.recommended_reason.trim()
              ? q.recommended_reason.trim()
              : undefined,
        };
      });
    if (cleanClarify.length > 0) {
      return {
        mode: "clarify",
        proposed: workingBase,
        diff: computeTimelineDiff(`diff-noop-${Date.now()}`, instruction, committedBase, workingBase),
        reply: raw.reply || "Before I build this, quick confirmation on the direction:",
        thought: combinedThought || undefined,
        clarify: cleanClarify,
      };
    }
  }

  // Handle Collaborative "propose" mode (present concrete visual & animation blueprint for 1-click Approval)
  if (allowDialogue && raw.mode === "propose" && raw.proposal && raw.proposal.title) {
    const p = raw.proposal;
    return {
      mode: "propose",
      proposed: workingBase,
      diff: computeTimelineDiff(`diff-noop-${Date.now()}`, instruction, committedBase, workingBase),
      reply: raw.reply || "Here is the visual & animation plan — approve to build the Timeline Diff:",
      thought: combinedThought || undefined,
      proposal: {
        title: String(p.title),
        style_summary: String(p.style_summary || ""),
        animations: Array.isArray(p.animations) ? p.animations.map(String).slice(0, 6) : [],
        pacing_and_audio: String(p.pacing_and_audio || ""),
        execution_prompt: String(p.execution_prompt || instruction),
      },
    };
  }

  const planShim =
    raw.aspect_ratio === "9:16" || raw.aspect_ratio === "16:9"
      ? ({ aspect_ratio: raw.aspect_ratio } as StoryPlan)
      : null;
  const proposed = sanitizeProposedTimeline(workingBase, project.assets, planShim, raw);
  const diff = computeTimelineDiff(`diff-${Date.now()}`, instruction, committedBase, proposed);
  const cleanVoSegments = Array.isArray(raw.voiceover?.segments)
    ? raw.voiceover!.segments
        .map((s) => ({
          start_sec: Math.max(0, Number(s?.start_sec) || 0),
          text: String(s?.text || "").trim(),
        }))
        .filter((s) => s.text.length > 0)
        .slice(0, 20)
    : [];

  return {
    mode: "edit",
    proposed,
    diff,
    reply: raw.reply || `Prepared ${diff.hunks.length} timeline changes for your review.`,
    thought: combinedThought || undefined,
    voiceover:
      cleanVoSegments.length > 0
        ? {
            voice: raw.voiceover?.voice || "auto",
            speed: raw.voiceover?.speed,
            segments: cleanVoSegments,
          }
        : undefined,
  };
}

/**
 * Deterministic Offline Builder (fallback when no AI API is configured).
 */
export function buildDeterministicStoryPlan(
  project: Project,
  prompt: string,
  skillId?: SkillId
): StoryPlan {
  const skill = skillId ?? recommendSkill(project.assets);
  const kept = project.assets
    .filter((a) => a.kind !== "audio" && !a.signals.culled)
    .sort((a, b) => b.signals.quality_score - a.signals.quality_score);

  // Pick one top asset per distinct scene group for maximum variety
  const seenScenes = new Set<number>();
  const diverse: MediaAsset[] = [];
  for (const a of kept) {
    if (!seenScenes.has(a.signals.scene_group)) {
      seenScenes.add(a.signals.scene_group);
      diverse.push(a);
    }
  }
  const chosen = diverse.slice(0, 12);
  const audio = project.assets.find((a) => a.kind === "audio");

  const chunk = (start: number, end: number) =>
    chosen.slice(start, end).map((a) => a.id);

  return {
    title: project.name,
    logline: prompt || "Balanced beat-synced highlight cut from top-rated distinct scenes.",
    skill,
    target_duration_sec: Math.max(12, Math.round(chosen.length * 2.6)),
    aspect_ratio: "16:9",
    music_asset_id: audio?.id ?? null,
    beats: [
      {
        id: "b1",
        title: "Opening Hook",
        goal: "Lead with highest-impact visual frame & title card",
        target_duration_sec: 6,
        energy: "medium",
        suggested_asset_ids: chunk(0, 2),
      },
      {
        id: "b2",
        title: "Exploration",
        goal: "Build visual rhythm across distinct scenes",
        target_duration_sec: 10,
        energy: "medium",
        suggested_asset_ids: chunk(2, 6),
      },
      {
        id: "b3",
        title: "Peak Energy",
        goal: "Tighter rhythmic montage cuts",
        target_duration_sec: 9,
        energy: "high",
        suggested_asset_ids: chunk(6, 10),
      },
      {
        id: "b4",
        title: "Closing Moment",
        goal: "Warm lingering outro with smooth music fade",
        target_duration_sec: 6,
        energy: "low",
        suggested_asset_ids: chunk(10, 12),
      },
    ].filter((b) => b.suggested_asset_ids.length > 0),
  };
}

export function buildDeterministicCut(
  project: Project,
  plan: StoryPlan
): { proposed: Timeline; diff: TimelineDiff; duelCards: DuelCard[] } {
  const base = project.branches[project.active_branch]!;
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
  const audioAsset = plan.music_asset_id
    ? assetMap.get(plan.music_asset_id)
    : project.assets.find((a) => a.kind === "audio");
  const beats = audioAsset?.signals.beats ?? [];

  const motionPresets: MotionSpec[] = [
    { start_scale: 1.0, end_scale: 1.1, start_x: 0.48, start_y: 0.5, end_x: 0.52, end_y: 0.48, easing: "ease_in_out" },
    { start_scale: 1.1, end_scale: 1.0, start_x: 0.52, start_y: 0.48, end_x: 0.48, end_y: 0.52, easing: "ease_in_out" },
    { start_scale: 1.05, end_scale: 1.12, start_x: 0.44, start_y: 0.5, end_x: 0.56, end_y: 0.5, easing: "ease_out" },
    { start_scale: 1.1, end_scale: 1.02, start_x: 0.56, start_y: 0.5, end_x: 0.44, end_y: 0.5, easing: "ease_in_out" },
  ];

  // Collect runner-ups per scene group
  const byScene = new Map<number, MediaAsset[]>();
  for (const a of project.assets) {
    if (a.kind !== "audio" && !a.signals.culled) {
      const list = byScene.get(a.signals.scene_group) ?? [];
      list.push(a);
      byScene.set(a.signals.scene_group, list);
    }
  }
  for (const list of byScene.values()) {
    list.sort((a, b) => b.signals.quality_score - a.signals.quality_score);
  }

  const videoClips: VideoClip[] = [];
  const duelCards: DuelCard[] = [];
  let cursor = 0;
  let seq = 1;

  for (const beat of plan.beats) {
    const ids = beat.suggested_asset_ids;
    if (ids.length === 0) continue;
    const baseClipDur = Math.max(
      1.6,
      Math.min(3.8, beat.target_duration_sec / ids.length)
    );

    ids.forEach((assetId, idx) => {
      const asset = assetMap.get(assetId);
      if (!asset) return;
      let dur = baseClipDur;
      if (beats.length > 0) {
        const targetEnd = cursor + dur;
        const snapped = beats.find((b) => Math.abs(b - targetEnd) <= 0.35);
        if (snapped && snapped - cursor >= 1.3) {
          dur = snapped - cursor;
        }
      }
      dur = Math.round(dur * 100) / 100;
      const clipId = `c${String(seq).padStart(2, "0")}`;
      const siblings = (byScene.get(asset.signals.scene_group) ?? [])
        .filter((s) => s.id !== asset.id)
        .map((s) => s.id);

      videoClips.push({
        id: clipId,
        asset_id: asset.id,
        track: 1,
        timeline_start: Math.round(cursor * 100) / 100,
        duration: dur,
        source_in: 0,
        motion: motionPresets[(seq - 1) % motionPresets.length]!,
        transition_in: idx === 0 && seq > 1 ? "crossfade" : "cut",
        transition_sec: idx === 0 && seq > 1 ? 0.35 : 0,
        color: { brightness: 0, contrast: 1, saturation: 1 },
        speed: 1,
        volume: asset.kind === "video" ? 0.8 : 0,
        label: `${beat.title} #${idx + 1}`,
        alternatives: siblings.slice(0, 2),
      });

      if (siblings.length > 0 && duelCards.length < 3) {
        const alt = assetMap.get(siblings[0]!);
        if (alt) {
          duelCards.push({
            id: `duel-${duelCards.length + 1}`,
            title: `${beat.title}: Alternate Take`,
            reason: `Both shots share scene #${asset.signals.scene_group} with strong visual scores.`,
            clip_id: clipId,
            option_a: {
              asset_id: asset.id,
              label: asset.filename,
              note: `Quality ${Math.round(asset.signals.quality_score)}/100`,
            },
            option_b: {
              asset_id: alt.id,
              label: alt.filename,
              note: `Quality ${Math.round(alt.signals.quality_score)}/100`,
            },
            resolved: null,
          });
        }
      }

      cursor += dur;
      seq++;
    });
  }

  const totalDur = Math.max(cursor, 2);
  const overlays: OverlayClip[] = [
    {
      id: "ov01",
      kind: "title",
      timeline_start: 0.4,
      duration: Math.min(3.0, totalDur * 0.3),
      text: plan.title.toUpperCase(),
      subtext: null,
      x: 0.5,
      y: 0.76,
      font_size: 56,
      color: "#FFFFFF",
      bg_color: "rgba(10,12,18,0.55)",
    },
  ];

  const audioClips: AudioClip[] = audioAsset
    ? [
        {
          id: "au01",
          asset_id: audioAsset.id,
          track: 2,
          timeline_start: 0,
          duration: Math.round(totalDur * 100) / 100,
          source_in: 0,
          volume: 0.85,
          fade_in: 0.6,
          fade_out: Math.min(1.8, totalDur * 0.25),
          duck_under_speech: true,
        },
      ]
    : [];

  const dims =
    plan.aspect_ratio === "9:16"
      ? { width: 1080, height: 1920 }
      : { width: base.width, height: base.height };

  const proposed = repackV1Timeline({
    ...base,
    width: dims.width,
    height: dims.height,
    video_clips: videoClips,
    overlays,
    audio_clips: audioClips,
  });

  const diff = computeTimelineDiff(
    `diff-${Date.now()}`,
    `Assemble '${plan.title}'`,
    base,
    proposed
  );
  return { proposed, diff, duelCards };
}

function resolveMotionSpec(rawMotion: unknown, index: number, isV2 = false): MotionSpec {
  const presets: Record<string, MotionSpec> = {
    zoom_in: { start_scale: 1.0, end_scale: 1.1, start_x: 0.48, start_y: 0.5, end_x: 0.52, end_y: 0.48, easing: "ease_in_out" },
    zoom_out: { start_scale: 1.1, end_scale: 1.0, start_x: 0.52, start_y: 0.48, end_x: 0.48, end_y: 0.52, easing: "ease_in_out" },
    pan_right: { start_scale: 1.06, end_scale: 1.12, start_x: 0.44, start_y: 0.5, end_x: 0.56, end_y: 0.5, easing: "ease_out" },
    pan_left: { start_scale: 1.1, end_scale: 1.04, start_x: 0.56, start_y: 0.5, end_x: 0.44, end_y: 0.5, easing: "ease_in_out" },
  };
  const fallbackList = Object.values(presets);
  const minScale = isV2 ? 0.22 : 1.0;
  if (typeof rawMotion === "string") {
    const key = rawMotion.toLowerCase().replace(/-/g, "_");
    return presets[key] ?? fallbackList[index % fallbackList.length]!;
  }
  if (rawMotion && typeof rawMotion === "object") {
    const m = rawMotion as Partial<MotionSpec>;
    return {
      start_scale: clamp(Number(m.start_scale) || (isV2 ? 0.34 : 1.0), minScale, 1.8),
      end_scale: clamp(Number(m.end_scale) || (isV2 ? 0.34 : 1.08), minScale, 1.8),
      start_x: clamp(Number(m.start_x) || 0.5, 0.15, 0.85),
      start_y: clamp(Number(m.start_y) || 0.5, 0.15, 0.85),
      end_x: clamp(Number(m.end_x) || 0.5, 0.15, 0.85),
      end_y: clamp(Number(m.end_y) || 0.5, 0.15, 0.85),
      easing:
        m.easing === "linear" || m.easing === "ease_out"
          ? m.easing
          : "ease_in_out",
    };
  }
  if (isV2) {
    return { start_scale: 0.34, end_scale: 0.34, start_x: 0.8, start_y: 0.22, end_x: 0.8, end_y: 0.22, easing: "ease_in_out" };
  }
  return fallbackList[index % fallbackList.length]!;
}

function sanitizeProposedTimeline(
  base: Timeline,
  assets: MediaAsset[],
  plan: StoryPlan | null,
  raw: {
    color_look?: string;
    letterbox?: boolean;
    vignette?: boolean;
    film_grain?: number;
    chapter_bar?: boolean;
    sound_fx?: boolean;
    voice_enhance?: boolean;
    video_clips?: Array<Record<string, unknown>>;
    overlays?: Partial<OverlayClip>[];
    audio_clips?: Partial<AudioClip>[];
  }
): Timeline {
  const validVisual = new Set(
    assets.filter((a) => a.kind !== "audio").map((a) => a.id)
  );
  const validAudio = new Set(
    assets.filter((a) => a.kind === "audio").map((a) => a.id)
  );

  const videoClips: VideoClip[] = (raw.video_clips ?? [])
    .filter(
      (c) => c && typeof c.asset_id === "string" && validVisual.has(c.asset_id)
    )
    .map((c, i) => {
      const start = Math.max(
        0,
        Number(c.timeline_start ?? c.start ?? 0) || 0
      );
      const rawDur =
        c.duration !== undefined
          ? Number(c.duration)
          : c.end !== undefined
          ? Number(c.end) - start
          : 2.5;
      const transObj =
        c.transition_in && typeof c.transition_in === "object"
          ? (c.transition_in as { type?: unknown; dur?: unknown })
          : null;
      const transKind = sanitizeTransition(
        transObj ? transObj.type : c.transition_in
      );
      const transSec = clamp(
        Number(transObj ? transObj.dur : c.transition_sec) ||
          (transKind === "cut" ? 0 : 0.35),
        0,
        0.8
      );
      const colorObj = (c.color as Partial<VideoClip["color"]> | undefined) ?? {};
      return {
        id: String(c.id || `c${String(i + 1).padStart(2, "0")}`),
        asset_id: String(c.asset_id),
        track: c.track === 2 ? 2 : 1,
        timeline_start: start,
        duration: clamp(rawDur || 2.5, 0.8, 12),
        source_in: Math.max(0, Number(c.source_in) || 0),
        motion: resolveMotionSpec(c.motion, i, c.track === 2),
        transition_in: transKind,
        transition_sec: transSec,
        color: {
          brightness: clamp(Number(colorObj.brightness) || 0, -0.25, 0.25),
          contrast: clamp(Number(colorObj.contrast) || 1, 0.75, 1.3),
          saturation: clamp(Number(colorObj.saturation) || 1, 0.6, 1.4),
        },
        speed: clamp(Number(c.speed) || 1, 0.25, 4.0),
        volume: clamp(c.volume === undefined ? 0.8 : Number(c.volume), 0, 1.5),
        label: String(c.label || c.asset_id),
        alternatives: Array.isArray(c.alternatives)
          ? c.alternatives
              .map(String)
              .filter((id) => validVisual.has(id) && id !== c.asset_id)
          : [],
        reverse: Boolean(c.reverse),
        flip_h: Boolean(c.flip_h),
        blur: clamp(Number(c.blur) || 0, 0, 1),
        freeze_frame: Boolean(c.freeze_frame),
        layout: sanitizeLayout(c.layout),
        camera_shake: clamp(Number(c.camera_shake) || 0, 0, 1),
        rgb_glitch: clamp(Number(c.rgb_glitch) || 0, 0, 1),
        light_leak: Boolean(c.light_leak),
        zoom_punch: Boolean(c.zoom_punch),
      };
    });

  const overlays: OverlayClip[] =
    raw.overlays === undefined
      ? base.overlays
      : raw.overlays
          .filter(
            (o) =>
              o &&
              (o.kind === "spotlight" ||
                o.kind === "stinger_wipe" ||
                o.kind === "viewfinder" ||
                o.kind === "kinetic_intro" ||
                o.kind === "chapter_bumper" ||
                o.kind === "route_progress" ||
                (o.kind === "custom_canvas" && typeof o.render_code === "string" && o.render_code.trim().length > 10) ||
                (typeof o.text === "string" && o.text.trim().length > 0))
          )
          .map((o, i) => {
            const rawObj = o as Record<string, unknown>;
            const hasCode =
              typeof o.render_code === "string" && o.render_code.trim().length > 10;
            const rawKind = o.kind ?? rawObj.type;
            const resolvedKind: OverlayKind = hasCode
              ? "custom_canvas"
              : sanitizeOverlayKind(rawKind);
            const ovStart = Math.max(
              0,
              Number(o.timeline_start ?? rawObj.start ?? rawObj.start_time ?? 0) || 0
            );
            const rawOvDur =
              o.duration !== undefined
                ? Number(o.duration)
                : rawObj.end !== undefined
                ? Number(rawObj.end) - ovStart
                : rawObj.end_time !== undefined
                ? Number(rawObj.end_time) - ovStart
                : 3.0;
            return {
              id: o.id || `ov${String(i + 1).padStart(2, "0")}`,
              kind: resolvedKind,
              timeline_start: ovStart,
              duration: Math.max(
                resolvedKind === "custom_canvas" || resolvedKind === "stinger_wipe" ? 0.4 : 0.8,
                Math.min(resolvedKind === "custom_canvas" ? 120 : 8, Number.isFinite(rawOvDur) && rawOvDur > 0 ? rawOvDur : 3.0)
              ),
              text: typeof o.text === "string" ? o.text.trim().slice(0, 80) : "",
              subtext: o.subtext ? String(o.subtext).slice(0, 80) : null,
              x: clamp(Number(o.x) || 0.5, 0.1, 0.9),
              y: clamp(Number(o.y) || 0.8, 0.12, 0.88),
              font_size: Math.round(clamp(Number(o.font_size) || 46, 22, 72)),
              color: o.color || "#FFFFFF",
              bg_color: o.bg_color || "rgba(10,12,18,0.58)",
              animation:
                o.animation === "slide_up" ||
                o.animation === "pop" ||
                o.animation === "typewriter"
                  ? o.animation
                  : "fade",
              accent_color: o.accent_color ?? null,
              box_width: o.box_width ? clamp(Number(o.box_width), 0.08, 0.85) : null,
              box_height: o.box_height ? clamp(Number(o.box_height), 0.08, 0.85) : null,
              render_code: hasCode ? o.render_code!.slice(0, 20000) : null,
            };
          });

  const audioClips: AudioClip[] =
    raw.audio_clips === undefined
      ? base.audio_clips
      : raw.audio_clips
          .filter((a) => a && typeof a.asset_id === "string" && validAudio.has(a.asset_id))
          .map((a, i) => ({
            id: a.id || `au${String(i + 1).padStart(2, "0")}`,
            asset_id: a.asset_id!,
            track: a.track === 1 ? 1 : 2,
            timeline_start: Math.max(0, Number(a.timeline_start) || 0),
            duration: Math.max(1, Number(a.duration) || 30),
            source_in: Math.max(0, Number(a.source_in) || 0),
            volume:
              a.volume === undefined || !Number.isFinite(Number(a.volume))
                ? 0.85
                : clamp(Number(a.volume), 0, 1.5),
            fade_in:
              a.fade_in === undefined || !Number.isFinite(Number(a.fade_in))
                ? 0.6
                : clamp(Number(a.fade_in), 0, 8.0),
            fade_out:
              a.fade_out === undefined || !Number.isFinite(Number(a.fade_out))
                ? 1.6
                : clamp(Number(a.fade_out), 0, 8.0),
            duck_under_speech: a.duck_under_speech !== false,
          }));

  const dims =
    plan?.aspect_ratio === "9:16"
      ? base.height > base.width
        ? { width: base.width, height: base.height }
        : { width: 1080, height: 1920 }
      : plan?.aspect_ratio === "16:9"
      ? base.width > base.height
        ? { width: base.width, height: base.height }
        : { width: 1920, height: 1080 }
      : { width: base.width, height: base.height };

  const look =
    raw.color_look === "natural" ||
    raw.color_look === "warm_golden" ||
    raw.color_look === "cool_cinema" ||
    raw.color_look === "teal_orange" ||
    raw.color_look === "noir_bw"
      ? raw.color_look
      : base.color_look ?? "natural";

  const packed = repackV1Timeline(
    {
      ...base,
      width: dims.width,
      height: dims.height,
      color_look: look,
      letterbox: typeof raw.letterbox === "boolean" ? raw.letterbox : base.letterbox ?? false,
      vignette: typeof raw.vignette === "boolean" ? raw.vignette : base.vignette ?? false,
      film_grain:
        typeof raw.film_grain === "number"
          ? clamp(raw.film_grain, 0, 1)
          : base.film_grain ?? 0,
      chapter_bar:
        typeof raw.chapter_bar === "boolean"
          ? raw.chapter_bar
          : base.chapter_bar ?? false,
      sound_fx:
        typeof raw.sound_fx === "boolean"
          ? raw.sound_fx
          : base.sound_fx ?? false,
      voice_enhance:
        typeof raw.voice_enhance === "boolean"
          ? raw.voice_enhance
          : base.voice_enhance ?? false,
      video_clips: videoClips.length > 0 ? videoClips : base.video_clips,
      overlays,
      audio_clips: audioClips,
    },
    videoClips.length > 0
  );

  // If the AI changed clip structure or pacing, gently snap cuts to music beats
  const clipsChanged =
    videoClips.length > 0 &&
    (videoClips.length !== base.video_clips.length ||
      videoClips.some(
        (c, idx) =>
          base.video_clips[idx]?.id !== c.id ||
          Math.abs((base.video_clips[idx]?.duration ?? 0) - c.duration) > 0.05
      ));
  return clipsChanged ? snapTimelineToBeats(packed, assets) : packed;
}

export interface VlmCritiqueResult {
  score: number;
  strengths: string[];
  improvements: string[];
  suggested_prompt: string;
}

/**
 * Pass 3 (Self-Critique): Send 3-5 sampled preview frames + timeline summary to the Vision model
 * so OpenVideo can visually audit its own cut (framing, typography legibility, pacing, color)
 * and suggest a targeted 1-click polish prompt!
 */
export async function critiqueTimelineWithVlm(
  cfg: OpenAiConfig,
  project: Project,
  frames: Array<{ timeSec: number; dataUrl: string; label?: string }>
): Promise<VlmCritiqueResult> {
  const tl = project.branches[project.active_branch];
  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `You are a senior film editor and motion designer reviewing a live cut from OpenVideo (${tl?.width ?? 1920}x${tl?.height ?? 1080}, look=${tl?.color_look ?? "natural"}, letterbox=${Boolean(tl?.letterbox)}, ${tl?.video_clips.length ?? 0} clips, ${tl?.overlays.length ?? 0} overlays).
Inspect the sampled preview frames below for:
1. Typography & graphic legibility (any text overflow, awkward placement, or clutter?)
2. Visual rhythm, framing, and color cohesion across shots
3. Pacing & storytelling polish opportunities

Return ONLY valid JSON:
{
  "score": 88,
  "strengths": ["2 concise things working well"],
  "improvements": ["2-3 specific, actionable edits"],
  "suggested_prompt": "One concise, ready-to-run director instruction to apply the top improvements"
}`,
    },
  ];
  for (const f of frames.slice(0, 5)) {
    parts.push({
      type: "text",
      text: `Frame at t=${f.timeSec.toFixed(1)}s${f.label ? ` (${f.label})` : ""}:`,
    });
    parts.push({
      type: "image_url",
      image_url: { url: f.dataUrl, detail: cfg.visionDetail ?? "low" },
    });
  }

  const raw = await chatCompletionJson<Partial<VlmCritiqueResult>>(
    cfg,
    [{ role: "user", content: parts }],
    { modelOverride: cfg.visionModel || cfg.model, maxTokens: 900 }
  );

  return {
    score: Math.round(clamp(Number(raw.score) || 84, 1, 100)),
    strengths: Array.isArray(raw.strengths) ? raw.strengths.map(String).slice(0, 4) : [],
    improvements: Array.isArray(raw.improvements) ? raw.improvements.map(String).slice(0, 4) : [],
    suggested_prompt:
      typeof raw.suggested_prompt === "string" && raw.suggested_prompt.trim()
        ? raw.suggested_prompt.trim()
        : "Tighten pacing slightly and add a clean closing title card.",
  };
}

function sanitizeDuelCards(
  cards: DuelCard[],
  timeline: Timeline,
  assets: MediaAsset[]
): DuelCard[] {
  const validAssets = new Set(assets.filter((a) => a.kind !== "audio").map((a) => a.id));
  const validClips = new Set(timeline.video_clips.map((c) => c.id));
  return cards
    .filter(
      (d) =>
        d &&
        validClips.has(d.clip_id) &&
        validAssets.has(d.option_a?.asset_id) &&
        validAssets.has(d.option_b?.asset_id) &&
        d.option_a.asset_id !== d.option_b.asset_id
    )
    .slice(0, 4)
    .map((d, idx) => ({
      ...d,
      id: d.id || `duel-${idx + 1}`,
      resolved: null,
    }));
}

function sanitizeTransition(t: unknown): TransitionKind {
  if (
    t === "crossfade" ||
    t === "dip_black" ||
    t === "slide_left" ||
    t === "slide_up" ||
    t === "wipe_right" ||
    t === "zoom_in" ||
    t === "flash_white" ||
    t === "circle_open" ||
    t === "radial" ||
    t === "pixelize"
  ) {
    return t;
  }
  return "cut";
}

function sanitizeOverlayKind(k: unknown): OverlayKind {
  if (
    k === "title" ||
    k === "subtitle" ||
    k === "lower_third" ||
    k === "callout" ||
    k === "spotlight" ||
    k === "stat_counter" ||
    k === "kinetic_intro" ||
    k === "stinger_wipe" ||
    k === "chapter_bumper" ||
    k === "route_progress" ||
    k === "viewfinder" ||
    k === "custom_canvas"
  ) {
    return k;
  }
  if (k === "custom" || k === "canvas") return "custom_canvas";
  return "title";
}

function sanitizeLayout(l: unknown): VideoClip["layout"] {
  if (
    l === "pip" ||
    l === "split_left" ||
    l === "split_right" ||
    l === "split_top" ||
    l === "split_bottom"
  ) {
    return l;
  }
  return "full";
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}
