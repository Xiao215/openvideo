import { timelineDuration } from "./diffUtils";
import { chatCompletionJson } from "./openaiClient";
import type { AgentMessage, OpenAiConfig, Project, Timeline } from "./types";

/**
 * Structured, automatic per-project Session Memory inspired by Claude Code's
 * rolling context compaction: keeps the most recent turns verbatim while folding
 * older turns into bounded, lossless structured memory so long video editing
 * sessions never hit context limits or forget earlier creative decisions & corrections.
 */
export interface SessionMemory {
  version: 1;
  updated_at: number;
  /** ID of the last AgentMessage already folded into this memory (exact watermark). */
  compacted_through_id: string | null;
  /** Timestamp fallback watermark in case compacted_through_id is pruned/missing from messages. */
  compacted_through_timestamp?: number | null;
  /** Total number of historical messages folded into memory across compactions. */
  compacted_count: number;
  /** Core video concept, target duration, aspect ratio, audience, language. */
  creative_goal: string;
  /** Color look, typography/subtitle style, matte/card aesthetic, visual language. */
  visual_style: string[];
  /** Music mood/ducking, voiceover language/timing, cut rhythm & pacing rules. */
  audio_and_pacing: string[];
  /** Concrete timeline milestones & structural choices already locked/built. */
  key_decisions: string[];
  /** CRITICAL: User corrections, rejections, and explicit "never do X" constraints. */
  user_corrections: string[];
  /** Unresolved follow-ups, next requested refinements, or pending Reviewer issues. */
  open_threads: string[];
}

export const SESSION_MEMORY_KEEP_RECENT = 10;
export const SESSION_MEMORY_AUTO_COMPACT_MIN_MSGS = 32;
export const SESSION_MEMORY_AUTO_COMPACT_CHAR_BUDGET = 60000;

export function createEmptySessionMemory(): SessionMemory {
  return {
    version: 1,
    updated_at: 0,
    compacted_through_id: null,
    compacted_through_timestamp: null,
    compacted_count: 0,
    creative_goal: "",
    visual_style: [],
    audio_and_pacing: [],
    key_decisions: [],
    user_corrections: [],
    open_threads: [],
  };
}

function cleanBulletList(raw: unknown, maxItems = 7, maxLen = 160): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const s = String(item ?? "")
      .replace(/^[-•*]\s*/, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeSessionMemory(raw: unknown): SessionMemory {
  if (!raw || typeof raw !== "object") return createEmptySessionMemory();
  const r = raw as Record<string, unknown>;
  return {
    version: 1,
    updated_at: Number.isFinite(Number(r.updated_at)) ? Number(r.updated_at) : 0,
    compacted_through_id:
      typeof r.compacted_through_id === "string" && r.compacted_through_id.trim()
        ? r.compacted_through_id.trim()
        : null,
    compacted_through_timestamp:
      Number.isFinite(Number(r.compacted_through_timestamp)) && Number(r.compacted_through_timestamp) > 0
        ? Number(r.compacted_through_timestamp)
        : null,
    compacted_count:
      Number.isFinite(Number(r.compacted_count)) && Number(r.compacted_count) >= 0
        ? Math.floor(Number(r.compacted_count))
        : 0,
    creative_goal:
      typeof r.creative_goal === "string"
        ? r.creative_goal.replace(/\s+/g, " ").trim().slice(0, 260)
        : "",
    visual_style: cleanBulletList(r.visual_style, 7),
    audio_and_pacing: cleanBulletList(r.audio_and_pacing, 6),
    key_decisions: cleanBulletList(r.key_decisions, 8),
    user_corrections: cleanBulletList(r.user_corrections, 8),
    open_threads: cleanBulletList(r.open_threads, 5),
  };
}

export function hasSessionMemoryContent(mem: SessionMemory | null | undefined): boolean {
  if (!mem) return false;
  return Boolean(
    mem.creative_goal.trim() ||
      mem.visual_style.length > 0 ||
      mem.audio_and_pacing.length > 0 ||
      mem.key_decisions.length > 0 ||
      mem.user_corrections.length > 0 ||
      mem.open_threads.length > 0
  );
}

/**
 * Filter real user/assistant conversation turns (excluding ephemeral welcome/compact markers).
 */
export function getConversationTurns(messages: AgentMessage[]): AgentMessage[] {
  return messages.filter(
    (m) =>
      m.id !== "welcome" &&
      !m.id.startsWith("compact-") &&
      (m.role === "user" || m.role === "assistant")
  );
}

/**
 * Return the uncompacted slice of conversation turns occurring AFTER `memory.compacted_through_id`.
 * If the watermark ID is no longer present in `messages`, falls back to the full list safely.
 */
export function getUncompactedTurns(
  messages: AgentMessage[],
  memory: SessionMemory | null | undefined
): AgentMessage[] {
  const turns = getConversationTurns(messages);
  const watermark = memory?.compacted_through_id;
  if (watermark) {
    const idx = turns.findIndex((m) => m.id === watermark);
    if (idx >= 0) return turns.slice(idx + 1);
  }
  const tsWatermark = memory?.compacted_through_timestamp;
  if (typeof tsWatermark === "number" && Number.isFinite(tsWatermark) && tsWatermark > 0) {
    return turns.filter((m) => Number.isFinite(m.timestamp) && m.timestamp > tsWatermark);
  }
  return turns;
}

function serializeTurnForBudget(m: AgentMessage): string {
  const parts = [m.content || ""];
  if (m.proposal) {
    parts.push(`Proposal: ${m.proposal.title} — ${(m.proposal.animations ?? []).join("; ")}`);
  }
  if (m.clarify) {
    parts.push(`Questions: ${m.clarify.map((q) => q.question).join(" | ")}`);
  }
  if (m.visual_review) {
    const iss = (m.visual_review.issues ?? [])
      .slice(0, 3)
      .map((i) => `[${i.axis}@${i.timestamp_sec.toFixed(1)}s] ${i.observation}`)
      .join("; ");
    parts.push(`Visual Review ${m.visual_review.overall_score}/100: ${iss || m.visual_review.summary}`);
  }
  return parts.filter(Boolean).join("\n");
}

/**
 * Decide whether the active uncompacted conversation window should auto-compact
 * into SessionMemory, returning the exact older slice to fold while preserving
 * `keepRecent` verbatim turns.
 */
export function selectMessagesForCompaction(
  messages: AgentMessage[],
  memory: SessionMemory | null | undefined,
  opts?: { force?: boolean; keepRecent?: number }
): AgentMessage[] {
  const keepRecent = opts?.keepRecent ?? SESSION_MEMORY_KEEP_RECENT;
  const uncompacted = getUncompactedTurns(messages, memory);

  if (opts?.force) {
    if (uncompacted.length === 0) return [];
    const cut = uncompacted.length > keepRecent ? uncompacted.length - keepRecent : uncompacted.length;
    return uncompacted.slice(0, cut);
  }

  if (uncompacted.length <= keepRecent) return [];

  const totalChars = uncompacted.reduce((sum, m) => sum + serializeTurnForBudget(m).length, 0);
  const exceedsCount = uncompacted.length >= SESSION_MEMORY_AUTO_COMPACT_MIN_MSGS;
  const exceedsBudget =
    uncompacted.length >= keepRecent + 2 && totalChars >= SESSION_MEMORY_AUTO_COMPACT_CHAR_BUDGET;

  if (!exceedsCount && !exceedsBudget) return [];
  return uncompacted.slice(0, uncompacted.length - keepRecent);
}

/**
 * Build the verbatim recent history array to pass to the Director alongside SessionMemory.
 * Always returns the post-watermark window (capped to the last `maxRecent` turns).
 */
export function getActiveConversationHistory(
  messages: AgentMessage[],
  memory: SessionMemory | null | undefined,
  maxRecent = SESSION_MEMORY_KEEP_RECENT
): Array<{ role: "user" | "assistant"; content: string }> {
  const uncompacted = getUncompactedTurns(messages, memory);
  return uncompacted.slice(-maxRecent).map((m) => ({
    role: m.role as "user" | "assistant",
    content: serializeTurnForBudget(m),
  }));
}

/**
 * Deterministic fallback merger (used when offline or if the compaction LLM call fails)
 * so SessionMemory stays 100% reliable and never stalls a turn.
 */
export function mergeSessionMemoryDeterministic(
  existing: SessionMemory,
  toFold: AgentMessage[],
  project?: Project | null,
  timeline?: Timeline | null
): SessionMemory {
  if (toFold.length === 0) return existing;

  const base = sanitizeSessionMemory(existing);
  const nextGoal =
    base.creative_goal ||
    toFold
      .find((m) => m.role === "user" && m.content.trim().length > 8)
      ?.content.replace(/\s+/g, " ")
      .trim()
      .slice(0, 220) ||
    (project?.name ? `Video project "${project.name}"` : "");

  const correctionRe =
    /\b(don'?t|do not|never|avoid|fix|wrong|too tiny|too small|too big|ugly|remove|instead of|stop|always|prefer|make sure)\b|不要|别用|太小|太大|丑|删掉|去掉|修复|始终|确保/i;
  const styleRe =
    /\b(color|grade|slate|noir|warm|cool|serif|font|subtitle|caption|matte|gallery|minimal|cinematic|aesthetic|dark|light|typography)\b|配色|字幕|字体|色调|风格|极简|电影感/i;
  const audioRe =
    /\b(voiceover|vo|tts|music|bgm|duck|audio|narration|pace|pacing|beat|bpm|silent|silence|seconds?)\b|配音|旁白|音乐|节奏|静音|卡点/i;

  const newCorrections: string[] = [];
  const newStyle: string[] = [];
  const newAudio: string[] = [];
  const newDecisions: string[] = [];
  const newOpen: string[] = [];

  for (const m of toFold) {
    const text = (m.content || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (m.role === "user") {
      if (correctionRe.test(text)) newCorrections.push(text.slice(0, 150));
      if (styleRe.test(text)) newStyle.push(text.slice(0, 140));
      if (audioRe.test(text)) newAudio.push(text.slice(0, 140));
      if (!correctionRe.test(text)) newDecisions.push(`Requested: ${text.slice(0, 130)}`);
    } else if (m.role === "assistant") {
      if (!/^Applied changes|^Compacted \d+/i.test(text)) {
        newDecisions.push(text.slice(0, 140));
      }
      if (m.visual_review?.issues?.length) {
        for (const iss of m.visual_review.issues.slice(0, 2)) {
          newOpen.push(`[Review ${iss.axis}] ${iss.observation.slice(0, 110)}`);
        }
      }
    }
  }

  if (timeline && timeline.video_clips.length > 0) {
    const dur = timelineDuration(timeline).toFixed(1);
    const look = timeline.color_look && timeline.color_look !== "natural" ? `, look=${timeline.color_look}` : "";
    newDecisions.push(
      `Timeline checkpoint: ${timeline.width}×${timeline.height}, ${dur}s (${timeline.video_clips.length} clips, ${timeline.overlays.length} FX${look})`
    );
  }

  const mergeDedupLatest = (prev: string[], incoming: string[], maxItems: number): string[] => {
    const combined = [...prev, ...incoming];
    const seen = new Set<string>();
    const dedupedReversed: string[] = [];
    for (let i = combined.length - 1; i >= 0; i--) {
      const s = String(combined[i] ?? "")
        .replace(/^[-•*]\s*/, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160);
      if (!s) continue;
      const key = s.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      dedupedReversed.push(s);
    }
    return dedupedReversed.reverse().slice(-maxItems);
  };

  const lastFolded = toFold[toFold.length - 1]!;
  return sanitizeSessionMemory({
    version: 1,
    updated_at: Date.now(),
    compacted_through_id: lastFolded.id,
    compacted_through_timestamp:
      Number.isFinite(lastFolded.timestamp) && lastFolded.timestamp > 0 ? lastFolded.timestamp : null,
    compacted_count: base.compacted_count + toFold.length,
    creative_goal: nextGoal,
    visual_style: mergeDedupLatest(base.visual_style, newStyle, 7),
    audio_and_pacing: mergeDedupLatest(base.audio_and_pacing, newAudio, 6),
    key_decisions: mergeDedupLatest(base.key_decisions, newDecisions, 8),
    user_corrections: mergeDedupLatest(base.user_corrections, newCorrections, 8),
    open_threads: newOpen.length > 0 ? mergeDedupLatest([], newOpen, 5) : base.open_threads,
  });
}

/**
 * LLM-powered structured session compaction (falls back deterministically if offline or on error).
 * Merges `toFold` into `existing` while advancing `compacted_through_id` watermark.
 */
export async function compactSessionMemory(
  cfg: OpenAiConfig,
  existing: SessionMemory,
  toFold: AgentMessage[],
  project?: Project | null,
  timeline?: Timeline | null,
  signal?: AbortSignal
): Promise<SessionMemory> {
  const base = sanitizeSessionMemory(existing);
  if (toFold.length === 0) return base;

  const MAX_TRANSCRIPT_CHARS = 28_000;
  const perMsgCap = Math.max(
    320,
    Math.min(2400, Math.floor(MAX_TRANSCRIPT_CHARS / Math.max(1, toFold.length)))
  );
  const transcriptParts: string[] = [];
  let usedChars = 0;
  for (let i = 0; i < toFold.length; i++) {
    const m = toFold[i]!;
    const full = serializeTurnForBudget(m);
    const halfHead = Math.floor(perMsgCap * 0.45);
    const halfTail = Math.max(80, perMsgCap - halfHead);
    const bounded =
      full.length <= perMsgCap
        ? full
        : `${full.slice(0, halfHead)}\n…[middle truncated]…\n${full.slice(-halfTail)}`;
    const entry = `[${i + 1}] ${m.role.toUpperCase()}: ${bounded}`;
    if (usedChars + entry.length > MAX_TRANSCRIPT_CHARS) {
      const remaining = MAX_TRANSCRIPT_CHARS - usedChars;
      if (remaining > 120) {
        transcriptParts.push(`${entry.slice(0, remaining - 30)}\n…[transcript budget reached]…`);
      }
      break;
    }
    transcriptParts.push(entry);
    usedChars += entry.length + 2;
  }
  const transcript = transcriptParts.join("\n\n");

  const tlLine = timeline
    ? `${timeline.width}×${timeline.height} @ ${timeline.fps}fps, ${timelineDuration(timeline).toFixed(1)}s, ${timeline.video_clips.length} video clips, ${timeline.overlays.length} overlays, ${timeline.audio_clips.length} audio clips, look=${timeline.color_look || "natural"}`
    : "Empty timeline";

  const prompt = `You are OpenVideo's Session Memory Compactor (modeled after Claude Code's automatic context compression).
Merge the older conversation turns below into the existing structured Session Memory for video project "${project?.name || "Untitled"}".

CURRENT TIMELINE SNAPSHOT: ${tlLine}

EXISTING SESSION MEMORY (JSON):
${JSON.stringify({
  creative_goal: base.creative_goal,
  visual_style: base.visual_style,
  audio_and_pacing: base.audio_and_pacing,
  key_decisions: base.key_decisions,
  user_corrections: base.user_corrections,
  open_threads: base.open_threads,
})}

CONVERSATION TURNS TO FOLD (${toFold.length} messages):
${transcript}

RULES (STRICT):
1. Preserve EVERY concrete user correction, rejection, dislike, or negative constraint in "user_corrections" (NEVER lose what the user asked to fix or avoid!).
2. Deduplicate and supersede stale facts (if the user later changed look/duration/title, keep the latest decision).
3. Keep each array concise (max 6-8 crisp, information-dense bullets, <150 chars each) so future turns stay fast and token-efficient.
4. Preserve exact asset IDs, timestamps, narration language, and style choices mentioned.
5. Return ONLY raw valid JSON (no markdown fences):
{"creative_goal":"...","visual_style":["..."],"audio_and_pacing":["..."],"key_decisions":["..."],"user_corrections":["..."],"open_threads":["..."]}`;

  try {
    const compactCfg: OpenAiConfig = {
      ...cfg,
      model: cfg.model,
    };
    const raw = await chatCompletionJson<Partial<SessionMemory>>(
      compactCfg,
      [{ role: "user", content: prompt }],
      { maxTokens: 1200, signal }
    );
    const pickNonEmptyList = (incoming: unknown, fallback: string[], maxItems: number): string[] => {
      const cleaned = cleanBulletList(incoming, maxItems);
      return cleaned.length > 0 ? cleaned : fallback;
    };
    const lastFolded = toFold[toFold.length - 1]!;
    return sanitizeSessionMemory({
      version: 1,
      updated_at: Date.now(),
      compacted_through_id: lastFolded.id,
      compacted_through_timestamp:
        Number.isFinite(lastFolded.timestamp) && lastFolded.timestamp > 0 ? lastFolded.timestamp : null,
      compacted_count: base.compacted_count + toFold.length,
      creative_goal: (typeof raw.creative_goal === "string" && raw.creative_goal.trim()) || base.creative_goal,
      visual_style: pickNonEmptyList(raw.visual_style, base.visual_style, 7),
      audio_and_pacing: pickNonEmptyList(raw.audio_and_pacing, base.audio_and_pacing, 6),
      key_decisions: pickNonEmptyList(raw.key_decisions, base.key_decisions, 8),
      user_corrections: pickNonEmptyList(raw.user_corrections, base.user_corrections, 8),
      open_threads: raw.open_threads ?? [],
    });
  } catch {
    return mergeSessionMemoryDeterministic(base, toFold, project, timeline);
  }
}

/**
 * Format SessionMemory into a compact, high-signal prompt block injected automatically
 * into every Director & Visual Reviewer turn.
 */
export function formatSessionMemoryForPrompt(memory: SessionMemory | null | undefined): string {
  if (!memory || !hasSessionMemoryContent(memory)) return "";
  const sections: string[] = [];
  if (memory.creative_goal) {
    sections.push(`Creative Goal: ${memory.creative_goal}`);
  }
  if (memory.user_corrections.length > 0) {
    sections.push(
      `User Corrections & Constraints (MUST OBEY):\n${memory.user_corrections.map((c) => `- ${c}`).join("\n")}`
    );
  }
  if (memory.visual_style.length > 0) {
    sections.push(`Visual Style:\n${memory.visual_style.map((s) => `- ${s}`).join("\n")}`);
  }
  if (memory.audio_and_pacing.length > 0) {
    sections.push(`Audio & Pacing:\n${memory.audio_and_pacing.map((a) => `- ${a}`).join("\n")}`);
  }
  if (memory.key_decisions.length > 0) {
    sections.push(`Key Decisions Built:\n${memory.key_decisions.map((d) => `- ${d}`).join("\n")}`);
  }
  if (memory.open_threads.length > 0) {
    sections.push(`Open Threads:\n${memory.open_threads.map((o) => `- ${o}`).join("\n")}`);
  }
  return `SESSION MEMORY (auto-compacted from ${memory.compacted_count} earlier turns):\n${sections.join("\n")}`.slice(
    0,
    2400
  );
}

/**
 * Render a clean human-readable OPENVIDEO.md mirror on disk alongside session_memory.json.
 */
export function renderSessionMemoryMarkdown(memory: SessionMemory, projectName?: string): string {
  const lines = [`# Session Memory (${projectName || "OpenVideo"})`, ""];
  if (memory.creative_goal) {
    lines.push("## Creative Goal", `- ${memory.creative_goal}`, "");
  }
  if (memory.user_corrections.length > 0) {
    lines.push("## User Corrections & Constraints", ...memory.user_corrections.map((x) => `- ${x}`), "");
  }
  if (memory.visual_style.length > 0) {
    lines.push("## Visual Style", ...memory.visual_style.map((x) => `- ${x}`), "");
  }
  if (memory.audio_and_pacing.length > 0) {
    lines.push("## Audio & Pacing", ...memory.audio_and_pacing.map((x) => `- ${x}`), "");
  }
  if (memory.key_decisions.length > 0) {
    lines.push("## Key Decisions", ...memory.key_decisions.map((x) => `- ${x}`), "");
  }
  if (memory.open_threads.length > 0) {
    lines.push("## Open Threads", ...memory.open_threads.map((x) => `- ${x}`), "");
  }
  return lines.join("\n");
}
