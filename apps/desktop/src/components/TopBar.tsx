import { memo } from "react";
import {
  ArrowUpCircle,
  Download,
  FolderOpen,
  HelpCircle,
  Loader2,
  Plus,
  Redo2,
  RotateCw,
  Settings,
  Undo2,
} from "lucide-react";
import type { Project } from "@video-editor/shared";
import type { ProjectSummary } from "../api/studioApi";
import type { AppUpdateState } from "../utils/appUpdater";
import { OpenVideoLogo } from "./OpenVideoLogo";
import { StudioSelect } from "./StudioSelect";

interface TopBarProps {
  project: Project | null;
  availableProjects: ProjectSummary[];
  onSwitchProject: (projectDir: string) => void;
  onOpenFolder: () => void;
  onCreateBlankProject: () => void;
  onSwitchBranch: (name: string) => void;
  onCreateVerticalBranch: () => void;
  onOpenAiSettings: () => void;
  onOpenSettings?: () => void;
  onOpenExport: () => void;
  aiConnected: boolean;
  aiModel: string;
  canUndo: boolean;
  onUndo: () => void;
  canRedo: boolean;
  onRedo: () => void;
  onOpenShortcuts: () => void;
  updateState?: AppUpdateState;
  onClickUpdate?: () => void;
}

export const TopBar = memo(function TopBar({
  project,
  availableProjects,
  onSwitchProject,
  onOpenFolder,
  onCreateBlankProject,
  onSwitchBranch,
  onCreateVerticalBranch,
  onOpenAiSettings,
  onOpenSettings,
  onOpenExport,
  aiConnected,
  aiModel,
  canUndo,
  onUndo,
  canRedo,
  onRedo,
  onOpenShortcuts,
  updateState,
  onClickUpdate,
}: TopBarProps) {
  const branches = project ? Object.keys(project.branches) : [];
  const activeTl = project?.branches[project.active_branch];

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
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <OpenVideoLogo size={19} />
          </span>
          <span>OpenVideo</span>
        </div>

        {availableProjects.length > 0 ? (
          <StudioSelect
            ariaLabel="Switch project"
            value={project?.project_dir ?? availableProjects[0]!.projectDir}
            options={availableProjects.map((p) => ({
              value: p.projectDir,
              label: p.name,
              meta: `${p.assetCount}`,
            }))}
            onChange={onSwitchProject}
            footerAction={{
              label: "+ Open Local Folder...",
              onClick: onOpenFolder,
            }}
            minMenuWidth={220}
          />
        ) : (
          <button className="btn btn-sm" onClick={onOpenFolder} data-testid="open-folder-btn">
            <FolderOpen size={13} />
            {project ? project.name : "Open Media Folder"}
          </button>
        )}

        <button
          className="btn btn-sm"
          style={{ padding: "4px 7px" }}
          onClick={onCreateBlankProject}
          title="Start a new blank cut immediately"
          aria-label="New Blank Project"
          data-testid="topbar-new-project-btn"
        >
          <Plus size={13} />
        </button>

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
                : `OpenVideo v${updateState.update.version}${updateState.update.channel === "beta" ? " (Beta)" : ""} is available`
            }
            data-testid="topbar-update-btn"
          >
            {updateState.phase === "downloading" || updateState.phase === "installing" ? (
              <Loader2 size={12} className="spin" />
            ) : updateState.phase === "ready_to_restart" ? (
              <RotateCw size={12} />
            ) : (
              <ArrowUpCircle size={12} />
            )}
            <span>
              {updateState.phase === "installing"
                ? "Restarting…"
                : updateState.phase === "ready_to_restart"
                ? "Restart to update"
                : updateState.phase === "downloading"
                ? updateState.downloadProgress !== null
                  ? `Updating ${updateState.downloadProgress}%`
                  : "Updating…"
                : `Update v${updateState.update.version}`}
            </span>
          </button>
        )}

        {canUndo && (
          <button className="btn btn-sm" onClick={onUndo} title="Undo last edit (⌘Z)">
            <Undo2 size={13} />
          </button>
        )}
        {canRedo && (
          <button className="btn btn-sm" onClick={onRedo} title="Redo edit (⌘⇧Z)">
            <Redo2 size={13} />
          </button>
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

        <button
          className="icon-action-btn topbar-export-btn"
          disabled={
            !activeTl ||
            (activeTl.video_clips.length === 0 && activeTl.overlays.length === 0)
          }
          onClick={onOpenExport}
          title="Export Video (⌘E)"
          aria-label="Export MP4"
          data-testid="export-mp4-btn"
        >
          <Download size={14} strokeWidth={2} />
        </button>
      </div>
    </header>
  );
});
