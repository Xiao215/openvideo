import { memo, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  Download,
  HelpCircle,
  Loader2,
  Pencil,
  Redo2,
  Settings,
  Undo2,
} from "lucide-react";
import type { Project } from "@video-editor/shared";
import type { AppUpdateState } from "../utils/appUpdater";
import { OpenVideoLogo } from "./OpenVideoLogo";
import { StudioSelect } from "./StudioSelect";

export interface TopBarExportStatus {
  busy: boolean;
  percent: number;
  ready: boolean;
  stage?: string;
}

interface TopBarProps {
  project: Project | null;
  onOpenGallery: () => void;
  onRenameProject?: (nextName: string) => void;
  onSwitchBranch: (name: string) => void;
  onCreateVerticalBranch: () => void;
  onOpenAiSettings: () => void;
  onOpenSettings?: () => void;
  onOpenExport: () => void;
  exportStatus?: TopBarExportStatus | null;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  aiConnected: boolean;
  aiModel: string;
  onOpenShortcuts: () => void;
  updateState?: AppUpdateState;
  onClickUpdate?: () => void;
}

export const TopBar = memo(function TopBar({
  project,
  onOpenGallery,
  onRenameProject,
  onSwitchBranch,
  onCreateVerticalBranch,
  onOpenAiSettings,
  onOpenSettings,
  onOpenExport,
  exportStatus,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  aiConnected,
  aiModel,
  onOpenShortcuts,
  updateState,
  onClickUpdate,
}: TopBarProps) {
  const branches = project ? Object.keys(project.branches) : [];
  const activeTl = project?.branches[project.active_branch];
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setEditingTitle(false);
  }, [project?.project_dir]);

  useEffect(() => {
    if (editingTitle) {
      requestAnimationFrame(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      });
    }
  }, [editingTitle]);

  const commitTitle = () => {
    const next = titleDraft.trim();
    setEditingTitle(false);
    if (!project || !next || next === project.name) return;
    onRenameProject?.(next);
  };

  const showUpdatePill =
    !!updateState?.update &&
    (updateState.phase === "ready_to_restart" ||
      updateState.phase === "downloading" ||
      updateState.phase === "installing" ||
      (updateState.phase === "available" &&
        updateState.dismissedVersion !== updateState.update.version));

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="brand topbar-brand-btn"
          onClick={onOpenGallery}
          title="Back to Projects Library"
          aria-label="OpenVideo — Back to Projects Library"
        >
          <span className="brand-mark" aria-hidden="true">
            <OpenVideoLogo size={19} />
          </span>
          <span>OpenVideo</span>
        </button>

        <button
          type="button"
          className="topbar-projects-btn"
          onClick={onOpenGallery}
          title="Back to Projects Library"
          data-testid="topbar-projects-btn"
        >
          <ChevronLeft size={14} strokeWidth={2.2} />
          <span>Projects</span>
        </button>

        {project &&
          (editingTitle ? (
            <input
              ref={titleInputRef}
              type="text"
              className="topbar-project-title-input"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTitle();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setEditingTitle(false);
                }
              }}
              aria-label="Project title"
              data-testid="topbar-project-title-input"
            />
          ) : (
            <button
              type="button"
              className="topbar-project-title-btn"
              onClick={() => {
                setTitleDraft(project.name);
                setEditingTitle(true);
              }}
              title={`${project.name} — click to rename`}
              data-testid="topbar-project-title"
            >
              <span className="topbar-project-title-text">{project.name}</span>
              <Pencil size={11} className="topbar-project-title-edit-icon" />
            </button>
          ))}

        {project && (
          <StudioSelect
            ariaLabel="Timeline branch"
            value={project.active_branch}
            options={branches.map((b) => {
              const tl = project.branches[b];
              const aspect = tl && tl.height > tl.width ? "9:16" : "16:9";
              return { value: b, label: b, meta: aspect };
            })}
            onChange={onSwitchBranch}
            footerAction={
              !project.branches["shorts-9x16"]
                ? {
                    label: "+ Auto-Reframe 9:16 Vertical",
                    onClick: onCreateVerticalBranch,
                  }
                : undefined
            }
            minMenuWidth={195}
          />
        )}
      </div>

      <div className="topbar-right">
        {showUpdatePill && updateState?.update && onClickUpdate && (
          <button
            className={`btn btn-sm topbar-update-btn ${
              updateState.phase === "ready_to_restart"
                ? "ready"
                : updateState.phase === "downloading" || updateState.phase === "installing"
                ? "downloading"
                : "available"
            }`}
            disabled={updateState.phase === "installing"}
            onClick={onClickUpdate}
            title={
              updateState.phase === "ready_to_restart"
                ? `OpenVideo v${updateState.update.version}${updateState.update.channel === "beta" ? " (Beta)" : ""} is ready — click to restart and update`
                : updateState.phase === "downloading"
                ? `Downloading OpenVideo v${updateState.update.version}...`
                : updateState.phase === "installing"
                ? `Installing OpenVideo v${updateState.update.version} and restarting...`
                : `OpenVideo v${updateState.update.version}${updateState.update.channel === "beta" ? " (Beta)" : ""} is available — click to restart and update`
            }
            data-testid="topbar-update-btn"
          >
            {(updateState.phase === "downloading" || updateState.phase === "installing") && (
              <Loader2 size={12} className="spin" />
            )}
            <span>
              {updateState.phase === "installing"
                ? "Restarting…"
                : updateState.phase === "downloading"
                ? updateState.downloadProgress !== null
                  ? `Updating ${updateState.downloadProgress}%`
                  : "Updating…"
                : updateState.update.canRestartToUpdate || updateState.phase === "ready_to_restart"
                ? "Restart to Update"
                : `Update v${updateState.update.version}`}
            </span>
            {updateState.phase !== "downloading" && updateState.phase !== "installing" && (
              <ArrowRight size={12} strokeWidth={2.4} />
            )}
          </button>
        )}

        {project && onUndo && onRedo && (
          <div className="topbar-history-group" role="group" aria-label="Edit history">
            <button
              type="button"
              className="btn btn-sm"
              disabled={!canUndo}
              onClick={onUndo}
              title="Undo (⌘Z)"
              aria-label="Undo"
              data-testid="topbar-undo-btn"
            >
              <Undo2 size={13} color="var(--text-2)" />
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!canRedo}
              onClick={onRedo}
              title="Redo (⌘⇧Z)"
              aria-label="Redo"
              data-testid="topbar-redo-btn"
            >
              <Redo2 size={13} color="var(--text-2)" />
            </button>
          </div>
        )}

        <button
          className="btn btn-sm"
          onClick={onOpenShortcuts}
          title="Keyboard shortcuts & studio tips (?)"
          aria-label="Keyboard shortcuts"
          data-testid="shortcuts-btn"
        >
          <HelpCircle size={13} color="var(--text-2)" />
        </button>

        {onOpenSettings && (
          <button
            className="btn btn-sm"
            onClick={onOpenSettings}
            title="Studio Settings (⌘,)"
            aria-label="Studio Settings"
            data-testid="studio-settings-btn"
          >
            <Settings size={13} color="var(--text-2)" />
          </button>
        )}

        <button
          className="btn btn-sm topbar-ai-btn"
          onClick={onOpenAiSettings}
          title={aiConnected ? `AI connected (${aiModel}) — configure model & API` : "Configure AI model & API"}
          data-testid="ai-settings-btn"
        >
          <span className={`status-dot ${aiConnected ? "ok" : ""}`} />
          <span>{aiConnected ? aiModel : "Connect AI"}</span>
        </button>

        {(() => {
          const hasActiveContent = Boolean(
            activeTl && (activeTl.video_clips.length > 0 || activeTl.overlays.length > 0)
          );
          const hasPendingDiffHunks = (project?.pending_diff?.hunks?.length ?? 0) > 0;
          const exportDisabled = !exportStatus?.busy && !exportStatus?.ready && !hasActiveContent;
          const exportTitle = exportStatus?.busy
            ? exportStatus.stage || "Export in progress — click to view progress"
            : exportStatus?.ready
            ? "Export ready — click to preview or download MP4"
            : exportDisabled && hasPendingDiffHunks
            ? "Accept pending AI changes first to export"
            : exportDisabled
            ? "Add clips or graphics to the timeline to export"
            : "Export Video (⌘E)";

          return (
            <span
              className="topbar-export-wrap"
              title={exportDisabled ? exportTitle : undefined}
              style={{ display: "inline-flex" }}
            >
              <button
                className={`btn btn-sm topbar-export-btn${
                  exportStatus?.busy
                    ? " exporting"
                    : exportStatus?.ready
                    ? " ready"
                    : " btn-primary"
                }`}
                disabled={exportDisabled}
                onClick={onOpenExport}
                title={exportTitle}
                aria-label={
                  exportStatus?.busy
                    ? "Export in progress"
                    : exportStatus?.ready
                    ? "Export ready"
                    : exportDisabled && hasPendingDiffHunks
                    ? "Accept pending AI changes first to export"
                    : "Export MP4"
                }
                data-testid="export-mp4-btn"
              >
                {exportStatus?.busy ? (
                  <>
                    <Loader2 size={13} className="spin" />
                    <span>
                      {exportStatus.percent > 0 ? `Exporting ${exportStatus.percent}%` : "Exporting…"}
                    </span>
                  </>
                ) : exportStatus?.ready ? (
                  <>
                    <CheckCircle2 size={13} />
                    <span>Export Ready</span>
                  </>
                ) : (
                  <>
                    <Download size={13} strokeWidth={2.2} />
                    <span>Export</span>
                  </>
                )}
              </button>
            </span>
          );
        })()}
      </div>
    </header>
  );
});
