import { ArrowRight, Loader2 } from "lucide-react";
import type { AppUpdateState } from "../utils/appUpdater";

interface TopBarUpdatePillProps {
  updateState?: AppUpdateState;
  onOpenUpdateModal?: () => void;
  onCheckForUpdates?: () => Promise<void> | void;
}

export function TopBarUpdatePill({
  updateState,
  onOpenUpdateModal,
  onCheckForUpdates,
}: TopBarUpdatePillProps) {
  if (!updateState) return null;

  const { phase, update, currentVersion, currentCommit, downloadProgress, error } = updateState;
  const hasActionableUpdate =
    Boolean(update) &&
    (phase === "ready_to_restart" ||
      phase === "downloading" ||
      phase === "installing" ||
      phase === "available");

  if (hasActionableUpdate && update) {
    const isBusy = phase === "downloading" || phase === "installing";
    const statusClass =
      phase === "ready_to_restart"
        ? "ready"
        : isBusy
        ? "downloading"
        : "available";

    const title =
      phase === "ready_to_restart"
        ? `OpenVideo v${update.version}${update.channel === "beta" ? " (Beta)" : ""} is ready — click to restart and update`
        : phase === "downloading"
        ? `Downloading OpenVideo v${update.version}...`
        : phase === "installing"
        ? `Installing OpenVideo v${update.version} and restarting...`
        : `OpenVideo v${update.version}${update.channel === "beta" ? " (Beta)" : ""} is available — click to restart and update`;

    return (
      <button
        type="button"
        className={`btn btn-sm topbar-update-btn ${statusClass}`}
        disabled={phase === "installing"}
        onClick={onOpenUpdateModal}
        title={title}
        data-testid="topbar-update-btn"
      >
        {isBusy && <Loader2 size={12} className="spin" />}
        <span>
          {phase === "installing"
            ? "Restarting…"
            : phase === "downloading"
            ? downloadProgress !== null
              ? `Updating ${downloadProgress}%`
              : "Updating…"
            : update.canRestartToUpdate || phase === "ready_to_restart"
            ? "Restart to Update"
            : `Update v${update.version}`}
        </span>
        {!isBusy && <ArrowRight size={12} strokeWidth={2.4} />}
      </button>
    );
  }

  const isChecking = phase === "checking";
  const isUpToDate = phase === "up_to_date";
  const isError = phase === "error";
  const hasCommit = Boolean(currentCommit && currentCommit !== "dev");

  const statusText = isChecking
    ? "Checking for updates..."
    : isUpToDate
    ? "Up to date"
    : isError
    ? error || "Update check failed"
    : "Click to check for updates";

  return (
    <button
      type="button"
      className={`btn btn-sm topbar-update-btn status${isUpToDate ? " uptodate" : ""}${isError ? " error" : ""}`}
      disabled={isChecking || !onCheckForUpdates}
      onClick={() => void onCheckForUpdates?.()}
      title={`OpenVideo v${currentVersion}${hasCommit ? ` (${currentCommit})` : ""} · ${statusText}`}
      aria-label={`OpenVideo v${currentVersion} — ${statusText}`}
      data-testid="topbar-version-status-btn"
    >
      {isChecking ? (
        <Loader2 size={11} className="spin" />
      ) : (
        <span
          className={`topbar-update-dot${isUpToDate ? " ok" : isError ? " err" : ""}`}
          aria-hidden="true"
        />
      )}
      <span className="topbar-update-ver">v{currentVersion}</span>
      {hasCommit && <span className="topbar-update-commit">{currentCommit}</span>}
    </button>
  );
}
