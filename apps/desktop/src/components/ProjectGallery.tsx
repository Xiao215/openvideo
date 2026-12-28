import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ArrowUpDown,
  Check,
  Copy,
  Film,
  FolderOpen,
  HelpCircle,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { mediaUrl, type ProjectSummary } from "../api/studioApi";
import type { AppUpdateState } from "../utils/appUpdater";
import { OpenVideoLogo } from "./OpenVideoLogo";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

interface ProjectGalleryProps {
  projects: ProjectSummary[];
  activeProjectDir?: string | null;
  loading?: boolean;
  openingProjectDir?: string | null;
  aiConnected: boolean;
  aiModel: string;
  updateState?: AppUpdateState;
  onOpenProject: (projectDir: string) => void;
  onCreateBlankProject: () => Promise<void> | void;
  onOpenFolder: () => void;
  onRenameProject: (projectDir: string, nextName: string) => Promise<void> | void;
  onDuplicateProject: (projectDir: string) => Promise<void> | void;
  onDeleteProject: (projectDir: string) => Promise<void> | void;
  onOpenAiSettings: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onClickUpdate?: () => void;
  statusBanner?: ReactNode;
}

function formatDurationBadge(sec?: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  if (s === 0) return "Empty";
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function formatResolutionBadge(width?: number, height?: number): string {
  const w = width || 1920;
  const h = height || 1080;
  const aspect = h > w ? "9:16" : w === h ? "1:1" : "16:9";
  const shortEdge = Math.min(w, h);
  const res = shortEdge >= 2160 ? "4K" : shortEdge >= 1440 ? "1440p" : shortEdge >= 1080 ? "1080p" : `${shortEdge}p`;
  return `${aspect} · ${res}`;
}

function formatRelativeTime(ts?: number): string {
  if (!ts || ts <= 0) return "Recently";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const ProjectGallery = memo(function ProjectGallery({
  projects,
  activeProjectDir,
  loading = false,
  openingProjectDir = null,
  aiConnected,
  aiModel,
  updateState,
  onOpenProject,
  onCreateBlankProject,
  onOpenFolder,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onOpenAiSettings,
  onOpenSettings,
  onOpenShortcuts,
  onClickUpdate,
  statusBanner,
}: ProjectGalleryProps) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"recent" | "name">("recent");
  const [menuDir, setMenuDir] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [duplicatingDir, setDuplicatingDir] = useState<string | null>(null);
  const [renamingDir, setRenamingDir] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(deleteTarget), deleteDialogRef);

  const isBusyAction = creatingProject || Boolean(duplicatingDir) || Boolean(openingProjectDir);

  const handleCreateProject = async () => {
    if (isBusyAction) return;
    setCreatingProject(true);
    try {
      await onCreateBlankProject();
    } finally {
      setCreatingProject(false);
    }
  };

  const handleDuplicateProject = async (projectDir: string) => {
    if (isBusyAction) return;
    setMenuDir(null);
    setDuplicatingDir(projectDir);
    try {
      await onDuplicateProject(projectDir);
    } finally {
      setDuplicatingDir(null);
    }
  };

  useEffect(() => {
    setBrokenThumbs({});
  }, [projects]);

  useEffect(() => {
    if (!menuDir) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".pg-card-menu") || target?.closest(".pg-card-more-btn")) return;
      setMenuDir(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuDir(null);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuDir]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deleting) {
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteTarget, deleting]);

  useEffect(() => {
    if (renamingDir) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renamingDir]);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? projects.filter((p) => p.name.toLowerCase().includes(q))
      : [...projects];
    if (sortBy === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    return list;
  }, [projects, query, sortBy]);

  const showUpdatePill =
    !!updateState?.update &&
    (updateState.phase === "ready_to_restart" ||
      updateState.phase === "downloading" ||
      updateState.phase === "installing" ||
      (updateState.phase === "available" &&
        updateState.dismissedVersion !== updateState.update.version));

  const commitRename = async (p: ProjectSummary) => {
    const next = renameDraft.trim();
    setRenamingDir(null);
    if (!next || next === p.name) return;
    await onRenameProject(p.projectDir, next);
  };

  return (
    <div className="pg-shell" data-testid="project-gallery">
      <header className="topbar pg-topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <OpenVideoLogo size={19} />
            </span>
            <span>OpenVideo</span>
          </div>
          <span className="pg-header-divider" aria-hidden="true" />
          <span className="pg-header-section">Projects</span>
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
              title={`OpenVideo v${updateState.update.version} — click to restart and update`}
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
            className="btn btn-sm"
            onClick={onOpenSettings}
            title="Studio Settings (⌘,)"
            aria-label="Studio Settings"
            data-testid="studio-settings-btn"
          >
            <Settings size={13} color="var(--text-2)" />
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
        </div>
      </header>

      {statusBanner}

      <main className="pg-main">
        <div className="pg-container">
          <div className="pg-toolbar">
            <div className="pg-title-group">
              <h1 className="pg-title">Projects</h1>
              <span className="pg-count-pill" data-testid="pg-count-pill">
                {query.trim()
                  ? `${filteredProjects.length} of ${projects.length}`
                  : `${projects.length} ${projects.length === 1 ? "project" : "projects"}`}
              </span>
            </div>

            <div className="pg-actions">
              <div className="pg-search-wrap">
                <Search size={13} className="pg-search-icon" />
                <input
                  type="text"
                  className="pg-search-input"
                  placeholder="Search projects…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search projects"
                  data-testid="project-gallery-search"
                />
                {query && (
                  <button
                    type="button"
                    className="pg-search-clear"
                    onClick={() => setQuery("")}
                    aria-label="Clear search"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              <button
                type="button"
                className="btn btn-sm pg-sort-btn"
                onClick={() => setSortBy((s) => (s === "recent" ? "name" : "recent"))}
                title={`Sorted by ${sortBy === "recent" ? "Most Recent" : "Name"} — click to switch`}
              >
                <ArrowUpDown size={12} />
                <span>{sortBy === "recent" ? "Recent" : "Name"}</span>
              </button>

              <button
                type="button"
                className="btn btn-sm"
                onClick={onOpenFolder}
                data-testid="gallery-open-folder-btn"
              >
                <FolderOpen size={13} />
                <span>Import Folder</span>
              </button>

              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={isBusyAction}
                onClick={() => void handleCreateProject()}
                data-testid="gallery-new-project-btn"
              >
                {creatingProject ? <Loader2 size={13} className="spin" /> : <Plus size={14} />}
                <span>{creatingProject ? "Creating…" : "New Project"}</span>
              </button>
            </div>
          </div>

          {loading && projects.length === 0 ? (
            <div className="pg-empty">
              <Loader2 size={22} className="spin" />
              <p>Loading projects…</p>
            </div>
          ) : (
            <div className="pg-grid" data-testid="project-gallery-grid">
              {!query.trim() && (
                <button
                  type="button"
                  className="pg-card pg-card-new"
                  disabled={isBusyAction}
                  onClick={() => void handleCreateProject()}
                  data-testid="gallery-new-project-tile"
                >
                  <div className="pg-new-icon">
                    {creatingProject ? (
                      <Loader2 size={20} className="spin" />
                    ) : (
                      <Plus size={22} strokeWidth={2.2} />
                    )}
                  </div>
                  <div className="pg-new-title">
                    {creatingProject ? "Creating Project…" : "Create New Project"}
                  </div>
                  <div className="pg-new-sub">Start with a blank 16:9 or 9:16 timeline</div>
                </button>
              )}

              {filteredProjects.map((p) => {
                const isMenuOpen = menuDir === p.projectDir;
                const isRenaming = renamingDir === p.projectDir;
                const isOpening = openingProjectDir === p.projectDir;
                const isDuplicating = duplicatingDir === p.projectDir;
                const isLastActive = activeProjectDir === p.projectDir;
                const showThumb = Boolean(p.thumbPath) && !brokenThumbs[p.projectDir];
                const clipCount = p.clipCount ?? 0;

                return (
                  <div
                    key={p.projectDir}
                    className={`pg-card${isLastActive ? " is-recent-active" : ""}${isMenuOpen ? " menu-open" : ""}${isOpening ? " is-opening" : ""}`}
                    data-testid="project-gallery-card"
                    data-project-name={p.name}
                  >
                    {!isRenaming && (
                      <button
                        type="button"
                        className="pg-card-open-btn"
                        aria-label={`Open project ${p.name}`}
                        title={p.name}
                        onClick={() => {
                          if (isMenuOpen) return;
                          onOpenProject(p.projectDir);
                        }}
                      />
                    )}

                    <div className="pg-poster">
                      {showThumb ? (
                        <img
                          className="pg-poster-img"
                          src={(() => {
                            const base = mediaUrl(p.thumbPath!);
                            if (!base || !p.thumbUpdatedAt) return base;
                            return `${base}${base.includes("?") ? "&" : "?"}v=${p.thumbUpdatedAt}`;
                          })()}
                          alt={p.name}
                          loading="lazy"
                          draggable={false}
                          onError={() =>
                            setBrokenThumbs((prev) => ({ ...prev, [p.projectDir]: true }))
                          }
                        />
                      ) : (
                        <div className="pg-poster-empty">
                          <Film size={26} strokeWidth={1.6} />
                        </div>
                      )}

                      <span className="pg-badge-res">
                        {formatResolutionBadge(p.width, p.height)}
                      </span>

                      <span className="pg-badge-dur">
                        {formatDurationBadge(p.durationSec)}
                      </span>

                      <div className="pg-poster-hover-cta" aria-hidden="true">
                        {isOpening ? (
                          <Loader2 size={14} className="spin" />
                        ) : (
                          <Play size={13} fill="currentColor" />
                        )}
                        <span>{isOpening ? "Opening…" : "Open"}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="pg-card-more-btn"
                      aria-label={`Project actions for ${p.name}`}
                      aria-haspopup="menu"
                      aria-expanded={isMenuOpen}
                      title="Project actions"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuDir((cur) => (cur === p.projectDir ? null : p.projectDir));
                      }}
                    >
                      <MoreHorizontal size={14} />
                    </button>

                    {isMenuOpen && (
                      <div
                        className="pg-card-menu"
                        role="menu"
                        aria-label={`Actions for ${p.name}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="pg-menu-item"
                          role="menuitem"
                          onClick={() => {
                            setMenuDir(null);
                            setRenameDraft(p.name);
                            setRenamingDir(p.projectDir);
                          }}
                        >
                          <Pencil size={12} />
                          <span>Rename</span>
                        </button>

                        <button
                          type="button"
                          className="pg-menu-item"
                          role="menuitem"
                          disabled={isBusyAction}
                          onClick={() => void handleDuplicateProject(p.projectDir)}
                        >
                          {isDuplicating ? <Loader2 size={12} className="spin" /> : <Copy size={12} />}
                          <span>{isDuplicating ? "Duplicating…" : "Duplicate"}</span>
                        </button>

                        <div className="pg-menu-sep" />

                        <button
                          type="button"
                          className="pg-menu-item danger"
                          role="menuitem"
                          onClick={() => {
                            setMenuDir(null);
                            setDeleteTarget(p);
                          }}
                        >
                          <Trash2 size={12} />
                          <span>Delete</span>
                        </button>
                      </div>
                    )}

                    <div className="pg-card-body">
                      {isRenaming ? (
                        <div
                          className="pg-rename-row"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            ref={renameInputRef}
                            type="text"
                            className="pg-rename-input"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void commitRename(p);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setRenamingDir(null);
                              }
                            }}
                            onBlur={() => void commitRename(p)}
                            aria-label="Project name"
                          />
                          <button
                            type="button"
                            className="pg-rename-ok"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              void commitRename(p);
                            }}
                            aria-label="Save name"
                          >
                            <Check size={12} />
                          </button>
                        </div>
                      ) : (
                        <div className="pg-card-title" title={p.name}>
                          {p.name}
                        </div>
                      )}

                      <div className="pg-card-meta">
                        <span>
                          {clipCount > 0 ? `${clipCount} clips · ` : ""}
                          {p.assetCount} {p.assetCount === 1 ? "asset" : "assets"}
                        </span>
                        <span className="pg-meta-dot" aria-hidden="true">·</span>
                        <span>{formatRelativeTime(p.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {query.trim() && filteredProjects.length === 0 && (
            <div className="pg-empty">
              <p>No projects match “{query.trim()}”.</p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setQuery("")}
              >
                Clear search
              </button>
            </div>
          )}
        </div>
      </main>

      {deleteTarget && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        >
          <div
            ref={deleteDialogRef}
            tabIndex={-1}
            className="modal-card pg-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="pg-delete-title"
            aria-describedby="pg-delete-desc"
            onClick={(e) => e.stopPropagation()}
            data-testid="pg-delete-dialog"
          >
            <h2 id="pg-delete-title" className="pg-delete-title">
              Delete “{deleteTarget.name}”?
            </h2>
            <p id="pg-delete-desc" className="pg-delete-desc">
              This will permanently remove this project, its timeline, and local project files. This action cannot be undone.
            </p>
            <div className="pg-delete-actions">
              <button
                type="button"
                data-autofocus
                className="btn"
                disabled={deleting}
                autoFocus
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn pg-delete-confirm-btn"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await onDeleteProject(deleteTarget.projectDir);
                    setDeleteTarget(null);
                  } finally {
                    setDeleting(false);
                  }
                }}
                data-testid="pg-delete-confirm-btn"
              >
                <Trash2 size={13} />
                <span>{deleting ? "Deleting…" : "Delete Project"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
