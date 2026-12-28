import fs from "node:fs";
import path from "node:path";

/**
 * Resolve a canonical project directory key so symlinks (e.g. /var vs /private/var on macOS)
 * and non-normalized paths always share the exact same lock queue.
 */
export function canonicalProjectKey(projectDir) {
  const raw = String(projectDir || "").trim();
  if (!raw) return "__default_project__";
  const abs = path.resolve(raw);
  try {
    return fs.realpathSync(abs);
  } catch {
    const tail = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      if (fs.existsSync(cur)) {
        try {
          return path.join(fs.realpathSync(cur), ...tail);
        } catch {
          return abs;
        }
      }
    }
  }
}

const projectQueues = new Map();
const activeRenders = new Map();

/**
 * Per-canonical-project-path FIFO async queue to serialize read-modify-write mutations
 * on `project.json` and project state files without losing concurrent updates.
 */
export async function withProjectLock(projectDir, fn) {
  const key = canonicalProjectKey(projectDir);
  const prev = projectQueues.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  projectQueues.set(key, tail);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (projectQueues.get(key) === tail) {
      projectQueues.delete(key);
    }
  }
}

/**
 * Non-blocking per-project render lock.
 * Returns an idempotent `release()` function if acquired, or `null` if a render is already active
 * for that canonical project directory.
 */
export function tryAcquireRenderLock(projectDir, meta = {}) {
  const key = canonicalProjectKey(projectDir);
  if (activeRenders.has(key)) {
    return null;
  }
  const token = {
    startedAt: Date.now(),
    ...meta,
  };
  activeRenders.set(key, token);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (activeRenders.get(key) === token) {
      activeRenders.delete(key);
    }
  };
}

/**
 * Inspect whether a render is currently active for `projectDir`.
 */
export function isRenderLocked(projectDir) {
  return activeRenders.has(canonicalProjectKey(projectDir));
}
