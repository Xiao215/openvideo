import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "@video-editor/shared";

const MAX_UNDO_STEPS = 100;
const MAX_PERSISTED_STEPS = 20;
const MAX_STORAGE_BYTES = 2_500_000;
export const DEFAULT_UNDO_COALESCE_WINDOW_MS = 500;

export interface PushUndoOptions {
  /**
   * Optional key grouping rapid continuous edits (slider drag, color scrub, typing)
   * into a single undo snapshot as long as updates arrive within `coalesceWindowMs`.
   */
  coalesceKey?: string;
  coalesceWindowMs?: number;
}

export interface CoalesceCursor {
  key: string;
  at: number;
}

export function shouldCoalesceUndoPush(
  last: CoalesceCursor | null,
  opts: PushUndoOptions | undefined,
  stackLength: number,
  now: number
): boolean {
  const key = opts?.coalesceKey;
  if (!key || !last || stackLength === 0) return false;
  const windowMs = opts.coalesceWindowMs ?? DEFAULT_UNDO_COALESCE_WINDOW_MS;
  return last.key === key && now - last.at <= windowMs;
}

export interface SerializedProjectSaver {
  enqueue: (project: Project, opts?: { debounceMs?: number }) => Promise<boolean>;
  flush: () => Promise<void>;
  discardForProject: (projectDir: string) => void;
  hasPending: () => boolean;
}

/**
 * Latest-wins serialized project saver.
 * Guarantees at most one `saveFn` call is in flight at any time so rapid continuous
 * edits (slider drags, color scrubs, inline text typing) never fire overlapping or
 * out-of-order disk writes, while discrete saves and project switches flush cleanly.
 */
export function createSerializedProjectSaver(
  saveFn: (project: Project) => Promise<unknown>,
  onError?: (err: unknown) => void
): SerializedProjectSaver {
  let inFlight: Promise<boolean> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingQueue: Array<{
    project: Project;
    resolvers: Array<(ok: boolean) => void>;
  }> = [];

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const kick = () => {
    if (inFlight || pendingQueue.length === 0) return;
    const batch = pendingQueue.shift()!;
    inFlight = (async () => {
      let ok = true;
      try {
        await saveFn(batch.project);
      } catch (err) {
        ok = false;
        onError?.(err);
      } finally {
        inFlight = null;
        for (const resolve of batch.resolvers) {
          resolve(ok);
        }
        if (pendingQueue.length > 0 && debounceTimer === null) {
          kick();
        }
      }
      return ok;
    })();
  };

  const enqueue = (project: Project, opts?: { debounceMs?: number }): Promise<boolean> => {
    const debounceMs = Math.max(0, opts?.debounceMs ?? 0);
    return new Promise<boolean>((resolve) => {
      const tail = pendingQueue[pendingQueue.length - 1];
      if (tail && tail.project.project_dir === project.project_dir) {
        // Latest-wins overwrite for the same project
        tail.project = project;
        tail.resolvers.push(resolve);
      } else {
        // Different project: if an earlier project was debouncing, flush it immediately
        if (pendingQueue.length > 0 && debounceTimer !== null) {
          clearDebounce();
          kick();
        }
        pendingQueue.push({ project, resolvers: [resolve] });
      }

      if (debounceMs > 0) {
        clearDebounce();
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          kick();
        }, debounceMs);
      } else {
        clearDebounce();
        kick();
      }
    });
  };

  const flush = async (): Promise<void> => {
    clearDebounce();
    while (inFlight || pendingQueue.length > 0) {
      if (!inFlight && pendingQueue.length > 0) {
        kick();
      }
      if (inFlight) {
        await inFlight;
      }
    }
  };

  const discardForProject = (projectDir: string) => {
    const nextQueue: typeof pendingQueue = [];
    for (const item of pendingQueue) {
      if (item.project.project_dir === projectDir) {
        for (const resolve of item.resolvers) {
          resolve(false);
        }
      } else {
        nextQueue.push(item);
      }
    }
    pendingQueue = nextQueue;
    if (pendingQueue.length === 0) {
      clearDebounce();
    }
  };

  return {
    enqueue,
    flush,
    discardForProject,
    hasPending: () => inFlight !== null || pendingQueue.length > 0 || debounceTimer !== null,
  };
}

function storageKeyForProject(projectDir: string | undefined): string | null {
  if (!projectDir) return null;
  return `openvideo:undo:${projectDir}`;
}

function saveUndoToSession(projectDir: string | undefined, stack: Project[]) {
  const key = storageKeyForProject(projectDir);
  if (!key || typeof sessionStorage === "undefined") return;
  try {
    // Persist most recent snapshots that fit comfortably under sessionStorage quota
    let slice = stack.slice(-MAX_PERSISTED_STEPS);
    while (slice.length > 0) {
      const encoded = JSON.stringify(slice);
      if (encoded.length <= MAX_STORAGE_BYTES) {
        sessionStorage.setItem(key, encoded);
        return;
      }
      slice = slice.slice(Math.ceil(slice.length / 2));
    }
    sessionStorage.removeItem(key);
  } catch {
    // Ignore QuotaExceededError / private browsing restrictions
  }
}

function loadUndoFromSession(projectDir: string | undefined): Project[] {
  const key = storageKeyForProject(projectDir);
  if (!key || typeof sessionStorage === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Project[]).slice(-MAX_UNDO_STEPS) : [];
  } catch {
    return [];
  }
}

export interface ProjectHistoryApi {
  undoStack: Project[];
  redoStack: Project[];
  canUndo: boolean;
  canRedo: boolean;
  pushUndoSnapshot: (prev: Project, opts?: PushUndoOptions) => void;
  popUndo: (current: Project | null) => Project | null;
  popRedo: (current: Project | null) => Project | null;
  resetHistory: (nextProjectDir?: string) => void;
}

/**
 * 100-step project undo/redo history with automatic per-project `sessionStorage`
 * persistence so an accidental browser refresh never wipes recent edit history.
 */
export function useProjectHistory(activeProjectDir: string | undefined): ProjectHistoryApi {
  const [undoStack, setUndoStack] = useState<Project[]>([]);
  const [redoStack, setRedoStack] = useState<Project[]>([]);
  const undoStackRef = useRef<Project[]>([]);
  const redoStackRef = useRef<Project[]>([]);
  const lastCoalesceRef = useRef<CoalesceCursor | null>(null);
  undoStackRef.current = undoStack;
  redoStackRef.current = redoStack;

  const lastRestoredDirRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!activeProjectDir || activeProjectDir === lastRestoredDirRef.current) return;
    lastRestoredDirRef.current = activeProjectDir;
    lastCoalesceRef.current = null;
    const restored = loadUndoFromSession(activeProjectDir);
    undoStackRef.current = restored;
    redoStackRef.current = [];
    setUndoStack(restored);
    setRedoStack([]);
  }, [activeProjectDir]);

  const pushUndoSnapshot = useCallback((prev: Project, opts?: PushUndoOptions) => {
    const now = Date.now();
    if (shouldCoalesceUndoPush(lastCoalesceRef.current, opts, undoStackRef.current.length, now)) {
      lastCoalesceRef.current = { key: opts!.coalesceKey!, at: now };
      if (redoStackRef.current.length > 0) {
        redoStackRef.current = [];
        setRedoStack([]);
      }
      return;
    }

    lastCoalesceRef.current = opts?.coalesceKey ? { key: opts.coalesceKey, at: now } : null;
    const nextUndo = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), prev];
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoStack(nextUndo);
    setRedoStack([]);
    saveUndoToSession(prev.project_dir, nextUndo);
  }, []);

  const popUndo = useCallback((current: Project | null): Project | null => {
    lastCoalesceRef.current = null;
    const stack = undoStackRef.current;
    if (stack.length === 0) return null;
    const previous = stack[stack.length - 1]!;
    const nextUndo = stack.slice(0, -1);
    undoStackRef.current = nextUndo;
    setUndoStack(nextUndo);
    if (current) {
      const nextRedo = [...redoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), current];
      redoStackRef.current = nextRedo;
      setRedoStack(nextRedo);
    }
    saveUndoToSession(previous.project_dir, nextUndo);
    return previous;
  }, []);

  const popRedo = useCallback((current: Project | null): Project | null => {
    lastCoalesceRef.current = null;
    const stack = redoStackRef.current;
    if (stack.length === 0) return null;
    const nextProj = stack[stack.length - 1]!;
    const nextRedo = stack.slice(0, -1);
    redoStackRef.current = nextRedo;
    setRedoStack(nextRedo);
    if (current) {
      const nextUndo = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), current];
      undoStackRef.current = nextUndo;
      setUndoStack(nextUndo);
      saveUndoToSession(current.project_dir, nextUndo);
    }
    return nextProj;
  }, []);

  const resetHistory = useCallback((nextProjectDir?: string) => {
    lastCoalesceRef.current = null;
    const restored = nextProjectDir ? loadUndoFromSession(nextProjectDir) : [];
    lastRestoredDirRef.current = nextProjectDir;
    undoStackRef.current = restored;
    redoStackRef.current = [];
    setUndoStack(restored);
    setRedoStack([]);
  }, []);

  return {
    undoStack,
    redoStack,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    pushUndoSnapshot,
    popUndo,
    popRedo,
    resetHistory,
  };
}
