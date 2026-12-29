import type { OverlayClip, PrivacyBlurStyle, PrivacyTrackPoint } from "./types";

export interface EvaluatedPrivacyBox {
  x: number;
  y: number;
  box_width: number;
  box_height: number;
}

export interface PrivacyRedactionRegion {
  label: string;
  start_sec: number;
  end_sec: number;
  x: number;
  y: number;
  box_width: number;
  box_height: number;
  style?: PrivacyBlurStyle;
  strength?: number;
  track?: PrivacyTrackPoint[];
  confidence?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function sanitizePrivacyStyle(raw: unknown): PrivacyBlurStyle {
  if (raw === "gaussian" || raw === "solid" || raw === "pixelate") return raw;
  if (raw === "blur") return "gaussian";
  if (raw === "mosaic" || raw === "pixel") return "pixelate";
  if (raw === "black" || raw === "box" || raw === "mask") return "solid";
  return "pixelate";
}

/** Normalizes blur strength to Rust renderer's [0.1, 1.0] scale (default 0.65). */
function sanitizeBlurStrength(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0.65;
  const normalized = raw > 1 && raw <= 100 ? raw / 100 : raw;
  return round2(clamp(normalized, 0.1, 1.0));
}

function clampBoxInsideCanvas(
  x: number,
  y: number,
  w: number,
  h: number
): EvaluatedPrivacyBox {
  const box_width = round4(clamp(w, 0.01, 1));
  const box_height = round4(clamp(h, 0.01, 1));
  const cx = round4(clamp(x, 0, 1));
  const cy = round4(clamp(y, 0, 1));
  return { x: cx, y: cy, box_width, box_height };
}

/**
 * Evaluates a privacy redaction box at clip-local `localTimeSec` using piecewise-linear
 * interpolation over `overlay.motion_track`, falling back to static `overlay.x/y/box_width/box_height`.
 * Safely clamped inside `[0, 1]` and guarded against NaN/Infinity.
 */
export function evaluatePrivacyBoxAtTime(
  overlay: Pick<OverlayClip, "x" | "y" | "box_width" | "box_height" | "motion_track">,
  localTimeSec: number
): EvaluatedPrivacyBox {
  const baseW = clamp(finiteOr(overlay.box_width, 0.18), 0.01, 1);
  const baseH = clamp(finiteOr(overlay.box_height, 0.12), 0.01, 1);
  const baseX = clamp(finiteOr(overlay.x, 0.5), 0, 1);
  const baseY = clamp(finiteOr(overlay.y, 0.5), 0, 1);

  const rawTrack = Array.isArray(overlay.motion_track) ? overlay.motion_track : [];
  const validTrack = rawTrack
    .filter(
      (pt): pt is PrivacyTrackPoint =>
        Boolean(pt) &&
        typeof pt.time_sec === "number" &&
        Number.isFinite(pt.time_sec) &&
        typeof pt.x === "number" &&
        Number.isFinite(pt.x) &&
        typeof pt.y === "number" &&
        Number.isFinite(pt.y)
    )
    .sort((a, b) => a.time_sec - b.time_sec);

  if (validTrack.length === 0 || !Number.isFinite(localTimeSec)) {
    return clampBoxInsideCanvas(baseX, baseY, baseW, baseH);
  }

  const first = validTrack[0]!;
  if (validTrack.length === 1 || localTimeSec <= first.time_sec) {
    return clampBoxInsideCanvas(
      first.x,
      first.y,
      finiteOr(first.box_width, baseW),
      finiteOr(first.box_height, baseH)
    );
  }

  const last = validTrack[validTrack.length - 1]!;
  if (localTimeSec >= last.time_sec) {
    return clampBoxInsideCanvas(
      last.x,
      last.y,
      finiteOr(last.box_width, baseW),
      finiteOr(last.box_height, baseH)
    );
  }

  for (let i = 0; i < validTrack.length - 1; i++) {
    const a = validTrack[i]!;
    const b = validTrack[i + 1]!;
    if (localTimeSec >= a.time_sec && localTimeSec <= b.time_sec) {
      const span = b.time_sec - a.time_sec;
      const t = span <= 1e-6 ? 1 : clamp((localTimeSec - a.time_sec) / span, 0, 1);
      const aW = finiteOr(a.box_width, baseW);
      const bW = finiteOr(b.box_width, baseW);
      const aH = finiteOr(a.box_height, baseH);
      const bH = finiteOr(b.box_height, baseH);

      return clampBoxInsideCanvas(
        a.x + (b.x - a.x) * t,
        a.y + (b.y - a.y) * t,
        aW + (bW - aW) * t,
        aH + (bH - aH) * t
      );
    }
  }

  return clampBoxInsideCanvas(
    last.x,
    last.y,
    finiteOr(last.box_width, baseW),
    finiteOr(last.box_height, baseH)
  );
}

/**
 * Converts a detected or manual redaction region into a valid `OverlayClip` with `kind: "privacy_blur"`.
 */
export function buildPrivacyBlurOverlay(
  region: PrivacyRedactionRegion,
  index = 0
): OverlayClip {
  const startSec = round3(Math.max(0, finiteOr(region.start_sec, 0)));
  const rawEnd = finiteOr(region.end_sec, startSec + 1);
  const endSec = round3(Math.max(startSec + 0.1, rawEnd));
  const duration = round3(endSec - startSec);

  const box = clampBoxInsideCanvas(
    finiteOr(region.x, 0.5),
    finiteOr(region.y, 0.5),
    finiteOr(region.box_width, 0.18),
    finiteOr(region.box_height, 0.12)
  );

  const style = sanitizePrivacyStyle(region.style);
  const strength = sanitizeBlurStrength(region.strength);

  const cleanTrack: PrivacyTrackPoint[] = [];
  if (Array.isArray(region.track)) {
    for (const pt of region.track) {
      if (
        !pt ||
        typeof pt.time_sec !== "number" ||
        !Number.isFinite(pt.time_sec) ||
        typeof pt.x !== "number" ||
        !Number.isFinite(pt.x) ||
        typeof pt.y !== "number" ||
        !Number.isFinite(pt.y)
      ) {
        continue;
      }
      const trackBox = clampBoxInsideCanvas(
        pt.x,
        pt.y,
        finiteOr(pt.box_width, box.box_width),
        finiteOr(pt.box_height, box.box_height)
      );
      cleanTrack.push({
        time_sec: round3(clamp(pt.time_sec, 0, duration)),
        x: trackBox.x,
        y: trackBox.y,
        ...(pt.box_width !== undefined && pt.box_width !== null && Number.isFinite(pt.box_width)
          ? { box_width: trackBox.box_width }
          : {}),
        ...(pt.box_height !== undefined && pt.box_height !== null && Number.isFinite(pt.box_height)
          ? { box_height: trackBox.box_height }
          : {}),
      });
    }
    cleanTrack.sort((a, b) => a.time_sec - b.time_sec);
  }

  const seq = Math.max(1, Math.floor(finiteOr(index, 0)) + 1);
  const id = `ov_priv_${String(seq).padStart(2, "0")}`;
  const label =
    typeof region.label === "string" && region.label.trim().length > 0
      ? region.label.trim()
      : "Redacted region";

  return {
    id,
    kind: "privacy_blur",
    timeline_start: startSec,
    duration,
    text: label,
    subtext: null,
    x: box.x,
    y: box.y,
    font_size: 16,
    color: "#ffffff",
    bg_color: style === "solid" ? "#111111" : "rgba(0,0,0,0.65)",
    box_width: box.box_width,
    box_height: box.box_height,
    privacy_style: style,
    blur_strength: strength,
    ...(cleanTrack.length > 0 ? { motion_track: cleanTrack } : {}),
  };
}

function tryParseJsonPayload(rawJson: unknown): unknown {
  if (typeof rawJson !== "string") return rawJson;
  const trimmed = rawJson.trim();
  if (!trimmed) return null;

  // Strip optional markdown code fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1]!.trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // Attempt extracting outermost JSON array or object
    const firstBracket = candidate.indexOf("[");
    const lastBracket = candidate.lastIndexOf("]");
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");

    const slices: string[] = [];
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      slices.push(candidate.slice(firstBracket, lastBracket + 1));
    }
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      slices.push(candidate.slice(firstBrace, lastBrace + 1));
    }
    // Prefer whichever starts earlier in the string
    slices.sort((a, b) => candidate.indexOf(a) - candidate.indexOf(b));
    for (const s of slices) {
      try {
        return JSON.parse(s);
      } catch {
        // continue
      }
    }
    return null;
  }
}

function boxToEdges(r: Pick<PrivacyRedactionRegion, "x" | "y" | "box_width" | "box_height">) {
  const x1 = clamp(r.x - r.box_width / 2, 0, 1);
  const y1 = clamp(r.y - r.box_height / 2, 0, 1);
  const x2 = clamp(r.x + r.box_width / 2, 0, 1);
  const y2 = clamp(r.y + r.box_height / 2, 0, 1);
  return { x1, y1, x2, y2 };
}

function computeBoxIoU(a: PrivacyRedactionRegion, b: PrivacyRedactionRegion): number {
  const ea = boxToEdges(a);
  const eb = boxToEdges(b);
  const ix1 = Math.max(ea.x1, eb.x1);
  const iy1 = Math.max(ea.y1, eb.y1);
  const ix2 = Math.min(ea.x2, eb.x2);
  const iy2 = Math.min(ea.y2, eb.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, ea.x2 - ea.x1) * Math.max(0, ea.y2 - ea.y1);
  const areaB = Math.max(0, eb.x2 - eb.x1) * Math.max(0, eb.y2 - eb.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function shouldMergeDuplicateBoxes(
  a: PrivacyRedactionRegion,
  b: PrivacyRedactionRegion
): boolean {
  // Must overlap or be nearly contiguous in time (<= 0.5s gap)
  const timeGap = Math.max(a.start_sec - b.end_sec, b.start_sec - a.end_sec);
  if (timeGap > 0.5) return false;

  const iou = computeBoxIoU(a, b);
  if (iou >= 0.45) return true;

  // Merge tiny/overlapping duplicate boxes whose centers are almost identical
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  const dw = Math.abs(a.box_width - b.box_width);
  const dh = Math.abs(a.box_height - b.box_height);
  if (dx <= 0.035 && dy <= 0.035 && dw <= 0.06 && dh <= 0.06) return true;

  return false;
}

function mergeTwoRegions(
  a: PrivacyRedactionRegion,
  b: PrivacyRedactionRegion
): PrivacyRedactionRegion {
  const ea = boxToEdges(a);
  const eb = boxToEdges(b);
  const x1 = Math.min(ea.x1, eb.x1);
  const y1 = Math.min(ea.y1, eb.y1);
  const x2 = Math.max(ea.x2, eb.x2);
  const y2 = Math.max(ea.y2, eb.y2);

  const mergedBox = clampBoxInsideCanvas(
    (x1 + x2) / 2,
    (y1 + y2) / 2,
    Math.max(0.02, x2 - x1),
    Math.max(0.02, y2 - y1)
  );

  const confA = finiteOr(a.confidence, 0.5);
  const confB = finiteOr(b.confidence, 0.5);
  const primary = confB > confA ? b : a;
  const mergedStart = round3(Math.min(a.start_sec, b.start_sec));
  const mergedEnd = round3(Math.max(a.end_sec, b.end_sec));

  const mergedTrack: PrivacyTrackPoint[] = [];
  for (const src of [a, b]) {
    if (!Array.isArray(src.track)) continue;
    const offset = src.start_sec - mergedStart;
    for (const pt of src.track) {
      mergedTrack.push({
        ...pt,
        time_sec: round3(Math.max(0, pt.time_sec + offset)),
      });
    }
  }
  mergedTrack.sort((p1, p2) => p1.time_sec - p2.time_sec);

  return {
    label: primary.label,
    start_sec: mergedStart,
    end_sec: mergedEnd,
    x: mergedBox.x,
    y: mergedBox.y,
    box_width: mergedBox.box_width,
    box_height: mergedBox.box_height,
    style: primary.style ?? a.style ?? b.style ?? "pixelate",
    ...(primary.strength !== undefined ? { strength: primary.strength } : {}),
    ...(a.confidence !== undefined || b.confidence !== undefined
      ? { confidence: round2(Math.max(confA, confB)) }
      : {}),
    ...(mergedTrack.length > 0 ? { track: mergedTrack } : {}),
  };
}

/**
 * Defensively parses VLM JSON detection output into sanitized `PrivacyRedactionRegion[]`:
 * - Accepts JSON strings (including markdown fences) or already-parsed arrays/objects (`regions`, `detections`, `items`).
 * - Rejects malformed/non-finite/out-of-range coordinates.
 * - Clamps boxes cleanly inside `[0, 1]` and time bounds inside `[0, durationSec]`.
 * - Merges tiny/overlapping duplicate boxes.
 */
export function parseVlmPrivacyDetections(
  rawJson: unknown,
  durationSec: number
): PrivacyRedactionRegion[] {
  const parsed = tryParseJsonPayload(rawJson);
  if (!parsed) return [];

  let items: unknown[] = [];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const list = obj.regions ?? obj.detections ?? obj.items ?? obj.redactions;
    if (Array.isArray(list)) items = list;
  }

  if (items.length === 0) return [];

  const maxDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 60;
  const parsedRegions: PrivacyRedactionRegion[] = [];

  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;

    const x = rec.x;
    const y = rec.y;
    const w = rec.box_width ?? rec.width ?? rec.w;
    const h = rec.box_height ?? rec.height ?? rec.h;

    if (
      typeof x !== "number" ||
      !Number.isFinite(x) ||
      typeof y !== "number" ||
      !Number.isFinite(y) ||
      typeof w !== "number" ||
      !Number.isFinite(w) ||
      typeof h !== "number" ||
      !Number.isFinite(h)
    ) {
      continue;
    }

    // Reject obviously malformed coordinates (negative, >1 center, zero/negative/oversized dims)
    if (x < 0 || x > 1 || y < 0 || y > 1 || w <= 0 || h <= 0 || w > 1.5 || h > 1.5) {
      continue;
    }

    const clampedW = round4(clamp(w, 0.02, 1));
    const clampedH = round4(clamp(h, 0.02, 1));
    const halfW = clampedW / 2;
    const halfH = clampedH / 2;
    const clampedX = round4(clamp(x, halfW, 1 - halfW));
    const clampedY = round4(clamp(y, halfH, 1 - halfH));

    const rawStart =
      typeof rec.start_sec === "number" && Number.isFinite(rec.start_sec)
        ? rec.start_sec
        : typeof rec.time_sec === "number" && Number.isFinite(rec.time_sec)
          ? rec.time_sec
          : 0;
    if (rawStart >= maxDur) continue;
    const startSec = round3(clamp(rawStart, 0, Math.max(0, maxDur - 0.1)));

    const rawEnd =
      typeof rec.end_sec === "number" && Number.isFinite(rec.end_sec)
        ? rec.end_sec
        : startSec + 2.0;
    const endSec = round3(clamp(Math.max(startSec + 0.1, rawEnd), startSec + 0.1, maxDur));

    const label =
      typeof rec.label === "string" && rec.label.trim().length > 0
        ? rec.label.trim()
        : typeof rec.kind === "string" && rec.kind.trim().length > 0
          ? rec.kind.trim()
          : "Sensitive region";

    const style = sanitizePrivacyStyle(rec.style ?? rec.privacy_style);
    const strength =
      typeof rec.strength === "number" && Number.isFinite(rec.strength)
        ? sanitizeBlurStrength(rec.strength)
        : typeof rec.blur_strength === "number" && Number.isFinite(rec.blur_strength)
          ? sanitizeBlurStrength(rec.blur_strength)
          : undefined;
    const confidence =
      typeof rec.confidence === "number" && Number.isFinite(rec.confidence)
        ? round2(clamp(rec.confidence, 0, 1))
        : undefined;

    const track: PrivacyTrackPoint[] = [];
    if (Array.isArray(rec.track ?? rec.motion_track)) {
      const rawTrack = (rec.track ?? rec.motion_track) as unknown[];
      for (const tp of rawTrack) {
        if (!tp || typeof tp !== "object" || Array.isArray(tp)) continue;
        const trec = tp as Record<string, unknown>;
        if (
          typeof trec.time_sec !== "number" ||
          !Number.isFinite(trec.time_sec) ||
          typeof trec.x !== "number" ||
          !Number.isFinite(trec.x) ||
          typeof trec.y !== "number" ||
          !Number.isFinite(trec.y) ||
          trec.x < 0 ||
          trec.x > 1 ||
          trec.y < 0 ||
          trec.y > 1
        ) {
          continue;
        }
        const pt: PrivacyTrackPoint = {
          time_sec: round3(clamp(trec.time_sec, 0, endSec - startSec)),
          x: round4(clamp(trec.x, 0, 1)),
          y: round4(clamp(trec.y, 0, 1)),
        };
        if (typeof trec.box_width === "number" && Number.isFinite(trec.box_width) && trec.box_width > 0) {
          pt.box_width = round4(clamp(trec.box_width, 0.02, 1));
        }
        if (typeof trec.box_height === "number" && Number.isFinite(trec.box_height) && trec.box_height > 0) {
          pt.box_height = round4(clamp(trec.box_height, 0.02, 1));
        }
        track.push(pt);
      }
      track.sort((a, b) => a.time_sec - b.time_sec);
    }

    parsedRegions.push({
      label,
      start_sec: startSec,
      end_sec: endSec,
      x: clampedX,
      y: clampedY,
      box_width: clampedW,
      box_height: clampedH,
      style,
      ...(strength !== undefined ? { strength } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
      ...(track.length > 0 ? { track } : {}),
    });
  }

  // Deterministic sort before deduplication/merging
  parsedRegions.sort(
    (a, b) => a.start_sec - b.start_sec || a.x - b.x || a.y - b.y
  );

  // Merge tiny/overlapping duplicate boxes
  const merged: PrivacyRedactionRegion[] = [];
  for (const region of parsedRegions) {
    const matchIdx = merged.findIndex((existing) =>
      shouldMergeDuplicateBoxes(existing, region)
    );
    if (matchIdx >= 0) {
      merged[matchIdx] = mergeTwoRegions(merged[matchIdx]!, region);
    } else {
      merged.push(region);
    }
  }

  return merged.sort(
    (a, b) => a.start_sec - b.start_sec || a.x - b.x || a.y - b.y
  );
}
