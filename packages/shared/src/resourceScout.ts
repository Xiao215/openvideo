import { chatCompletionJson, type ChatContentPart, type ChatMessage } from "./openaiClient";
import type { AutonomyMode, MediaAsset, OpenAiConfig, Project, ResourceCandidate } from "./types";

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
Your ONLY job is to decide whether the user wants to search/import EXTERNAL online media (BGM, SFX, stock B-roll video, archival/editorial photos, or download a clip/audio from a pasted URL) BEFORE the Video Director edits the timeline.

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
        .filter((tok) => tok.length >= 3 && !GENERIC_QUERY_STOPWORDS.has(tok))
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
  userContext?: string
): Promise<ResourceSelectionResult | null> {
  if (candidates.length === 0) return null;

  const queryEntityTokens = extractEntityTokens(task.query);

  // Deterministic fallback scorer: strongly prioritizes entity-token overlap so unrelated stock clips never win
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
    if (task.searchMode !== "named_subject") {
      if (/pexels|pixabay|nasa/i.test(c.source)) sc += 18;
      else if (/openverse|wikimedia|wikipedia/i.test(c.source)) sc += 14;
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
      if (c.durationSec >= 6 && c.durationSec <= 360) sc += 12;
    }
    return sc;
  };

  try {
    const compact = candidates.slice(0, 8).map((c, idx) => ({
      index: idx,
      title: c.title,
      source: c.source,
      creator: c.creator || undefined,
      license: c.license,
      dur: c.durationSec ?? undefined,
      res: c.width && c.height ? `${c.width}x${c.height}` : undefined,
      tags: c.tags?.slice(0, 4),
    }));
    const raw = await chatCompletionJson<{
      bestIndex?: number;
      retryQuery?: string;
      reason?: string;
    }>(
      cfg,
      [
        {
          role: "system",
          content: `You are OpenVideo's strict Resource Scout Ranker. Pick the SINGLE best candidate index for the user's actual subject and editing role — OR REJECT the entire batch if none genuinely match!
RULES:
- Exact subject match is #1 priority: compare every candidate's title/creator/tags against BOTH the USER BRIEF and the ROLE/QUERY.
- If the user asks for a specific named subject (a specific video game, film, anime, show, product, landmark, person, or event), NEVER pick unrelated real-world stock footage from a different place/topic or generic proxies!
- When NONE of the candidates genuinely match the requested subject (all off-topic, wrong place/franchise, clickbait/reaction/podcast spam, or unrelated stock), return:
  {"bestIndex": -1, "retryQuery": "3-6 word refined query keeping the exact subject name", "reason": "Short reason why none matched"}
- When multiple candidates genuinely match the subject, prefer clean footage/official trailers/showcases/royalty-free sources, matching orientation, and sane duration (avoid 1-hour livestreams or promo spam).
Return ONLY valid JSON: {"bestIndex": 0, "reason": "Short 8-word reason"}`,
        },
        {
          role: "user",
          content: `${userContext ? `USER BRIEF: ${userContext.slice(0, 260)}\n` : ""}ROLE: ${task.role}\nQUERY: ${task.query}\nSEARCH MODE: ${task.searchMode || "auto"}\nKIND: ${task.kind}\nORIENTATION: ${task.orientation || "landscape"}\nCANDIDATES:\n${JSON.stringify(compact)}`,
        },
      ],
      { maxTokens: 280, signal }
    );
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
  matchesBrief: boolean;
  qualityScore: number;
  reason: string;
}

/**
 * Resource Scout Agent — Pass 3 (VLM Visual Watermark & Quality Gatekeeper):
 * Inspects actual downloaded keyframe(s) / thumbnail pixels BEFORE accepting a sourced video or photo.
 * Automatically rejects stock watermarks (MotionPlaces, Shutterstock, Getty, Pond5, Vecteezy,
 * TikTok/Bilibili logos), severe blur, or ugly pillarbox bars so only clean broadcast-ready media lands in the cut!
 */
export async function inspectSourcedAssetQuality(
  cfg: OpenAiConfig,
  asset: Pick<MediaAsset, "id" | "filename" | "kind">,
  framesBase64: string[],
  expectedRole: string,
  signal?: AbortSignal,
  userContext?: string
): Promise<SourcedQualityCheck> {
  if (framesBase64.length === 0) {
    return {
      passed: true,
      hasWatermark: false,
      hasHeavyBars: false,
      matchesBrief: true,
      qualityScore: 7,
      reason: "No preview frame available.",
    };
  }

  const briefLine = userContext
    ? `\nOVERALL USER BRIEF: "${userContext.slice(0, 260)}"`
    : "";
  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `You are a strict Visual QC Gatekeeper inspecting a downloaded ${asset.kind} ("${asset.filename}") intended for: "${expectedRole}".${briefLine}
Check EVERY frame carefully for disqualifying defects:
1. "hasWatermark": true if ANY stock agency watermark/logo/slate appears ANYWHERE (including VideoHive, Envato, CriticalPast, MotionPlaces, Shutterstock, Getty, Pond5, Storyblocks, Vecteezy, Videezy, 123RF, Adobe Stock, Alamy, iStock, Depositphotos, British Pathé, AP Archive, TikTok/Douyin/Bilibili IDs, YouTube subscribe banners, channel intros, OR black production/B-roll slates with countdowns/timecodes/text like "Broll" or vintage newsreel title cards).
2. "hasHeavyBars": true if thick black letterbox/pillarbox bars waste >20% of the frame.
3. "qualityScore": 1-10 (10 = crisp cinema photography/footage matching the brief; <=5 = blurry, pixelated, near-black blank frame, irrelevant, or amateur).
4. "matchesBrief": true ONLY if the visual genuinely depicts "${expectedRole}" AND fits the OVERALL USER BRIEF. If the user asked for a specific named game, film, anime, product, or specific place and this clip is clearly unrelated real-world stock footage from somewhere else (e.g. a real-life marina or random stock mountain instead of game/animated/actual subject footage), you MUST set "matchesBrief": false!

Return ONLY valid JSON:
{"hasWatermark": false, "hasHeavyBars": false, "matchesBrief": true, "qualityScore": 8, "reason": "Crisp watermark-free footage matching brief"}`,
    },
  ];
  for (const b64 of framesBase64.slice(0, 2)) {
    parts.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${b64}`, detail: cfg.visionDetail ?? "low" },
    });
  }

  try {
    const raw = await chatCompletionJson<{
      hasWatermark?: boolean;
      hasHeavyBars?: boolean;
      matchesBrief?: boolean;
      qualityScore?: number;
      reason?: string;
    }>(cfg, [{ role: "user", content: parts }], {
      modelOverride: cfg.visionModel || cfg.model,
      maxTokens: 240,
      signal,
    });
    const hasWatermark = Boolean(raw.hasWatermark);
    const hasHeavyBars = Boolean(raw.hasHeavyBars);
    const matchesBrief = raw.matchesBrief !== false;
    const qualityScore = Math.max(1, Math.min(10, Math.round(Number(raw.qualityScore) || 7)));
    const passed = !hasWatermark && !hasHeavyBars && matchesBrief && qualityScore >= 6;
    return {
      passed,
      hasWatermark,
      hasHeavyBars,
      matchesBrief,
      qualityScore,
      reason: String(
        raw.reason ||
          (hasWatermark
            ? "Detected stock watermark overlay"
            : hasHeavyBars
            ? "Heavy black letterbox/pillarbox bars"
            : !matchesBrief
            ? "Visual does not match requested scene"
            : "Clean quality verified")
      ).slice(0, 140),
    };
  } catch {
    return {
      passed: true,
      hasWatermark: false,
      hasHeavyBars: false,
      matchesBrief: true,
      qualityScore: 7,
      reason: "QC skipped (vision call unavailable).",
    };
  }
}
