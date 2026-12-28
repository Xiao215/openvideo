import { summarizeMediaForPrompt, type InlineEditOptions } from "./agent";
import {
  buildCompactTimelineOverview,
  buildDirectorToolDefinitions,
  executeDirectorTool,
  type DirectorHostHooks,
  type DirectorToolContext,
  type DirectorToolLogEntry,
} from "./agentTools";
import { computeTimelineDiff, materializeDiff } from "./diffUtils";
import {
  chatCompletionJson,
  chatCompletionWithTools,
  isToolsUnsupportedError,
  isVisionUnsupportedError,
  normalizeBaseUrl,
  parseRelaxedJson,
  stripImagesFromMessages,
  type ChatContentPart,
  type ChatMessage,
  type ToolCall,
  type ToolDefinition,
} from "./openaiClient";
import { FX_TOOLKIT_GUIDE } from "./fxGuide";
import { BUILTIN_SKILLS } from "./skills";
import type {
  AudioClip,
  ClarifyQuestion,
  DirectionProposal,
  HighlightCandidate,
  OpenAiConfig,
  Project,
  SourcedResourceSummary,
  SpatialPin,
  TimeRange,
  Timeline,
  TimelineDiff,
  TokenUsage,
} from "./types";

const nativeToolsSupportCache = new Map<string, boolean>();
const visionSupportCache = new Map<string, boolean>();

export function resetNativeToolsSupportCache(): void {
  nativeToolsSupportCache.clear();
  visionSupportCache.clear();
}

export interface DirectorLoopOptions extends InlineEditOptions {
  hosts?: DirectorHostHooks;
  maxSteps?: number;
  onToolStep?: (label: string, detail?: string, status?: "running" | "done" | "error") => void;
  /** Live streamed assistant text callback (emits clean text-so-far during SSE responses). */
  onTextDelta?: (textSoFar: string) => void;
  /** Force JSON tool-call mode (useful for testing fallback or non-tool models). */
  forceJsonToolMode?: boolean;
}

export interface DirectorLoopResult {
  mode: "edit" | "clarify" | "propose" | "answer";
  project: Project;
  proposed: Timeline;
  diff: TimelineDiff;
  reply: string;
  thought?: string;
  clarify?: ClarifyQuestion[];
  proposal?: DirectionProposal;
  highlights?: HighlightCandidate[];
  sourcedResources?: SourcedResourceSummary[];
  branchForked?: string;
  lockedVo?: {
    clip: AudioClip;
    cues: Array<{ text: string; start_sec: number; end_sec: number; duration_sec?: number }>;
    totalSec: number;
  };
  toolLog: DirectorToolLogEntry[];
  usedFallbackMode?: "json_tools" | "legacy_single_shot";
  usage?: TokenUsage;
  /** True when the model produced no final prose reply and a synthesized tool-log fallback was used. */
  replyIsFallback?: boolean;
}

const COMPACT_FX_GUIDE = FX_TOOLKIT_GUIDE;

function buildDirectorSystemPrompt(params: {
  skillDirectives: string;
  styleRules?: string;
  range: TimeRange;
  fullTimeline?: boolean;
  pin?: SpatialPin | null;
  allowDialogue: boolean;
  toolCatalogForJsonMode?: ToolDefinition[];
}): string {
  const rulesBlock = params.styleRules?.trim()
    ? `\n\nUSER STYLE RULES & SESSION MEMORY (ALWAYS HONOR):\n${params.styleRules.trim()}`
    : "";

  const scopeLine =
    params.fullTimeline || (params.range.start === 0 && params.range.end <= 0)
      ? "Scope: FULL TIMELINE — honor the user's requested duration and distribute clips, overlays, and audio cleanly with zero black gaps."
      : `Target Range: [${params.range.start.toFixed(2)}s .. ${params.range.end.toFixed(2)}s]`;

  const pinLine = params.pin
    ? ` | Spatial Pin: normalized (x=${params.pin.x.toFixed(2)}, y=${params.pin.y.toFixed(2)}) at t=${params.pin.time.toFixed(2)}s`
    : "";

  const dialogueGuide = params.allowDialogue
    ? `CO-PILOT DIALOGUE & INTERACTION MODE:
- READ-ONLY QUESTIONS, PIN INSPECTION, EXPLANATIONS & ADVICE: If the user is asking a question, inspecting pinned canvas targets, diagnosing an issue, or asking for feedback WITHOUT requesting a timeline edit, answer directly in crisp plain Markdown — NEVER call mutating tools or invent unsolicited edits! You may call read-only inspection tools (\`inspect_preview_frames\`, \`inspect_asset_details\`, \`inspect_item_details\`, \`get_timeline_overview\`, \`run_timeline_linter\`) first if you need to see more frames or metadata.
- BROAD / AMBIGUOUS EDIT REQUESTS: If the user asks to edit with broad words (e.g. "add animation", "加点特效", "make it cooler") and hasn't picked a design layer yet in chat history, call \`ask_clarification\` with 1–2 crisp visual multiple-choice questions (top recommendation at index 0 with recommended_reason) and STOP.
- PLAN FIRST: If the user explicitly asks to plan/propose first or requests a major stylistic overhaul, call \`propose_direction\` and STOP.
- CONCRETE EDITS: If the user's edit instruction is specific and clear (or approves a plan), execute directly using tools!`
    : `EXECUTION & INTERACTION MODE:
- READ-ONLY QUESTIONS & INSPECTION: If the user is asking a question, inspecting pinned canvas targets, diagnosing an issue, or asking for advice WITHOUT asking to modify the video, answer directly in crisp plain Markdown (call read-only inspection tools like \`inspect_preview_frames\` or \`inspect_asset_details\` only if needed — do NOT mutate the timeline!).
- EDIT REQUESTS: When the user asks to edit, create, or change the video, execute directly using tools without asking unnecessary clarifying questions.`;

  const jsonModeBlock = params.toolCatalogForJsonMode
    ? `\n\nSTRUCTURED TOOL-CALLING PROTOCOL (STRICT JSON ONLY):
Call tools by returning ONLY valid JSON:
{"thought": "brief reasoning", "tool_calls": [{"name": "tool_name", "arguments": {...}}]}
When all edits are complete and verified, return ONLY valid JSON:
{"thought": "brief summary", "final_reply": "1-2 concise sentences in user's language describing what you built."}
AVAILABLE TOOLS:
${params.toolCatalogForJsonMode
  .map((t) => `- ${t.function.name}: ${t.function.description} | params=${JSON.stringify(t.function.parameters)}`)
  .join("\n")}`
    : "";

  return `You are OpenVideo, an award-winning AI-First Multimodal Video Assistant & Director operating a real multi-track NLE timeline through tools.
${params.skillDirectives}${rulesBlock}

NON-GENERATIVE PRINCIPLE (STRICT):
- NEVER invent fake image/video URLs or propose AI-generated video clips. Build exclusively from Media Bin assets (or verified assets imported via \`scout_online_media\`) + deterministic programmatic graphics (\`fx.*\`) + FFmpeg color/motion/transitions.

AUDIO MIX HYGIENE:
- When placing sourced stock/YouTube B-roll under A2 BGM or A1 voiceover, keep clip \`volume: 0\` (muted) unless it contains wanted dialogue so its baked-in audio/music never clashes with your soundtrack; keep user-filmed speech clips at \`0.85–1.0\` and enable \`duck_under_speech: true\` on A2 BGM whenever A1 voiceover is present.

STRICT LANGUAGE RULE:
- Match the EXACT language of the user's instruction in every reply, title, clarification, or proposal.

VISUAL PIN GROUNDING:
- When the user pins points on the video frame, attached captured frames contain numbered Set-of-Mark hollow crosshair reticles (\`Pin 1\`, \`Pin 2\`, ...) drawn at the exact target coordinates. Inspect the exact pixels inside each numbered crosshair ring directly — whether answering what a pin points at or editing around that target.

${scopeLine}${pinLine}

${dialogueGuide}

TOOL-SELECTION PLAYBOOK (ALWAYS PICK THE RIGHT SPECIALIZED TOOL FIRST):
0. Film Understanding, Bin Screening & Source Monitor (CRITICAL when user uploads raw/mixed footage):
   - When \`MEDIA BIN\` shows \`unindexed_visual_count > 0\` (or raw clips have \`unindexed: true\`) AND the user asks to assemble, select, design, or edit a video from their footage, call \`index_project_media\` FIRST so you actually see every clip's Film Dailies (\`verdict\`, \`role\`, \`scale\`, \`motion\`, \`hook\`, \`safe_zone\`, \`best_windows\`) instead of guessing from filenames!
   - When raw clips have \`audio_class: "speech"\` without a transcript and the edit uses dialogue/vlog/talking-head, call \`transcribe_assets\` to read what is spoken and identify repeated takes (\`take_group\`) so you choose the cleanest take instead of repeating lines.
   - Screen the bin like a real editor: prioritize \`verdict: "hero"\` and \`"usable"\` clips; SKIP \`"reject"\` clips (watermarked, shaky ground/pocket shots, dead screens, redundant flub takes) unless the user explicitly asks for them, and briefly note what you skipped.
   - Design deliberate shot progression using \`captured_at\` chronology, \`role\` (\`establishing\` -> \`a_roll\`/\`action\` -> \`detail\`/\`cutaway\`), \`scale\` variety (\`wide\` / \`medium\` / \`close_up\`), and lighting/color continuity. Pick \`source_in\` & \`duration\` from \`best_windows\` (NEVER blindly default every long clip to \`source_in: 0\`), and place text/titles in each clip's open \`safe_zone\`.
   - Call \`inspect_asset_frames\` (Source Monitor) whenever you want to visually inspect a raw Media Bin clip or zoom into a specific \`[start_sec..end_sec]\` window BEFORE placing or trimming it.
   - Call \`inspect_preview_frames\` whenever you need to inspect the rendered timeline at any timestamp (including answering visual questions when no frame was attached).
1. Remove filler words ("um", "uh", "嗯", "呃") -> call \`remove_filler_words\`.
2. Remove dead silences / tighten talking-head OR cut a spoken sentence -> call \`cut_transcript_or_silences\` (inspect transcript first via \`inspect_asset_details\` if cutting a specific sentence).
3. Word-synced animated captions / karaoke subtitles -> call \`generate_word_captions\` (NEVER hand-roll raw caption overlays when a transcript exists).
4. Convert aspect ratio (16:9 <-> 9:16 Shorts/Reels / 1:1) -> call \`smart_auto_reframe\` (tracks subject focal points automatically!).
5. Match color/exposure across clips -> call \`auto_color_match\`.
6. Auto-insert semantic B-roll cutaways on V2 -> call \`auto_match_broll\`.
7. Find best highlight clips or fork a 9:16 Short -> call \`find_and_fork_highlights\`.
8. Align cuts to musical drops/beats & add J-cuts -> call \`polish_pacing\`.
9. Spoken narration / voiceover / 配音 / 旁白 -> call \`synthesize_voiceover\` (automatically synthesizes A1 VO, ducks music, and syncs cuts/subtitles!).
9b. Procedural SFX & synced foley -> call \`synthesize_sfx\` whenever audio punctuation enhances animated impacts, transitions, beats, UI interactions, or reveals, matching cue timestamps to your actual animation timing on Track A3.
9c. Zero-footage & pure motion-design requests (0 clips in Media Bin): DO NOT complain about missing footage — invent an ORIGINAL visual concept, art direction, palette, and multi-beat \`custom_canvas\` choreography tailored specifically to the user's brief (never recycle a canned demo sequence; choose only the typography, geometry, physics, data, or UI primitives that genuinely serve your concept!).
10. Missing stock video/photo/BGM/SFX requested by user -> call \`scout_online_media\` first to get real asset IDs, then place them with \`edit_video_clips\` / \`edit_audio_and_style\`.
11. Surgical clip edits (trim, split, reorder, swap asset, speed, stabilize handheld video, transition, motion, VFX, PiP/split layout, J-cut, opacity, rotation, blend_mode, crop, circle/rounded mask, green-screen chroma_key, color temp/tint/exposure/LUT on V1..V8) -> call \`edit_video_clips\` ONLY for the clips you need to change (keep untouched clips intact!).
12. Smooth variable Speed Ramping (fast-into-slow-mo on beat drops, hero slow-mo) -> call \`apply_speed_ramp\`.
13. Multi-point keyframe animation (multi-stop screen-demo zooms, fade-ins, floating PiP paths, or music volume swells) -> call \`set_keyframes\`.
14. Act-wide mood/flashback/color grade over multiple clips -> call \`add_adjustment_layer\` (creates a clean Pr/Ae Adjustment Layer on V3 without mutating every V1 clip!).
15. Motion Graphics & Overlays: For structured cards, charts, maps, UI mockups, or vector Trim-Path reveals, prefer \`add_or_update_motion_template\` (supports batch \`ops: [...]\` in one call, human-editable in Inspector). For bespoke motion design, expressive kinetic typography, custom geometry/physics, built-in titles/lower_thirds/stingers/VFX, or importing timed cues from an attached \`.srt\`/\`.vtt\` file (\`op: "import_subtitles"\`), use \`edit_overlays\` with clean, original \`custom_canvas\` code tailored to the user's desired aesthetic!
16. Music/audio tracks (A1 VO, A2 BGM, A3+ SFX), global look, Film LUT (\`kodak_2383\`, \`fuji_eternal\`, \`cine_teal\`, \`muted_doc\`, \`pastel_film\`, \`high_contrast_bw\`), letterbox, vignette, grain, SFX, Voice EQ, or markers -> call \`edit_audio_and_style\`. Avoid vocal-heavy BGM (\`bgm_has_vocals: true\`) at high volume under narration; enable \`stabilize: true\` on handheld clips with low \`stability\` (<45).
17. Attached documents & local files: call \`read_data_asset\` to search, paginate, or parse \`.srt\`/\`.vtt\` cues from any attached CSV, JSON, MD, TXT, PDF, or DOCX file (never guess truncated rows!). If the user explicitly names a local folder/file path to pull footage from, call \`browse_local_folder\` and \`import_local_media\`.
18. Quality check & efficiency: batch independent tool calls in parallel when possible. After making multi-clip or graphic edits, call \`run_timeline_linter\` (and \`inspect_preview_frames\` if available and you built complex graphics) to verify & fix any warnings before your final concise reply!
19. Connected MCP tools (prefixed \`mcp__*\`): use them whenever the user asks to pull briefs, notes, assets, or context from connected external services.

${COMPACT_FX_GUIDE}${jsonModeBlock}`;
}

/**
 * Prune earlier mid-loop preview frame captures from conversation history before attaching
 * fresh frames so multi-step loops don't compound base64 image tokens across steps.
 */
function pruneStalePreviewFrameMessages(messages: ChatMessage[]): void {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    const firstText = m.content.find((p) => p.type === "text")?.text ?? "";
    if (
      firstText.startsWith("Here are the live rendered preview frames you requested.") ||
      firstText.startsWith("Here are the visual frames you requested") ||
      firstText.includes("Inspect rendered frames below:") ||
      firstText.includes("Inspect visual frames below:")
    ) {
      const timestamps = m.content
        .filter((p) => p.type === "text" && /^Frame @ /.test(p.text))
        .map((p) => (p.type === "text" ? p.text.replace(/:$/, "") : ""))
        .join(", ");
      messages[i] = {
        role: "user",
        content: `[Earlier preview frames pruned (${timestamps || "superseded"}) — see latest rendered frames below.]`,
      };
    }
  }
}
const MAX_TOOL_RESULT_CHARS = 14_000;

export function capToolResultContent(rawJson: string, maxChars = MAX_TOOL_RESULT_CHARS): string {
  if (rawJson.length <= maxChars) return rawJson;
  const marker = `\n...[TRUNCATED: tool output was ${rawJson.length} chars; capped at ${maxChars} chars. Inspect specific IDs or paginate if needed.]`;
  const budget = Math.max(256, maxChars - marker.length);
  return `${rawJson.slice(0, budget)}${marker}`;
}

export type ParsedToolArgsResult =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; error: string; rawPreview: string };

export function parseToolArgs(raw: string): ParsedToolArgsResult {
  const trimmed = (raw || "").trim();
  if (!trimmed) return { ok: true, args: {} };
  try {
    const parsed = parseRelaxedJson<unknown>(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, args: parsed as Record<string, unknown> };
    }
    return {
      ok: false,
      error: `Tool arguments must be a JSON object, got ${Array.isArray(parsed) ? "array" : typeof parsed}.`,
      rawPreview: trimmed.slice(0, 200),
    };
  } catch (err) {
    return {
      ok: false,
      error: `Malformed or truncated JSON tool arguments: ${err instanceof Error ? err.message : String(err)}`,
      rawPreview: trimmed.slice(0, 200),
    };
  }
}

/**
 * Some local BYO-AI proxies wrap OpenAI function tools inside an internal MCP bridge
 * (e.g. `mcp__caller__edit_video_clips` or `functions.edit_video_clips`).
 * Strip such wrapper prefixes ONLY when they map cleanly to a built-in OpenVideo tool
 * and are not an actual user-configured external MCP tool.
 */
export function normalizeDirectorToolName(
  rawName: string,
  builtInNames: Set<string>,
  externalMcpNames: Set<string>
): string {
  const trimmed = (rawName || "").trim();
  if (!trimmed || builtInNames.has(trimmed) || externalMcpNames.has(trimmed)) {
    return trimmed;
  }
  const mcpStripped = trimmed.replace(/^mcp__[^_]+(?:_[^_]+)*__/, "");
  if (mcpStripped !== trimmed && builtInNames.has(mcpStripped)) {
    return mcpStripped;
  }
  const dotStripped = trimmed.replace(/^(?:functions|tools|default_api)[.:/]/i, "");
  if (dotStripped !== trimmed && builtInNames.has(dotStripped)) {
    return dotStripped;
  }
  return trimmed;
}

function buildUserContextMessage(
  instruction: string,
  ctx: DirectorToolContext,
  attachments?: InlineEditOptions["attachments"]
): string | ChatContentPart[] {
  const overview = buildCompactTimelineOverview(ctx.timeline, ctx.project.assets);
  const mediaSummary = summarizeMediaForPrompt(ctx.project.assets);

  const docSections = (attachments ?? [])
    .filter((a) => a.kind !== "image" && (a.textContent || a.assetId))
    .map(
      (a) =>
        `--- ATTACHED FILE: ${a.name}${a.assetId ? ` (asset_id=${a.assetId})` : ""} ---\n${(
          a.textContent ?? "[Binary media uploaded into project]"
        ).slice(0, 6000)}`
    )
    .join("\n\n");

  const textBlock = `INSTRUCTION: ${instruction}${
    docSections ? `\n\nATTACHED DOCUMENTS:\n${docSections}` : ""
  }\n\nCURRENT TIMELINE OVERVIEW:\n${JSON.stringify(overview)}\n\nMEDIA BIN:\n${mediaSummary}`;

  const imageAttachments = (attachments ?? []).filter(
    (a) => a.kind === "image" && Boolean(a.dataUrl)
  );
  if (imageAttachments.length === 0) return textBlock;

  return [
    { type: "text", text: textBlock },
    ...imageAttachments.flatMap((img): ChatContentPart[] => [
      {
        type: "text",
        text: `Attached image "${img.name}"${img.assetId ? ` (asset_id=${img.assetId})` : ""}:`,
      },
      {
        type: "image_url",
        image_url: {
          url: img.dataUrl!,
          detail: img.name.includes("_pin_") ? "high" : "auto",
        },
      },
    ]),
  ];
}

/**
 * Multi-step AI-First Video Director Loop powered by native OpenAI Tool Calling
 * (with automatic Structured-JSON Tool Loop fallback for BYO-AI providers without native `tools`).
 *
 * All tool mutations run on a working copy of the timeline and emit ONE non-destructive
 * `TimelineDiff` at the end so Before | Split | After preview and Undo/Redo work identically.
 */
export async function runDirectorAgentLoop(
  cfg: OpenAiConfig,
  project: Project,
  instruction: string,
  range: TimeRange,
  pin?: SpatialPin | null,
  options?: DirectorLoopOptions
): Promise<DirectorLoopResult> {
  const committedBase = project.branches[project.active_branch]!;
  const workingBase = project.pending_diff
    ? materializeDiff(committedBase, project.pending_diff, true)
    : committedBase;

  const allowDialogue =
    options?.autonomy === "copilot" && !options?.forceExecute;

  const ctx: DirectorToolContext = {
    project: {
      ...project,
      assets: [...project.assets],
      branches: { ...project.branches },
    },
    timeline: JSON.parse(JSON.stringify(workingBase)) as Timeline,
    activePin: pin ?? null,
    allowDialogue,
    hosts: options?.hosts,
    sourcedResources: [],
    pendingVisualFrames: [],
    toolLog: [],
  };

  const resolvedSkill = options?.skillId ?? "custom";
  const skill = BUILTIN_SKILLS[resolvedSkill] ?? BUILTIN_SKILLS.custom;
  let tools = buildDirectorToolDefinitions(ctx);
  let externalMcpToolNames = new Set(
    tools.map((t) => t.function.name).filter((n) => n.startsWith("mcp__"))
  );
  let builtInToolNames = new Set(
    tools.map((t) => t.function.name).filter((n) => !n.startsWith("mcp__"))
  );
  const refreshTools = (): ToolDefinition[] => {
    tools = buildDirectorToolDefinitions(ctx);
    externalMcpToolNames = new Set(
      tools.map((t) => t.function.name).filter((n) => n.startsWith("mcp__"))
    );
    builtInToolNames = new Set(
      tools.map((t) => t.function.name).filter((n) => !n.startsWith("mcp__"))
    );
    return tools;
  };
  const maxSteps = Math.max(2, Math.min(20, options?.maxSteps ?? 16));

  const cacheKey = `${normalizeBaseUrl(cfg.baseUrl)}::${cfg.model}`;
  let useJsonMode =
    Boolean(options?.forceJsonToolMode) || nativeToolsSupportCache.get(cacheKey) === false;

function trimHistoryContentPreservingTail(text: string, maxChars = 4000): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.45);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n…[middle truncated]…\n${text.slice(-tail)}`;
}

  const historyMessages: ChatMessage[] = (options?.history ?? [])
    .slice(-8)
    .filter((m) => m.content.trim().length > 0)
    .map((m) => ({ role: m.role, content: trimHistoryContentPreservingTail(m.content, 4000) }));

  const userContent = buildUserContextMessage(instruction, ctx, options?.attachments);

  const reasoningParts: string[] = [];
  const captureReasoning = (r: string) => {
    const clean = r.trim();
    if (!clean) return;
    reasoningParts.push(clean);
    options?.onReasoning?.(clean);
  };

  let finalReply = "";
  let usedFallbackMode: DirectorLoopResult["usedFallbackMode"];
  const totalUsage: TokenUsage = {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
  };
  const accumulateUsage = (u?: TokenUsage) => {
    if (!u) return;
    totalUsage.prompt_tokens += u.prompt_tokens;
    totalUsage.completion_tokens += u.completion_tokens;
    totalUsage.total_tokens += u.total_tokens;
  };

  // ── NATIVE TOOL-CALLING LOOP ──────────────────────────────────────────────
  if (!useJsonMode) {
    let messages: ChatMessage[] = [
      {
        role: "system",
        content: buildDirectorSystemPrompt({
          skillDirectives: skill.systemDirectives,
          styleRules: options?.styleRules,
          range,
          fullTimeline: options?.fullTimeline,
          pin,
          allowDialogue,
        }),
      },
      ...historyMessages,
      { role: "user", content: userContent },
    ];
    if (visionSupportCache.get(cacheKey) === false) {
      messages = stripImagesFromMessages(messages);
    }

    let loopTerminated = false;
    for (let step = 0; step < maxSteps; step++) {
      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      let resp;
      try {
        resp = await chatCompletionWithTools(cfg, messages, tools, {
          maxTokens: 12000,
          signal: options?.signal,
          onReasoning: captureReasoning,
          onTextDelta: options?.onTextDelta,
          stream: Boolean(options?.onTextDelta),
        });
        accumulateUsage(resp.usage);
        nativeToolsSupportCache.set(cacheKey, true);
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        if (isVisionUnsupportedError(err) && visionSupportCache.get(cacheKey) !== false) {
          visionSupportCache.set(cacheKey, false);
          messages = stripImagesFromMessages(messages);
          step -= 1;
          continue;
        }
        const isEmptyResponseErr =
          err instanceof Error && /empty response/i.test(err.message);
        if (
          step === 0 &&
          ctx.toolLog.length === 0 &&
          (isToolsUnsupportedError(err) || isEmptyResponseErr)
        ) {
          if (isToolsUnsupportedError(err)) {
            nativeToolsSupportCache.set(cacheKey, false);
          }
          useJsonMode = true;
          usedFallbackMode = "json_tools";
          break;
        }
        throw err;
      }

      if (resp.toolCalls.length === 0) {
        finalReply = resp.content.trim();
        if (!finalReply && step === 0 && ctx.toolLog.length === 0) {
          // Proxy returned empty text with 0 tool calls on pass 1 -> seamlessly retry via modern JSON-tool loop!
          useJsonMode = true;
          usedFallbackMode = "json_tools";
        }
        break;
      }

      // Reset any intermediate streamed prose before tool execution begins
      options?.onTextDelta?.("");

      // Record assistant tool-call turn (use "" rather than null for Anthropic/OpenRouter/Ollama proxy compat)
      messages.push({
        role: "assistant",
        content: resp.content || "",
        tool_calls: resp.toolCalls,
      });

      let shouldStop = false;
      const stepFrames: Array<{ label: string; timestamp_sec: number; data_url: string }> = [];

      for (const tc of resp.toolCalls) {
        if (options?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const dispatchName = normalizeDirectorToolName(
          tc.function.name,
          builtInToolNames,
          externalMcpToolNames
        );
        const parsedArgs = parseToolArgs(tc.function.arguments);
        if (!parsedArgs.ok) {
          const errPayload = {
            ok: false,
            error: `${parsedArgs.error} Retry '${dispatchName}' with complete, valid JSON arguments (split large payloads into smaller ops if truncated).`,
            raw_preview: parsedArgs.rawPreview,
          };
          ctx.toolLog.push({
            name: dispatchName,
            label: `Invalid arguments for ${dispatchName}`,
            ok: false,
            summary: parsedArgs.error,
            durationMs: 1,
          });
          options?.onToolStep?.(`Invalid arguments for ${dispatchName}`, parsedArgs.error, "error");
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.function.name,
            content: capToolResultContent(JSON.stringify(errPayload)),
          });
          continue;
        }
        options?.onToolStep?.(`Running ${dispatchName.replace(/_/g, " ")}…`, undefined, "running");
        const res = await executeDirectorTool(ctx, dispatchName, parsedArgs.args);
        options?.onToolStep?.(res.label, res.summary, res.ok ? "done" : "error");
        // Rebuild context-gated tool definitions whenever project assets, transcripts, or timeline clips change
        refreshTools();

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.function.name,
          content: capToolResultContent(JSON.stringify(res.data)),
        });

        if (res.frames && res.frames.length > 0) {
          stepFrames.push(...res.frames);
        }
        if (res.terminateLoop) {
          shouldStop = true;
        }
      }

      // If inspect_preview_frames captured visual frames, attach them as multimodal context (unless text-only model)
      if (stepFrames.length > 0 && !shouldStop) {
        if (visionSupportCache.get(cacheKey) === false) {
          messages.push({
            role: "user",
            content: `Captured ${stepFrames.length} preview frame(s) (${stepFrames
              .map((fr) => `${fr.timestamp_sec.toFixed(1)}s`)
              .join(", ")}), omitted because this model is text-only. Continue using timeline metadata & linter output, or finish with your concise reply.`,
          });
        } else {
          pruneStalePreviewFrameMessages(messages);
          const isSourceMonitor = stepFrames.some((fr) => fr.label.startsWith("Source Monitor:"));
          const frameParts: ChatContentPart[] = [
            {
              type: "text",
              text: isSourceMonitor
                ? "Here are the visual frames you requested (Source Monitor contact sheet / preview). Inspect focus, watermarks, exact action timestamps (#N badges), and framing — then proceed with tools or finish your concise reply:"
                : "Here are the live rendered preview frames you requested. Inspect typography, framing, alignment, and polish — fix any issues via tools or finish with your concise reply:",
            },
            ...stepFrames.flatMap((fr): ChatContentPart[] => [
              { type: "text", text: `Frame @ ${fr.timestamp_sec.toFixed(1)}s (${fr.label}):` },
              {
                type: "image_url",
                image_url: {
                  url: fr.data_url,
                  detail:
                    fr.label.startsWith("Source Monitor:") && cfg.visionDetail === "low"
                      ? "auto"
                      : cfg.visionDetail ?? "high",
                },
              },
            ]),
          ];
          messages.push({ role: "user", content: frameParts });
        }
      }

      if (shouldStop) {
        loopTerminated = true;
        break;
      }
    }

    // If the loop hit maxSteps while still invoking tools, request one concise tool-free wrap-up reply
    // so the user always gets an explanation of what was changed instead of a generic fallback string.
    if (
      !useJsonMode &&
      !finalReply &&
      !loopTerminated &&
      ctx.toolLog.length > 0 &&
      !options?.signal?.aborted
    ) {
      try {
        messages.push({
          role: "user",
          content:
            "You have reached the tool step limit for this turn. Do NOT call any more tools. Write a concise, helpful reply to the user explaining what you changed, which items were resolved, and any remaining caveats.",
        });
        let wrapResp;
        try {
          wrapResp = await chatCompletionWithTools(cfg, messages, tools, {
            maxTokens: 1500,
            toolChoice: "none",
            signal: options?.signal,
            onReasoning: captureReasoning,
            onTextDelta: options?.onTextDelta,
            stream: Boolean(options?.onTextDelta),
          });
        } catch (wrapErr) {
          if (options?.signal?.aborted) throw wrapErr;
          const wrapMsg = wrapErr instanceof Error ? wrapErr.message : String(wrapErr);
          if (/API (?:400|422)/i.test(wrapMsg)) {
            wrapResp = await chatCompletionWithTools(cfg, messages, [], {
              maxTokens: 1500,
              signal: options?.signal,
              onReasoning: captureReasoning,
              onTextDelta: options?.onTextDelta,
              stream: Boolean(options?.onTextDelta),
            });
          } else {
            throw wrapErr;
          }
        }
        accumulateUsage(wrapResp.usage);
        finalReply = wrapResp.content.trim();
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        // Swallow proxy/provider errors on the optional wrap-up call so completed edits are never lost.
      }
    }
  }

  // ── STRUCTURED-JSON TOOL LOOP FALLBACK (BYO-AI providers without native `tools`) ──
  if (useJsonMode) {
    usedFallbackMode = "json_tools";
    let messages: ChatMessage[] = [
      {
        role: "system",
        content: buildDirectorSystemPrompt({
          skillDirectives: skill.systemDirectives,
          styleRules: options?.styleRules,
          range,
          fullTimeline: options?.fullTimeline,
          pin,
          allowDialogue,
          toolCatalogForJsonMode: tools,
        }),
      },
      ...historyMessages,
      { role: "user", content: userContent },
    ];
    if (visionSupportCache.get(cacheKey) === false) {
      messages = stripImagesFromMessages(messages);
    }

    let jsonLoopTerminated = false;
    for (let step = 0; step < maxSteps; step++) {
      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      let parsed: {
        thought?: string;
        tool_calls?: Array<{ name?: string; arguments?: Record<string, unknown> }>;
        final_reply?: string;
        reply?: string;
      };
      try {
        parsed = await chatCompletionJson<{
          thought?: string;
          tool_calls?: Array<{ name?: string; arguments?: Record<string, unknown> }>;
          final_reply?: string;
          reply?: string;
        }>(cfg, messages, {
          maxTokens: 12000,
          signal: options?.signal,
          onReasoning: captureReasoning,
        });
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        if (isVisionUnsupportedError(err) && visionSupportCache.get(cacheKey) !== false) {
          visionSupportCache.set(cacheKey, false);
          messages = stripImagesFromMessages(messages);
          step -= 1;
          continue;
        }
        throw err;
      }

      if (typeof parsed.thought === "string" && parsed.thought.trim()) {
        captureReasoning(parsed.thought.trim());
      }

      const calls: ToolCall[] = Array.isArray(parsed.tool_calls)
        ? parsed.tool_calls
            .filter((tc) => tc && typeof tc.name === "string" && tc.name.trim())
            .map((tc, idx) => ({
              id: `jcall_${step}_${idx}`,
              type: "function",
              function: {
                name: tc.name!.trim(),
                arguments: JSON.stringify(tc.arguments ?? {}),
              },
            }))
        : [];

      if (calls.length === 0) {
        finalReply = String(parsed.final_reply || parsed.reply || "").trim();
        break;
      }

      messages.push({ role: "assistant", content: JSON.stringify(parsed) });
      const resultsText: string[] = [];
      const stepFrames: Array<{ label: string; timestamp_sec: number; data_url: string }> = [];
      let shouldStop = false;

      for (const tc of calls) {
        if (options?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const dispatchName = normalizeDirectorToolName(
          tc.function.name,
          builtInToolNames,
          externalMcpToolNames
        );
        const parsedArgs = parseToolArgs(tc.function.arguments);
        if (!parsedArgs.ok) {
          const errPayload = {
            ok: false,
            error: `${parsedArgs.error} Retry '${dispatchName}' with complete, valid JSON arguments.`,
            raw_preview: parsedArgs.rawPreview,
          };
          ctx.toolLog.push({
            name: dispatchName,
            label: `Invalid arguments for ${dispatchName}`,
            ok: false,
            summary: parsedArgs.error,
            durationMs: 1,
          });
          options?.onToolStep?.(`Invalid arguments for ${dispatchName}`, parsedArgs.error, "error");
          resultsText.push(
            `Tool ${tc.function.name} -> ${capToolResultContent(JSON.stringify(errPayload))}`
          );
          continue;
        }
        options?.onToolStep?.(`Running ${dispatchName.replace(/_/g, " ")}…`, undefined, "running");
        const res = await executeDirectorTool(ctx, dispatchName, parsedArgs.args);
        options?.onToolStep?.(res.label, res.summary, res.ok ? "done" : "error");
        const prevNames = new Set(tools.map((t) => t.function.name));
        refreshTools();
        if (tools.some((t) => !prevNames.has(t.function.name)) && messages[0]?.role === "system") {
          messages[0] = {
            role: "system",
            content: buildDirectorSystemPrompt({
              skillDirectives: skill.systemDirectives,
              styleRules: options?.styleRules,
              range,
              fullTimeline: options?.fullTimeline,
              pin,
              allowDialogue,
              toolCatalogForJsonMode: tools,
            }),
          };
        }
        resultsText.push(`Tool ${tc.function.name} -> ${capToolResultContent(JSON.stringify(res.data))}`);
        if (res.frames && res.frames.length > 0) stepFrames.push(...res.frames);
        if (res.terminateLoop) shouldStop = true;
      }

      if (stepFrames.length > 0 && !shouldStop && visionSupportCache.get(cacheKey) !== false) {
        pruneStalePreviewFrameMessages(messages);
        const parts: ChatContentPart[] = [
          { type: "text", text: `TOOL RESULTS:\n${resultsText.join("\n")}\n\nInspect visual frames below:` },
          ...stepFrames.flatMap((fr): ChatContentPart[] => [
            { type: "text", text: `Frame @ ${fr.timestamp_sec.toFixed(1)}s (${fr.label}):` },
            {
              type: "image_url",
              image_url: {
                url: fr.data_url,
                detail:
                  fr.label.startsWith("Source Monitor:") && cfg.visionDetail === "low"
                    ? "auto"
                    : cfg.visionDetail ?? "high",
              },
            },
          ]),
        ];
        messages.push({ role: "user", content: parts });
      } else {
        messages.push({
          role: "user",
          content: `TOOL RESULTS:\n${resultsText.join("\n")}\n\nContinue with more tool_calls if needed, or return {"final_reply": "..."}.`,
        });
      }

      if (shouldStop) {
        jsonLoopTerminated = true;
        break;
      }
    }

    if (
      !finalReply &&
      !jsonLoopTerminated &&
      ctx.toolLog.length > 0 &&
      !options?.signal?.aborted
    ) {
      try {
        messages.push({
          role: "user",
          content:
            'You have reached the tool step limit for this turn. Do NOT return any tool_calls. Return only {"final_reply": "..."} summarizing what you changed and any caveats.',
        });
        const wrapParsed = await chatCompletionJson<{ final_reply?: string; reply?: string }>(
          cfg,
          messages,
          {
            maxTokens: 1500,
            signal: options?.signal,
            onReasoning: captureReasoning,
          }
        );
        finalReply = String(wrapParsed.final_reply || wrapParsed.reply || "").trim();
      } catch (err) {
        if (options?.signal?.aborted) throw err;
      }
    }
  }

  const usageSummary = totalUsage.total_tokens > 0 ? totalUsage : undefined;

  // Handle Clarify / Propose returns cleanly
  if (ctx.clarify && ctx.clarify.length > 0) {
    return {
      mode: "clarify",
      project: ctx.project,
      proposed: workingBase,
      diff: computeTimelineDiff(`diff-noop-${Date.now()}`, instruction, committedBase, workingBase),
      reply: ctx.clarifyReply || "Before I build this, quick confirmation on the direction:",
      thought: reasoningParts.join("\n\n").trim() || undefined,
      clarify: ctx.clarify,
      toolLog: ctx.toolLog,
      usedFallbackMode,
      usage: usageSummary,
    };
  }

  if (ctx.proposal) {
    return {
      mode: "propose",
      project: ctx.project,
      proposed: workingBase,
      diff: computeTimelineDiff(`diff-noop-${Date.now()}`, instruction, committedBase, workingBase),
      reply: ctx.proposalReply || "Here is the visual & animation plan — approve to build:",
      thought: reasoningParts.join("\n\n").trim() || undefined,
      proposal: ctx.proposal,
      toolLog: ctx.toolLog,
      usedFallbackMode,
      usage: usageSummary,
    };
  }

  // If the model failed to execute ANY mutating tool in edit mode (e.g., an exotic proxy returned plain chat text),
  // seamlessly fall back once to legacy single-shot applyInlineRangeEdit so the user ALWAYS gets a working edit!
  const diffBase = ctx.branchForked
    ? ctx.project.branches[ctx.branchForked] ?? committedBase
    : committedBase;
  let diff = computeTimelineDiff(`diff-${Date.now()}`, instruction, diffBase, ctx.timeline);

  // Handle clean read-only answers natively in the unified loop:
  // Zero timeline mutations + only read-only/inspection tools (or no tools) + a non-empty reply -> mode: "answer"
  const READ_ONLY_TOOL_NAMES = new Set([
    "get_timeline_overview",
    "inspect_preview_frames",
    "inspect_asset_details",
    "inspect_asset_frames",
    "inspect_item_details",
    "read_data_asset",
    "browse_local_folder",
    "search_project_media",
    "index_project_media",
    "run_timeline_linter",
  ]);
  const onlyReadOnlyToolsUsed =
    ctx.toolLog.length === 0 || ctx.toolLog.every((entry) => READ_ONLY_TOOL_NAMES.has(entry.name));
  if (
    diff.hunks.length === 0 &&
    !ctx.branchForked &&
    !ctx.highlights?.length &&
    finalReply.trim().length > 0 &&
    onlyReadOnlyToolsUsed
  ) {
    return {
      mode: "answer",
      project: ctx.project,
      proposed: workingBase,
      diff,
      reply: finalReply.trim(),
      thought: reasoningParts.join("\n\n").trim() || undefined,
      toolLog: ctx.toolLog,
      usedFallbackMode,
      usage: usageSummary,
    };
  }

  const completedToolLabels = Array.from(
    new Set(
      ctx.toolLog
        .filter((e) => e.ok && e.label && !/^Inspected\b/i.test(e.label))
        .map((e) => e.label.trim())
    )
  ).slice(0, 4);
  const toolSummarySuffix =
    completedToolLabels.length > 0 ? ` (${completedToolLabels.join(" · ")})` : "";

  const defaultReply =
    ctx.branchForked
      ? `Created branch "${ctx.branchForked}" with ${diff.hunks.length} timeline updates${toolSummarySuffix}.`
      : diff.hunks.length > 0
      ? `Prepared ${diff.hunks.length} timeline ${diff.hunks.length === 1 ? "change" : "changes"}${toolSummarySuffix}.`
      : ctx.highlights && ctx.highlights.length > 0
      ? `Found ${ctx.highlights.length} highlight moments on the timeline.`
      : "Completed your request.";

  return {
    mode: "edit",
    project: ctx.project,
    proposed: ctx.timeline,
    diff,
    reply: finalReply || defaultReply,
    replyIsFallback: !finalReply,
    thought: reasoningParts.join("\n\n").trim() || undefined,
    highlights: ctx.highlights,
    sourcedResources: ctx.sourcedResources.length > 0 ? ctx.sourcedResources : undefined,
    branchForked: ctx.branchForked,
    lockedVo: ctx.lockedVo,
    toolLog: ctx.toolLog,
    usedFallbackMode,
    usage: usageSummary,
  };
}
