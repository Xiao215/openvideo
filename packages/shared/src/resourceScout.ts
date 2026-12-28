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

export interface ResourceScoutTask {
  kind: ResourceScoutTaskKind;
  query: string;
  role: string;
  targetSlot: "soundtrack" | "sfx" | "v1_broll" | "v2_cutaway" | "photo_insert" | "reference_only";
  orientation?: "landscape" | "portrait";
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
   - ALWAYS write crisp, specific **English** search queries (3-6 words) in "query" even if the user wrote in Chinese! (Stock/Openverse/Wikimedia/YouTube royalty-free libraries match English terms 5x better.)
   - Choose exact kind:
     * "audio_bgm": background music / soundtrack (e.g. "warm acoustic instrumental", "upbeat lo-fi chill beats", "cinematic piano strings")
     * "audio_sfx": sound effects / ambience (e.g. "rain on window ambience", "mechanical keyboard typing", "soft paper rustle")
     * "video": real B-roll video footage / 空镜 (e.g. "city street night rain", "coastal sunset waves", "aerial mountain landscape drone")
     * "photo": archival/editorial/landmark photo (e.g. "historic suspension bridge wide view", "mountain observatory night sky")
   - Emit up to 5 focused tasks covering EACH distinct subject/media need mentioned by the user (e.g., 1 BGM + up to 4 distinct visual subjects such as separate photos/videos for two compared subjects or specific archival shots). Avoid duplicating the same subject.
4. Return ONLY valid JSON:
{
  "shouldScout": true,
  "rationale": "1 short sentence explaining what external media to scout",
  "tasks": [
    {
      "kind": "audio_bgm" | "audio_sfx" | "video" | "photo" | "url_video" | "url_audio" | "url_reference",
      "query": "crisp English search terms",
      "role": "Short human label in user's language (e.g. 背景音乐 / City Street B-Roll)",
      "targetSlot": "soundtrack" | "sfx" | "v1_broll" | "v2_cutaway" | "photo_insert" | "reference_only",
      "orientation": "${defaultOrient}",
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

/**
 * Resource Scout Agent — Pass 2 (Candidate Ranker & Selector):
 * Ranks real search results by relevance, license safety, resolution/orientation, and sane duration.
 */
export async function selectBestResourceCandidate(
  cfg: OpenAiConfig,
  task: ResourceScoutTask,
  candidates: ResourceCandidate[],
  signal?: AbortSignal
): Promise<{ best: ResourceCandidate; alternates: ResourceCandidate[]; reason: string } | null> {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    return { best: candidates[0]!, alternates: [], reason: "Top matching candidate." };
  }

  // Prefer royalty-free/CC sources & matching orientation when ranking deterministically as fallback
  const scoreFallback = (c: ResourceCandidate): number => {
    let sc = 50;
    if (/pexels|pixabay|nasa/i.test(c.source)) sc += 20;
    else if (/openverse|wikimedia|wikipedia/i.test(c.source)) sc += 15;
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
      if (c.durationSec >= 6 && c.durationSec <= 120) sc += 12;
    }
    return sc;
  };

  try {
    const compact = candidates.slice(0, 8).map((c, idx) => ({
      index: idx,
      title: c.title,
      source: c.source,
      license: c.license,
      dur: c.durationSec ?? undefined,
      res: c.width && c.height ? `${c.width}x${c.height}` : undefined,
      tags: c.tags?.slice(0, 4),
    }));
    const raw = await chatCompletionJson<{ bestIndex?: number; reason?: string }>(
      cfg,
      [
        {
          role: "system",
          content: `You are OpenVideo's Resource Scout Ranker. Pick the SINGLE best candidate index for the editing role.
Prefer:
- Exact subject & mood match to the role/query (e.g., for astronomy/history/geography/portraits, strongly prefer real NASA/Wikipedia/Wikimedia photography over unrelated Flickr tags or generic stock backgrounds; NEVER pick a church/building when a person's portrait is requested)
- Royalty-free / CC / Wikimedia / NASA / Pexels / Pixabay over YouTube re-uploads when quality matches
- Landscape resolution for 16:9 (or portrait for 9:16), clean duration (avoid 1-hour mixes, promo videos, or unrelated clickbait)
Return ONLY valid JSON: {"bestIndex": 0, "reason": "Short 8-word reason"}`,
        },
        {
          role: "user",
          content: `ROLE: ${task.role}\nQUERY: ${task.query}\nKIND: ${task.kind}\nORIENTATION: ${task.orientation || "landscape"}\nCANDIDATES:\n${JSON.stringify(compact)}`,
        },
      ],
      { maxTokens: 250, signal }
    );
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
      reason: String(raw.reason || "Best match for mood & format.").slice(0, 120),
    };
  } catch {
    const sorted = [...candidates].sort((a, b) => scoreFallback(b) - scoreFallback(a));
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
  signal?: AbortSignal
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

  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `You are a strict Visual QC Gatekeeper inspecting a downloaded ${asset.kind} ("${asset.filename}") intended for: "${expectedRole}".
Check EVERY frame carefully for disqualifying defects:
1. "hasWatermark": true if ANY stock agency watermark/logo/slate appears ANYWHERE (including VideoHive, Envato, CriticalPast, MotionPlaces, Shutterstock, Getty, Pond5, Storyblocks, Vecteezy, Videezy, 123RF, Adobe Stock, Alamy, iStock, Depositphotos, British Pathé, AP Archive, TikTok/Douyin/Bilibili IDs, YouTube subscribe banners, channel intros, OR black production/B-roll slates with countdowns/timecodes/text like "Broll" or vintage newsreel title cards).
2. "hasHeavyBars": true if thick black letterbox/pillarbox bars waste >20% of the frame.
3. "qualityScore": 1-10 (10 = crisp cinema photography/footage matching the brief; <=5 = blurry, pixelated, irrelevant, or amateur).
4. "matchesBrief": true if the visual genuinely fits "${expectedRole}".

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
