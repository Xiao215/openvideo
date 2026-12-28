import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "@video-editor/shared";

const MAX_UNDO_STEPS = 100;
const MAX_PERSISTED_STEPS = 20;
const MAX_STORAGE_BYTES = 2_500_000;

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
  pushUndoSnapshot: (prev: Project) => void;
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
  undoStackRef.current = undoStack;
  redoStackRef.current = redoStack;

  const lastRestoredDirRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!activeProjectDir || activeProjectDir === lastRestoredDirRef.current) return;
    lastRestoredDirRef.current = activeProjectDir;
    const restored = loadUndoFromSession(activeProjectDir);
    undoStackRef.current = restored;
    redoStackRef.current = [];
    setUndoStack(restored);
    setRedoStack([]);
  }, [activeProjectDir]);

  const pushUndoSnapshot = useCallback((prev: Project) => {
    const nextUndo = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), prev];
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoStack(nextUndo);
    setRedoStack([]);
    saveUndoToSession(prev.project_dir, nextUndo);
  }, []);

  const popUndo = useCallback((current: Project | null): Project | null => {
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
