import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Strip unpaired UTF-16 surrogates so JSON files are always valid UTF-8 for Rust serde_json.
 */
export function stripLoneSurrogates(str) {
  return String(str ?? "").replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ""
  );
}

export function safeJsonStringify(obj, space = 2) {
  return JSON.stringify(
    obj,
    (_k, v) => (typeof v === "string" ? stripLoneSurrogates(v) : v),
    space
  );
}

/**
 * Atomically write JSON data to `filePath` via a temp file in the same directory + rename.
 * Optionally enforces directory and file permissions (e.g., 0o700 / 0o600 for secret stores).
 */
export function writeJsonAtomic(filePath, data, opts = {}) {
  const { space = 2, mode, dirMode } = opts;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, ...(dirMode !== undefined ? { mode: dirMode } : {}) });
  if (dirMode !== undefined) {
    try {
      fs.chmodSync(dir, dirMode);
    } catch {
      // ignore chmod failures on unsupported platforms/filesystems
    }
  }
  const tmpName = `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString("hex")}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const payload = safeJsonStringify(data, space);
  try {
    fs.writeFileSync(tmpPath, payload, {
      encoding: "utf8",
      ...(mode !== undefined ? { mode } : {}),
    });
    if (mode !== undefined) {
      try {
        fs.chmodSync(tmpPath, mode);
      } catch {
        // ignore chmod failures on unsupported platforms/filesystems
      }
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}
