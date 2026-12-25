import {
  Download,
  FolderOpen,
  HelpCircle,
  Plus,
  Redo2,
  Undo2,
} from "lucide-react";
import type { AutonomyMode, Project } from "@video-editor/shared";
import type { ProjectSummary } from "../api/studioApi";
import { StudioSelect } from "./StudioSelect";

interface TopBarProps {
  project: Project | null;
  availableProjects: ProjectSummary[];
  onSwitchProject: (projectDir: string) => void;
  autonomy: AutonomyMode;
  onAutonomyChange: (mode: AutonomyMode) => void;
  onOpenFolder: () => void;
  onCreateBlankProject: () => void;
  onSwitchBranch: (name: string) => void;
  onCreateVerticalBranch: () => void;
  onOpenAiSettings: () => void;
  onOpenExport: () => void;
  aiConnected: boolean;
  aiModel: string;
  canUndo: boolean;
  onUndo: () => void;
  canRedo: boolean;
  onRedo: () => void;
  onOpenShortcuts: () => void;
}

export function TopBar({
  project,
  availableProjects,
  onSwitchProject,
  autonomy,
  onAutonomyChange,
  onOpenFolder,
  onCreateBlankProject,
  onSwitchBranch,
  onCreateVerticalBranch,
  onOpenAiSettings,
  onOpenExport,
  aiConnected,
  aiModel,
  canUndo,
  onUndo,
  canRedo,
  onRedo,
  onOpenShortcuts,
}: TopBarProps) {
  const branches = project ? Object.keys(project.branches) : [];
  const activeTl = project?.branches[project.active_branch];

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <rect
                x="1.5"
                y="2.5"
                width="13"
                height="11"
                rx="2.6"
                stroke="currentColor"
                strokeWidth="1.35"
              />
              <path d="M6.6 5.6L10.8 8L6.6 10.4V5.6Z" fill="currentColor" />
            </svg>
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
              label: "+ Index Local Folder...",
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
                    label: "+ New 9:16 Vertical Short",
                    onClick: onCreateVerticalBranch,
                  }
                : undefined
            }
            minMenuWidth={195}
          />
        )}
      </div>

      <div className="topbar-center">
        <div className="pill-group" role="group" aria-label="Autonomy mode">
          {(["autopilot", "copilot", "manual"] as AutonomyMode[]).map((m) => (
            <button
              key={m}
              className={`pill-btn ${autonomy === m ? "active" : ""}`}
              onClick={() => onAutonomyChange(m)}
              title={
                m === "autopilot"
                  ? "Agent builds and auto-accepts safe edits"
                  : m === "copilot"
                  ? "Agent proposes Timeline Diffs + Close-Call Duels for review"
                  : "Manual timeline editing with inline Cmd+K agent"
              }
            >
              {m === "autopilot"
                ? "Autopilot"
                : m === "copilot"
                ? "Co-Pilot"
                : "Manual"}
            </button>
          ))}
        </div>
      </div>

      <div className="topbar-right">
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
          title="Export MP4 / FCPXML (⌘E)"
          aria-label="Export MP4"
          data-testid="export-mp4-btn"
        >
          <Download size={14} strokeWidth={2} />
        </button>
      </div>
    </header>
  );
}
