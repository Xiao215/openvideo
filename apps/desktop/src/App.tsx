import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, RefreshCw, Upload, X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  applyVisualDailiesToAsset,
  assembleTimelineFromPlan,
  auditAudioMix,
  autoColorMatchTimeline,
  autoMatchBRollCutaways,
  buildCreditsTextBlock,
  buildDeterministicCut,
  buildRefinementInstruction,
  CANVAS_PRESETS,
  canvasDimensionsForPreset,
  captionMediaBatch,
  captionVideoKeyframes,
  detectRepeatedTakeGroups,
  duckingMultiplierForStrength,
  commitDiffToProject,
  compactSessionMemory,
  compileMotionTemplateToCode,
  computeTimelineDiff,
  createEmptySessionMemory,
  createTimelineBranch,
  critiqueRenderedFrames,
  critiqueTimelineWithVlm,
  deleteClipsFromTimeline,
  deleteTranscriptRange,
  detachAudioFromClip,
  exportTimelineToSrt,
  detectFocalPointsBatch,
  duplicateClipInTimeline,
  findHighlightMoments,
  forkHighlightBranch,
  formatAssetAttribution,
  formatSessionMemoryForPrompt,
  generateSourceCreditOverlays,
  generateWordCaptions,
  getActiveConversationHistory,
  inspectSourcedAssetQuality,
  isMajorVisualEdit,
  listOpenAiModels,
  logVideoDailiesContactSheet,
  materializeDiff,
  mergeSessionMemoryDeterministic,
  MOTION_TEMPLATES,
  needsVisualDailiesIndex,
  normalizeBaseUrl,
  normalizeProjectDetachedAudioTracks,
  pickInspectionTimestamps,
  polishPacingWithDropsAndJLCuts,
  removeFillerWordsFromTimeline,
  renderSessionMemoryMarkdown,
  getActiveTtsConfig,
  repackV1Timeline,
  resolveActiveModelName,
  resolveAllHunks,
  resolveEffectiveSettings,
  runDirectorAgentLoop,
  sanitizeAppSettings,
  sanitizeProjectSettingsOverride,
  selectBestResourceCandidate,
  selectMessagesForCompaction,
  setHunkStatus,
  settingsToOpenAiConfig,
  smartAutoReframeTimeline,
  splitClipAtTime,
  subscribeObservedModel,
  swapClipAlternative,
  syncTimelineAndSubtitlesToVoiceover,
  tightenSpeechTimeline,
  timelineDuration,
  type AgentMessage,
  type AppSettings,
  type AudioClip,
  type AutonomyMode,
  type CaptionStyle,
  type ChatAttachment,
  type ColorLook,
  type ConnectorConfig,
  type DiffHunk,
  type DirectorHostHooks,
  type DuelCard,
  type FocalPoint,
  type HighlightCandidate,
  type LutPreset,
  type MediaAsset,
  type MotionTemplateId,
  type OverlayClip,
  type Project,
  type ProjectSettingsOverride,
  type ResourceCandidate,
  type ResourcePickerPayload,
  type SessionMemory,
  type SettingsTabId,
  type SkillId,
  type SourcedResourceSummary,
  type SpatialPin,
  type Timeline,
  type TransitionKind,
  type UpdateChannel,
  type VideoClip,
  type VisualReviewPassSummary,
  type VisualReviewReport,
  type VlmCritiqueResult,
} from "@video-editor/shared";
import {
  addAudioUrl,
  analyzeReferenceVideo,
  browseLocalFolder,
  buildAssetContactSheet,
  callMcpToolApi,
  createBlankProject,
  deleteProject,
  duplicateProject,
  exportFcpxml,
  getHealth,
  getStudioSettings,
  importLocalMediaPaths,
  importOnlineResource,
  importProjectFilePaths,
  indexFolder,
  isDesktopApp,
  lintAndFixProject,
  listConnectors,
  loadProject,
  loadProjectWorkspaceState,
  readProjectDataAsset,
  readThumbBase64,
  removeProjectAsset,
  renameProject,
  renderMp4,
  saveProject,
  saveProjectWorkspaceState,
  saveStudioSettings,
  searchOnlineResources,
  synthesizeSfx,
  synthesizeVoiceover,
  transcribeAsset,
  uploadProjectFile,
  uploadProjectFileRaw,
  type ProjectSummary,
} from "./api/studioApi";
import { AgentPanel } from "./components/AgentPanel";
import { formatMentionTime } from "./components/composerCommands";
import { ConnectorsModal } from "./components/ConnectorsModal";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyInspectorClipUpdate, InspectorPanel } from "./components/InspectorPanel";
import { MediaBin, type PendingMediaUpload } from "./components/MediaBin";
import {
  defaultExportFileStem,
  ExportModal,
  OpenFolderModal,
  ShortcutsModal,
  type ExportJobState,
} from "./components/Modals";
import { PreviewCanvas, type PinnedTarget, type PreviewCanvasHandle } from "./components/PreviewCanvas";
import { ProjectGallery } from "./components/ProjectGallery";
import { SettingsModal } from "./components/SettingsModal";
import { TimelinePanel } from "./components/TimelinePanel";
import { TopBar, type TopBarExportStatus } from "./components/TopBar";
import { UpdateModal } from "./components/UpdateModal";
import { useThinkingTrace } from "./hooks/useThinkingTrace";
import {
  createSerializedProjectSaver,
  useProjectHistory,
  type SerializedProjectSaver,
} from "./hooks/useProjectHistory";
import { useClipAttributes } from "./hooks/useClipAttributes";
import { webAudioPreviewBus } from "./utils/webAudioPreviewBus";
import {
  createAppUpdaterController,
  type AppUpdateState,
  type AppUpdaterController,
} from "./utils/appUpdater";
import { stampPinsOnImageDataUrl } from "./utils/pinStamp";
import {
  loadInitialSettingsFromStorage,
  readStorageWithLegacyFallback,
  removeStorageKey,
  syncSettingsToLocalStorage,
  writeStorageKey,
} from "./utils/settingsStorage";

const EMPTY_ASSETS: MediaAsset[] = [];
const EMPTY_DUELS: DuelCard[] = [];

function useStableCallback<T extends (...args: never[]) => unknown>(fn: T): T {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  return useCallback(((...args: never[]) => fnRef.current(...args)) as T, []);
}

export default function App() {
  const [project, setProject] = useState<Project | null>(null);
  const [availableProjects, setAvailableProjects] = useState<ProjectSummary[]>([]);
  const [studioView, setStudioView] = useState<"gallery" | "editor">(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get("view") === "editor" || params.has("project") ? "editor" : "gallery";
    } catch {
      return "gallery";
    }
  });
  const studioViewRef = useRef<"gallery" | "editor">(studioView);
  studioViewRef.current = studioView;
  const [galleryLoading, setGalleryLoading] = useState(true);
  const [openingProjectDir, setOpeningProjectDir] = useState<string | null>(null);
  const [lastActiveProjectDir, setLastActiveProjectDir] = useState<string>(() => {
    return readStorageWithLegacyFallback("lastProjectDir") || "";
  });
  const projectHistory = useProjectHistory(project?.project_dir);
  const clipAttrs = useClipAttributes();
  const [rippleEnabled, setRippleEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("openvideo.rippleEnabled");
      return saved === null ? true : saved === "1";
    } catch {
      return true;
    }
  });
  const toggleRippleMode = useCallback(() => {
    setRippleEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("openvideo.rippleEnabled", next ? "1" : "0");
      } catch {
        // ignore
      }
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: next
            ? "Ripple Edit: On (R) — closes gaps on delete"
            : "Ripple Edit: Off (R) — lift delete preserves timing",
        })
      );
      return next;
    });
  }, []);
  const [appSettings, setAppSettings] = useState<AppSettings>(loadInitialSettingsFromStorage);
  const [projectSettingsOverride, setProjectSettingsOverride] = useState<ProjectSettingsOverride>({});
  const [settingsPath, setSettingsPath] = useState<string>("~/.cutgraph/settings.json");
  const [projectSettingsPath, setProjectSettingsPath] = useState<string>("");
  const effectiveSettings = useMemo(
    () => resolveEffectiveSettings(appSettings, projectSettingsOverride),
    [appSettings, projectSettingsOverride]
  );
  const effectiveSettingsRef = useRef(effectiveSettings);
  effectiveSettingsRef.current = effectiveSettings;

  const [autonomy, setAutonomy] = useState<AutonomyMode>(() => loadInitialSettingsFromStorage().director.defaultMode);
  const [skill, setSkill] = useState<SkillId>(() => loadInitialSettingsFromStorage().director.defaultSkill);
  const styleRules = appSettings.director.globalStyleRules;
  const setStyleRules = useCallback((nextRules: string) => {
    setAppSettings((prev) => {
      const next: AppSettings = {
        ...prev,
        director: { ...prev.director, globalStyleRules: nextRules },
      };
      syncSettingsToLocalStorage(next);
      void saveStudioSettings({ user: next }).catch(() => {});
      return next;
    });
  }, []);
  const aiConfig = useMemo(() => settingsToOpenAiConfig(effectiveSettings), [effectiveSettings]);
  const [aiConnected, setAiConnected] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [observedModel, setObservedModel] = useState<string | null>(null);

  const activeModelInfo = useMemo(
    () =>
      resolveActiveModelName({
        configuredModel: aiConfig.model,
        availableModels,
        observedModel,
      }),
    [aiConfig.model, availableModels, observedModel]
  );

  const [currentTime, setCurrentTime] = useState(0);
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;
  const getCurrentTime = useCallback(() => currentTimeRef.current, []);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const playbackRateRef = useRef(1);
  playbackRateRef.current = playbackRate;
  const isPlayingRef = useRef(false);
  isPlayingRef.current = isPlaying;
  const [isScrubbingTimeline, setIsScrubbingTimeline] = useState(false);
  const [seekSeq, setSeekSeq] = useState(0);
  const handleUserSeek = useCallback((t: number) => {
    setCurrentTime(t);
    setSeekSeq((n) => n + 1);
  }, []);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [diffPreviewMode, setDiffPreviewMode] = useState<"after" | "split" | "before">("after");
  const [pinnedTargets, setPinnedTargets] = useState<PinnedTarget[]>([]);
  const [composerDraft, setComposerDraft] = useState<{ id: number; text: string } | null>(null);
  const pinnedTargetsRef = useRef<PinnedTarget[]>([]);
  pinnedTargetsRef.current = pinnedTargets;
  const activePin: SpatialPin | null = pinnedTargets[0] ?? null;

  const handleAddPinnedTarget = useCallback(
    (pin: SpatialPin) => {
      setPinnedTargets((prev) => {
        const nextIdx = prev.length > 0 ? Math.max(...prev.map((p) => p.index)) + 1 : 1;
        return [
          ...prev,
          {
            ...pin,
            id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            index: nextIdx,
          },
        ];
      });
      requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent("openvideo:focus-composer"));
      });
    },
    []
  );

  const handleRemovePinnedTarget = useCallback((id: string) => {
    setPinnedTargets((prev) => prev.filter((p) => p.id !== id));
  }, []);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [selectedAudioId, setSelectedAudioId] = useState<string | null>(null);
  const selectedOverlayIdRef = useRef<string | null>(null);
  const handleSelectClipId = useCallback((id: string | null) => {
    setSelectedClipId(id);
    if (id !== null) {
      selectedOverlayIdRef.current = null;
      setSelectedOverlayId(null);
      setSelectedAudioId(null);
    }
  }, []);
  const handleSelectOverlayId = useCallback((id: string | null) => {
    selectedOverlayIdRef.current = id;
    setSelectedOverlayId(id);
    if (id !== null) {
      setSelectedClipId(null);
      setSelectedAudioId(null);
    }
  }, []);
  const handleSelectAudioId = useCallback((id: string | null) => {
    setSelectedAudioId(id);
    if (id !== null) {
      setSelectedClipId(null);
      selectedOverlayIdRef.current = null;
      setSelectedOverlayId(null);
    }
  }, []);
  const [vlmCritique, setVlmCritique] = useState<VlmCritiqueResult | null>(null);

  const {
    busy,
    setBusy,
    busyLabel,
    setBusyLabel,
    liveThinking,
    setLiveThinking,
    thinkingRef,
    startThinking,
    stepThinking,
    setThinkingStreamText,
    addThinkingReasoning,
    finalizeThinking,
  } = useThinkingTrace();
  const [busyAudio, setBusyAudio] = useState(false);
  const [queuedPrompts, setQueuedPrompts] = useState<
    Array<{ id: string; text: string; attachments?: ChatAttachment[] }>
  >([]);
  const [connectors, setConnectors] = useState<ConnectorConfig[]>([]);
  const [connectorsModalTab, setConnectorsModalTab] = useState<
    "gdrive" | "gmail" | "mcp" | null
  >(null);
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const interruptedForSteerRef = useRef(false);
  const pendingImmediatePromptRef = useRef<{
    text: string;
    attachments?: ChatAttachment[];
    autonomyOverride?: AutonomyMode;
  } | null>(null);
  const projectRef = useRef<Project | null>(null);
  const messagesRef = useRef<AgentMessage[]>([]);
  const previewCanvasRef = useRef<PreviewCanvasHandle | null>(null);
  const autoReview = effectiveSettings.director.autoReview !== "off";
  const setAutoReview = useCallback((updater: boolean | ((v: boolean) => boolean)) => {
    setAppSettings((prev) => {
      const curOn = prev.director.autoReview !== "off";
      const nextOn = typeof updater === "function" ? updater(curOn) : updater;
      const next: AppSettings = {
        ...prev,
        director: { ...prev.director, autoReview: nextOn ? "major_only" : "off" },
      };
      syncSettingsToLocalStorage(next);
      void saveStudioSettings({ user: next }).catch(() => {});
      return next;
    });
  }, []);

  const [showOpenModal, setShowOpenModal] = useState(false);
  const [settingsModalTab, setSettingsModalTab] = useState<SettingsTabId | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const showExportModalRef = useRef(false);
  showExportModalRef.current = showExportModal;
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [ffmpegMissing, setFfmpegMissing] = useState(false);
  const [ffmpegBannerDismissed, setFfmpegBannerDismissed] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [backendBannerDismissed, setBackendBannerDismissed] = useState(false);
  const [retryingHealth, setRetryingHealth] = useState(false);
  const [exportJob, setExportJob] = useState<ExportJobState>({
    projectDir: null,
    fileStem: "",
    crf: loadInitialSettingsFromStorage().studio.defaultExportCrf,
    audioMasterLoudnorm: true,
    busy: false,
    startedAt: null,
    liveProgress: null,
    renderedPath: "",
    xmlPath: "",
    downloaded: false,
    err: "",
  });
  const exportJobRef = useRef<ExportJobState>(exportJob);
  exportJobRef.current = exportJob;
  const exportBusyRef = useRef(false);
  const [shortcutToast, setShortcutToast] = useState<{
    text: string;
    tone?: "default" | "error" | "success";
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [nativeDragOver, setNativeDragOver] = useState<{
    zone: "stage" | "mediabin" | "timeline" | "agent";
    count: number;
  } | null>(null);
  const nativeDragCountRef = useRef(0);
  const handleNativeDropRef = useRef<
    (paths: string[], zone: "stage" | "mediabin" | "timeline" | "agent") => Promise<void>
  >(async () => {});

  const updaterRef = useRef<AppUpdaterController | null>(null);
  if (!updaterRef.current) {
    updaterRef.current = createAppUpdaterController({
      initialChannel: appSettings.updates.channel,
    });
  }
  const [updateState, setUpdateState] = useState<AppUpdateState>(() =>
    updaterRef.current!.getState()
  );
  const notifiedReadyVersionRef = useRef<string | null>(null);

  const flashToast = useCallback(
    (text: string, opts?: { durationMs?: number; tone?: "default" | "error" | "success" }) => {
      const tone = opts?.tone ?? "default";
      const durationMs = opts?.durationMs ?? (tone === "error" ? 3800 : 1500);
      setShortcutToast({ text, tone });
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => setShortcutToast(null), durationMs);
    },
    []
  );

  useEffect(() => {
    const controller = updaterRef.current;
    if (!controller) return;
    const unsub = controller.subscribe((next) => {
      setUpdateState(next);
      if (
        next.phase === "ready_to_restart" &&
        next.update &&
        notifiedReadyVersionRef.current !== next.update.version
      ) {
        notifiedReadyVersionRef.current = next.update.version;
        flashToast(`OpenVideo v${next.update.version} ready — click Restart to update`, {
          durationMs: 3800,
        });
      }
    });
    return () => {
      unsub();
    };
  }, [flashToast]);

  useEffect(() => {
    const controller = updaterRef.current;
    return () => {
      void controller?.dispose();
    };
  }, []);

  useEffect(() => {
    if (!appSettings.updates.autoCheck || !isDesktopApp()) return;
    const controller = updaterRef.current;
    if (!controller) return;
    const runCheck = () => {
      void controller.checkForUpdates({
        channel: effectiveSettingsRef.current.updates.channel,
        silent: true,
        autoDownload: effectiveSettingsRef.current.updates.autoDownload,
      });
    };
    const startupTimer = window.setTimeout(runCheck, 5000);
    const periodicTimer = window.setInterval(
      runCheck,
      appSettings.updates.channel === "beta" ? 30 * 60 * 1000 : 4 * 60 * 60 * 1000
    );
    return () => {
      window.clearTimeout(startupTimer);
      window.clearInterval(periodicTimer);
    };
  }, [appSettings.updates.autoCheck, appSettings.updates.channel]);

  const handleCheckForUpdates = useCallback(async (channelOverride?: UpdateChannel) => {
    const controller = updaterRef.current;
    if (!controller) return;
    const targetChannel = channelOverride ?? effectiveSettingsRef.current.updates.channel;
    const res = await controller.checkForUpdates({
      channel: targetChannel,
      silent: false,
      autoDownload: effectiveSettingsRef.current.updates.autoDownload,
    });
    if (res.phase === "up_to_date") {
      flashToast(
        `✓ OpenVideo v${res.currentVersion} is up to date (${targetChannel === "beta" ? "Beta" : "Stable"})`
      );
    }
  }, [flashToast]);

  const handleDownloadUpdate = useCallback(async () => {
    await updaterRef.current?.downloadUpdate();
  }, []);

  const handleRestartToUpdate = useCallback(async () => {
    const controller = updaterRef.current;
    if (!controller) return;
    await controller.restartToUpdate(async () => {
      const latest = projectRef.current;
      if (latest && projectSaverRef.current) {
        await projectSaverRef.current.enqueue(latest, { debounceMs: 0 });
        await projectSaverRef.current.flush();
      } else if (latest) {
        await saveProject(latest);
      }
    });
  }, []);

  const handleOpenReleasePage = useCallback(async () => {
    await updaterRef.current?.openReleasePage();
  }, []);

  const handleDismissUpdate = useCallback(() => {
    updaterRef.current?.dismissUpdate();
  }, []);

  const stableOpenUpdateModal = useCallback(() => setShowUpdateModal(true), []);

  useEffect(() => {
    const onToast = (e: Event) => {
      const detail = (
        e as CustomEvent<
          string | { text: string; durationMs?: number; tone?: "default" | "error" | "success" }
        >
      ).detail;
      if (typeof detail === "string" && detail) {
        flashToast(detail);
      } else if (detail && typeof detail === "object" && typeof detail.text === "string" && detail.text) {
        flashToast(detail.text, { durationMs: detail.durationMs, tone: detail.tone });
      }
    };
    window.addEventListener("cutgraph:toast", onToast);
    return () => window.removeEventListener("cutgraph:toast", onToast);
  }, [flashToast]);

  // Responsive viewport mode: wide (>=1160), medium (760..1159), compact (<760)
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440
  );
  const [timelineHeight, setTimelineHeight] = useState<number>(() => {
    const saved = Number(readStorageWithLegacyFallback("timelineHeight"));
    if (Number.isFinite(saved) && saved >= 190 && saved <= 440) {
      return saved === 266 || saved === 298 ? 328 : saved;
    }
    return 328;
  });

  useEffect(() => {
    writeStorageKey("timelineHeight", String(timelineHeight));
  }, [timelineHeight]);

  const [rightPanelWidth, setRightPanelWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("openvideo.rightPanelWidth"));
      if (Number.isFinite(saved) && saved >= 280 && saved <= 720) return saved;
      return 356;
    } catch {
      return 356;
    }
  });
  const rightResizeDragXRef = useRef<number | null>(null);
  const [resizingRightPanel, setResizingRightPanel] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem("openvideo.rightPanelWidth", String(rightPanelWidth));
    } catch {
      // ignore
    }
  }, [rightPanelWidth]);
  const [wideRightTab, setWideRightTab] = useState<"agent" | "inspector">("agent");
  const [mediumRightTab, setMediumRightTab] = useState<"agent" | "media" | "inspector">("agent");
  const mediumRightTabRef = useRef<"agent" | "media" | "inspector">("agent");
  mediumRightTabRef.current = mediumRightTab;
  const [compactTab, setCompactTab] = useState<"agent" | "media" | "inspector" | "timeline">("agent");
  const [compactTabDir, setCompactTabDir] = useState<"none" | "left" | "right">("none");
  const compactTabRef = useRef<"agent" | "media" | "inspector" | "timeline">("agent");
  compactTabRef.current = compactTab;

  const selectWideRightTab = useCallback((next: "agent" | "inspector") => {
    setWideRightTab(next);
    setMediumRightTab(next);
  }, []);

  const selectMediumRightTab = useCallback((next: "agent" | "media" | "inspector") => {
    if (next === "agent" || next === "inspector") {
      setWideRightTab(next);
    }
    const prev = mediumRightTabRef.current;
    if (prev === next) return;
    setMediumRightTab(next);
  }, []);

  const selectCompactTab = useCallback((next: "agent" | "media" | "inspector" | "timeline") => {
    const order = { agent: 0, media: 1, inspector: 2, timeline: 3 } as const;
    const prev = compactTabRef.current;
    if (prev === next) return;
    setCompactTabDir(order[next] > order[prev] ? "right" : "left");
    setCompactTab(next);
  }, []);

  // Handle overlay selection and Inspector focus directly in App.tsx (works even in compact mode when TimelinePanel is unmounted)
  useEffect(() => {
    const onSelectOverlay = (e: Event) => {
      const ovId = (e as CustomEvent<string>).detail;
      if (typeof ovId === "string" && ovId) {
        selectedOverlayIdRef.current = ovId;
        setSelectedOverlayId(ovId);
        setSelectedClipId(null);
        setSelectedAudioId(null);
      }
    };
    const onEditOverlayOpenInspector = (e: Event) => {
      const ovId = (e as CustomEvent<string>).detail;
      if (typeof ovId === "string" && ovId) {
        selectedOverlayIdRef.current = ovId;
        setSelectedOverlayId(ovId);
        setSelectedClipId(null);
        setSelectedAudioId(null);
        selectWideRightTab("inspector");
        selectCompactTab("inspector");
      }
    };
    window.addEventListener("cutgraph:select-overlay", onSelectOverlay);
    window.addEventListener("cutgraph:edit-overlay", onEditOverlayOpenInspector);
    return () => {
      window.removeEventListener("cutgraph:select-overlay", onSelectOverlay);
      window.removeEventListener("cutgraph:edit-overlay", onEditOverlayOpenInspector);
    };
  }, [selectWideRightTab, selectCompactTab]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const layoutMode: "wide" | "medium" | "compact" =
    viewportWidth >= 1160 ? "wide" : viewportWidth >= 760 ? "medium" : "compact";

  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [pendingMediaUploads, setPendingMediaUploads] = useState<PendingMediaUpload[]>([]);
  const [sessionMemory, setSessionMemory] = useState<SessionMemory>(() => createEmptySessionMemory());
  const sessionMemoryRef = useRef<SessionMemory>(sessionMemory);
  sessionMemoryRef.current = sessionMemory;
  const chatHydratedDirRef = useRef<string>("");
  const switchSeqRef = useRef(0);

  projectRef.current = project;
  messagesRef.current = messages;
  busyRef.current = busy;

  const pushMsg = useCallback(
    (
      role: AgentMessage["role"],
      content: string,
      steps?: string[],
      extra?: Pick<
        AgentMessage,
        | "thinking"
        | "clarify"
        | "proposal"
        | "attachments"
        | "visual_review"
        | "review_history"
        | "review_prompt"
        | "edited_visual"
        | "highlights"
        | "sourced_resources"
        | "resource_picker"
      >
    ) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now()}-${Math.random()}`,
          role,
          content,
          timestamp: Date.now(),
          steps,
          ...extra,
        },
      ]);
    },
    []
  );

  // Auto-check AI endpoint, connectors & auto-load benchmark project if available
  useEffect(() => {
    let cancelled = false;
    setObservedModel(null);
    void listOpenAiModels(aiConfig).then((list) => {
      if (cancelled) return;
      setAvailableModels(list);
      setAiConnected(list.length > 0);
    });
    return () => {
      cancelled = true;
    };
  }, [aiConfig]);

  // Capture the exact resolved model returned by the API on Director chat completions
  useEffect(() => {
    const targetBase = aiConfig.baseUrl.trim() ? normalizeBaseUrl(aiConfig.baseUrl) : "";
    return subscribeObservedModel((evt) => {
      if (evt.isOverride) return;
      if (targetBase && evt.baseUrl !== targetBase) return;
      if (evt.resolvedModel) {
        setObservedModel(evt.resolvedModel);
      }
    });
  }, [aiConfig.baseUrl]);

  // Hydrate unified user settings (~/.cutgraph/settings.json) once on mount
  useEffect(() => {
    void getStudioSettings()
      .then((res) => {
        if (res.settingsPath) setSettingsPath(res.settingsPath);
        if (res.user) {
          const clean = sanitizeAppSettings(res.user);
          setAppSettings(clean);
          setAutonomy(clean.director.defaultMode);
          setSkill(clean.director.defaultSkill);
          syncSettingsToLocalStorage(clean);
        }
      })
      .catch(() => {});
  }, []);

  // Load per-project settings override (<project>.vproj/settings.json) whenever active project changes
  useEffect(() => {
    const pdir = project?.project_dir;
    if (!pdir) {
      setProjectSettingsOverride({});
      setProjectSettingsPath("");
      return;
    }
    void getStudioSettings(pdir)
      .then((res) => {
        setProjectSettingsPath(res.projectSettingsPath || `${pdir}/settings.json`);
        setProjectSettingsOverride(
          res.project ? sanitizeProjectSettingsOverride(res.project) : {}
        );
      })
      .catch(() => {
        setProjectSettingsOverride({});
      });
  }, [project?.project_dir]);

  // Load per-project persistent chat history (chat_history.json) & auto-compacted SessionMemory (session_memory.json)
  useEffect(() => {
    const pdir = project?.project_dir;
    chatHydratedDirRef.current = "";
    if (!pdir) {
      setMessages([]);
      setSessionMemory(createEmptySessionMemory());
      return;
    }
    let cancelled = false;
    setMessages([]);
    setSessionMemory(createEmptySessionMemory());
    void loadProjectWorkspaceState(pdir).then((state) => {
      if (cancelled) return;
      setMessages(state.messages);
      setSessionMemory(state.sessionMemory);
      sessionMemoryRef.current = state.sessionMemory;
      chatHydratedDirRef.current = pdir;
    });
    return () => {
      cancelled = true;
    };
  }, [project?.project_dir]);

  // Auto-persist chat history for the active project whenever messages change
  useEffect(() => {
    const pdir = project?.project_dir;
    if (!pdir || chatHydratedDirRef.current !== pdir) return;
    const timer = window.setTimeout(() => {
      if (chatHydratedDirRef.current === pdir) {
        void saveProjectWorkspaceState(pdir, { messages });
      }
    }, 320);
    return () => window.clearTimeout(timer);
  }, [messages, project?.project_dir]);

  const persistSessionMemory = useCallback((nextMem: SessionMemory) => {
    setSessionMemory(nextMem);
    sessionMemoryRef.current = nextMem;
    const curProj = projectRef.current;
    if (curProj?.project_dir) {
      void saveProjectWorkspaceState(curProj.project_dir, {
        sessionMemory: nextMem,
        memory: renderSessionMemoryMarkdown(nextMem, curProj.name),
      });
    }
  }, []);

  useEffect(() => {
    void listConnectors().then(setConnectors).catch(() => {});
  }, []);

  const refreshAvailableProjects = useCallback(() => {
    void getHealth()
      .then((h) => {
        setBackendError(null);
        setFfmpegMissing(h.ffmpegAvailable === false);
        if (h.projects) setAvailableProjects(h.projects);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onFocus = () => refreshAvailableProjects();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshAvailableProjects]);

  const checkStudioHealth = useCallback(async (isInitialBoot = false) => {
    if (!isInitialBoot) setRetryingHealth(true);
    try {
      const h = await getHealth();
      setBackendError(null);
      setBackendBannerDismissed(false);
      setFfmpegMissing(h.ffmpegAvailable === false);
      if (h.ffmpegAvailable !== false) {
        setFfmpegBannerDismissed(false);
      }
      if (h.projects) setAvailableProjects(h.projects);
      setGalleryLoading(false);

      if (isInitialBoot) {
        const params = (() => {
          try {
            return new URLSearchParams(window.location.search);
          } catch {
            return new URLSearchParams();
          }
        })();
        const requestedProject = params.get("project");
        const openEditorDirect = params.get("view") === "editor" || Boolean(requestedProject);
        if (openEditorDirect) {
          const lastDir = readStorageWithLegacyFallback("lastProjectDir") || "";
          const listedDirs = new Set((h.projects ?? []).map((p) => p.projectDir));
          const initialDir =
            (requestedProject && listedDirs.has(requestedProject) ? requestedProject : null) ??
            (lastDir && listedDirs.has(lastDir) ? lastDir : null) ??
            h.defaultProjectDir ??
            h.projects?.[0]?.projectDir ??
            null;
          if (initialDir) {
            const loaded = normalizeProjectDetachedAudioTracks(await loadProject(initialDir));
            projectRef.current = loaded;
            setProject(loaded);
            setLastActiveProjectDir(initialDir);
            setStudioView("editor");
          }
        }
      }
    } catch (err) {
      setBackendError(
        err instanceof Error ? err.message : "Could not connect to the local OpenVideo backend."
      );
      setBackendBannerDismissed(false);
      setGalleryLoading(false);
    } finally {
      if (!isInitialBoot) setRetryingHealth(false);
    }
  }, []);

  useEffect(() => {
    void checkStudioHealth(true);
  }, [checkStudioHealth]);

  const projectSaverRef = useRef<SerializedProjectSaver | null>(null);
  if (!projectSaverRef.current) {
    projectSaverRef.current = createSerializedProjectSaver(saveProject, (err) => {
      flashToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`, {
        durationMs: 3800,
        tone: "error",
      });
    });
  }

  const persistProject = useCallback(
    async (
      next: Project,
      recordUndo = true,
      opts?: { coalesceKey?: string }
    ): Promise<boolean> => {
      const prev = projectRef.current;
      if (recordUndo && prev) {
        projectHistory.pushUndoSnapshot(
          prev,
          opts?.coalesceKey ? { coalesceKey: opts.coalesceKey } : undefined
        );
      }
      projectRef.current = next;
      setProject(next);
      return projectSaverRef.current!.enqueue(next, {
        debounceMs: opts?.coalesceKey ? 260 : 0,
      });
    },
    [projectHistory.pushUndoSnapshot]
  );

  const handleUndo = useCallback((): boolean => {
    const previous = projectHistory.popUndo(projectRef.current);
    if (!previous) return false;
    void persistProject(previous, false);
    return true;
  }, [projectHistory.popUndo, persistProject]);

  const handleRedo = useCallback((): boolean => {
    const nextProj = projectHistory.popRedo(projectRef.current);
    if (!nextProj) return false;
    void persistProject(nextProj, false);
    return true;
  }, [projectHistory.popRedo, persistProject]);

  const activeBaseTimeline = project ? project.branches[project.active_branch] ?? null : null;

  // Materialized timeline for preview & transport: shows either Before (base) or After (with pending diff hunks)
  const displayTimeline = useMemo(() => {
    if (!activeBaseTimeline) return null;
    if (!project?.pending_diff) return activeBaseTimeline;
    if (diffPreviewMode === "before") return activeBaseTimeline;
    return materializeDiff(activeBaseTimeline, project.pending_diff, true);
  }, [activeBaseTimeline, project?.pending_diff, diffPreviewMode]);

  const isTrackLocked = (tl: Timeline | null | undefined, trackKey: string): boolean =>
    Boolean(tl?.track_states?.[trackKey]?.locked);

  const resetProjectSessionState = useCallback(
    (nextProjectDir: string) => {
      void projectSaverRef.current?.flush();
      abortRef.current?.abort();
      chatHydratedDirRef.current = "";
      setIsPlaying(false);
      setPlaybackRate(1);
      setCurrentTime(0);
      setSelectedClipId(null);
      selectedOverlayIdRef.current = null;
      setSelectedOverlayId(null);
      setSelectedAudioId(null);
      setPinnedTargets([]);
      setQueuedPrompts([]);
      setVlmCritique(null);
      setMessages([]);
      projectHistory.resetHistory(nextProjectDir);
    },
    [projectHistory.resetHistory]
  );

  const focusComposerWithContext = useCallback(() => {
    selectWideRightTab("agent");
    if (layoutMode === "compact") selectCompactTab("agent");
    let mention: string | undefined;
    let toastLabel = "Focused AI Agent (⌘K)";
    const curProj = projectRef.current;
    const tl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
    const selClip =
      selectedClipId && tl
        ? tl.video_clips.find((c) => c.id === selectedClipId) ?? null
        : null;
    const selOverlay =
      !selClip && selectedOverlayIdRef.current && tl
        ? tl.overlays.find((o) => o.id === selectedOverlayIdRef.current) ?? null
        : null;
    if (selClip) {
      mention = `@${selClip.id}`;
      toastLabel = `Editing ${selClip.label || selClip.id} (${formatMentionTime(selClip.timeline_start)}–${formatMentionTime(selClip.timeline_start + selClip.duration)}) in AI Agent (⌘K)`;
    } else if (selOverlay) {
      mention = `@${selOverlay.id}`;
      const ovLabel = selOverlay.text?.trim() || selOverlay.kind.replace(/_/g, " ");
      toastLabel = `Editing ${ovLabel} (${formatMentionTime(selOverlay.timeline_start)}) in AI Agent (⌘K)`;
    } else if (tl && (tl.video_clips.length > 0 || tl.overlays.length > 0)) {
      const tStr = formatMentionTime(currentTimeRef.current);
      mention = `@${tStr}`;
      toastLabel = `Editing at ${tStr} in AI Agent (⌘K)`;
    }
    requestAnimationFrame(() => {
      window.dispatchEvent(
        new CustomEvent("openvideo:focus-composer", {
          detail: mention ? { mention, dedupe: true } : undefined,
        })
      );
    });
    flashToast(toastLabel);
  }, [layoutMode, selectedClipId, flashToast, selectWideRightTab, selectCompactTab]);

  const handleDuplicateOverlay = useCallback(
    (overlayId: string): boolean => {
      const curProj = projectRef.current;
      const baseTl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
      if (!curProj || !baseTl) return false;
      const effectiveTl = curProj.pending_diff
        ? materializeDiff(baseTl, curProj.pending_diff, true)
        : baseTl;
      const src = effectiveTl.overlays.find((o) => o.id === overlayId);
      if (!src) return false;
      const dupId = `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      void persistProject({
        ...curProj,
        pending_diff: null,
        branches: {
          ...curProj.branches,
          [curProj.active_branch]: {
            ...effectiveTl,
            overlays: [
              ...effectiveTl.overlays,
              {
                ...src,
                id: dupId,
                timeline_start:
                  Math.round((src.timeline_start + Math.min(1.5, src.duration)) * 10) / 10,
              },
            ],
          },
        },
      });
      window.dispatchEvent(new CustomEvent("cutgraph:select-overlay", { detail: dupId }));
      flashToast("Duplicated graphic (⌘D)");
      return true;
    },
    [persistProject, flashToast]
  );

  const handleSplitAtPlayhead = useCallback((): "split" | "locked" | "none" => {
    if (!project || !activeBaseTimeline) return "none";
    const effectiveTl = project.pending_diff
      ? materializeDiff(activeBaseTimeline, project.pending_diff, true)
      : activeBaseTimeline;
    if (isTrackLocked(effectiveTl, "V1")) {
      flashToast("Track V1 is locked — right-click V1 header to unlock");
      return "locked";
    }
    const split = splitClipAtTime(effectiveTl, currentTimeRef.current, project.assets);
    if (!split) return "none";
    void persistProject({
      ...project,
      pending_diff: null,
      branches: { ...project.branches, [project.active_branch]: split },
    });
    return "split";
  }, [project, activeBaseTimeline, persistProject, flashToast]);

  const handleDetachAudio = useCallback(
    (explicitClipId?: string): boolean => {
      const curProj = projectRef.current;
      const baseTl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
      if (!curProj || !baseTl) return false;
      const effectiveTl = curProj.pending_diff
        ? materializeDiff(baseTl, curProj.pending_diff, true)
        : baseTl;

      let targetId = explicitClipId ?? selectedClipId;
      if (!targetId) {
        const t = currentTimeRef.current;
        const underPlayhead = effectiveTl.video_clips.find(
          (c) => t >= c.timeline_start && t <= c.timeline_start + c.duration
        );
        targetId = underPlayhead?.id ?? null;
      }
      if (!targetId) {
        flashToast("Select a video clip with audio to detach (⌥⌘B)");
        return false;
      }
      const targetClip = effectiveTl.video_clips.find((c) => c.id === targetId);
      if (targetClip && isTrackLocked(effectiveTl, `V${targetClip.track}`)) {
        flashToast(`Track V${targetClip.track} is locked — unlock header to detach audio`);
        return false;
      }
      const res = detachAudioFromClip(effectiveTl, targetId, curProj.assets);
      if (!res) {
        flashToast("Selected clip has no embedded audio track to detach");
        return false;
      }
      void persistProject({
        ...curProj,
        pending_diff: null,
        branches: { ...curProj.branches, [curProj.active_branch]: res.timeline },
      });
      const a = curProj.assets.find((x) => x.id === res.audioClip.asset_id);
      flashToast(
        `Detached audio from ${a?.filename ?? res.audioClip.asset_id} to A${res.audioClip.track} (⌥⌘B · ⌘Z to undo)`
      );
      return true;
    },
    [selectedClipId, persistProject, flashToast]
  );

  // Pro NLE Global Keyboard Shortcuts (iMovie / FCPX / Premiere / CapCut muscle memory)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);

      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const domModalOpen = Boolean(document.querySelector('[aria-modal="true"]'));
      const anyModalOpen = Boolean(
        showUpdateModal ||
          showShortcutsModal ||
          showExportModal ||
          settingsModalTab ||
          showOpenModal ||
          connectorsModalTab ||
          domModalOpen
      );

      // Universal modal / overlay escape
      if (e.key === "Escape") {
        if (showUpdateModal) {
          if (updateState.phase !== "installing") setShowUpdateModal(false);
          return;
        }
        if (showShortcutsModal) {
          setShowShortcutsModal(false);
          return;
        }
        if (showExportModal) {
          setShowExportModal(false);
          return;
        }
        if (settingsModalTab) {
          // SettingsModal owns its own Escape handling (portaled dropdowns + unsaved-changes guard)
          return;
        }
        if (showOpenModal) {
          if (!busyRef.current) setShowOpenModal(false);
          return;
        }
        if (connectorsModalTab) {
          setConnectorsModalTab(null);
          return;
        }
        if (domModalOpen) {
          return;
        }
        if (pinnedTargetsRef.current.length > 0) {
          setPinnedTargets([]);
          return;
        }
        if (selectedClipId) {
          setSelectedClipId(null);
          return;
        }
        return;
      }

      // Block global playback, editing, and studio hotkeys while any modal dialog is open
      if (anyModalOpen) return;

      // Cmd/Ctrl+S: Save project explicitly (never open browser "Save Page As")
      if (mod && key === "s") {
        e.preventDefault();
        const latestProj = projectRef.current;
        if (latestProj) {
          void projectSaverRef.current!.enqueue(latestProj, { debounceMs: 0 }).then((ok) => {
            if (ok) flashToast("Project saved (⌘S)");
          });
        }
        return;
      }

      // Cmd/Ctrl+E: Open Export MP4 modal
      if (mod && key === "e" && !isInput) {
        e.preventDefault();
        if (
          exportBusyRef.current ||
          (project &&
            activeBaseTimeline &&
            (activeBaseTimeline.video_clips.length > 0 || activeBaseTimeline.overlays.length > 0))
        ) {
          const cur = projectRef.current;
          if (cur) {
            setExportJob((prev) => {
              if (prev.busy) return prev;
              if (prev.projectDir !== cur.project_dir) {
                return {
                  projectDir: cur.project_dir,
                  fileStem: defaultExportFileStem(cur.name),
                  crf: effectiveSettingsRef.current.studio.defaultExportCrf,
                  audioMasterLoudnorm: true,
                  busy: false,
                  startedAt: null,
                  liveProgress: null,
                  renderedPath: "",
                  xmlPath: "",
                  downloaded: false,
                  err: "",
                };
              }
              return {
                ...prev,
                fileStem: prev.fileStem || defaultExportFileStem(cur.name),
              };
            });
          }
          setShowExportModal(true);
        } else if ((project?.pending_diff?.hunks?.length ?? 0) > 0) {
          flashToast("Accept pending AI changes first to export");
        }
        return;
      }

      // Cmd/Ctrl+,: Toggle unified Studio Settings
      if (mod && e.key === ",") {
        e.preventDefault();
        setSettingsModalTab((prev) => (prev ? null : "ai"));
        return;
      }

      // Cmd/Ctrl+/: Toggle Keyboard Shortcuts
      if (mod && e.key === "/") {
        e.preventDefault();
        setShowShortcutsModal((v) => !v);
        return;
      }

      // When viewing the Projects Gallery, skip editor-specific timeline & playback hotkeys
      if (studioViewRef.current === "gallery") {
        if (!mod && !isInput && e.key === "?") {
          e.preventDefault();
          setShowShortcutsModal((v) => !v);
        }
        return;
      }

      // Cmd/Ctrl+1/2: Switch Timeline Views (Tracks / Transcript)
      if (mod && (e.key === "1" || e.key === "2")) {
        e.preventDefault();
        const mode = e.key === "1" ? "tracks" : "transcript";
        if (layoutMode === "compact") selectCompactTab("timeline");
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent("cutgraph:set-timeline-view", { detail: mode }));
        });
        return;
      }

      // Cmd/Ctrl+Z / Cmd+Shift+Z / Ctrl+Y: Undo / Redo
      if (mod && key === "z" && !isInput) {
        e.preventDefault();
        if (e.shiftKey) {
          if (handleRedo()) flashToast("Redid edit (⌘⇧Z)");
        } else {
          if (handleUndo()) flashToast("Undid edit (⌘Z)");
        }
        return;
      }
      if (mod && key === "y" && !isInput) {
        e.preventDefault();
        if (handleRedo()) flashToast("Redid edit");
        return;
      }

      // Cmd/Ctrl+I (Import Media) & Shift+Cmd/Ctrl+I (Import from Web)
      if (mod && !e.altKey && key === "i" && !isInput) {
        e.preventDefault();
        if (layoutMode === "medium") selectMediumRightTab("media");
        else if (layoutMode === "compact") selectCompactTab("media");
        const evt = e.shiftKey ? "cutgraph:open-web-import" : "cutgraph:import-media";
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent(evt));
        });
        return;
      }

      // Cmd/Ctrl+K: Focus the Video Agent chat composer with selected clip/overlay/playhead context
      if (mod && key === "k") {
        e.preventDefault();
        focusComposerWithContext();
        return;
      }

      if (isInput) return;

      // Option+Cmd+C: Copy Clip Attributes (color, LUT, opacity, stabilization)
      if (mod && e.altKey && (e.code === "KeyC" || key === "c") && selectedClipId && activeBaseTimeline) {
        const target = activeBaseTimeline.video_clips.find((c) => c.id === selectedClipId);
        if (target) {
          e.preventDefault();
          const copied = clipAttrs.copyFromClip(target);
          flashToast(`Copied look from ${copied.sourceLabel} (⌥⌘C)`);
        }
        return;
      }

      // Option+Cmd+V: Paste Clip Attributes onto selected clip
      if (mod && e.altKey && (e.code === "KeyV" || key === "v") && selectedClipId && project && activeBaseTimeline) {
        const targetClip = activeBaseTimeline.video_clips.find((c) => c.id === selectedClipId);
        if (targetClip && isTrackLocked(activeBaseTimeline, `V${targetClip.track}`)) {
          e.preventDefault();
          flashToast(`Track V${targetClip.track} is locked — unlock header to paste look`);
          return;
        }
        const applied = clipAttrs.applyToTimeline(activeBaseTimeline, [selectedClipId]);
        if (applied) {
          e.preventDefault();
          void persistProject({
            ...project,
            branches: { ...project.branches, [project.active_branch]: applied.next },
          });
          flashToast(`Pasted clip attributes onto ${applied.count} clip (⌥⌘V)`);
        }
        return;
      }

      // Option+Cmd+B / Alt+Ctrl+B: Detach Audio from selected video clip (iMovie / FCPX shortcut!)
      if (mod && e.altKey && (e.code === "KeyB" || key === "b")) {
        e.preventDefault();
        handleDetachAudio();
        return;
      }

      // Cmd/Ctrl+B or S: Blade / Split clip at playhead
      if ((mod && !e.altKey && (e.code === "KeyB" || key === "b")) || (!mod && !e.altKey && key === "s")) {
        e.preventDefault();
        const splitStatus = handleSplitAtPlayhead();
        if (splitStatus === "split") {
          flashToast(`Split clip at ${currentTimeRef.current.toFixed(1)}s`);
        } else if (splitStatus === "none") {
          flashToast("Move playhead inside a clip to split");
        }
        return;
      }

      // Cmd/Ctrl+D: Duplicate selected clip
      if (mod && key === "d" && selectedClipId && project && activeBaseTimeline) {
        e.preventDefault();
        const targetClip = activeBaseTimeline.video_clips.find((c) => c.id === selectedClipId);
        if (targetClip && isTrackLocked(activeBaseTimeline, `V${targetClip.track}`)) {
          flashToast(`Track V${targetClip.track} is locked — unlock header to duplicate`);
          return;
        }
        const duped = duplicateClipInTimeline(activeBaseTimeline, selectedClipId);
        void persistProject({
          ...project,
          branches: { ...project.branches, [project.active_branch]: duped },
        });
        flashToast("Duplicated clip (⌘D)");
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setShowShortcutsModal((v) => !v);
        return;
      }

      const transportTimeline = displayTimeline ?? activeBaseTimeline;
      const rawTotal = transportTimeline ? timelineDuration(transportTimeline) : 0;
      const total = Math.max(rawTotal, 1);
      const frameStep = 1 / Math.max(24, transportTimeline?.fps || 30);

      if (!mod && !e.altKey && e.code === "Space") {
        e.preventDefault();
        if (rawTotal <= 0 && !isPlayingRef.current) return;
        webAudioPreviewBus.unlock();
        playbackRateRef.current = 1;
        setPlaybackRate(1);
        const nextPlaying = !isPlayingRef.current;
        isPlayingRef.current = nextPlaying;
        setIsPlaying(nextPlaying);
      } else if (!mod && !e.altKey && key === "k") {
        e.preventDefault();
        playbackRateRef.current = 1;
        isPlayingRef.current = false;
        setPlaybackRate(1);
        setIsPlaying(false);
      } else if (!mod && !e.altKey && key === "j") {
        // Premiere/FCP/DaVinci J-K-L variable-speed reverse shuttle (−1× → −2× → −4×)
        e.preventDefault();
        if (rawTotal <= 0) return;
        webAudioPreviewBus.unlock();
        const curRate = playbackRateRef.current;
        if (isPlayingRef.current && curRate > 1) {
          const nextR = curRate >= 4 ? 2 : 1;
          playbackRateRef.current = nextR;
          setPlaybackRate(nextR);
          flashToast(`Shuttle ${nextR}× (J)`);
        } else {
          const nextR =
            !isPlayingRef.current || curRate >= 0
              ? -1
              : curRate === -1
              ? -2
              : -4;
          playbackRateRef.current = nextR;
          isPlayingRef.current = true;
          setPlaybackRate(nextR);
          setIsPlaying(true);
          flashToast(`Reverse ${Math.abs(nextR)}× (J)`);
        }
      } else if (!mod && !e.altKey && key === "l") {
        // Premiere/FCP/DaVinci J-K-L variable-speed forward shuttle (1× → 2× → 4×)
        e.preventDefault();
        if (rawTotal <= 0) return;
        webAudioPreviewBus.unlock();
        const curRate = playbackRateRef.current;
        if (!isPlayingRef.current || curRate < 0) {
          playbackRateRef.current = 1;
          isPlayingRef.current = true;
          setPlaybackRate(1);
          setIsPlaying(true);
          flashToast("Play 1× (L)");
        } else {
          const nextR = curRate < 2 ? 2 : 4;
          playbackRateRef.current = nextR;
          setPlaybackRate(nextR);
          flashToast(`Shuttle ${nextR}× (L)`);
        }
      } else if (e.key === "ArrowLeft" || e.key === ",") {
        e.preventDefault();
        handleUserSeek(Math.max(0, currentTimeRef.current - (e.shiftKey ? 1.0 : frameStep)));
      } else if (e.key === "ArrowRight" || e.key === ".") {
        e.preventDefault();
        handleUserSeek(Math.min(total, currentTimeRef.current + (e.shiftKey ? 1.0 : frameStep)));
      } else if (e.key === "ArrowUp") {
        // Jump to Previous Cut (iMovie / FCPX)
        e.preventDefault();
        const v1 = (transportTimeline?.video_clips ?? [])
          .filter((c) => c.track === 1)
          .sort((a, b) => a.timeline_start - b.timeline_start);
        const prev = [...v1].reverse().find((c) => c.timeline_start < currentTimeRef.current - 0.12);
        handleUserSeek(prev ? prev.timeline_start : 0);
      } else if (e.key === "ArrowDown") {
        // Jump to Next Cut (iMovie / FCPX)
        e.preventDefault();
        const v1 = (transportTimeline?.video_clips ?? [])
          .filter((c) => c.track === 1)
          .sort((a, b) => a.timeline_start - b.timeline_start);
        const next = v1.find((c) => c.timeline_start > currentTimeRef.current + 0.12);
        handleUserSeek(next ? next.timeline_start : total);
      } else if (e.key === "Home" || (!mod && e.key === "0")) {
        e.preventDefault();
        handleUserSeek(0);
        flashToast("Start (00:00.0)");
      } else if (e.key === "End") {
        e.preventDefault();
        handleUserSeek(total);
        flashToast(`End (${total.toFixed(1)}s)`);
      } else if (!mod && key === "m") {
        e.preventDefault();
        if (selectedClipId && project && activeBaseTimeline) {
          const targetClip = activeBaseTimeline.video_clips.find((c) => c.id === selectedClipId);
          if (targetClip) {
            if (isTrackLocked(activeBaseTimeline, `V${targetClip.track}`)) {
              flashToast(`Track V${targetClip.track} is locked — unlock header to mute`);
              return;
            }
            const nextVol = targetClip.volume > 0.05 ? 0 : 0.85;
            void persistProject({
              ...project,
              branches: {
                ...project.branches,
                [project.active_branch]: {
                  ...activeBaseTimeline,
                  video_clips: activeBaseTimeline.video_clips.map((c) =>
                    c.id === selectedClipId ? { ...c, volume: nextVol } : c
                  ),
                },
              },
            });
            flashToast(nextVol === 0 ? "Muted clip (M)" : "Unmuted clip (M)");
            return;
          }
        }
        const nowMuted = previewCanvasRef.current?.toggleMute();
        flashToast(nowMuted ? "Preview muted (M)" : "Preview unmuted (M)");
      } else if (!mod && (e.key === "[" || e.key === "]") && selectedClipId && project && activeBaseTimeline) {
        e.preventDefault();
        const targetClip = activeBaseTimeline.video_clips.find((c) => c.id === selectedClipId);
        if (targetClip && isTrackLocked(activeBaseTimeline, `V${targetClip.track}`)) {
          flashToast(`Track V${targetClip.track} is locked — unlock header to trim`);
          return;
        }
        const delta = e.key === "[" ? -0.2 : 0.2;
        void persistProject({
          ...project,
          branches: {
            ...project.branches,
            [project.active_branch]: repackV1Timeline({
              ...activeBaseTimeline,
              video_clips: activeBaseTimeline.video_clips.map((c) =>
                c.id === selectedClipId
                  ? { ...c, duration: Math.max(0.6, Math.round((c.duration + delta) * 10) / 10) }
                  : c
              ),
            }),
          },
        });
        flashToast(`Trimmed clip ${delta > 0 ? "+0.2s" : "−0.2s"}`);
      } else if (!mod && key === "t" && project && activeBaseTimeline) {
        e.preventDefault();
        const id = `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const tStart = Math.round(currentTimeRef.current * 10) / 10;
        void persistProject({
          ...project,
          branches: {
            ...project.branches,
            [project.active_branch]: {
              ...activeBaseTimeline,
              overlays: [
                ...activeBaseTimeline.overlays,
                {
                  id,
                  kind: "title",
                  text: "Your Title",
                  subtext: "",
                  timeline_start: tStart,
                  duration: 3.0,
                  x: 0.5,
                  y: 0.5,
                  font_size: 52,
                  color: "#ffffff",
                  bg_color: "rgba(10,14,22,0.65)",
                  animation: "slide_up",
                  accent_color: "#6c8cff",
                },
              ],
            },
          },
        });
        // Nudge playhead +0.45s inside the entrance animation so the new title is immediately visible on canvas!
        handleUserSeek(Math.round((tStart + 0.45) * 100) / 100);
        window.dispatchEvent(new CustomEvent("cutgraph:edit-overlay", { detail: id }));
        flashToast(`Added title at ${tStart.toFixed(1)}s (T)`);
      } else if ((e.key === "Delete" || e.key === "Backspace") && !e.defaultPrevented && selectedClipId && project && activeBaseTimeline) {
        const targetClip = activeBaseTimeline.video_clips.find((c) => c.id === selectedClipId);
        if (targetClip && activeBaseTimeline.track_states?.[`V${targetClip.track}`]?.locked) {
          e.preventDefault();
          flashToast(`Track V${targetClip.track} is locked — unlock header to delete`);
          return;
        }
        e.preventDefault();
        const idToRemove = selectedClipId;
        const doRipple = e.shiftKey ? true : rippleEnabled;
        setSelectedClipId(null);
        void persistProject({
          ...project,
          branches: {
            ...project.branches,
            [project.active_branch]: deleteClipsFromTimeline(activeBaseTimeline, [idToRemove], doRipple),
          },
        });
        flashToast(doRipple ? "Ripple-deleted clip" : "Lifted clip (gap preserved)");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleUndo,
    handleRedo,
    handleSplitAtPlayhead,
    handleDetachAudio,
    focusComposerWithContext,
    handleUserSeek,
    layoutMode,
    activeBaseTimeline,
    selectedClipId,
    project,
    persistProject,
    rippleEnabled,
    clipAttrs.copyFromClip,
    clipAttrs.applyToTimeline,
    showUpdateModal,
    updateState.phase,
    showShortcutsModal,
    showExportModal,
    settingsModalTab,
    showOpenModal,
    connectorsModalTab,
    activePin,
    flashToast,
    layoutMode,
    displayTimeline,
    selectMediumRightTab,
    selectCompactTab,
  ]);

  const handleSaveSettings = async (
    nextUser: AppSettings,
    nextProject?: ProjectSettingsOverride
  ) => {
    const cleanUser = sanitizeAppSettings(nextUser);
    const prevMode = appSettings.director.defaultMode;
    const prevSkill = appSettings.director.defaultSkill;
    const prevUpdateChannel = appSettings.updates.channel;
    setAppSettings(cleanUser);
    syncSettingsToLocalStorage(cleanUser);
    if (prevUpdateChannel !== cleanUser.updates.channel && updaterRef.current && isDesktopApp()) {
      void updaterRef.current.checkForUpdates({
        channel: cleanUser.updates.channel,
        silent: true,
        autoDownload: cleanUser.updates.autoDownload,
      });
    }
    if (cleanUser.director.defaultMode !== prevMode) {
      setAutonomy(cleanUser.director.defaultMode);
    }
    if (cleanUser.director.defaultSkill !== prevSkill) {
      setSkill(cleanUser.director.defaultSkill);
    }
    const pdir = projectRef.current?.project_dir;
    const cleanProj =
      nextProject !== undefined ? sanitizeProjectSettingsOverride(nextProject) : undefined;
    if (cleanProj !== undefined) {
      setProjectSettingsOverride(cleanProj);
    }
    try {
      const saved = await saveStudioSettings({
        user: cleanUser,
        ...(pdir && cleanProj !== undefined ? { projectDir: pdir, project: cleanProj } : {}),
      });
      if (saved.settingsPath) setSettingsPath(saved.settingsPath);
      if (saved.projectSettingsPath) setProjectSettingsPath(saved.projectSettingsPath);
      flashToast("✓ Settings saved");
    } catch {
      flashToast("✓ Settings saved locally");
    }
  };

  const handleCreateBlankProject = async (name: string) => {
    await projectSaverRef.current?.flush();
    setBusy(true);
    setBusyLabel("Creating blank studio project...");
    try {
      const eff = effectiveSettingsRef.current;
      const dims = canvasDimensionsForPreset(eff.studio.defaultCanvasPreset);
      const proj = await createBlankProject({
        name,
        width: dims.width,
        height: dims.height,
        fps: eff.studio.defaultFps,
      });
      resetProjectSessionState(proj.project_dir);
      projectRef.current = proj;
      setProject(proj);
      setLastActiveProjectDir(proj.project_dir);
      writeStorageKey("lastProjectDir", proj.project_dir);
      setStudioView("editor");
      setAvailableProjects((prev) => [
        {
          name: proj.name,
          projectDir: proj.project_dir,
          assetCount: 0,
          clipCount: 0,
          durationSec: 0,
          width: dims.width,
          height: dims.height,
          fps: eff.studio.defaultFps,
          branchCount: 1,
          updatedAt: Date.now(),
          thumbPath: null,
        },
        ...prev.filter((p) => p.projectDir !== proj.project_dir),
      ]);
      flashToast(`Created "${proj.name}"`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      flashToast(`Failed to create project: ${msg}`, { durationMs: 3800, tone: "error" });
      throw err;
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  };

  const handleIndexFolder = async (params: {
    rootDir: string;
    name?: string;
    minName?: string;
    maxFiles?: number;
  }) => {
    await projectSaverRef.current?.flush();
    setBusy(true);
    setBusyLabel("Indexing proxies, quality signals & scene clusters...");
    try {
      const eff = effectiveSettingsRef.current;
      const dims = canvasDimensionsForPreset(eff.studio.defaultCanvasPreset);
      const proj = await indexFolder({
        ...params,
        width: dims.width,
        height: dims.height,
        fps: eff.studio.defaultFps,
      });
      resetProjectSessionState(proj.project_dir);
      projectRef.current = proj;
      setProject(proj);
      setLastActiveProjectDir(proj.project_dir);
      writeStorageKey("lastProjectDir", proj.project_dir);
      setStudioView("editor");
      refreshAvailableProjects();
      const kept = proj.assets.filter((a) => a.kind !== "audio" && !a.signals.culled).length;
      const culled = proj.assets.filter((a) => a.kind !== "audio" && a.signals.culled).length;
      pushMsg(
        "assistant",
        `Indexed "${proj.name}": ${kept} sharp visual shots kept (${culled} blurry/duplicate frames safely culled).`,
        [
          "Click 'See Media' so I can visually caption your shots, or type a prompt to generate a Story Plan.",
        ]
      );
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  };

  const handleAddAudioUrl = async (url: string) => {
    if (!project) return;
    setBusyAudio(true);
    try {
      const added = await addAudioUrl(project.project_dir, url);
      const activeTl = project.branches[project.active_branch];
      let nextBranches = project.branches;
      let autoPlaced = false;
      if (activeTl && activeTl.audio_clips.length === 0) {
        const videoEnd = activeTl.video_clips
          .filter((c) => c.track === 1)
          .reduce((m, c) => Math.max(m, c.timeline_start + c.duration), 20);
        const targetDur =
          added.duration_sec > 0 ? Math.min(Math.max(videoEnd, 10), added.duration_sec) : Math.max(videoEnd, 10);
        nextBranches = {
          ...project.branches,
          [project.active_branch]: {
            ...activeTl,
            audio_clips: [
              {
                id: `au-${Date.now()}`,
                asset_id: added.id,
                track: 2,
                timeline_start: 0,
                duration: Math.round(targetDur * 10) / 10,
                source_in: 0,
                volume: 0.75,
                fade_in: 0.8,
                fade_out: 1.5,
                duck_under_speech: true,
              },
            ],
          },
        };
        autoPlaced = true;
      }
      const next: Project = {
        ...project,
        assets: [...project.assets, added],
        branches: nextBranches,
      };
      await persistProject(next);
      pushMsg(
        "assistant",
        `Added soundtrack "${added.filename}" (${Math.round(
          added.signals.bpm ?? 0
        )} BPM, ${added.signals.beats.length} detected beats)${autoPlaced ? " and placed it on A2." : "."}`
      );
      if (autoPlaced) flashToast(`Added "${added.filename}" to A2`);
    } catch (e) {
      pushMsg(
        "assistant",
        `Audio fetch error: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      setBusyAudio(false);
    }
  };

  const handleCritiqueCut = async () => {
    if (!project || !displayTimeline || !aiConnected) return;
    if (displayTimeline.video_clips.length === 0 && displayTimeline.overlays.length === 0) return;

    setBusy(true);
    startThinking("Capturing 4 composited preview frames...");
    try {
      const lastUserMsg = [...messagesRef.current]
        .reverse()
        .find((m) => m.role === "user")?.content;
      const moments = pickInspectionTimestamps(displayTimeline, project, project.pending_diff);
      const captured = previewCanvasRef.current
        ? await previewCanvasRef.current.captureCompositedStrip(displayTimeline, moments)
        : null;

      if (captured && captured.frames.length > 0) {
        stepThinking("Inspecting frames across 5 craft dimensions...", `${captured.frames.length} frames`);
        const report = await critiqueRenderedFrames(
          aiConfig,
          project,
          displayTimeline,
          captured.frames,
          lastUserMsg,
          1,
          undefined,
          captured.contactSheetDataUrl,
          formatSessionMemoryForPrompt(sessionMemoryRef.current)
        );
        if (report.issues.length > 0) {
          addThinkingReasoning(
            report.issues
              .slice(0, 3)
              .map((iss) => `[${iss.axis} @ ${iss.timestamp_sec.toFixed(1)}s] ${iss.observation}`)
              .join("\n")
          );
        }
        const trace = finalizeThinking(`${report.overall_score}/100`);
        pushMsg("assistant", report.summary, undefined, {
          thinking: trace,
          visual_review: report,
          review_history: [
            {
              pass: 1,
              overall_score: report.overall_score,
              verdict: report.verdict,
              top_fix: report.issues[0]?.observation,
            },
          ],
          review_prompt: lastUserMsg || `Elevate visual craft and polish of "${project.name}"`,
        });
        return;
      }

      const v1 = displayTimeline.video_clips
        .filter((c) => c.track === 1)
        .sort((a, b) => a.timeline_start - b.timeline_start);
      const pickIndices = Array.from(
        new Set([0, Math.floor(v1.length * 0.33), Math.floor(v1.length * 0.66), v1.length - 1])
      ).slice(0, 4);
      const frames: Array<{ timeSec: number; dataUrl: string; label?: string }> = [];
      for (const idx of pickIndices) {
        const clip = v1[idx];
        if (!clip) continue;
        const asset = project.assets.find((a) => a.id === clip.asset_id);
        if (!asset?.thumb_path) continue;
        const b64 = await readThumbBase64(asset.thumb_path);
        frames.push({
          timeSec: clip.timeline_start + clip.duration * 0.5,
          dataUrl: `data:image/jpeg;base64,${b64}`,
          label: clip.label || asset.filename,
        });
      }
      const review = await critiqueTimelineWithVlm(aiConfig, project, frames);
      setVlmCritique(review);
      pushMsg(
        "assistant",
        `Visual Review (${review.score}/100): ${review.improvements[0] ?? "Looking sharp!"}`
      );
    } catch (e) {
      pushMsg(
        "assistant",
        `Critique error: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      thinkingRef.current = null;
      setLiveThinking(null);
      setBusy(false);
      setBusyLabel("");
    }
  };

  /**
   * Unified Contact-Sheet Film Dailies Indexer:
   * - Videos: stitches 4–9 scene-cut keyframes into ONE crisp 1280px contact sheet per video (~6x cheaper & faster)
   *   and logs full Film Grammar (usability, editorial_role, shot_scale, camera_motion, hook_score, best_windows).
   * - Photos: batches thumbnails through captionMediaBatch with Film Grammar.
   * - Persists after each batch so large dumps (20–50+ files) are resumable and cached forever.
   */
  const runVisualDailiesIndexing = async (opts: {
    baseProject: Project;
    assetIds?: string[];
    includeKeyframes?: boolean;
    signal?: AbortSignal;
    onProgress?: (label: string) => void;
  }): Promise<{
    project: Project;
    captionedCount: number;
    keyframedVideosCount: number;
    summary: string;
  }> => {
    let latestProj = opts.baseProject;
    const allowed = opts.assetIds && opts.assetIds.length > 0 ? new Set(opts.assetIds) : null;
    const includeKeyframes = opts.includeKeyframes !== false;

    const unindexedVideos = latestProj.assets.filter(
      (a) =>
        a.kind === "video" &&
        !a.signals.culled &&
        needsVisualDailiesIndex(a) &&
        (!allowed || allowed.has(a.id))
    );
    const unindexedPhotos = latestProj.assets.filter(
      (a) =>
        a.kind === "photo" &&
        !a.signals.culled &&
        Boolean(a.thumb_path) &&
        needsVisualDailiesIndex(a) &&
        (!allowed || allowed.has(a.id))
    );

    let captionedCount = 0;
    let keyframedVideosCount = 0;

    // 1. Videos via labeled 1280px Contact Sheets (batched & persisted incrementally — zero 4-video cap!)
    const fallbackThumbVideos: MediaAsset[] = [];
    if (unindexedVideos.length > 0 && !opts.signal?.aborted) {
      const batchSize = 3;
      for (let i = 0; i < unindexedVideos.length; i += batchSize) {
        if (opts.signal?.aborted) break;
        const slice = unindexedVideos.slice(i, i + batchSize);
        opts.onProgress?.(
          `Screening video dailies ${i + 1}–${Math.min(i + slice.length, unindexedVideos.length)} of ${unindexedVideos.length}...`
        );
        const sheetInputs: Array<{
          asset: MediaAsset;
          contactSheetBase64: string;
          timestamps: number[];
        }> = [];
        for (const v of slice) {
          if (includeKeyframes) {
            try {
              const targetCount = v.duration_sec >= 40 ? 9 : v.duration_sec >= 12 ? 6 : 4;
              const cs = await buildAssetContactSheet({
                projectDir: latestProj.project_dir,
                assetId: v.id,
                count: targetCount,
              });
              if (cs.ok && cs.base64) {
                sheetInputs.push({
                  asset: v,
                  contactSheetBase64: cs.base64,
                  timestamps: cs.timestamps,
                });
                continue;
              }
            } catch {
              // fall back to thumbnail captioning below
            }
          }
          if (v.thumb_path) fallbackThumbVideos.push(v);
        }
        if (sheetInputs.length > 0 && !opts.signal?.aborted) {
          const results = await logVideoDailiesContactSheet(aiConfig, sheetInputs, 3);
          if (results.length > 0) {
            const resMap = new Map(results.map((r) => [r.id, r]));
            const mergeBase =
              projectRef.current?.project_dir === latestProj.project_dir
                ? projectRef.current
                : latestProj;
            latestProj = {
              ...mergeBase,
              assets: mergeBase.assets.map((a) => {
                const hit = resMap.get(a.id);
                return hit ? applyVisualDailiesToAsset(a, hit) : a;
              }),
            };
            captionedCount += results.length;
            keyframedVideosCount += results.length;
            await persistProject(latestProj, false);
          }
        }
      }
    }

    // 2. Photos + any fallback videos via Film-Grammar thumbnail batches (persisted per batch — zero 24-asset cap!)
    const thumbTargets = [...unindexedPhotos, ...fallbackThumbVideos];
    if (thumbTargets.length > 0 && !opts.signal?.aborted) {
      const batchSize = 6;
      for (let i = 0; i < thumbTargets.length; i += batchSize) {
        if (opts.signal?.aborted) break;
        const slice = thumbTargets.slice(i, i + batchSize);
        opts.onProgress?.(
          `Screening shot dailies ${i + 1}–${Math.min(i + slice.length, thumbTargets.length)} of ${thumbTargets.length}...`
        );
        const payloads = (
          await Promise.all(
            slice.map(async (asset) => {
              try {
                const thumbBase64 = await readThumbBase64(asset.thumb_path);
                return thumbBase64 ? { asset, thumbBase64 } : null;
              } catch {
                return null;
              }
            })
          )
        ).filter((x): x is { asset: MediaAsset; thumbBase64: string } => x !== null);
        if (payloads.length > 0 && !opts.signal?.aborted) {
          const captions = await captionMediaBatch(aiConfig, payloads, 6);
          if (captions.length > 0) {
            const capMap = new Map(captions.map((c) => [c.id, c]));
            latestProj = {
              ...latestProj,
              assets: latestProj.assets.map((a) => {
                const hit = capMap.get(a.id);
                return hit ? applyVisualDailiesToAsset(a, hit) : a;
              }),
            };
            captionedCount += captions.length;
            await persistProject(latestProj, false);
          }
        }
      }
    }

    // 3. Legacy videos already marked visually indexed but missing per-keyframe captions
    if (includeKeyframes && !opts.signal?.aborted) {
      const unloggedKeyframes = latestProj.assets.filter(
        (a) =>
          a.kind === "video" &&
          !a.signals.culled &&
          a.signals.visual_indexed === true &&
          Array.isArray(a.keyframes) &&
          a.keyframes.length > 0 &&
          a.keyframes.every((kf) => !kf.caption) &&
          (!a.signals.recommended_subclips || a.signals.recommended_subclips.length === 0) &&
          (!allowed || allowed.has(a.id))
      );
      if (unloggedKeyframes.length > 0) {
        opts.onProgress?.(`Logging keyframes across ${unloggedKeyframes.length} video(s)...`);
        const kfInputs = await Promise.all(
          unloggedKeyframes.slice(0, 6).map(async (v) => ({
            assetId: v.id,
            filename: v.filename,
            durationSec: v.duration_sec,
            frames: await Promise.all(
              (v.keyframes ?? [])
                .filter((kf) => Boolean(kf.thumb_path))
                .slice(0, 6)
                .map(async (kf) => ({
                  time: kf.time,
                  thumbBase64: await readThumbBase64(kf.thumb_path),
                }))
            ),
          }))
        );
        const kfResults = await captionVideoKeyframes(aiConfig, kfInputs);
        if (kfResults.length > 0 && !opts.signal?.aborted) {
          keyframedVideosCount += kfResults.length;
          const kfMap = new Map(kfResults.map((r) => [r.assetId, r.captions]));
          latestProj = {
            ...latestProj,
            assets: latestProj.assets.map((a) => {
              const caps = kfMap.get(a.id);
              if (!caps || !a.keyframes) return a;
              return {
                ...a,
                keyframes: a.keyframes.map((kf, idx) => ({
                  ...kf,
                  caption:
                    caps.find((c) => Math.abs(c.time - kf.time) < 0.8)?.caption ??
                    caps[idx]?.caption ??
                    kf.caption,
                })),
              };
            }),
          };
          await persistProject(latestProj, false);
        }
      }
    }

    const heroCount = latestProj.assets.filter((a) => a.signals.usability === "hero").length;
    const rejectCount = latestProj.assets.filter((a) => a.signals.usability === "reject").length;
    return {
      project: latestProj,
      captionedCount,
      keyframedVideosCount,
      summary:
        captionedCount === 0 && keyframedVideosCount === 0
          ? "All requested media assets were already visually indexed."
          : `Logged film dailies for ${captionedCount} shot(s) (${keyframedVideosCount} video contact sheet(s)${heroCount ? `, ${heroCount} hero` : ""}${rejectCount ? `, ${rejectCount} reject flagged` : ""}).`,
    };
  };

  const handleVisualIndex = async () => {
    if (!project || !aiConnected) return;
    const targets = project.assets.filter((a) => needsVisualDailiesIndex(a));
    if (targets.length === 0) {
      pushMsg("assistant", "All kept visual shots already have full film dailies!");
      return;
    }
    setBusy(true);
    setBusyLabel(`Screening ${targets.length} shots...`);
    try {
      const res = await runVisualDailiesIndexing({
        baseProject: project,
        includeKeyframes: true,
        onProgress: (lbl) => setBusyLabel(lbl),
      });
      pushMsg("assistant", `${res.summary} Ready to cut with full scene, shot-scale, and sub-clip awareness.`);
    } catch (e) {
      pushMsg(
        "assistant",
        `Visual indexing error: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  };

  const ensureProjectReady = useCallback(async (): Promise<Project | null> => {
    if (projectRef.current) return projectRef.current;
    try {
      const eff = effectiveSettingsRef.current;
      const preset = CANVAS_PRESETS[eff.studio.defaultCanvasPreset];
      const blank = await createBlankProject({
        name: "Untitled Cut",
        width: preset.width,
        height: preset.height,
        fps: eff.studio.defaultFps,
      });
      projectRef.current = blank;
      setProject(blank);
      setAvailableProjects((prev) => [
        { name: blank.name, projectDir: blank.project_dir, assetCount: 0 },
        ...prev.filter((p) => p.projectDir !== blank.project_dir),
      ]);
      return blank;
    } catch {
      return null;
    }
  }, []);

  const handleAttachFiles = useCallback(
    async (files: File[]): Promise<ChatAttachment[]> => {
      const curProj = await ensureProjectReady();
      const results: ChatAttachment[] = [];

      const readAsDataUrl = (file: File) =>
        new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result || ""));
          r.onerror = reject;
          r.readAsDataURL(file);
        });

      const readAsText = (file: File) =>
        new Promise<string>((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result || ""));
          r.onerror = () => resolve("");
          r.readAsText(file);
        });

      const downscaleImageToDataUrl = (file: File, maxDim = 1024): Promise<string | undefined> =>
        new Promise((resolve) => {
          if (/\.(heic|heif)$/i.test(file.name)) {
            resolve(undefined);
            return;
          }
          let settled = false;
          let objUrl = "";
          const done = (val?: string) => {
            if (settled) return;
            settled = true;
            if (objUrl) URL.revokeObjectURL(objUrl);
            resolve(val);
          };
          const timer = window.setTimeout(() => done(undefined), 3000);
          try {
            objUrl = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
              window.clearTimeout(timer);
              try {
                const nw = img.naturalWidth || 0;
                const nh = img.naturalHeight || 0;
                if (nw <= 0 || nh <= 0) {
                  done(undefined);
                  return;
                }
                const scale = Math.min(1, maxDim / Math.max(nw, nh));
                const tw = Math.max(1, Math.round(nw * scale));
                const th = Math.max(1, Math.round(nh * scale));
                const canvas = document.createElement("canvas");
                canvas.width = tw;
                canvas.height = th;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                  done(undefined);
                  return;
                }
                ctx.drawImage(img, 0, 0, tw, th);
                const keepPng =
                  (file.type === "image/png" || /\.png$/i.test(file.name)) &&
                  tw * th <= 512 * 512;
                done(
                  keepPng
                    ? canvas.toDataURL("image/png")
                    : canvas.toDataURL("image/jpeg", 0.82)
                );
              } catch {
                done(undefined);
              }
            };
            img.onerror = () => {
              window.clearTimeout(timer);
              done(undefined);
            };
            img.src = objUrl;
          } catch {
            window.clearTimeout(timer);
            done(undefined);
          }
        });

      const classifyPendingKind = (file: File): PendingMediaUpload["kind"] => {
        if (file.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(file.name)) {
          return "audio";
        }
        if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(file.name)) {
          return "photo";
        }
        if (file.type.startsWith("video/") || /\.(mp4|mov|m4v|mkv|webm)$/i.test(file.name)) {
          return "video";
        }
        return "data";
      };

      const captureVideoQuickThumb = (file: File): Promise<string | undefined> =>
        new Promise((resolve) => {
          let settled = false;
          let objUrl = "";
          const done = (val?: string) => {
            if (settled) return;
            settled = true;
            if (objUrl) URL.revokeObjectURL(objUrl);
            resolve(val);
          };
          const timer = window.setTimeout(() => done(undefined), 1500);
          try {
            objUrl = URL.createObjectURL(file);
            const video = document.createElement("video");
            video.muted = true;
            video.playsInline = true;
            video.preload = "auto";
            video.src = objUrl;
            video.load();
            const grab = () => {
              try {
                const vw = video.videoWidth || 320;
                const vh = video.videoHeight || 180;
                const tw = 240;
                const th = Math.max(90, Math.round((tw * vh) / Math.max(1, vw)));
                const c = document.createElement("canvas");
                c.width = tw;
                c.height = th;
                const ctx = c.getContext("2d");
                if (ctx) {
                  ctx.drawImage(video, 0, 0, tw, th);
                  const url = c.toDataURL("image/jpeg", 0.72);
                  window.clearTimeout(timer);
                  done(url);
                  return;
                }
              } catch {
                // fall through
              }
              window.clearTimeout(timer);
              done(undefined);
            };
            video.onloadedmetadata = () => {
              const target =
                Number.isFinite(video.duration) && video.duration > 0.3
                  ? Math.min(0.25, video.duration * 0.1)
                  : 0;
              if (target > 0) {
                video.currentTime = target;
              } else if (video.readyState >= 2) {
                grab();
              }
            };
            video.onseeked = grab;
            video.onloadeddata = () => {
              if (video.currentTime === 0) grab();
            };
            video.onerror = () => {
              window.clearTimeout(timer);
              done(undefined);
            };
          } catch {
            window.clearTimeout(timer);
            done(undefined);
          }
        });

      const batch = files.map((file, idx) => {
        const pendingKind = classifyPendingKind(file);
        const instantUrl =
          pendingKind === "photo" && !/\.(heic|heif)$/i.test(file.name)
            ? URL.createObjectURL(file)
            : undefined;
        return {
          file,
          pending: {
            id: `up-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
            filename: file.name,
            kind: pendingKind,
            previewUrl: instantUrl,
          } as PendingMediaUpload,
          revokeUrl: instantUrl,
        };
      });

      setPendingMediaUploads((prev) => [...prev, ...batch.map((b) => b.pending)]);

      // Non-blocking quick first-frame thumbnails for video files so each gray card shows its real frame immediately
      for (const item of batch) {
        if (item.pending.kind === "video") {
          void captureVideoQuickThumb(item.file).then((thumbDataUrl) => {
            if (!thumbDataUrl) return;
            setPendingMediaUploads((prev) =>
              prev.map((p) => (p.id === item.pending.id ? { ...p, previewUrl: thumbDataUrl } : p))
            );
          });
        }
      }

      const RAW_UPLOAD_THRESHOLD_BYTES = 2 * 1024 * 1024;
      const IMAGE_THUMB_DOWNSCALE_BYTES = 256 * 1024;

      for (const item of batch) {
        const f = item.file;
        try {
          const isImg =
            f.type.startsWith("image/") ||
            /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(f.name);
          const isMedia =
            f.type.startsWith("video/") ||
            f.type.startsWith("audio/") ||
            /\.(mp4|mov|m4v|mkv|webm|mp3|wav|m4a|aac|flac|ogg)$/i.test(f.name);
          const kind: ChatAttachment["kind"] = isImg
            ? "image"
            : isMedia
            ? "media"
            : "document";

          const useRawUpload =
            !isDesktopApp() && (isMedia || f.size > RAW_UPLOAD_THRESHOLD_BYTES);

          let rawDataUrl: string | undefined;
          let textContent: string | undefined;
          if (kind === "document" && !/\.pdf$/i.test(f.name)) {
            textContent = (await readAsText(f)).slice(0, 8000);
          }

          let assetId: string | undefined;
          if (!curProj?.project_dir) {
            flashToast(`Upload failed for ${f.name}: could not initialize project`, {
              durationMs: 4200,
              tone: "error",
            });
            if (isMedia) continue;
          } else {
            try {
              let uploaded: Awaited<ReturnType<typeof uploadProjectFile>>;
              if (useRawUpload) {
                uploaded = await uploadProjectFileRaw(curProj.project_dir, f);
              } else {
                rawDataUrl = await readAsDataUrl(f);
                const base64 = rawDataUrl.includes(",")
                  ? rawDataUrl.slice(rawDataUrl.indexOf(",") + 1)
                  : "";
                if (!base64) {
                  throw new Error("File is empty or unreadable");
                }
                uploaded = await uploadProjectFile({
                  projectDir: curProj.project_dir,
                  filename: f.name,
                  mimeType: f.type || "application/octet-stream",
                  base64,
                });
              }
              if (uploaded.project) {
                projectRef.current = uploaded.project;
                setProject(uploaded.project);
              }
              assetId = uploaded.asset?.id;
              if (!textContent && uploaded.textExcerpt) {
                textContent = uploaded.textExcerpt;
              }
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              flashToast(`Upload failed for ${f.name}: ${errMsg}`, {
                durationMs: 4200,
                tone: "error",
              });
              // Never push hollow assetId: undefined video/audio pills into chat when upload fails
              if (isMedia) continue;
            }
          }

          let previewDataUrl: string | undefined;
          if (isImg) {
            if (useRawUpload || f.size > IMAGE_THUMB_DOWNSCALE_BYTES) {
              previewDataUrl = await downscaleImageToDataUrl(f, 1024);
            }
            if (!previewDataUrl && f.size <= 512 * 1024) {
              previewDataUrl = rawDataUrl ?? (await readAsDataUrl(f).catch(() => undefined));
            }
          }

          if (isMedia && !assetId) {
            flashToast(`Upload failed for ${f.name}: no media asset was created`, {
              durationMs: 4200,
              tone: "error",
            });
            continue;
          }
          if (isImg && !assetId && !previewDataUrl) {
            continue;
          }

          results.push({
            id: `att-${Date.now()}-${Math.random()}`,
            name: f.name,
            mimeType: f.type || "application/octet-stream",
            kind,
            sizeBytes: f.size,
            dataUrl: isImg ? previewDataUrl : undefined,
            textContent,
            assetId,
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          flashToast(`Failed to attach ${f.name}: ${errMsg}`, {
            durationMs: 4200,
            tone: "error",
          });
        } finally {
          setPendingMediaUploads((prev) => prev.filter((p) => p.id !== item.pending.id));
          if (item.revokeUrl) URL.revokeObjectURL(item.revokeUrl);
        }
      }
      return results;
    },
    [ensureProjectReady, flashToast]
  );

  const capturePinnedFrameAttachments = useCallback(
    async (targetTimeline: Timeline, pins: PinnedTarget[]): Promise<ChatAttachment[]> => {
      if (!previewCanvasRef.current || pins.length === 0) return [];
      const sorted = [...pins].sort((a, b) => a.time - b.time);
      const groups: Array<{ timeSec: number; pins: PinnedTarget[] }> = [];
      for (const p of sorted) {
        const last = groups[groups.length - 1];
        if (last && Math.abs(p.time - last.timeSec) <= 0.15) {
          last.pins.push(p);
        } else {
          groups.push({ timeSec: p.time, pins: [p] });
        }
      }
      const capped = groups.slice(0, 6);
      const moments = capped.map((g) => ({
        timeSec: g.timeSec,
        label: `Pin ${g.pins.map((p) => p.index).join(",")} @ ${g.timeSec.toFixed(1)}s`,
      }));
      try {
        const { frames } = await previewCanvasRef.current.captureCompositedStrip(
          targetTimeline,
          moments
        );
        const out: ChatAttachment[] = [];
        for (let i = 0; i < Math.min(frames.length, capped.length); i++) {
          const frame = frames[i]!;
          const grp = capped[i]!;
          const annotatedUrl = await stampPinsOnImageDataUrl(frame.data_url, grp.pins);
          const pinNums = grp.pins.map((p) => p.index).join("_");
          out.push({
            id: `pin-frame-${Date.now()}-${i}`,
            name: `frame_${grp.timeSec.toFixed(1)}s_pin_${pinNums}.jpg`,
            mimeType: "image/jpeg",
            kind: "image",
            sizeBytes: Math.round((annotatedUrl.length * 3) / 4),
            dataUrl: annotatedUrl,
          });
        }
        return out;
      } catch {
        return [];
      }
    },
    [stampPinsOnImageDataUrl]
  );

  const executePromptNow = useCallback(
    async (
      prompt: string,
      forceExecute = false,
      attachments?: ChatAttachment[],
      autonomyOverride?: AutonomyMode
    ) => {
      const curProj = projectRef.current;
      if (!curProj) return;
      const curBaseTl = curProj.branches[curProj.active_branch] ?? null;
      const effectiveAutonomy = autonomyOverride ?? autonomy;

      // Snapshot & clear any canvas pins attached to this prompt right away
      const turnPins = pinnedTargetsRef.current;
      const turnPrimaryPin: SpatialPin | null = turnPins[0] ?? null;
      if (turnPins.length > 0) {
        setPinnedTargets([]);
      }

      pushMsg(
        "user",
        prompt,
        undefined,
        attachments && attachments.length > 0 ? { attachments } : undefined
      );

      if (!aiConnected) {
        pushMsg(
          "assistant",
          "**No AI model is connected yet.** Connect an OpenAI-compatible provider (Ollama, OpenAI, OpenRouter, or a local bridge) via **Connect AI** in the top bar or **Settings → AI** — your timeline was left untouched."
        );
        return;
      }

      busyRef.current = true;
      setBusy(true);
      startThinking(
        turnPins.length > 0
          ? `Capturing ${turnPins.length} pinned frame${turnPins.length === 1 ? "" : "s"}...`
          : "Thinking..."
      );
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const workingProjInit = curProj;
        {
          const effectiveAttachments: ChatAttachment[] = attachments ? [...attachments] : [];
          const sourcedResources: SourcedResourceSummary[] = [];
          const sourcingPolicy = effectiveSettingsRef.current.director.onlineSourcing;

          // Lightweight context serializer: auto-attach metadata & cover only if the user pasted a Bilibili / YouTube URL
          const refUrlMatch = prompt.match(
            /https?:\/\/(?:www\.)?(?:bilibili\.com\/video\/BV[A-Za-z0-9]+|b23\.tv\/[A-Za-z0-9]+|youtube\.com\/watch\?[^\s]+|youtu\.be\/[A-Za-z0-9_-]+)[^\s]*/i
          );
          if (refUrlMatch && !controller.signal.aborted) {
            try {
              stepThinking("Inspecting reference link...");
              const refInfo = await analyzeReferenceVideo(refUrlMatch[0]);
              if (refInfo.ok && refInfo.title) {
                const chapterStr =
                  refInfo.chapters && refInfo.chapters.length > 0
                    ? `\nChapters:\n${refInfo.chapters
                        .map(
                          (c, i) =>
                            `  ${i + 1}. ${c.title} (${Math.round(c.start_time)}s–${Math.round(
                              c.end_time
                            )}s)`
                        )
                        .join("\n")}`
                    : "";
                const refText = `REFERENCE VIDEO ANALYZED AUTOMATICALLY:\nURL: ${refInfo.url}\nTitle: ${refInfo.title}\nCreator: ${refInfo.uploader || "Unknown"}\nDuration: ${Math.round(refInfo.duration_sec || 0)}s\nTags: ${(refInfo.tags ?? []).join(", ")}${chapterStr}\nDescription:\n${refInfo.description || ""}`;
                effectiveAttachments.push({
                  id: `ref-meta-${Date.now()}`,
                  name: "reference_video_style.txt",
                  mimeType: "text/plain",
                  kind: "document",
                  sizeBytes: refText.length,
                  textContent: refText,
                });
                if (refInfo.thumbnailDataUrl) {
                  effectiveAttachments.push({
                    id: `ref-thumb-${Date.now()}`,
                    name: `${refInfo.title.slice(0, 32)}_cover.jpg`,
                    mimeType: "image/jpeg",
                    kind: "image",
                    sizeBytes: Math.round((refInfo.thumbnailDataUrl.length * 3) / 4),
                    dataUrl: refInfo.thumbnailDataUrl,
                  });
                }
              }
            } catch {
              // Non-fatal: continue normally
            }
          }

          const workingBaseTl = workingProjInit.branches[workingProjInit.active_branch] ?? curBaseTl!;
          const workingTl = workingProjInit.pending_diff
            ? materializeDiff(workingBaseTl, workingProjInit.pending_diff, true)
            : workingBaseTl;
          const total = timelineDuration(workingTl);

          // Set-of-Mark Pin Context Serialization: whenever canvas pins are attached,
          // render & stamp numbered target reticles directly onto captured frames for ALL turns (Q&A or edit).
          if (turnPins.length > 0 && !controller.signal.aborted) {
            const pinFrames = await capturePinnedFrameAttachments(workingTl, turnPins);
            effectiveAttachments.push(...pinFrames);
          }

          const pinNotes =
            turnPins.length > 0
              ? `[PINNED FRAME TARGETS REFERENCED BY USER — numbered hollow target reticles ("Pin 1", "Pin 2", ...) are drawn directly on the attached captured frames!]\n${turnPins
                  .map(
                    (p) =>
                      `- Pin ${p.index} at t=${p.time.toFixed(1)}s: normalized coordinates x=${p.x.toFixed(2)} (${Math.round(p.x * 100)}% from left), y=${p.y.toFixed(2)} (${Math.round(p.y * 100)}% from top)`
                  )
                  .join("\n")}`
              : "";
          const directorPrompt = [prompt, pinNotes].filter(Boolean).join("\n\n");

          stepThinking(forceExecute ? "Building approved cut..." : "Thinking...");

          // Exclude the just-pushed current user turn from history/compaction so the LLM sees
          // clean alternating turns ending with the assistant's previous reply (not a duplicate user turn!).
          const priorMessages =
            messagesRef.current.length > 0 &&
            messagesRef.current[messagesRef.current.length - 1]?.role === "user" &&
            messagesRef.current[messagesRef.current.length - 1]?.content === prompt
              ? messagesRef.current.slice(0, -1)
              : messagesRef.current;

          // Claude-Code-style Automatic Rolling Context Compaction:
          // When the uncompacted conversation grows long, compress older turns into structured SessionMemory
          // while keeping the latest verbatim turns intact!
          let activeSessionMem = sessionMemoryRef.current;
          const turnsToAutoCompact = selectMessagesForCompaction(
            priorMessages,
            activeSessionMem
          );
          if (turnsToAutoCompact.length > 0 && !controller.signal.aborted) {
            stepThinking(
              `Compacting ${turnsToAutoCompact.length} earlier turns into session memory...`
            );
            activeSessionMem = aiConnected
              ? await compactSessionMemory(
                  aiConfig,
                  activeSessionMem,
                  turnsToAutoCompact,
                  workingProjInit,
                  workingTl,
                  controller.signal
                )
              : mergeSessionMemoryDeterministic(
                  activeSessionMem,
                  turnsToAutoCompact,
                  workingProjInit,
                  workingTl
                );
            persistSessionMemory(activeSessionMem);
          }

          const sessionMemBlock = formatSessionMemoryForPrompt(activeSessionMem);
          const recentHistory = getActiveConversationHistory(
            priorMessages,
            activeSessionMem,
            8
          );
          const buildHostsForTurn = (projForHost: Project): DirectorHostHooks => ({
            captureFrames: previewCanvasRef.current
              ? async (tl, timestamps) => {
                  const cap = await previewCanvasRef.current!.captureCompositedStrip(
                    tl,
                    timestamps.map((t, i) => ({ timeSec: t, label: `Check #${i + 1}` }))
                  );
                  return cap.frames;
                }
              : undefined,
            indexProjectMedia: aiConnected
              ? async ({ assetIds, includeKeyframes = true }) =>
                  runVisualDailiesIndexing({
                    baseProject: projectRef.current ?? projForHost,
                    assetIds,
                    includeKeyframes,
                    signal: controller.signal,
                    onProgress: (lbl) => stepThinking(lbl),
                  })
              : undefined,
            inspectAssetFrames: async ({ assetId, startSec = 0, endSec = 0, count = 6 }) => {
              const curProj = projectRef.current ?? projForHost;
              const asset = curProj.assets.find((a) => a.id === assetId);
              if (!asset) return null;
              stepThinking(
                `Source Monitor: inspecting ${asset.id}${endSec > startSec ? ` (${startSec.toFixed(1)}s–${endSec.toFixed(1)}s)` : ""}...`
              );
              if (asset.kind === "photo") {
                const srcThumb = asset.thumb_path || asset.proxy_path;
                if (!srcThumb) return null;
                const b64 = await readThumbBase64(srcThumb);
                return {
                  dataUrl: `data:image/jpeg;base64,${b64}`,
                  timestamps: [0],
                  label: `Source Monitor: ${asset.id} (${asset.filename})`,
                };
              }
              const cs = await buildAssetContactSheet({
                projectDir: curProj.project_dir,
                assetId: asset.id,
                startSec,
                endSec,
                count,
              });
              if (!cs.ok || !cs.base64) return null;
              return {
                dataUrl: `data:image/jpeg;base64,${cs.base64}`,
                timestamps: cs.timestamps,
                label: `Source Monitor: ${asset.id} (${asset.filename}) [${cs.timestamps.map((t) => `${t.toFixed(1)}s`).join(", ")}]`,
              };
            },
            transcribeAssets: async ({ assetIds }) => {
              let curProj = projectRef.current ?? projForHost;
              const allowed = assetIds && assetIds.length > 0 ? new Set(assetIds) : null;
              const candidates = curProj.assets.filter((a) => {
                if (a.kind !== "video" && a.kind !== "audio") return false;
                if (!a.has_audio || a.signals.culled) return false;
                if (allowed) return allowed.has(a.id);
                if (a.signals.transcript && a.signals.transcript.trim().length > 0) return false;
                if (a.attribution && a.kind === "video") return false;
                return a.signals.audio_class === "speech" || a.signals.speech_segments.length > 0;
              });
              let transcribedCount = 0;
              for (let i = 0; i < candidates.length; i++) {
                if (controller.signal.aborted) break;
                const target = candidates[i]!;
                stepThinking(`Transcribing ${target.id} (${i + 1}/${candidates.length})...`);
                try {
                  const tr = await transcribeAsset({
                    projectDir: curProj.project_dir,
                    assetId: target.id,
                    openaiBaseUrl: aiConfig.baseUrl,
                    openaiApiKey: aiConfig.apiKey,
                    model: aiConfig.model,
                  });
                  if (tr.project) {
                    curProj = tr.project;
                    transcribedCount += 1;
                  }
                } catch {
                  // skip clips that fail transcription cleanly
                }
              }
              // Automatically detect repeated spoken takes across all transcribed clips
              const takeGroups = detectRepeatedTakeGroups(curProj.assets);
              if (takeGroups.size > 0) {
                curProj = {
                  ...curProj,
                  assets: curProj.assets.map((a) => {
                    const tg = takeGroups.get(a.id);
                    return tg ? { ...a, signals: { ...a.signals, take_group: tg } } : a;
                  }),
                };
              }
              if (transcribedCount > 0 || takeGroups.size > 0) {
                await persistProject(curProj, false);
              }
              return {
                project: curProj,
                transcribedCount,
                summary:
                  transcribedCount === 0
                    ? "No untranscribed speech clips found."
                    : `Transcribed ${transcribedCount} clip(s)${takeGroups.size > 0 ? ` and grouped ${takeGroups.size} repeated takes` : ""}.`,
              };
            },
            readDataAsset: async ({ assetId, startLine, limit, query, parseSubtitles }) => {
              const curProj = projectRef.current ?? projForHost;
              return readProjectDataAsset({
                projectDir: curProj.project_dir,
                assetId,
                startLine,
                limit,
                query,
                parseSubtitles,
              });
            },
            browseLocalFolder: async ({ dirPath }) => {
              stepThinking(`Browsing local folder ${dirPath}...`);
              return browseLocalFolder({ dirPath });
            },
            importLocalMedia: async ({ paths }) => {
              const curProj = projectRef.current ?? projForHost;
              stepThinking(`Importing ${paths.length} local file${paths.length === 1 ? "" : "s"}...`);
              const res = await importLocalMediaPaths({
                projectDir: curProj.project_dir,
                paths,
              });
              if (res.project) {
                await persistProject(res.project, false);
              }
              return res;
            },
            synthesizeVoiceover: async (voReq) => {
              const ttsCfg = getActiveTtsConfig(effectiveSettingsRef.current.audio);
              const resolvedVoice =
                voReq.voice && voReq.voice !== "auto"
                  ? voReq.voice
                  : ttsCfg.voice;
              const resolvedSpeed =
                typeof voReq.speed === "number" && voReq.speed !== 1.0
                  ? voReq.speed
                  : ttsCfg.speed;
              const ttsOut = await synthesizeVoiceover({
                projectDir: projForHost.project_dir,
                segments: voReq.segments,
                provider: ttsCfg.provider,
                baseUrl: ttsCfg.baseUrl,
                apiKey: ttsCfg.apiKey,
                model: ttsCfg.model,
                voice: resolvedVoice,
                style: ttsCfg.style,
                speed: resolvedSpeed,
              });
              if (!ttsOut.ok || !ttsOut.asset) return null;
              return {
                project: ttsOut.project,
                asset: ttsOut.asset,
                cues: ttsOut.cues ?? [],
                total_duration_sec: ttsOut.total_duration_sec,
              };
            },
            synthesizeSfx: async (sfxReq) => {
              const sfxOut = await synthesizeSfx({
                projectDir: projForHost.project_dir,
                name: sfxReq.name,
                durationSec: sfxReq.duration_sec,
                roomReverb: sfxReq.room_reverb,
                cues: sfxReq.cues as Parameters<typeof synthesizeSfx>[0]["cues"],
              });
              if (!sfxOut.ok || !sfxOut.asset) return null;
              return {
                project: sfxOut.project,
                asset: sfxOut.asset,
                duration_sec: sfxOut.duration_sec,
                cue_count: sfxOut.cue_count,
              };
            },
            scoutMedia:
              sourcingPolicy !== "local_only"
                ? async (tasks) => {
                    let latestProj = projForHost;
                    const imported: SourcedResourceSummary[] = [];
                    const notes: string[] = [];
                    const pexelsKey = effectiveSettingsRef.current.integrations.pexelsApiKey || "";
                    const pixabayKey = effectiveSettingsRef.current.integrations.pixabayApiKey || "";
                    for (const t of tasks) {
                      if (controller.signal.aborted) break;
                      try {
                        const searchRes = await searchOnlineResources({
                          kind: t.kind,
                          query: t.query,
                          orientation: t.orientation,
                          limit: 6,
                          pexelsKey,
                          pixabayKey,
                        });
                        if (searchRes.candidates.length === 0) {
                          notes.push(`No candidates found for "${t.query}".`);
                          continue;
                        }
                        const picked = await selectBestResourceCandidate(
                          aiConfig,
                          {
                            kind: t.kind,
                            query: t.query,
                            role: t.role,
                            targetSlot:
                              t.kind === "audio_bgm"
                                ? "soundtrack"
                                : t.kind === "audio_sfx"
                                ? "sfx"
                                : t.kind === "photo"
                                ? "photo_insert"
                                : "v1_broll",
                            orientation: t.orientation,
                          },
                          searchRes.candidates,
                          controller.signal
                        );
                        const tryOrder = picked
                          ? [picked.best, ...picked.alternates.slice(0, 2)]
                          : searchRes.candidates.slice(0, 3);
                        let importedResult: { ok: boolean; asset: MediaAsset; project: Project } | null = null;
                        let chosenCand = tryOrder[0]!;
                        let qcReason = picked?.reason ?? "Best match for role";
                        const rejectedIds = new Set<string>();

                        for (let ci = 0; ci < tryOrder.length; ci++) {
                          const cand = tryOrder[ci]!;
                          if (controller.signal.aborted) break;
                          stepThinking(`Scouting: downloading "${cand.title.slice(0, 30)}"...`);
                          try {
                            const attempt = await importOnlineResource({
                              projectDir: latestProj.project_dir,
                              url: cand.downloadUrl,
                              kind: cand.kind,
                              title: cand.title,
                              source: cand.source,
                              creator: cand.creator,
                              license: cand.license,
                              pageUrl: cand.pageUrl,
                              startSec: cand.clipStartSec,
                              endSec: cand.clipEndSec,
                            });

                            // VLM Watermark & Quality Gatekeeper (rejects VideoHive/Shutterstock/off-topic clips before keeping!)
                            if (
                              aiConnected &&
                              (attempt.asset.kind === "video" || attempt.asset.kind === "photo")
                            ) {
                              stepThinking(
                                `Checking "${cand.title.slice(0, 26)}" for watermarks & quality...`
                              );
                              const framePaths =
                                attempt.asset.kind === "video" &&
                                (attempt.asset.keyframes?.length ?? 0) > 0
                                  ? [
                                      attempt.asset.keyframes![0]!.thumb_path,
                                      attempt.asset.keyframes![
                                        Math.min(2, attempt.asset.keyframes!.length - 1)
                                      ]!.thumb_path,
                                    ].filter((p, idx, arr) => Boolean(p) && arr.indexOf(p) === idx)
                                  : attempt.asset.thumb_path
                                  ? [attempt.asset.thumb_path]
                                  : [];
                              const b64Frames = (
                                await Promise.all(
                                  framePaths.map((fp) => readThumbBase64(fp).catch(() => ""))
                                )
                              ).filter(Boolean);

                              const qc = await inspectSourcedAssetQuality(
                                aiConfig,
                                attempt.asset,
                                b64Frames,
                                t.role,
                                controller.signal
                              );
                              const hardFail =
                                qc.hasWatermark || !qc.matchesBrief || qc.qualityScore <= 4;
                              if (!qc.passed && (ci < tryOrder.length - 1 || hardFail)) {
                                addThinkingReasoning(
                                  `Rejected "${cand.title}" (${qc.hasWatermark ? "watermark detected: " : !qc.matchesBrief ? "off-topic: " : ""}${qc.reason})${ci < tryOrder.length - 1 ? " — trying next clean take." : " — skipped to keep Media Bin clean."}`
                                );
                                rejectedIds.add(cand.id);
                                try {
                                  const cleaned = await removeProjectAsset({
                                    projectDir: latestProj.project_dir,
                                    assetId: attempt.asset.id,
                                  });
                                  latestProj = cleaned.project;
                                } catch {
                                  // non-fatal cleanup
                                }
                                continue;
                              }
                              qcReason = qc.passed
                                ? `QC ${qc.qualityScore}/10 · ${qc.reason}`
                                : qc.reason;
                            }

                            importedResult = attempt;
                            chosenCand = cand;
                            break;
                          } catch {
                            // Try next alternate candidate
                          }
                        }

                        if (!importedResult?.asset) {
                          notes.push(`No clean watermark-free candidate passed QC for "${t.query}".`);
                          continue;
                        }
                        latestProj = importedResult.project;
                        await persistProject(latestProj, false);
                        const remainingAlts = searchRes.candidates
                          .filter((c) => c.id !== chosenCand.id && !rejectedIds.has(c.id))
                          .slice(0, 3);
                        imported.push({
                          assetId: importedResult.asset.id,
                          kind: chosenCand.kind,
                          role: t.role,
                          title: chosenCand.title,
                          source: chosenCand.source,
                          license: chosenCand.license,
                          reason: qcReason,
                          thumbnailUrl: chosenCand.thumbnailUrl,
                          durationSec: importedResult.asset.duration_sec,
                          alternates: remainingAlts,
                        });
                        notes.push(
                          `Imported ${importedResult.asset.id} (${importedResult.asset.kind}, ${importedResult.asset.duration_sec.toFixed(1)}s) for "${t.role}".`
                        );
                      } catch (err) {
                        notes.push(
                          `Scout failed for "${t.query}": ${err instanceof Error ? err.message : String(err)}`
                        );
                      }
                    }
                    return { project: latestProj, imported, notes };
                  }
                : undefined,
            mcpConnectors: connectors,
            callMcpTool: async (conn, toolName, args) => {
              const out = await callMcpToolApi({
                mcpUrl: conn.mcpUrl,
                toolName,
                args,
                authToken: conn.authToken,
              });
              if (!out.ok) throw new Error(out.error || `MCP tool ${toolName} failed`);
              return out.result;
            },
          });

          const res = await runDirectorAgentLoop(
            aiConfig,
            workingProjInit,
            directorPrompt,
            { start: 0, end: total },
            turnPrimaryPin,
            {
              skillId: skill,
              styleRules: [
                effectiveSettingsRef.current.effectiveStyleRules,
                sessionMemBlock,
                sourcingPolicy === "local_only"
                  ? "MEDIA POLICY: Local media only — never expect or reference external stock downloads; work exclusively with existing project assets and programmatic graphics."
                  : "",
              ]
                .filter(Boolean)
                .join("\n\n"),
              history: recentHistory,
              signal: controller.signal,
              autonomy: effectiveAutonomy,
              forceExecute: forceExecute || effectiveAutonomy === "autopilot",
              fullTimeline: true,
              attachments: effectiveAttachments,
              onReasoning: addThinkingReasoning,
              onTextDelta: setThinkingStreamText,
              onToolStep: (label, detail, status) => stepThinking(label, detail, status),
              hosts: buildHostsForTurn(workingProjInit),
            }
          );

          if (res.thought) addThinkingReasoning(res.thought);

          if (res.mode === "answer") {
            if (res.project && res.project !== workingProjInit) {
              await persistProject(res.project, false);
            }
            pushMsg("assistant", res.reply, undefined, {
              thinking: finalizeThinking("answered", res.usage),
            });
          } else if (res.mode === "clarify" && res.clarify) {
            pushMsg("assistant", res.reply, undefined, {
              thinking: finalizeThinking("confirming direction", res.usage),
              clarify: res.clarify,
            });
          } else if (res.mode === "propose" && res.proposal) {
            pushMsg("assistant", res.reply, undefined, {
              thinking: finalizeThinking("plan ready", res.usage),
              proposal: res.proposal,
            });
          } else {
            let finalRes = res;
            let workingProj: Project = res.project ?? workingProjInit;
            if (res.sourcedResources && res.sourcedResources.length > 0) {
              sourcedResources.push(...res.sourcedResources);
            }
            const effectiveBaseTl =
              workingProj.branches[workingProj.active_branch] ?? curBaseTl!;
            const lockedVoClip: AudioClip | null = res.lockedVo?.clip ?? null;
            const lockedVoCues = res.lockedVo?.cues ?? [];
            const lockedVoTotalSec = res.lockedVo?.totalSec ?? 0;
            let finalProj: Project = { ...workingProj, pending_diff: finalRes.diff };
            setDiffPreviewMode("after");
            await persistProject(finalProj);

            let finalReview: VisualReviewReport | undefined;
            const passHistory: VisualReviewPassSummary[] = [];

            // CLOSED-LOOP VISUAL SELF-CRITIQUE & AUTO-REFINEMENT (Render -> Watch -> Score -> Refine)
            const reviewMode = effectiveSettingsRef.current.director.autoReview;
            const reviewThreshold = effectiveSettingsRef.current.director.autoReviewThreshold;
            // When the user explicitly sent a manual "Fix these visual review issues:" turn, verify the result
            // once (report_only) instead of chaining another multi-pass auto-fix loop on top of their fix turn.
            const isManualVisualRefine = /^Fix these visual review issues:/i.test(prompt.trim());
            const effectiveReviewMode =
              isManualVisualRefine &&
              (reviewMode === "auto_fix" || reviewMode === "major_only")
                ? "report_only"
                : reviewMode;
            const mergeUsage = (
              a?: typeof finalRes.usage,
              b?: typeof finalRes.usage
            ): typeof finalRes.usage => {
              if (!a) return b;
              if (!b) return a;
              return {
                prompt_tokens: a.prompt_tokens + b.prompt_tokens,
                completion_tokens: a.completion_tokens + b.completion_tokens,
                total_tokens: a.total_tokens + b.total_tokens,
              };
            };
            let cumulativeUsage = finalRes.usage;
            const isVisualClipChange = (h: DiffHunk): boolean => {
              if (!h.before_clip || !h.after_clip) return true;
              const { volume: _bVol, ...bVis } = h.before_clip;
              const { volume: _aVol, ...aVis } = h.after_clip;
              return JSON.stringify(bVis) !== JSON.stringify(aVis);
            };
            const isVisualStyleChange = (h: DiffHunk): boolean => {
              const s = h.after_style;
              if (!s) return false;
              return (
                (s.width !== undefined && s.width !== effectiveBaseTl.width) ||
                (s.height !== undefined && s.height !== effectiveBaseTl.height) ||
                (s.color_look !== undefined && s.color_look !== effectiveBaseTl.color_look) ||
                (s.lut_preset !== undefined &&
                  (s.lut_preset || "none") !== (effectiveBaseTl.lut_preset || "none")) ||
                (s.lut_path !== undefined &&
                  (s.lut_path || "") !== (effectiveBaseTl.lut_path || "")) ||
                (s.letterbox !== undefined &&
                  Boolean(s.letterbox) !== Boolean(effectiveBaseTl.letterbox)) ||
                (s.vignette !== undefined &&
                  Boolean(s.vignette) !== Boolean(effectiveBaseTl.vignette)) ||
                (s.film_grain !== undefined &&
                  Math.abs((s.film_grain || 0) - (effectiveBaseTl.film_grain || 0)) > 0.01) ||
                (s.chapter_bar !== undefined &&
                  Boolean(s.chapter_bar) !== Boolean(effectiveBaseTl.chapter_bar))
              );
            };
            const hasVisualDiffChange = finalRes.diff.hunks.some((h) => {
              if (
                h.kind === "add_clip" ||
                h.kind === "remove_clip" ||
                h.kind === "add_overlay" ||
                h.kind === "remove_overlay"
              ) {
                return true;
              }
              if (h.kind === "modify_clip") return isVisualClipChange(h);
              if (h.kind === "modify_style") return isVisualStyleChange(h);
              return false;
            });
            const afterTl1 =
              finalRes.diff.hunks.length > 0
                ? materializeDiff(effectiveBaseTl, finalRes.diff, true)
                : effectiveBaseTl;
            const hasAudioMixAlert =
              finalRes.diff.hunks.length > 0 &&
              !hasVisualDiffChange &&
              auditAudioMix(afterTl1, finalProj.assets).length > 0;
            const wantsAutoReview =
              effectiveReviewMode === "auto_fix" ||
              effectiveReviewMode === "report_only" ||
              (effectiveReviewMode === "major_only" &&
                (isMajorVisualEdit(effectiveBaseTl, finalRes.diff) || hasAudioMixAlert));
            const allowAutoRefinePasses =
              effectiveReviewMode === "auto_fix" || effectiveReviewMode === "major_only";
            if (
              aiConnected &&
              wantsAutoReview &&
              finalRes.diff.hunks.length > 0 &&
              (hasVisualDiffChange || hasAudioMixAlert) &&
              previewCanvasRef.current &&
              !controller.signal.aborted
            ) {
              try {
                stepThinking("Rendering & reviewing preview frames...", `${finalRes.diff.hunks.length} edits`);
                const moments1 = pickInspectionTimestamps(afterTl1, finalProj, finalRes.diff);
                const cap1 = await previewCanvasRef.current.captureCompositedStrip(afterTl1, moments1);
                if (cap1.frames.length > 0 && !controller.signal.aborted) {
                  stepThinking("Visual Critic scoring framing, typography & craft...");
                  const rev1 = await critiqueRenderedFrames(
                    aiConfig,
                    finalProj,
                    afterTl1,
                    cap1.frames,
                    prompt,
                    1,
                    controller.signal,
                    cap1.contactSheetDataUrl,
                    sessionMemBlock
                  );
                  finalReview = rev1;
                  passHistory.push({
                    pass: 1,
                    overall_score: rev1.overall_score,
                    verdict: rev1.verdict,
                    top_fix: rev1.issues[0]?.observation,
                  });

                  // Multi-Pass Autonomous Reviewer Loop with Automatic Regression Rollback!
                  let bestRes = finalRes;
                  let bestProj = finalProj;
                  let bestReview = rev1;
                  let bestScore = rev1.overall_score;
                  let latestRev = rev1;
                  let latestSheet = cap1.contactSheetDataUrl;

                  for (let refPass = 2; refPass <= 3; refPass++) {
                    if (
                      !allowAutoRefinePasses ||
                      bestScore >= reviewThreshold ||
                      (latestRev.verdict !== "refine" && bestScore >= reviewThreshold) ||
                      latestRev.issues.length === 0 ||
                      controller.signal.aborted
                    ) {
                      break;
                    }
                    setBusyLabel(
                      `Pass ${refPass} Refine: Fixing visual issues (best so far: ${bestScore}/100)...`
                    );
                    const refinePrompt = buildRefinementInstruction(prompt, latestRev);
                    const frameAtts: ChatAttachment[] = [
                      {
                        id: `vr-p${refPass - 1}-sheet`,
                        name: `pass${refPass - 1}_rendered_contact_sheet.jpg`,
                        mimeType: "image/jpeg",
                        kind: "image",
                        sizeBytes: Math.round((latestSheet.length * 3) / 4),
                        dataUrl: latestSheet,
                      },
                    ];
                    try {
                      const refined = await runDirectorAgentLoop(
                        aiConfig,
                        bestProj,
                        refinePrompt,
                        { start: 0, end: total },
                        turnPrimaryPin,
                        {
                          skillId: skill,
                          styleRules: [
                            effectiveSettingsRef.current.effectiveStyleRules,
                            sessionMemBlock,
                          ]
                            .filter(Boolean)
                            .join("\n\n"),
                          history: recentHistory,
                          signal: controller.signal,
                          autonomy,
                          forceExecute: true,
                          fullTimeline: true,
                          attachments: frameAtts,
                          maxSteps: 5,
                          onToolStep: (label, detail, status) => stepThinking(label, detail, status),
                          hosts: buildHostsForTurn(bestProj),
                        }
                      );
                      cumulativeUsage = mergeUsage(cumulativeUsage, refined.usage);
                      if (refined.mode !== "edit" || refined.diff.hunks.length === 0) break;
                      // Keep synthesized A1 voiceover & measured subtitle cues locked across visual refinement passes!
                      let syncedRefined = refined;
                      if (lockedVoClip && lockedVoCues.length > 0) {
                        const nonVoAudio = refined.proposed.audio_clips.filter((a) => a.track !== 1);
                        const relockedTl = syncTimelineAndSubtitlesToVoiceover(
                          { ...refined.proposed, audio_clips: [lockedVoClip, ...nonVoAudio] },
                          lockedVoCues,
                          lockedVoTotalSec
                        );
                        syncedRefined = {
                          ...refined,
                          proposed: relockedTl,
                          diff: computeTimelineDiff(
                            `diff-ref-${refPass}-${Date.now()}`,
                            prompt,
                            effectiveBaseTl,
                            relockedTl
                          ),
                        };
                      }
                      const mergedAssetMap = new Map(workingProj.assets.map((a) => [a.id, a]));
                      for (const a of syncedRefined.project.assets) {
                        mergedAssetMap.set(a.id, a);
                      }
                      const candidateProj: Project = {
                        ...workingProj,
                        assets: Array.from(mergedAssetMap.values()),
                        pending_diff: syncedRefined.diff,
                      };
                      await persistProject(candidateProj, false);

                      setBusyLabel(`Pass ${refPass} Reviewer: Inspecting refined render...`);
                      const afterTlNext = materializeDiff(effectiveBaseTl, syncedRefined.diff, true);
                      const momentsNext = pickInspectionTimestamps(
                        afterTlNext,
                        candidateProj,
                        syncedRefined.diff
                      );
                      const capNext = await previewCanvasRef.current.captureCompositedStrip(
                        afterTlNext,
                        momentsNext
                      );
                      if (capNext.frames.length === 0 || controller.signal.aborted) break;
                      const revNext = await critiqueRenderedFrames(
                        aiConfig,
                        candidateProj,
                        afterTlNext,
                        capNext.frames,
                        prompt,
                        refPass,
                        controller.signal,
                        capNext.contactSheetDataUrl,
                        sessionMemBlock
                      );
                      const improved = revNext.overall_score > bestScore;
                      passHistory.push({
                        pass: refPass,
                        overall_score: revNext.overall_score,
                        verdict: revNext.verdict,
                        top_fix: revNext.issues[0]?.observation,
                        reverted: !improved,
                      });

                      if (!improved) {
                        // Automatic Reviewer Rollback: revert when Pass 2/3 regresses or yields +0 gain
                        // (also preserves Pass 1's written reply instead of overwriting it on a tie).
                        finalRes = bestRes;
                        finalProj = bestProj;
                        finalReview = bestReview;
                        await persistProject(bestProj, false);
                        break;
                      }

                      // Promote strictly improved candidate as new best cut, preserving a written reply
                      // if the refinement pass only produced a generic fallback string.
                      const preservedReply =
                        syncedRefined.replyIsFallback && !bestRes.replyIsFallback && bestRes.reply
                          ? bestRes.reply
                          : syncedRefined.reply;
                      bestRes = {
                        ...syncedRefined,
                        reply: preservedReply,
                        replyIsFallback:
                          syncedRefined.replyIsFallback && !bestRes.replyIsFallback
                            ? false
                            : syncedRefined.replyIsFallback,
                      };
                      bestProj = candidateProj;
                      bestReview = revNext;
                      bestScore = revNext.overall_score;
                      finalRes = bestRes;
                      finalProj = bestProj;
                      finalReview = bestReview;
                      latestRev = revNext;
                      latestSheet = capNext.contactSheetDataUrl;

                      if (bestScore >= Math.max(84, reviewThreshold)) break;
                    // Skip slow Pass 3 when Pass 2 already reached solid craft (>=68) or barely moved (<5 pts)
                    if (refPass === 2 && (bestScore >= 68 || bestScore - rev1.overall_score < 5)) break;
                    } catch (passErr) {
                      console.warn(`[Visual Self-Review] Pass ${refPass} skipped (keeping best ${bestScore}/100):`, passErr);
                      finalRes = bestRes;
                      finalProj = bestProj;
                      finalReview = bestReview;
                      await persistProject(bestProj, false);
                      break;
                    }
                  }
                }
              } catch (reviewErr) {
                console.warn("[Visual Self-Review] skipped:", reviewErr);
              }
            }

            const approvalPolicy = effectiveSettingsRef.current.director.editApproval;
            let autoAppliedEdits = false;
            if (approvalPolicy === "auto_apply" && finalRes.diff.hunks.length > 0) {
              const acceptedDiff = resolveAllHunks(finalRes.diff, "accepted");
              const committed = commitDiffToProject({
                ...finalProj,
                pending_diff: acceptedDiff,
              });
              finalProj = committed;
              // Do not push a second undo entry — line 2665 already captured the pre-edit snapshot so ⌘Z reverts cleanly in 1 step!
              await persistProject(committed, false);
              autoAppliedEdits = true;
            }

            const steps = [
              autoAppliedEdits
                ? `Auto-applied ${finalRes.diff.hunks.length} ${finalRes.diff.hunks.length === 1 ? "change" : "changes"} to timeline (⌘Z to undo).`
                : finalRes.diff.hunks.length > 0
                ? `${finalRes.diff.hunks.length} proposed ${finalRes.diff.hunks.length === 1 ? "change" : "changes"} ready — preview Before/After or click Apply All.`
                : finalRes.branchForked
                ? `Switched to new branch "${finalRes.branchForked}".`
                : `Completed ${finalRes.toolLog.length} tool step${finalRes.toolLog.length === 1 ? "" : "s"}.`,
            ];
            if (passHistory.length >= 2) {
              const revertedPass = passHistory.find((p) => p.reverted);
              const scoreChain = passHistory
                .map((p) => `Pass ${p.pass} (${p.overall_score}/100${p.reverted ? ", reverted" : ""})`)
                .join(" → ");
              steps.unshift(
                revertedPass
                  ? `Reviewer Agent compared passes: ${scoreChain} — kept stronger cut.`
                  : `Reviewer Agent verified & polished render: ${scoreChain}.`
              );
            } else if (finalReview) {
              steps.unshift(
                `Reviewer Agent watched ${finalReview.sampled_frames.length} rendered frames — Visual Craft Score: ${finalReview.overall_score}/100.`
              );
            }
            pushMsg("assistant", finalRes.reply, steps, {
              thinking: finalizeThinking(
                finalReview
                  ? `${finalReview.overall_score}/100`
                  : finalRes.toolLog.length > 0
                  ? `${finalRes.toolLog.length} tools · ${finalRes.diff.hunks.length} edits`
                  : `${finalRes.diff.hunks.length} edits`,
                cumulativeUsage
              ),
              visual_review: finalReview,
              review_history: passHistory.length > 0 ? passHistory : undefined,
              review_prompt: prompt,
              edited_visual: hasVisualDiffChange || undefined,
              highlights: finalRes.highlights,
              sourced_resources: sourcedResources.length > 0 ? sourcedResources : undefined,
            });
          }
        }
      } catch (e) {
        if (controller.signal.aborted || (e instanceof Error && e.name === "AbortError")) {
          if (!interruptedForSteerRef.current) {
            pushMsg("assistant", "Stopped current generation.");
          }
        } else {
          pushMsg(
            "assistant",
            `Agent error: ${e instanceof Error ? e.message : String(e)}`
          );
        }
      } finally {
        abortRef.current = null;
        busyRef.current = false;
        thinkingRef.current = null;
        setLiveThinking(null);
        setBusy(false);
        setBusyLabel("");
        const nextImmediate = pendingImmediatePromptRef.current;
        if (nextImmediate) {
          pendingImmediatePromptRef.current = null;
          interruptedForSteerRef.current = false;
          queueMicrotask(() => {
            void executePromptNow(
              nextImmediate.text,
              false,
              nextImmediate.attachments,
              nextImmediate.autonomyOverride
            );
          });
        } else {
          interruptedForSteerRef.current = false;
        }
      }
    },
    [
      aiConnected,
      aiConfig,
      skill,
      styleRules,
      autonomy,
      activePin,
      autoReview,
      connectors,
      persistProject,
      pushMsg,
      capturePinnedFrameAttachments,
    ]
  );

  // Queue runner: automatically runs the next queued follow-up on top of the latest state!
  useEffect(() => {
    if (busy || pendingImmediatePromptRef.current || queuedPrompts.length === 0) return;
    const [nextItem, ...rest] = queuedPrompts;
    if (!nextItem) return;
    setQueuedPrompts(rest);
    void executePromptNow(nextItem.text, false, nextItem.attachments);
  }, [busy, queuedPrompts, executePromptNow]);

  const handleSendPrompt = useCallback(
    async (
      prompt: string,
      attachments?: ChatAttachment[],
      autonomyOverride?: AutonomyMode,
      delivery: "send" | "queue" = "send"
    ) => {
      if (!projectRef.current) {
        try {
          const preset = CANVAS_PRESETS[effectiveSettingsRef.current.studio.defaultCanvasPreset];
          const blank = await createBlankProject({
            name: "Untitled Cut",
            width: preset.width,
            height: preset.height,
            fps: effectiveSettingsRef.current.studio.defaultFps,
          });
          projectRef.current = blank;
          setProject(blank);
          setAvailableProjects((prev) => [
            { name: blank.name, projectDir: blank.project_dir, assetCount: 0 },
            ...prev.filter((p) => p.projectDir !== blank.project_dir),
          ]);
        } catch (err) {
          flashToast(
            err instanceof Error ? `Could not start project: ${err.message}` : "Could not start project"
          );
          return;
        }
      }
      if (busyRef.current) {
        if (delivery === "queue") {
          setQueuedPrompts((q) => [
            ...q,
            { id: `q-${Date.now()}-${Math.random()}`, text: prompt, attachments },
          ]);
          return;
        }
        // Enter while busy: interrupt current in-flight generation and steer immediately!
        pendingImmediatePromptRef.current = {
          text: prompt,
          attachments,
          autonomyOverride,
        };
        interruptedForSteerRef.current = true;
        abortRef.current?.abort();
        return;
      }
      void executePromptNow(prompt, false, attachments, autonomyOverride);
    },
    [executePromptNow]
  );

  const handleCompactChat = useCallback(async () => {
    const turns = messagesRef.current.filter(
      (m) => m.id !== "welcome" && !m.id.startsWith("compact-")
    );
    if (turns.length === 0) {
      window.dispatchEvent(new CustomEvent("cutgraph:toast", { detail: "Chat is already compact" }));
      return;
    }
    const curProj = projectRef.current;
    const tl = displayTimeline;
    const toFold = selectMessagesForCompaction(messagesRef.current, sessionMemoryRef.current, {
      force: true,
      keepRecent: 2,
    });
    setBusy(true);
    setBusyLabel("Compacting conversation into session memory...");
    try {
      const nextMem =
        toFold.length > 0
          ? aiConnected
            ? await compactSessionMemory(aiConfig, sessionMemoryRef.current, toFold, curProj, tl)
            : mergeSessionMemoryDeterministic(sessionMemoryRef.current, toFold, curProj, tl)
          : sessionMemoryRef.current;
      persistSessionMemory(nextMem);

      const summarySteps = [
        ...(nextMem.creative_goal ? [`Goal: ${nextMem.creative_goal}`] : []),
        ...nextMem.user_corrections.slice(0, 3).map((c) => `Constraint: ${c}`),
        ...nextMem.key_decisions.slice(-3).map((d) => `Decision: ${d}`),
      ];
      const keptRecent = turns.slice(-2);
      const checkpoint: AgentMessage = {
        id: `compact-${Date.now()}`,
        role: "assistant",
        content: `Compacted ${nextMem.compacted_count} earlier messages into structured session memory. Timeline, assets, and your last ${keptRecent.length} turns are preserved.`,
        steps: summarySteps.length > 0 ? summarySteps : undefined,
        timestamp: Date.now(),
      };
      setMessages([checkpoint, ...keptRecent]);
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: `Compacted ${toFold.length || turns.length} messages into session memory`,
        })
      );
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  }, [aiConnected, aiConfig, displayTimeline, persistSessionMemory]);

  const handleClearChat = useCallback(() => {
    const emptyMem = createEmptySessionMemory();
    setMessages([]);
    setSessionMemory(emptyMem);
    sessionMemoryRef.current = emptyMem;
    setVlmCritique(null);
    const pdir = projectRef.current?.project_dir;
    if (pdir) {
      void saveProjectWorkspaceState(pdir, { messages: [], sessionMemory: emptyMem, memory: "" });
    }
    window.dispatchEvent(new CustomEvent("cutgraph:toast", { detail: "Chat cleared" }));
  }, []);

  const handleCreateNamedBranch = useCallback(
    (rawName?: string) => {
      const curProj = projectRef.current;
      if (!curProj) return;
      const cleaned = (rawName || "").trim().replace(/[^a-zA-Z0-9._-]+/g, "-");
      const existingCount = Object.keys(curProj.branches).length;
      const name = cleaned || `alt-${existingCount + 1}`;
      const isVertical = /9x16|9:16|vertical|shorts|reel/i.test(rawName || "");
      const branched = createTimelineBranch(
        curProj,
        name,
        isVertical ? { width: 1080, height: 1920 } : undefined
      );
      void persistProject(branched);
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: `Created branch "${name}"${isVertical ? " (9:16)" : ""}`,
        })
      );
    },
    [persistProject]
  );

  const handleRefineFromReview = useCallback(
    (report: VisualReviewReport, origPrompt?: string) => {
      const refinePrompt = buildRefinementInstruction(
        origPrompt || "Elevate visual polish and graphic quality",
        report
      );
      const frameAtts: ChatAttachment[] = report.sampled_frames.map((f, idx) => ({
        id: `vr-manual-${Date.now()}-${idx}`,
        name: `review_${f.label.replace(/\s+/g, "_")}_${f.timestamp_sec.toFixed(1)}s.jpg`,
        mimeType: "image/jpeg",
        kind: "image",
        sizeBytes: Math.round((f.data_url.length * 3) / 4),
        dataUrl: f.data_url,
      }));
      if (busyRef.current) {
        setQueuedPrompts((q) => [
          ...q,
          { id: `q-${Date.now()}`, text: refinePrompt, attachments: frameAtts },
        ]);
        return;
      }
      void executePromptNow(refinePrompt, true, frameAtts);
    },
    [executePromptNow]
  );

  const handleApproveProposal = useCallback(
    (messageId: string, executionPrompt: string) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId && m.proposal
            ? { ...m, proposal: { ...m.proposal, approved: true } }
            : m
        )
      );
      if (busyRef.current) {
        setQueuedPrompts((q) => [
          ...q,
          { id: `q-${Date.now()}-${Math.random()}`, text: `Approved plan — execute now: ${executionPrompt}` },
        ]);
        return;
      }
      void executePromptNow(`Approved plan — execute now: ${executionPrompt}`, true);
    },
    [executePromptNow]
  );

  const handleCancelCurrent = useCallback(() => {
    pendingImmediatePromptRef.current = null;
    interruptedForSteerRef.current = false;
    abortRef.current?.abort();
  }, []);

  const handleRemoveQueued = useCallback((id: string) => {
    setQueuedPrompts((q) => q.filter((item) => item.id !== id));
  }, []);

  const handleAssembleFromPlan = async () => {
    if (!project || !project.story_plan) return;
    setBusy(true);
    setBusyLabel("Assembling cut & alternate takes...");
    try {
      const res = aiConnected
        ? await assembleTimelineFromPlan(
            aiConfig,
            project,
            project.story_plan,
            project.story_plan.logline,
            undefined,
            styleRules
          )
        : buildDeterministicCut(project, project.story_plan);

      const next: Project = {
        ...project,
        pending_diff: res.diff,
        duel_cards: res.duelCards,
      };
      setDiffPreviewMode("after");
      await persistProject(next);
      pushMsg(
        "assistant",
        `Assembled ${res.proposed.video_clips.length} clips (${res.diff.hunks.length} changes)${res.duelCards.length > 0 ? ` and ${res.duelCards.length} alternate takes` : ""}. Preview Before/After, then click Apply All.`
      );
    } catch (e) {
      pushMsg(
        "assistant",
        `Assembly error: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  };

  const handleResolveHunk = async (hunkId: string, status: "accepted" | "rejected") => {
    if (!project?.pending_diff) return;
    const updatedDiff = setHunkStatus(project.pending_diff, hunkId, status);
    const anyPending = updatedDiff.hunks.some((h) => h.status === "pending");
    const next = anyPending
      ? { ...project, pending_diff: updatedDiff }
      : commitDiffToProject({ ...project, pending_diff: updatedDiff });
    await persistProject(next);
  };

  const handleResolveHunkBatch = async (hunkIds: string[], status: "accepted" | "rejected") => {
    if (!project?.pending_diff || hunkIds.length === 0) return;
    let updatedDiff = project.pending_diff;
    for (const id of hunkIds) {
      updatedDiff = setHunkStatus(updatedDiff, id, status);
    }
    const anyPending = updatedDiff.hunks.some((h) => h.status === "pending");
    const next = anyPending
      ? { ...project, pending_diff: updatedDiff }
      : commitDiffToProject({ ...project, pending_diff: updatedDiff });
    await persistProject(next);
  };

  const handleAcceptAllDiff = async () => {
    if (!project?.pending_diff) return;
    const resolved = resolveAllHunks(project.pending_diff, "accepted");
    const committed = commitDiffToProject({ ...project, pending_diff: resolved });
    await persistProject(committed);
    const linted = await lintAndFixProject(committed.project_dir, true);
    setProject(linted.project);
    pushMsg(
      "assistant",
      `Applied changes and beat-snapped cuts (Polish score: ${linted.report.score}/100).`
    );
  };

  const handleRejectAllDiff = async () => {
    if (!project) return;
    await persistProject({ ...project, pending_diff: null });
  };

  const handleAddAssetToTimeline = async (
    asset: MediaAsset,
    startAtSec = 0,
    rangeOverride?: { sourceIn: number; duration: number }
  ) => {
    const curProj = projectRef.current;
    const curTl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
    if (!curProj || !curTl) return;
    if (asset.kind === "data") {
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: "Drag data/CSV files into Video Agent chat to build charts or maps",
        })
      );
      return;
    }
    const tl = { ...curTl };
    if (asset.kind === "audio") {
      const targetDur = Math.max(
        tl.video_clips
          .filter((c) => c.track === 1)
          .reduce((m, c) => Math.max(m, c.timeline_start + c.duration), 20),
        10
      );
      const clampedDur =
        asset.duration_sec > 0 ? Math.min(targetDur, asset.duration_sec) : targetDur;
      const startSec = startAtSec >= 1.5 ? Math.round(startAtSec * 10) / 10 : 0;
      const voiceTracks = tl.audio_clips.filter((a) => a.track === 1);
      tl.audio_clips = [
        ...voiceTracks,
        {
          id: `au-${Date.now()}`,
          asset_id: asset.id,
          track: 2,
          timeline_start: startSec,
          duration: Math.round(clampedDur * 10) / 10,
          source_in: 0,
          volume: 0.85,
          fade_in: 0.6,
          fade_out: 1.6,
          duck_under_speech: true,
        },
      ];
    } else {
      const end = tl.video_clips
        .filter((c) => c.track === 1)
        .reduce((m, c) => Math.max(m, c.timeline_start + c.duration), 0);
      const studioCfg = effectiveSettingsRef.current.studio;
      const defaultTrans = studioCfg.defaultTransition;
      const defaultTransSec = defaultTrans === "cut" ? 0 : 0.45;
      tl.video_clips = [
        ...tl.video_clips,
        {
          id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          asset_id: asset.id,
          track: 1,
          timeline_start: Math.round(end * 100) / 100,
          duration:
            rangeOverride && rangeOverride.duration > 0.2
              ? Math.round(rangeOverride.duration * 100) / 100
              : asset.kind === "photo"
              ? studioCfg.defaultPhotoDurationSec
              : Math.min(4, Math.max(1.2, asset.duration_sec)),
          source_in:
            rangeOverride && rangeOverride.sourceIn >= 0
              ? Math.round(rangeOverride.sourceIn * 100) / 100
              : 0,
          motion: {
            start_scale: 1.0,
            end_scale: 1.09,
            start_x: 0.48,
            start_y: 0.5,
            end_x: 0.52,
            end_y: 0.5,
            easing: "ease_in_out",
          },
          transition_in: defaultTrans,
          transition_sec: defaultTransSec,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: asset.kind === "video" ? 0.8 : 0,
          label: asset.filename,
          alternatives: [],
        },
      ];
    }
    await persistProject({
      ...curProj,
      branches: { ...curProj.branches, [curProj.active_branch]: repackV1Timeline(tl) },
    });
  };

  const handleDropAssetOnTrack = async (
    assetId: string,
    track: "v1" | "v2" | "a2",
    atTime?: number
  ) => {
    const curProj = projectRef.current;
    const curTl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
    if (!curProj || !curTl) return;
    const asset = curProj.assets.find((a) => a.id === assetId);
    if (!asset) return;

    if (asset.kind === "data") {
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", {
          detail: "Drag data/CSV files into Video Agent chat to build charts or maps",
        })
      );
      return;
    }

    // Smart auto-routing: audio always goes to A2 ♪; visual accidentally dropped on A2 routes cleanly to V1!
    if (asset.kind === "audio") {
      await handleAddAssetToTimeline(asset, atTime ?? 0);
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", { detail: `Set soundtrack · ${asset.filename}` })
      );
      return;
    }

    if (track === "v2") {
      const targetTime = Math.max(0, Math.round((atTime ?? currentTime) * 10) / 10);
      const clipId = `v2-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const tl = {
        ...curTl,
        video_clips: [
          ...curTl.video_clips,
          {
            id: clipId,
            asset_id: asset.id,
            track: 2,
            timeline_start: targetTime,
            duration:
              asset.kind === "photo"
                ? effectiveSettingsRef.current.studio.defaultPhotoDurationSec
                : Math.min(4.0, asset.duration_sec),
            source_in: 0,
            motion: {
              start_scale: 0.34,
              end_scale: 0.34,
              start_x: 0.8,
              start_y: 0.22,
              end_x: 0.8,
              end_y: 0.22,
              easing: "ease_in_out" as const,
            },
            transition_in: "cut" as const,
            transition_sec: 0,
            color: { brightness: 0, contrast: 1, saturation: 1 },
            speed: 1,
            volume: 0,
            label: asset.filename,
            alternatives: [],
            layout: "pip" as const,
          },
        ],
      };
      await persistProject({
        ...curProj,
        branches: { ...curProj.branches, [curProj.active_branch]: tl },
      });
      setSelectedClipId(clipId);
      setCurrentTime(targetTime);
      window.dispatchEvent(
        new CustomEvent("cutgraph:toast", { detail: `Layered PiP · ${asset.filename}` })
      );
      return;
    }

    // Insert onto V1 at the dropped timestamp slot!
    const dropT = atTime ?? Number.POSITIVE_INFINITY;
    const v1Sorted = curTl.video_clips
      .filter((c) => c.track === 1)
      .sort((a, b) => a.timeline_start - b.timeline_start);
    const others = curTl.video_clips.filter((c) => c.track !== 1);
    let insertIdx = v1Sorted.findIndex((c) => c.timeline_start + c.duration * 0.5 > dropT);
    if (insertIdx < 0) insertIdx = v1Sorted.length;

    const newClipId = `c${String(Date.now()).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
    const newClip = {
      id: newClipId,
      asset_id: asset.id,
      track: 1,
      timeline_start: 0,
      duration: asset.kind === "photo" ? 2.8 : Math.min(4, Math.max(1.5, asset.duration_sec)),
      source_in: 0,
      motion: {
        start_scale: 1.0,
        end_scale: 1.09,
        start_x: 0.48,
        start_y: 0.5,
        end_x: 0.52,
        end_y: 0.5,
        easing: "ease_in_out" as const,
      },
      transition_in: "cut" as const,
      transition_sec: 0,
      color: { brightness: 0, contrast: 1, saturation: 1 },
      speed: 1,
      volume: asset.kind === "video" ? 0.8 : 0,
      label: asset.filename,
      alternatives: [],
    };
    const nextV1 = [...v1Sorted];
    nextV1.splice(insertIdx, 0, newClip);
    const repacked = repackV1Timeline(
      { ...curTl, video_clips: [...nextV1, ...others] },
      true
    );
    await persistProject({
      ...curProj,
      branches: { ...curProj.branches, [curProj.active_branch]: repacked },
    });
    const placed = repacked.video_clips.find((c) => c.id === newClipId);
    setSelectedClipId(newClipId);
    if (placed) setCurrentTime(placed.timeline_start + 0.05);
    window.dispatchEvent(
      new CustomEvent("cutgraph:toast", {
        detail: `Inserted ${asset.filename} on V1 (#${insertIdx + 1})`,
      })
    );
  };

  const handleDropOsFilesOnTrack = async (
    files: File[],
    track: "v1" | "v2" | "a2",
    atTime: number
  ) => {
    const added = await handleAttachFiles(files);
    let cursorTime = atTime;
    for (const att of added) {
      if (!att.assetId) continue;
      await handleDropAssetOnTrack(att.assetId, track, cursorTime);
      cursorTime += 2.8;
    }
  };

  handleNativeDropRef.current = async (paths, zone) => {
    if (!paths.length) return;
    const nativePending: PendingMediaUpload[] = paths.map((p, idx) => {
      const fname = p.split(/[\\/]/).pop() || p;
      const kind: PendingMediaUpload["kind"] = /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(fname)
        ? "audio"
        : /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(fname)
        ? "photo"
        : /\.(mp4|mov|m4v|mkv|webm)$/i.test(fname)
        ? "video"
        : "data";
      return {
        id: `nat-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        filename: fname,
        kind,
      };
    });
    const nativePendingIds = new Set(nativePending.map((p) => p.id));
    setPendingMediaUploads((prev) => [...prev, ...nativePending]);
    try {
      const curProj = await ensureProjectReady();
      if (!curProj?.project_dir) {
        flashToast("Could not create project for dropped files");
        return;
      }
      const res = await importProjectFilePaths({
        projectDir: curProj.project_dir,
        paths,
      });
      if (res.project) {
        projectRef.current = res.project;
        setProject(res.project);
        setAvailableProjects((prev) =>
          prev.map((p) =>
            p.projectDir === res.project.project_dir
              ? { ...p, assetCount: res.project.assets.length }
              : p
          )
        );
      }

      const importedAssets = res.assets ?? [];
      if (zone === "stage" || zone === "timeline") {
        let placedCount = 0;
        for (const asset of importedAssets) {
          if (asset.kind !== "data") {
            await handleAddAssetToTimeline(asset);
            placedCount += 1;
          }
        }
        flashToast(
          placedCount > 0
            ? `Added ${placedCount} ${placedCount === 1 ? "file" : "files"} to timeline`
            : `Imported ${importedAssets.length} ${importedAssets.length === 1 ? "file" : "files"}`
        );
      } else {
        flashToast(
          `Imported ${importedAssets.length} ${importedAssets.length === 1 ? "file" : "files"} to Media Bin`
        );
      }
    } catch (err) {
      flashToast(err instanceof Error ? err.message : "Failed to import dropped files");
    } finally {
      setPendingMediaUploads((prev) => prev.filter((p) => !nativePendingIds.has(p.id)));
    }
  };

  // Tauri v2 native OS drag-and-drop (handles Finder/Explorer drags with zero base64 overhead)
  useEffect(() => {
    if (!isDesktopApp()) return;
    let alive = true;
    let unlisten: (() => void) | null = null;

    const detectZone = (pos?: {
      x: number;
      y: number;
    }): "stage" | "mediabin" | "timeline" | "agent" => {
      if (!pos) return "stage";
      const dpr = window.devicePixelRatio || 1;
      const cssX = pos.x / dpr;
      const cssY = pos.y / dpr;
      const el = document.elementFromPoint(cssX, cssY);
      if (el?.closest('[aria-label="Media Bin"]')) return "mediabin";
      if (el?.closest('.timeline-panel, [aria-label="Timeline"]')) return "timeline";
      if (el?.closest(".agent-panel")) return "agent";
      return "stage";
    };

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!alive) return;
        const payload = event.payload;
        if (payload.type === "enter") {
          nativeDragCountRef.current = payload.paths.length;
          setNativeDragOver({
            zone: detectZone(payload.position),
            count: payload.paths.length,
          });
        } else if (payload.type === "over") {
          const zone = detectZone(payload.position);
          setNativeDragOver((prev) =>
            prev && prev.zone === zone
              ? prev
              : { zone, count: nativeDragCountRef.current || 1 }
          );
        } else if (payload.type === "leave") {
          nativeDragCountRef.current = 0;
          setNativeDragOver(null);
        } else if (payload.type === "drop") {
          const zone = detectZone(payload.position);
          nativeDragCountRef.current = 0;
          setNativeDragOver(null);
          if (payload.paths.length > 0) {
            void handleNativeDropRef.current(payload.paths, zone);
          }
        }
      })
      .then((fn) => {
        if (!alive) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      alive = false;
      if (unlisten) unlisten();
    };
  }, []);

  // Browser dev-mode safeguard: prevent dropping OS files outside inner dropzones from navigating away
  useEffect(() => {
    if (isDesktopApp()) return;
    const onWinDragOver = (e: DragEvent) => {
      const types = Array.from(e.dataTransfer?.types || []);
      if (types.includes("Files")) {
        e.preventDefault();
      }
    };
    const onWinDrop = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      const types = Array.from(e.dataTransfer?.types || []);
      if (!types.includes("Files")) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length === 0) return;
      void (async () => {
        const added = await handleAttachFiles(files);
        let placed = 0;
        for (const att of added) {
          if (!att.assetId) continue;
          const a = projectRef.current?.assets.find((x) => x.id === att.assetId);
          if (a && a.kind !== "data") {
            await handleAddAssetToTimeline(a);
            placed += 1;
          }
        }
        if (added.length > 0) {
          flashToast(
            placed > 0
              ? `Added ${placed} ${placed === 1 ? "file" : "files"} to timeline`
              : `Imported ${added.map((a) => a.name).join(", ")}`
          );
        }
      })();
    };
    window.addEventListener("dragover", onWinDragOver);
    window.addEventListener("drop", onWinDrop);
    return () => {
      window.removeEventListener("dragover", onWinDragOver);
      window.removeEventListener("drop", onWinDrop);
    };
  }, [handleAttachFiles, flashToast]);

  const updateActiveTimeline = async (
    fn: (tl: NonNullable<typeof activeBaseTimeline>) => NonNullable<typeof activeBaseTimeline>,
    opts?: { coalesceKey?: string }
  ) => {
    const curProj = projectRef.current;
    const curBaseTl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
    if (!curProj || !curBaseTl) return;
    const effectiveTl = curProj.pending_diff
      ? materializeDiff(curBaseTl, curProj.pending_diff, true)
      : curBaseTl;
    const updated = fn(effectiveTl);
    if (updated === effectiveTl) return;
    await persistProject(
      {
        ...curProj,
        pending_diff: null,
        branches: { ...curProj.branches, [curProj.active_branch]: updated },
      },
      true,
      opts
    );
  };

  const handleResolveDuel = async (duelId: string, pick: "a" | "b") => {
    if (!project || !activeBaseTimeline) return;
    const duel = project.duel_cards.find((d) => d.id === duelId);
    if (!duel) return;
    const chosenAsset = pick === "a" ? duel.option_a.asset_id : duel.option_b.asset_id;
    const altAsset = pick === "a" ? duel.option_b.asset_id : duel.option_a.asset_id;

    // Update active timeline OR pending diff clip seamlessly
    const nextBranches = { ...project.branches };
    nextBranches[project.active_branch] = {
      ...activeBaseTimeline,
      video_clips: activeBaseTimeline.video_clips.map((c) =>
        c.id === duel.clip_id
          ? { ...c, asset_id: chosenAsset, alternatives: [altAsset] }
          : c
      ),
    };
    const nextDiff = project.pending_diff
      ? {
          ...project.pending_diff,
          hunks: project.pending_diff.hunks.map((h) =>
            h.after_clip?.id === duel.clip_id
              ? {
                  ...h,
                  after_clip: {
                    ...h.after_clip,
                    asset_id: chosenAsset,
                    alternatives: [altAsset],
                  },
                }
              : h
          ),
        }
      : null;

    await persistProject({
      ...project,
      branches: nextBranches,
      pending_diff: nextDiff,
      duel_cards: project.duel_cards.map((d) =>
        d.id === duelId ? { ...d, resolved: pick } : d
      ),
    });
  };

  const handleAddAssetAsPip = async (asset: MediaAsset) => {
    if (!project || !activeBaseTimeline || asset.kind === "audio") return;
    const clipId = `v2-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const tl = {
      ...activeBaseTimeline,
      video_clips: [
        ...activeBaseTimeline.video_clips,
        {
          id: clipId,
          asset_id: asset.id,
          track: 2,
          timeline_start: Math.round(currentTime * 10) / 10,
          duration: asset.kind === "photo" ? 3.0 : Math.min(4.0, asset.duration_sec),
          source_in: 0,
          motion: {
            start_scale: 0.34,
            end_scale: 0.34,
            start_x: 0.8,
            start_y: 0.22,
            end_x: 0.8,
            end_y: 0.22,
            easing: "ease_in_out" as const,
          },
          transition_in: "cut" as const,
          transition_sec: 0,
          color: { brightness: 0, contrast: 1, saturation: 1 },
          speed: 1,
          volume: 0,
          label: asset.filename,
          alternatives: [],
          layout: "pip" as const,
        },
      ],
    };
    await persistProject({
      ...project,
      branches: { ...project.branches, [project.active_branch]: tl },
    });
    flashToast(`Layered PiP · ${asset.filename}`);
  };

  // Stable callbacks so memoized TopBar, MediaBin & AgentPanel skip 60fps playback re-renders
  const stableOpenFolder = useCallback(() => setShowOpenModal(true), []);
  const stableOpenAiSettings = useCallback(() => setSettingsModalTab("ai"), []);
  const stableOpenStudioSettings = useCallback(() => setSettingsModalTab("director"), []);
  const stableOpenExport = useCallback(() => {
    const cur = projectRef.current;
    if (cur) {
      setExportJob((prev) => {
        if (prev.busy) return prev;
        if (prev.projectDir !== cur.project_dir) {
          return {
            projectDir: cur.project_dir,
            fileStem: defaultExportFileStem(cur.name),
            crf: effectiveSettingsRef.current.studio.defaultExportCrf,
            audioMasterLoudnorm: true,
            busy: false,
            startedAt: null,
            liveProgress: null,
            renderedPath: "",
            xmlPath: "",
            downloaded: false,
            err: "",
          };
        }
        return {
          ...prev,
          fileStem: prev.fileStem || defaultExportFileStem(cur.name),
        };
      });
    }
    setShowExportModal(true);
  }, []);

  const handleUpdateExportConfig = useCallback(
    (patch: { fileStem?: string; crf?: number; audioMasterLoudnorm?: boolean }) => {
      setExportJob((prev) => ({ ...prev, ...patch }));
    },
    []
  );

  const handleStartExportRender = useStableCallback(
    async (opts: { acceptPendingFirst?: boolean }) => {
      if (exportBusyRef.current) return;
      const latest = projectRef.current;
      if (!latest) return;
      const jobSnap = exportJobRef.current;
      const stem = (jobSnap.fileStem.trim() || defaultExportFileStem(latest.name)).replace(
        /\.mp4$/i,
        ""
      );
      const cleanFileName = `${stem}.mp4`;
      const crf = jobSnap.crf || effectiveSettingsRef.current.studio.defaultExportCrf;
      const audioMasterLoudnorm = jobSnap.audioMasterLoudnorm;

      exportBusyRef.current = true;
      setExportJob((prev) => ({
        ...prev,
        projectDir: latest.project_dir,
        fileStem: stem,
        busy: true,
        startedAt: Date.now(),
        renderedPath: "",
        downloaded: false,
        err: "",
        liveProgress: {
          status: "running",
          percent: 1,
          stage: "Preparing project & timeline…",
          detail: "",
        },
      }));

      try {
        if (opts.acceptPendingFirst) {
          setExportJob((prev) => ({
            ...prev,
            liveProgress: {
              status: "running",
              percent: 2,
              stage: "Applying pending edits…",
              detail: "",
            },
          }));
          await handleAcceptAllDiff();
        }
        const currentProj = projectRef.current ?? latest;
        await projectSaverRef.current!.enqueue(currentProj, { debounceMs: 0 });
        await projectSaverRef.current!.flush();
        const eff = effectiveSettingsRef.current;
        const res = await renderMp4({
          projectDir: currentProj.project_dir,
          crf,
          fileName: cleanFileName,
          exportDir: eff.studio.defaultExportDir || undefined,
          duckMultiplier: duckingMultiplierForStrength(eff.audio.duckingStrength),
          audioMasterLoudnorm,
          onProgress: (ev) => {
            setExportJob((prev) => ({ ...prev, liveProgress: ev }));
          },
        });
        setExportJob((prev) => ({
          ...prev,
          busy: false,
          startedAt: null,
          liveProgress: null,
          renderedPath: res.output,
          err: "",
        }));
        if (!showExportModalRef.current) {
          flashToast("Export ready — click Export Ready in the top bar", {
            durationMs: 3800,
            tone: "success",
          });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setExportJob((prev) => ({
          ...prev,
          busy: false,
          startedAt: null,
          liveProgress: null,
          err: msg,
        }));
        if (!showExportModalRef.current) {
          flashToast(`Export failed: ${msg}`, { durationMs: 3800, tone: "error" });
        }
      } finally {
        exportBusyRef.current = false;
      }
    }
  );

  const handleStartExportXml = useStableCallback(async () => {
    if (exportBusyRef.current) return;
    const latest = projectRef.current;
    if (!latest) return;
    exportBusyRef.current = true;
    setExportJob((prev) => ({
      ...prev,
      projectDir: latest.project_dir,
      busy: true,
      startedAt: Date.now(),
      err: "",
      liveProgress: { status: "running", percent: 50, stage: "Exporting .fcpxml…", detail: "" },
    }));
    try {
      await projectSaverRef.current!.enqueue(latest, { debounceMs: 0 });
      await projectSaverRef.current!.flush();
      const eff = effectiveSettingsRef.current;
      const res = await exportFcpxml({
        projectDir: latest.project_dir,
        exportDir: eff.studio.defaultExportDir || undefined,
      });
      setExportJob((prev) => ({
        ...prev,
        busy: false,
        startedAt: null,
        liveProgress: null,
        xmlPath: res.output,
      }));
    } catch (e) {
      setExportJob((prev) => ({
        ...prev,
        busy: false,
        startedAt: null,
        liveProgress: null,
        err: e instanceof Error ? e.message : String(e),
      }));
    } finally {
      exportBusyRef.current = false;
    }
  });

  const handleResetExportRendered = useCallback(() => {
    setExportJob((prev) => ({ ...prev, renderedPath: "", downloaded: false, err: "" }));
  }, []);

  const handleMarkExportDownloaded = useCallback(() => {
    setExportJob((prev) => ({ ...prev, downloaded: true }));
  }, []);

  const stableTopBarUndo = useCallback(() => {
    if (handleUndo()) flashToast("Undid edit (⌘Z)");
  }, [handleUndo, flashToast]);

  const stableTopBarRedo = useCallback(() => {
    if (handleRedo()) flashToast("Redid edit (⌘⇧Z)");
  }, [handleRedo, flashToast]);
  const stableOpenShortcuts = useCallback(() => setShowShortcutsModal(true), []);
  const stableToggleAutoReview = useCallback(() => setAutoReview((v) => !v), []);
  const stableOpenConnectors = useCallback((tab: "gdrive" | "gmail" | "mcp") => setConnectorsModalTab(tab), []);
  const stableSeekToTime = useCallback((t: number) => {
    setIsPlaying(false);
    handleUserSeek(t);
  }, [handleUserSeek]);

  const stableAddAssetToTimeline = useStableCallback((a: MediaAsset) => void handleAddAssetToTimeline(a));
  const stableAddSubclipToTimeline = useStableCallback(
    (a: MediaAsset, startSec: number, durationSec: number) =>
      void handleAddAssetToTimeline(a, 0, { sourceIn: startSec, duration: durationSec })
  );
  const stableAddAssetAsPip = useStableCallback((a: MediaAsset) => void handleAddAssetAsPip(a));
  const stableAddAudioUrl = useStableCallback((url: string) => handleAddAudioUrl(url));
  const stableRestoreCulled = useStableCallback((id: string) => {
    const cur = projectRef.current;
    if (!cur) return;
    void persistProject({
      ...cur,
      assets: cur.assets.map((a) =>
        a.id === id
          ? { ...a, signals: { ...a.signals, culled: false, cull_reason: null } }
          : a
      ),
    });
  });
  const bgDailiesRunningRef = useRef(false);
  const stableUploadFilesToBin = useStableCallback(async (files: File[]) => {
    const added = await handleAttachFiles(files);
    if (added.length > 0) {
      flashToast(`Imported ${added.length === 1 ? added[0]!.name : `${added.length} files`}`);
      // Quiet, non-blocking background Film Dailies indexing on newly uploaded video/photo assets
      const newAssetIds = added.map((a) => a.assetId).filter((id): id is string => Boolean(id));
      const curProj = projectRef.current;
      if (
        newAssetIds.length > 0 &&
        curProj &&
        effectiveSettingsRef.current.director.autoIndexUploads &&
        aiConnected &&
        !busyRef.current &&
        !bgDailiesRunningRef.current
      ) {
        bgDailiesRunningRef.current = true;
        void runVisualDailiesIndexing({
          baseProject: curProj,
          assetIds: newAssetIds,
          includeKeyframes: true,
        })
          .then((res) => {
            if (res.captionedCount > 0) {
              flashToast(`Film Dailies logged for ${res.captionedCount} uploaded clip${res.captionedCount === 1 ? "" : "s"}`);
            }
          })
          .catch(() => {
            // Silent background failure — Director can still call index_project_media explicitly
          })
          .finally(() => {
            bgDailiesRunningRef.current = false;
          });
      }
    }
  });

  const stableRemoveStoryBeat = useStableCallback((beatId: string) => {
    const cur = projectRef.current;
    if (!cur?.story_plan) return;
    void persistProject({
      ...cur,
      story_plan: {
        ...cur.story_plan,
        beats: cur.story_plan.beats.filter((b) => b.id !== beatId),
      },
    });
  });
  const stableAssembleFromPlan = useStableCallback(() => handleAssembleFromPlan());
  const stableResolveDuel = useStableCallback((id: string, pick: "a" | "b") => void handleResolveDuel(id, pick));
  const stableResolveHunk = useStableCallback((id: string, status: "accepted" | "rejected") => void handleResolveHunk(id, status));
  const stableResolveHunkBatch = useStableCallback((ids: string[], status: "accepted" | "rejected") => void handleResolveHunkBatch(ids, status));
  const stableAcceptAllDiff = useStableCallback(() => void handleAcceptAllDiff());
  const stableRejectAllDiff = useStableCallback(() => void handleRejectAllDiff());
  const stableSendPrompt = useStableCallback(
    (
      text: string,
      attachments?: ChatAttachment[],
      autonomyOverride?: AutonomyMode,
      delivery?: "send" | "queue"
    ) => void handleSendPrompt(text, attachments, autonomyOverride, delivery)
  );
  const stableCreateBranch = useStableCallback((name?: string) => handleCreateNamedBranch(name));
  const stableCompactChat = useStableCallback(() => handleCompactChat());
  const stableClearChat = useStableCallback(() => handleClearChat());
  const stableApproveProposal = useStableCallback((msgId: string, execPrompt: string) => handleApproveProposal(msgId, execPrompt));
  const stableVisualIndex = useStableCallback(() => handleVisualIndex());
  const stableCritiqueCut = useStableCallback(() => handleCritiqueCut());
  const stableRefineFromReview = useStableCallback((report: VisualReviewReport, origPrompt?: string) => handleRefineFromReview(report, origPrompt));

  const stableSwitchProject = useStableCallback(async (dir: string) => {
    if (projectRef.current?.project_dir === dir) {
      switchSeqRef.current += 1;
      setOpeningProjectDir(null);
      setStudioView("editor");
      return;
    }
    const seq = ++switchSeqRef.current;
    setOpeningProjectDir(dir);
    try {
      await projectSaverRef.current?.flush();
      const loaded = await loadProject(dir);
      if (seq !== switchSeqRef.current) return;
      const normalized = normalizeProjectDetachedAudioTracks(loaded);
      resetProjectSessionState(dir);
      projectRef.current = normalized;
      setProject(normalized);
      setLastActiveProjectDir(dir);
      writeStorageKey("lastProjectDir", dir);
      setIsPlaying(false);
      setCurrentTime(0);
      setStudioView("editor");
    } catch (err) {
      if (seq !== switchSeqRef.current) return;
      flashToast(`Failed to open project: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (seq === switchSeqRef.current) {
        setOpeningProjectDir(null);
      }
    }
  });
  const stableOpenGallery = useStableCallback(() => {
    void projectSaverRef.current?.flush();
    setIsPlaying(false);
    setPlaybackRate(1);
    setStudioView("gallery");
    refreshAvailableProjects();
  });
  const stableRenameCurrentProject = useStableCallback((nextName: string) => {
    const cur = projectRef.current;
    const trimmed = nextName.trim();
    if (!cur || !trimmed || trimmed === cur.name) return;
    void persistProject({ ...cur, name: trimmed }, false).then(() => {
      refreshAvailableProjects();
      flashToast(`Renamed project to "${trimmed}"`);
    });
  });
  const stableRenameProjectByDir = useStableCallback(async (dir: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    try {
      if (projectRef.current?.project_dir === dir) {
        await persistProject({ ...projectRef.current, name: trimmed }, false);
      } else {
        await renameProject(dir, trimmed);
      }
      setAvailableProjects((prev) =>
        prev.map((p) => (p.projectDir === dir ? { ...p, name: trimmed, updatedAt: Date.now() } : p))
      );
      refreshAvailableProjects();
      flashToast(`Renamed to "${trimmed}"`);
    } catch (err) {
      flashToast(`Rename failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  const stableDuplicateProjectByDir = useStableCallback(async (dir: string) => {
    try {
      const copied = await duplicateProject(dir);
      refreshAvailableProjects();
      flashToast(`Duplicated "${copied.name}"`);
    } catch (err) {
      flashToast(`Duplicate failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  const stableDeleteProjectByDir = useStableCallback(async (dir: string) => {
    try {
      projectSaverRef.current?.discardForProject(dir);
      await projectSaverRef.current?.flush();
      await deleteProject(dir);
      setAvailableProjects((prev) => prev.filter((p) => p.projectDir !== dir));
      if (projectRef.current?.project_dir === dir) {
        projectRef.current = null;
        setProject(null);
        setSelectedClipId(null);
        selectedOverlayIdRef.current = null;
        setSelectedOverlayId(null);
        setSelectedAudioId(null);
        setMessages([]);
      }
      if (lastActiveProjectDir === dir) {
        setLastActiveProjectDir("");
        removeStorageKey("lastProjectDir");
      }
      refreshAvailableProjects();
      flashToast("Project deleted");
    } catch (err) {
      flashToast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  const stableCreateBlankProject = useStableCallback(
    () => handleCreateBlankProject("Untitled Cut").catch(() => {})
  );
  const stableSwitchBranch = useStableCallback((b: string) => {
    const cur = projectRef.current;
    if (!cur || cur.active_branch === b) return;
    setIsPlaying(false);
    setSelectedClipId(null);
    selectedOverlayIdRef.current = null;
    setSelectedOverlayId(null);
    setSelectedAudioId(null);
    setCurrentTime(0);
    void persistProject({ ...cur, active_branch: b }, false);
  });
  const stableCreateVerticalBranch = useStableCallback(async () => {
    const cur = projectRef.current;
    if (!cur) return;
    const baseTl = cur.branches[cur.active_branch];
    if (!baseTl) return;

    let focalMap: Record<string, FocalPoint> = {};
    if (aiConnected) {
      const usedAssetIds = Array.from(new Set(baseTl.video_clips.map((c) => c.asset_id)));
      const missing = usedAssetIds
        .map((id) => cur.assets.find((a) => a.id === id))
        .filter((a): a is MediaAsset => Boolean(a && a.thumb_path && !a.signals.focal_point))
        .slice(0, 12);
      if (missing.length > 0) {
        setBusy(true);
        setBusyLabel("Smart Auto-Reframe: detecting subject focal points...");
        try {
          const items = await Promise.all(
            missing.map(async (asset) => ({
              asset,
              thumbBase64: await readThumbBase64(asset.thumb_path),
            }))
          );
          focalMap = await detectFocalPointsBatch(aiConfig, items);
        } catch {
          // Graceful deterministic fallback
        } finally {
          setBusy(false);
          setBusyLabel("");
        }
      }
    }

    const latest = projectRef.current ?? cur;
    const assetsWithFocals =
      Object.keys(focalMap).length > 0
        ? latest.assets.map((a) =>
            focalMap[a.id]
              ? { ...a, signals: { ...a.signals, focal_point: focalMap[a.id] } }
              : a
          )
        : latest.assets;
    const branchName = latest.branches["shorts-9x16"]
      ? `shorts-9x16-${Object.keys(latest.branches).length + 1}`
      : "shorts-9x16";
    const branched = createTimelineBranch(
      { ...latest, assets: assetsWithFocals },
      branchName,
      { width: 1080, height: 1920 }
    );
    const reframed = smartAutoReframeTimeline(
      branched.branches[branchName]!,
      assetsWithFocals,
      1080,
      1920,
      focalMap
    );
    await persistProject({
      ...branched,
      branches: { ...branched.branches, [branchName]: reframed },
      active_branch: branchName,
    });
    setCurrentTime(0);
    flashToast(`Auto-Reframed 9:16 branch "${branchName}"`);
    pushMsg(
      "assistant",
      `Created Smart Auto-Reframed 9:16 branch "${branchName}" with subject-centered framing and vertical safe zones.`
    );
  });

  const stableColorMatchClips = useStableCallback(() => {
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const res = autoColorMatchTimeline(tl, cur.assets, selectedClipId);
    if (res.matchedCount === 0) {
      flashToast("Clips already balanced");
      return;
    }
    void persistProject({
      ...cur,
      branches: { ...cur.branches, [cur.active_branch]: res.timeline },
    });
    flashToast(`Matched ${res.matchedCount} clips to "${res.referenceLabel}" (⌘Z to undo)`);
  });

  const stableDeleteTranscriptRange = useStableCallback((startSec: number, endSec: number) => {
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const nextTl = deleteTranscriptRange(tl, cur.assets, startSec, endSec);
    void persistProject({
      ...cur,
      branches: { ...cur.branches, [cur.active_branch]: nextTl },
    });
    flashToast(`Cut ${(endSec - startSec).toFixed(1)}s from transcript (⌘Z to undo)`);
  });

  const stableRemoveFillers = useStableCallback(() => {
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const res = removeFillerWordsFromTimeline(tl, cur.assets);
    if (res.removedCount === 0) {
      flashToast("No filler words detected");
      return;
    }
    void persistProject({
      ...cur,
      branches: { ...cur.branches, [cur.active_branch]: res.timeline },
    });
    flashToast(`Cut ${res.removedCount} filler words (−${res.removedSec.toFixed(1)}s)`);
  });

  const stableGenerateCaptions = useStableCallback((style?: CaptionStyle) => {
    const resolvedStyle = style ?? effectiveSettingsRef.current.audio.defaultCaptionStyle;
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const res = generateWordCaptions(tl, cur.assets, resolvedStyle);
    if (res.count === 0) {
      window.dispatchEvent(new CustomEvent("cutgraph:open-transcript-script"));
      flashToast("Add narration or sync a script below to generate captions");
      return;
    }
    void persistProject({
      ...cur,
      branches: { ...cur.branches, [cur.active_branch]: res.timeline },
    });
    flashToast(`Updated ${res.count} word captions (${resolvedStyle})`);
  });

  const stableAutoMatchBRoll = useStableCallback(() => {
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const res = autoMatchBRollCutaways(tl, cur.assets, { layout: "full", maxCutaways: 6 });
    if (res.addedCount === 0) {
      flashToast("No extra B-roll matches available");
      return;
    }
    const diff = computeTimelineDiff(
      `diff-broll-${Date.now()}`,
      "Semantic B-roll cutaways",
      tl,
      res.timeline
    );
    setDiffPreviewMode("after");
    void persistProject({ ...cur, pending_diff: diff });
    pushMsg(
      "assistant",
      `Matched ${res.addedCount} B-roll cutaways on V2 (${res.matches
        .slice(0, 3)
        .map((m) => `${m.time.toFixed(1)}s → ${m.assetName}`)
        .join(", ")}). Preview Before/After or click Apply All.`
    );
  });

  const stableFindHighlights = useStableCallback(() => {
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const cands = findHighlightMoments(tl, cur.assets, 3, 15);
    if (cands.length === 0) {
      flashToast("Add clips to find highlight moments");
      return;
    }
    pushMsg(
      "assistant",
      `Found ${cands.length} highlight moments ranked by energy, hook & visual sharpness:`,
      undefined,
      { highlights: cands }
    );
  });

  const stableForkHighlight = useStableCallback((cand: HighlightCandidate) => {
    const cur = projectRef.current;
    if (!cur) return;
    const forked = forkHighlightBranch(cur, cand, true);
    void persistProject(forked);
    setCurrentTime(0);
    flashToast(`Forked 9:16 highlight "${forked.active_branch}"`);
  });

  const stableTranscribeSpeech = useStableCallback(async (scriptText?: string) => {
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const voClip = tl.audio_clips.find((a) => a.track === 1);
    const spokenV1 = tl.video_clips.find((c) => {
      const a = cur.assets.find((x) => x.id === c.asset_id);
      return a?.kind === "video" && a.has_audio;
    });
    const targetAssetId = voClip?.asset_id ?? spokenV1?.asset_id;
    if (!targetAssetId) {
      flashToast("No spoken audio clip on timeline — click Add Narration");
      return;
    }
    try {
      const out = await transcribeAsset({
        projectDir: cur.project_dir,
        assetId: targetAssetId,
        scriptText,
        openaiBaseUrl: aiConfig.baseUrl,
        openaiApiKey: aiConfig.apiKey,
        model: aiConfig.model,
      });
      if (out.project) {
        let nextProj = out.project;
        if (
          effectiveSettingsRef.current.audio.autoRemoveFillers &&
          !out.needsScript &&
          out.words.some((w) => w.filler)
        ) {
          const nextTl = nextProj.branches[nextProj.active_branch];
          if (nextTl) {
            const cleaned = removeFillerWordsFromTimeline(nextTl, nextProj.assets);
            if (cleaned.removedCount > 0) {
              nextProj = {
                ...nextProj,
                branches: { ...nextProj.branches, [nextProj.active_branch]: cleaned.timeline },
              };
              await persistProject(nextProj);
              flashToast(
                `Synced ${out.words.length} words & auto-cut ${cleaned.removedCount} filler words`
              );
              return;
            }
          }
        }
        setProject(nextProj);
      }
      if (out.needsScript) {
        flashToast("Audio speech detected — click Sync Script to align words or add an OpenAI key for Whisper");
      } else {
        flashToast(`Synced ${out.words.length} timed words (${out.engine})`);
      }
    } catch (e) {
      flashToast(`Transcribe failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  const stableSynthesizeScript = useStableCallback(async (scriptText: string) => {
    const cur = projectRef.current;
    const tl = cur ? cur.branches[cur.active_branch] : null;
    if (!cur || !tl) return;
    const sentences = scriptText
      .split(/(?<=[.!?。！？])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const ttsCfg = getActiveTtsConfig(effectiveSettingsRef.current.audio);
    let ttsOut;
    try {
      ttsOut = await synthesizeVoiceover({
        projectDir: cur.project_dir,
        segments: sentences.map((text, idx) => ({ text, start_sec: idx === 0 ? 0.2 : 0 })),
        provider: ttsCfg.provider,
        baseUrl: ttsCfg.baseUrl,
        apiKey: ttsCfg.apiKey,
        model: ttsCfg.model,
        voice: ttsCfg.voice,
        style: ttsCfg.style,
        speed: ttsCfg.speed,
      });
    } catch (err) {
      flashToast(err instanceof Error ? err.message : "Voiceover synthesis failed");
      return;
    }
    if (ttsOut.ok && ttsOut.asset) {
      const voClip: AudioClip = {
        id: `au_vo_${Date.now().toString(36).slice(-4)}`,
        asset_id: ttsOut.asset.id,
        track: 1,
        timeline_start: 0,
        duration: ttsOut.total_duration_sec,
        source_in: 0,
        volume: 1.0,
        fade_in: 0.08,
        fade_out: 0.2,
        duck_under_speech: false,
      };
      const otherAudio = tl.audio_clips
        .filter((a) => a.track !== 1)
        .map((a) => ({ ...a, duck_under_speech: true }));
      const updatedProj: Project = {
        ...cur,
        assets: ttsOut.project.assets,
        branches: {
          ...cur.branches,
          [cur.active_branch]: {
            ...tl,
            audio_clips: [voClip, ...otherAudio],
          },
        },
      };
      await persistProject(updatedProj);
      flashToast(`Generated voiceover + ${ttsOut.asset.signals.transcript_words?.length ?? 0} timed words`);
    }
  });

  const stableImportOnlineResource = useStableCallback(
    async (params: {
      url: string;
      kind?: "auto" | "audio" | "video" | "photo";
      title?: string;
      source?: string;
      creator?: string;
      license?: string;
      pageUrl?: string;
      startSec?: number;
      endSec?: number;
    }) => {
      const curProj = projectRef.current;
      if (!curProj) return null;
      setBusyAudio(true);
      try {
        const res = await importOnlineResource({
          projectDir: curProj.project_dir,
          ...params,
        });
        await persistProject(res.project);
        flashToast(`Imported ${res.asset.filename} (${res.asset.id})`);
        return res.asset;
      } catch (err) {
        pushMsg(
          "assistant",
          `Online import error: ${err instanceof Error ? err.message : String(err)}`
        );
        return null;
      } finally {
        setBusyAudio(false);
      }
    }
  );

  const stableSwapSourcedResource = useStableCallback(
    async (oldAssetId: string, candidate: ResourceCandidate) => {
      const curProj = projectRef.current;
      if (!curProj) return;
      setBusyAudio(true);
      try {
        const imported = await importOnlineResource({
          projectDir: curProj.project_dir,
          url: candidate.downloadUrl,
          kind: candidate.kind,
          title: candidate.title,
          source: candidate.source,
          creator: candidate.creator,
          license: candidate.license,
          pageUrl: candidate.pageUrl,
          startSec: candidate.clipStartSec,
          endSec: candidate.clipEndSec,
        });
        const newAsset = imported.asset;
        const proj = imported.project;
        const tl = proj.branches[proj.active_branch]!;
        const updatedTl: Timeline = {
          ...tl,
          video_clips: tl.video_clips.map((c) =>
            c.asset_id === oldAssetId ? { ...c, asset_id: newAsset.id, label: candidate.title.slice(0, 28) } : c
          ),
          audio_clips: tl.audio_clips.map((a) =>
            a.asset_id === oldAssetId ? { ...a, asset_id: newAsset.id, source_in: 0 } : a
          ),
        };
        const updatedProj: Project = {
          ...proj,
          pending_diff: null,
          branches: { ...proj.branches, [proj.active_branch]: updatedTl },
        };
        await persistProject(updatedProj);
        flashToast(`Swapped ${oldAssetId} → ${newAsset.id} (${candidate.title.slice(0, 24)})`);
      } catch (err) {
        flashToast(err instanceof Error ? err.message : "Swap failed");
      } finally {
        setBusyAudio(false);
      }
    }
  );

  const stableDismissResourcePicker = useStableCallback((messageId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, resource_picker: undefined } : m))
    );
  });

  const stableConfirmResourcePicker = useStableCallback(
    async (
      messageId: string,
      picker: ResourcePickerPayload,
      selections: Record<string, ResourceCandidate | null>
    ) => {
      const curProj = projectRef.current;
      if (!curProj || busyRef.current) return;
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, resource_picker: undefined } : m))
      );

      busyRef.current = true;
      setBusy(true);
      startThinking("Importing your picked media...");
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        let workingProjInit = curProj;
        const sourcedResources: SourcedResourceSummary[] = [];
        const scoutNotes: string[] = [];
        const isZh = /[\u4e00-\u9fff]/.test(picker.prompt);

        for (const grp of picker.groups) {
          if (controller.signal.aborted) break;
          const chosen = selections[grp.id];
          if (!chosen) continue;
          const fallbacks = grp.candidates.filter((c) => c.id !== chosen.id).slice(0, 1);
          const tryOrder = [chosen, ...fallbacks];
          let importedResult: { ok: boolean; asset: MediaAsset; project: Project } | null = null;
          let finalCand = chosen;
          let qcReason = grp.recommendedReason || "User-selected pick";

          for (let ci = 0; ci < tryOrder.length; ci++) {
            const cand = tryOrder[ci]!;
            if (controller.signal.aborted) break;
            stepThinking(`Downloading "${cand.title.slice(0, 30)}"...`);
            try {
              const attempt = await importOnlineResource({
                projectDir: workingProjInit.project_dir,
                url: cand.downloadUrl,
                kind: cand.kind,
                title: cand.title,
                source: cand.source,
                creator: cand.creator,
                license: cand.license,
                pageUrl: cand.pageUrl,
                startSec: cand.clipStartSec,
                endSec: cand.clipEndSec,
              });

              if (attempt.asset.kind === "video" || attempt.asset.kind === "photo") {
                stepThinking(`Checking "${cand.title.slice(0, 26)}" for watermarks...`);
                const framePaths =
                  attempt.asset.kind === "video" && (attempt.asset.keyframes?.length ?? 0) > 0
                    ? [
                        attempt.asset.keyframes![0]!.thumb_path,
                        attempt.asset.keyframes![
                          Math.min(2, attempt.asset.keyframes!.length - 1)
                        ]!.thumb_path,
                      ].filter((p, idx, arr) => Boolean(p) && arr.indexOf(p) === idx)
                    : attempt.asset.thumb_path
                    ? [attempt.asset.thumb_path]
                    : [];
                const b64Frames = (
                  await Promise.all(
                    framePaths.map((fp) => readThumbBase64(fp).catch(() => ""))
                  )
                ).filter(Boolean);
                const qc = await inspectSourcedAssetQuality(
                  aiConfig,
                  attempt.asset,
                  b64Frames,
                  grp.role,
                  controller.signal
                );
                if (!qc.passed && qc.hasWatermark && ci < tryOrder.length - 1) {
                  addThinkingReasoning(
                    `Detected watermark on "${cand.title}" (${qc.reason}) — switching to clean alternate.`
                  );
                  try {
                    const cleaned = await removeProjectAsset({
                      projectDir: workingProjInit.project_dir,
                      assetId: attempt.asset.id,
                    });
                    workingProjInit = cleaned.project;
                  } catch {
                    // ignore
                  }
                  continue;
                }
                qcReason = `QC ${qc.qualityScore}/10 · ${qc.reason}`;
              }

              importedResult = attempt;
              finalCand = cand;
              break;
            } catch {
              // try fallback
            }
          }

          if (importedResult?.asset) {
            workingProjInit = importedResult.project;
            await persistProject(workingProjInit, false);
            const creditText = formatAssetAttribution(
              importedResult.asset,
              isZh ? "zh" : "en"
            );
            sourcedResources.push({
              assetId: importedResult.asset.id,
              kind: finalCand.kind,
              role: grp.role,
              title: finalCand.title,
              source: finalCand.source,
              license: finalCand.license,
              reason: qcReason,
              thumbnailUrl: finalCand.thumbnailUrl,
              durationSec: importedResult.asset.duration_sec,
              alternates: grp.candidates.filter((c) => c.id !== finalCand.id).slice(0, 3),
            });
            scoutNotes.push(
              `- Imported ${importedResult.asset.id} (${importedResult.asset.kind}, ${importedResult.asset.duration_sec.toFixed(1)}s, "${finalCand.title}" from ${finalCand.source}) for "${grp.role}" [slot: ${grp.targetSlot}]${creditText ? ` — ${creditText} (add a subtle fx.sourceCredit corner citation on this clip!)` : ""}`
            );
          }
        }

        if (controller.signal.aborted) return;

        stepThinking("Directing timeline with your picked media...");
        const baseTl = workingProjInit.branches[workingProjInit.active_branch]!;
        const workingTl = workingProjInit.pending_diff
          ? materializeDiff(baseTl, workingProjInit.pending_diff, true)
          : baseTl;
        const total = Math.max(timelineDuration(workingTl), 20);
        const directorPrompt =
          scoutNotes.length > 0
            ? `${picker.prompt}\n\n[USER-SELECTED MEDIA IMPORTED — USE THESE EXACT ASSET IDs DIRECTLY IN THE TIMELINE!]\n${scoutNotes.join("\n")}`
            : picker.prompt;

        const res = await runDirectorAgentLoop(
          aiConfig,
          workingProjInit,
          directorPrompt,
          { start: 0, end: total },
          activePin,
          {
            skillId: skill,
            styleRules,
            signal: controller.signal,
            autonomy: "autopilot",
            forceExecute: true,
            fullTimeline: true,
            onReasoning: addThinkingReasoning,
            onTextDelta: setThinkingStreamText,
            onToolStep: (label, detail, status) => stepThinking(label, detail, status),
          }
        );

        const finalProj: Project = { ...(res.project ?? workingProjInit), pending_diff: res.diff };
        setDiffPreviewMode("after");
        await persistProject(finalProj);
        pushMsg(
          "assistant",
          res.reply,
          [
            `${res.diff.hunks.length} proposed ${res.diff.hunks.length === 1 ? "change" : "changes"} ready — preview Before/After or click Apply All.`,
          ],
          {
            thinking: finalizeThinking(`${res.diff.hunks.length} edits`, res.usage),
            sourced_resources: sourcedResources.length > 0 ? sourcedResources : undefined,
          }
        );
      } catch (err) {
        pushMsg(
          "assistant",
          `Resource import error: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        abortRef.current = null;
        busyRef.current = false;
        thinkingRef.current = null;
        setLiveThinking(null);
        setBusy(false);
        setBusyLabel("");
      }
    }
  );

  const stableAddSourceCredits = useStableCallback(() => {
    const curProj = projectRef.current;
    const tl = curProj?.branches[curProj.active_branch];
    if (!curProj || !tl) return;
    const isZh = (messagesRef.current ?? []).some((m) => /[\u4e00-\u9fff]/.test(m.content));
    const { timeline: nextTl, addedCount } = generateSourceCreditOverlays(
      tl,
      curProj.assets,
      isZh ? "zh" : "en"
    );
    if (addedCount === 0) {
      flashToast("No externally sourced clips on timeline to credit");
      return;
    }
    void persistProject({
      ...curProj,
      branches: { ...curProj.branches, [curProj.active_branch]: nextTl },
    });
    flashToast(`Added ${addedCount} subtle corner source credit${addedCount === 1 ? "" : "s"}`);
  });

  const stableDeleteAsset = useStableCallback(async (asset: MediaAsset) => {
    const curProj = projectRef.current;
    if (!curProj) return;
    try {
      const cleaned = await removeProjectAsset({
        projectDir: curProj.project_dir,
        assetId: asset.id,
      });
      await persistProject(cleaned.project);
      flashToast(`Removed ${asset.filename} from project`);
    } catch (err) {
      flashToast(`Could not remove asset: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  const projectAssets = project?.assets ?? EMPTY_ASSETS;
  const projectDuels = project?.duel_cards ?? EMPTY_DUELS;

  const inspectedOverlay = useMemo(
    () =>
      selectedOverlayId && displayTimeline
        ? displayTimeline.overlays.find((o) => o.id === selectedOverlayId) ?? null
        : null,
    [selectedOverlayId, displayTimeline]
  );
  const inspectedClip = useMemo(
    () =>
      !inspectedOverlay && selectedClipId && displayTimeline
        ? displayTimeline.video_clips.find((c) => c.id === selectedClipId) ?? null
        : null,
    [inspectedOverlay, selectedClipId, displayTimeline]
  );
  const inspectedAudio = useMemo(
    () =>
      !inspectedOverlay && !inspectedClip && selectedAudioId && displayTimeline
        ? displayTimeline.audio_clips.find((a) => a.id === selectedAudioId) ?? null
        : null,
    [inspectedOverlay, inspectedClip, selectedAudioId, displayTimeline]
  );
  const hasInspectorSelection = Boolean(inspectedOverlay || inspectedClip || inspectedAudio);
  const inspectedTrackKey = inspectedClip
    ? `V${inspectedClip.track}`
    : inspectedAudio
    ? `A${inspectedAudio.track}`
    : inspectedOverlay
    ? "FX"
    : null;
  const inspectedLocked = Boolean(
    inspectedTrackKey && isTrackLocked(displayTimeline, inspectedTrackKey)
  );

  const inspectorEl = (
    <ErrorBoundary
      compact
      title="Inspector Error"
      description="The Inspector encountered a render error. Your project is safe."
    >
      <InspectorPanel
        selectedOverlay={inspectedOverlay}
        selectedClip={inspectedClip}
        selectedAudio={inspectedAudio}
        assets={projectAssets}
        isLocked={inspectedLocked}
        lockedTrackKey={inspectedTrackKey}
        onUpdateOverlay={(ov, opts) =>
          void updateActiveTimeline(
            (tl) =>
              isTrackLocked(tl, "FX")
                ? tl
                : {
                    ...tl,
                    overlays: tl.overlays.map((o) => (o.id === ov.id ? ov : o)),
                  },
            opts
          )
        }
        onDeleteOverlay={(overlayId) => {
          if (isTrackLocked(displayTimeline, "FX")) {
            flashToast("Track FX is locked — unlock header to delete");
            return;
          }
          setSelectedOverlayId(null);
          selectedOverlayIdRef.current = null;
          void updateActiveTimeline((tl) =>
            isTrackLocked(tl, "FX")
              ? tl
              : {
                  ...tl,
                  overlays: tl.overlays.filter((o) => o.id !== overlayId),
                }
          );
        }}
        onDuplicateOverlay={(overlayId) => {
          if (isTrackLocked(displayTimeline, "FX")) {
            flashToast("Track FX is locked — unlock header to duplicate");
            return;
          }
          void handleDuplicateOverlay(overlayId);
        }}
        onUpdateClip={(clip, opts) =>
          void updateActiveTimeline(
            (tl) =>
              applyInspectorClipUpdate(tl, clip, projectRef.current?.assets ?? projectAssets),
            opts
          )
        }
        onDeleteClip={(clipId) => {
          const target = displayTimeline?.video_clips.find((c) => c.id === clipId);
          if (target && isTrackLocked(displayTimeline, `V${target.track}`)) {
            flashToast(`Track V${target.track} is locked — unlock header to delete`);
            return;
          }
          setSelectedClipId(null);
          void updateActiveTimeline((tl) => {
            const existing = tl.video_clips.find((c) => c.id === clipId);
            if (!existing || isTrackLocked(tl, `V${existing.track}`)) return tl;
            return deleteClipsFromTimeline(tl, [clipId], rippleEnabled);
          });
        }}
        onDetachAudio={(clipId) => {
          void handleDetachAudio(clipId);
        }}
        onUpdateAudio={(au, opts) =>
          void updateActiveTimeline(
            (tl) => {
              const existing = tl.audio_clips.find((a) => a.id === au.id);
              if (
                !existing ||
                isTrackLocked(tl, `A${existing.track}`) ||
                isTrackLocked(tl, `A${au.track}`)
              ) {
                return tl;
              }
              return {
                ...tl,
                audio_clips: tl.audio_clips.map((a) => (a.id === au.id ? au : a)),
              };
            },
            opts
          )
        }
        onDeleteAudio={(audioId) => {
          const target = displayTimeline?.audio_clips.find((a) => a.id === audioId);
          if (target && isTrackLocked(displayTimeline, `A${target.track}`)) {
            flashToast(`Track A${target.track} is locked — unlock header to delete`);
            return;
          }
          setSelectedAudioId(null);
          void updateActiveTimeline((tl) => {
            const existing = tl.audio_clips.find((a) => a.id === audioId);
            if (!existing || isTrackLocked(tl, `A${existing.track}`)) return tl;
            return {
              ...tl,
              audio_clips: tl.audio_clips.filter((a) => a.id !== audioId),
            };
          });
        }}
        onAskAgent={(promptText) => {
          selectWideRightTab("agent");
          if (layoutMode === "compact") selectCompactTab("agent");
          setComposerDraft({ id: Date.now(), text: promptText });
        }}
        onClearSelection={() => {
          setSelectedOverlayId(null);
          selectedOverlayIdRef.current = null;
          setSelectedClipId(null);
          setSelectedAudioId(null);
        }}
      />
    </ErrorBoundary>
  );

  const mediaBinEl = (
    <MediaBin
      assets={projectAssets}
      pendingUploads={pendingMediaUploads}
      onAddAssetToTimeline={stableAddAssetToTimeline}
      onAddSubclipToTimeline={stableAddSubclipToTimeline}
      onAddAssetAsPip={stableAddAssetAsPip}
      onDeleteAsset={stableDeleteAsset}
      onAddAudioUrl={stableAddAudioUrl}
      onImportOnlineResource={stableImportOnlineResource}
      onRestoreCulled={stableRestoreCulled}
      onUploadFiles={stableUploadFilesToBin}
      pexelsApiKey={effectiveSettings.integrations.pexelsApiKey}
      pixabayApiKey={effectiveSettings.integrations.pixabayApiKey}
      busyAudio={busyAudio}
    />
  );

  const previewEl = (
    <ErrorBoundary
      compact
      title="Preview Canvas Error"
      description="The live preview encountered a render error. Your project and timeline are safe."
      onReturnToProjects={stableOpenGallery}
    >
      <PreviewCanvas
      ref={previewCanvasRef}
      projectKey={project?.project_dir}
      timeline={displayTimeline}
      beforeTimeline={activeBaseTimeline}
      assets={projectAssets}
      currentTime={currentTime}
      isPlaying={isPlaying}
      playbackRate={playbackRate}
      onPlaybackRateChange={setPlaybackRate}
      isScrubbing={isScrubbingTimeline}
      seekSeq={seekSeq}
      onTimeChange={setCurrentTime}
      onTogglePlay={() => {
        setPlaybackRate(1);
        setIsPlaying((p) => !p);
      }}
      hasPendingDiff={Boolean(project?.pending_diff)}
      diffPreviewMode={diffPreviewMode}
      onDiffPreviewModeChange={setDiffPreviewMode}
      pinnedTargets={pinnedTargets}
      onAddPin={(pin) => {
        selectWideRightTab("agent");
        if (layoutMode === "compact") selectCompactTab("agent");
        handleAddPinnedTarget(pin);
      }}
      onRemovePin={handleRemovePinnedTarget}
      onMoveOverlay={(overlayId, x, y) => {
        void updateActiveTimeline((tl) =>
          isTrackLocked(tl, "FX")
            ? tl
            : {
                ...tl,
                overlays: tl.overlays.map((o) =>
                  o.id === overlayId ? { ...o, x, y } : o
                ),
              }
        );
      }}
      onResizeOverlay={(overlayId, fontSize) => {
        void updateActiveTimeline((tl) =>
          isTrackLocked(tl, "FX")
            ? tl
            : {
                ...tl,
                overlays: tl.overlays.map((o) =>
                  o.id === overlayId ? { ...o, font_size: fontSize } : o
                ),
              }
        );
      }}
      onUpdateOverlay={(ov, opts) => {
        void updateActiveTimeline(
          (tl) =>
            isTrackLocked(tl, "FX")
              ? tl
              : {
                  ...tl,
                  overlays: tl.overlays.map((o) => (o.id === ov.id ? ov : o)),
                },
          opts
        );
      }}
      onMovePip={(clipId, x, y) => {
        const curTarget = displayTimeline?.video_clips.find((c) => c.id === clipId);
        if (curTarget && isTrackLocked(displayTimeline, `V${curTarget.track}`)) {
          flashToast(`Track V${curTarget.track} is locked — unlock header to move PiP`);
          return;
        }
        void updateActiveTimeline((tl) => {
          const target = tl.video_clips.find((c) => c.id === clipId);
          if (!target || isTrackLocked(tl, `V${target.track}`)) return tl;
          return {
            ...tl,
            video_clips: tl.video_clips.map((c) =>
              c.id === clipId
                ? {
                    ...c,
                    motion: { ...c.motion, start_x: x, end_x: x, start_y: y, end_y: y },
                  }
                : c
            ),
          };
        });
        flashToast("Repositioned PiP");
      }}
      onResizePip={(clipId, scale) => {
        const curTarget = displayTimeline?.video_clips.find((c) => c.id === clipId);
        if (curTarget && isTrackLocked(displayTimeline, `V${curTarget.track}`)) {
          flashToast(`Track V${curTarget.track} is locked — unlock header to resize PiP`);
          return;
        }
        void updateActiveTimeline((tl) => {
          const target = tl.video_clips.find((c) => c.id === clipId);
          if (!target || isTrackLocked(tl, `V${target.track}`)) return tl;
          return {
            ...tl,
            video_clips: tl.video_clips.map((c) =>
              c.id === clipId
                ? {
                    ...c,
                    motion: { ...c.motion, start_scale: scale, end_scale: scale },
                  }
                : c
            ),
          };
        });
      }}
      onQuickUploadFiles={async (files) => {
        const added = await handleAttachFiles(files);
        let placedCount = 0;
        for (const att of added) {
          if (!att.assetId) continue;
          const a = projectRef.current?.assets.find((x) => x.id === att.assetId);
          if (a && a.kind !== "data") {
            await handleAddAssetToTimeline(a);
            placedCount += 1;
          }
        }
        if (added.length > 0) {
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", {
              detail:
                placedCount > 0
                  ? `Added ${placedCount} ${placedCount === 1 ? "file" : "files"} to timeline`
                  : `Imported ${added.map((a) => a.name).join(", ")}`,
            })
          );
        }
      }}
      onDropAssetOnStage={(assetId) => {
        const curProj = projectRef.current;
        const curTl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
        const hasV1 = (curTl?.video_clips.some((c) => c.track === 1) ?? false);
        void handleDropAssetOnTrack(assetId, hasV1 ? "v2" : "v1", hasV1 ? currentTime : 0);
      }}
      onQuickPrompt={(p) => {
        selectMediumRightTab("agent");
        setComposerDraft({ id: Date.now(), text: p });
      }}
      onImportMedia={() => {
        if (layoutMode === "medium") selectMediumRightTab("media");
        else if (layoutMode === "compact") selectCompactTab("media");
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent("cutgraph:import-media"));
        });
      }}
      duckMultiplier={duckingMultiplierForStrength(effectiveSettings.audio.duckingStrength)}
    />
    </ErrorBoundary>
  );

  const agentEl = (
    <AgentPanel
      assets={projectAssets}
      timeline={displayTimeline}
      getCurrentTime={getCurrentTime}
      selectedClipId={selectedClipId}
      skill={skill}
      onSkillChange={setSkill}
      styleRules={styleRules}
      onStyleRulesChange={setStyleRules}
      storyPlan={project?.story_plan ?? null}
      onRemoveStoryBeat={stableRemoveStoryBeat}
      onAssembleFromPlan={stableAssembleFromPlan}
      duelCards={projectDuels}
      onResolveDuel={stableResolveDuel}
      pendingDiff={project?.pending_diff ?? null}
      onResolveHunk={stableResolveHunk}
      onResolveHunkBatch={stableResolveHunkBatch}
      onAcceptAllDiff={stableAcceptAllDiff}
      onRejectAllDiff={stableRejectAllDiff}
      diffPreviewMode={diffPreviewMode}
      onDiffPreviewModeChange={setDiffPreviewMode}
      messages={messages}
      queuedPrompts={queuedPrompts}
      onSendPrompt={stableSendPrompt}
      pinnedTargets={pinnedTargets}
      onRemovePin={handleRemovePinnedTarget}
      onAttachFiles={handleAttachFiles}
      onOpenFolder={stableOpenFolder}
      onOpenExport={stableOpenExport}
      onOpenAiSettings={stableOpenAiSettings}
      onOpenSettings={stableOpenStudioSettings}
      defaultCaptionStyle={effectiveSettings.audio.defaultCaptionStyle}
      onUndo={handleUndo}
      canUndo={projectHistory.canUndo}
      onCreateBranch={stableCreateBranch}
      onGenerateCaptions={stableGenerateCaptions}
      onSmartReframe={stableCreateVerticalBranch}
      onAutoMatchBRoll={stableAutoMatchBRoll}
      onFindHighlights={stableFindHighlights}
      onColorMatchClips={stableColorMatchClips}
      onAddSourceCredits={stableAddSourceCredits}
      onForkHighlight={stableForkHighlight}
      onSwapSourcedResource={stableSwapSourcedResource}
      onConfirmResourcePicker={stableConfirmResourcePicker}
      onDismissResourcePicker={stableDismissResourcePicker}
      onCompactChat={stableCompactChat}
      onClearChat={stableClearChat}
      connectors={connectors}
      onOpenConnectors={stableOpenConnectors}
      onApproveProposal={stableApproveProposal}
      onCancelCurrent={handleCancelCurrent}
      onRemoveQueued={handleRemoveQueued}
      onVisualIndex={stableVisualIndex}
      onCritiqueCut={stableCritiqueCut}
      onRefineFromReview={stableRefineFromReview}
      onSeekToTime={stableSeekToTime}
      autoReview={autoReview}
      autoReviewMode={effectiveSettings.director.autoReview}
      onToggleAutoReview={stableToggleAutoReview}
      autonomy={autonomy}
      onAutonomyChange={setAutonomy}
      critique={vlmCritique}
      hasClips={
        (displayTimeline?.video_clips.length ?? 0) > 0 ||
        (displayTimeline?.overlays.length ?? 0) > 0
      }
      busy={busy}
      busyLabel={busyLabel}
      liveThinking={liveThinking}
      aiConnected={aiConnected}
      aiModel={activeModelInfo.name}
      aiModelSource={activeModelInfo.source}
      composerDraft={composerDraft}
    />
  );

  const timelineEl = (
    <ErrorBoundary
      compact
      title="Timeline Panel Error"
      description="The timeline encountered a render error. Your project data is safe."
      onReturnToProjects={stableOpenGallery}
    >
      <TimelinePanel
      timeline={displayTimeline}
      assets={projectAssets}
      pendingDiff={project?.pending_diff ?? null}
      agentBusy={busy}
      lintReport={project?.lint_report ?? null}
      currentTime={currentTime}
      selectedClipId={selectedClipId}
      onSelectClip={handleSelectClipId}
      onSeek={handleUserSeek}
      onScrubbingChange={setIsScrubbingTimeline}
      onSwapAlt={(clipId) =>
        void updateActiveTimeline((tl) => swapClipAlternative(tl, clipId))
      }
      onAdjustClipDuration={(clipId, delta) =>
        void updateActiveTimeline((tl) =>
          repackV1Timeline({
            ...tl,
            video_clips: tl.video_clips.map((c) =>
              c.id === clipId
                ? { ...c, duration: Math.max(0.6, Math.round((c.duration + delta) * 100) / 100) }
                : c
            ),
          })
        )
      }
      onTrimClipStart={(clipId, deltaStartSec) =>
        void updateActiveTimeline((tl) =>
          repackV1Timeline({
            ...tl,
            video_clips: tl.video_clips.map((c) => {
              if (c.id !== clipId) return c;
              const asset = project?.assets.find((a) => a.id === c.asset_id);
              const nextDur = Math.max(0.6, Math.round((c.duration - deltaStartSec) * 100) / 100);
              const nextSourceIn =
                asset?.kind === "video"
                  ? Math.max(0, Math.round((c.source_in + deltaStartSec * (c.speed || 1)) * 100) / 100)
                  : c.source_in;
              return { ...c, duration: nextDur, source_in: nextSourceIn };
            }),
          })
        )
      }
      onSetClipTransition={(clipId: string, kind: TransitionKind) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          video_clips: tl.video_clips.map((c) =>
            c.id === clipId
              ? { ...c, transition_in: kind, transition_sec: kind === "cut" ? 0 : 0.4 }
              : c
          ),
        }))
      }
      onSetClipSpeed={(clipId: string, speed: number) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          video_clips: tl.video_clips.map((c) =>
            c.id === clipId ? { ...c, speed, speed_ramp: null } : c
          ),
        }))
      }
      onSetClipVolume={(clipId: string, volume: number) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          video_clips: tl.video_clips.map((c) =>
            c.id === clipId ? { ...c, volume } : c
          ),
        }))
      }
      onSetClipMotion={(clipId, preset) => {
        const map = {
          zoom_in: { start_scale: 1.0, end_scale: 1.1, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
          zoom_out: { start_scale: 1.1, end_scale: 1.0, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "ease_in_out" as const },
          pan_right: { start_scale: 1.08, end_scale: 1.08, start_x: 0.42, start_y: 0.5, end_x: 0.58, end_y: 0.5, easing: "ease_in_out" as const },
          pan_left: { start_scale: 1.08, end_scale: 1.08, start_x: 0.58, start_y: 0.5, end_x: 0.42, end_y: 0.5, easing: "ease_in_out" as const },
          static: { start_scale: 1.0, end_scale: 1.0, start_x: 0.5, start_y: 0.5, end_x: 0.5, end_y: 0.5, easing: "linear" as const },
        };
        void updateActiveTimeline((tl) => ({
          ...tl,
          video_clips: tl.video_clips.map((c) =>
            c.id === clipId ? { ...c, motion: map[preset] } : c
          ),
        }));
      }}
      onNudgeClipBrightness={(clipId, delta) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          video_clips: tl.video_clips.map((c) =>
            c.id === clipId
              ? {
                  ...c,
                  color: {
                    ...c.color,
                    brightness: Math.max(
                      -0.25,
                      Math.min(0.25, Math.round((c.color.brightness + delta) * 100) / 100)
                    ),
                  },
                }
              : c
          ),
        }))
      }
      onUpdateClip={(clip: VideoClip) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          video_clips: tl.video_clips.map((c) => (c.id === clip.id ? clip : c)),
        }))
      }
      onSetScene3dStyle={(assetId, style) => {
        if (!project) return;
        void persistProject({
          ...project,
          assets: project.assets.map((a) =>
            a.id === assetId && a.scene_config
              ? { ...a, scene_config: { ...a.scene_config, style } }
              : a
          ),
        });
      }}
      onDuplicateClip={(clipId: string) =>
        void updateActiveTimeline((tl) => duplicateClipInTimeline(tl, clipId))
      }
      onReorderV1Clip={(draggedId: string, targetId: string, side: "before" | "after") =>
        void updateActiveTimeline((tl) => {
          if (isTrackLocked(tl, "V1")) return tl;
          const v1 = tl.video_clips
            .filter((c) => c.track === 1)
            .sort((a, b) => a.timeline_start - b.timeline_start);
          const fromIdx = v1.findIndex((c) => c.id === draggedId);
          const toIdx = v1.findIndex((c) => c.id === targetId);
          if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return tl;
          const adj = fromIdx < toIdx ? toIdx - 1 : toIdx;
          const insertAt = side === "after" ? adj + 1 : adj;
          const [moved] = v1.splice(fromIdx, 1);
          v1.splice(insertAt, 0, moved!);
          const other = tl.video_clips.filter((c) => c.track !== 1);
          return repackV1Timeline({ ...tl, video_clips: [...v1, ...other] }, true);
        })
      }
      onMoveClipTrack={(clipId: string, targetTrack: 1 | 2, atTime: number) => {
        void updateActiveTimeline((tl) => {
          const target = tl.video_clips.find((c) => c.id === clipId);
          if (!target || target.track === targetTrack) return tl;
          const cleanTime = Math.max(0, Math.round(atTime * 10) / 10);

          if (targetTrack === 2) {
            const promoted: VideoClip = {
              ...target,
              track: 2,
              timeline_start: cleanTime,
              layout: target.layout && target.layout !== "full" ? target.layout : "pip",
              motion:
                target.motion.start_scale >= 0.8
                  ? {
                      start_scale: 0.34,
                      end_scale: 0.34,
                      start_x: 0.8,
                      start_y: 0.22,
                      end_x: 0.8,
                      end_y: 0.22,
                      easing: "ease_in_out",
                    }
                  : target.motion,
            };
            const remaining = tl.video_clips.filter((c) => c.id !== clipId);
            const repacked = repackV1Timeline({ ...tl, video_clips: [...remaining, promoted] }, true);
            window.dispatchEvent(
              new CustomEvent("cutgraph:toast", {
                detail: `Moved to V2 (PiP) · ${target.label || target.asset_id}`,
              })
            );
            return repacked;
          }

          // targetTrack === 1: bring V2 clip cleanly into V1 main filmstrip at dropped slot!
          const v1Sorted = tl.video_clips
            .filter((c) => c.track === 1 && c.id !== clipId)
            .sort((a, b) => a.timeline_start - b.timeline_start);
          const others = tl.video_clips.filter((c) => c.track !== 1 && c.id !== clipId);
          let insertIdx = v1Sorted.findIndex(
            (c) => c.timeline_start + c.duration * 0.5 > cleanTime
          );
          if (insertIdx < 0) insertIdx = v1Sorted.length;

          const demoted: VideoClip = {
            ...target,
            track: 1,
            layout: "full",
            motion:
              target.motion.start_scale < 0.8
                ? {
                    start_scale: 1.0,
                    end_scale: 1.09,
                    start_x: 0.48,
                    start_y: 0.5,
                    end_x: 0.52,
                    end_y: 0.5,
                    easing: "ease_in_out",
                  }
                : target.motion,
          };
          const nextV1 = [...v1Sorted];
          nextV1.splice(insertIdx, 0, demoted);
          const repacked = repackV1Timeline(
            { ...tl, video_clips: [...nextV1, ...others] },
            true
          );
          window.dispatchEvent(
            new CustomEvent("cutgraph:toast", {
              detail: `Moved to V1 (#${insertIdx + 1}) · ${target.label || target.asset_id}`,
            })
          );
          return repacked;
        });
        setSelectedClipId(clipId);
      }}
      onUpdateAudio={(audio: AudioClip) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          audio_clips: tl.audio_clips.map((a) => (a.id === audio.id ? audio : a)),
        }))
      }
      onDeleteAudio={(audioId: string) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          audio_clips: tl.audio_clips.filter((a) => a.id !== audioId),
        }))
      }
      onDeleteClip={(clipId, forceRipple) => {
        setSelectedClipId(null);
        const doRipple = forceRipple !== undefined ? forceRipple : rippleEnabled;
        void updateActiveTimeline((tl) => deleteClipsFromTimeline(tl, [clipId], doRipple));
      }}
      onBatchUpdateClips={(clipIds, patch) => {
        const idSet = new Set(clipIds);
        void updateActiveTimeline((tl) => ({
          ...tl,
          video_clips: tl.video_clips.map((c) => (idSet.has(c.id) ? { ...c, ...patch } : c)),
        }));
      }}
      onBatchDeleteClips={(clipIds, forceRipple) => {
        setSelectedClipId(null);
        const doRipple = forceRipple !== undefined ? forceRipple : rippleEnabled;
        void updateActiveTimeline((tl) => deleteClipsFromTimeline(tl, clipIds, doRipple));
      }}
      rippleEnabled={rippleEnabled}
      onToggleRipple={toggleRippleMode}
      copiedAttrLabel={clipAttrs.copiedAttrs?.sourceLabel ?? null}
      onCopyClipAttributes={(clip) => {
        const copied = clipAttrs.copyFromClip(clip);
        flashToast(`Copied look from ${copied.sourceLabel} (⌥⌘C)`);
      }}
      onPasteClipAttributes={(clipIds) => {
        if (!activeBaseTimeline) return;
        const unlockedIds = clipIds.filter((id) => {
          const c = activeBaseTimeline.video_clips.find((v) => v.id === id);
          return c && !isTrackLocked(activeBaseTimeline, `V${c.track}`);
        });
        const lockedSkipped = clipIds.length - unlockedIds.length;
        if (unlockedIds.length === 0) {
          flashToast("Target track is locked — unlock track header to paste look");
          return;
        }
        const applied = clipAttrs.applyToTimeline(activeBaseTimeline, unlockedIds);
        if (!applied) return;
        void updateActiveTimeline((tl) => {
          const res = clipAttrs.applyToTimeline(tl, unlockedIds);
          return res ? res.next : tl;
        });
        const skippedNote = lockedSkipped > 0 ? ` (${lockedSkipped} locked skipped)` : "";
        flashToast(
          `Pasted clip attributes onto ${applied.count} clip${applied.count === 1 ? "" : "s"}${skippedNote}`
        );
      }}
      onSplitAtPlayhead={() => {
        void handleSplitAtPlayhead();
      }}
      onDetachAudio={(clipId) => handleDetachAudio(clipId)}
      onMoveClip={(clipId, dir) =>
        void updateActiveTimeline((tl) => {
          const v1 = tl.video_clips
            .filter((c) => c.track === 1)
            .sort((a, b) => a.timeline_start - b.timeline_start);
          const idx = v1.findIndex((c) => c.id === clipId);
          const target = idx + dir;
          if (idx < 0 || target < 0 || target >= v1.length) return tl;
          [v1[idx], v1[target]] = [v1[target]!, v1[idx]!];
          const other = tl.video_clips.filter((c) => c.track !== 1);
          return repackV1Timeline({ ...tl, video_clips: [...v1, ...other] }, true);
        })
      }
      onAddGraphic={(atTime: number) => {
        const newId = `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const tStart = Math.round(atTime * 10) / 10;
        void updateActiveTimeline((tl) => ({
          ...tl,
          overlays: [
            ...tl.overlays,
            {
              id: newId,
              kind: "title",
              animation: "slide_up",
              timeline_start: tStart,
              duration: 3.0,
              text: "Your Title",
              subtext: "",
              x: 0.5,
              y: 0.5,
              font_size: 52,
              color: "#FFFFFF",
              bg_color: "rgba(10,12,18,0.65)",
              accent_color: "#6c8cff",
            },
          ],
        }));
        // Nudge playhead +0.45s past entrance fade so the new title is immediately visible on canvas!
        handleUserSeek(Math.round((tStart + 0.45) * 100) / 100);
        window.dispatchEvent(new CustomEvent("cutgraph:edit-overlay", { detail: newId }));
      }}
      onAddMotionTemplate={(templateId: MotionTemplateId, atTime: number) => {
        const def = MOTION_TEMPLATES[templateId];
        if (!def) return;
        const newId = `tpl-${templateId}-${Date.now().toString(36).slice(-4)}`;
        const tStart = Math.max(0, Math.round(atTime * 10) / 10);
        const props = { ...def.defaultProps };
        const renderCode = compileMotionTemplateToCode(templateId, props);
        const accent =
          typeof props.accentColor === "string"
            ? props.accentColor
            : typeof props.strokeColor === "string"
            ? props.strokeColor
            : "#6ea8fe";
        const newOverlay: OverlayClip = {
          id: newId,
          kind: "custom_canvas",
          animation: "fade",
          timeline_start: tStart,
          duration: def.defaultDuration,
          text: def.label,
          subtext: null,
          x: 0.5,
          y: 0.5,
          font_size: 46,
          color: "#FFFFFF",
          bg_color: "rgba(10,12,18,0.58)",
          accent_color: accent,
          render_code: renderCode,
          template_id: templateId,
          template_props: props,
        };
        void updateActiveTimeline((tl) => ({
          ...tl,
          overlays: [...tl.overlays, newOverlay].sort(
            (a, b) => a.timeline_start - b.timeline_start
          ),
        }));
        // Nudge playhead slightly into the template so its animation is immediately visible
        handleUserSeek(Math.round((tStart + Math.min(0.8, def.defaultDuration * 0.25)) * 100) / 100);
        window.dispatchEvent(new CustomEvent("cutgraph:select-overlay", { detail: newId }));
        flashToast(`Added ${def.label} template — click Props to customize`);
      }}
      onRecordVoiceover={async (blob: Blob, startSec: number, durationSec: number) => {
        const curProj = projectRef.current;
        if (!curProj) return;
        const ext = blob.type.includes("mp4") ? "m4a" : "webm";
        const fname = `voiceover_${Math.round(startSec)}s.${ext}`;
        const mimeType = blob.type || "audio/webm";
        let uploaded: Awaited<ReturnType<typeof uploadProjectFile>>;
        if (!isDesktopApp()) {
          const voiceFile = new File([blob], fname, { type: mimeType });
          uploaded = await uploadProjectFileRaw(curProj.project_dir, voiceFile);
        } else {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result || ""));
            r.onerror = reject;
            r.readAsDataURL(blob);
          });
          const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : "";
          uploaded = await uploadProjectFile({
            projectDir: curProj.project_dir,
            filename: fname,
            mimeType,
            base64,
          });
        }
        const nextProj = uploaded.project ?? curProj;
        const asset = uploaded.asset;
        if (asset) {
          const baseTl = nextProj.branches[nextProj.active_branch];
          if (baseTl) {
            const tl = nextProj.pending_diff
              ? materializeDiff(baseTl, nextProj.pending_diff, true)
              : baseTl;
            const voClip: AudioClip = {
              id: `vo-${Date.now()}`,
              asset_id: asset.id,
              track: 1,
              timeline_start: Math.max(0, Math.round(startSec * 10) / 10),
              duration: Math.max(0.5, Math.round((asset.duration_sec || durationSec) * 10) / 10),
              source_in: 0,
              volume: 1.0,
              fade_in: 0.15,
              fade_out: 0.25,
              duck_under_speech: false,
            };
            const preservedAudio = tl.audio_clips.map((ac) =>
              ac.track === 2 ? { ...ac, duck_under_speech: true } : ac
            );
            await persistProject({
              ...nextProj,
              pending_diff: null,
              branches: {
                ...nextProj.branches,
                [nextProj.active_branch]: {
                  ...tl,
                  voice_enhance: true,
                  audio_clips: [...preservedAudio, voClip],
                },
              },
            });
            flashToast(`Added voiceover (${voClip.duration.toFixed(1)}s) on A1 VO + Studio Voice EQ`);
          }
        }
      }}
      onDuplicateOverlay={(overlayId: string) => {
        void handleDuplicateOverlay(overlayId);
      }}
      onUpdateOverlay={(ov: OverlayClip) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          overlays: tl.overlays.map((o) => (o.id === ov.id ? ov : o)),
        }))
      }
      onDeleteOverlay={(overlayId: string) =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          overlays: tl.overlays.filter((o) => o.id !== overlayId),
        }))
      }
      onColorLookChange={(look: ColorLook) =>
        void updateActiveTimeline((tl) => ({ ...tl, color_look: look }))
      }
      onLutPresetChange={(lut: LutPreset) =>
        void updateActiveTimeline((tl) => ({ ...tl, lut_preset: lut }))
      }
      onAddAdjustmentLayer={(atTime: number) =>
        void updateActiveTimeline((tl) => {
          const id = `adj_${Date.now().toString(36).slice(-4)}`;
          const adjClip: VideoClip = {
            id,
            asset_id: "adjustment",
            track: 3,
            timeline_start: Math.max(0, Math.round(atTime * 10) / 10),
            duration: 4.0,
            source_in: 0,
            motion: {
              start_scale: 1,
              end_scale: 1,
              start_x: 0.5,
              start_y: 0.5,
              end_x: 0.5,
              end_y: 0.5,
              easing: "linear",
            },
            transition_in: "cut",
            transition_sec: 0,
            color: {
              brightness: 0,
              contrast: 1.06,
              saturation: 1.05,
              lut_preset: "kodak_2383",
            },
            speed: 1,
            volume: 0,
            label: "Adjustment Layer",
            alternatives: [],
            opacity: 1,
            is_adjustment_layer: true,
          };
          setSelectedClipId(id);
          return { ...tl, video_clips: [...tl.video_clips, adjClip] };
        })
      }
      onToggleTrackMute={(trackKey: string) =>
        void updateActiveTimeline((tl) => {
          const cur = tl.track_states?.[trackKey] ?? {};
          return {
            ...tl,
            track_states: {
              ...(tl.track_states ?? {}),
              [trackKey]: { ...cur, muted: !cur.muted },
            },
          };
        })
      }
      onToggleTrackLock={(trackKey: string) =>
        void updateActiveTimeline((tl) => {
          const cur = tl.track_states?.[trackKey] ?? {};
          const nextLocked = !cur.locked;
          flashToast(`${nextLocked ? "Locked" : "Unlocked"} track ${trackKey}`);
          return {
            ...tl,
            track_states: {
              ...(tl.track_states ?? {}),
              [trackKey]: { ...cur, locked: nextLocked },
            },
          };
        })
      }
      onToggleLetterbox={() =>
        void updateActiveTimeline((tl) => ({ ...tl, letterbox: !tl.letterbox }))
      }
      onToggleVignette={() =>
        void updateActiveTimeline((tl) => ({ ...tl, vignette: !tl.vignette }))
      }
      onToggleGrain={() =>
        void updateActiveTimeline((tl) => ({
          ...tl,
          film_grain: (tl.film_grain ?? 0) > 0.05 ? 0 : 0.28,
        }))
      }
      onToggleChapterBar={() =>
        void updateActiveTimeline((tl) => ({ ...tl, chapter_bar: !tl.chapter_bar }))
      }
      onToggleSoundFx={() =>
        void updateActiveTimeline((tl) => ({ ...tl, sound_fx: !tl.sound_fx }))
      }
      onToggleVoiceEnhance={() =>
        void updateActiveTimeline((tl) => ({ ...tl, voice_enhance: !tl.voice_enhance }))
      }
      onTightenSpeech={() => {
        if (!project || !activeBaseTimeline) return;
        const res = tightenSpeechTimeline(activeBaseTimeline, project.assets);
        const diff = computeTimelineDiff(
          `diff-silence-${Date.now()}`,
          "Remove silences & enable Studio Voice EQ",
          activeBaseTimeline,
          res.timeline
        );
        if (diff.hunks.length === 0) {
          pushMsg("assistant", "Speech pacing is already tight — no dead silences (>0.65s) found.");
          return;
        }
        setDiffPreviewMode("after");
        void persistProject({ ...project, pending_diff: diff });
        pushMsg(
          "assistant",
          `Removed ${res.removedSec.toFixed(1)}s of silence across ${res.cutsCreated} cuts and enabled Studio Voice EQ (${diff.hunks.length} changes ready).`
        );
      }}
      onColorMatchClips={stableColorMatchClips}
      onAddSourceCredits={stableAddSourceCredits}
      onSmartReframe={stableCreateVerticalBranch}
      onFindHighlights={stableFindHighlights}
      onDeleteTranscriptRange={stableDeleteTranscriptRange}
      onRemoveFillers={stableRemoveFillers}
      onGenerateCaptions={stableGenerateCaptions}
      onAutoMatchBRoll={stableAutoMatchBRoll}
      onTranscribeSpeech={stableTranscribeSpeech}
      onSynthesizeScript={stableSynthesizeScript}
      onResolveHunk={(id, status) => void handleResolveHunk(id, status)}
      onAcceptAllDiff={() => void handleAcceptAllDiff()}
      onRejectAllDiff={() => void handleRejectAllDiff()}
      onAutoFixLint={() => {
        if (!project) return;
        void lintAndFixProject(project.project_dir, true).then(({ project: p, report }) => {
          const tl = p.branches[p.active_branch];
          if (tl) {
            const paced = polishPacingWithDropsAndJLCuts(tl, p.assets);
            const nextProj: Project = {
              ...p,
              branches: { ...p.branches, [p.active_branch]: paced.timeline },
            };
            void persistProject(nextProj, true);
            const extras: string[] = [];
            if (paced.dropsAligned > 0) extras.push(`${paced.dropsAligned} drop-synced`);
            if (paced.jCutsApplied > 0) extras.push(`${paced.jCutsApplied} J-cuts`);
            flashToast(
              `Auto-Polish: ${report.score}/100${extras.length ? ` · ${extras.join(", ")}` : ""} (⌘Z to undo)`
            );
          } else {
            void persistProject(p, true);
            flashToast(`Auto-Polish: ${report.score}/100 (⌘Z to undo)`);
          }
        });
      }}
      selectedOverlayId={selectedOverlayId}
      onSelectOverlayId={handleSelectOverlayId}
      selectedAudioId={selectedAudioId}
      onSelectAudioId={handleSelectAudioId}
      busyAgent={busy}
      onResizeHeight={(deltaY, maxH) => {
        const cap = maxH ?? 440;
        setTimelineHeight((h) => Math.max(190, Math.min(cap, h + deltaY)));
      }}
      onClampMaxHeight={(maxH) => {
        setTimelineHeight((h) => (h > maxH ? Math.max(190, maxH) : h));
      }}
      onDropAssetOnTrack={(assetId, track, atTime) =>
        void handleDropAssetOnTrack(assetId, track, atTime)
      }
      onDropOsFilesOnTrack={handleDropOsFilesOnTrack}
      defaultSnapEnabled={effectiveSettings.studio.snapByDefault}
      defaultCaptionStyle={effectiveSettings.audio.defaultCaptionStyle}
    />
    </ErrorBoundary>
  );

  const handleAddGraphicAt = useCallback(
    (atTime: number) => {
      const newId = `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const tStart = Math.round(atTime * 10) / 10;
      void updateActiveTimeline((tl) => ({
        ...tl,
        overlays: [
          ...tl.overlays,
          {
            id: newId,
            kind: "title",
            animation: "slide_up",
            timeline_start: tStart,
            duration: 3.0,
            text: "Your Title",
            subtext: "",
            x: 0.5,
            y: 0.5,
            font_size: 52,
            color: "#FFFFFF",
            bg_color: "rgba(10,12,18,0.65)",
            accent_color: "#6c8cff",
          },
        ],
      }));
      // Nudge playhead +0.45s past entrance fade so the new title is immediately visible on canvas!
      handleUserSeek(Math.round((tStart + 0.45) * 100) / 100);
      window.dispatchEvent(new CustomEvent("cutgraph:edit-overlay", { detail: newId }));
    },
    [updateActiveTimeline, handleUserSeek]
  );

  const handleAutoPolishTimeline = useCallback(() => {
    const curProj = projectRef.current;
    if (!curProj) return;
    void lintAndFixProject(curProj.project_dir, true).then(({ project: p, report }) => {
      const tl = p.branches[p.active_branch];
      if (tl) {
        const paced = polishPacingWithDropsAndJLCuts(tl, p.assets);
        const nextProj: Project = {
          ...p,
          branches: { ...p.branches, [p.active_branch]: paced.timeline },
        };
        void persistProject(nextProj, true);
        const extras: string[] = [];
        if (paced.dropsAligned > 0) extras.push(`${paced.dropsAligned} drop-synced`);
        if (paced.jCutsApplied > 0) extras.push(`${paced.jCutsApplied} J-cuts`);
        flashToast(
          `Auto-Polish: ${report.score}/100${extras.length ? ` · ${extras.join(", ")}` : ""} (⌘Z to undo)`
        );
      } else {
        void persistProject(p, true);
        flashToast(`Auto-Polish: ${report.score}/100 (⌘Z to undo)`);
      }
    });
  }, [persistProject, flashToast]);

  const handleNativeMenuActionRef = useRef<(id: string) => void>(() => {});
  handleNativeMenuActionRef.current = (id: string) => {
    const curProj = projectRef.current;
    const curTl = curProj ? curProj.branches[curProj.active_branch] ?? null : null;
    switch (id) {
      case "menu.check_updates":
        void (async () => {
          const controller = updaterRef.current;
          if (!controller) return;
          const targetChannel = effectiveSettingsRef.current.updates.channel;
          const res = await controller.checkForUpdates({
            channel: targetChannel,
            silent: false,
            autoDownload: effectiveSettingsRef.current.updates.autoDownload,
          });
          if (res.phase === "up_to_date") {
            flashToast(
              `✓ OpenVideo v${res.currentVersion} is up to date (${targetChannel === "beta" ? "Beta" : "Stable"})`
            );
          } else if (res.update) {
            setShowUpdateModal(true);
          } else if (res.error) {
            flashToast(`Update check failed: ${res.error}`);
          }
        })();
        break;
      case "menu.settings":
        setSettingsModalTab((prev) => (prev ? null : "ai"));
        break;
      case "menu.connectors":
        setConnectorsModalTab("gdrive");
        break;
      case "menu.new_project":
        stableCreateBlankProject();
        break;
      case "menu.open_folder":
        setShowOpenModal(true);
        break;
      case "menu.import_media":
        if (layoutMode === "medium") selectMediumRightTab("media");
        else if (layoutMode === "compact") selectCompactTab("media");
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent("cutgraph:import-media"));
        });
        break;
      case "menu.import_web":
        if (layoutMode === "medium") selectMediumRightTab("media");
        else if (layoutMode === "compact") selectCompactTab("media");
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent("cutgraph:open-web-import"));
        });
        break;
      case "menu.save_project":
        if (curProj) {
          void projectSaverRef.current!.enqueue(curProj, { debounceMs: 0 }).then((ok) => {
            if (ok) flashToast("Project saved (⌘S)");
          });
        }
        break;
      case "menu.export_video":
        if (
          exportBusyRef.current ||
          (curProj &&
            curTl &&
            (curTl.video_clips.length > 0 || curTl.overlays.length > 0))
        ) {
          stableOpenExport();
        } else if ((curProj?.pending_diff?.hunks?.length ?? 0) > 0) {
          flashToast("Accept pending AI changes first to export");
        } else {
          flashToast("Add clips or graphics to the timeline before exporting");
        }
        break;
      case "menu.undo_timeline":
        if (handleUndo()) {
          flashToast("Undid edit");
        } else {
          flashToast("Nothing to undo");
        }
        break;
      case "menu.redo_timeline":
        if (handleRedo()) {
          flashToast("Redid edit");
        } else {
          flashToast("Nothing to redo");
        }
        break;
      case "menu.inline_edit":
        focusComposerWithContext();
        break;
      case "menu.split_clip": {
        const splitStatus = handleSplitAtPlayhead();
        if (splitStatus === "split") {
          flashToast(`Split clip at ${currentTimeRef.current.toFixed(1)}s`);
        } else if (splitStatus === "none") {
          flashToast("Move playhead inside a clip to split");
        }
        break;
      }
      case "menu.duplicate_clip":
        if (selectedClipId && curProj && curTl) {
          const targetClip = curTl.video_clips.find((c) => c.id === selectedClipId);
          if (targetClip && isTrackLocked(curTl, `V${targetClip.track}`)) {
            flashToast(`Track V${targetClip.track} is locked — unlock header to duplicate`);
            break;
          }
          const duped = duplicateClipInTimeline(curTl, selectedClipId);
          void persistProject({
            ...curProj,
            branches: { ...curProj.branches, [curProj.active_branch]: duped },
          });
          flashToast("Duplicated clip (⌘D)");
        } else if (selectedOverlayIdRef.current && curProj && curTl) {
          if (!handleDuplicateOverlay(selectedOverlayIdRef.current)) {
            flashToast("Select a clip or graphic on the timeline to duplicate");
          }
        } else {
          flashToast("Select a clip or graphic on the timeline to duplicate");
        }
        break;
      case "menu.add_graphic":
        if (curTl) {
          handleAddGraphicAt(currentTimeRef.current);
        }
        break;
      case "menu.reframe_vertical":
        if (curTl) stableCreateVerticalBranch();
        break;
      case "menu.auto_polish":
        handleAutoPolishTimeline();
        break;
      case "menu.color_match":
        if (curTl) stableColorMatchClips();
        break;
      case "menu.auto_captions":
        if (curTl) stableGenerateCaptions(effectiveSettingsRef.current.audio.defaultCaptionStyle);
        break;
      case "menu.view_tracks":
      case "menu.view_cards":
      case "menu.view_transcript": {
        const mode = id === "menu.view_transcript" ? "transcript" : "tracks";
        if (layoutMode === "compact") selectCompactTab("timeline");
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent("cutgraph:set-timeline-view", { detail: mode }));
        });
        break;
      }
      case "menu.zoom_in":
        window.dispatchEvent(new CustomEvent("cutgraph:timeline-zoom", { detail: { delta: 8 } }));
        break;
      case "menu.zoom_out":
        window.dispatchEvent(new CustomEvent("cutgraph:timeline-zoom", { detail: { delta: -8 } }));
        break;
      case "menu.zoom_fit":
        window.dispatchEvent(new CustomEvent("cutgraph:timeline-zoom", { detail: { fit: true } }));
        break;
      case "menu.toggle_snap":
        window.dispatchEvent(new CustomEvent("cutgraph:toggle-snap"));
        break;
      case "menu.shortcuts":
        setShowShortcutsModal((v) => !v);
        break;
      case "menu.release_notes":
        void handleOpenReleasePage();
        break;
    }
  };

  useEffect(() => {
    if (!isDesktopApp()) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen<string>("openvideo://menu-action", (event) => {
      if (typeof event.payload === "string") {
        handleNativeMenuActionRef.current(event.payload);
      }
    })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const sharedModalsEl = (
    <>
      {showOpenModal && (
        <OpenFolderModal
          onClose={() => setShowOpenModal(false)}
          onIndex={handleIndexFolder}
          onCreateBlank={handleCreateBlankProject}
          busy={busy}
        />
      )}

      {settingsModalTab && (
        <SettingsModal
          settings={appSettings}
          projectOverride={projectSettingsOverride}
          projectName={project?.name}
          projectDir={project?.project_dir}
          settingsPath={settingsPath}
          projectSettingsPath={projectSettingsPath}
          connectors={connectors}
          initialTab={settingsModalTab}
          updateState={updateState}
          onCheckForUpdates={handleCheckForUpdates}
          onDownloadUpdate={handleDownloadUpdate}
          onRestartToUpdate={handleRestartToUpdate}
          onOpenReleasePage={handleOpenReleasePage}
          onSave={handleSaveSettings}
          onOpenConnectors={stableOpenConnectors}
          onClose={() => setSettingsModalTab(null)}
        />
      )}

      {showUpdateModal && updateState.update && (
        <UpdateModal
          updateState={updateState}
          hasActiveProject={Boolean(project)}
          onDownload={handleDownloadUpdate}
          onRestartToUpdate={handleRestartToUpdate}
          onOpenReleasePage={handleOpenReleasePage}
          onDismiss={handleDismissUpdate}
          onClose={() => setShowUpdateModal(false)}
        />
      )}

      {showShortcutsModal && (
        <ShortcutsModal onClose={() => setShowShortcutsModal(false)} />
      )}

      {connectorsModalTab && (
        <ConnectorsModal
          connectors={connectors}
          initialTab={connectorsModalTab}
          projectDir={project?.project_dir ?? null}
          onConnectorsChange={setConnectors}
          onImportedProject={(nextProj, summary) => {
            if (nextProj.project_dir !== projectRef.current?.project_dir) {
              resetProjectSessionState(nextProj.project_dir);
            }
            projectRef.current = nextProj;
            setProject(nextProj);
            setStudioView("editor");
            refreshAvailableProjects();
            pushMsg("assistant", summary);
          }}
          onClose={() => setConnectorsModalTab(null)}
        />
      )}
    </>
  );

  const ffmpegInstallCmd = (() => {
    const ua = typeof navigator !== "undefined" ? `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase() : "";
    if (ua.includes("mac")) return "brew install ffmpeg";
    if (ua.includes("win")) return "winget install Gyan.FFmpeg";
    return "sudo apt install ffmpeg";
  })();

  const statusBannerEl =
    backendError && !backendBannerDismissed ? (
      <div className="studio-status-banner error" role="alert" data-testid="backend-error-banner">
        <div className="studio-status-banner-left">
          <AlertTriangle size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
          <span className="studio-status-banner-text">
            <strong>Local backend unreachable:</strong> {backendError}
          </span>
        </div>
        <div className="studio-status-banner-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={retryingHealth}
            onClick={() => void checkStudioHealth(false)}
          >
            <RefreshCw size={11} className={retryingHealth ? "spin" : ""} />
            <span>{retryingHealth ? "Retrying…" : "Retry"}</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setBackendBannerDismissed(true)}
            aria-label="Dismiss backend warning"
          >
            <X size={13} />
          </button>
        </div>
      </div>
    ) : ffmpegMissing && !ffmpegBannerDismissed ? (
      <div className="studio-status-banner warn" role="status" data-testid="ffmpeg-missing-banner">
        <div className="studio-status-banner-left">
          <AlertTriangle size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
          <span className="studio-status-banner-text">
            <strong>FFmpeg not detected.</strong> Video indexing and MP4 export require FFmpeg &amp; FFprobe — install with{" "}
            <code>{ffmpegInstallCmd}</code> then recheck.
          </span>
        </div>
        <div className="studio-status-banner-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={retryingHealth}
            onClick={() => void checkStudioHealth(false)}
          >
            <RefreshCw size={11} className={retryingHealth ? "spin" : ""} />
            <span>{retryingHealth ? "Checking…" : "Recheck"}</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setFfmpegBannerDismissed(true)}
            aria-label="Dismiss FFmpeg notice"
          >
            <X size={13} />
          </button>
        </div>
      </div>
    ) : null;

  const topBarExportStatus = useMemo<TopBarExportStatus | null>(() => {
    if (exportJob.busy && exportJob.projectDir === project?.project_dir) {
      return {
        busy: true,
        percent: Math.max(0, Math.min(100, Math.round(exportJob.liveProgress?.percent ?? 0))),
        ready: false,
        stage: exportJob.liveProgress?.stage,
      };
    }
    if (exportJob.renderedPath && exportJob.projectDir === project?.project_dir) {
      return {
        busy: false,
        percent: 100,
        ready: true,
      };
    }
    return null;
  }, [
    exportJob.busy,
    exportJob.projectDir,
    exportJob.liveProgress?.percent,
    exportJob.liveProgress?.stage,
    exportJob.renderedPath,
    project?.project_dir,
  ]);

  if (studioView === "gallery") {
    return (
      <>
        <ProjectGallery
          projects={availableProjects}
          activeProjectDir={project?.project_dir ?? (lastActiveProjectDir || null)}
          loading={galleryLoading}
          openingProjectDir={openingProjectDir}
          aiConnected={aiConnected}
          aiModel={activeModelInfo.name || aiConfig.model}
          updateState={updateState}
          onOpenProject={stableSwitchProject}
          onCreateBlankProject={stableCreateBlankProject}
          onOpenFolder={stableOpenFolder}
          onRenameProject={stableRenameProjectByDir}
          onDuplicateProject={stableDuplicateProjectByDir}
          onDeleteProject={stableDeleteProjectByDir}
          onOpenAiSettings={stableOpenAiSettings}
          onOpenSettings={stableOpenStudioSettings}
          onOpenShortcuts={stableOpenShortcuts}
          onClickUpdate={stableOpenUpdateModal}
          statusBanner={statusBannerEl}
        />
        {sharedModalsEl}
        {shortcutToast && (
          <div
            className={`shortcut-toast${shortcutToast.tone && shortcutToast.tone !== "default" ? ` ${shortcutToast.tone}` : ""}`}
            role="status"
            data-testid="shortcut-toast"
          >
            {shortcutToast.text}
          </div>
        )}
      </>
    );
  }

  return (
    <div
      className={`studio-shell layout-${layoutMode}`}
      style={
        layoutMode !== "compact"
          ? { gridTemplateRows: `auto minmax(0, 1fr) ${timelineHeight}px` }
          : undefined
      }
    >
      <div className="studio-top-stack">
        <TopBar
          project={project}
          onOpenGallery={stableOpenGallery}
          onRenameProject={stableRenameCurrentProject}
          onSwitchBranch={stableSwitchBranch}
          onCreateVerticalBranch={stableCreateVerticalBranch}
          onOpenAiSettings={stableOpenAiSettings}
          onOpenSettings={stableOpenStudioSettings}
          onOpenExport={stableOpenExport}
          exportStatus={topBarExportStatus}
          canUndo={projectHistory.canUndo}
          canRedo={projectHistory.canRedo}
          onUndo={stableTopBarUndo}
          onRedo={stableTopBarRedo}
          aiConnected={aiConnected}
          aiModel={activeModelInfo.name || aiConfig.model}
          onOpenShortcuts={stableOpenShortcuts}
          updateState={updateState}
          onClickUpdate={stableOpenUpdateModal}
        />
        {statusBannerEl}
      </div>

      {layoutMode === "compact" ? (
        <>
          {previewEl}
          <div className="compact-tabs" role="tablist" aria-label="Studio sections">
            {(["agent", "media", "inspector", "timeline"] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={compactTab === t}
                className={`pill-btn ${compactTab === t ? "active" : ""}`}
                style={{ flex: 1, textAlign: "center" }}
                onClick={() => selectCompactTab(t)}
              >
                {t === "agent"
                  ? "Agent"
                  : t === "media"
                  ? `Media (${project?.assets.length ?? 0})`
                  : t === "inspector"
                  ? "Inspector"
                  : "Timeline"}
                {t === "inspector" && hasInspectorSelection && (
                  <span className="tab-active-dot" aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
          <div className="compact-drawer">
            <div
              key={compactTab}
              className={`drawer-tab-pane${compactTabDir !== "none" ? ` ui-tab-panel ui-tab-panel--${compactTabDir}` : ""}`}
            >
              {compactTab === "agent"
                ? agentEl
                : compactTab === "media"
                ? mediaBinEl
                : compactTab === "inspector"
                ? inspectorEl
                : timelineEl}
            </div>
          </div>
        </>
      ) : layoutMode === "medium" ? (
        <>
          <main
            className="studio-main layout-medium"
            style={{ "--right-panel-width": `min(${rightPanelWidth}px, 50vw)` } as React.CSSProperties}
          >
            {previewEl}
            <div
              className={`right-panel-resizer${resizingRightPanel ? " active" : ""}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Video Agent panel"
              title="Drag left or right to resize chat panel (double-click to reset)"
              data-testid="right-panel-resizer"
              onDoubleClick={() => setRightPanelWidth(356)}
              onPointerDown={(e) => {
                e.preventDefault();
                rightResizeDragXRef.current = e.clientX;
                setResizingRightPanel(true);
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (rightResizeDragXRef.current === null) return;
                const dx = rightResizeDragXRef.current - e.clientX;
                rightResizeDragXRef.current = e.clientX;
                if (dx !== 0) {
                  const maxW = Math.min(720, Math.max(360, Math.floor(window.innerWidth * 0.56)));
                  setRightPanelWidth((w) => Math.max(280, Math.min(maxW, w + dx)));
                }
              }}
              onPointerUp={() => {
                rightResizeDragXRef.current = null;
                setResizingRightPanel(false);
              }}
              onPointerCancel={() => {
                rightResizeDragXRef.current = null;
                setResizingRightPanel(false);
              }}
            />
            <div className="medium-right-drawer">
              <div className="compact-tabs" style={{ borderTop: "none" }} role="tablist" aria-label="Right panel">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mediumRightTab === "agent"}
                  className={`pill-btn ${mediumRightTab === "agent" ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => selectMediumRightTab("agent")}
                  data-testid="right-tab-agent"
                >
                  Agent
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mediumRightTab === "media"}
                  className={`pill-btn ${mediumRightTab === "media" ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => selectMediumRightTab("media")}
                >
                  Media ({project?.assets.length ?? 0})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mediumRightTab === "inspector"}
                  className={`pill-btn ${mediumRightTab === "inspector" ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => selectMediumRightTab("inspector")}
                  data-testid="right-tab-inspector"
                >
                  Inspector
                  {hasInspectorSelection && (
                    <span className="tab-active-dot" aria-hidden="true" />
                  )}
                </button>
              </div>
              <div className="drawer-tab-pane" style={{ display: mediumRightTab === "agent" ? "flex" : "none", flexDirection: "column" }}>
                {agentEl}
              </div>
              <div className="drawer-tab-pane" style={{ display: mediumRightTab === "media" ? "flex" : "none", flexDirection: "column" }}>
                {mediaBinEl}
              </div>
              <div className="drawer-tab-pane" style={{ display: mediumRightTab === "inspector" ? "flex" : "none", flexDirection: "column" }}>
                {inspectorEl}
              </div>
            </div>
          </main>
          {timelineEl}
        </>
      ) : (
        <>
          <main
            className="studio-main"
            style={{ "--right-panel-width": `min(${rightPanelWidth}px, 42vw)` } as React.CSSProperties}
          >
            {mediaBinEl}
            {previewEl}
            <div
              className={`right-panel-resizer${resizingRightPanel ? " active" : ""}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Video Agent panel"
              title="Drag left or right to resize chat panel (double-click to reset)"
              data-testid="right-panel-resizer"
              onDoubleClick={() => setRightPanelWidth(356)}
              onPointerDown={(e) => {
                e.preventDefault();
                rightResizeDragXRef.current = e.clientX;
                setResizingRightPanel(true);
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (rightResizeDragXRef.current === null) return;
                const dx = rightResizeDragXRef.current - e.clientX;
                rightResizeDragXRef.current = e.clientX;
                if (dx !== 0) {
                  const maxW = Math.min(640, Math.max(320, Math.floor(window.innerWidth * 0.42)));
                  setRightPanelWidth((w) => Math.max(280, Math.min(maxW, w + dx)));
                }
              }}
              onPointerUp={() => {
                rightResizeDragXRef.current = null;
                setResizingRightPanel(false);
              }}
              onPointerCancel={() => {
                rightResizeDragXRef.current = null;
                setResizingRightPanel(false);
              }}
            />
            <div className="wide-right-drawer">
              <div className="compact-tabs right-pane-tabs" role="tablist" aria-label="Right panel">
                <button
                  type="button"
                  role="tab"
                  aria-selected={wideRightTab === "agent"}
                  className={`pill-btn ${wideRightTab === "agent" ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => selectWideRightTab("agent")}
                  data-testid="right-tab-agent"
                >
                  Video Agent
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={wideRightTab === "inspector"}
                  className={`pill-btn ${wideRightTab === "inspector" ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => selectWideRightTab("inspector")}
                  data-testid="right-tab-inspector"
                >
                  Inspector
                  {hasInspectorSelection && (
                    <span className="tab-active-dot" aria-hidden="true" />
                  )}
                </button>
              </div>
              <div className="drawer-tab-pane" style={{ display: wideRightTab === "agent" ? "flex" : "none", flexDirection: "column" }}>
                {agentEl}
              </div>
              <div className="drawer-tab-pane" style={{ display: wideRightTab === "inspector" ? "flex" : "none", flexDirection: "column" }}>
                {inspectorEl}
              </div>
            </div>
          </main>
          {timelineEl}
        </>
      )}

      {sharedModalsEl}

      {showExportModal && project && (
        <ExportModal
          projectName={project.name}
          branchName={project.active_branch}
          resolutionLabel={`${displayTimeline?.width ?? 1920}×${displayTimeline?.height ?? 1080} · ${displayTimeline?.fps ?? 30}fps`}
          durationSec={displayTimeline ? timelineDuration(displayTimeline) : 0}
          pendingDiffCount={project.pending_diff?.hunks.length ?? 0}
          creditsText={
            displayTimeline ? buildCreditsTextBlock(displayTimeline, project.assets) : ""
          }
          srtText={
            displayTimeline ? exportTimelineToSrt(displayTimeline, project.assets) : ""
          }
          defaultCrf={effectiveSettings.studio.defaultExportCrf}
          defaultExportDir={effectiveSettings.studio.defaultExportDir}
          job={exportJob}
          onUpdateJobConfig={handleUpdateExportConfig}
          onStartRenderMp4={handleStartExportRender}
          onStartExportXml={handleStartExportXml}
          onResetRendered={handleResetExportRendered}
          onMarkDownloaded={handleMarkExportDownloaded}
          onClose={() => setShowExportModal(false)}
        />
      )}
      {nativeDragOver && (
        <div className="native-drop-overlay" aria-live="polite" data-testid="native-drop-overlay">
          <div className="native-drop-card">
            <Upload size={22} color="var(--accent)" />
            <div className="native-drop-title">
              {nativeDragOver.zone === "mediabin"
                ? `Drop ${nativeDragOver.count || ""} ${nativeDragOver.count === 1 ? "file" : "files"} into Media Bin`
                : nativeDragOver.zone === "agent"
                ? `Drop ${nativeDragOver.count || ""} ${nativeDragOver.count === 1 ? "file" : "files"} to import`
                : `Drop ${nativeDragOver.count || ""} ${nativeDragOver.count === 1 ? "file" : "files"} to add to timeline`}
            </div>
            <div className="native-drop-hint">
              MP4, MOV, WebM, PNG, JPG, WebP, HEIC, MP3, WAV, or folders
            </div>
          </div>
        </div>
      )}
      {shortcutToast && (
        <div
          className={`shortcut-toast${shortcutToast.tone && shortcutToast.tone !== "default" ? ` ${shortcutToast.tone}` : ""}`}
          role="status"
          data-testid="shortcut-toast"
        >
          {shortcutToast.text}
        </div>
      )}
    </div>
  );
}
