import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Captions,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Crop,
  Download,
  Eraser,
  Eye,
  FileText,
  Film,
  FolderOpen,
  GitBranch,
  GitCompare,
  HardDrive,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mail,
  MapPin,
  Mic,
  Minimize2,
  Music,
  Palette,
  Paperclip,
  Play,
  Plug,
  Plus,
  RotateCcw,
  ScanEye,
  Scissors,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Type,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import {
  assetById,
  BUILTIN_SKILLS,
  type AgentMessage,
  type AgentThinkingStep,
  type AgentThinkingTrace,
  type AutonomyMode,
  type CaptionStyle,
  type ChatAttachment,
  type ConnectorConfig,
  type DiffHunk,
  type DuelCard,
  type HighlightCandidate,
  type MediaAsset,
  type ResourceCandidate,
  type ResourcePickerPayload,
  type SkillId,
  type StoryPlan,
  type Timeline,
  type TimelineDiff,
  type VisualReviewReport,
  type VlmCritiqueResult,
} from "@video-editor/shared";
import { mediaUrl } from "../api/studioApi";
import { ChatMarkdown } from "./ChatMarkdown";
import { computeFollowUpSuggestion } from "./composerFollowUp";
import { MediaPreviewModal } from "./MediaPreviewModal";
import {
  buildMentionItems,
  detectActiveTrigger,
  expandPromptSlashCommand,
  filterMentionItems,
  filterSlashCommands,
  formatMentionTime,
  replaceTriggerToken,
  type ActiveTrigger,
  type MentionItem,
  type SlashCommandDef,
} from "./composerCommands";
import type { PinnedTarget } from "./PreviewCanvas";
import {
  inferAccentColor,
  inferMotionPreview,
  MotionPreviewThumb,
} from "./MotionPreviewThumb";

interface AgentPanelProps {
  assets: MediaAsset[];
  timeline: Timeline | null;
  getCurrentTime: () => number;
  selectedClipId: string | null;
  skill: SkillId;
  onSkillChange: (s: SkillId) => void;
  styleRules: string;
  onStyleRulesChange: (rules: string) => void;
  storyPlan: StoryPlan | null;
  onRemoveStoryBeat: (beatId: string) => void;
  onAssembleFromPlan: () => Promise<void>;
  duelCards: DuelCard[];
  onResolveDuel: (duelId: string, pick: "a" | "b") => void;
  pendingDiff: TimelineDiff | null;
  onResolveHunk: (hunkId: string, status: "accepted" | "rejected") => void;
  onResolveHunkBatch?: (hunkIds: string[], status: "accepted" | "rejected") => void;
  onAcceptAllDiff: () => void;
  onRejectAllDiff: () => void;
  diffPreviewMode?: "after" | "split" | "before";
  onDiffPreviewModeChange?: (mode: "after" | "split" | "before") => void;
  messages: AgentMessage[];
  queuedPrompts: Array<{
    id: string;
    text: string;
    displayText?: string;
    attachments?: ChatAttachment[];
  }>;
  onSendPrompt: (
    prompt: string,
    attachments?: ChatAttachment[],
    autonomyOverride?: AutonomyMode,
    delivery?: "send" | "queue",
    displayText?: string
  ) => void;
  pinnedTargets?: PinnedTarget[];
  onRemovePin?: (id: string) => void;
  onUpdatePinNote?: (id: string, note: string) => void;
  onResolveReviewNotes?: () => void;
  onAttachFiles: (files: File[]) => Promise<ChatAttachment[]>;
  onOpenFolder: () => void;
  onOpenExport: () => void;
  onOpenAiSettings: () => void;
  onOpenSettings?: () => void;
  defaultCaptionStyle?: CaptionStyle;
  onUndo: () => void;
  canUndo: boolean;
  onCreateBranch: (name?: string) => void;
  onGenerateCaptions?: (style?: CaptionStyle) => void;
  onSmartReframe?: () => void;
  onAutoMatchBRoll?: () => void;
  onFindHighlights?: () => void;
  onColorMatchClips?: () => void;
  onAddSourceCredits?: () => void;
  onForkHighlight?: (cand: HighlightCandidate) => void;
  onSwapSourcedResource?: (oldAssetId: string, candidate: ResourceCandidate, role?: string) => Promise<void>;
  onConfirmResourcePicker?: (
    messageId: string,
    picker: ResourcePickerPayload,
    selections: Record<string, ResourceCandidate | null>
  ) => Promise<void>;
  onDismissResourcePicker?: (messageId: string) => void;
  onCompactChat: () => void;
  onClearChat: () => void;
  connectors: ConnectorConfig[];
  onOpenConnectors: (tab: "gdrive" | "gmail" | "mcp") => void;
  onApproveProposal: (messageId: string, executionPrompt: string) => void;
  onRetryPrompt?: (messageId: string, prompt: string) => void;
  onCancelCurrent: () => void;
  onRemoveQueued: (id: string) => void;
  onVisualIndex: () => Promise<void>;
  onCritiqueCut: () => Promise<void>;
  onRefineFromReview?: (report: VisualReviewReport, origPrompt?: string) => void;
  onSeekToTime?: (t: number) => void;
  autonomy: AutonomyMode;
  onAutonomyChange: (mode: AutonomyMode) => void;
  critique: VlmCritiqueResult | null;
  hasClips: boolean;
  busy: boolean;
  busyLabel: string;
  liveThinking?: {
    startedAt: number;
    steps: AgentThinkingStep[];
    reasoning: string;
    streamText?: string;
  } | null;
  aiConnected: boolean;
  aiModel?: string;
  aiModelSource?: "api_response" | "models_list" | "config";
  composerDraft?: { id: number; text: string; attachments?: ChatAttachment[] } | null;
}

function fmtThoughtDur(ms: number): string {
  const sec = Math.max(0.1, ms / 1000);
  if (sec < 1) return "<1s";
  return `${Math.round(sec)}s`;
}

function fmtTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M tok`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k tok`;
  return `${Math.round(n)} tok`;
}

export interface ChatScrollSnapshot {
  msgLen: number;
  busy: boolean;
  diffId: string | null;
  openDuelIds: ReadonlySet<string>;
  duelsOpen: boolean;
}

export function hasUnseenDuelIds(
  openDuelIds: ReadonlyArray<string>,
  seenIds: ReadonlySet<string>
): boolean {
  return openDuelIds.some((id) => !seenIds.has(id));
}

export function decideChatAutoScroll(
  prev: ChatScrollSnapshot,
  next: {
    msgLen: number;
    busy: boolean;
    diffId: string | null;
    openDuelIds: ReadonlyArray<string>;
    duelsOpen: boolean;
    hasStream: boolean;
  }
): "skip" | "follow_near_bottom" | "scroll" {
  const hasNewOpenDuel = hasUnseenDuelIds(next.openDuelIds, prev.openDuelIds);
  const duelsExpanded = next.openDuelIds.length > 0 && !prev.duelsOpen && next.duelsOpen;
  const coreChanged =
    prev.msgLen !== next.msgLen ||
    prev.busy !== next.busy ||
    prev.diffId !== next.diffId;

  if (!coreChanged && !hasNewOpenDuel && !duelsExpanded) {
    return next.hasStream ? "follow_near_bottom" : "skip";
  }

  if (next.msgLen <= 1 && !next.busy && !next.diffId && next.openDuelIds.length === 0) {
    return "skip";
  }

  return "scroll";
}

function ThinkingDisclosure({ trace }: { trace: AgentThinkingTrace }) {
  const [open, setOpen] = useState(false);
  const stepCount = trace.steps.length;
  const totalTok = trace.usage?.total_tokens ?? 0;
  return (
    <div className={`thinking-disclosure ${open ? "open" : ""}`} data-testid="thinking-disclosure">
      <button
        type="button"
        className="thinking-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={
          totalTok > 0 && trace.usage
            ? `Prompt: ${trace.usage.prompt_tokens.toLocaleString()} · Completion: ${trace.usage.completion_tokens.toLocaleString()} tokens`
            : undefined
        }
      >
        <span className="thinking-toggle-left">
          <Sparkles size={11} />
          <span>
            Thought for {fmtThoughtDur(trace.durationMs)}
            {stepCount > 1 ? ` · ${stepCount} steps` : ""}
            {totalTok > 0 ? ` · ${fmtTokenCount(totalTok)}` : ""}
          </span>
        </span>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {open && (
        <div className="thinking-body">
          {trace.steps.length > 0 && (
            <div className="thinking-steps-list">
              {trace.steps.map((s, idx) => (
                <div key={idx} className="thinking-step-row">
                  <span className={`thinking-step-icon ${s.status}`}>
                    {s.status === "done" ? (
                      <Check size={10} />
                    ) : s.status === "error" ? (
                      <X size={10} />
                    ) : (
                      <Loader2 size={10} className="spin-live" />
                    )}
                  </span>
                  <span className="thinking-step-label" title={s.label}>{s.label}</span>
                  {s.detail && <span className="thinking-step-detail" title={s.detail}>{s.detail}</span>}
                  {typeof s.durationMs === "number" && (
                    <span className="thinking-step-dur">
                      {(s.durationMs / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {trace.reasoning && (
            <div className="thinking-reasoning">{trace.reasoning}</div>
          )}
        </div>
      )}
    </div>
  );
}

function slashIcon(command: string) {
  switch (command) {
    case "/plan":
      return <Sparkles size={13} />;
    case "/turbo":
      return <Zap size={13} />;
    case "/review":
      return <ScanEye size={13} />;
    case "/see":
      return <Eye size={13} />;
    case "/voiceover":
      return <Mic size={13} />;
    case "/captions":
      return <Captions size={13} />;
    case "/reframe":
      return <Crop size={13} />;
    case "/broll":
      return <Film size={13} />;
    case "/highlights":
      return <Scissors size={13} />;
    case "/colormatch":
      return <Palette size={13} />;
    case "/credits":
      return <Type size={13} />;
    case "/stinger":
      return <Wand2 size={13} />;
    case "/map":
      return <MapPin size={13} />;
    case "/title":
      return <Type size={13} />;
    case "/template":
      return <Wand2 size={13} />;
    case "/ramp":
      return <Zap size={13} />;
    case "/lut":
      return <Palette size={13} />;
    case "/branch":
      return <GitBranch size={13} />;
    case "/export":
      return <Download size={13} />;
    case "/undo":
      return <RotateCcw size={13} />;
    case "/settings":
      return <Settings size={13} />;
    case "/model":
      return <Cpu size={13} />;
    case "/compact":
      return <Minimize2 size={13} />;
    case "/clear":
      return <Eraser size={13} />;
    default:
      return <Sparkles size={13} />;
  }
}

export const AgentPanel = memo(function AgentPanel({
  assets,
  timeline,
  getCurrentTime,
  selectedClipId,
  skill,
  onSkillChange,
  styleRules,
  onStyleRulesChange,
  storyPlan,
  onRemoveStoryBeat,
  onAssembleFromPlan,
  duelCards,
  onResolveDuel,
  pendingDiff,
  onResolveHunk,
  onResolveHunkBatch,
  onAcceptAllDiff,
  onRejectAllDiff,
  diffPreviewMode,
  onDiffPreviewModeChange,
  messages,
  queuedPrompts,
  onSendPrompt,
  pinnedTargets = [],
  onRemovePin,
  onUpdatePinNote,
  onResolveReviewNotes,
  onAttachFiles,
  onOpenFolder,
  onOpenExport,
  onOpenAiSettings,
  onOpenSettings,
  defaultCaptionStyle = "clean",
  onUndo,
  canUndo,
  onCreateBranch,
  onGenerateCaptions,
  onSmartReframe,
  onAutoMatchBRoll,
  onFindHighlights,
  onColorMatchClips,
  onAddSourceCredits,
  onForkHighlight,
  onSwapSourcedResource,
  onConfirmResourcePicker,
  onDismissResourcePicker,
  onCompactChat,
  onClearChat,
  connectors,
  onOpenConnectors,
  onRetryPrompt,
  onCancelCurrent,
  onRemoveQueued,
  onVisualIndex,
  onCritiqueCut,
  onSeekToTime,
  autonomy,
  onAutonomyChange,
  critique,
  hasClips,
  busy,
  busyLabel,
  liveThinking,
  aiConnected,
  aiModel,
  aiModelSource,
  composerDraft,
}: AgentPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [dragKind, setDragKind] = useState<"files" | "asset" | null>(null);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [activeTrigger, setActiveTrigger] = useState<ActiveTrigger | null>(null);
  const [popoverIdx, setPopoverIdx] = useState(0);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [draftBeforeHistory, setDraftBeforeHistory] = useState("");
  const [dismissedSuggestionMsgId, setDismissedSuggestionMsgId] = useState<string | null>(null);
  const lastAssistantMsgId = useMemo(() => {
    const last = messages[messages.length - 1];
    return last?.role === "assistant" ? last.id : null;
  }, [messages]);
  const followUpSuggestion = useMemo(
    () =>
      computeFollowUpSuggestion({
        messages,
        timeline,
        assets,
        busy,
        dismissedForMsgId: dismissedSuggestionMsgId,
      }),
    [messages, timeline, assets, busy, dismissedSuggestionMsgId]
  );
  const acceptFollowUpSuggestion = useCallback(() => {
    if (!followUpSuggestion) return;
    setPrompt(followUpSuggestion.text);
    setHistoryIdx(-1);
    setActiveTrigger(null);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        const len = followUpSuggestion.text.length;
        ta.setSelectionRange(len, len);
      }
    });
  }, [followUpSuggestion]);
  const openDuels = useMemo(() => duelCards.filter((d) => !d.resolved), [duelCards]);
  const openDuelIdsKey = useMemo(() => openDuels.map((d) => d.id).join("\0"), [openDuels]);
  const [planOpen, setPlanOpen] = useState(!hasClips);
  const [duelsOpen, setDuelsOpen] = useState(!hasClips || openDuels.length > 0);
  const seenOpenDuelIdsRef = useRef<Set<string>>(new Set(openDuels.map((d) => d.id)));
  const [elapsedSec, setElapsedSec] = useState(0);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [previewSourced, setPreviewSourced] = useState<{
    asset: MediaAsset;
    title: string;
    subtitle?: string;
  } | null>(null);
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [diffActiveGroup, setDiffActiveGroup] = useState<"all" | "clips" | "graphics" | "audio" | "style">("all");
  const [inspectedHunkId, setInspectedHunkId] = useState<string | null>(null);
  const [pickerSelections, setPickerSelections] = useState<Record<string, Record<string, string>>>({});
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const prevScrollHeightRef = useRef(0);
  const prevScrollTriggerRef = useRef<ChatScrollSnapshot>({
    msgLen: 0,
    busy: false,
    diffId: null,
    openDuelIds: new Set(openDuels.map((d) => d.id)),
    duelsOpen,
  });

  const stopPreviewAudio = () => {
    const prev = audioPreviewRef.current;
    if (prev) {
      prev.onended = null;
      prev.onerror = null;
      prev.ontimeupdate = null;
      prev.onloadedmetadata = null;
      prev.pause();
      prev.currentTime = 0;
      audioPreviewRef.current = null;
    }
    setPlayingAudioId(null);
  };

  const togglePreviewAudio = (id: string, previewUrl?: string) => {
    if (!previewUrl) return;
    if (playingAudioId === id) {
      stopPreviewAudio();
      return;
    }
    stopPreviewAudio();
    const audio = new Audio(previewUrl);
    audio.volume = 0.72;
    audio.onended = () => {
      if (audioPreviewRef.current !== audio) return;
      stopPreviewAudio();
    };
    audio.onerror = () => {
      if (audioPreviewRef.current !== audio) return;
      stopPreviewAudio();
    };
    audioPreviewRef.current = audio;
    setPlayingAudioId(id);
    void audio.play().catch(() => {
      if (audioPreviewRef.current !== audio) return;
      stopPreviewAudio();
    });
  };

  useEffect(() => () => stopPreviewAudio(), []);
  const [liveThinkingOpen, setLiveThinkingOpen] = useState(false);
  useEffect(() => {
    if (busy) setLiveThinkingOpen(false);
  }, [busy]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const contextWrapRef = useRef<HTMLDivElement | null>(null);
  const popoverListRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);

  const userHistory = useMemo(
    () =>
      messages
        .filter((m) => m.role === "user" && m.content.trim().length > 0)
        .map((m) => m.content)
        .reverse(),
    [messages]
  );

  const allMentionItems = useMemo(
    () =>
      activeTrigger?.kind === "mention"
        ? buildMentionItems(assets, timeline, getCurrentTime(), selectedClipId)
        : [],
    [activeTrigger?.kind, assets, timeline, getCurrentTime, selectedClipId]
  );

  const filteredSlash = useMemo(
    () => (activeTrigger?.kind === "slash" ? filterSlashCommands(activeTrigger.query) : []),
    [activeTrigger]
  );

  const filteredMentions = useMemo(
    () =>
      activeTrigger?.kind === "mention"
        ? filterMentionItems(allMentionItems, activeTrigger.query)
        : [],
    [activeTrigger, allMentionItems]
  );

  const popoverItemsCount =
    activeTrigger?.kind === "slash"
      ? filteredSlash.length
      : activeTrigger?.kind === "mention"
      ? filteredMentions.length
      : 0;

  useEffect(() => {
    setPopoverIdx(0);
  }, [activeTrigger?.kind, activeTrigger?.query]);

  useEffect(() => {
    const list = popoverListRef.current;
    if (!list) return;
    const activeEl = list.querySelector<HTMLElement>(`[data-pop-idx="${popoverIdx}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [popoverIdx]);

  // Auto-grow textarea cleanly from 1 to 6 lines like AGY / Claude Code
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(132, Math.max(34, ta.scrollHeight))}px`;
  }, [prompt]);

  useEffect(() => {
    const onFocusComposer = (e: Event) => {
      const detail = (e as CustomEvent<{ mention?: string; dedupe?: boolean } | null>).detail;
      const mention = detail?.mention?.trim();
      if (mention) {
        setPrompt((prev) => {
          if (detail?.dedupe && prev.includes(mention)) return prev;
          const sep = prev && !prev.endsWith(" ") ? " " : "";
          return `${prev}${sep}${mention} `;
        });
      }
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      });
    };
    window.addEventListener("openvideo:focus-composer", onFocusComposer);
    return () => window.removeEventListener("openvideo:focus-composer", onFocusComposer);
  }, []);

  useEffect(() => {
    if (!contextMenuOpen && !styleMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (contextWrapRef.current && !contextWrapRef.current.contains(e.target as Node)) {
        setContextMenuOpen(false);
        setStyleMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setContextMenuOpen(false);
        setStyleMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenuOpen, styleMenuOpen]);

  const ingestFileList = async (files: File[]) => {
    if (files.length === 0) return;
    setUploadingFiles(true);
    try {
      const added = await onAttachFiles(files);
      if (added.length > 0) {
        setAttachments((prev) => [...prev, ...added]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: {
            text: `Could not attach files: ${msg}`,
            durationMs: 4200,
            tone: "error",
          },
        })
      );
    } finally {
      setUploadingFiles(false);
    }
  };

  useEffect(() => {
    setPlanOpen(!hasClips);
    if (openDuels.length === 0) {
      setDuelsOpen(!hasClips);
    }
  }, [hasClips, storyPlan?.title]);

  useEffect(() => {
    if (openDuels.length === 0) {
      seenOpenDuelIdsRef.current.clear();
      return;
    }
    const curIds = openDuels.map((d) => d.id);
    const hasNewDuel = hasUnseenDuelIds(curIds, seenOpenDuelIdsRef.current);
    seenOpenDuelIdsRef.current = new Set(curIds);
    if (hasNewDuel) {
      setDuelsOpen(true);
    }
  }, [openDuelIdsKey]);

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const start = liveThinking?.startedAt ?? Date.now();
    setElapsedSec(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    const id = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    }, 500);
    return () => clearInterval(id);
  }, [busy, liveThinking?.startedAt]);

  const handleChatScroll = () => {
    const scroller = chatScrollRef.current;
    if (!scroller) return;
    const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    stickToBottomRef.current = distFromBottom <= 90;
    prevScrollHeightRef.current = scroller.scrollHeight;
  };

  useEffect(() => {
    const prev = prevScrollTriggerRef.current;
    const curDuelIds = openDuels.map((d) => d.id);
    const hasStream = Boolean(liveThinking?.streamText);
    const action = decideChatAutoScroll(prev, {
      msgLen: messages.length,
      busy,
      diffId: pendingDiff?.id ?? null,
      openDuelIds: curDuelIds,
      duelsOpen,
      hasStream,
    });

    prevScrollTriggerRef.current = {
      msgLen: messages.length,
      busy,
      diffId: pendingDiff?.id ?? null,
      openDuelIds: new Set(curDuelIds),
      duelsOpen,
    };

    const scroller = chatScrollRef.current;
    if (action === "skip") {
      if (scroller) prevScrollHeightRef.current = scroller.scrollHeight;
      return;
    }

    if (action === "follow_near_bottom" && scroller) {
      const prevH = prevScrollHeightRef.current || scroller.scrollHeight;
      const deltaH = Math.max(0, scroller.scrollHeight - prevH);
      const distBefore =
        scroller.scrollHeight - deltaH - scroller.scrollTop - scroller.clientHeight;
      const distNow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      const nearBottom = distNow <= 90 || (stickToBottomRef.current && distBefore <= 90);
      prevScrollHeightRef.current = scroller.scrollHeight;
      if (!nearBottom) return;
    } else if (scroller) {
      prevScrollHeightRef.current = scroller.scrollHeight;
    }

    chatEndRef.current?.scrollIntoView({
      behavior: hasStream ? "auto" : "smooth",
      block: "end",
    });
  }, [messages.length, busy, pendingDiff?.id, liveThinking?.streamText, openDuelIdsKey, duelsOpen]);

  const keptCount = assets.filter((a) => a.kind !== "audio" && !a.signals.culled).length;
  const pendingHunks = pendingDiff?.hunks.filter((h) => h.status === "pending") ?? [];

  // Reset diff drawer state cleanly when a new diff arrives (auto-expand only for small <=4 diffs)
  useEffect(() => {
    setDiffActiveGroup("all");
    setInspectedHunkId(null);
    setDiffExpanded(pendingHunks.length > 0 && pendingHunks.length <= 4);
  }, [pendingDiff?.id]);

  const groupedPendingDiff = useMemo(() => {
    const groups: Array<{
      key: "clips" | "graphics" | "audio" | "style";
      label: string;
      hunks: DiffHunk[];
    }> = [
      { key: "clips", label: "Clips", hunks: [] },
      { key: "graphics", label: "Graphics", hunks: [] },
      { key: "audio", label: "Audio", hunks: [] },
      { key: "style", label: "Style", hunks: [] },
    ];
    for (const h of pendingHunks) {
      if (h.kind.endsWith("_clip")) {
        groups[0]!.hunks.push(h);
      } else if (h.kind.endsWith("_overlay")) {
        groups[1]!.hunks.push(h);
      } else if (h.kind.endsWith("_audio")) {
        groups[2]!.hunks.push(h);
      } else {
        groups[3]!.hunks.push(h);
      }
    }
    return groups.filter((g) => g.hunks.length > 0);
  }, [pendingHunks]);

  const inspectDiffHunk = (h: DiffHunk) => {
    setInspectedHunkId(h.id);
    const clip = h.after_clip ?? h.before_clip;
    const t =
      h.kind.startsWith("remove") && h.before_clip
        ? h.before_clip.timeline_start + Math.min(0.4, h.before_clip.duration * 0.25)
        : clip
        ? clip.timeline_start + Math.min(0.4, clip.duration * 0.25)
        : h.after_overlay
        ? h.after_overlay.timeline_start + Math.min(0.3, h.after_overlay.duration * 0.25)
        : h.time_range.start;
    if (Number.isFinite(t)) {
      onSeekToTime?.(Math.max(0, t));
    }
    if (onDiffPreviewModeChange) {
      if (h.kind.startsWith("remove")) {
        onDiffPreviewModeChange("before");
      } else {
        onDiffPreviewModeChange("after");
      }
    }
  };

  const resolveHunkGroup = (hunks: DiffHunk[], status: "accepted" | "rejected") => {
    const ids = hunks.map((h) => h.id);
    if (ids.length === 0) return;
    if (onResolveHunkBatch) {
      onResolveHunkBatch(ids, status);
    } else {
      for (const id of ids) onResolveHunk(id, status);
    }
  };

  const focusComposerWithCaret = (nextVal: string, caretPos: number) => {
    setPrompt(nextVal);
    setActiveTrigger(detectActiveTrigger(nextVal, caretPos));
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(caretPos, caretPos);
      ta.scrollTop = ta.scrollHeight;
    });
  };

  const prefillComposer = (text: string, extraAttachments?: ChatAttachment[]) => {
    const clean = text.trim();
    if (extraAttachments && extraAttachments.length > 0) {
      setAttachments((prev) => {
        const existingNames = new Set(prev.map((a) => a.name));
        const uniqueNew = extraAttachments.filter((a) => !existingNames.has(a.name));
        return uniqueNew.length > 0 ? [...prev, ...uniqueNew] : prev;
      });
    }
    focusComposerWithCaret(clean, clean.length);
  };

  const lastDraftIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!composerDraft || composerDraft.id === lastDraftIdRef.current) return;
    lastDraftIdRef.current = composerDraft.id;
    prefillComposer(composerDraft.text, composerDraft.attachments);
  }, [composerDraft]);

  const runSlashCommand = (
    cmd: string,
    args: string,
    curAtts: ChatAttachment[],
    delivery: "send" | "queue" = "send"
  ): boolean => {
    const lc = cmd.toLowerCase();
    switch (lc) {
      case "/plan": {
        onAutonomyChange("copilot");
        if (args.trim()) {
          onSendPrompt(
            args.trim(),
            curAtts.length > 0 ? curAtts : undefined,
            "copilot",
            delivery
          );
        } else {
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", { detail: "Plan mode — clarifies before editing" })
          );
        }
        return true;
      }
      case "/turbo": {
        onAutonomyChange("autopilot");
        if (args.trim()) {
          onSendPrompt(
            args.trim(),
            curAtts.length > 0 ? curAtts : undefined,
            "autopilot",
            delivery
          );
        } else {
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", { detail: "Turbo mode — builds immediately" })
          );
        }
        return true;
      }
      case "/review": {
        if (!hasClips) {
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", { detail: "Add clips or graphics before running /review" })
          );
        } else {
          void onCritiqueCut();
        }
        return true;
      }
      case "/see": {
        if (keptCount === 0) {
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", { detail: "Import photos or videos first to run /see" })
          );
        } else {
          void onVisualIndex();
        }
        return true;
      }
      case "/export":
        onOpenExport();
        return true;
      case "/settings":
        if (onOpenSettings) onOpenSettings();
        else onOpenAiSettings();
        return true;
      case "/model":
        onOpenAiSettings();
        return true;
      case "/undo":
        if (canUndo) {
          onUndo();
        } else {
          window.dispatchEvent(new CustomEvent("cutgraph:toast", { detail: "Nothing to undo" }));
        }
        return true;
      case "/branch":
        onCreateBranch(args.trim() || undefined);
        return true;
      case "/captions": {
        const s = args.trim().toLowerCase();
        const style: CaptionStyle =
          s === "pop" || s === "cinema" || s === "bilingual" || s === "clean"
            ? s
            : defaultCaptionStyle;
        onGenerateCaptions?.(style);
        return true;
      }
      case "/reframe":
        onSmartReframe?.();
        return true;
      case "/broll":
        onAutoMatchBRoll?.();
        return true;
      case "/highlights":
        onFindHighlights?.();
        return true;
      case "/colormatch":
        onColorMatchClips?.();
        return true;
      case "/credits":
        onAddSourceCredits?.();
        return true;
      case "/compact":
        onCompactChat();
        return true;
      case "/clear":
        onClearChat();
        return true;
      default: {
        const expanded = expandPromptSlashCommand(lc, args);
        if (expanded) {
          const trimmedArgs = args.trim();
          const rawCommand = trimmedArgs ? `${cmd} ${trimmedArgs}` : cmd;
          onSendPrompt(
            expanded,
            curAtts.length > 0 ? curAtts : undefined,
            undefined,
            delivery,
            rawCommand
          );
          return true;
        }
        return false;
      }
    }
  };

  const applySlashSelection = (item: SlashCommandDef) => {
    setActiveTrigger(null);
    if (item.instant && !item.argHint) {
      setPrompt("");
      const curAtts = attachments;
      setAttachments([]);
      runSlashCommand(item.command, "", curAtts);
      return;
    }
    if (item.instant && (item.command === "/plan" || item.command === "/turbo")) {
      setPrompt("");
      const curAtts = attachments;
      setAttachments([]);
      runSlashCommand(item.command, "", curAtts);
      return;
    }
    if (item.command === "/branch" || item.command === "/captions") {
      setPrompt("");
      runSlashCommand(item.command, "", []);
      return;
    }
    const nextVal = `${item.command} `;
    focusComposerWithCaret(nextVal, nextVal.length);
  };

  const applyMentionSelection = (item: MentionItem) => {
    if (!activeTrigger) return;
    const { nextValue, nextCaret } = replaceTriggerToken(prompt, activeTrigger, item.token);
    focusComposerWithCaret(nextValue, nextCaret);
  };

  const handleSend = (override?: string, delivery: "send" | "queue" = "send") => {
    const text = (override ?? prompt).trim();
    const curAtts = override ? [] : attachments;
    if (!text && curAtts.length === 0) return;

    setActiveTrigger(null);
    setHistoryIdx(-1);
    setDraftBeforeHistory("");

    if (!override) {
      setPrompt("");
      setAttachments([]);
    }

    // Parse leading /command [args]
    stickToBottomRef.current = true;
    const slashMatch = text.match(/^(\/[a-z0-9_-]+)(?:\s+([\s\S]*))?$/i);
    if (slashMatch) {
      const handled = runSlashCommand(slashMatch[1]!, slashMatch[2] || "", curAtts, delivery);
      if (handled) return;
    }

    const finalPrompt =
      text ||
      `Analyze and use the attached ${curAtts.map((a) => a.name).join(", ")} for this video.`;
    onSendPrompt(finalPrompt, curAtts.length > 0 ? curAtts : undefined, undefined, delivery);
  };

  const gdriveConn = connectors.find((c) => c.kind === "gdrive");
  const gmailConn = connectors.find((c) => c.kind === "gmail");
  const activeCustomMcpCount = connectors.filter(
    (c) => c.kind === "mcp" && c.status === "connected"
  ).length;

  const classifyAgentDrag = (e: React.DragEvent): "files" | "asset" | null => {
    const types = Array.from(e.dataTransfer.types || []);
    if (types.includes("application/x-cutgraph-clip")) return null;
    if (types.includes("application/x-cutgraph-asset")) return "asset";
    if (types.includes("Files")) return "files";
    return null;
  };

  return (
    <aside
      className={`panel agent-drop-root ${dragKind ? "drag-active" : ""}`}
      aria-label="Video Director Agent"
      onDragEnter={(e) => {
        const kind = classifyAgentDrag(e);
        if (!kind) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragKind(kind);
      }}
      onDragOver={(e) => {
        const kind = classifyAgentDrag(e);
        if (!kind) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!classifyAgentDrag(e)) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragKind(null);
      }}
      onDrop={(e) => {
        const kind = classifyAgentDrag(e);
        dragDepthRef.current = 0;
        setDragKind(null);
        if (!kind) return;
        e.preventDefault();
        if (kind === "asset") {
          const raw = e.dataTransfer.getData("application/x-cutgraph-asset");
          let assetId = "";
          let filename = "";
          if (raw) {
            try {
              const parsed = JSON.parse(raw) as { id?: string; filename?: string };
              assetId = parsed.id || "";
              filename = parsed.filename || "";
            } catch {
              // ignore
            }
          }
          if (!assetId) assetId = e.dataTransfer.getData("text/plain");
          const found = assets.find((a) => a.id === assetId);
          const label = found?.filename || filename;
          if (assetId) {
            const token = label ? `@${assetId} (${label})` : `@${assetId}`;
            const sep = prompt && !prompt.endsWith(" ") ? " " : "";
            const nextVal = `${prompt}${sep}${token} `;
            focusComposerWithCaret(nextVal, nextVal.length);
            window.dispatchEvent(
              new CustomEvent("cutgraph:toast", { detail: `Referenced ${token} in chat` })
            );
          }
          return;
        }
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) {
          void ingestFileList(files);
        }
      }}
    >
      {dragKind && (
        <div className="agent-drop-overlay" data-testid="agent-drop-overlay">
          <div className="agent-drop-card">
            {dragKind === "asset" ? (
              <>
                <AtSign size={20} color="var(--accent)" />
                <div style={{ fontWeight: 700, fontSize: 13 }}>Drop to reference in chat</div>
                <div style={{ fontSize: 11, color: "var(--text-2)" }}>
                  Inserts an @mention so you can direct this asset directly
                </div>
              </>
            ) : (
              <>
                <Paperclip size={20} color="var(--accent)" />
                <div style={{ fontWeight: 700, fontSize: 13 }}>Drop files to add context</div>
                <div style={{ fontSize: 11, color: "var(--text-2)" }}>
                  Images, CSVs, Markdown briefs, PDFs, audio, or video clips
                </div>
              </>
            )}
          </div>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.csv,.md,.txt,.json,.pdf,.srt,.vtt"
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = "";
          if (files.length > 0) void ingestFileList(files);
        }}
        data-testid="agent-file-input"
      />
      <div className="panel-header">
        <button
          type="button"
          className="agent-model-trigger"
          onClick={onOpenAiSettings}
          title={
            aiConnected && aiModel
              ? aiModelSource === "api_response"
                ? `Active model: ${aiModel} (reported by API) — click to configure`
                : aiModelSource === "models_list"
                ? `Active model: ${aiModel} (from /v1/models) — click to configure`
                : `Configured model: ${aiModel} — click to configure`
              : "No AI model connected — click to configure API & model"
          }
          data-testid="agent-model-header"
        >
          <Sparkles size={13} color={aiConnected ? "var(--accent)" : "var(--text-3)"} style={{ flexShrink: 0 }} />
          <span className="agent-model-name">
            {aiConnected && aiModel ? aiModel : "No Model Connected"}
          </span>
        </button>
      </div>

      <div className="panel-scroll" ref={chatScrollRef} onScroll={handleChatScroll}>
        {/* VLM Visual Critique Card */}
        {critique && (
          <div className="artifact-card" data-testid="vlm-critique-card">
            <div className="artifact-title">
              <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <ScanEye size={13} color="var(--green)" />
                Visual Review
              </span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: critique.score >= 85 ? "var(--green)" : "var(--amber)",
                }}
              >
                {critique.score}/100
              </span>
            </div>
            {critique.strengths.length > 0 && (
              <div style={{ fontSize: 11, color: "var(--text-2)", marginBottom: 6 }}>
                {critique.strengths.map((s, i) => (
                  <div key={i}>✓ {s}</div>
                ))}
              </div>
            )}
            {critique.improvements.length > 0 && (
              <div style={{ fontSize: 11, color: "var(--amber)", marginBottom: 8 }}>
                {critique.improvements.map((s, i) => (
                  <div key={i}>• {s}</div>
                ))}
              </div>
            )}
            <button
              className="btn btn-primary btn-sm"
              style={{ width: "100%", justifyContent: "center" }}
              disabled={busy}
              onClick={() => prefillComposer(critique.suggested_prompt)}
              title="Load suggested polish prompt into the chat box to review & send"
            >
              <Wand2 size={12} /> Draft Suggested Polish
            </button>
          </div>
        )}

        {/* Collapsible Story Plan Artifact (auto-collapses once cut exists so chat & prompts stay front-and-center!) */}
        {storyPlan && (
          <div className="artifact-card" data-testid="story-plan-card">
            <button
              type="button"
              className="artifact-title"
              style={{ width: "100%", marginBottom: planOpen ? 6 : 0, gap: 8 }}
              onClick={() => setPlanOpen((v) => !v)}
            >
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  minWidth: 0,
                  overflow: "hidden",
                }}
              >
                {planOpen ? (
                  <ChevronDown size={13} style={{ flexShrink: 0 }} />
                ) : (
                  <ChevronRight size={13} style={{ flexShrink: 0 }} />
                )}
                <Film size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  Story Plan · {storyPlan.title}
                </span>
              </span>
              <span style={{ fontSize: 10.5, color: "var(--text-3)", whiteSpace: "nowrap", flexShrink: 0 }}>
                {storyPlan.beats.length} beats · ~{Math.round(storyPlan.target_duration_sec)}s
              </span>
            </button>
            {planOpen && (
              <>
                <div style={{ fontSize: 11.5, color: "var(--text-2)", marginBottom: 8 }}>
                  {storyPlan.logline}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  {storyPlan.beats.map((b, i) => (
                    <div
                      key={b.id}
                      style={{
                        background: "var(--bg-1)",
                        border: "1px solid var(--border)",
                        borderRadius: 6,
                        padding: "6px 8px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                          {i + 1}. {b.title}{" "}
                          <span style={{ color: "var(--text-3)", fontWeight: 400 }}>
                            ({b.target_duration_sec}s · {b.energy})
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: "var(--text-2)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {b.goal}
                        </div>
                      </div>
                      <button
                        className="btn btn-sm"
                        style={{ padding: "3px 5px" }}
                        onClick={() => onRemoveStoryBeat(b.id)}
                        title="Drop beat from plan"
                        aria-label={`Drop beat ${b.title} from plan`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  className="btn btn-primary"
                  style={{ width: "100%", justifyContent: "center", marginTop: 9 }}
                  disabled={busy}
                  onClick={() => void onAssembleFromPlan()}
                  data-testid="assemble-cut-btn"
                >
                  <Wand2 size={13} />
                  {busy ? busyLabel : "Assemble Cut"}
                </button>
              </>
            )}
          </div>
        )}

        {/* Conversation History — Clean Editorial Studio Stream with Visual Option Cards */}
        <div className="chat-stream">
          {messages.length === 0 && !busy && !storyPlan && openDuels.length === 0 && !aiConnected && (
              <div className="agent-onboarding-card" data-testid="agent-onboarding-card">
                <div className="agent-onboarding-icon" aria-hidden="true">
                  <Sparkles size={16} color="var(--accent)" />
                </div>
                <div className="agent-onboarding-title">Connect an AI Provider</div>
                <p className="agent-onboarding-desc">
                  Bring your own model — works with Ollama, OpenAI, OpenRouter, or any local OpenAI-compatible bridge. API keys stay on your machine.
                </p>
                <div className="agent-onboarding-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={onOpenAiSettings}
                    data-testid="agent-connect-ai-btn"
                  >
                    <Cpu size={13} />
                    <span>Connect AI Provider</span>
                  </button>
                </div>
                <div className="agent-onboarding-hint">
                  You can still import media, trim clips, add titles, and export offline.
                </div>
              </div>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`chat-msg ${m.role}`}>
              {m.role === "assistant" && (
                <div className="chat-role-meta">
                  <Sparkles size={11} color="var(--accent)" />
                  <span>OpenVideo Director</span>
                </div>
              )}
              {m.role === "assistant" && m.thinking && (
                <ThinkingDisclosure trace={m.thinking} />
              )}
              {m.attachments && m.attachments.length > 0 && (
                <div className="chat-msg-attachments">
                  {m.attachments.map((att) => (
                    <div key={att.id} className="chat-msg-att-pill">
                      {att.kind === "image" && att.dataUrl ? (
                        <img src={att.dataUrl} alt={att.name} className="chat-att-thumb" />
                      ) : (
                        <FileText size={11} color="var(--accent)" />
                      )}
                      <span>{att.name}</span>
                    </div>
                  ))}
                </div>
              )}
              {m.content.trim().length > 0 && (
                <div className="chat-msg-text">
                  {m.role === "assistant" ? (
                    <ChatMarkdown content={m.content} />
                  ) : (
                    <span style={{ whiteSpace: "pre-wrap" }}>{m.content}</span>
                  )}
                </div>
              )}
              {m.role === "assistant" && m.run_status && (
                <div
                  className={`chat-run-status-row ${m.run_status}`}
                  data-testid={`agent-run-status-${m.run_status}`}
                >
                  <span className="chat-run-status-label">
                    {m.run_status === "cancelled"
                      ? "Generation cancelled"
                      : "Generation interrupted"}
                  </span>
                  {m.retry_prompt && onRetryPrompt && (
                    <button
                      type="button"
                      className="chat-run-retry-icon-btn"
                      disabled={busy}
                      onClick={() => onRetryPrompt(m.id, m.retry_prompt!)}
                      title="Retry"
                      aria-label="Retry generation"
                      data-testid="agent-retry-btn"
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                </div>
              )}
              {m.steps && m.steps.length > 0 && (
                <div className="chat-steps">
                  {m.steps.map((s, idx) => (
                    <div key={idx} className="chat-step-row">
                      <span className="chat-step-dot" />
                      <span>{s}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Visual Choice Cards with live 16:9 mini-SVG motion previews + Director's Recommended pick! */}
              {m.clarify && m.clarify.length > 0 && (
                <div className="clarify-group" data-testid="agent-clarify-card">
                  {m.clarify.map((q, qi) => {
                    const isZh = /[\u4e00-\u9fff]/.test(q.question);
                    const recIdx =
                      typeof q.recommended_index === "number" &&
                      q.recommended_index >= 0 &&
                      q.recommended_index < q.options.length
                        ? q.recommended_index
                        : 0;
                    return (
                      <div key={qi} className="clarify-block">
                        <div className="clarify-question">{q.question}</div>
                        <div className="clarify-options-grid">
                          {q.options.map((opt, oi) => {
                            const isRec = oi === recIdx;
                            const previewKind = inferMotionPreview(opt, q.question);
                            const accent = inferAccentColor(opt, previewKind);
                            const splitMatch = opt.match(/^([^:：(（]+?)(?:[:：]\s*|\s*[（(](.+)[）)])(.*)$/);
                            const headline = splitMatch ? splitMatch[1]!.trim() : opt;
                            const subline =
                              (splitMatch ? (splitMatch[2] || splitMatch[3] || "").trim() : "") ||
                              (isRec && q.recommended_reason ? q.recommended_reason : "");
                            return (
                              <button
                                key={opt}
                                type="button"
                                className={`clarify-option-card ${isRec ? "recommended" : ""}`}
                                onClick={() => prefillComposer(`${q.question} -> ${opt}`)}
                              >
                                <MotionPreviewThumb kind={previewKind} accent={accent} />
                                <div className="clarify-option-body">
                                  <div className="clarify-option-title-row">
                                    <span className="clarify-option-title">{headline}</span>
                                    {isRec && (
                                      <span className="clarify-rec-badge">
                                        {isZh ? "推荐" : "Recommended"}
                                      </span>
                                    )}
                                  </div>
                                  {subline && (
                                    <div className="clarify-option-sub">{subline}</div>
                                  )}
                                </div>
                                <ChevronRight size={13} className="clarify-option-arrow" />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                  {m.clarify.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm clarify-rec-all-btn"
                      onClick={() => {
                        const picks = m.clarify!
                          .map((q) => {
                            const idx =
                              typeof q.recommended_index === "number" &&
                              q.recommended_index >= 0 &&
                              q.recommended_index < q.options.length
                                ? q.recommended_index
                                : 0;
                            return `${q.question} -> ${q.options[idx]}`;
                          })
                          .join(" | ");
                        prefillComposer(picks);
                      }}
                      data-testid="use-recommended-all-btn"
                    >
                      <Sparkles size={12} />
                      {/[\u4e00-\u9fff]/.test(m.clarify[0]?.question ?? "")
                        ? "全部采用推荐方案"
                        : "Go with Recommended Picks"}
                    </button>
                  )}
                </div>
              )}

              {/* Creative Direction Proposal Blueprint Card (with mini visual animation previews!) */}
              {m.proposal && (
                <div className="proposal-card" data-testid="agent-proposal-card">
                  <div className="proposal-header">
                    <Film size={13} color="var(--accent)" />
                    <span>{m.proposal.title}</span>
                  </div>
                  {m.proposal.style_summary && (
                    <div className="proposal-summary">{m.proposal.style_summary}</div>
                  )}
                  {m.proposal.animations.length > 0 && (
                    <div className="proposal-anim-list">
                      {m.proposal.animations.map((a, idx) => {
                        const kind = inferMotionPreview(a);
                        const accent = inferAccentColor(a, kind);
                        return (
                          <div key={idx} className="proposal-anim-row">
                            <MotionPreviewThumb kind={kind} accent={accent} compact />
                            <span>{a}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {m.proposal.pacing_and_audio && (
                    <div className="proposal-audio">
                      <Music size={11} style={{ flexShrink: 0 }} aria-hidden="true" />
                      <span>{m.proposal.pacing_and_audio}</span>
                    </div>
                  )}
                  {m.proposal.approved ? (
                    <div className="proposal-approved">
                      <CheckCircle2 size={13} /> Approved & building cut
                    </div>
                  ) : (
                    <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        style={{ flex: 1, justifyContent: "center" }}
                        onClick={() =>
                          prefillComposer(
                            `Approve plan "${m.proposal!.title}": ${m.proposal!.execution_prompt}`
                          )
                        }
                        title="Load approved plan into the chat box to review & send"
                        data-testid="approve-proposal-btn"
                      >
                        <Check size={12} /> Approve & Build Cut
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => prefillComposer("Adjust the plan: ")}
                      >
                        Tweak
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Closed-Loop Real-Pixel Visual Review Card (Render -> Watch -> Score -> Refine) */}
              {m.visual_review && (
                <div className="visual-review-card" data-testid="visual-review-card">
                  <div className="visual-review-head">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 700, fontSize: 12 }}>
                      <ScanEye size={13} color={m.visual_review.verdict === "ship" ? "var(--green)" : "var(--amber)"} />
                      Visual Self-Review
                    </span>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      {m.review_history && m.review_history.length > 1 && (
                        <span className="vr-delta-pill">
                          Pass 1: {m.review_history[0]!.overall_score} → Pass {m.review_history.length}: {m.visual_review.overall_score}
                        </span>
                      )}
                      <span
                        className={`vr-score-badge ${
                          m.visual_review.overall_score >= 86
                            ? "good"
                            : m.visual_review.overall_score >= 72
                            ? "mid"
                            : "low"
                        }`}
                      >
                        {m.visual_review.overall_score}/100 · {m.visual_review.verdict === "ship" ? "Ship" : "Polish"}
                      </span>
                    </div>
                  </div>

                  {/* Actual Rendered Composited Frames the AI Watched (click any frame to scrub!) */}
                  {m.visual_review.sampled_frames.length > 0 && (() => {
                    const resolveFrameSrc = (raw?: string) => {
                      const s = (raw || "").trim();
                      if (!s) return "";
                      if (
                        s.startsWith("data:") ||
                        s.startsWith("http://") ||
                        s.startsWith("https://") ||
                        s.startsWith("/api/")
                      ) {
                        return s;
                      }
                      return mediaUrl(s);
                    };
                    const hasAnyThumb = m.visual_review!.sampled_frames.some((fr) => Boolean(resolveFrameSrc(fr.data_url)));
                    return hasAnyThumb ? (
                      <div className="vr-frame-strip">
                        {m.visual_review!.sampled_frames.map((fr, idx) => {
                          const src = resolveFrameSrc(fr.data_url);
                          return (
                            <button
                              key={idx}
                              type="button"
                              className="vr-frame-thumb"
                              onClick={() => onSeekToTime?.(fr.timestamp_sec)}
                              title={`Jump playhead to ${fr.timestamp_sec.toFixed(1)}s (${fr.label})`}
                            >
                              {src ? (
                                <img src={src} alt={fr.label} />
                              ) : (
                                <div
                                  style={{
                                    width: "100%",
                                    height: "100%",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    color: "var(--text-3)",
                                    background: "rgba(255,255,255,0.03)",
                                  }}
                                >
                                  <Play size={14} />
                                </div>
                              )}
                              <span className="vr-frame-cap">
                                {fr.timestamp_sec.toFixed(1)}s · {fr.label}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
                        {m.visual_review!.sampled_frames.map((fr, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className="btn btn-ghost btn-xs"
                            style={{ fontSize: 10.5, padding: "3px 7px" }}
                            onClick={() => onSeekToTime?.(fr.timestamp_sec)}
                            title={`Jump playhead to ${fr.timestamp_sec.toFixed(1)}s (${fr.label})`}
                          >
                            <Play size={10} />
                            {fr.timestamp_sec.toFixed(1)}s · {fr.label}
                          </button>
                        ))}
                      </div>
                    );
                  })()}

                  {/* 7-Axis Holistic Cinema Craft Subscores */}
                  <div className="vr-axes-grid">
                    {(
                      [
                        ["Graphics", m.visual_review.subscores.graphics_craft],
                        ["Framing", m.visual_review.subscores.composition],
                        ["Type", m.visual_review.subscores.typography],
                        ["Motion", m.visual_review.subscores.motion_flow],
                        ...(typeof m.visual_review.subscores.pacing_flow === "number"
                          ? ([["Pacing", m.visual_review.subscores.pacing_flow]] as const)
                          : []),
                        ...(typeof m.visual_review.subscores.audio_mix === "number"
                          ? ([["Audio", m.visual_review.subscores.audio_mix]] as const)
                          : []),
                        ["Prompt", m.visual_review.subscores.prompt_fidelity],
                      ] as Array<readonly [string, number]>
                    ).map(([label, val]) => (
                      <div key={label} className="vr-axis-row">
                        <span className="vr-axis-label">{label}</span>
                        <div className="vr-axis-track">
                          <div
                            className="vr-axis-fill"
                            style={{
                              width: `${val}%`,
                              background:
                                val >= 86
                                  ? "var(--green)"
                                  : val >= 72
                                  ? "var(--amber)"
                                  : "var(--red)",
                            }}
                          />
                        </div>
                        <span className="vr-axis-num">{val}</span>
                      </div>
                    ))}
                  </div>

                  {m.visual_review.strengths.length > 0 && (
                    <div className="vr-notes-list good">
                      {m.visual_review.strengths.slice(0, 2).map((s, idx) => (
                        <div key={idx}>✓ {s}</div>
                      ))}
                    </div>
                  )}

                  {m.visual_review.issues.length > 0 && (
                    <div className="vr-issues-list">
                      {m.visual_review.issues.slice(0, 3).map((iss, idx) => (
                        <div key={idx} className={`vr-issue-row ${iss.severity}`}>
                          <button
                            type="button"
                            className="vr-issue-ts"
                            onClick={() => onSeekToTime?.(iss.timestamp_sec)}
                            title="Jump to this timestamp"
                          >
                            {iss.timestamp_sec.toFixed(1)}s
                          </button>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="vr-issue-obs">{iss.observation}</div>
                            <div className="vr-issue-fix">→ {iss.fix_directive}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {m.visual_review.issues.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm clarify-rec-all-btn"
                      style={{ marginTop: 7 }}
                      disabled={busy}
                      onClick={() => {
                        const review = m.visual_review!;
                        const issueLines = review.issues
                          .slice(0, 6)
                          .map(
                            (iss) =>
                              `- @${iss.timestamp_sec.toFixed(1)}s: ${iss.fix_directive || iss.observation}`
                          );
                        const draft = `Fix these visual review issues:\n${issueLines.join("\n")}`;
                        const frameAtts: ChatAttachment[] = (review.sampled_frames ?? [])
                          .filter((f) => typeof f.data_url === "string" && f.data_url.startsWith("data:image/"))
                          .map((f, idx) => ({
                            id: `vr-draft-${Date.now()}-${idx}`,
                            name: `review_${f.label.replace(/\s+/g, "_")}_${f.timestamp_sec.toFixed(1)}s.jpg`,
                            mimeType: "image/jpeg",
                            kind: "image" as const,
                            sizeBytes: Math.round((f.data_url.length * 3) / 4),
                            dataUrl: f.data_url,
                          }));
                        prefillComposer(draft, frameAtts);
                      }}
                      title="Load refinement prompt into the chat box so you can edit & send it"
                      data-testid="auto-refine-visual-btn"
                    >
                      <Wand2 size={12} /> Refine Visual Issues
                    </button>
                  )}
                </div>
              )}

              {/* Resource Scout Sourced Media Card */}
              {m.sourced_resources && m.sourced_resources.length > 0 && (
                <div
                  className="scout-cards"
                  data-testid="scout-cards-list"
                  style={{
                    marginTop: 8,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  {m.sourced_resources.map((sr) => {
                    const matchedAsset = assets.find((a) => a.id === sr.assetId) ?? null;
                    const thumbSrc = matchedAsset?.thumb_path
                      ? mediaUrl(matchedAsset.thumb_path)
                      : sr.thumbnailUrl || "";
                    const isAudioPlaying = playingAudioId === `sr-${sr.assetId}`;
                    const canPreview = Boolean(matchedAsset);
                    const handlePreviewSourced = () => {
                      if (!matchedAsset) return;
                      if (matchedAsset.kind === "audio") {
                        togglePreviewAudio(`sr-${sr.assetId}`, mediaUrl(matchedAsset.path));
                        return;
                      }
                      const subParts = [sr.role, sr.source, sr.license].filter(Boolean);
                      setPreviewSourced({
                        asset: matchedAsset,
                        title: sr.title || matchedAsset.filename,
                        subtitle: subParts.join(" · "),
                      });
                    };
                    return (
                      <div
                        key={`${sr.assetId}-${sr.role}`}
                        className={`scout-resource-card ${canPreview ? "clickable" : ""} ${isAudioPlaying ? "playing" : ""}`}
                        onClick={canPreview ? handlePreviewSourced : undefined}
                        role={canPreview ? "button" : undefined}
                        tabIndex={canPreview ? 0 : undefined}
                        onKeyDown={
                          canPreview
                            ? (e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  handlePreviewSourced();
                                }
                              }
                            : undefined
                        }
                        title={
                          canPreview
                            ? sr.kind === "audio"
                              ? `Click to ${isAudioPlaying ? "stop" : "preview"} ${sr.title}`
                              : `Click to preview ${sr.title}`
                            : sr.title
                        }
                        data-testid={`scout-card-${sr.assetId}`}
                      >
                        <div className="scout-resource-main">
                          {sr.kind !== "audio" && (
                            <div className="scout-resource-thumb">
                              {thumbSrc ? (
                                <img src={thumbSrc} alt={sr.title} />
                              ) : sr.kind === "photo" ? (
                                <ImageIcon size={14} color="var(--accent)" />
                              ) : (
                                <Film size={14} color="var(--accent)" />
                              )}
                              {canPreview && (
                                <span className="scout-resource-play-pill">
                                  {sr.kind === "photo" ? (
                                    <Eye size={10} />
                                  ) : (
                                    <Play size={10} fill="currentColor" style={{ marginLeft: 1 }} />
                                  )}
                                </span>
                              )}
                            </div>
                          )}
                          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              {sr.kind === "audio" ? (
                                isAudioPlaying ? (
                                  <Square size={11} fill="var(--green)" color="var(--green)" />
                                ) : (
                                  <Music size={12} color="var(--green)" />
                                )
                              ) : sr.kind === "photo" ? (
                                <ImageIcon size={12} color="var(--accent)" />
                              ) : (
                                <Film size={12} color="var(--accent)" />
                              )}
                              <span
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                  color: "var(--text-1)",
                                  flex: 1,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                                title={sr.title}
                              >
                                {sr.title}
                              </span>
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 600,
                                  color: "var(--accent)",
                                  background: "rgba(108,140,255,0.12)",
                                  padding: "1px 5px",
                                  borderRadius: 4,
                                  flex: "none",
                                }}
                              >
                                {sr.assetId}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 10.5,
                                color: "var(--text-3)",
                                display: "flex",
                                flexWrap: "wrap",
                                gap: 5,
                              }}
                            >
                              <span>{sr.role}</span>
                              <span>· {sr.source}</span>
                              {sr.license && <span>· {sr.license}</span>}
                              {sr.durationSec ? <span>· {sr.durationSec.toFixed(1)}s</span> : null}
                              {canPreview && (
                                <span className="scout-preview-hint">
                                  · {sr.kind === "audio" ? (isAudioPlaying ? "Playing" : "Click to play") : "Click to preview"}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        {sr.alternates && sr.alternates.length > 0 && onSwapSourcedResource && (
                          <div
                            style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 2 }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {sr.alternates.slice(0, 2).map((alt) => (
                              <div
                                key={alt.id}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  padding: "3px 5px",
                                  borderRadius: 6,
                                  background: "rgba(255,255,255,0.03)",
                                  border: "1px solid var(--border)",
                                }}
                                data-testid={`scout-alt-${alt.id}`}
                            >
                              {alt.kind === "audio" && alt.previewUrl ? (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  style={{
                                    width: 24,
                                    height: 24,
                                    padding: 0,
                                    justifyContent: "center",
                                    flexShrink: 0,
                                    color:
                                      playingAudioId === alt.id ? "var(--green)" : "var(--text-2)",
                                    borderColor:
                                      playingAudioId === alt.id ? "var(--green)" : "var(--border)",
                                  }}
                                  onClick={() => togglePreviewAudio(alt.id, alt.previewUrl)}
                                  title={playingAudioId === alt.id ? "Stop preview" : "Preview audio"}
                                  aria-label={
                                    playingAudioId === alt.id
                                      ? `Stop preview of ${alt.title}`
                                      : `Preview ${alt.title}`
                                  }
                                  data-testid={`scout-alt-play-${alt.id}`}
                                >
                                  {playingAudioId === alt.id ? (
                                    <Square size={9} fill="currentColor" />
                                  ) : (
                                    <Play size={10} fill="currentColor" />
                                  )}
                                </button>
                              ) : alt.thumbnailUrl ? (
                                <img
                                  src={alt.thumbnailUrl}
                                  alt={alt.title}
                                  style={{
                                    width: 40,
                                    height: 24,
                                    objectFit: "cover",
                                    borderRadius: 4,
                                    flexShrink: 0,
                                    background: "var(--bg-1)",
                                  }}
                                />
                              ) : null}
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                  style={{
                                    fontSize: 10.5,
                                    color: "var(--text-2)",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                  title={alt.title}
                                >
                                  {alt.title}
                                </div>
                                <div style={{ fontSize: 9.5, color: "var(--text-3)" }}>
                                  {alt.source}
                                  {alt.durationSec ? ` · ${Math.round(alt.durationSec)}s` : ""}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ fontSize: 10, padding: "2px 7px", flexShrink: 0 }}
                                onClick={() => {
                                  stopPreviewAudio();
                                  void onSwapSourcedResource(sr.assetId, alt, sr.role);
                                }}
                                title={`Swap ${sr.assetId} with "${alt.title}"`}
                              >
                                Swap
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Interactive Resource Candidate Picker (Plan mode or explicit browse requests) */}
              {m.resource_picker && m.resource_picker.groups.length > 0 && onConfirmResourcePicker && (
                <div
                  data-testid="resource-picker-card"
                  style={{
                    marginTop: 8,
                    border: "1px solid var(--border)",
                    background: "rgba(255,255,255,0.025)",
                    borderRadius: 10,
                    padding: "9px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  {m.resource_picker.groups.map((grp) => {
                    const selectedId =
                      pickerSelections[m.id]?.[grp.id] ?? grp.recommendedId;
                    return (
                      <div key={grp.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                          }}
                        >
                          <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text-1)" }}>
                            {grp.role}
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{
                              fontSize: 10,
                              padding: "1px 6px",
                              color: selectedId === "__skip__" ? "var(--amber)" : "var(--text-3)",
                            }}
                            onClick={() =>
                              setPickerSelections((prev) => ({
                                ...prev,
                                [m.id]: {
                                  ...(prev[m.id] || {}),
                                  [grp.id]:
                                    selectedId === "__skip__" ? grp.recommendedId : "__skip__",
                                },
                              }))
                            }
                          >
                            {selectedId === "__skip__" ? "Skipped (Undo)" : "Skip"}
                          </button>
                        </div>

                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr 1fr",
                            gap: 6,
                          }}
                        >
                          {grp.candidates.slice(0, 4).map((cand) => {
                            const isSelected = selectedId === cand.id;
                            const isRec = cand.id === grp.recommendedId;
                            return (
                              <div
                                key={cand.id}
                                role="button"
                                tabIndex={0}
                                data-testid={`picker-cand-${cand.id}`}
                                onClick={() =>
                                  setPickerSelections((prev) => ({
                                    ...prev,
                                    [m.id]: { ...(prev[m.id] || {}), [grp.id]: cand.id },
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    setPickerSelections((prev) => ({
                                      ...prev,
                                      [m.id]: { ...(prev[m.id] || {}), [grp.id]: cand.id },
                                    }));
                                  }
                                }}
                                style={{
                                  cursor: "pointer",
                                  borderRadius: 7,
                                  padding: 6,
                                  border: isSelected
                                    ? "1px solid var(--accent)"
                                    : "1px solid var(--border)",
                                  background: isSelected
                                    ? "rgba(108, 140, 255, 0.12)"
                                    : "rgba(255,255,255,0.02)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 5,
                                  minWidth: 0,
                                }}
                              >
                                {cand.kind === "audio" ? (
                                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    {cand.previewUrl ? (
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        style={{
                                          width: 24,
                                          height: 24,
                                          padding: 0,
                                          justifyContent: "center",
                                          flexShrink: 0,
                                          color:
                                            playingAudioId === cand.id
                                              ? "var(--green)"
                                              : "var(--text-1)",
                                          borderColor:
                                            playingAudioId === cand.id
                                              ? "var(--green)"
                                              : "var(--border)",
                                        }}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          togglePreviewAudio(cand.id, cand.previewUrl);
                                        }}
                                        aria-label={
                                          playingAudioId === cand.id
                                            ? `Stop preview of ${cand.title}`
                                            : `Preview ${cand.title}`
                                        }
                                        title={
                                          playingAudioId === cand.id
                                            ? "Stop preview"
                                            : "Preview audio"
                                        }
                                        data-testid={`picker-play-${cand.id}`}
                                      >
                                        {playingAudioId === cand.id ? (
                                          <Square size={9} fill="currentColor" />
                                        ) : (
                                          <Play size={10} fill="currentColor" />
                                        )}
                                      </button>
                                    ) : (
                                      <Music size={13} color="var(--green)" />
                                    )}
                                    <span
                                      style={{
                                        fontSize: 10.5,
                                        fontWeight: 600,
                                        color: "var(--text-1)",
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                      }}
                                      title={cand.title}
                                    >
                                      {cand.title}
                                    </span>
                                  </div>
                                ) : (
                                  <>
                                    {cand.thumbnailUrl && (
                                      <img
                                        src={cand.thumbnailUrl}
                                        alt={cand.title}
                                        style={{
                                          width: "100%",
                                          height: 56,
                                          objectFit: "cover",
                                          borderRadius: 5,
                                          background: "var(--bg-1)",
                                        }}
                                      />
                                    )}
                                    <div
                                      style={{
                                        fontSize: 10.5,
                                        fontWeight: 600,
                                        color: "var(--text-1)",
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                      }}
                                      title={cand.title}
                                    >
                                      {cand.title}
                                    </div>
                                  </>
                                )}
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 4,
                                    fontSize: 9.5,
                                    color: "var(--text-3)",
                                  }}
                                >
                                  <span
                                    style={{
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {cand.source}
                                    {cand.durationSec ? ` · ${Math.round(cand.durationSec)}s` : ""}
                                  </span>
                                  {isRec && (
                                    <span
                                      style={{
                                        fontSize: 9,
                                        fontWeight: 600,
                                        color: "var(--green)",
                                        background: "rgba(48, 209, 136, 0.12)",
                                        padding: "1px 4px",
                                        borderRadius: 4,
                                        flexShrink: 0,
                                      }}
                                    >
                                      Recommended
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}

                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 2 }}>
                    {onDismissResourcePicker && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => {
                          stopPreviewAudio();
                          onDismissResourcePicker(m.id);
                        }}
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      data-testid="resource-picker-confirm"
                      onClick={() => {
                        stopPreviewAudio();
                        const chosen: Record<string, ResourceCandidate | null> = {};
                        for (const grp of m.resource_picker!.groups) {
                          const sid = pickerSelections[m.id]?.[grp.id] ?? grp.recommendedId;
                          chosen[grp.id] =
                            sid === "__skip__"
                              ? null
                              : grp.candidates.find((c) => c.id === sid) ?? grp.candidates[0] ?? null;
                        }
                        void onConfirmResourcePicker(m.id, m.resource_picker!, chosen);
                      }}
                    >
                      <Check size={11} /> Import Picked &amp; Build Cut
                    </button>
                  </div>
                </div>
              )}

              {/* Long-to-Short Highlight Candidates */}
              {m.highlights && m.highlights.length > 0 && (
                <div className="highlight-cards" data-testid="highlight-cards-list">
                  {m.highlights.map((hl) => (
                    <div key={hl.id} className="highlight-card">
                      <div className="highlight-card-head">
                        <span className="highlight-card-title">{hl.title}</span>
                        <span className="highlight-card-score">{hl.score}</span>
                      </div>
                      <div className="highlight-card-meta">
                        <span>
                          {hl.start_sec.toFixed(1)}s–{hl.end_sec.toFixed(1)}s ({hl.duration_sec.toFixed(1)}s)
                        </span>
                        <span>· {hl.reason}</span>
                      </div>
                      <div className="highlight-card-actions">
                        {onSeekToTime && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onSeekToTime(hl.start_sec)}
                          >
                            <Play size={10} /> Preview
                          </button>
                        )}
                        {onForkHighlight && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{
                              borderColor: "rgba(108, 140, 255, 0.45)",
                              background: "rgba(108, 140, 255, 0.15)",
                              color: "#dbe5ff",
                            }}
                            onClick={() => onForkHighlight(hl)}
                            data-testid={`fork-highlight-${hl.id}`}
                          >
                            <Crop size={10} /> Fork 9:16 Short
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {busy && (
          <>
            {(() => {
              const stepCount = liveThinking?.steps.length ?? 0;
              const hasDetails = Boolean(
                liveThinking && (liveThinking.steps.length > 0 || liveThinking.reasoning)
              );
              return (
                <div
                  className={`chat-msg assistant thinking-card live-thinking-card ${
                    liveThinkingOpen ? "expanded" : "compact"
                  }`}
                  data-testid="agent-thinking-row"
                >
                  <button
                    type="button"
                    className="live-thinking-head-btn"
                    onClick={() => hasDetails && setLiveThinkingOpen((v) => !v)}
                    aria-expanded={liveThinkingOpen}
                    data-testid="live-thinking-toggle"
                  >
                    <span className="live-thinking-title">
                      <Loader2 size={12} className="spin-live" />
                      <span className="thinking-label">
                        {busyLabel || "Thinking..."}
                      </span>
                    </span>
                    <span className="live-thinking-meta">
                      {stepCount > 0 && (
                        <span>
                          {stepCount} {stepCount === 1 ? "step" : "steps"} ·
                        </span>
                      )}
                      <span className="live-thinking-sec">{elapsedSec}s</span>
                      {hasDetails &&
                        (liveThinkingOpen ? (
                          <ChevronDown size={12} />
                        ) : (
                          <ChevronRight size={12} />
                        ))}
                    </span>
                  </button>
                  {liveThinkingOpen && liveThinking && hasDetails && (
                    <div className="thinking-body live">
                      {liveThinking.steps.length > 0 && (
                        <div className="thinking-steps-list">
                          {liveThinking.steps.map((s, idx) => (
                            <div key={idx} className="thinking-step-row">
                              <span className={`thinking-step-icon ${s.status}`}>
                                {s.status === "done" ? (
                                  <Check size={10} />
                                ) : s.status === "error" ? (
                                  <X size={10} />
                                ) : (
                                  <Loader2 size={10} className="spin-live" />
                                )}
                              </span>
                              <span className="thinking-step-label" title={s.label}>{s.label}</span>
                              {s.detail && (
                                <span className="thinking-step-detail" title={s.detail}>
                                  {s.detail}
                                </span>
                              )}
                              {typeof s.durationMs === "number" && (
                                <span className="thinking-step-dur">
                                  {(s.durationMs / 1000).toFixed(1)}s
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {liveThinking.reasoning && (
                        <div className="thinking-reasoning">{liveThinking.reasoning}</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
            {liveThinking?.streamText && (
              <div
                className="chat-msg assistant live-stream-bubble"
                data-testid="agent-live-stream"
              >
                <div className="chat-msg-text">
                  <ChatMarkdown content={liveThinking.streamText} />
                  <span className="stream-caret" aria-hidden="true" />
                </div>
              </div>
            )}
          </>
        )}

        {/* Collapsible Close-Call Duels — anchored at bottom of chat stream so newly generated takes appear in view */}
        {openDuels.length > 0 && (
          <div
            className="artifact-card"
            data-testid="duel-cards-section"
            style={{ marginTop: 10 }}
          >
            <button
              type="button"
              className="artifact-title"
              style={{ width: "100%", marginBottom: duelsOpen ? 6 : 0 }}
              onClick={() => setDuelsOpen((v) => !v)}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                {duelsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                Alternate Takes ({openDuels.length})
              </span>
              <span style={{ fontSize: 11, color: "var(--amber)" }}>Pick</span>
            </button>
            {duelsOpen &&
              openDuels.map((d) => {
                const aAsset = assetById(assets, d.option_a.asset_id);
                const bAsset = assetById(assets, d.option_b.asset_id);
                return (
                  <div key={d.id} style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 600 }}>{d.title}</div>
                    <div style={{ fontSize: 11, color: "var(--text-2)" }}>{d.reason}</div>
                    <div className="duel-pair">
                      <button
                        type="button"
                        className="duel-opt"
                        onClick={() => onResolveDuel(d.id, "a")}
                      >
                        {aAsset?.thumb_path && (
                          <img src={mediaUrl(aAsset.thumb_path)} alt={d.option_a.label} />
                        )}
                        <div style={{ padding: 6 }}>
                          <div style={{ fontSize: 11, fontWeight: 600 }}>
                            A · {d.option_a.label}
                          </div>
                          <div style={{ fontSize: 10, color: "var(--text-2)" }}>
                            {d.option_a.note}
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="duel-opt"
                        onClick={() => onResolveDuel(d.id, "b")}
                      >
                        {bAsset?.thumb_path && (
                          <img src={mediaUrl(bAsset.thumb_path)} alt={d.option_b.label} />
                        )}
                        <div style={{ padding: 6 }}>
                          <div style={{ fontSize: 11, fontWeight: 600 }}>
                            B · {d.option_b.label}
                          </div>
                          <div style={{ fontSize: 10, color: "var(--text-2)" }}>
                            {d.option_b.note}
                          </div>
                        </div>
                      </button>
                    </div>
                  </div>
                );
              })}
          </div>
        )}

        {duelCards.length > 0 && openDuels.length === 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 11.5,
              color: "var(--green)",
              marginTop: 8,
              marginBottom: 8,
            }}
          >
            <CheckCircle2 size={13} /> All {duelCards.length} alternate takes chosen.
          </div>
        )}

        <div ref={chatEndRef} />
      </div>

      {/* Pending Timeline Diff Review Dock — hidden while agent is still running/reviewing, never overlaps chat */}
      {!busy && pendingHunks.length > 0 && (
        <div
          className="diff-review-dock"
          data-testid="agent-diff-review-card"
        >
          <div className="diff-review-header">
            <button
              type="button"
              className="diff-review-toggle"
              onClick={() => setDiffExpanded((v) => !v)}
              title={diffExpanded ? "Collapse change details" : "Inspect individual changes"}
            >
              {diffExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <GitCompare size={13} color="var(--green)" />
              <span className="diff-review-count">
                {pendingHunks.length} {pendingHunks.length === 1 ? "change" : "changes"} ready
              </span>
            </button>
            {onDiffPreviewModeChange && (
              <div className="diff-review-mode-pills" role="group" aria-label="Preview original vs proposed">
                {(["before", "after"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`diff-mode-pill ${diffPreviewMode === m ? "active" : ""}`}
                    onClick={() => onDiffPreviewModeChange(m)}
                  >
                    {m === "before" ? "Before" : "After"}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Grouped category chips (click any chip to expand & filter to that track category) */}
          <div className="diff-group-chips">
            {groupedPendingDiff.length > 1 && (
              <button
                type="button"
                className={`diff-group-chip ${diffExpanded && diffActiveGroup === "all" ? "active" : ""}`}
                onClick={() => {
                  setDiffActiveGroup("all");
                  setDiffExpanded(true);
                }}
              >
                All ({pendingHunks.length})
              </button>
            )}
            {groupedPendingDiff.map((g) => (
              <button
                key={g.key}
                type="button"
                className={`diff-group-chip ${diffExpanded && diffActiveGroup === g.key ? "active" : ""}`}
                onClick={() => {
                  if (diffExpanded && diffActiveGroup === g.key) {
                    setDiffExpanded(false);
                  } else {
                    setDiffActiveGroup(g.key);
                    setDiffExpanded(true);
                  }
                }}
              >
                {g.key === "clips" ? (
                  <Film size={10} />
                ) : g.key === "graphics" ? (
                  <Layers size={10} />
                ) : g.key === "audio" ? (
                  <Music size={10} />
                ) : (
                  <Palette size={10} />
                )}
                <span>
                  {g.hunks.length} {g.label.toLowerCase()}
                </span>
              </button>
            ))}
          </div>

          {/* Visually & temporally grounded diff list (click any row to jump playhead & preview Before/After/Split!) */}
          {diffExpanded && (
            <div className="diff-review-list">
              {groupedPendingDiff
                .filter((g) => diffActiveGroup === "all" || g.key === diffActiveGroup)
                .map((g) => (
                  <div key={g.key} className="diff-review-section">
                    <div className="diff-review-section-head">
                      <span className="diff-review-section-title">
                        {g.label} ({g.hunks.length})
                      </span>
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          type="button"
                          className="diff-group-action accept"
                          onClick={() => resolveHunkGroup(g.hunks, "accepted")}
                          title={`Accept all ${g.hunks.length} ${g.label.toLowerCase()} changes`}
                        >
                          <Check size={10} /> Keep
                        </button>
                        <button
                          type="button"
                          className="diff-group-action reject"
                          onClick={() => resolveHunkGroup(g.hunks, "rejected")}
                          title={`Reject all ${g.hunks.length} ${g.label.toLowerCase()} changes`}
                        >
                          <X size={10} /> Drop
                        </button>
                      </div>
                    </div>
                    {g.hunks.map((h) => {
                      const clip = h.after_clip ?? h.before_clip ?? null;
                      const clipAsset = clip ? assetById(assets, clip.asset_id) ?? null : null;
                      const thumbUrl = clipAsset?.thumb_path ? mediaUrl(clipAsset.thumb_path) : "";
                      const isRemove = h.kind.startsWith("remove");
                      const isAdd = h.kind.startsWith("add");
                      const trackBadge = clip
                        ? `V${clip.track}`
                        : h.after_audio
                        ? `A${h.after_audio.track}`
                        : h.after_overlay
                        ? h.after_overlay.kind === "custom_canvas"
                          ? "FX"
                          : h.after_overlay.kind.replace(/_/g, " ")
                        : null;
                      const rangeLabel =
                        h.kind !== "modify_style" &&
                        Number.isFinite(h.time_range.start) &&
                        h.time_range.end > h.time_range.start
                          ? `${formatMentionTime(h.time_range.start)}–${formatMentionTime(h.time_range.end)}`
                          : h.kind !== "modify_style" && Number.isFinite(h.time_range.start)
                          ? formatMentionTime(h.time_range.start)
                          : "";
                      const detailSub = clipAsset?.filename
                        ? `${clipAsset.filename}${clip ? ` · ${clip.duration.toFixed(1)}s` : ""}`
                        : h.after_overlay?.text
                        ? h.after_overlay.text.slice(0, 48)
                        : h.reason && h.reason !== h.summary
                        ? h.reason.slice(0, 56)
                        : "";
                      return (
                        <div
                          key={h.id}
                          className={`diff-hunk-row ${inspectedHunkId === h.id ? "inspected" : ""}`}
                          onClick={() => inspectDiffHunk(h)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              inspectDiffHunk(h);
                            }
                          }}
                          title={`Click to preview ${isRemove ? "Before" : "After"} @ ${rangeLabel || "timeline"} — ${h.summary}`}
                        >
                          <span
                            className={`diff-hunk-op ${isRemove ? "remove" : isAdd ? "add" : "modify"}`}
                          >
                            {isRemove ? "−" : isAdd ? "+" : "~"}
                          </span>
                          {thumbUrl && (
                            <img src={thumbUrl} alt="" className="diff-hunk-thumb" />
                          )}
                          <div className="diff-hunk-info">
                            <div className="diff-hunk-title-row">
                              <span className="diff-hunk-summary">{h.summary}</span>
                              {trackBadge && <span className="diff-hunk-track">{trackBadge}</span>}
                              {rangeLabel && <span className="diff-hunk-time">{rangeLabel}</span>}
                            </div>
                            {detailSub && <div className="diff-hunk-sub">{detailSub}</div>}
                          </div>
                          <div
                            className="diff-hunk-actions"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="btn btn-green btn-sm"
                              style={{ padding: "2px 4px" }}
                              onClick={() => onResolveHunk(h.id, "accepted")}
                              title="Accept change"
                              aria-label={`Accept change: ${h.summary}`}
                            >
                              <Check size={10} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-red btn-sm"
                              style={{ padding: "2px 4px" }}
                              onClick={() => onResolveHunk(h.id, "rejected")}
                              title="Reject change"
                              aria-label={`Reject change: ${h.summary}`}
                            >
                              <X size={10} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
            </div>
          )}

          <div className="diff-review-footer">
            <button
              type="button"
              className="btn btn-green btn-sm"
              style={{ flex: 1, justifyContent: "center" }}
              onClick={onAcceptAllDiff}
            >
              <Check size={12} /> Apply All
            </button>
            <button type="button" className="btn btn-red btn-sm" onClick={onRejectAllDiff}>
              Discard
            </button>
          </div>
        </div>
      )}

      {/* AGY-Style Always-Active Prompt Composer with Queued Follow-Up Tray */}
      <div className="chat-composer">
        {queuedPrompts.length > 0 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              marginBottom: 4,
            }}
            data-testid="queued-prompts-tray"
          >
            {queuedPrompts.map((q, idx) => (
              <div
                key={q.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 7px",
                  borderRadius: 6,
                  background: "rgba(108, 140, 255, 0.1)",
                  border: "1px dashed rgba(108, 140, 255, 0.45)",
                  fontSize: 11,
                  color: "var(--text-1)",
                }}
              >
                <Clock size={11} color="var(--accent)" style={{ flexShrink: 0 }} />
                <span style={{ color: "var(--accent)", fontWeight: 600, flexShrink: 0 }}>
                  Queued #{idx + 1}
                </span>
                <span
                  style={{
                    flex: 1,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                  title={q.displayText || q.text}
                >
                  {q.displayText || q.text}
                </span>
                <button
                  className="btn btn-sm"
                  style={{ padding: "1px 4px" }}
                  onClick={() => onRemoveQueued(q.id)}
                  title="Remove from queue"
                  aria-label="Remove queued prompt"
                >
                  <X size={10} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="composer-box" style={{ position: "relative" }}>
          {/* Live Inline `/` Actions & `@` Mentions Popover (AGY / Claude Code style) */}
          {activeTrigger && popoverItemsCount > 0 && (
            <div
              className="composer-popover"
              role="listbox"
              aria-label={activeTrigger.kind === "slash" ? "Slash actions" : "Mentions"}
              data-testid={
                activeTrigger.kind === "slash" ? "slash-command-menu" : "inline-mention-menu"
              }
            >
              <div className="composer-popover-header">
                <span>
                  {activeTrigger.kind === "slash" ? "Actions (/)" : "Mention (@)"}
                </span>
                <span className="composer-popover-hint">↑↓ · ↵ · esc</span>
              </div>
              <div className="composer-popover-list" ref={popoverListRef}>
                {activeTrigger.kind === "slash"
                  ? filteredSlash.map((cmd, idx) => (
                      <button
                        key={cmd.command}
                        type="button"
                        role="option"
                        aria-selected={idx === popoverIdx}
                        data-pop-idx={idx}
                        className={`composer-popover-item ${idx === popoverIdx ? "active" : ""}`}
                        onMouseEnter={() => setPopoverIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applySlashSelection(cmd);
                        }}
                      >
                        <span className="composer-popover-icon">{slashIcon(cmd.command)}</span>
                        <span className="composer-popover-main">
                          <span className="composer-popover-title-row">
                            <span className="composer-popover-cmd">{cmd.command}</span>
                            {cmd.argHint && (
                              <span className="composer-popover-arg">{cmd.argHint}</span>
                            )}
                          </span>
                          <span className="composer-popover-desc">{cmd.description}</span>
                        </span>
                      </button>
                    ))
                  : filteredMentions.map((item, idx) => (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={idx === popoverIdx}
                        data-pop-idx={idx}
                        className={`composer-popover-item ${idx === popoverIdx ? "active" : ""}`}
                        onMouseEnter={() => setPopoverIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyMentionSelection(item);
                        }}
                      >
                        <span className="composer-popover-icon">
                          {item.thumbPath ? (
                            <img
                              src={mediaUrl(item.thumbPath)}
                              alt=""
                              className="composer-popover-thumb"
                            />
                          ) : item.group === "context" ? (
                            <Clock size={13} />
                          ) : item.group === "overlay" ? (
                            <Layers size={13} />
                          ) : item.group === "clip" ? (
                            <Film size={13} />
                          ) : (
                            <AtSign size={13} />
                          )}
                        </span>
                        <span className="composer-popover-main">
                          <span className="composer-popover-label">{item.label}</span>
                        </span>
                        <span className="composer-popover-meta">{item.meta}</span>
                      </button>
                    ))}
              </div>
            </div>
          )}

          {/* Context Reference Tray (Pinned Frame Targets + Attached Files/Images, Antigravity style!) */}
          {(pinnedTargets.length > 0 || attachments.length > 0 || uploadingFiles) && (
            <div className="chat-attachments-tray" data-testid="chat-attachments-tray">
              {pinnedTargets.map((pin) => (
                <div
                  key={pin.id}
                  className="chat-att-chip chat-pin-chip"
                  data-testid={`chat-pin-chip-${pin.index}`}
                >
                  <div className="chat-pin-row-top">
                    <button
                      type="button"
                      className="chat-pin-jump"
                      onClick={() => onSeekToTime?.(pin.time)}
                      title={`Jump playhead to ${formatMentionTime(pin.time)} (${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%)`}
                    >
                      <MapPin size={11} color="var(--accent)" />
                      <span className="chat-pin-label">Pin {pin.index}</span>
                      <span className="chat-att-size">
                        {formatMentionTime(pin.time)} · {Math.round(pin.x * 100)}%,{Math.round(pin.y * 100)}%
                      </span>
                    </button>
                    <button
                      type="button"
                      className="chat-att-remove"
                      onClick={() => onRemovePin?.(pin.id)}
                      aria-label={`Remove Pin ${pin.index}`}
                    >
                      <X size={10} />
                    </button>
                  </div>
                  <input
                    type="text"
                    className="chat-pin-note-input"
                    data-testid="review-pin-note-input"
                    aria-label={`Review note for Pin ${pin.index}`}
                    placeholder="Add review note (e.g. move above face)..."
                    value={pin.note ?? ""}
                    onChange={(e) => onUpdatePinNote?.(pin.id, e.target.value)}
                  />
                </div>
              ))}
              {pinnedTargets.length > 0 && onResolveReviewNotes && (
                <button
                  type="button"
                  className="btn btn-sm chat-resolve-pins-btn"
                  data-testid="resolve-review-notes-btn"
                  disabled={busy}
                  onClick={onResolveReviewNotes}
                  title="Send all pinned canvas notes to the Director in a single batch TimelineDiff"
                >
                  <CheckCheck size={12} />
                  <span>Resolve All Notes ({pinnedTargets.length})</span>
                </button>
              )}
              {attachments.map((att) => (
                <div key={att.id} className="chat-att-chip">
                  {att.kind === "image" && att.dataUrl ? (
                    <img src={att.dataUrl} alt={att.name} className="chat-att-thumb" />
                  ) : att.kind === "image" ? (
                    <ImageIcon size={12} color="var(--accent)" />
                  ) : (
                    <FileText size={12} color="var(--accent)" />
                  )}
                  <span className="chat-att-name" title={att.name}>
                    {att.name}
                  </span>
                  <span className="chat-att-size">
                    {att.sizeBytes >= 1024 * 1024
                      ? `${(att.sizeBytes / (1024 * 1024)).toFixed(1)}M`
                      : `${Math.max(1, Math.round(att.sizeBytes / 1024))}K`}
                  </span>
                  <button
                    type="button"
                    className="chat-att-remove"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((x) => x.id !== att.id))
                    }
                    aria-label={`Remove ${att.name}`}
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
              {uploadingFiles && (
                <div className="chat-att-chip">
                  <Loader2 size={11} className="spin-live" />
                  <span className="chat-att-name">Attaching...</span>
                </div>
              )}
            </div>
          )}

          <div className="composer-input-wrap">
            <textarea
              ref={textareaRef}
              rows={1}
              className={prompt === "" && followUpSuggestion ? "has-suggestion" : undefined}
              placeholder={
                followUpSuggestion
                  ? followUpSuggestion.text
                  : "Ask anything, @ to mention, / for actions"
              }
              value={prompt}
              onChange={(e) => {
                const val = e.target.value;
                setPrompt(val);
                setHistoryIdx(-1);
                setActiveTrigger(detectActiveTrigger(val, e.target.selectionStart ?? val.length));
              }}
              onClick={(e) => {
                const ta = e.currentTarget;
                setActiveTrigger(detectActiveTrigger(ta.value, ta.selectionStart ?? ta.value.length));
              }}
              onKeyUp={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  const ta = e.currentTarget;
                  setActiveTrigger(
                    detectActiveTrigger(ta.value, ta.selectionStart ?? ta.value.length)
                  );
                }
              }}
              onPaste={(e) => {
                const items = Array.from(e.clipboardData?.items || []);
                const pastedFiles = items
                  .filter((it) => it.kind === "file")
                  .map((it) => it.getAsFile())
                  .filter((f): f is File => Boolean(f));
                if (pastedFiles.length > 0) {
                  e.preventDefault();
                  void ingestFileList(pastedFiles);
                }
              }}
              onKeyDown={(e) => {
                // 1. Live `/` or `@` popover navigation
                if (activeTrigger && popoverItemsCount > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPopoverIdx((i) => (i + 1) % popoverItemsCount);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPopoverIdx((i) => (i - 1 + popoverItemsCount) % popoverItemsCount);
                    return;
                  }
                  if (!e.shiftKey && (e.key === "Tab" || e.key === "Enter")) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (activeTrigger.kind === "slash") {
                      const picked = filteredSlash[popoverIdx];
                      if (picked) applySlashSelection(picked);
                    } else {
                      const picked = filteredMentions[popoverIdx];
                      if (picked) applyMentionSelection(picked);
                    }
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setActiveTrigger(null);
                    return;
                  }
                }

                // 1b. Tab accepts inline follow-up suggestion when composer is empty (Claude Code style)
                if (
                  e.key === "Tab" &&
                  !e.shiftKey &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.altKey &&
                  prompt === "" &&
                  followUpSuggestion
                ) {
                  e.preventDefault();
                  acceptFollowUpSuggestion();
                  return;
                }

                // 2. Shift+Tab toggles Plan <-> Turbo mode (Claude Code muscle memory)
                if (e.key === "Tab" && e.shiftKey) {
                  e.preventDefault();
                  const nextMode: AutonomyMode = autonomy === "autopilot" ? "copilot" : "autopilot";
                  onAutonomyChange(nextMode);
                  window.dispatchEvent(
                    new CustomEvent("cutgraph:toast", {
                      detail:
                        nextMode === "autopilot"
                          ? "Turbo mode — builds immediately"
                          : "Plan mode — clarifies before editing",
                    })
                  );
                  return;
                }

                // 3. Escape stops active generation (or dismisses inline follow-up suggestion when idle & empty)
                if (e.key === "Escape") {
                  if (busy) {
                    e.preventDefault();
                    onCancelCurrent();
                    return;
                  }
                  if (prompt === "" && followUpSuggestion && lastAssistantMsgId) {
                    e.preventDefault();
                    setDismissedSuggestionMsgId(lastAssistantMsgId);
                    return;
                  }
                }

                // 4. Up/Down arrow recalls previous prompts when empty or browsing history
                if (
                  e.key === "ArrowUp" &&
                  userHistory.length > 0 &&
                  (prompt === "" || historyIdx >= 0) &&
                  (e.currentTarget.selectionStart ?? 0) === 0
                ) {
                  e.preventDefault();
                  if (historyIdx < 0) setDraftBeforeHistory(prompt);
                  const nextIdx = Math.min(userHistory.length - 1, historyIdx + 1);
                  setHistoryIdx(nextIdx);
                  setPrompt(userHistory[nextIdx] || "");
                  return;
                }
                if (e.key === "ArrowDown" && historyIdx >= 0) {
                  e.preventDefault();
                  const nextIdx = historyIdx - 1;
                  setHistoryIdx(nextIdx);
                  setPrompt(nextIdx < 0 ? draftBeforeHistory : userHistory[nextIdx] || "");
                  return;
                }

                // 5. Enter submits directly; Cmd/Ctrl+Enter or Opt/Alt+Enter adds to follow-up queue while busy
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  const wantsQueue = busy && (e.metaKey || e.ctrlKey || e.altKey);
                  handleSend(undefined, wantsQueue ? "queue" : "send");
                }
              }}
              data-testid="agent-prompt-input"
            />
            {prompt === "" && followUpSuggestion && (
              <button
                type="button"
                className="composer-suggest-tab"
                onClick={acceptFollowUpSuggestion}
                title={`Press Tab to fill "${followUpSuggestion.text}" (Esc to dismiss)`}
                data-testid="composer-followup-tab"
              >
                Tab
              </button>
            )}
          </div>

          <div className="composer-footer">
            <div className="add-context-wrap" ref={contextWrapRef}>
              <button
                type="button"
                className={`add-context-btn ${contextMenuOpen ? "open" : ""}`}
                onClick={() => {
                  setActiveTrigger(null);
                  setStyleMenuOpen(false);
                  setContextMenuOpen((o) => !o);
                }}
                title="Add Context (Files, Folder, @ Mentions, / Actions, Drive, Gmail, MCP)"
                aria-label="Add Context"
                data-testid="add-context-btn"
              >
                <Plus size={14} />
              </button>

              {contextMenuOpen && (
                <div className="add-context-menu" data-testid="add-context-menu">
                  <div className="add-context-header">Add Context</div>
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setContextMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                  >
                    <Paperclip size={14} className="add-context-icon" />
                    <span>Files</span>
                  </button>
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setContextMenuOpen(false);
                      onOpenFolder();
                    }}
                  >
                    <FolderOpen size={14} className="add-context-icon" />
                    <span>Folder</span>
                  </button>
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setContextMenuOpen(false);
                      const sep = prompt && !prompt.endsWith(" ") ? " " : "";
                      const next = `${prompt}${sep}@`;
                      focusComposerWithCaret(next, next.length);
                    }}
                  >
                    <AtSign size={14} className="add-context-icon" />
                    <span>Mentions</span>
                    <span className="add-context-meta">@</span>
                  </button>
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setContextMenuOpen(false);
                      focusComposerWithCaret("/", 1);
                    }}
                  >
                    <Zap size={14} className="add-context-icon" />
                    <span>Actions</span>
                    <span className="add-context-meta">/</span>
                  </button>
                  <div className="add-context-divider" />
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setContextMenuOpen(false);
                      onOpenConnectors("gdrive");
                    }}
                    data-testid="context-gdrive-btn"
                  >
                    <HardDrive size={14} className="add-context-icon" />
                    <span>Drive</span>
                    <span
                      className={`add-context-status ${
                        gdriveConn?.status === "connected" ? "connected" : ""
                      }`}
                    >
                      {gdriveConn?.status === "connected" ? "Connected" : "Set up"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setContextMenuOpen(false);
                      onOpenConnectors("gmail");
                    }}
                    data-testid="context-gmail-btn"
                  >
                    <Mail size={14} className="add-context-icon" />
                    <span>Gmail</span>
                    <span
                      className={`add-context-status ${
                        gmailConn?.status === "connected" ? "connected" : ""
                      }`}
                    >
                      {gmailConn?.status === "connected" ? "Connected" : "Set up"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setContextMenuOpen(false);
                      onOpenConnectors("mcp");
                    }}
                    data-testid="context-mcp-btn"
                  >
                    <Plug size={14} className="add-context-icon" />
                    <span>MCP Servers</span>
                    <span
                      className={`add-context-status ${
                        activeCustomMcpCount > 0 ? "connected" : ""
                      }`}
                    >
                      {activeCustomMcpCount > 0 ? `${activeCustomMcpCount} active` : "Set up"}
                    </span>
                  </button>
                </div>
              )}

              <button
                type="button"
                className={`composer-mode-pill ${autonomy === "autopilot" ? "turbo" : ""}`}
                onClick={() =>
                  onAutonomyChange(autonomy === "autopilot" ? "copilot" : "autopilot")
                }
                title={
                  autonomy === "autopilot"
                    ? "Turbo mode: skips questions & edits immediately (⇧Tab for Plan)"
                    : "Plan mode: confirms direction & previews edits before applying (⇧Tab for Turbo)"
                }
                data-testid="composer-mode-toggle"
              >
                {autonomy === "autopilot" ? (
                  <>
                    <Zap size={11} />
                    Turbo
                  </>
                ) : (
                  <>
                    <Sparkles size={11} />
                    Plan
                  </>
                )}
              </button>

              <button
                type="button"
                className={`composer-mode-pill ${styleMenuOpen ? "open" : ""}`}
                onClick={() => {
                  setContextMenuOpen(false);
                  setActiveTrigger(null);
                  setStyleMenuOpen((o) => !o);
                }}
                title="Choose an optional editing craft format or set personal Style Rules"
                data-testid="director-style-btn"
              >
                <span>
                  {skill === "custom"
                    ? "Auto"
                    : skill === "editorial_explainer"
                    ? "Explainer"
                    : skill === "product_launch"
                    ? "Showcase"
                    : skill === "talking_head"
                    ? "Dialogue"
                    : skill === "screen_demo"
                    ? "Demo"
                    : "Montage"}
                </span>
                {styleRules.trim().length > 0 && (
                  <span className="style-rules-pip" title="Custom Style Rules active" />
                )}
                <ChevronDown size={10} style={{ opacity: 0.65 }} />
              </button>

              {styleMenuOpen && (
                <div
                  className="add-context-menu director-style-menu"
                  data-testid="director-style-menu"
                >
                  <div className="add-context-header">Craft Format (Optional)</div>
                  {(
                    [
                      "custom",
                      "travel_montage",
                      "editorial_explainer",
                      "product_launch",
                      "talking_head",
                      "screen_demo",
                    ] as SkillId[]
                  ).map((id) => {
                    const info = BUILTIN_SKILLS[id];
                    const active = skill === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`director-style-item ${active ? "active" : ""}`}
                        onClick={() => {
                          onSkillChange(id);
                        }}
                      >
                        <div className="director-style-row">
                          <span className="director-style-name">{info.name}</span>
                          {active && <Check size={12} color="var(--accent)" />}
                        </div>
                        <div className="director-style-desc">{info.tagline}</div>
                      </button>
                    );
                  })}
                  <div className="add-context-divider" />
                  <div className="style-rules-section">
                    <div className="style-rules-head">
                      <span>Your Style Rules</span>
                      {styleRules.trim() && (
                        <button
                          type="button"
                          className="style-rules-clear"
                          onClick={() => onStyleRulesChange("")}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={2}
                      className="style-rules-input"
                      placeholder="e.g. Calm 4s cuts, minimal serif titles, no stingers…"
                      value={styleRules}
                      onChange={(e) => onStyleRulesChange(e.target.value)}
                      data-testid="style-rules-input"
                    />
                  </div>
                  {onOpenSettings && (
                    <>
                      <div className="add-context-divider" />
                      <button
                        type="button"
                        className="director-style-item"
                        onClick={() => {
                          setStyleMenuOpen(false);
                          onOpenSettings();
                        }}
                      >
                        <div className="director-style-row">
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            <Settings size={11} />
                            <span className="director-style-name">All Studio Settings…</span>
                          </span>
                          <span className="add-context-meta">⌘,</span>
                        </div>
                      </button>
                    </>
                  )}
                </div>
              )}

              {busy && (
                <span className="composer-status-hint" title="Enter sends immediately · Cmd/Opt+Enter adds to follow-up queue">
                  ↵ send · ⌘↵ queue
                </span>
              )}
              {!busy && !aiConnected && (
                <span className="composer-status-hint">Offline</span>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              {busy && (
                <button
                  type="button"
                  className="composer-stop-btn"
                  onClick={onCancelCurrent}
                  title="Stop generation (Esc)"
                  aria-label="Stop generation"
                  data-testid="agent-stop-btn"
                >
                  <Square size={9} fill="currentColor" />
                </button>
              )}
              <button
                type="button"
                className={`composer-send-btn ${
                  prompt.trim() || attachments.length > 0 ? "ready" : ""
                }`}
                onClick={(e) =>
                  handleSend(
                    undefined,
                    busy && (e.metaKey || e.ctrlKey || e.altKey) ? "queue" : "send"
                  )
                }
                disabled={!prompt.trim() && attachments.length === 0}
                title={busy ? "Send now (Enter) · ⌘↵ / ⌥↵ to queue" : "Send direction (Enter)"}
                aria-label={busy ? "Send now" : "Send direction"}
                data-testid="agent-send-btn"
              >
                <ArrowUp size={14} strokeWidth={2.4} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {previewSourced && (
        <MediaPreviewModal
          asset={previewSourced.asset}
          title={previewSourced.title}
          subtitle={previewSourced.subtitle}
          onClose={() => setPreviewSourced(null)}
          testId="chat-sourced-preview-modal"
        />
      )}
    </aside>
  );
});
