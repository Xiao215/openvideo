import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpCircle,
  Check,
  ChevronDown,
  Code2,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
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
  DEFAULT_TTS_PROVIDERS,
  STYLE_RULE_PRESETS,
  TTS_PROVIDER_CATALOG,
  filterChatModels,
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
  type TtsProviderId,
  type TtsVoiceOption,
  type UpdateChannel,
} from "@video-editor/shared";
import {
  clearRenderCacheApi,
  getRenderCacheStats,
  isDesktopApp,
  pickFolderDialog,
  previewVoiceoverTts,
  probeVoiceoverProvider,
  type RenderCacheStats,
} from "../api/studioApi";
import { StudioSelect } from "./StudioSelect";
import { StudioSwitch } from "./StudioSwitch";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";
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
  onCheckForUpdates?: (channel?: UpdateChannel) => Promise<void> | void;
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

interface ModelComboboxProps {
  value: string;
  models: string[];
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  allowSameAsDirector?: boolean;
  directorModel?: string;
}

function ModelCombobox({
  value,
  models,
  onChange,
  placeholder,
  ariaLabel,
  allowSameAsDirector = false,
  directorModel,
}: ModelComboboxProps) {
  const [open, setOpen] = useState(false);
  const [filterActive, setFilterActive] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
    up: boolean;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const computePos = useCallback(() => {
    const el = rootRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 5;
    const margin = 8;
    const spaceBelow = Math.max(80, vh - rect.bottom - gap - margin);
    const spaceAbove = Math.max(80, rect.top - gap - margin);
    const up = spaceBelow < 160 && spaceAbove > spaceBelow;
    const width = Math.min(vw - margin * 2, Math.round(rect.width));
    const left = Math.max(margin, Math.min(vw - width - margin, rect.left));
    const maxHeight = Math.min(220, up ? spaceAbove : spaceBelow);
    return up
      ? { bottom: vh - rect.top + gap, left, width, maxHeight, up }
      : { top: rect.bottom + gap, left, width, maxHeight, up };
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    setMenuPos(computePos());
  }, [open, computePos]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
      setFilterActive(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setFilterActive(false);
      }
    };
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      setOpen(false);
      setFilterActive(false);
    };
    const onResize = () => setMenuPos(computePos());

    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, computePos]);

  const query = filterActive ? value.trim().toLowerCase() : "";
  const filteredModels = useMemo(() => {
    if (!query) return models;
    return models.filter((m) => m.toLowerCase().includes(query));
  }, [models, query]);

  const hasDropdown = models.length > 0 || allowSameAsDirector;
  const trimmed = value.trim();
  const hasExactMatch = models.some((m) => m === trimmed);

  return (
    <div ref={rootRef} className="settings-model-combobox">
      <div className={`settings-model-input-wrap ${open ? "open" : ""}`}>
        <input
          ref={inputRef}
          className="settings-model-input"
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={value}
          onFocus={() => {
            if (hasDropdown) {
              setOpen(true);
              setFilterActive(false);
            }
          }}
          onChange={(e) => {
            onChange(e.target.value);
            if (hasDropdown) {
              setOpen(true);
              setFilterActive(true);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && open) {
              if (filteredModels.length === 1 && filterActive) {
                onChange(filteredModels[0]!);
              }
              setOpen(false);
              setFilterActive(false);
            } else if (e.key === "ArrowDown" && hasDropdown && !open) {
              e.preventDefault();
              setOpen(true);
              setFilterActive(false);
            }
          }}
        />
        {hasDropdown && (
          <button
            type="button"
            className="settings-model-chevron"
            aria-label={`Show ${ariaLabel} options`}
            tabIndex={-1}
            onClick={() => {
              setOpen((prev) => {
                const next = !prev;
                if (next) {
                  setFilterActive(false);
                  inputRef.current?.focus();
                }
                return next;
              });
            }}
          >
            <ChevronDown
              size={13}
              style={{
                transform: open ? "rotate(180deg)" : "none",
                transition: "transform 130ms ease",
              }}
            />
          </button>
        )}
      </div>

      {open && hasDropdown && menuPos && (() => {
        const listEl = (
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            data-studio-select-portal="true"
            className={`studio-select-menu portal settings-model-menu ${menuPos.up ? "up" : ""}`}
            style={{
              top: menuPos.top,
              bottom: menuPos.bottom,
              left: menuPos.left,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
            }}
            onClick={(e) => e.stopPropagation()}
          >
          {allowSameAsDirector && (
            <>
              <button
                type="button"
                role="option"
                aria-selected={!trimmed}
                className={`studio-select-item ${!trimmed ? "selected" : ""}`}
                onClick={() => {
                  onChange("");
                  setOpen(false);
                  setFilterActive(false);
                }}
              >
                <span className="studio-select-check">
                  {!trimmed ? <Check size={12} color="var(--accent)" /> : null}
                </span>
                <span style={{ flex: 1, textAlign: "left" }}>Same as Director</span>
                <span style={{ fontSize: 10.5, color: "var(--text-3)" }}>
                  {directorModel?.trim() || "Auto"}
                </span>
              </button>
              {filteredModels.length > 0 && <div className="studio-select-divider" />}
            </>
          )}

          {filteredModels.map((modelId) => {
            const isSelected = modelId === trimmed;
            return (
              <button
                key={modelId}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`studio-select-item ${isSelected ? "selected" : ""}`}
                onClick={() => {
                  onChange(modelId);
                  setOpen(false);
                  setFilterActive(false);
                }}
              >
                <span className="studio-select-check">
                  {isSelected ? <Check size={12} color="var(--accent)" /> : null}
                </span>
                <span className="settings-model-option-label">{modelId}</span>
              </button>
            );
          })}

          {filteredModels.length === 0 && models.length > 0 && (
            <div className="settings-model-empty">
              No matching model in /models — press Enter to use &ldquo;{trimmed}&rdquo;
            </div>
          )}

          {trimmed && !hasExactMatch && filteredModels.length > 0 && (
            <>
              <div className="studio-select-divider" />
              <button
                type="button"
                className="studio-select-item footer"
                onClick={() => {
                  onChange(trimmed);
                  setOpen(false);
                  setFilterActive(false);
                }}
              >
                Use custom: {trimmed}
              </button>
            </>
          )}
          </div>
        );
        return typeof document !== "undefined" ? createPortal(listEl, document.body) : listEl;
      })()}
    </div>
  );
}

interface VoiceComboboxProps {
  value: string;
  voices: TtsVoiceOption[];
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
}

function VoiceCombobox({
  value,
  voices,
  onChange,
  placeholder,
  ariaLabel,
}: VoiceComboboxProps) {
  const [open, setOpen] = useState(false);
  const [filterActive, setFilterActive] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
    up: boolean;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const computePos = useCallback(() => {
    const el = rootRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 5;
    const margin = 8;
    const spaceBelow = Math.max(80, vh - rect.bottom - gap - margin);
    const spaceAbove = Math.max(80, rect.top - gap - margin);
    const up = spaceBelow < 160 && spaceAbove > spaceBelow;
    const width = Math.min(vw - margin * 2, Math.max(240, Math.round(rect.width)));
    const left = Math.max(margin, Math.min(vw - width - margin, rect.left));
    const maxHeight = Math.min(240, up ? spaceAbove : spaceBelow);
    return up
      ? { bottom: vh - rect.top + gap, left, width, maxHeight, up }
      : { top: rect.bottom + gap, left, width, maxHeight, up };
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    const update = () => setMenuPos(computePos());
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, computePos]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
      setFilterActive(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setFilterActive(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const trimmed = value.trim();
  const q = filterActive ? trimmed.toLowerCase() : "";
  const filtered = useMemo(() => {
    if (!q) return voices;
    return voices.filter(
      (v) =>
        v.value.toLowerCase().includes(q) ||
        v.label.toLowerCase().includes(q) ||
        (v.meta || "").toLowerCase().includes(q)
    );
  }, [voices, q]);

  const hasExactMatch = voices.some((v) => v.value === trimmed);
  const hasDropdown = voices.length > 0;

  return (
    <div ref={rootRef} className={`settings-model-combo ${open ? "open" : ""}`}>
      <div className="settings-model-input-wrap">
        <input
          ref={inputRef}
          type="text"
          className="settings-model-input"
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={value}
          onFocus={() => {
            if (hasDropdown) {
              setOpen(true);
              setFilterActive(false);
            }
          }}
          onChange={(e) => {
            onChange(e.target.value);
            if (hasDropdown) {
              setOpen(true);
              setFilterActive(true);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && open) {
              if (filtered.length === 1 && filterActive) {
                onChange(filtered[0]!.value);
              }
              setOpen(false);
              setFilterActive(false);
            } else if (e.key === "ArrowDown" && hasDropdown && !open) {
              e.preventDefault();
              setOpen(true);
              setFilterActive(false);
            }
          }}
        />
        {hasDropdown && (
          <button
            type="button"
            className="settings-model-chevron"
            aria-label={`Show ${ariaLabel} options`}
            tabIndex={-1}
            onClick={() => {
              setOpen((prev) => {
                const next = !prev;
                if (next) {
                  setFilterActive(false);
                  inputRef.current?.focus();
                }
                return next;
              });
            }}
          >
            <ChevronDown
              size={13}
              style={{
                transform: open ? "rotate(180deg)" : "none",
                transition: "transform 130ms ease",
              }}
            />
          </button>
        )}
      </div>

      {open && hasDropdown && menuPos && (() => {
        const listEl = (
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            data-studio-select-portal="true"
            className={`studio-select-menu portal settings-model-menu ${menuPos.up ? "up" : ""}`}
            style={{
              top: menuPos.top,
              bottom: menuPos.bottom,
              left: menuPos.left,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {filtered.map((v) => {
              const isSelected = v.value === trimmed;
              return (
                <button
                  key={v.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`studio-select-item ${isSelected ? "selected" : ""}`}
                  onClick={() => {
                    onChange(v.value);
                    setOpen(false);
                    setFilterActive(false);
                  }}
                >
                  <span className="studio-select-check">
                    {isSelected ? <Check size={12} color="var(--accent)" /> : null}
                  </span>
                  <span className="settings-model-option-label" style={{ flex: 1, textAlign: "left" }}>
                    {v.label}
                  </span>
                  {v.meta && (
                    <span style={{ fontSize: 10.5, color: "var(--text-3)", marginLeft: 8 }}>
                      {v.meta}
                    </span>
                  )}
                </button>
              );
            })}

            {filtered.length === 0 && voices.length > 0 && (
              <div className="settings-model-empty">
                No matching voice — press Enter to use ID &ldquo;{trimmed}&rdquo;
              </div>
            )}

            {trimmed && !hasExactMatch && filtered.length > 0 && (
              <>
                <div className="studio-select-divider" />
                <button
                  type="button"
                  className="studio-select-item footer"
                  onClick={() => {
                    onChange(trimmed);
                    setOpen(false);
                    setFilterActive(false);
                  }}
                >
                  Use custom voice ID: {trimmed}
                </button>
              </>
            )}
          </div>
        );
        return typeof document !== "undefined" ? createPortal(listEl, document.body) : listEl;
      })()}
    </div>
  );
}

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
  const [tabDir, setTabDir] = useState<"fade" | "up" | "down">("fade");
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(true, dialogRef);
  const [draft, setDraft] = useState<AppSettings>(() => sanitizeAppSettings(settings));
  const [projDraft, setProjDraft] = useState<ProjectSettingsOverride>(() =>
    sanitizeProjectSettingsOverride(projectOverride)
  );
  const [jsonMode, setJsonMode] = useState(false);
  const [hasToggledJson, setHasToggledJson] = useState(false);
  const [jsonScope, setJsonScope] = useState<"user" | "project">("user");
  const [jsonText, setJsonText] = useState("");
  const [jsonErr, setJsonErr] = useState("");
  const [saveErr, setSaveErr] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<
    | { kind: "close" }
    | { kind: "connector"; tab: "gdrive" | "gmail" | "mcp" }
    | null
  >(null);

  const initialUserJson = useMemo(
    () => JSON.stringify(sanitizeAppSettings(settings)),
    [settings]
  );
  const initialProjJson = useMemo(
    () => JSON.stringify(sanitizeProjectSettingsOverride(projectOverride)),
    [projectOverride]
  );

  const isJsonTextDirty = useMemo(() => {
    if (!jsonMode) return false;
    try {
      const parsed = JSON.parse(jsonText);
      if (jsonScope === "project") {
        return JSON.stringify(sanitizeProjectSettingsOverride(parsed)) !== initialProjJson;
      }
      return JSON.stringify(sanitizeAppSettings(parsed)) !== initialUserJson;
    } catch {
      return true;
    }
  }, [jsonMode, jsonText, jsonScope, initialUserJson, initialProjJson]);

  const isDirty = useMemo(() => {
    if (JSON.stringify(draft) !== initialUserJson) return true;
    if (projectDir && JSON.stringify(projDraft) !== initialProjJson) return true;
    return isJsonTextDirty;
  }, [draft, projDraft, projectDir, initialUserJson, initialProjJson, isJsonTextDirty]);

  useEffect(() => {
    if (!isDirty && pendingLeaveAction) {
      setPendingLeaveAction(null);
    }
  }, [isDirty, pendingLeaveAction]);

  const executeLeaveAction = useCallback(
    (action: { kind: "close" } | { kind: "connector"; tab: "gdrive" | "gmail" | "mcp" }) => {
      setPendingLeaveAction(null);
      if (action.kind === "connector") {
        onClose();
        onOpenConnectors(action.tab);
      } else {
        onClose();
      }
    },
    [onClose, onOpenConnectors]
  );

  const requestLeave = useCallback(
    (action: { kind: "close" } | { kind: "connector"; tab: "gdrive" | "gmail" | "mcp" }) => {
      if (saving) return;
      if (!isDirty) {
        executeLeaveAction(action);
        return;
      }
      setPendingLeaveAction(action);
    },
    [saving, isDirty, executeLeaveAction]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.defaultPrevented) return;
      if (document.querySelector('[data-studio-select-portal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (pendingLeaveAction) {
        setPendingLeaveAction(null);
        return;
      }
      requestLeave({ kind: "close" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingLeaveAction, requestLeave]);

  useEffect(() => {
    if (!confirmReset) return;
    const id = window.setTimeout(() => setConfirmReset(false), 4000);
    return () => window.clearTimeout(id);
  }, [confirmReset]);

  // AI provider model discovery
  const [models, setModels] = useState<string[]>([]);
  const [aiFetchState, setAiFetchState] = useState<"idle" | "loading" | "connected" | "error">("idle");
  const [aiStatus, setAiStatus] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const hasAutoFetchedOnceRef = useRef(false);

  // Voice provider discovery & preview state
  const [ttsProbeState, setTtsProbeState] = useState<"idle" | "loading" | "connected" | "error">("idle");
  const [ttsProbeStatus, setTtsProbeStatus] = useState("");
  const [ttsModels, setTtsModels] = useState<string[]>([]);
  const [ttsVoices, setTtsVoices] = useState<TtsVoiceOption[]>([]);
  const [showTtsApiKey, setShowTtsApiKey] = useState(false);
  const ttsProbeSeqRef = useRef(0);
  const hasAutoProbedTtsRef = useRef(false);

  const [previewingVoice, setPreviewingVoice] = useState(false);
  const [voicePreviewStatus, setVoicePreviewStatus] = useState("");
  const [voicePreviewError, setVoicePreviewError] = useState(false);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Render cache state
  const [cacheStats, setCacheStats] = useState<RenderCacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState("");

  const handleSelectTab = (nextTab: SettingsTabId) => {
    if (nextTab === activeTab) return;
    setConfirmReset(false);
    const prevIdx = TABS.findIndex((t) => t.id === activeTab);
    const nextIdx = TABS.findIndex((t) => t.id === nextTab);
    setTabDir(nextIdx > prevIdx ? "down" : nextIdx < prevIdx ? "up" : "fade");
    setActiveTab(nextTab);
    contentRef.current?.scrollTo({ top: 0 });
  };

  useEffect(() => {
    setTabDir("fade");
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (isDesktopApp() && updateState?.phase === "idle" && onCheckForUpdates) {
      void onCheckForUpdates(draft.updates.channel);
    }
    // Run once when Settings opens in Desktop app if no check has completed yet
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    setConfirmReset(false);
    if (jsonMode) {
      const res = applyJsonDraftToState();
      if (!res.ok) return;
      setHasToggledJson(true);
      setJsonMode(false);
    } else {
      setHasToggledJson(true);
      openJsonMode("user");
    }
  };

  const handleSwitchJsonScope = (nextScope: "user" | "project") => {
    if (nextScope === jsonScope) return;
    setConfirmReset(false);
    const res = applyJsonDraftToState();
    if (!res.ok) return;
    setJsonScope(nextScope);
    setJsonText(JSON.stringify(nextScope === "project" ? res.proj : res.user, null, 2));
  };

  const runModelDiscovery = useCallback(
    async (baseUrl: string, apiKey: string, opts?: { autoPickIfMissing?: boolean }) => {
      const trimmedUrl = baseUrl.trim();
      fetchAbortRef.current?.abort();
      if (!trimmedUrl || !/^https?:\/\/.+/i.test(trimmedUrl)) {
        setModels([]);
        setAiFetchState("idle");
        setAiStatus(trimmedUrl ? "Enter a valid http:// or https:// URL" : "");
        return;
      }

      const controller = new AbortController();
      fetchAbortRef.current = controller;
      setAiFetchState("loading");
      setAiStatus("Fetching /models...");

      const cfg = settingsToOpenAiConfig({
        ...DEFAULT_APP_SETTINGS,
        ai: { ...DEFAULT_APP_SETTINGS.ai, baseUrl: trimmedUrl, apiKey },
      });
      const rawList = await listOpenAiModels(cfg, controller.signal);
      if (controller.signal.aborted) return;

      if (rawList.length > 0) {
        const filtered = filterChatModels(rawList);
        setModels(filtered);
        setAiFetchState("connected");
        setAiStatus(
          filtered.length < rawList.length
            ? `Connected · ${filtered.length} chat models (${rawList.length} total)`
            : `Connected · ${filtered.length} ${filtered.length === 1 ? "model" : "models"} available`
        );
        setDraft((d) => {
          const curr = d.ai.model.trim();
          const nextModel =
            !curr || (opts?.autoPickIfMissing && !filtered.includes(curr))
              ? filtered[0]!
              : d.ai.model;
          const currVision = d.ai.visionModel.trim();
          const nextVision =
            opts?.autoPickIfMissing && currVision && !filtered.includes(currVision)
              ? ""
              : d.ai.visionModel;
          if (nextModel === d.ai.model && nextVision === d.ai.visionModel) return d;
          return { ...d, ai: { ...d.ai, model: nextModel, visionModel: nextVision } };
        });
      } else {
        setModels([]);
        setAiFetchState("error");
        const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(trimmedUrl);
        setAiStatus(
          !isLocal && !apiKey.trim()
            ? "Add your API key to load models from /models (or type a model ID)"
            : "Could not fetch /models — check URL/key or type any model ID"
        );
      }
    },
    []
  );

  // Auto-discover available models from /models whenever Base URL or API Key changes
  useEffect(() => {
    if (activeTab !== "ai" || jsonMode) return;
    const delayMs = hasAutoFetchedOnceRef.current ? 420 : 0;
    hasAutoFetchedOnceRef.current = true;
    const timer = setTimeout(() => {
      void runModelDiscovery(draft.ai.baseUrl, draft.ai.apiKey);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [activeTab, jsonMode, draft.ai.baseUrl, draft.ai.apiKey, runModelDiscovery]);

  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, []);

  const handleFetchModels = async () => {
    await runModelDiscovery(draft.ai.baseUrl, draft.ai.apiKey);
  };

  const activeTtsProviderId: TtsProviderId = draft.audio.ttsProvider;
  const activeTtsProviderMeta = useMemo(
    () => TTS_PROVIDER_CATALOG.find((p) => p.id === activeTtsProviderId) ?? TTS_PROVIDER_CATALOG[0]!,
    [activeTtsProviderId]
  );
  const activeTtsConfig =
    draft.audio.ttsProviders?.[activeTtsProviderId] ?? DEFAULT_TTS_PROVIDERS[activeTtsProviderId];

  const updateActiveTtsProviderField = useCallback(
    (patch: Partial<{ baseUrl: string; apiKey: string; model: string; voice: string; style: string }>) => {
      setDraft((d) => {
        const pid = d.audio.ttsProvider;
        const cur = d.audio.ttsProviders?.[pid] ?? DEFAULT_TTS_PROVIDERS[pid];
        const nextProv = { ...cur, ...patch };
        return {
          ...d,
          audio: {
            ...d.audio,
            ttsProviders: {
              ...d.audio.ttsProviders,
              [pid]: nextProv,
            },
            ttsVoice: patch.voice !== undefined ? patch.voice : d.audio.ttsVoice,
            ttsStyle: patch.style !== undefined ? patch.style : d.audio.ttsStyle,
          },
        };
      });
    },
    []
  );

  const handleSelectTtsProvider = useCallback((nextProvider: TtsProviderId) => {
    setVoicePreviewStatus("");
    setVoicePreviewError(false);
    setTtsModels([]);
    setTtsVoices([]);
    setDraft((d) => {
      const nextCfg = d.audio.ttsProviders?.[nextProvider] ?? DEFAULT_TTS_PROVIDERS[nextProvider];
      return {
        ...d,
        audio: {
          ...d.audio,
          ttsProvider: nextProvider,
          ttsVoice: nextCfg.voice || DEFAULT_TTS_PROVIDERS[nextProvider].voice,
          ttsStyle: nextCfg.style || "",
        },
      };
    });
  }, []);

  const runTtsProbe = useCallback(
    async (provider: TtsProviderId, baseUrl: string, apiKey: string) => {
      const seq = ++ttsProbeSeqRef.current;
      setTtsProbeState("loading");
      setTtsProbeStatus("Checking connection...");
      try {
        const res = await probeVoiceoverProvider({
          provider,
          baseUrl,
          apiKey,
        });
        if (seq !== ttsProbeSeqRef.current) return;
        setTtsModels(Array.isArray(res.models) ? res.models : []);
        setTtsVoices(Array.isArray(res.voices) ? res.voices : []);
        setTtsProbeState(res.connected ? "connected" : "error");
        setTtsProbeStatus(res.statusText || (res.connected ? "Connected" : "Unavailable"));

        if (res.connected) {
          setDraft((d) => {
            if (d.audio.ttsProvider !== provider) return d;
            const cur = d.audio.ttsProviders?.[provider] ?? DEFAULT_TTS_PROVIDERS[provider];
            const nextModel =
              !cur.model.trim() && res.models.length > 0 ? res.models[0]! : cur.model;
            const nextVoice =
              !cur.voice.trim() && res.voices.length > 0 ? res.voices[0]!.value : cur.voice;
            if (nextModel === cur.model && nextVoice === cur.voice && nextVoice === d.audio.ttsVoice) {
              return d;
            }
            return {
              ...d,
              audio: {
                ...d.audio,
                ttsVoice: nextVoice,
                ttsProviders: {
                  ...d.audio.ttsProviders,
                  [provider]: { ...cur, model: nextModel, voice: nextVoice },
                },
              },
            };
          });
        }
      } catch (e) {
        if (seq !== ttsProbeSeqRef.current) return;
        setTtsProbeState("error");
        setTtsProbeStatus(e instanceof Error ? e.message : "Could not reach TTS probe endpoint");
      }
    },
    []
  );

  // Auto-probe active voice provider whenever Voice tab opens or provider / URL / key changes
  useEffect(() => {
    if (activeTab !== "audio" || jsonMode) return;
    const delayMs = hasAutoProbedTtsRef.current ? 420 : 0;
    hasAutoProbedTtsRef.current = true;
    const timer = setTimeout(() => {
      void runTtsProbe(
        activeTtsProviderId,
        activeTtsConfig.baseUrl || "",
        activeTtsConfig.apiKey || ""
      );
    }, delayMs);
    return () => clearTimeout(timer);
  }, [
    activeTab,
    jsonMode,
    activeTtsProviderId,
    activeTtsConfig.baseUrl,
    activeTtsConfig.apiKey,
    runTtsProbe,
  ]);

  const handlePreviewVoice = async () => {
    if (previewingVoice) return;
    setPreviewingVoice(true);
    setVoicePreviewError(false);
    setVoicePreviewStatus("Synthesizing preview...");
    try {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current = null;
      }
      const voiceVal = activeTtsConfig.voice || draft.audio.ttsVoice;
      const isZh = /tingting|reed|chinese|zh-cn|xiaoxiao|yunxi|yunjian/i.test(voiceVal);
      const res = await previewVoiceoverTts({
        text: isZh
          ? "欢迎来到 OpenVideo，这是你当前的默认配音预览。"
          : "Welcome to OpenVideo. This is a preview of your selected narration voice.",
        provider: activeTtsProviderId,
        baseUrl: activeTtsConfig.baseUrl,
        apiKey: activeTtsConfig.apiKey,
        model: activeTtsConfig.model,
        voice: voiceVal,
        style: activeTtsConfig.style || draft.audio.ttsStyle,
        speed: draft.audio.ttsSpeed,
      });
      const audio = new Audio(`data:${res.mimeType};base64,${res.base64}`);
      previewAudioRef.current = audio;
      const engineText = res.engineLabel || res.engine;
      setVoicePreviewStatus(`Playing · ${engineText} (${res.durationSec.toFixed(1)}s)`);
      audio.onended = () => setVoicePreviewStatus(`Played · ${engineText}`);
      await audio.play();
    } catch (e) {
      setVoicePreviewError(true);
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

  const handleSaveClick = async (
    afterSaveAction?: { kind: "close" } | { kind: "connector"; tab: "gdrive" | "gmail" | "mcp" }
  ) => {
    const applied = applyJsonDraftToState();
    if (!applied.ok) return;
    const trimmedBaseUrl = applied.user.ai.baseUrl.trim();
    if (trimmedBaseUrl && !/^https?:\/\/.+/i.test(trimmedBaseUrl)) {
      setSaveErr("Base URL must start with http:// or https://");
      if (!jsonMode) {
        setActiveTab("ai");
      }
      return;
    }
    setSaveErr("");
    setSaving(true);
    try {
      await onSave(applied.user, projectDir ? applied.proj : undefined);
      setPendingLeaveAction(null);
      if (afterSaveAction?.kind === "connector") {
        onClose();
        onOpenConnectors(afterSaveAction.tab);
      } else {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const gdriveConn = connectors.find((c) => c.kind === "gdrive");
  const gmailConn = connectors.find((c) => c.kind === "gmail");
  const activeMcpCount = connectors.filter((c) => c.kind === "mcp" && c.enabled).length;
  const ttsProviderSelectOptions = useMemo(
    () =>
      TTS_PROVIDER_CATALOG.map((p) => ({
        value: p.id,
        label: p.label,
        meta: p.badge,
      })),
    []
  );

  const displaySettingsPath = settingsPath
    ? settingsPath.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, "~")
    : "~/.openvideo/settings.json";

  return (
    <div className="modal-backdrop" onClick={() => requestLeave({ kind: "close" })}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card settings-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="OpenVideo Settings"
        data-testid="settings-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="settings-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <Settings size={15} color="var(--accent)" />
            <span style={{ fontSize: 15, fontWeight: 600 }}>Settings</span>
            <span className="settings-path-chip" title={settingsPath}>
              {displaySettingsPath}
            </span>
            {isDirty && (
              <span
                className="settings-unsaved-badge"
                data-testid="settings-unsaved-badge"
              >
                Unsaved changes
              </span>
            )}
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
              onClick={() => requestLeave({ kind: "close" })}
              aria-label="Close settings"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        {jsonMode ? (
          <div key="json-mode" className="settings-json-body settings-tab-panel settings-tab-panel--fade">
            <div className="settings-json-toolbar">
              <div className="settings-seg">
                <button
                  type="button"
                  className={jsonScope === "user" ? "active" : ""}
                  onClick={() => handleSwitchJsonScope("user")}
                >
                  User ({displaySettingsPath})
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
              aria-label="Settings JSON editor"
              value={jsonText}
              onChange={(e) => {
                setJsonText(e.target.value);
                setJsonErr("");
                if (saveErr) setSaveErr("");
              }}
              spellCheck={false}
              data-testid="settings-json-textarea"
            />
            {jsonErr && <div className="settings-error-banner">JSON Error: {jsonErr}</div>}
          </div>
        ) : (
          <div
            key="ui-mode"
            className={`settings-modal-body${hasToggledJson ? " settings-tab-panel settings-tab-panel--fade" : ""}`}
          >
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
                    onClick={() => handleSelectTab(t.id)}
                    data-testid={`settings-tab-${t.id}`}
                  >
                    <Icon size={14} />
                    <span>{t.label}</span>
                  </button>
                );
              })}

              {updateState && (
                <button
                  type="button"
                  className="settings-sidebar-version"
                  onClick={() => handleSelectTab("integrations")}
                  title={`OpenVideo v${updateState.currentVersion} (commit ${updateState.currentCommit}) — click to view updates`}
                  data-testid="settings-sidebar-version"
                >
                  <div className="settings-sidebar-version-top">
                    <span>v{updateState.currentVersion}</span>
                    <span className="settings-commit-chip">{updateState.currentCommit}</span>
                  </div>
                  <div
                    className={`settings-sidebar-version-status ${
                      updateState.phase === "ready_to_restart"
                        ? "ready"
                        : updateState.phase === "available" || updateState.phase === "downloading"
                        ? "available"
                        : updateState.phase === "up_to_date"
                        ? "uptodate"
                        : ""
                    }`}
                  >
                    <span className="settings-sidebar-status-dot" />
                    <span>
                      {updateState.phase === "ready_to_restart" && updateState.update
                        ? `Restart for v${updateState.update.version}`
                        : updateState.phase === "downloading"
                        ? `Updating${updateState.downloadProgress !== null ? ` ${updateState.downloadProgress}%` : "…"}`
                        : updateState.phase === "available" && updateState.update
                        ? `Update v${updateState.update.version}`
                        : updateState.phase === "checking"
                        ? "Checking updates…"
                        : updateState.phase === "up_to_date"
                        ? "Up to date"
                        : updateState.phase === "error"
                        ? "Check failed"
                        : "Check updates"}
                    </span>
                  </div>
                </button>
              )}
            </nav>

            {/* Right Panel */}
            <div ref={contentRef} className="settings-content">
              <div
                key={activeTab}
                className={`settings-tab-panel settings-tab-panel--${tabDir}`}
              >
              {activeTab === "ai" && (
                <div>
                  <div className="settings-section-title">AI Provider &amp; Models</div>
                  <div className="settings-section-desc">
                    Paste any OpenAI-compatible API Base URL and key. Models are fetched automatically from{" "}
                    <code>/models</code>.
                  </div>

                  <div className="field-row">
                    <label className="field-label">Base URL</label>
                    <input
                      style={{
                        width: "100%",
                        borderColor: saveErr ? "var(--red)" : undefined,
                      }}
                      placeholder="https://api.openai.com/v1"
                      value={draft.ai.baseUrl}
                      onChange={(e) => {
                        if (saveErr) setSaveErr("");
                        setDraft((d) => ({ ...d, ai: { ...d.ai, baseUrl: e.target.value } }));
                      }}
                    />
                    {saveErr && (
                      <div
                        style={{ color: "var(--red)", fontSize: 11, marginTop: 4 }}
                        role="alert"
                        data-testid="settings-baseurl-error"
                      >
                        {saveErr}
                      </div>
                    )}
                  </div>

                  <div className="field-row">
                    <label className="field-label">API Key</label>
                    <div className="settings-secret-wrap">
                      <input
                        type={showApiKey ? "text" : "password"}
                        style={{ width: "100%", paddingRight: 32 }}
                        placeholder="sk-..."
                        value={draft.ai.apiKey}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, ai: { ...d.ai, apiKey: e.target.value } }))
                        }
                      />
                      <button
                        type="button"
                        className="settings-secret-toggle"
                        aria-label={showApiKey ? "Hide API key" : "Show API key"}
                        onClick={() => setShowApiKey((v) => !v)}
                      >
                        {showApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
                      </button>
                    </div>
                  </div>

                  <div className="settings-model-status-bar">
                    <div className="settings-model-status-text">
                      <span className={`settings-status-dot ${aiFetchState}`} />
                      <span>
                        {aiStatus || "Enter a Base URL to discover available models"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={aiFetchState === "loading"}
                      onClick={() => void handleFetchModels()}
                    >
                      <RefreshCw
                        size={11}
                        className={aiFetchState === "loading" ? "spin" : ""}
                      />
                      Refresh
                    </button>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div className="field-row" style={{ marginBottom: 4 }}>
                      <label className="field-label">Director Model</label>
                      <ModelCombobox
                        ariaLabel="Director Model"
                        value={draft.ai.model}
                        models={models}
                        placeholder={models[0] || "Select or type model ID"}
                        onChange={(val) =>
                          setDraft((d) => ({ ...d, ai: { ...d.ai, model: val } }))
                        }
                      />
                    </div>

                    <div className="field-row" style={{ marginBottom: 4 }}>
                      <label className="field-label">
                        Vision Model <span className="settings-label-muted">(optional)</span>
                      </label>
                      <ModelCombobox
                        ariaLabel="Vision Model"
                        value={draft.ai.visionModel}
                        models={models}
                        placeholder="Same as Director"
                        allowSameAsDirector
                        directorModel={draft.ai.model}
                        onChange={(val) =>
                          setDraft((d) => ({ ...d, ai: { ...d.ai, visionModel: val } }))
                        }
                      />
                    </div>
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
                        align="right"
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
                        Runs automatically on fresh or major edits by default; use <code>/review</code> anytime for quick tweaks.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["major_only", "Major Edits"],
                          ["auto_fix", "Always"],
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

                  {(draft.director.autoReview === "major_only" ||
                    draft.director.autoReview === "auto_fix") && (
                    <div className="settings-row ui-reveal-in">
                      <div className="settings-row-info">
                        <div className="settings-row-label" style={{ fontVariantNumeric: "tabular-nums" }}>
                          Auto-Refine Quality Threshold ({draft.director.autoReviewThreshold}/100)
                        </div>
                        <div className="settings-row-hint">
                          Trigger automatic polish passes when Visual Critic scores below this target.
                        </div>
                      </div>
                      <input
                        type="range"
                        aria-label="Auto-Refine Quality Threshold"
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

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">Auto-Index Uploads (Film Dailies)</div>
                      <div className="settings-row-hint">
                        Automatically analyze dropped footage in the background to tag Hero shots, stability, and Best Moments.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label="Auto-Index Uploads (Film Dailies)"
                      aria-checked={draft.director.autoIndexUploads}
                      className={`studio-switch ${draft.director.autoIndexUploads ? "on" : ""}`}
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          director: {
                            ...d.director,
                            autoIndexUploads: !d.director.autoIndexUploads,
                          },
                        }))
                      }
                      data-testid="settings-auto-index-uploads"
                    >
                      <span className="studio-switch-thumb" />
                    </button>
                  </div>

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

                  <div className="settings-divider" />

                  <div className="settings-row" style={{ marginBottom: 6 }}>
                    <div className="settings-row-info">
                      <div className="settings-section-title" style={{ marginBottom: 2 }}>
                        Channel Brand Kit
                      </div>
                      <div className="settings-row-hint">
                        Reusable channel identity (accent color, LUT, caption style &amp; typography notes) applied across every Director edit.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label="Channel Brand Kit"
                      aria-checked={draft.brandKit.enabled}
                      className={`studio-switch ${draft.brandKit.enabled ? "on" : ""}`}
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          brandKit: { ...d.brandKit, enabled: !d.brandKit.enabled },
                        }))
                      }
                      data-testid="settings-brandkit-toggle"
                    >
                      <span className="studio-switch-thumb" />
                    </button>
                  </div>

                  {draft.brandKit.enabled && (
                    <div className="ui-reveal-in" style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="settings-brandkit-panel">
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 160px", gap: 10 }}>
                        <div className="field-row" style={{ marginBottom: 0 }}>
                          <label className="field-label">Channel / Studio Name</label>
                          <input
                            type="text"
                            style={{ width: "100%" }}
                            placeholder="e.g. OpenVideo Lab"
                            value={draft.brandKit.channelName}
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                brandKit: { ...d.brandKit, channelName: e.target.value },
                              }))
                            }
                            data-testid="settings-brandkit-name"
                          />
                        </div>
                        <div className="field-row" style={{ marginBottom: 0 }}>
                          <label className="field-label">Brand Accent</label>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <input
                              type="color"
                              value={draft.brandKit.accentColor}
                              onChange={(e) =>
                                setDraft((d) => ({
                                  ...d,
                                  brandKit: { ...d.brandKit, accentColor: e.target.value },
                                }))
                              }
                              style={{ width: 32, height: 28, padding: 0, border: "1px solid var(--border)", borderRadius: 6, background: "transparent", cursor: "pointer" }}
                              aria-label="Brand accent color"
                            />
                            <input
                              type="text"
                              aria-label="Brand accent hex color"
                              value={draft.brandKit.accentColor}
                              onChange={(e) =>
                                setDraft((d) => ({
                                  ...d,
                                  brandKit: { ...d.brandKit, accentColor: e.target.value },
                                }))
                              }
                              style={{ width: 84, fontFamily: "var(--font-mono)", fontSize: 11.5 }}
                            />
                          </div>
                        </div>
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                        <div className="field-row" style={{ marginBottom: 0 }}>
                          <label className="field-label">Preferred Film LUT</label>
                          <StudioSelect
                            ariaLabel="Preferred Film LUT"
                            value={draft.brandKit.defaultLut}
                            options={[
                              { value: "none", label: "None (Natural)" },
                              { value: "kodak_2383", label: "Kodak 2383 (Warm Cinema)" },
                              { value: "fuji_eternal", label: "Fuji Eternal (Soft Film)" },
                              { value: "cine_teal", label: "Cine Teal (Cool Contrast)" },
                              { value: "muted_doc", label: "Muted Doc (Editorial)" },
                              { value: "pastel_film", label: "Pastel Film (Airy)" },
                              { value: "high_contrast_bw", label: "High Contrast B&W" },
                            ]}
                            onChange={(val) =>
                              setDraft((d) => ({
                                ...d,
                                brandKit: { ...d.brandKit, defaultLut: val },
                              }))
                            }
                          />
                        </div>
                        <div className="field-row" style={{ marginBottom: 0 }}>
                          <label className="field-label">Preferred Caption Style</label>
                          <StudioSelect
                            ariaLabel="Preferred Caption Style"
                            value={draft.brandKit.defaultCaptionStyle}
                            options={[
                              { value: "clean", label: "Clean Editorial" },
                              { value: "pop", label: "Bold Pop (Shorts)" },
                              { value: "cinema", label: "Cinema Lower-Third" },
                              { value: "bilingual", label: "Bilingual Dual-Line" },
                            ]}
                            onChange={(val) =>
                              setDraft((d) => ({
                                ...d,
                                brandKit: { ...d.brandKit, defaultCaptionStyle: val as CaptionStyle },
                              }))
                            }
                          />
                        </div>
                      </div>

                      <div className="field-row" style={{ marginBottom: 0 }}>
                        <label className="field-label">Brand Typography &amp; Tone Notes</label>
                        <textarea
                          rows={2}
                          style={{ width: "100%", resize: "vertical" }}
                          placeholder="e.g. Clean geometric sans headlines, subtle lower-thirds, avoid flashing stingers..."
                          value={draft.brandKit.brandNotes}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              brandKit: { ...d.brandKit, brandNotes: e.target.value },
                            }))
                          }
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeTab === "audio" && (
                <div>
                  <div className="settings-section-title">Voiceover Provider &amp; Voices</div>
                  <div className="settings-section-desc">
                    Select one voiceover provider for <code>/voiceover</code> and Script TTS. No silent fallback — if a provider fails or isn&apos;t connected, OpenVideo reports the exact error.
                  </div>

                  <div className="field-row">
                    <label className="field-label">Voice Provider</label>
                    <StudioSelect
                      ariaLabel="Voice Provider"
                      value={activeTtsProviderId}
                      options={ttsProviderSelectOptions}
                      onChange={(val) => handleSelectTtsProvider(val as TtsProviderId)}
                    />
                    <div className="settings-row-hint" style={{ marginTop: 5 }}>
                      {activeTtsProviderMeta.description}
                    </div>
                  </div>

                  {activeTtsProviderMeta.needsBaseUrl && (
                    <div className="field-row">
                      <label className="field-label">Base URL</label>
                      <input
                        style={{ width: "100%" }}
                        placeholder={activeTtsProviderMeta.baseUrlPlaceholder}
                        value={activeTtsConfig.baseUrl}
                        onChange={(e) => updateActiveTtsProviderField({ baseUrl: e.target.value })}
                      />
                    </div>
                  )}

                  {(activeTtsProviderMeta.needsApiKey || activeTtsProviderMeta.optionalApiKey) && (
                    <div className="field-row">
                      <label className="field-label">
                        API Key{" "}
                        {activeTtsProviderMeta.optionalApiKey && (
                          <span className="settings-label-muted">(optional for local servers)</span>
                        )}
                      </label>
                      <div className="settings-secret-wrap">
                        <input
                          type={showTtsApiKey ? "text" : "password"}
                          style={{ width: "100%", paddingRight: 32 }}
                          placeholder={activeTtsProviderMeta.apiKeyPlaceholder}
                          value={activeTtsConfig.apiKey}
                          onChange={(e) => updateActiveTtsProviderField({ apiKey: e.target.value })}
                        />
                        <button
                          type="button"
                          className="settings-secret-toggle"
                          aria-label={showTtsApiKey ? "Hide TTS API key" : "Show TTS API key"}
                          onClick={() => setShowTtsApiKey((v) => !v)}
                        >
                          {showTtsApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="settings-model-status-bar" data-testid="tts-provider-status-bar">
                    <div className="settings-model-status-text">
                      <span
                        className={`settings-status-dot ${ttsProbeState}`}
                        data-testid="tts-provider-status-dot"
                      />
                      <span>
                        {ttsProbeStatus || "Checking voice provider connection..."}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={ttsProbeState === "loading"}
                      onClick={() =>
                        void runTtsProbe(
                          activeTtsProviderId,
                          activeTtsConfig.baseUrl || "",
                          activeTtsConfig.apiKey || ""
                        )
                      }
                    >
                      <RefreshCw
                        size={11}
                        className={ttsProbeState === "loading" ? "spin" : ""}
                      />
                      Refresh
                    </button>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: activeTtsProviderMeta.supportsModel ? "1fr 1fr" : "1fr",
                      gap: 10,
                    }}
                  >
                    {activeTtsProviderMeta.supportsModel && (
                      <div className="field-row" style={{ marginBottom: 4 }}>
                        <label className="field-label">TTS Model</label>
                        <ModelCombobox
                          ariaLabel="TTS Model"
                          value={activeTtsConfig.model}
                          models={ttsModels}
                          placeholder={activeTtsProviderMeta.defaultModel || "Select or type model ID"}
                          onChange={(val) => updateActiveTtsProviderField({ model: val })}
                        />
                      </div>
                    )}

                    <div className="field-row" style={{ marginBottom: 4 }}>
                      <label className="field-label">Default Voice</label>
                      <VoiceCombobox
                        ariaLabel="Default Voiceover Voice"
                        value={activeTtsConfig.voice}
                        voices={ttsVoices}
                        placeholder={
                          activeTtsProviderMeta.defaultVoice || "Select a voice or paste Voice ID"
                        }
                        onChange={(val) => updateActiveTtsProviderField({ voice: val })}
                      />
                    </div>
                  </div>

                  {activeTtsProviderMeta.supportsStyle && (
                    <div className="field-row" style={{ marginTop: 8 }}>
                      <label className="field-label">
                        Delivery Style <span className="settings-label-muted">(optional)</span>
                      </label>
                      <input
                        style={{ width: "100%" }}
                        placeholder="e.g. Warm YouTube documentary narrator, natural pauses, conversational"
                        value={activeTtsConfig.style || ""}
                        onChange={(e) => updateActiveTtsProviderField({ style: e.target.value })}
                      />
                    </div>
                  )}

                  <div className="settings-row" style={{ marginTop: 6 }}>
                    <div className="settings-row-info">
                      <div className="settings-row-label" style={{ fontVariantNumeric: "tabular-nums" }}>
                        Narration Speed ({draft.audio.ttsSpeed.toFixed(2)}×)
                      </div>
                      <div className="settings-row-hint">
                        Adjust pacing for synthesized voiceovers (0.85× deliberate → 1.25× snappy).
                      </div>
                    </div>
                    <input
                      type="range"
                      aria-label="Narration Speed"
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
                      <span
                        style={{
                          fontSize: 11.5,
                          color: voicePreviewError ? "var(--danger, #f87171)" : "var(--text-2)",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        <Volume2 size={12} /> {voicePreviewStatus}
                      </span>
                    )}
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-section-title" style={{ fontSize: 13.5, marginBottom: 4 }}>
                    Captions &amp; Audio Mix
                  </div>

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
                        align="right"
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
                          [17, "Master · Archival"],
                          [19, "Balanced · YouTube"],
                          [23, "Compact · Social"],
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
                      <div className="settings-row-label" style={{ fontVariantNumeric: "tabular-nums" }}>
                        Default Photo Clip Duration ({draft.studio.defaultPhotoDurationSec.toFixed(1)}s)
                      </div>
                      <div className="settings-row-hint">
                        Duration used when adding still images from the Media Bin onto the timeline.
                      </div>
                    </div>
                    <input
                      type="range"
                      aria-label="Default Photo Clip Duration"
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
                      onClick={() => requestLeave({ kind: "connector", tab: "gdrive" })}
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
                      onClick={() => requestLeave({ kind: "connector", tab: "gmail" })}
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
                      onClick={() => requestLeave({ kind: "connector", tab: "mcp" })}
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
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                            OpenVideo v{updateState.currentVersion}
                          </span>
                          <span
                            className="settings-commit-chip"
                            title={`Build commit ${updateState.currentCommit}`}
                            data-testid="settings-build-commit"
                          >
                            {updateState.currentCommit}
                          </span>
                          {draft.updates.channel === "beta" && (
                            <span className="settings-update-badge downloading">Beta</span>
                          )}
                          {updateState.phase === "ready_to_restart" && updateState.update && (
                            <span className="settings-update-badge ready">
                              v{updateState.update.version}
                              {updateState.update.commit ? ` (${updateState.update.commit})` : ""} ready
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
                              v{updateState.update.version}
                              {updateState.update.commit ? ` (${updateState.update.commit})` : ""} available
                            </span>
                          )}
                          {updateState.phase === "up_to_date" && (
                            <span className="settings-update-badge uptodate">✓ Up to date</span>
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
                            onClick={() => void onCheckForUpdates?.(draft.updates.channel)}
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
                      <div className="settings-row-label">Update channel</div>
                      <div className="settings-row-hint">
                        Stable receives tagged releases; Beta auto-updates from every app build on <code>main</code>.
                      </div>
                    </div>
                    <div className="settings-seg">
                      {(
                        [
                          ["beta", "Beta (Default)"],
                          ["stable", "Stable"],
                        ] as Array<[UpdateChannel, string]>
                      ).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={draft.updates.channel === val ? "active" : ""}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              updates: { ...d.updates, channel: val },
                            }))
                          }
                          data-testid={`settings-update-channel-${val}`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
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
          </div>
        )}

        {/* Inline unsaved changes confirmation bar */}
        {pendingLeaveAction && (
          <div
            className="settings-discard-bar"
            role="alert"
            data-testid="settings-discard-confirm"
          >
            <span>
              You have unsaved settings changes. Discard them before{" "}
              {pendingLeaveAction.kind === "connector" ? "opening Connectors" : "closing"}?
            </span>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPendingLeaveAction(null)}
              >
                Keep Editing
              </button>
              <button
                type="button"
                className="btn btn-red btn-sm"
                onClick={() => executeLeaveAction(pendingLeaveAction)}
                data-testid="settings-discard-confirm-btn"
              >
                Discard
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={saving}
                onClick={() => void handleSaveClick(pendingLeaveAction)}
              >
                Save &amp; {pendingLeaveAction.kind === "connector" ? "Continue" : "Close"}
              </button>
            </div>
          </div>
        )}

        {saveErr && jsonMode && (
          <div
            className="settings-discard-bar error"
            role="alert"
            data-testid="settings-baseurl-error"
          >
            <span>{saveErr}</span>
          </div>
        )}

        {/* Footer */}
        <div className="settings-modal-footer">
          <button
            type="button"
            className={`btn btn-sm${confirmReset ? " btn-red" : ""}`}
            onClick={() => {
              if (!confirmReset) {
                setConfirmReset(true);
                return;
              }
              if (jsonMode && jsonScope === "project") {
                const resetProj = sanitizeProjectSettingsOverride({});
                setProjDraft(resetProj);
                setJsonText(JSON.stringify(resetProj, null, 2));
                setJsonErr("");
              } else {
                const reset = sanitizeAppSettings(DEFAULT_APP_SETTINGS);
                setDraft(reset);
                setSaveErr("");
                if (jsonMode) {
                  setJsonText(JSON.stringify(reset, null, 2));
                  setJsonErr("");
                }
              }
              setConfirmReset(false);
            }}
            title={
              jsonMode && jsonScope === "project"
                ? confirmReset
                  ? "Click again to clear all project-specific overrides"
                  : "Reset project-specific overrides to inherit user defaults"
                : confirmReset
                ? "Click again to confirm resetting all user settings and API keys to defaults"
                : "Reset all user settings to OpenVideo defaults"
            }
            data-testid="settings-reset-defaults-btn"
          >
            <RotateCcw size={12} />{" "}
            {confirmReset
              ? "Confirm Reset?"
              : jsonMode && jsonScope === "project"
              ? "Reset Project Overrides"
              : "Reset Defaults"}
          </button>

          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" onClick={() => requestLeave({ kind: "close" })}>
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
