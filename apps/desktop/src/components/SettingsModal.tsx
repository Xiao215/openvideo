import { useEffect, useRef, useState } from "react";
import {
  ArrowUpCircle,
  Check,
  Code2,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Loader2,
  Mail,
  Mic,
  Play,
  Plug,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  BUILTIN_SKILLS,
  CANVAS_PRESETS,
  DEFAULT_APP_SETTINGS,
  STYLE_RULE_PRESETS,
  TTS_VOICE_OPTIONS,
  listOpenAiModels,
  sanitizeAppSettings,
  sanitizeProjectSettingsOverride,
  settingsToOpenAiConfig,
  type AppSettings,
  type AudioDuckingStrength,
  type AutoReviewMode,
  type AutonomyMode,
  type CanvasPresetId,
  type CaptionStyle,
  type ConnectorConfig,
  type DefaultTransitionKind,
  type EditApprovalPolicy,
  type OnlineSourcingPolicy,
  type ProjectSettingsOverride,
  type SettingsTabId,
  type SkillId,
} from "@video-editor/shared";
import {
  clearRenderCacheApi,
  getRenderCacheStats,
  isDesktopApp,
  pickFolderDialog,
  previewVoiceoverTts,
  type RenderCacheStats,
} from "../api/studioApi";
import { StudioSelect } from "./StudioSelect";
import { StudioSwitch } from "./StudioSwitch";
import type { AppUpdateState } from "../utils/appUpdater";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

interface SettingsModalProps {
  settings: AppSettings;
  projectOverride: ProjectSettingsOverride;
  projectName?: string;
  projectDir?: string;
  settingsPath: string;
  projectSettingsPath?: string;
  connectors: ConnectorConfig[];
  initialTab?: SettingsTabId;
  updateState?: AppUpdateState;
  onCheckForUpdates?: () => Promise<void> | void;
  onDownloadUpdate?: () => Promise<void> | void;
  onRestartToUpdate?: () => Promise<void> | void;
  onOpenReleasePage?: () => Promise<void> | void;
  onSave: (nextUser: AppSettings, nextProject?: ProjectSettingsOverride) => Promise<void> | void;
  onOpenConnectors: (tab: "gdrive" | "gmail" | "mcp") => void;
  onClose: () => void;
}

const TABS: Array<{ id: SettingsTabId; label: string; icon: typeof Cpu }> = [
  { id: "ai", label: "AI & Models", icon: Cpu },
  { id: "director", label: "Director & Rules", icon: Sparkles },
  { id: "audio", label: "Voice & Captions", icon: Mic },
  { id: "studio", label: "Timeline & Export", icon: SlidersHorizontal },
  { id: "integrations", label: "Integrations & App", icon: Plug },
];

export function SettingsModal({
  settings,
  projectOverride,
  projectName,
  projectDir,
  settingsPath,
  projectSettingsPath,
  connectors,
  initialTab = "ai",
  updateState,
  onCheckForUpdates,
  onDownloadUpdate,
  onRestartToUpdate,
  onOpenReleasePage,
  onSave,
  onOpenConnectors,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [draft, setDraft] = useState<AppSettings>(() => sanitizeAppSettings(settings));
  const [projDraft, setProjDraft] = useState<ProjectSettingsOverride>(() =>
    sanitizeProjectSettingsOverride(projectOverride)
  );
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonScope, setJsonScope] = useState<"user" | "project">("user");
  const [jsonText, setJsonText] = useState("");
  const [jsonErr, setJsonErr] = useState("");

  // AI provider model discovery
  const [models, setModels] = useState<string[]>([]);
  const [aiStatus, setAiStatus] = useState("");

  // Voice preview state
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const [voicePreviewStatus, setVoicePreviewStatus] = useState("");
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Render cache state
  const [cacheStats, setCacheStats] = useState<RenderCacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (activeTab !== "integrations") return;
    let alive = true;
    void getRenderCacheStats(projectDir)
      .then((stats) => {
        if (alive) setCacheStats(stats);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [activeTab, projectDir]);

  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current = null;
      }
    };
  }, []);

  const openJsonMode = (scope: "user" | "project" = jsonScope) => {
    const effectiveScope = scope === "project" && !projectDir ? "user" : scope;
    setJsonScope(effectiveScope);
    setJsonText(
      JSON.stringify(effectiveScope === "project" ? projDraft : draft, null, 2)
    );
    setJsonErr("");
    setJsonMode(true);
  };

  const applyJsonDraftToState = (): { ok: boolean; user: AppSettings; proj: ProjectSettingsOverride } => {
    if (!jsonMode) return { ok: true, user: draft, proj: projDraft };
    try {
      const parsed = JSON.parse(jsonText);
      if (jsonScope === "project") {
        const cleanProj = sanitizeProjectSettingsOverride(parsed);
        setProjDraft(cleanProj);
        setJsonErr("");
        return { ok: true, user: draft, proj: cleanProj };
      } else {
        const cleanUser = sanitizeAppSettings(parsed);
        setDraft(cleanUser);
        setJsonErr("");
        return { ok: true, user: cleanUser, proj: projDraft };
      }
    } catch (err) {
      setJsonErr(err instanceof Error ? err.message : "Invalid JSON");
      return { ok: false, user: draft, proj: projDraft };
    }
  };

  const handleToggleJsonMode = () => {
    if (jsonMode) {
      const res = applyJsonDraftToState();
      if (!res.ok) return;
      setJsonMode(false);
    } else {
      openJsonMode("user");
    }
  };

  const handleSwitchJsonScope = (nextScope: "user" | "project") => {
    if (nextScope === jsonScope) return;
    const res = applyJsonDraftToState();
    if (!res.ok) return;
    setJsonScope(nextScope);
    setJsonText(JSON.stringify(nextScope === "project" ? res.proj : res.user, null, 2));
  };

  const handleFetchModels = async () => {
    setAiStatus("Testing connection...");
    const list = await listOpenAiModels(settingsToOpenAiConfig(draft));
    if (list.length > 0) {
      setModels(list);
      setAiStatus(`Connected · Found ${list.length} models`);
      if (!draft.ai.model) {
        setDraft((d) => ({ ...d, ai: { ...d.ai, model: list[0]! } }));
      }
    } else {
      setAiStatus("Could not fetch /v1/models (check URL or server)");
    }
  };

  const handlePreviewVoice = async () => {
    if (previewingVoice) return;
    setPreviewingVoice(true);
    setVoicePreviewStatus("Synthesizing preview...");
    try {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current = null;
      }
      const isZh = /tingting|reed|chinese/i.test(draft.audio.ttsVoice);
      const res = await previewVoiceoverTts({
        text: isZh
          ? "欢迎来到 OpenVideo，这是你当前的默认配音预览。"
          : "Welcome to OpenVideo. This is a preview of your default narration voice.",
        voice: draft.audio.ttsVoice,
        speed: draft.audio.ttsSpeed,
        openaiBaseUrl: draft.ai.baseUrl,
        openaiApiKey: draft.ai.apiKey,
      });
      const audio = new Audio(`data:${res.mimeType};base64,${res.base64}`);
      previewAudioRef.current = audio;
      setVoicePreviewStatus(`Playing (${res.engine} · ${res.durationSec.toFixed(1)}s)`);
      audio.onended = () => setVoicePreviewStatus(`Played (${res.engine})`);
      await audio.play();
    } catch (e) {
      setVoicePreviewStatus(e instanceof Error ? e.message : "Preview failed");
    } finally {
      setPreviewingVoice(false);
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    setCacheNotice("");
    try {
      const res = await clearRenderCacheApi(projectDir);
      setCacheStats(res.stats);
      setCacheNotice(
        res.removedFiles > 0
          ? `Cleared ${res.removedFiles} cached files (${formatBytes(res.freedBytes)} freed)`
          : "Cache is already clean"
      );
    } catch (e) {
      setCacheNotice(e instanceof Error ? e.message : "Failed to clear cache");
    } finally {
      setClearingCache(false);
    }
  };

  const handlePickExportDir = async () => {
    const picked = await pickFolderDialog("Choose Default Export Folder");
    if (picked) {
      setDraft((d) => ({ ...d, studio: { ...d.studio, defaultExportDir: picked } }));
    }
  };

  const handleSaveClick = async () => {
    const applied = applyJsonDraftToState();
    if (!applied.ok) return;
    setSaving(true);
    try {
      await onSave(applied.user, projectDir ? applied.proj : undefined);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const gdriveConn = connectors.find((c) => c.kind === "gdrive");
  const gmailConn = connectors.find((c) => c.kind === "gmail");
  const activeMcpCount = connectors.filter((c) => c.kind === "mcp" && c.enabled).length;
  const knownVoiceValues = new Set(TTS_VOICE_OPTIONS.map((o) => o.value));
  const voiceSelectOptions = knownVoiceValues.has(draft.audio.ttsVoice)
    ? TTS_VOICE_OPTIONS
    : [
        ...TTS_VOICE_OPTIONS,
        { value: draft.audio.ttsVoice, label: draft.audio.ttsVoice, meta: "Custom" },
      ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card settings-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="OpenVideo Settings"
        data-testid="settings-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="settings-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Settings size={15} color="var(--accent)" />
            <span style={{ fontSize: 15, fontWeight: 600 }}>Settings</span>
            <span className="settings-path-chip" title={settingsPath}>
              {settingsPath.replace(/^\/Users\/[^/]+/, "~")}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${jsonMode ? "btn-primary" : ""}`}
              onClick={handleToggleJsonMode}
              title="Toggle raw settings.json editor"
              data-testid="settings-json-toggle"
            >
              <Code2 size={12} />
              {jsonMode ? "UI View" : "Edit JSON"}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onClose}
              aria-label="Close settings"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        {jsonMode ? (
          <div className="settings-json-body">
            <div className="settings-json-toolbar">
              <div className="settings-seg">
                <button
                  type="button"
                  className={jsonScope === "user" ? "active" : ""}
                  onClick={() => handleSwitchJsonScope("user")}
                >
                  User (~/.cutgraph/settings.json)
                </button>
                {projectDir && (
                  <button
                    type="button"
                    className={jsonScope === "project" ? "active" : ""}
                    onClick={() => handleSwitchJsonScope("project")}
                  >
                    Project ({projectName || "Current"})
                  </button>
                )}
              </div>
              <span style={{ fontSize: 11, color: "var(--text-3)" }}>
                {jsonScope === "project" ? projectSettingsPath || "project/settings.json" : settingsPath}
              </span>
            </div>
            <textarea
              className="settings-json-editor"
              value={jsonText}
              onChange={(e) => {
                setJsonText(e.target.value);
                setJsonErr("");
              }}
              spellCheck={false}
              data-testid="settings-json-textarea"
            />
            {jsonErr && <div className="settings-error-banner">JSON Error: {jsonErr}</div>}
          </div>
        ) : (
          <div className="settings-modal-body">
            {/* Left Tabs */}
            <nav className="settings-sidebar" aria-label="Settings sections">
              {TABS.map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`settings-tab-btn ${active ? "active" : ""}`}
                    onClick={() => setActiveTab(t.id)}
                    data-testid={`settings-tab-${t.id}`}
                  >
                    <Icon size={14} />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </nav>

            {/* Right Panel */}
            <div className="settings-content">
              {activeTab === "ai" && (
                <div>
                  <div className="settings-section-title">AI Provider &amp; Models</div>
                  <div className="settings-section-desc">
                    Connect any OpenAI-compatible API, local CLI bridge, or Ollama instance.
                  </div>

                  <div style={{ display: "flex", gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          ai: {
                            ...d.ai,
                            baseUrl: "http://127.0.0.1:8787/v1",
                            apiKey: "",
                            model: "sonnet",
                            visionModel: "haiku",
                          },
                        }))
                      }
                    >
                      CLI Bridge (localhost:8787)
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          ai: {
                            ...d.ai,
                            baseUrl: "http://127.0.0.1:11434/v1",
                            apiKey: "",
                            model: "qwen2.5:14b",
                          },
                        }))
                      }
                    >
                      Ollama Local
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          ai: {
                            ...d.ai,
                            baseUrl: "https://api.openai.com/v1",
                            model: "gpt-4o",
                            visionModel: "gpt-4o-mini",
                          },
                        }))
                      }
                    >
                      OpenAI
                    </button>
                  </div>

                  <div className="field-row">
                    <label className="field-label">Base URL (OpenAI-compatible /v1)</label>
                    <input
                      style={{ width: "100%" }}
                      value={draft.ai.baseUrl}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, ai: { ...d.ai, baseUrl: e.target.value } }))
                      }
                    />
                  </div>

                  <div className="field-row">
                    <label className="field-label">
                      API Key (leave empty for local CLI bridge / Ollama)
                    </label>
                    <input
                      type="password"
                      style={{ width: "100%" }}
                      placeholder="sk-... (optional for local bridge)"
                      value={draft.ai.apiKey}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, ai: { ...d.ai, apiKey: e.target.value } }))
                      }
                    />
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div className="field-row">
                      <label className="field-label">Director Model</label>
                      {models.length > 0 ? (
                        <StudioSelect
                          ariaLabel="Director Model"
                          value={draft.ai.model}
                          options={models.map((m) => ({ value: m, label: m }))}
                          onChange={(val) =>
                            setDraft((d) => ({ ...d, ai: { ...d.ai, model: val } }))
                          }
                          minMenuWidth={200}
                        />
                      ) : (
                        <input
                          style={{ width: "100%" }}
                          value={draft.ai.model}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, ai: { ...d.ai, model: e.target.value } }))
                          }
                        />
                      )}
                    </div>

                    <div className="field-row">
                      <label className="field-label">Vision Model</label>
                      <input
                        style={{ width: "100%" }}
                        placeholder="Same as Director (or e.g. haiku)"
                        value={draft.ai.visionModel}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, ai: { ...d.ai, visionModel: e.target.value } }))
                        }
                      />
                    </div>
                  </div>

                  <div className="settings-inline-action">
                    <button type="button" className="btn btn-sm" onClick={() => void handleFetchModels()}>
                      <RefreshCw size={12} /> Test &amp; Fetch Models
                    </button>
                    <span style={{ fontSize: 11.5, color: "var(--text-2)" }}>{aiStatus}</span>
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Vision Inspection Detail</div>
                      <div className="settings-row-hint">
                        Controls image resolution sent for visual dailies captioning &amp; Visual Critic review.
                      </div>
                    </div>
                    <div className="settings-seg">
                      <button
                        type="button"
                        className={draft.ai.visionDetail === "low" ? "active" : ""}
                        onClick={() =>
                          setDraft((d) => ({ ...d, ai: { ...d.ai, visionDetail: "low" } }))
                        }
                      >
                        Fast (Low)
                      </button>
                      <button
                        type="button"
                        className={draft.ai.visionDetail === "high" ? "active" : ""}
                        onClick={() =>
                          setDraft((d) => ({ ...d, ai: { ...d.ai, visionDetail: "high" } }))
                        }
                      >
                        Detailed (High)
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "director" && (
                <div>
                  <div className="settings-section-title">Director Autonomy &amp; Permissions</div>
                  <div className="settings-section-desc">
                    Control how proactively the AI Director edits, reviews frames, and sources external media.
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default Editing Mode</div>
                      <div className="settings-row-hint">
                        Plan confirms creative direction first; Turbo builds immediately.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["copilot", "Plan"],
                          ["autopilot", "Turbo"],
                        ] as Array<[AutonomyMode, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.director.defaultMode === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              director: { ...d.director, defaultMode: val },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default Craft Format</div>
                      <div className="settings-row-hint">
                        Preferred editing style when starting a new session.
                      </div>
                    </div>
                    <div style={{ width: 210 }}>
                      <StudioSelect
                        ariaLabel="Default Craft Format"
                        value={draft.director.defaultSkill}
                        options={(
                          [
                            "custom",
                            "travel_montage",
                            "editorial_explainer",
                            "product_launch",
                            "talking_head",
                            "screen_demo",
                          ] as SkillId[]
                        ).map((id) => ({
                          value: id,
                          label: BUILTIN_SKILLS[id].name,
                        }))}
                        onChange={(val) =>
                          setDraft((d) => ({
                            ...d,
                            director: { ...d.director, defaultSkill: val as SkillId },
                          }))
                        }
                        minMenuWidth={210}
                      />
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Edit Approval Policy</div>
                      <div className="settings-row-hint">
                        Stage AI timeline changes as Before/After diffs, or apply immediately (still undoable with ⌘Z).
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["review_diffs", "Review Diffs"],
                          ["auto_apply", "Auto-Apply"],
                        ] as Array<[EditApprovalPolicy, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.director.editApproval === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              director: { ...d.director, editApproval: val },
                            }))
                          }
                          data-testid={`approval-${val}`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Online Media Sourcing</div>
                      <div className="settings-row-hint">
                        Controls whether Resource Scout can fetch royalty-free stock B-roll, SFX, and music.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["auto", "Auto-Fetch"],
                          ["ask", "Ask First"],
                          ["local_only", "Local Only"],
                        ] as Array<[OnlineSourcingPolicy, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.director.onlineSourcing === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              director: { ...d.director, onlineSourcing: val },
                            }))
                          }
                          data-testid={`sourcing-${val}`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Auto Visual Review</div>
                      <div className="settings-row-hint">
                        Inspect rendered frames after AI edits and optionally run refinement passes.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["auto_fix", "Auto-Fix"],
                          ["report_only", "Report Only"],
                          ["off", "Off"],
                        ] as Array<[AutoReviewMode, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.director.autoReview === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              director: { ...d.director, autoReview: val },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  {draft.director.autoReview === "auto_fix" && (
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <div className="settings-row-label">
                          Auto-Refine Quality Threshold ({draft.director.autoReviewThreshold}/100)
                        </div>
                        <div className="settings-row-hint">
                          Trigger automatic polish passes when Visual Critic scores below this target.
                        </div>
                      </div>
                      <input
                        type="range"
                        min={55}
                        max={92}
                        step={1}
                        value={draft.director.autoReviewThreshold}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            director: {
                              ...d.director,
                              autoReviewThreshold: Number(e.target.value),
                            },
                          }))
                        }
                        style={{ width: 150, accentColor: "var(--accent)" }}
                      />
                    </div>
                  )}

                  <div className="settings-divider" />

                  <div className="settings-section-title" style={{ marginBottom: 4 }}>
                    Director Instructions (Style Rules)
                  </div>
                  <div className="settings-section-desc">
                    Persistent creative rules injected into every edit—like <code>CLAUDE.md</code> for your video style.
                  </div>

                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                    {STYLE_RULE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="btn btn-sm"
                        style={{ fontSize: 11 }}
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            director: {
                              ...d.director,
                              globalStyleRules: d.director.globalStyleRules.trim()
                                ? `${d.director.globalStyleRules.trim()}\n${preset.rule}`
                                : preset.rule,
                            },
                          }))
                        }
                      >
                        + {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="field-row">
                    <label className="field-label">Global Style Rules (all projects)</label>
                    <textarea
                      rows={3}
                      style={{ width: "100%", resize: "vertical" }}
                      placeholder="e.g. Calm 4s cuts, minimal serif titles, avoid flash stingers, keep music subtle..."
                      value={draft.director.globalStyleRules}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          director: { ...d.director, globalStyleRules: e.target.value },
                        }))
                      }
                      data-testid="settings-global-rules"
                    />
                  </div>

                  {projectDir && (
                    <div className="field-row">
                      <label className="field-label">
                        Project Style Rules ({projectName || "Current project"} only)
                      </label>
                      <textarea
                        rows={2}
                        style={{ width: "100%", resize: "vertical" }}
                        placeholder="e.g. Brand accent #22c55e, always credit @studio, bilingual English + Chinese captions..."
                        value={projDraft.projectStyleRules ?? ""}
                        onChange={(e) =>
                          setProjDraft((p) => ({
                            ...p,
                            projectStyleRules: e.target.value,
                          }))
                        }
                        data-testid="settings-project-rules"
                      />
                    </div>
                  )}
                </div>
              )}

              {activeTab === "audio" && (
                <div>
                  <div className="settings-section-title">Voiceover, Captions &amp; Audio Mix</div>
                  <div className="settings-section-desc">
                    Configure default narration voice, animated caption look, and dialogue ducking.
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default Voiceover Voice</div>
                      <div className="settings-row-hint">
                        Used by <code>/voiceover</code>, Script TTS, and AI-narrated edits (OpenAI TTS or local macOS voice).
                      </div>
                    </div>
                    <div style={{ width: 225 }}>
                      <StudioSelect
                        ariaLabel="Default Voiceover Voice"
                        value={draft.audio.ttsVoice}
                        options={voiceSelectOptions}
                        onChange={(val) =>
                          setDraft((d) => ({ ...d, audio: { ...d.audio, ttsVoice: val } }))
                        }
                        minMenuWidth={240}
                      />
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">
                        Narration Speed ({draft.audio.ttsSpeed.toFixed(2)}×)
                      </div>
                      <div className="settings-row-hint">
                        Adjust pacing for synthesized voiceovers (0.85× deliberate → 1.25× snappy).
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0.85}
                      max={1.25}
                      step={0.05}
                      value={draft.audio.ttsSpeed}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          audio: { ...d.audio, ttsSpeed: Number(e.target.value) },
                        }))
                      }
                      style={{ width: 150, accentColor: "var(--accent)" }}
                    />
                  </div>

                  <div className="settings-inline-action" style={{ marginBottom: 12 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={previewingVoice}
                      onClick={() => void handlePreviewVoice()}
                      data-testid="settings-preview-voice-btn"
                    >
                      {previewingVoice ? (
                        <Loader2 size={12} className="spin-live" />
                      ) : (
                        <Play size={12} />
                      )}
                      Preview Voice
                    </button>
                    {voicePreviewStatus && (
                      <span style={{ fontSize: 11.5, color: "var(--text-2)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <Volume2 size={12} /> {voicePreviewStatus}
                      </span>
                    )}
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default Caption Style</div>
                      <div className="settings-row-hint">
                        Applied when running <code>/captions</code> without an explicit style argument.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["clean", "Clean"],
                          ["pop", "Pop"],
                          ["cinema", "Cinema"],
                          ["bilingual", "Bilingual"],
                        ] as Array<[CaptionStyle, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.audio.defaultCaptionStyle === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              audio: { ...d.audio, defaultCaptionStyle: val },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Auto-Remove Filler Words After Transcribing</div>
                      <div className="settings-row-hint">
                        Automatically trim detected fillers (<em>um, uh, 嗯, 呃</em>) once speech alignment finishes.
                      </div>
                    </div>
                    <StudioSwitch
                      ariaLabel="Auto-remove filler words after transcribing"
                      checked={draft.audio.autoRemoveFillers}
                      onChange={() =>
                        setDraft((d) => ({
                          ...d,
                          audio: { ...d.audio, autoRemoveFillers: !d.audio.autoRemoveFillers },
                        }))
                      }
                    />
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Music Auto-Ducking Strength</div>
                      <div className="settings-row-hint">
                        How strongly soundtrack volume lowers underneath spoken dialogue and voiceovers.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["subtle", "Subtle"],
                          ["balanced", "Balanced"],
                          ["broadcast", "Broadcast"],
                        ] as Array<[AudioDuckingStrength, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.audio.duckingStrength === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              audio: { ...d.audio, duckingStrength: val },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "studio" && (
                <div>
                  <div className="settings-section-title">New Project &amp; Export Defaults</div>
                  <div className="settings-section-desc">
                    Set canvas format, export quality, and timeline editing ergonomics.
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default New Project Format</div>
                      <div className="settings-row-hint">
                        Resolution &amp; aspect ratio for newly created blank or indexed projects.
                      </div>
                    </div>
                    <div style={{ width: 245 }}>
                      <StudioSelect
                        ariaLabel="Default New Project Format"
                        value={draft.studio.defaultCanvasPreset}
                        options={(Object.keys(CANVAS_PRESETS) as CanvasPresetId[]).map((k) => ({
                          value: k,
                          label: CANVAS_PRESETS[k].label,
                        }))}
                        onChange={(val) =>
                          setDraft((d) => ({
                            ...d,
                            studio: { ...d.studio, defaultCanvasPreset: val as CanvasPresetId },
                          }))
                        }
                        minMenuWidth={260}
                      />
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default Frame Rate</div>
                      <div className="settings-row-hint">
                        24 fps cinema, 30 fps standard web, or 60 fps smooth motion.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {([24, 30, 60] as Array<24 | 30 | 60>).map((fps) => (
                        <button
                          key={fps}
                          type="button"
                          className={draft.studio.defaultFps === fps ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({ ...d, studio: { ...d.studio, defaultFps: fps } }))
                          }
                        >
                          {fps} fps
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default MP4 Export Quality</div>
                      <div className="settings-row-hint">
                        Pre-selected quality preset in the Export modal.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          [17, "Master (17)"],
                          [19, "Balanced (19)"],
                          [23, "Compact (23)"],
                        ] as Array<[17 | 19 | 23, string]>
                      ).map(([crf, lbl]) => (
                        <button
                          key={crf}
                          type="button"
                          className={draft.studio.defaultExportCrf === crf ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              studio: { ...d.studio, defaultExportCrf: crf },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="field-row" style={{ marginTop: 8 }}>
                    <label className="field-label">
                      Default Export Folder (optional — leave empty to save inside each project&apos;s exports/ folder)
                    </label>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        style={{ flex: 1 }}
                        placeholder="e.g. ~/Movies/OpenVideo"
                        value={draft.studio.defaultExportDir}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            studio: { ...d.studio, defaultExportDir: e.target.value },
                          }))
                        }
                      />
                      {isDesktopApp() && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void handlePickExportDir()}
                        >
                          <FolderOpen size={12} /> Browse
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Magnetic Snap by Default</div>
                      <div className="settings-row-hint">
                        Snap dragged clips &amp; overlays to music beats, cuts, and playhead (toggle anytime with <code>N</code>).
                      </div>
                    </div>
                    <StudioSwitch
                      ariaLabel="Magnetic snap by default"
                      checked={draft.studio.snapByDefault}
                      onChange={() =>
                        setDraft((d) => ({
                          ...d,
                          studio: { ...d.studio, snapByDefault: !d.studio.snapByDefault },
                        }))
                      }
                    />
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">
                        Default Photo Clip Duration ({draft.studio.defaultPhotoDurationSec.toFixed(1)}s)
                      </div>
                      <div className="settings-row-hint">
                        Duration used when adding still images from the Media Bin onto the timeline.
                      </div>
                    </div>
                    <input
                      type="range"
                      min={1.5}
                      max={8.0}
                      step={0.5}
                      value={draft.studio.defaultPhotoDurationSec}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          studio: { ...d.studio, defaultPhotoDurationSec: Number(e.target.value) },
                        }))
                      }
                      style={{ width: 150, accentColor: "var(--accent)" }}
                    />
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Default Clip Transition</div>
                      <div className="settings-row-hint">
                        Transition applied when inserting new clips onto Track V1.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["cut", "Hard Cut"],
                          ["crossfade", "Crossfade"],
                          ["dip_black", "Dip Black"],
                        ] as Array<[DefaultTransitionKind, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.studio.defaultTransition === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              studio: { ...d.studio, defaultTransition: val },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "integrations" && (
                <div>
                  <div className="settings-section-title">Stock Media Keys</div>
                  <div className="settings-section-desc">
                    Optional free API keys for watermark-free 4K footage &amp; photography via Resource Scout.
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div className="field-row">
                      <label className="field-label">Pexels API Key</label>
                      <input
                        type="password"
                        style={{ width: "100%" }}
                        placeholder="Optional (pexels.com/api)"
                        value={draft.integrations.pexelsApiKey}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            integrations: { ...d.integrations, pexelsApiKey: e.target.value },
                          }))
                        }
                      />
                    </div>
                    <div className="field-row">
                      <label className="field-label">Pixabay API Key</label>
                      <input
                        type="password"
                        style={{ width: "100%" }}
                        placeholder="Optional (pixabay.com/api)"
                        value={draft.integrations.pixabayApiKey}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            integrations: { ...d.integrations, pixabayApiKey: e.target.value },
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-section-title">Connectors &amp; MCP Servers</div>
                  <div className="settings-section-desc">
                    Connect Google Drive, Gmail, or custom MCP servers to bring external scripts and briefs into your edits.
                  </div>

                  <div className="settings-connector-grid">
                    <button
                      type="button"
                      className="settings-connector-card"
                      onClick={() => {
                        onClose();
                        onOpenConnectors("gdrive");
                      }}
                    >
                      <HardDrive size={15} color="var(--accent)" />
                      <div style={{ textAlign: "left", flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>Google Drive</div>
                        <div style={{ fontSize: 11, color: "var(--text-3)" }}>
                          {gdriveConn?.status === "connected" ? "Connected" : "Set up"}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="settings-connector-card"
                      onClick={() => {
                        onClose();
                        onOpenConnectors("gmail");
                      }}
                    >
                      <Mail size={15} color="var(--accent)" />
                      <div style={{ textAlign: "left", flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>Gmail</div>
                        <div style={{ fontSize: 11, color: "var(--text-3)" }}>
                          {gmailConn?.status === "connected" ? "Connected" : "Set up"}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="settings-connector-card"
                      onClick={() => {
                        onClose();
                        onOpenConnectors("mcp");
                      }}
                    >
                      <Plug size={15} color="var(--accent)" />
                      <div style={{ textAlign: "left", flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>MCP Servers</div>
                        <div style={{ fontSize: 11, color: "var(--text-3)" }}>
                          {activeMcpCount > 0 ? `${activeMcpCount} active` : "Manage"}
                        </div>
                      </div>
                    </button>
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-section-title">Render Cache &amp; Storage</div>
                  <div className="settings-section-desc">
                    Intermediate rendered video segments are cached to speed up exports. Clearing cache never deletes your projects or source media.
                  </div>

                  <div className="settings-cache-box">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {cacheStats
                          ? `${formatBytes(cacheStats.totalBytes)} across ${cacheStats.fileCount} cached file${cacheStats.fileCount === 1 ? "" : "s"}`
                          : "Measuring render cache..."}
                      </div>
                      {cacheNotice && (
                        <div style={{ fontSize: 11, color: "var(--green)", marginTop: 3 }}>
                          {cacheNotice}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={clearingCache || !cacheStats || cacheStats.fileCount === 0}
                      onClick={() => void handleClearCache()}
                      data-testid="settings-clear-cache-btn"
                    >
                      <Trash2 size={12} />
                      {clearingCache ? "Clearing..." : "Clear Render Cache"}
                    </button>
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-section-title">Software Updates</div>
                  <div className="settings-section-desc">
                    Automatically check for new OpenVideo releases and stage updates in the background for one-click restart.
                  </div>

                  {updateState && (
                    <div className="settings-update-box" data-testid="settings-update-box">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                            OpenVideo v{updateState.currentVersion}
                          </span>
                          {updateState.phase === "ready_to_restart" && updateState.update && (
                            <span className="settings-update-badge ready">
                              v{updateState.update.version} ready to install
                            </span>
                          )}
                          {updateState.phase === "downloading" && updateState.update && (
                            <span className="settings-update-badge downloading">
                              Downloading v{updateState.update.version}
                              {updateState.downloadProgress !== null
                                ? ` · ${updateState.downloadProgress}%`
                                : "..."}
                            </span>
                          )}
                          {updateState.phase === "available" && updateState.update && (
                            <span className="settings-update-badge available">
                              v{updateState.update.version} available
                            </span>
                          )}
                          {updateState.phase === "up_to_date" && (
                            <span className="settings-update-badge uptodate">Up to date</span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 4 }}>
                          {updateState.phase === "checking"
                            ? "Checking GitHub Releases..."
                            : updateState.phase === "installing"
                            ? "Saving project, installing update, and restarting OpenVideo..."
                            : updateState.phase === "ready_to_restart" && updateState.update
                            ? `v${updateState.update.version} is downloaded and verified. Restart to apply.`
                            : updateState.phase === "downloading"
                            ? updateState.totalBytes
                              ? `${formatBytes(updateState.downloadedBytes)} / ${formatBytes(updateState.totalBytes)}`
                              : "Downloading update package in the background..."
                            : updateState.phase === "available" && updateState.update
                            ? updateState.update.canRestartToUpdate
                              ? `OpenVideo v${updateState.update.version} is available to download and install.`
                              : `OpenVideo v${updateState.update.version} is available on GitHub Releases.`
                            : updateState.error
                            ? updateState.error
                            : updateState.lastCheckedAt
                            ? `Last checked ${new Date(updateState.lastCheckedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                            : "Checks GitHub Releases for newer builds."}
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                        {updateState.phase === "ready_to_restart" && onRestartToUpdate ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-green"
                            onClick={() => void onRestartToUpdate()}
                            data-testid="settings-restart-update-btn"
                          >
                            <ArrowUpCircle size={12} />
                            Restart to Update
                          </button>
                        ) : updateState.phase === "available" && updateState.update ? (
                          updateState.update.canRestartToUpdate && onDownloadUpdate ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => void onDownloadUpdate()}
                              data-testid="settings-download-update-btn"
                            >
                              <Download size={12} />
                              Download v{updateState.update.version}
                            </button>
                          ) : onOpenReleasePage ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => void onOpenReleasePage()}
                              data-testid="settings-open-release-btn"
                            >
                              <ExternalLink size={12} />
                              Get v{updateState.update.version}
                            </button>
                          ) : null
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={
                              !onCheckForUpdates ||
                              updateState.phase === "checking" ||
                              updateState.phase === "downloading" ||
                              updateState.phase === "installing"
                            }
                            onClick={() => void onCheckForUpdates?.()}
                            data-testid="settings-check-updates-btn"
                          >
                            {updateState.phase === "checking" ||
                            updateState.phase === "downloading" ||
                            updateState.phase === "installing" ? (
                              <Loader2 size={12} className="spin" />
                            ) : (
                              <RefreshCw size={12} />
                            )}
                            {updateState.phase === "checking"
                              ? "Checking..."
                              : updateState.phase === "downloading"
                              ? "Downloading..."
                              : updateState.phase === "installing"
                              ? "Restarting..."
                              : "Check for Updates"}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="settings-row" style={{ marginTop: 10 }}>
                    <div className="settings-row-info">
                      <div className="settings-row-label">Check for updates automatically</div>
                      <div className="settings-row-hint">
                        Silently check on startup and every few hours in the background.
                      </div>
                    </div>
                    <StudioSwitch
                      checked={draft.updates.autoCheck}
                      onChange={() =>
                        setDraft((d) => ({
                          ...d,
                          updates: { ...d.updates, autoCheck: !d.updates.autoCheck },
                        }))
                      }
                      ariaLabel="Check for updates automatically"
                    />
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Download updates in background</div>
                      <div className="settings-row-hint">
                        Pre-download signed desktop updates so &ldquo;Restart to Update&rdquo; is ready instantly.
                      </div>
                    </div>
                    <StudioSwitch
                      checked={draft.updates.autoDownload}
                      onChange={() =>
                        setDraft((d) => ({
                          ...d,
                          updates: { ...d.updates, autoDownload: !d.updates.autoDownload },
                        }))
                      }
                      ariaLabel="Download updates in background"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="settings-modal-footer">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const reset = sanitizeAppSettings(DEFAULT_APP_SETTINGS);
              setDraft(reset);
              if (jsonMode && jsonScope === "user") {
                setJsonText(JSON.stringify(reset, null, 2));
              }
            }}
            title="Reset all user settings to OpenVideo defaults"
          >
            <RotateCcw size={12} /> Reset Defaults
          </button>

          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void handleSaveClick()}
              data-testid="settings-save-btn"
            >
              <Check size={13} />
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
