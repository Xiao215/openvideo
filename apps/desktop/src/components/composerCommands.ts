import type { MediaAsset, Timeline } from "@video-editor/shared";

export type SlashCategory = "mode" | "video" | "studio";

export interface SlashCommandDef {
  command: string; // e.g. "/review"
  label: string;
  description: string;
  category: SlashCategory;
  /** Executes immediately without needing extra arguments */
  instant?: boolean;
  /** Optional usage hint shown on the right, e.g. "[idea]" */
  argHint?: string;
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    command: "/plan",
    label: "Plan Mode",
    description: "Propose creative direction & clarify before editing",
    category: "mode",
    instant: true,
    argHint: "[direction]",
  },
  {
    command: "/turbo",
    label: "Turbo Mode",
    description: "Skip questions and build the edit immediately",
    category: "mode",
    instant: true,
    argHint: "[direction]",
  },
  {
    command: "/review",
    label: "Visual Review",
    description: "Render & inspect frames with the 5-axis Visual Critic",
    category: "video",
    instant: true,
  },
  {
    command: "/see",
    label: "Analyze Media",
    description: "Re-scan & visually caption unanalyzed clips and photos",
    category: "video",
    instant: true,
  },
  {
    command: "/voiceover",
    label: "Voiceover (TTS)",
    description: "Synthesize narration onto A1 VO with auto-ducking",
    category: "video",
    argHint: "[script or tone]",
  },
  {
    command: "/captions",
    label: "Auto-Captions",
    description: "Generate word-synced animated captions (pop / clean / cinema)",
    category: "video",
    instant: true,
    argHint: "[pop|clean|cinema]",
  },
  {
    command: "/reframe",
    label: "Auto-Reframe 9:16",
    description: "Fork a subject-centered vertical 9:16 Shorts/Reels cut",
    category: "video",
    instant: true,
  },
  {
    command: "/broll",
    label: "Match B-Roll",
    description: "Auto-layer matching visual B-roll cutaways on V2",
    category: "video",
    instant: true,
  },
  {
    command: "/highlights",
    label: "Find Highlights",
    description: "Extract the top 2–3 short-form highlight moments",
    category: "video",
    instant: true,
  },
  {
    command: "/colormatch",
    label: "Color Match",
    description: "Normalize exposure, contrast & saturation across clips",
    category: "video",
    instant: true,
  },
  {
    command: "/credits",
    label: "Add Source Credits",
    description: "Add clean corner citations for online footage & music",
    category: "video",
    instant: true,
  },
  {
    command: "/stinger",
    label: "Transition Stingers",
    description: "Add motion stinger bridges & Sound FX between acts",
    category: "video",
    argHint: "[style]",
  },
  {
    command: "/map",
    label: "Animated Map",
    description: "Add a real-tile route or tactical map graphic overlay",
    category: "video",
    argHint: "[location or route]",
  },
  {
    command: "/title",
    label: "Kinetic Title",
    description: "Design an animated opening title or chapter graphic",
    category: "video",
    argHint: "[headline]",
  },
  {
    command: "/template",
    label: "Motion Template",
    description: "Insert an editable template (Chapter Card, Chart, Map, Bento, Vector)",
    category: "video",
    argHint: "[type & topic]",
  },
  {
    command: "/ramp",
    label: "Speed Ramp",
    description: "Apply a smooth beat-drop or hero slow-mo speed ramp",
    category: "video",
    argHint: "[beat drop | hero slow-mo]",
  },
  {
    command: "/lut",
    label: "Film LUT / Grade",
    description: "Apply a cinematic Film LUT or Adjustment Layer grade",
    category: "video",
    argHint: "[kodak | fuji | teal | bw]",
  },
  {
    command: "/localize",
    label: "Localize & Dub",
    description: "Fork a localized branch with translated titles, voiceover & captions",
    category: "video",
    argHint: "[lang, e.g. en / ja / es]",
  },
  {
    command: "/besttakes",
    label: "Best-Take Cut",
    description: "Cluster repeated takes by transcript and assemble the strongest takes",
    category: "video",
    instant: true,
  },
  {
    command: "/blueprint",
    label: "Style Blueprint",
    description: "Extract pacing, palette & rhythm DNA from a reference video",
    category: "video",
    argHint: "[local video path or 'list']",
  },
  {
    command: "/redact",
    label: "Privacy Blur",
    description: "Detect and apply editable, trackable privacy blur regions",
    category: "video",
    argHint: "[faces / plates / api keys]",
  },
  {
    command: "/branch",
    label: "New Branch",
    description: "Fork a new timeline version (e.g. vertical 9:16)",
    category: "studio",
    instant: true,
    argHint: "[name]",
  },
  {
    command: "/export",
    label: "Export Video",
    description: "Open the MP4 / XML export dialog",
    category: "studio",
    instant: true,
  },
  {
    command: "/undo",
    label: "Undo Edit",
    description: "Revert the last timeline change",
    category: "studio",
    instant: true,
  },
  {
    command: "/settings",
    label: "Studio Settings",
    description: "Open unified Studio Settings (⌘,)",
    category: "studio",
    instant: true,
  },
  {
    command: "/model",
    label: "AI Model",
    description: "Configure OpenAI-compatible provider & model",
    category: "studio",
    instant: true,
  },
  {
    command: "/compact",
    label: "Compact Chat",
    description: "Summarize conversation into a clean context checkpoint",
    category: "studio",
    instant: true,
  },
  {
    command: "/clear",
    label: "Clear Chat",
    description: "Start a fresh conversation thread (keeps timeline)",
    category: "studio",
    instant: true,
  },
];

export interface MentionItem {
  id: string;
  token: string;
  label: string;
  meta: string;
  group: "context" | "clip" | "overlay" | "asset";
  searchKey: string;
  thumbPath?: string;
}

export interface ActiveTrigger {
  kind: "slash" | "mention";
  query: string;
  start: number;
  end: number;
}

export function formatMentionTime(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const totalTenths = Math.round(safe * 10);
  const mins = Math.floor(totalTenths / 600);
  const remTenths = totalTenths - mins * 600;
  const remSec = (remTenths / 10).toFixed(1).padStart(4, "0");
  return `${String(mins).padStart(2, "0")}:${remSec}`;
}

/**
 * Detect whether the cursor is currently typing a `/command` or `@mention` token.
 */
export function detectActiveTrigger(value: string, caret: number): ActiveTrigger | null {
  const safeCaret = Math.max(0, Math.min(value.length, caret));
  const before = value.slice(0, safeCaret);

  // Slash command: only trigger at start of prompt (after optional leading whitespace)
  const slashMatch = before.match(/^(\s*)\/([a-z0-9_-]*)$/i);
  if (slashMatch) {
    const start = slashMatch[1]!.length;
    return {
      kind: "slash",
      query: (slashMatch[2] || "").toLowerCase(),
      start,
      end: safeCaret,
    };
  }

  // @ mention: anywhere at start or preceded by whitespace / open paren / bracket
  const mentionMatch = before.match(/(?:^|[\s([{"'])(@([^\s@]*))$/);
  if (mentionMatch) {
    const fullToken = mentionMatch[1]!;
    const query = (mentionMatch[2] || "").toLowerCase();
    const start = safeCaret - fullToken.length;
    return {
      kind: "mention",
      query,
      start,
      end: safeCaret,
    };
  }

  return null;
}

export function replaceTriggerToken(
  value: string,
  trigger: ActiveTrigger,
  replacement: string
): { nextValue: string; nextCaret: number } {
  const before = value.slice(0, trigger.start);
  const after = value.slice(trigger.end);
  const needsTrailingSpace = !replacement.endsWith(" ") && !after.startsWith(" ");
  const inserted = needsTrailingSpace ? `${replacement} ` : replacement;
  return {
    nextValue: `${before}${inserted}${after}`,
    nextCaret: before.length + inserted.length,
  };
}

export function filterSlashCommands(query: string): SlashCommandDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter((c) => {
    const name = c.command.slice(1).toLowerCase();
    return (
      name.includes(q) ||
      c.label.toLowerCase().includes(q) ||
      c.description.toLowerCase().includes(q)
    );
  }).sort((a, b) => {
    const aStarts = a.command.slice(1).toLowerCase().startsWith(q) ? 0 : 1;
    const bStarts = b.command.slice(1).toLowerCase().startsWith(q) ? 0 : 1;
    return aStarts - bStarts;
  });
}

export function buildMentionItems(
  assets: MediaAsset[],
  timeline: Timeline | null,
  currentTime: number,
  selectedClipId: string | null
): MentionItem[] {
  const items: MentionItem[] = [];
  const timeStr = formatMentionTime(currentTime);

  items.push({
    id: "ctx-now",
    token: `@${timeStr}`,
    label: `@now · ${timeStr}`,
    meta: "Playhead",
    group: "context",
    searchKey: `now playhead time ${timeStr}`,
  });

  if (selectedClipId && timeline) {
    const selClip = timeline.video_clips.find((c) => c.id === selectedClipId);
    if (selClip) {
      const endSec = selClip.timeline_start + selClip.duration;
      items.push({
        id: "ctx-selected",
        token: `@${selClip.id}`,
        label: `@selected · ${selClip.label || selClip.id}`,
        meta: `${formatMentionTime(selClip.timeline_start)}–${formatMentionTime(endSec)}`,
        group: "context",
        searchKey: `selected ${selClip.id} ${selClip.label || ""}`,
      });
    }
  }

  if (timeline) {
    for (const c of timeline.video_clips.slice(0, 16)) {
      const endSec = c.timeline_start + c.duration;
      const asset = assets.find((a) => a.id === c.asset_id);
      items.push({
        id: `clip-${c.id}`,
        token: `@${c.id}`,
        label: `@${c.id} · ${c.label || asset?.filename || "Clip"}`,
        meta: `${formatMentionTime(c.timeline_start)}–${formatMentionTime(endSec)}`,
        group: "clip",
        searchKey: `clip ${c.id} ${c.label || ""} ${asset?.filename || ""}`,
        thumbPath: asset?.thumb_path || undefined,
      });
    }

    for (const ov of timeline.overlays.slice(0, 16)) {
      const endSec = ov.timeline_start + ov.duration;
      const previewText = (ov.text || ov.kind || "Graphic").slice(0, 28);
      items.push({
        id: `ov-${ov.id}`,
        token: `@${ov.id}`,
        label: `@${ov.id} · ${previewText}`,
        meta: `FX · ${formatMentionTime(ov.timeline_start)}–${formatMentionTime(endSec)}`,
        group: "overlay",
        searchKey: `overlay fx graphic ${ov.id} ${ov.text || ""} ${ov.kind}`,
      });
    }
  }

  for (const a of assets.slice(0, 24)) {
    items.push({
      id: `asset-${a.id}`,
      token: `@${a.id} (${a.filename})`,
      label: `@${a.id} · ${a.filename}`,
      meta: a.kind,
      group: "asset",
      searchKey: `asset media ${a.id} ${a.filename} ${a.kind}`,
      thumbPath: a.thumb_path || undefined,
    });
  }

  return items;
}

export function filterMentionItems(items: MentionItem[], query: string): MentionItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 12);
  return items
    .filter((it) => it.searchKey.toLowerCase().includes(q) || it.token.toLowerCase().includes(q))
    .slice(0, 12);
}

/**
 * Expand prompt-assisted slash commands (`/voiceover`, `/stinger`, `/map`, `/title`)
 * into clear natural-language directions for the Video Director.
 */
export function expandPromptSlashCommand(command: string, args: string): string | null {
  const rest = args.trim();
  switch (command) {
    case "/voiceover":
      return rest
        ? `Write and synthesize a tight spoken voiceover narration onto track A1 VO with automatic music ducking: ${rest}`
        : "Write and synthesize a crisp, engaging spoken voiceover narration synced to the timeline on track A1 VO with automatic music ducking.";
    case "/stinger":
      return rest
        ? `Add expressive transition stinger bridges and synchronized Sound FX between acts: ${rest}`
        : "Add sleek motion transition stingers and subtle Sound FX between the major acts of this video.";
    case "/map":
      return rest
        ? `Create an animated map graphic using real map tiles (geo) and clean route/marker callouts for: ${rest}`
        : "Create an animated map graphic overlay using real map tiles with crisp route paths and location pins matching this video.";
    case "/title":
      return rest
        ? `Design a high-craft kinetic title / chapter motion graphic: ${rest}`
        : "Design a crisp, high-craft kinetic opening title animation that fits the mood and pacing of this video.";
    case "/template":
      return rest
        ? `Insert an editable Motion Template using add_or_update_motion_template: ${rest}`
        : "Insert a fitting editable Motion Template (such as a Chapter Card, Comparison Bars, Map Route, or Vector Trim-Path) using add_or_update_motion_template.";
    case "/ramp":
      return rest
        ? `Apply a smooth variable speed ramp using apply_speed_ramp: ${rest}`
        : "Apply a smooth beat-drop speed ramp to the most dynamic clip on the timeline using apply_speed_ramp.";
    case "/lut":
      return rest
        ? `Apply a cinematic Film LUT or Adjustment Layer color grade: ${rest}`
        : "Apply a cohesive Film LUT (such as Kodak 2383 or Fuji Eternal) that elevates the mood of this footage.";
    case "/localize":
      return rest
        ? `Use localize_timeline (mode="extract" first, then mode="apply") to fork a localized timeline branch for target language "${rest}", translating on-screen titles, lower thirds, and captions, and synthesize matching localized voiceover on track A1 VO if narration is present.`
        : `Use localize_timeline (mode="extract" first, then mode="apply") to inspect translatable overlays and dialogue and fork a localized timeline branch with translated titles, captions, and optional dubbed voiceover.`;
    case "/besttakes":
      return rest
        ? `Transcribe any untranscribed speech clips if needed, cluster repeated takes by transcript, and assemble the cleanest strongest takes using assemble_best_takes: ${rest}`
        : "Transcribe any untranscribed speech clips if needed, cluster repeated takes by transcript, and assemble the cleanest strongest takes on the timeline using assemble_best_takes.";
    case "/blueprint":
      if (rest && /^list$/i.test(rest)) {
        return `List all saved reusable Style Blueprints using analyze_reference_video (action="list_recipes") and summarize their pacing, luminance, and audio cadence.`;
      }
      return rest
        ? `Analyze the local reference video "${rest}" using analyze_reference_video (action="analyze") to extract its objective pacing, palette, and audio rhythm DNA, then summarize the reusable style blueprint without copying any reference subject matter or text.`
        : `List saved Style Blueprints using analyze_reference_video (action="list_recipes") or extract pacing, palette, and rhythm DNA from a user-provided local reference video path.`;
    case "/redact":
      return rest
        ? `Use detect_and_redact_privacy (mode="sample" first to inspect frames, then mode="apply") to detect and blur sensitive regions (${rest}) with editable, trackable privacy_blur overlays.`
        : `Use detect_and_redact_privacy (mode="sample" first to inspect frames, then mode="apply") to detect sensitive regions (faces, license plates, emails, personal screens, or API keys) and apply editable, trackable privacy_blur overlays.`;
    default:
      return null;
  }
}
