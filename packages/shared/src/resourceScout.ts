import {
  chatCompletionJson,
  isVisionUnsupportedError,
  type ChatContentPart,
  type ChatMessage,
} from "./openaiClient";
import type {
  AutonomyMode,
  MediaAsset,
  OpenAiConfig,
  Project,
  ResourceCandidate,
  SourcedResourceSummary,
} from "./types";

export type ResourceScoutTaskKind =
  | "audio_bgm"
  | "audio_sfx"
  | "video"
  | "photo"
  | "url_video"
  | "url_audio"
  | "url_reference";

export type ResourceSearchMode = "stock_broll" | "named_subject";

export interface ResourceScoutTask {
  kind: ResourceScoutTaskKind;
  query: string;
  role: string;
  targetSlot: "soundtrack" | "sfx" | "v1_broll" | "v2_cutaway" | "photo_insert" | "reference_only";
  orientation?: "landscape" | "portrait";
  searchMode?: ResourceSearchMode;
  url?: string;
  startSec?: number;
  endSec?: number;
}

export interface ResourceScoutPlan {
  shouldScout: boolean;
  rationale: string;
  tasks: ResourceScoutTask[];
}

const URL_REGEX = /https?:\/\/[^\s"'<>]+/gi;

/**
 * Ultra-fast (<1ms) pre-check so normal editing prompts incur ZERO extra LLM calls.
 * Triggers when the prompt mentions a URL or asks to find/search/download/swap online BGM,
 * SFX, stock video footage, B-roll, or archival photos.
 */
export function needsResourceScout(prompt: string): boolean {
  const p = prompt.trim();
  if (!p) return false;
  if (URL_REGEX.test(p)) {
    URL_REGEX.lastIndex = 0;
    return true;
  }
  const hasFindVerb =
    /\b(find|search|source|scout|fetch|download|grab|pull|get|add|swap|change|replace)\b|找|搜|下载|抓取|提取|导入|换一首|换个|找点|找些|找一段|找几段|配一首|加一首|来一首|来一段|网上/i.test(
      p
    );
  const hasResourceNoun =
    /\b(bgm|music|soundtrack|song|track|beat|audio|sfx|sound effect|b-?roll|stock|footage|clip|video tape|tape|archival|photo|picture|image|background music)\b|背景音乐|配乐|纯音乐|音乐|歌曲|音效|素材|空镜|实景|视频素材|画面素材|图片素材|配图|历史图|网图|原片/i.test(
      p
    );
  if (hasFindVerb && hasResourceNoun) return true;
  // Direct explicit Chinese/English requests like "换个轻快BGM" or "找点夜景素材"
  if (/换.*(?:bgm|音乐|配乐|音效)|(?:bgm|配乐|素材|空镜|音效).*(?:找|搜|下载|在线|网上)/i.test(p)) {
    return true;
  }
  return false;
}

/**
 * Decide whether Resource Scout should pause with a visual Candidate Picker Card
 * before downloading/editing (Plan/Co-Pilot mode OR user explicitly asks to browse options)
 * vs. auto-importing #1 with visual instant-swap alternates (Turbo mode).
 */
export function wantsResourcePicker(prompt: string, autonomy: AutonomyMode): boolean {
  if (autonomy === "copilot") return true;
  return /\b(options|choices|candidates|let me pick|let me choose|browse|show me (?:a few|some))\b|备选|几个选择|几个选项|让我选|挑一下|选一下|看看有哪些|推荐几个|推荐几首|找几首|找几个|找几段/i.test(
    prompt
  );
}

/**
 * Parse timestamps like "0:15-0:28", "1:05到1:20", or "12s-25s" from user instructions.
 */
export function parseTimeRangeHint(text: string): { startSec?: number; endSec?: number } {
  const toSec = (token: string): number | null => {
    const clean = token.trim().replace(/[s秒]$/i, "");
    if (/^\d+(?:\.\d+)?$/.test(clean)) return Number(clean);
    const parts = clean.split(":").map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return null;
    if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
    if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
    return null;
  };

  const re =
    /(\d+:\d{1,2}(?::\d{1,2})?|\d+(?:\.\d+)?\s*(?:s|sec|秒))\s*(?:[-–—~到至]|to)\s*(\d+:\d{1,2}(?::\d{1,2})?|\d+(?:\.\d+)?\s*(?:s|sec|秒))/i;
  const m = text.match(re);
  if (!m) return {};
  const s = toSec(m[1]!);
  const e = toSec(m[2]!);
  if (s !== null && e !== null && e > s) {
    return { startSec: s, endSec: e };
  }
  return {};
}

/**
 * Resource Scout Agent — Pass 1 (Intent & Search Query Planner):
 * Converts a natural-language user brief (Chinese or English) into 1-3 concrete,
 * English-optimized online media search or URL clip-import tasks.
 */
export async function planResourceScoutTasks(
  cfg: OpenAiConfig,
  prompt: string,
  project: Project,
  signal?: AbortSignal
): Promise<ResourceScoutPlan> {
  if (!needsResourceScout(prompt)) {
    return { shouldScout: false, rationale: "", tasks: [] };
  }

  const tl = project.branches[project.active_branch];
  const defaultOrient: "landscape" | "portrait" =
    tl && tl.height > tl.width ? "portrait" : "landscape";
  const existingSummary = project.assets
    .filter((a) => !a.signals.culled)
    .slice(0, 16)
    .map((a) => `${a.id}:${a.kind}(${a.filename})`)
    .join(", ");

  const urlsInPrompt = prompt.match(URL_REGEX) ?? [];
  const timeHint = parseTimeRangeHint(prompt);

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are OpenVideo's Resource Scout Agent (素材搜寻专员).
Your ONLY job is to decide whether the user wants to search/import EXTERNAL online media (online video clips, photos, BGM, SFX, or download a clip/audio from a pasted URL) BEFORE the Video Director edits the timeline.

RULES:
1. If the user only asks to edit existing Media Bin assets or add code animations/text/effects without asking for new external music/footage/photos/URL clips, return {"shouldScout": false, "rationale": "...", "tasks": []}.
2. For pasted URLs (YouTube, Bilibili, Vimeo, direct media):
   - If the user asks to ONLY inspect/mimic its STYLE ("参考这个视频风格/节奏/排版", "recreate style of this link"), use kind: "url_reference" (do NOT download the clip).
   - If the user asks to use its MUSIC / AUDIO / BGM ("用这个链接的音乐/BGM/音频", "extract audio from this URL"), use kind: "url_audio".
   - If the user asks to import / cut / use FOOTAGE / CLIP from the URL ("把这个链接的 0:10-0:25 剪进来", "import clip from this YouTube video", "下载这段视频当素材"), use kind: "url_video" and extract startSec/endSec if mentioned!
3. For online searches (no URL):
   - Preserve exact named entities, proper nouns, titles, places, games, films, or products VERBATIM in "query" — NEVER substitute a specific named subject with an unrelated generic stock concept!
   - Set "searchMode":
     * "named_subject": for any specific named IP, video game, film, show, anime, software/product, specific landmark, historical event, or public figure (query should target authentic footage, e.g. "<Name> <Scene> trailer cutscene" or "<Name> showcase no commentary").
     * "stock_broll": only for generic scenic, atmospheric, or lifestyle B-roll / mood music / SFX.
   - Write crisp, specific English search queries (3-7 words) in "query" even if the user wrote in Chinese, keeping proper names accurate.
   - Choose exact kind:
     * "audio_bgm": background music / soundtrack (e.g. "warm acoustic instrumental", "<Title> soundtrack instrumental")
     * "audio_sfx": sound effects / ambience (e.g. "rain on window ambience", "mechanical keyboard typing")
     * "video": video footage (named subject footage OR generic scenic B-roll)
     * "photo": archival/editorial/subject photo
   - Emit up to 5 focused tasks covering EACH distinct subject/media need mentioned by the user. Avoid duplicating the same subject.
4. Return ONLY valid JSON:
{
  "shouldScout": true,
  "rationale": "1 short sentence explaining what external media to scout",
  "tasks": [
    {
      "kind": "audio_bgm" | "audio_sfx" | "video" | "photo" | "url_video" | "url_audio" | "url_reference",
      "query": "crisp search terms preserving named subjects verbatim",
      "role": "Short human label in user's language (include exact subject name)",
      "targetSlot": "soundtrack" | "sfx" | "v1_broll" | "v2_cutaway" | "photo_insert" | "reference_only",
      "orientation": "${defaultOrient}",
      "searchMode": "named_subject" | "stock_broll",
      "url": "optional exact URL from prompt",
      "startSec": 10,
      "endSec": 24
    }
  ]
}`,
    },
    {
      role: "user",
      content: `USER REQUEST: ${prompt}
TIMELINE ORIENTATION: ${defaultOrient}
EXISTING MEDIA BIN: ${existingSummary || "(empty)"}${
        urlsInPrompt.length > 0 ? `\nURLS DETECTED: ${urlsInPrompt.join(", ")}` : ""
      }${
        timeHint.startSec !== undefined
          ? `\nTIME RANGE HINT: ${timeHint.startSec}s..${timeHint.endSec}s`
          : ""
      }`,
    },
  ];

  const validKinds = new Set<ResourceScoutTaskKind>([
    "audio_bgm",
    "audio_sfx",
    "video",
    "photo",
    "url_video",
    "url_audio",
    "url_reference",
  ]);
  const validSlots = new Set<ResourceScoutTask["targetSlot"]>([
    "soundtrack",
    "sfx",
    "v1_broll",
    "v2_cutaway",
    "photo_insert",
    "reference_only",
  ]);

  try {
    const raw = await chatCompletionJson<{
      shouldScout?: boolean;
      rationale?: string;
      tasks?: Array<Partial<ResourceScoutTask>>;
    }>(cfg, messages, { maxTokens: 900, signal });

    if (!raw.shouldScout || !Array.isArray(raw.tasks) || raw.tasks.length === 0) {
      return {
        shouldScout: false,
        rationale: String(raw.rationale || ""),
        tasks: [],
      };
    }

    const tasks: ResourceScoutTask[] = raw.tasks
      .filter((t) => t && validKinds.has(t.kind as ResourceScoutTaskKind))
      .slice(0, 5)
      .map((t) => {
        const kind = t.kind as ResourceScoutTaskKind;
        const rawUrl =
          typeof t.url === "string" && /^https?:\/\//i.test(t.url)
            ? t.url.trim()
            : kind.startsWith("url_") && urlsInPrompt[0]
            ? urlsInPrompt[0]
            : undefined;
        const hasStartSec =
          t.startSec !== null && t.startSec !== undefined && (t.startSec as unknown) !== "";
        const startSec =
          hasStartSec && Number.isFinite(Number(t.startSec))
            ? Math.max(0, Number(t.startSec))
            : kind.startsWith("url_")
            ? timeHint.startSec
            : undefined;
        const hasEndSec =
          t.endSec !== null && t.endSec !== undefined && (t.endSec as unknown) !== "";
        const endSec =
          hasEndSec && Number.isFinite(Number(t.endSec))
            ? Math.max(0, Number(t.endSec))
            : kind.startsWith("url_")
            ? timeHint.endSec
            : undefined;
        const fallbackSlot: ResourceScoutTask["targetSlot"] =
          kind === "audio_bgm" || kind === "url_audio"
            ? "soundtrack"
            : kind === "audio_sfx"
            ? "sfx"
            : kind === "photo"
            ? "photo_insert"
            : kind === "url_reference"
            ? "reference_only"
            : "v1_broll";
        return {
          kind,
          query: String(t.query || "").trim() || prompt.slice(0, 60),
          role: String(t.role || t.query || kind).trim().slice(0, 60),
          targetSlot: validSlots.has(t.targetSlot as ResourceScoutTask["targetSlot"])
            ? (t.targetSlot as ResourceScoutTask["targetSlot"])
            : fallbackSlot,
          orientation:
            t.orientation === "portrait" || t.orientation === "landscape"
              ? t.orientation
              : defaultOrient,
          searchMode:
            t.searchMode === "named_subject" || t.searchMode === "stock_broll"
              ? t.searchMode
              : undefined,
          url: rawUrl,
          startSec:
            startSec !== undefined && endSec !== undefined && endSec > startSec
              ? startSec
              : undefined,
          endSec:
            startSec !== undefined && endSec !== undefined && endSec > startSec
              ? endSec
              : undefined,
        };
      });

    return {
      shouldScout: tasks.length > 0,
      rationale: String(raw.rationale || ""),
      tasks,
    };
  } catch {
    return { shouldScout: false, rationale: "", tasks: [] };
  }
}

export interface ResourceSelectionResult {
  best: ResourceCandidate | null;
  alternates: ResourceCandidate[];
  reason: string;
  /** True when the ranker determined NONE of the candidates genuinely match the requested subject. */
  rejectedAll?: boolean;
  /** Suggested refined query preserving exact entity names when rejectedAll is true. */
  retryQuery?: string;
}

const GENERIC_QUERY_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "about",
  "into",
  "video",
  "clip",
  "clips",
  "footage",
  "broll",
  "roll",
  "stock",
  "cinematic",
  "aerial",
  "drone",
  "scenic",
  "landscape",
  "portrait",
  "photo",
  "image",
  "picture",
  "music",
  "song",
  "track",
  "audio",
  "sound",
  "effect",
  "4k",
  "hd",
  "uhd",
  "1080p",
  "60fps",
  "official",
  "trailer",
  "cutscene",
  "gameplay",
  "showcase",
  "walkthrough",
  "no",
  "commentary",
  "scene",
  "scenes",
  "real",
  "free",
  "royalty",
]);

function extractEntityTokens(text: string): string[] {
  return Array.from(
    new Set(
      String(text || "")
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fff]+/)
        .filter((tok) => {
          if (!tok || GENERIC_QUERY_STOPWORDS.has(tok)) return false;
          const hasCjk = /[\u4e00-\u9fff]/.test(tok);
          return hasCjk ? tok.length >= 2 : tok.length >= 3;
        })
    )
  );
}

/**
 * Resource Scout Agent — Pass 2 (Candidate Ranker & Subject-Relevance Gate):
 * Ranks real search results by exact subject match, license safety, resolution/orientation, and sane duration.
 * Can explicitly reject an off-topic batch (`best: null, rejectedAll: true, retryQuery`) instead of forcing junk!
 */
export async function selectBestResourceCandidate(
  cfg: OpenAiConfig,
  task: ResourceScoutTask,
  candidates: ResourceCandidate[],
  signal?: AbortSignal,
  userContext?: string,
  thumbnailDataUrls?: Record<string, string>
): Promise<ResourceSelectionResult | null> {
  if (candidates.length === 0) return null;

  const queryEntityTokens = extractEntityTokens(task.query);

  // Deterministic fallback scorer: prioritizes entity-token overlap + production craft signals
  const scoreFallback = (c: ResourceCandidate): number => {
    let sc = 40;
    const hay = `${c.title || ""} ${c.creator || ""} ${(c.tags ?? []).join(" ")}`.toLowerCase();
    let matchedTokens = 0;
    for (const tok of queryEntityTokens) {
      if (hay.includes(tok)) {
        sc += 28;
        matchedTokens++;
      }
    }
    if (task.searchMode === "named_subject" && queryEntityTokens.length > 0 && matchedTokens === 0) {
      sc -= 60;
    }
    if (task.searchMode !== "named_subject" || matchedTokens > 0) {
      if (c.viewCount && c.viewCount >= 10_000) {
        sc += Math.min(26, Math.log10(c.viewCount) * 3.8);
      }
      if (c.channelVerified) sc += 14;
    }
    if (task.searchMode !== "named_subject") {
      if (/pexels|pixabay|nasa/i.test(c.source)) sc += 12;
      else if (/openverse|wikimedia|wikipedia/i.test(c.source)) sc += 8;
    } else if (/youtube|wikipedia|wikimedia|nasa/i.test(c.source)) {
      sc += 10;
    }
    if (c.kind === "photo" && c.width && c.height) {
      const isLand = c.width >= c.height;
      if ((task.orientation === "landscape") === isLand) sc += 14;
      if (c.width >= 1200) sc += 8;
    }
    if (c.kind === "audio" && c.durationSec) {
      if (task.kind === "audio_bgm" && c.durationSec >= 25 && c.durationSec <= 300) sc += 14;
      if (task.kind === "audio_sfx" && c.durationSec >= 1 && c.durationSec <= 15) sc += 14;
    }
    if (c.kind === "video" && c.durationSec) {
      if (c.durationSec >= 10 && c.durationSec <= 420) sc += 12;
    }
    return sc;
  };

  try {
    const shortlist = candidates.slice(0, 6);
    const compact = shortlist.map((c, idx) => ({
      index: idx,
      title: c.title,
      source: c.source,
      creator: c.creator || undefined,
      verified: c.channelVerified || undefined,
      views: c.viewCount ?? undefined,
      dur: c.durationSec ?? undefined,
      res: c.width && c.height ? `${c.width}x${c.height}` : undefined,
      tags: c.tags?.slice(0, 4),
    }));

    const attachedThumbs = shortlist
      .map((c, idx) => ({
        idx,
        title: c.title,
        dataUrl: c.thumbnailUrl && thumbnailDataUrls ? thumbnailDataUrls[c.thumbnailUrl] : undefined,
      }))
      .filter((t) => Boolean(t.dataUrl));

    const userText = `${userContext ? `USER BRIEF: ${userContext.slice(0, 260)}\n` : ""}ROLE: ${task.role}\nQUERY: ${task.query}\nSEARCH MODE: ${task.searchMode || "auto"}\nKIND: ${task.kind}\nORIENTATION: ${task.orientation || "landscape"}\nCANDIDATES:\n${JSON.stringify(compact)}`;

    const userContent: string | ChatContentPart[] =
      attachedThumbs.length > 0
        ? [
            { type: "text", text: userText },
            ...attachedThumbs.flatMap((t): ChatContentPart[] => [
              { type: "text", text: `Thumbnail for candidate index ${t.idx} ("${t.title.slice(0, 50)}"):` },
              {
                type: "image_url",
                image_url: { url: t.dataUrl!, detail: cfg.visionDetail ?? "low" },
              },
            ]),
          ]
        : userText;

    const systemPrompt = `You are OpenVideo's High-Craft Resource Scout Ranker. Pick the SINGLE highest-quality, best-matching candidate index for the user's actual subject and editing role — OR REJECT the entire batch if none genuinely match!
RULES:
- Visual & audio craft + exact subject match are #1 priority: ALWAYS prefer the highest production value (official trailers, studio showcases, crisp 4K cinematography, verified/high-view creators, clean composition) over low-craft amateur recordings or generic "royalty-free" stock filler.
- Do NOT reject high-quality YouTube/official footage merely over copyright/license labels unless the user explicitly requested commercial royalty-free only.
- When candidate thumbnails are attached, INSPECT THEM VISUALLY: penalize giant clickbait text, ugly arrows/borders, heavy UI/HUD clutter, blurry captures, or off-topic visuals; pick the cleanest, most cinematic frame.
- If the user asks for a specific named subject (a game, film, anime, show, product, landmark, person, or event), NEVER pick unrelated real-world stock footage from a different place/topic!
- When NONE of the candidates genuinely match the requested subject (all off-topic, wrong place/franchise, clickbait/reaction/podcast spam, or too low-craft), return:
  {"bestIndex": -1, "retryQuery": "3-6 word refined query keeping the exact subject name", "reason": "Short reason why none matched"}
Return ONLY valid JSON: {"bestIndex": 0, "reason": "Short 8-word reason"}`;

    type RankerResponse = {
      bestIndex?: number;
      retryQuery?: string;
      reason?: string;
    };

    const runRanker = (content: string | ChatContentPart[], modelOverride?: string) =>
      chatCompletionJson<RankerResponse>(
        cfg,
        [
          { role: "system", content: systemPrompt },
          { role: "user", content },
        ],
        {
          modelOverride,
          maxTokens: 280,
          signal,
        }
      );

    let raw: RankerResponse;
    try {
      raw = await runRanker(
        userContent,
        attachedThumbs.length > 0 ? cfg.visionModel || cfg.model : undefined
      );
    } catch (err) {
      if (attachedThumbs.length > 0 && isVisionUnsupportedError(err)) {
        raw = await runRanker(userText, cfg.model);
      } else {
        throw err;
      }
    }
    if (typeof raw.bestIndex === "number" && raw.bestIndex < 0) {
      return {
        best: null,
        alternates: [],
        rejectedAll: true,
        retryQuery: typeof raw.retryQuery === "string" && raw.retryQuery.trim()
          ? raw.retryQuery.trim().slice(0, 90)
          : undefined,
        reason: String(raw.reason || "No candidates matched the requested subject.").slice(0, 140),
      };
    }
    const idx =
      typeof raw.bestIndex === "number" &&
      raw.bestIndex >= 0 &&
      raw.bestIndex < candidates.length
        ? Math.floor(raw.bestIndex)
        : 0;
    const best = candidates[idx]!;
    const alternates = candidates.filter((_, i) => i !== idx).slice(0, 3);
    return {
      best,
      alternates,
      reason: String(raw.reason || "Best match for subject & format.").slice(0, 120),
    };
  } catch {
    const sorted = [...candidates].sort((a, b) => scoreFallback(b) - scoreFallback(a));
    if (
      task.searchMode === "named_subject" &&
      queryEntityTokens.length > 0 &&
      scoreFallback(sorted[0]!) < 20
    ) {
      return {
        best: null,
        alternates: [],
        rejectedAll: true,
        reason: "No search candidates matched the requested subject tokens.",
      };
    }
    return {
      best: sorted[0]!,
      alternates: sorted.slice(1, 4),
      reason: "Highest relevance & format match.",
    };
  }
}

export interface SourcedQualityCheck {
  passed: boolean;
  hasWatermark: boolean;
  hasHeavyBars: boolean;
  hasSubtleBars?: boolean;
  hasClutter?: boolean;
  matchesBrief: boolean;
  qualityScore: number;
  visualCaption?: string;
  lighting?: "dark" | "balanced" | "bright";
  /** Set when measured technical properties (resolution, blur) fail regardless of VLM judgement. */
  technicalIssue?: string;
  reason: string;
}

/** Tag marking assets whose signals are neutral placeholders rather than real measurements. */
export const ESTIMATED_SIGNALS_TAG = "signals_estimated";
/** Minimum short-side resolution (px) for sourced footage/photos to hold up on a 1080p canvas. */
export const SOURCED_MIN_SHORT_SIDE = 720;
/**
 * Rust center-weighted Laplacian sharpness (0..100) thresholds, calibrated on real sourced 1080p clips
 * and box-blurred derivatives: crisp scenic footage 100, crisp game cinematics with shallow DoF ~58,
 * boxblur r=3 ~73, r=5 ~41, r=8 (unusably soft) ~23.
 * - Below SOURCED_BLURRY_SHARPNESS: hard reject (well under any real usable footage).
 * - Below SOURCED_SOFT_SHARPNESS: cap the VLM score at 6 so strict scouting tries a sharper alternate first.
 */
export const SOURCED_BLURRY_SHARPNESS = 12;
export const SOURCED_SOFT_SHARPNESS = 26;
/** Quality score reported when the measured technical gate fails (below the hard-fail threshold of 5). */
const TECHNICAL_FAIL_QUALITY_SCORE = 4;
/** Rust cull reasons that describe a defect in the asset itself (blur / exposure / unusable frames). */
const SOURCED_DEFECT_CULL_RE = /blur|underexposed|overexposed|blank|unusable/i;

type SourcedAssetLike = Pick<MediaAsset, "id" | "filename" | "kind"> &
  Partial<Pick<MediaAsset, "width" | "height" | "signals" | "keyframes" | "thumb_path">>;

export function hasMeasuredSignals(asset: Partial<Pick<MediaAsset, "signals">>): boolean {
  return Boolean(asset.signals) && !(asset.signals?.tags ?? []).includes(ESTIMATED_SIGNALS_TAG);
}

/**
 * Deterministic technical gate for sourced visuals using MEASURED properties (probed resolution and
 * Rust sharpness/cull analysis). Runs before any VLM call so low-res or blurry downloads never pass
 * on a small preview thumbnail alone.
 */
export function assessSourcedTechnicalQuality(asset: SourcedAssetLike): { ok: boolean; reason?: string } {
  if (asset.kind !== "video" && asset.kind !== "photo") return { ok: true };
  const w = Number(asset.width) || 0;
  const h = Number(asset.height) || 0;
  if (w > 0 && h > 0 && Math.min(w, h) < SOURCED_MIN_SHORT_SIDE) {
    return { ok: false, reason: `Low resolution ${w}x${h} (short side < ${SOURCED_MIN_SHORT_SIDE}px)` };
  }
  if (hasMeasuredSignals(asset)) {
    // Only per-asset quality culls count; project-relative culls (e.g. "burst duplicate") are not defects
    const cullReason = asset.signals!.cull_reason || "";
    if (asset.signals!.culled && SOURCED_DEFECT_CULL_RE.test(cullReason)) {
      return { ok: false, reason: `Measured defect: ${cullReason}` };
    }
    const sharp = Number(asset.signals!.sharpness);
    if (Number.isFinite(sharp) && sharp > 0 && sharp < SOURCED_BLURRY_SHARPNESS) {
      return { ok: false, reason: `Blurry footage (measured sharpness ${Math.round(sharp)}/100)` };
    }
  }
  return { ok: true };
}

/** Pick up to 2 distinct, non-black keyframe thumbnails (or the photo thumb) for VLM inspection. */
export function pickSourcedQcFramePaths(asset: SourcedAssetLike): string[] {
  if (asset.kind === "video") {
    const allKfs = asset.keyframes ?? [];
    const visible = allKfs.filter((kf) => kf.thumb_path && (kf.brightness ?? 0.5) >= 0.04);
    const pool = visible.length > 0 ? visible : allKfs;
    if (pool.length > 0) {
      return [pool[0]!.thumb_path, pool[Math.min(2, pool.length - 1)]!.thumb_path].filter(
        (p, idx, arr) => Boolean(p) && arr.indexOf(p) === idx
      );
    }
  }
  return asset.thumb_path ? [asset.thumb_path] : [];
}

/** True when a QC result should reject the asset outright (not merely fall short of the ideal bar). */
export function isSourcedQcHardFail(qc: SourcedQualityCheck): boolean {
  return (
    Boolean(qc.technicalIssue) ||
    qc.hasWatermark ||
    qc.hasHeavyBars ||
    Boolean(qc.hasClutter) ||
    !qc.matchesBrief ||
    qc.qualityScore <= 5
  );
}

/** Merge VLM caption, lighting & subtle-letterbox findings into the asset's signals. */
export function enrichSourcedAssetWithQc(asset: MediaAsset, qc: SourcedQualityCheck | null): MediaAsset {
  if (!qc) return asset;
  return {
    ...asset,
    signals: {
      ...asset.signals,
      visual_caption: qc.visualCaption || asset.signals.visual_caption,
      lighting: qc.lighting ?? asset.signals.lighting,
      visual_indexed: Boolean(qc.visualCaption) || asset.signals.visual_indexed,
      tags: qc.hasSubtleBars
        ? Array.from(new Set([...(asset.signals.tags || []), "letterboxed"]))
        : asset.signals.tags,
    },
  };
}

/** True when the brief explicitly asks for sung/vocal music rather than an instrumental bed. */
export function wantsVocalMusic(text: string): boolean {
  return /\b(vocals?|songs?|lyrics?|sing(?:er|ing)?|a\s*cappella|acapella|karaoke|cover\s+version)\b|歌曲|歌词|人声|唱/i.test(
    text
  );
}

/**
 * Suggest where the music body starts by skipping a near-silent lead-in (digital silence, room tone, a
 * faint fade-up) using the measured per-second energy curve. Quiet-but-real intros (a soft guitar
 * opening) are kept: the threshold is relative to the track's MEDIAN energy, not its loudest peak.
 * Returns 0 when the track opens with music or the curve is unavailable.
 */
export function suggestMusicStartSec(energyCurve: number[] | undefined, maxSkipSec = 30): number {
  const curve = (energyCurve ?? []).filter((v) => Number.isFinite(v));
  if (curve.length < 6) return 0;
  const sorted = [...curve].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  if (median <= 0) return 0;
  const threshold = median * 0.35;
  const limit = Math.min(maxSkipSec, curve.length - 2);
  for (let i = 0; i <= limit; i++) {
    // Require 2 consecutive seconds above threshold so a single transient doesn't count as the start
    if (curve[i]! >= threshold && (curve[i + 1] ?? 0) >= threshold) {
      return i <= 1 ? 0 : i;
    }
  }
  return 0;
}

/** Default source_in for a newly placed music clip (0 for speech/voiceover or unmeasured audio). */
export function defaultMusicSourceIn(asset: Pick<MediaAsset, "kind" | "signals"> | undefined): number {
  if (!asset || asset.kind !== "audio" || !hasMeasuredSignals(asset)) return 0;
  if (asset.signals.audio_class === "speech" || (asset.signals.tags ?? []).includes("voiceover")) return 0;
  return suggestMusicStartSec(asset.signals.energy_curve);
}

/**
 * Surface measured music properties (BPM, vocals, mood, and where the music actually starts) for a
 * sourced audio asset so the Director can pick source_in and avoid vocal beds under narration.
 */
export function summarizeSourcedAudio(
  asset: MediaAsset
): Pick<SourcedResourceSummary, "bpm" | "hasVocals" | "audioMood" | "suggestedSourceInSec"> {
  if (asset.kind !== "audio" || !hasMeasuredSignals(asset)) return {};
  const start = suggestMusicStartSec(asset.signals.energy_curve);
  return {
    bpm: asset.signals.bpm ?? undefined,
    hasVocals: asset.signals.bgm_has_vocals ?? undefined,
    audioMood: asset.signals.audio_mood ?? undefined,
    suggestedSourceInSec: start > 0 ? start : undefined,
  };
}

/**
 * Resource Scout Agent — Pass 3 (Strict High-Craft VLM Quality Gatekeeper):
 * Runs the measured technical gate first (resolution, blur), then inspects actual downloaded keyframe(s)
 * BEFORE accepting a sourced video or photo. Rejects stock watermarks, heavy letterbox/pillarbox bars,
 * burnt-in subtitles, messy HUD/UI clutter, blurry/over-compressed captures, or off-topic clips — AND
 * captures a concise visual caption, lighting tag, and subtle-letterbox flag in the same VLM call.
 */
export async function inspectSourcedAssetQuality(
  cfg: OpenAiConfig,
  asset: SourcedAssetLike,
  framesBase64: string[],
  expectedRole: string,
  signal?: AbortSignal,
  userContext?: string
): Promise<SourcedQualityCheck> {
  const tech = assessSourcedTechnicalQuality(asset);
  if (!tech.ok) {
    return {
      passed: false,
      hasWatermark: false,
      hasHeavyBars: false,
      hasSubtleBars: false,
      hasClutter: false,
      matchesBrief: true,
      qualityScore: TECHNICAL_FAIL_QUALITY_SCORE,
      technicalIssue: tech.reason,
      reason: tech.reason || "Failed technical quality gate",
    };
  }
  if (framesBase64.length === 0) {
    return {
      passed: true,
      hasWatermark: false,
      hasHeavyBars: false,
      hasSubtleBars: false,
      hasClutter: false,
      matchesBrief: true,
      qualityScore: 7,
      reason: "No preview frame available.",
    };
  }

  const briefLine = userContext
    ? `\nOVERALL USER BRIEF: "${userContext.slice(0, 260)}"`
    : "";
  const resLine =
    asset.width && asset.height ? ` Source resolution: ${asset.width}x${asset.height} (frames shown are downscaled previews).` : "";
  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `You are a demanding Cinema Visual QC Gatekeeper inspecting a downloaded ${asset.kind} ("${asset.filename}") intended for: "${expectedRole}".${resLine}${briefLine}
Hold a HIGH broadcast/cinema bar — reject mediocre, blurry, cluttered, or off-topic takes!
Check EVERY frame carefully:
1. "hasWatermark": true if ANY stock agency watermark/logo/slate/ID appears ANYWHERE (VideoHive, Envato, Shutterstock, Getty, Pond5, Storyblocks, Vecteezy, Alamy, iStock, TikTok/Douyin/Bilibili IDs, YouTube subscribe banners, channel intros, or black production slates).
2. "hasHeavyBars": true if thick black letterbox/pillarbox bars waste >20% of the frame.
3. "hasSubtleBars": true (while "hasHeavyBars" is false) if thin cinema letterbox bars (~8-18% top/bottom) are baked into the frame.
4. "hasClutter": true if large burnt-in subtitles/captions, distracting YouTube/clickbait text overlays, OR cluttered game HUD/minimap/health-bars/menus ruin the frame when clean scenic/cinematic visuals are needed (dialogue/cutscene subtitles at bottom of an official cutscene are fine only if a story cutscene was explicitly requested).
5. "qualityScore": 1-10 (9-10 = crisp cinema-grade composition, lighting & sharpness; 7-8 = clean solid HD footage; <=6 = blurry, pixelated, heavy compression, dark/blank frame, awkward amateur framing, or dull).
6. "matchesBrief": true ONLY if the visual genuinely depicts "${expectedRole}" AND fits the OVERALL USER BRIEF. If the user asked for a specific named game, film, anime, product, or place and this clip is clearly unrelated real-world stock footage from somewhere else, you MUST set "matchesBrief": false!
7. "lighting": "dark" | "balanced" | "bright" describing the dominant frame luminance/mood.
8. "visualCaption": one concise factual sentence (max 24 words) describing what is visibly on screen (subject, setting, framing, action) so the video editor knows exactly what this clip shows.

Return ONLY valid JSON:
{"hasWatermark": false, "hasHeavyBars": false, "hasSubtleBars": false, "hasClutter": false, "matchesBrief": true, "qualityScore": 8, "lighting": "balanced", "visualCaption": "Wide aerial shot of misty coastal cliffs at sunset with warm golden light.", "reason": "Crisp high-craft footage matching brief"}`,
    },
  ];
  for (const b64 of framesBase64.slice(0, 2)) {
    parts.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${b64}`, detail: cfg.visionDetail ?? "auto" },
    });
  }

  try {
    const raw = await chatCompletionJson<{
      hasWatermark?: boolean;
      hasHeavyBars?: boolean;
      hasSubtleBars?: boolean;
      hasClutter?: boolean;
      matchesBrief?: boolean;
      qualityScore?: number;
      lighting?: string;
      visualCaption?: string;
      reason?: string;
    }>(cfg, [{ role: "user", content: parts }], {
      modelOverride: cfg.visionModel || cfg.model,
      maxTokens: 320,
      signal,
    });
    const hasWatermark = Boolean(raw.hasWatermark);
    const hasHeavyBars = Boolean(raw.hasHeavyBars);
    const hasSubtleBars = !hasHeavyBars && Boolean(raw.hasSubtleBars);
    const hasClutter = Boolean(raw.hasClutter);
    const matchesBrief = raw.matchesBrief !== false;
    let qualityScore = Math.max(1, Math.min(10, Math.round(Number(raw.qualityScore) || 7)));
    // Blend measured sharpness: preview thumbnails hide softness, so cap the VLM score on soft-ish footage
    if (hasMeasuredSignals(asset) && (asset.kind === "video" || asset.kind === "photo")) {
      const sharp = Number(asset.signals!.sharpness);
      if (Number.isFinite(sharp) && sharp > 0 && sharp < SOURCED_SOFT_SHARPNESS) {
        qualityScore = Math.min(qualityScore, 6);
      }
    }
    const lighting: "dark" | "balanced" | "bright" | undefined =
      raw.lighting === "dark" || raw.lighting === "balanced" || raw.lighting === "bright"
        ? raw.lighting
        : raw.lighting === "moody"
        ? "dark"
        : raw.lighting === "neutral"
        ? "balanced"
        : undefined;
    const visualCaption =
      typeof raw.visualCaption === "string" && raw.visualCaption.trim().length > 0
        ? raw.visualCaption.trim().slice(0, 180)
        : undefined;
    const passed = !hasWatermark && !hasHeavyBars && !hasClutter && matchesBrief && qualityScore >= 7;
    return {
      passed,
      hasWatermark,
      hasHeavyBars,
      hasSubtleBars,
      hasClutter,
      matchesBrief,
      qualityScore,
      lighting,
      visualCaption,
      reason: String(
        raw.reason ||
          (hasWatermark
            ? "Detected watermark/logo overlay"
            : hasHeavyBars
            ? "Heavy black letterbox/pillarbox bars"
            : hasClutter
            ? "Cluttered HUD, burnt-in text, or caption overlay"
            : !matchesBrief
            ? "Visual does not match requested subject"
            : qualityScore < 7
            ? `Below quality bar (${qualityScore}/10)`
            : "High-craft quality verified")
      ).slice(0, 140),
    };
  } catch {
    return {
      passed: true,
      hasWatermark: false,
      hasHeavyBars: false,
      hasSubtleBars: false,
      hasClutter: false,
      matchesBrief: true,
      qualityScore: 7,
      reason: "QC skipped (vision call unavailable).",
    };
  }
}
