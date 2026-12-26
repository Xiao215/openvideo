import type { Update } from "@tauri-apps/plugin-updater";
import { getUpdaterStatus, isDesktopApp, openExternalUrl } from "../api/studioApi";

declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === "string" && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim()
    : "0.1.0";

export const GITHUB_REPO = "Xiao215/openvideo";
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "ready_to_restart"
  | "installing"
  | "error";

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  releaseNotes: string;
  publishedAt: string | null;
  releaseUrl: string;
  downloadUrl: string | null;
  /** True when the Tauri native updater can install in-place and relaunch the app. */
  canRestartToUpdate: boolean;
}

export interface AppUpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  nativeUpdaterConfigured: boolean;
  update: UpdateInfo | null;
  downloadProgress: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  lastCheckedAt: number | null;
  error: string | null;
  dismissedVersion: string | null;
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, "");
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw).split("+")[0] ?? "";
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/**
 * Compare two semver strings. Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const na = normalizeVersion(a);
    const nb = normalizeVersion(b);
    if (na === nb) return 0;
    return na > nb ? 1 : -1;
  }

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  // Stable release > prerelease of same core version
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia) ? Number(ia) : null;
    const nb = /^\d+$/.test(ib) ? Number(ib) : null;
    if (na !== null && nb !== null) return na > nb ? 1 : -1;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return ia > ib ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

export interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
}

export interface GithubReleasePayload {
  tag_name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GithubReleaseAsset[];
}

export function pickPlatformAssetUrl(
  assets: GithubReleaseAsset[] | undefined,
  platform: string,
  arch: string
): string | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const names = assets.map((a) => ({
    lower: a.name.toLowerCase(),
    url: a.browser_download_url,
  }));

  if (platform === "macos" || platform === "darwin") {
    const isArm = /arm64|aarch64/i.test(arch);
    const preferred = isArm
      ? names.find((a) => a.lower.endsWith(".dmg") && (a.lower.includes("aarch64") || a.lower.includes("arm64")))
      : names.find((a) => a.lower.endsWith(".dmg") && (a.lower.includes("x64") || a.lower.includes("x86_64")));
    return (
      preferred?.url ??
      names.find((a) => a.lower.endsWith(".dmg"))?.url ??
      null
    );
  }

  if (platform === "windows" || platform === "win32") {
    return (
      names.find((a) => a.lower.endsWith("-setup.exe"))?.url ??
      names.find((a) => a.lower.endsWith(".exe"))?.url ??
      names.find((a) => a.lower.endsWith(".msi"))?.url ??
      null
    );
  }

  if (platform === "linux") {
    return (
      names.find((a) => a.lower.endsWith(".appimage"))?.url ??
      names.find((a) => a.lower.endsWith(".deb"))?.url ??
      null
    );
  }

  return null;
}

export function createInitialUpdateState(currentVersion = APP_VERSION): AppUpdateState {
  return {
    phase: "idle",
    currentVersion,
    nativeUpdaterConfigured: false,
    update: null,
    downloadProgress: null,
    downloadedBytes: 0,
    totalBytes: null,
    lastCheckedAt: null,
    error: null,
    dismissedVersion: null,
  };
}

export interface AppUpdaterController {
  getState: () => AppUpdateState;
  subscribe: (listener: (state: AppUpdateState) => void) => () => void;
  checkForUpdates: (opts?: { silent?: boolean; autoDownload?: boolean }) => Promise<AppUpdateState>;
  downloadUpdate: () => Promise<AppUpdateState>;
  restartToUpdate: (onBeforeRestart?: () => Promise<void> | void) => Promise<void>;
  openReleasePage: () => Promise<void>;
  dismissUpdate: () => void;
  dispose: () => Promise<void>;
}

export function createAppUpdaterController(options?: {
  fetchImpl?: typeof fetch;
}): AppUpdaterController {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let state: AppUpdateState = createInitialUpdateState(APP_VERSION);
  const listeners = new Set<(s: AppUpdateState) => void>();
  let pendingNativeUpdate: Update | null = null;
  let nativeDownloaded = false;
  let activeCheckPromise: Promise<AppUpdateState> | null = null;
  let activeDownloadPromise: Promise<AppUpdateState> | null = null;

  const emit = (patch: Partial<AppUpdateState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener(state);
    }
  };

  const closeNativeUpdate = async () => {
    if (!pendingNativeUpdate) return;
    const prev = pendingNativeUpdate;
    pendingNativeUpdate = null;
    nativeDownloaded = false;
    try {
      await prev.close();
    } catch {
      // ignore resource cleanup error
    }
  };

  const checkGithubFallback = async (
    currentVersion: string,
    platform: string,
    arch: string
  ): Promise<UpdateInfo | null> => {
    const res = await fetchFn(GITHUB_RELEASES_API, {
      headers: {
        Accept: "application/vnd.github+json",
      },
    });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`Update check failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as GithubReleasePayload;
    if (!data?.tag_name || data.draft) return null;
    const latestVersion = normalizeVersion(data.tag_name);
    if (!isNewerVersion(latestVersion, currentVersion)) {
      return null;
    }
    return {
      version: latestVersion,
      currentVersion,
      releaseNotes: (data.body || "").trim(),
      publishedAt: data.published_at ?? null,
      releaseUrl: data.html_url || GITHUB_RELEASES_PAGE,
      downloadUrl: pickPlatformAssetUrl(data.assets, platform, arch),
      canRestartToUpdate: false,
    };
  };

  const downloadUpdate = async (): Promise<AppUpdateState> => {
    if (activeDownloadPromise) return activeDownloadPromise;
    if (!pendingNativeUpdate || !state.update?.canRestartToUpdate) {
      return state;
    }
    if (nativeDownloaded && state.phase === "ready_to_restart") {
      return state;
    }

    const nativeUpdate = pendingNativeUpdate;
    activeDownloadPromise = (async () => {
      let downloadedBytes = 0;
      let totalBytes: number | null = null;
      emit({
        phase: "downloading",
        downloadProgress: 0,
        downloadedBytes: 0,
        totalBytes: null,
        error: null,
      });

      try {
        await nativeUpdate.download((event) => {
          if (event.event === "Started") {
            totalBytes =
              typeof event.data.contentLength === "number" && event.data.contentLength > 0
                ? event.data.contentLength
                : null;
            emit({
              phase: "downloading",
              downloadedBytes: 0,
              totalBytes,
              downloadProgress: totalBytes ? 0 : null,
            });
          } else if (event.event === "Progress") {
            downloadedBytes += event.data.chunkLength;
            const pct =
              totalBytes && totalBytes > 0
                ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
                : null;
            emit({
              phase: "downloading",
              downloadedBytes,
              totalBytes,
              downloadProgress: pct,
            });
          } else if (event.event === "Finished") {
            emit({
              phase: "downloading",
              downloadedBytes,
              totalBytes,
              downloadProgress: 100,
            });
          }
        });
        nativeDownloaded = true;
        emit({
          phase: "ready_to_restart",
          downloadProgress: 100,
          error: null,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to download update";
        emit({
          phase: "available",
          downloadProgress: null,
          error: message,
        });
      } finally {
        activeDownloadPromise = null;
      }
      return state;
    })();

    return activeDownloadPromise;
  };

  const checkForUpdates = async (opts?: {
    silent?: boolean;
    autoDownload?: boolean;
  }): Promise<AppUpdateState> => {
    if (activeCheckPromise) return activeCheckPromise;
    if (state.phase === "downloading" || state.phase === "installing") {
      return state;
    }

    const silent = opts?.silent ?? false;
    const autoDownload = opts?.autoDownload ?? true;

    activeCheckPromise = (async () => {
      const status = await getUpdaterStatus(APP_VERSION);
      const currentVersion = normalizeVersion(status.currentVersion || APP_VERSION);

      // Keep ready_to_restart intact during silent periodic checks
      if (silent && state.phase === "ready_to_restart" && pendingNativeUpdate) {
        emit({
          currentVersion,
          nativeUpdaterConfigured: status.nativeUpdaterConfigured,
          lastCheckedAt: Date.now(),
        });
        return state;
      }

      emit({
        phase: "checking",
        currentVersion,
        nativeUpdaterConfigured: status.nativeUpdaterConfigured,
        error: null,
      });

      try {
        if (isDesktopApp() && status.nativeUpdaterConfigured) {
          try {
            const { check } = await import("@tauri-apps/plugin-updater");
            const nativeUpdate = await check();
            if (nativeUpdate && isNewerVersion(nativeUpdate.version, currentVersion)) {
              const version = normalizeVersion(nativeUpdate.version);
              // Reuse already-staged update for the exact same version
              if (
                pendingNativeUpdate &&
                nativeDownloaded &&
                state.update?.version === version
              ) {
                try {
                  await nativeUpdate.close();
                } catch {
                  // ignore
                }
                emit({
                  phase: "ready_to_restart",
                  lastCheckedAt: Date.now(),
                  error: null,
                });
                return state;
              }

              await closeNativeUpdate();
              pendingNativeUpdate = nativeUpdate;
              nativeDownloaded = false;

              emit({
                phase: "available",
                lastCheckedAt: Date.now(),
                error: null,
                dismissedVersion:
                  state.dismissedVersion === version ? state.dismissedVersion : null,
                update: {
                  version,
                  currentVersion,
                  releaseNotes: (nativeUpdate.body || "").trim(),
                  publishedAt: nativeUpdate.date ?? null,
                  releaseUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${version}`,
                  downloadUrl: null,
                  canRestartToUpdate: true,
                },
              });

              if (autoDownload) {
                return await downloadUpdate();
              }
              return state;
            }

            await closeNativeUpdate();
            emit({
              phase: "up_to_date",
              update: null,
              downloadProgress: null,
              lastCheckedAt: Date.now(),
              error: null,
            });
            return state;
          } catch (nativeErr) {
            // If latest.json isn't published on the latest release yet, fall back cleanly to GitHub Releases API
            const fallback = await checkGithubFallback(
              currentVersion,
              status.platform,
              status.arch
            ).catch(() => null);
            if (fallback) {
              await closeNativeUpdate();
              emit({
                phase: "available",
                update: fallback,
                downloadProgress: null,
                lastCheckedAt: Date.now(),
                error: null,
              });
              return state;
            }
            throw nativeErr;
          }
        }

        // Web Studio mode or unsigned desktop build: check GitHub Releases API
        const fallback = await checkGithubFallback(
          currentVersion,
          status.platform,
          status.arch
        );
        if (fallback) {
          emit({
            phase: "available",
            update: fallback,
            downloadProgress: null,
            lastCheckedAt: Date.now(),
            error: null,
          });
        } else {
          emit({
            phase: "up_to_date",
            update: null,
            downloadProgress: null,
            lastCheckedAt: Date.now(),
            error: null,
          });
        }
        return state;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not check for updates";
        emit({
          phase: silent ? (state.update ? "available" : "idle") : "error",
          lastCheckedAt: Date.now(),
          error: silent ? null : message,
        });
        return state;
      } finally {
        activeCheckPromise = null;
      }
    })();

    return activeCheckPromise;
  };

  const restartToUpdate = async (onBeforeRestart?: () => Promise<void> | void) => {
    if (!state.update) return;

    if (!pendingNativeUpdate || !state.update.canRestartToUpdate) {
      await openExternalUrl(state.update.downloadUrl || state.update.releaseUrl);
      return;
    }

    if (!nativeDownloaded) {
      await downloadUpdate();
      if (!nativeDownloaded) return;
    }

    emit({ phase: "installing", error: null });

    try {
      if (onBeforeRestart) {
        await onBeforeRestart();
      }
      await pendingNativeUpdate.install();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to install update and restart";
      emit({
        phase: nativeDownloaded ? "ready_to_restart" : "available",
        error: message,
      });
    }
  };

  const openReleasePage = async () => {
    const url = state.update?.downloadUrl || state.update?.releaseUrl || GITHUB_RELEASES_PAGE;
    await openExternalUrl(url);
  };

  const dismissUpdate = () => {
    if (state.update) {
      emit({ dismissedVersion: state.update.version });
    }
  };

  const dispose = async () => {
    listeners.clear();
    await closeNativeUpdate();
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    checkForUpdates,
    downloadUpdate,
    restartToUpdate,
    openReleasePage,
    dismissUpdate,
    dispose,
  };
}
