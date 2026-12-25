import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Film,
  FolderOpen,
  GitCompare,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Mail,
  Paperclip,
  Plug,
  Plus,
  ScanEye,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import {
  assetById,
  BUILTIN_SKILLS,
  type AgentMessage,
  type AutonomyMode,
  type ChatAttachment,
  type ConnectorConfig,
  type DuelCard,
  type MediaAsset,
  type SkillId,
  type StoryPlan,
  type TimelineDiff,
  type VisualReviewReport,
  type VlmCritiqueResult,
} from "@video-editor/shared";
import { mediaUrl } from "../api/studioApi";
import {
  inferAccentColor,
  inferMotionPreview,
  MotionPreviewThumb,
} from "./MotionPreviewThumb";

interface AgentPanelProps {
  assets: MediaAsset[];
  skill: SkillId;
  onSkillChange: (s: SkillId) => void;
  storyPlan: StoryPlan | null;
  onRemoveStoryBeat: (beatId: string) => void;
  onAssembleFromPlan: () => Promise<void>;
  duelCards: DuelCard[];
  onResolveDuel: (duelId: string, pick: "a" | "b") => void;
  pendingDiff: TimelineDiff | null;
  onResolveHunk: (hunkId: string, status: "accepted" | "rejected") => void;
  onAcceptAllDiff: () => void;
  onRejectAllDiff: () => void;
  messages: AgentMessage[];
  queuedPrompts: Array<{ id: string; text: string; attachments?: ChatAttachment[] }>;
  onSendPrompt: (prompt: string, attachments?: ChatAttachment[]) => void;
  onAttachFiles: (files: File[]) => Promise<ChatAttachment[]>;
  onOpenFolder: () => void;
  connectors: ConnectorConfig[];
  onOpenConnectors: (tab: "gdrive" | "gmail" | "mcp") => void;
  onApproveProposal: (messageId: string, executionPrompt: string) => void;
  onCancelCurrent: () => void;
  onRemoveQueued: (id: string) => void;
  onVisualIndex: () => Promise<void>;
  onCritiqueCut: () => Promise<void>;
  onRefineFromReview?: (report: VisualReviewReport, origPrompt?: string) => void;
  onSeekToTime?: (t: number) => void;
  autoReview: boolean;
  onToggleAutoReview: () => void;
  autonomy: AutonomyMode;
  onAutonomyChange: (mode: AutonomyMode) => void;
  critique: VlmCritiqueResult | null;
  hasClips: boolean;
  busy: boolean;
  busyLabel: string;
  aiConnected: boolean;
}

const QUICK_PROMPTS_WITH_CUT = [
  { label: "Kinetic Intro", prompt: "Design a punchy opening brand animation and ask me what style I prefer before building it." },
  { label: "Stinger Bridges", prompt: "Add sleek geometric stinger wipe and route progress bridging animations between the major acts with Sound FX." },
  { label: "REC + Shake FX", prompt: "Add a camera REC viewfinder HUD on the opening clips plus rhythmic impact zoom punch and RGB glitch on the beat drop." },
  { label: "Split-Screen", prompt: "Create a 50/50 side-by-side split-screen comparison from 0:04 to 0:09 pairing a night clip on the right half over the daytime shot." },
  { label: "Propose Direction", prompt: "Propose a complete visual, motion graphics, and effects direction for this video and ask for my approval before editing." },
];

const QUICK_PROMPTS_EMPTY = [
  { label: "Auto-Cut Highlight", prompt: "Create a beat-synced 30s highlight montage with clean titles and smooth Ken Burns motion." },
  { label: "15s Vertical Reel", prompt: "Make a high-energy 15-second 9:16 vertical reel from the sharpest distinct scenes." },
  { label: "Walkthrough Cut", prompt: "Assemble a crisp walkthrough highlighting the main segments with chapter callouts." },
];

export function AgentPanel({
  assets,
  skill,
  onSkillChange,
  storyPlan,
  onRemoveStoryBeat,
  onAssembleFromPlan,
  duelCards,
  onResolveDuel,
  pendingDiff,
  onResolveHunk,
  onAcceptAllDiff,
  onRejectAllDiff,
  messages,
  queuedPrompts,
  onSendPrompt,
  onAttachFiles,
  onOpenFolder,
  connectors,
  onOpenConnectors,
  onApproveProposal,
  onCancelCurrent,
  onRemoveQueued,
  onVisualIndex,
  onCritiqueCut,
  onRefineFromReview,
  onSeekToTime,
  autoReview,
  onToggleAutoReview,
  autonomy,
  onAutonomyChange,
  critique,
  hasClips,
  busy,
  busyLabel,
  aiConnected,
}: AgentPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);
  const [showQuickActions, setShowQuickActions] = useState(false);
  const [planOpen, setPlanOpen] = useState(!hasClips);
  const [duelsOpen, setDuelsOpen] = useState(!hasClips);
  const [elapsedSec, setElapsedSec] = useState(0);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const contextWrapRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!contextMenuOpen && !mentionPickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (contextWrapRef.current && !contextWrapRef.current.contains(e.target as Node)) {
        setContextMenuOpen(false);
        setMentionPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [contextMenuOpen, mentionPickerOpen]);

  const ingestFileList = async (files: File[]) => {
    if (files.length === 0) return;
    setUploadingFiles(true);
    try {
      const added = await onAttachFiles(files);
      if (added.length > 0) {
        setAttachments((prev) => [...prev, ...added]);
      }
    } finally {
      setUploadingFiles(false);
    }
  };

  useEffect(() => {
    setPlanOpen(!hasClips);
    setDuelsOpen(!hasClips);
  }, [hasClips, storyPlan?.title]);

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const id = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => clearInterval(id);
  }, [busy, busyLabel]);

  useEffect(() => {
    if (messages.length <= 1 && !busy && !pendingDiff) return;
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy, pendingDiff?.id]);

  const keptCount = assets.filter((a) => a.kind !== "audio" && !a.signals.culled).length;
  const captionedCount = assets.filter(
    (a) => a.kind !== "audio" && !a.signals.culled && Boolean(a.signals.visual_caption)
  ).length;
  const openDuels = duelCards.filter((d) => !d.resolved);
  const pendingHunks = pendingDiff?.hunks.filter((h) => h.status === "pending") ?? [];
  const quickChips = hasClips ? QUICK_PROMPTS_WITH_CUT : QUICK_PROMPTS_EMPTY;

  const handleSend = (override?: string) => {
    const text = (override ?? prompt).trim();
    const curAtts = override ? [] : attachments;
    if (!text && curAtts.length === 0) return;
    const finalPrompt =
      text ||
      `Analyze and use the attached ${curAtts.map((a) => a.name).join(", ")} for this video.`;
    if (!override) {
      setPrompt("");
      setAttachments([]);
    }
    onSendPrompt(finalPrompt, curAtts.length > 0 ? curAtts : undefined);
  };

  const gdriveConn = connectors.find((c) => c.kind === "gdrive");
  const gmailConn = connectors.find((c) => c.kind === "gmail");
  const activeCustomMcpCount = connectors.filter(
    (c) => c.kind === "mcp" && c.status === "connected"
  ).length;

  return (
    <aside
      className={`panel agent-drop-root ${dragActive ? "drag-active" : ""}`}
      aria-label="Video Director Agent"
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) {
          void ingestFileList(files);
        }
      }}
    >
      {dragActive && (
        <div className="agent-drop-overlay" data-testid="agent-drop-overlay">
          <div className="agent-drop-card">
            <Paperclip size={20} color="var(--accent)" />
            <div style={{ fontWeight: 700, fontSize: 13 }}>Drop files to add context</div>
            <div style={{ fontSize: 11, color: "var(--text-2)" }}>
              Images, CSVs, Markdown briefs, PDFs, audio, or video clips
            </div>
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
        <span style={{ display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
          <Sparkles size={13} color="var(--accent)" />
          Video Agent
        </span>
        <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
          {hasClips && (
            <button
              className="btn btn-ghost btn-sm"
              disabled={busy || !aiConnected}
              onClick={() => void onCritiqueCut()}
              title="Render & watch actual composited output frames with the 5-axis VLM Visual Critic"
              data-testid="vlm-critique-btn"
            >
              <ScanEye size={12} />
              Watch
            </button>
          )}
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || keptCount === 0 || !aiConnected}
            onClick={() => void onVisualIndex()}
            title="Let the multimodal VLM visually inspect and caption your kept shots"
            data-testid="visual-index-btn"
          >
            <Eye size={12} />
            See ({captionedCount}/{keptCount})
          </button>
        </div>
      </div>

      {/* Editing Skills Bar + Closed-Loop Auto-Review Toggle (single sleek row) */}
      <div className="skill-bar" style={{ gap: 3, flexWrap: "nowrap", overflowX: "auto" }}>
        {(Object.keys(BUILTIN_SKILLS) as SkillId[]).map((id) => {
          const shortLabel =
            id === "talking_head"
              ? "Talk"
              : id === "editorial_explainer"
              ? "Explain"
              : id === "product_launch"
              ? "Launch"
              : id === "screen_demo"
              ? "Demo"
              : BUILTIN_SKILLS[id].name.split(" ")[0];
          return (
            <button
              key={id}
              className={`skill-chip ${skill === id ? "active" : ""}`}
              style={{ padding: "3px 5px", fontSize: 10, whiteSpace: "nowrap" }}
              onClick={() => onSkillChange(id)}
              title={BUILTIN_SKILLS[id].tagline}
            >
              {shortLabel}
            </button>
          );
        })}
        <button
          type="button"
          className={`skill-chip auto-review-chip ${autoReview ? "active" : ""}`}
          style={{ padding: "3px 5.5px", fontSize: 10, whiteSpace: "nowrap", flexShrink: 0 }}
          onClick={onToggleAutoReview}
          title="Closed-Loop Visual Self-Review: AI renders & watches its own output frames after editing and automatically refines any visual defects"
          data-testid="auto-review-toggle"
        >
          <span className={`auto-review-dot ${autoReview ? "on" : ""}`} />
          Review
        </button>
      </div>

      <div className="panel-scroll">
        {/* VLM Visual Critique Card */}
        {critique && (
          <div className="artifact-card" data-testid="vlm-critique-card">
            <div className="artifact-title">
              <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <ScanEye size={13} color="var(--green)" />
                VLM Cut Review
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
              onClick={() => void handleSend(critique.suggested_prompt)}
            >
              <Wand2 size={12} /> Apply Suggested Polish (Diff)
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
                  {busy ? busyLabel : "Proceed · Assemble Cut (Diff)"}
                </button>
              </>
            )}
          </div>
        )}

        {/* Collapsible Close-Call Duels */}
        {openDuels.length > 0 && (
          <div className="artifact-card" data-testid="duel-cards-section">
            <button
              type="button"
              className="artifact-title"
              style={{ width: "100%", marginBottom: duelsOpen ? 6 : 0 }}
              onClick={() => setDuelsOpen((v) => !v)}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                {duelsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                Close-Call Duels ({openDuels.length})
              </span>
              <span style={{ fontSize: 11, color: "var(--amber)" }}>Your Taste</span>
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
              marginBottom: 8,
            }}
          >
            <CheckCircle2 size={13} /> All {duelCards.length} Close-Call Duels resolved.
          </div>
        )}

        {/* Conversation History — Clean Editorial Studio Stream with Visual Option Cards */}
        <div className="chat-stream">
          {messages.map((m) => (
            <div key={m.id} className={`chat-msg ${m.role}`}>
              {m.role === "assistant" && (
                <div className="chat-role-meta">
                  <Sparkles size={11} color="var(--accent)" />
                  <span>OpenVideo Director</span>
                </div>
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
              <div className="chat-msg-text">{m.content}</div>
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
                                onClick={() => handleSend(`${q.question} -> ${opt}`)}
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
                        handleSend(picks);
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
                    <div className="proposal-audio">♪ {m.proposal.pacing_and_audio}</div>
                  )}
                  {m.proposal.approved ? (
                    <div className="proposal-approved">
                      <CheckCircle2 size={13} /> Approved & building Timeline Diff
                    </div>
                  ) : (
                    <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        style={{ flex: 1, justifyContent: "center" }}
                        onClick={() => onApproveProposal(m.id, m.proposal!.execution_prompt)}
                        data-testid="approve-proposal-btn"
                      >
                        <Check size={12} /> Approve & Build Cut
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setPrompt("Adjust the plan: ")}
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
                  {m.visual_review.sampled_frames.length > 0 && (
                    <div className="vr-frame-strip">
                      {m.visual_review.sampled_frames.map((fr, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="vr-frame-thumb"
                          onClick={() => onSeekToTime?.(fr.timestamp_sec)}
                          title={`Jump playhead to ${fr.timestamp_sec.toFixed(1)}s (${fr.label})`}
                        >
                          <img src={fr.data_url} alt={fr.label} />
                          <span className="vr-frame-cap">
                            {fr.timestamp_sec.toFixed(1)}s · {fr.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* 5-Axis Cinema Craft Subscores */}
                  <div className="vr-axes-grid">
                    {(
                      [
                        ["Graphics", m.visual_review.subscores.graphics_craft],
                        ["Framing", m.visual_review.subscores.composition],
                        ["Type", m.visual_review.subscores.typography],
                        ["Motion", m.visual_review.subscores.motion_flow],
                        ["Prompt", m.visual_review.subscores.prompt_fidelity],
                      ] as const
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

                  {m.visual_review.issues.length > 0 && onRefineFromReview && (
                    <button
                      type="button"
                      className="btn btn-sm clarify-rec-all-btn"
                      style={{ marginTop: 7 }}
                      disabled={busy}
                      onClick={() => onRefineFromReview(m.visual_review!, m.review_prompt)}
                      data-testid="auto-refine-visual-btn"
                    >
                      <Wand2 size={12} /> Auto-Refine Visual Issues
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {busy && (
          <div
            className="chat-msg assistant thinking-card"
            style={{
              color: "var(--accent)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
            data-testid="agent-thinking-row"
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                minWidth: 0,
              }}
            >
              <Loader2 size={14} className="spin-live" />
              <span className="thinking-label">
                {busyLabel || "Video Agent thinking..."}
              </span>
              <span style={{ color: "var(--text-3)", fontSize: 11, flexShrink: 0 }}>
                ({elapsedSec}s)
              </span>
            </span>
            <button
              className="btn btn-red btn-sm"
              onClick={onCancelCurrent}
              title="Stop current generation"
              data-testid="agent-stop-btn"
            >
              <Square size={10} fill="currentColor" /> Stop
            </button>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Pinned Pending Timeline Diff Review Card (always visible above composer during multi-turn Co-Pilot edits) */}
      {pendingHunks.length > 0 && (
        <div
          className="artifact-card"
          style={{
            margin: "0 10px 8px",
            borderColor: "rgba(48, 209, 136, 0.45)",
            background: "rgba(48, 209, 136, 0.08)",
            flexShrink: 0,
          }}
          data-testid="agent-diff-review-card"
        >
          <div className="artifact-title">
            <span style={{ display: "flex", alignItems: "center", gap: 5, color: "var(--green)" }}>
              <GitCompare size={13} />
              Proposed Diff ({pendingHunks.length}{" "}
              {pendingHunks.length === 1 ? "change" : "changes"})
            </span>
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              maxHeight: 112,
              overflowY: "auto",
              marginBottom: 8,
            }}
          >
            {pendingHunks.map((h) => (
              <div
                key={h.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  background: "var(--bg-1)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  padding: "4px 6px",
                }}
              >
                <span
                  style={{
                    color:
                      h.kind === "remove_clip" || h.kind === "remove_overlay"
                        ? "var(--red)"
                        : h.kind === "add_clip" || h.kind === "add_overlay"
                        ? "var(--green)"
                        : "var(--amber)",
                    fontWeight: 700,
                    width: 10,
                    textAlign: "center",
                  }}
                >
                  {h.kind.startsWith("remove") ? "−" : h.kind.startsWith("add") ? "+" : "~"}
                </span>
                <span
                  style={{
                    flex: 1,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                  title={h.summary}
                >
                  {h.summary}
                </span>
                <button
                  className="btn btn-green btn-sm"
                  style={{ padding: "2px 4px" }}
                  onClick={() => onResolveHunk(h.id, "accepted")}
                  title="Accept change"
                >
                  <Check size={10} />
                </button>
                <button
                  className="btn btn-red btn-sm"
                  style={{ padding: "2px 4px" }}
                  onClick={() => onResolveHunk(h.id, "rejected")}
                  title="Reject change"
                >
                  <X size={10} />
                </button>
              </div>
            ))}
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              className="btn btn-green btn-sm"
              style={{ flex: 1, justifyContent: "center" }}
              onClick={onAcceptAllDiff}
            >
              <Check size={12} /> Accept All & Beat-Snap
            </button>
            <button className="btn btn-red btn-sm" onClick={onRejectAllDiff}>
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
                  title={q.text}
                >
                  {q.text}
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

        {showQuickActions && (
          <div
            style={{
              display: "flex",
              gap: 4,
              flexWrap: "wrap",
              marginBottom: 2,
            }}
            data-testid="quick-prompt-chips"
          >
            {quickChips.map((chip) => (
              <button
                key={chip.label}
                type="button"
                className="quick-prompt-chip"
                onClick={() => handleSend(chip.prompt)}
                title={chip.prompt}
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}

        <div className="composer-box">
          {/* Attached Files & Images Tray (Drag-and-Drop / Paste / + Files) */}
          {(attachments.length > 0 || uploadingFiles) && (
            <div className="chat-attachments-tray" data-testid="chat-attachments-tray">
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

          <textarea
            rows={2}
            placeholder={
              busy
                ? "Type a follow-up or drop files to queue next…"
                : hasClips
                ? "Direct your cut, drop briefs/CSVs, or paste a screenshot…"
                : "Describe your video or drop CSVs, briefs & footage…"
            }
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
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
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            data-testid="agent-prompt-input"
          />

          <div className="composer-footer">
            <div className="add-context-wrap" ref={contextWrapRef}>
              <button
                type="button"
                className={`add-context-btn ${contextMenuOpen ? "open" : ""}`}
                onClick={() => {
                  setMentionPickerOpen(false);
                  setContextMenuOpen((o) => !o);
                }}
                title="Add Context (Files, Folder, Mentions, Drive, Gmail, MCP)"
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
                      setMentionPickerOpen(true);
                    }}
                  >
                    <AtSign size={14} className="add-context-icon" />
                    <span>Mentions</span>
                  </button>
                  <button
                    type="button"
                    className="add-context-item"
                    onClick={() => {
                      setShowQuickActions((v) => !v);
                      setContextMenuOpen(false);
                    }}
                  >
                    <Zap size={14} className="add-context-icon" />
                    <span>Actions</span>
                    <span className="add-context-meta">
                      {showQuickActions ? "Shown" : "Hidden"}
                    </span>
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

              {mentionPickerOpen && (
                <div className="add-context-menu" style={{ width: 250 }} data-testid="mentions-menu">
                  <div className="add-context-header">Mention Asset (@)</div>
                  <div style={{ maxHeight: 200, overflowY: "auto" }}>
                    {assets.slice(0, 14).map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        className="add-context-item"
                        onClick={() => {
                          setPrompt((prev) =>
                            `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@${a.id} (${a.filename}) `
                          );
                          setMentionPickerOpen(false);
                        }}
                      >
                        <span style={{ color: "var(--accent)", fontWeight: 700, fontSize: 11 }}>
                          @{a.id}
                        </span>
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {a.filename}
                        </span>
                      </button>
                    ))}
                  </div>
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
                    ? "Turbo mode: skips clarifying questions & builds immediately (click to switch to Plan)"
                    : "Plan mode: asks visual clarifying questions & proposes Timeline Diffs (click to switch to Turbo)"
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

              <span className="composer-status-hint">
                {busy
                  ? "Running · Enter queues"
                  : aiConnected
                  ? "Ready"
                  : "Offline mode"}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              {busy && (
                <button
                  type="button"
                  className="composer-stop-btn"
                  onClick={onCancelCurrent}
                  title="Stop generation"
                  aria-label="Stop generation"
                >
                  <Square size={9} fill="currentColor" />
                </button>
              )}
              <button
                type="button"
                className={`composer-send-btn ${
                  prompt.trim() || attachments.length > 0 ? "ready" : ""
                }`}
                onClick={() => handleSend()}
                disabled={!prompt.trim() && attachments.length === 0}
                title={busy ? "Queue follow-up (Enter)" : "Send direction (Enter)"}
                aria-label={busy ? "Queue follow-up" : "Send direction"}
                data-testid="agent-send-btn"
              >
                <ArrowUp size={14} strokeWidth={2.4} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
