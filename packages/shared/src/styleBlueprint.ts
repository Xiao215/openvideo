import type {
  ReferenceVideoFingerprint,
  StyleBlueprint,
  StyleBlueprintEditorialNotes,
} from "./types";

export interface BuildStyleBlueprintOptions {
  id?: string;
  name?: string;
  createdAt?: string;
  editorial_notes?: StyleBlueprintEditorialNotes;
  tags?: string[];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function sanitizeIdSlug(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  return slug || "blueprint";
}

function sanitizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

function sanitizeNumberArray(raw: unknown, maxLen = 5000): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const item of raw) {
    if (out.length >= maxLen) break;
    if (typeof item === "number" && Number.isFinite(item) && item >= 0) {
      out.push(round2(item));
    }
  }
  return out.sort((a, b) => a - b);
}

function inferAspectRatio(width: number, height: number): string {
  if (width <= 0 || height <= 0) return "16:9";
  const r = width / height;
  if (Math.abs(r - 16 / 9) < 0.08) return "16:9";
  if (Math.abs(r - 9 / 16) < 0.08) return "9:16";
  if (Math.abs(r - 1) < 0.08) return "1:1";
  if (Math.abs(r - 4 / 3) < 0.08) return "4:3";
  if (Math.abs(r - 4 / 5) < 0.08) return "4:5";
  return `${Math.round(width)}:${Math.round(height)}`;
}

function sanitizeFingerprint(raw: ReferenceVideoFingerprint): ReferenceVideoFingerprint {
  const width = Math.max(1, Math.round(finiteOr(raw.width, 1920)));
  const height = Math.max(1, Math.round(finiteOr(raw.height, 1080)));
  const duration_sec = round2(Math.max(0, finiteOr(raw.duration_sec, 0)));
  const fps = round2(clamp(finiteOr(raw.fps, 30), 1, 240));
  const cut_timestamps = sanitizeNumberArray(raw.cut_timestamps);
  const sampled_timestamps = sanitizeNumberArray(raw.sampled_timestamps);
  const shot_count = Math.max(
    0,
    Math.round(finiteOr(raw.shot_count, cut_timestamps.length > 0 ? cut_timestamps.length + 1 : duration_sec > 0 ? 1 : 0))
  );

  const avg_shot_sec = round2(Math.max(0, finiteOr(raw.avg_shot_sec, shot_count > 0 ? duration_sec / shot_count : 0)));
  const median_shot_sec = round2(Math.max(0, finiteOr(raw.median_shot_sec, avg_shot_sec)));
  const min_shot_sec = round2(Math.max(0, finiteOr(raw.min_shot_sec, avg_shot_sec)));
  const max_shot_sec = round2(Math.max(min_shot_sec, finiteOr(raw.max_shot_sec, avg_shot_sec)));
  const cuts_per_minute = round1(
    Math.max(
      0,
      finiteOr(
        raw.cuts_per_minute,
        duration_sec > 0 ? (cut_timestamps.length / duration_sec) * 60 : 0
      )
    )
  );
  const opening_5s_cuts = Math.max(
    0,
    Math.round(
      finiteOr(
        raw.opening_5s_cuts,
        cut_timestamps.filter((t) => t > 0 && t <= 5).length
      )
    )
  );

  const dominant_palette: string[] = [];
  const seenHex = new Set<string>();
  for (const hex of Array.isArray(raw.dominant_palette) ? raw.dominant_palette : []) {
    const clean = sanitizeHexColor(hex);
    if (clean && !seenHex.has(clean)) {
      seenHex.add(clean);
      dominant_palette.push(clean);
      if (dominant_palette.length >= 8) break;
    }
  }

  const bpmRaw = raw.bpm;
  const bpm =
    typeof bpmRaw === "number" && Number.isFinite(bpmRaw) && bpmRaw >= 30 && bpmRaw <= 260
      ? round1(bpmRaw)
      : null;

  const contactSheet =
    typeof raw.contact_sheet_path === "string" && raw.contact_sheet_path.trim().length > 0
      ? raw.contact_sheet_path.trim()
      : null;

  return {
    source_path: typeof raw.source_path === "string" ? raw.source_path.trim() : "",
    filename: typeof raw.filename === "string" && raw.filename.trim() ? raw.filename.trim() : "reference.mp4",
    width,
    height,
    aspect_ratio:
      typeof raw.aspect_ratio === "string" && raw.aspect_ratio.trim()
        ? raw.aspect_ratio.trim()
        : inferAspectRatio(width, height),
    duration_sec,
    fps,
    shot_count,
    cut_timestamps,
    avg_shot_sec,
    median_shot_sec,
    min_shot_sec,
    max_shot_sec,
    cuts_per_minute,
    opening_5s_cuts,
    avg_brightness: round2(clamp(finiteOr(raw.avg_brightness, 0.5), 0, 1)),
    avg_contrast: round2(clamp(finiteOr(raw.avg_contrast, 0.5), 0, 1)),
    avg_saturation: round2(clamp(finiteOr(raw.avg_saturation, 0.5), 0, 1)),
    warmth_bias: round2(clamp(finiteOr(raw.warmth_bias, 0), -1, 1)),
    dark_frame_ratio: round2(clamp(finiteOr(raw.dark_frame_ratio, 0), 0, 1)),
    bright_frame_ratio: round2(clamp(finiteOr(raw.bright_frame_ratio, 0), 0, 1)),
    dominant_palette,
    has_audio: Boolean(raw.has_audio),
    bpm,
    audio_class:
      typeof raw.audio_class === "string" && raw.audio_class.trim()
        ? raw.audio_class.trim()
        : raw.has_audio
          ? "ambient"
          : "silent",
    speech_ratio: round2(clamp(finiteOr(raw.speech_ratio, 0), 0, 1)),
    pause_count: Math.max(0, Math.round(finiteOr(raw.pause_count, 0))),
    avg_pause_sec: round2(Math.max(0, finiteOr(raw.avg_pause_sec, 0))),
    energy_dynamic_range: round2(clamp(finiteOr(raw.energy_dynamic_range, 0), 0, 1)),
    contact_sheet_path: contactSheet,
    sampled_timestamps,
  };
}

function sanitizeEditorialNotes(
  raw: unknown
): StyleBlueprintEditorialNotes | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const keys: Array<keyof StyleBlueprintEditorialNotes> = [
    "pacing_summary",
    "framing_and_layout",
    "typography_style",
    "color_and_lighting",
    "audio_and_rhythm",
    "do_not_copy",
  ];
  const out: StyleBlueprintEditorialNotes = {};
  let hasAny = false;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      out[key] = val.trim();
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function sanitizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out.length > 0 ? out : undefined;
}

function describeWarmth(warmthBias: number): string {
  if (warmthBias >= 0.18) return "warm";
  if (warmthBias <= -0.18) return "cool";
  return "neutral";
}

function describeBrightness(avgBrightness: number): string {
  if (avgBrightness < 0.32) return "low-key / dark";
  if (avgBrightness > 0.66) return "high-key / bright";
  return "mid-key / balanced";
}

/**
 * Produces a crisp, objective Markdown summary of a `ReferenceVideoFingerprint`
 * covering pacing, shot duration statistics, color/luminance profile, and audio rhythm.
 */
export function summarizeFingerprintToMarkdown(fpRaw: ReferenceVideoFingerprint): string {
  const fp = sanitizeFingerprint(fpRaw);
  const lines: string[] = [];

  lines.push(`### Reference Video Fingerprint: ${fp.filename}`);
  lines.push("");
  lines.push(
    `- **Format:** ${fp.width}x${fp.height} (${fp.aspect_ratio}), ${round2(fp.duration_sec)}s @ ${round2(fp.fps)} fps`
  );
  lines.push(
    `- **Pacing & Cuts:** ${fp.shot_count} shots, ${round1(fp.cuts_per_minute)} cuts/min, ${fp.opening_5s_cuts} cut${fp.opening_5s_cuts === 1 ? "" : "s"} in opening 5s`
  );
  lines.push(
    `- **Shot Lengths:** avg ${round2(fp.avg_shot_sec)}s, median ${round2(fp.median_shot_sec)}s, range ${round2(fp.min_shot_sec)}s–${round2(fp.max_shot_sec)}s`
  );
  lines.push(
    `- **Luminance & Color:** brightness ${round2(fp.avg_brightness)} (${describeBrightness(fp.avg_brightness)}), contrast ${round2(fp.avg_contrast)}, saturation ${round2(fp.avg_saturation)}, warmth ${round2(fp.warmth_bias)} (${describeWarmth(fp.warmth_bias)})`
  );
  lines.push(
    `- **Frame Distribution:** dark frames ${Math.round(fp.dark_frame_ratio * 100)}%, bright frames ${Math.round(fp.bright_frame_ratio * 100)}%`
  );
  lines.push(
    `- **Dominant Palette:** ${fp.dominant_palette.length > 0 ? fp.dominant_palette.map((c) => `\`${c}\``).join(" ") : "none detected"}`
  );

  if (fp.has_audio) {
    const bpmText = fp.bpm !== null && fp.bpm !== undefined ? `, ~${round1(fp.bpm)} BPM` : "";
    lines.push(
      `- **Audio & Rhythm:** ${fp.audio_class}${bpmText}, speech ratio ${Math.round(fp.speech_ratio * 100)}%, ${fp.pause_count} pauses (avg ${round2(fp.avg_pause_sec)}s), dynamic range ${round2(fp.energy_dynamic_range)}`
    );
  } else {
    lines.push(`- **Audio & Rhythm:** silent (no audio track)`);
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Builds a normalized `StyleBlueprint` object from a measured `ReferenceVideoFingerprint`.
 */
export function buildStyleBlueprintFromFingerprint(
  fpRaw: ReferenceVideoFingerprint,
  opts?: BuildStyleBlueprintOptions
): StyleBlueprint {
  const fingerprint = sanitizeFingerprint(fpRaw);
  const fileStem = fingerprint.filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Reference";
  const name =
    typeof opts?.name === "string" && opts.name.trim().length > 0
      ? opts.name.trim()
      : `${fileStem} Style`;
  const id =
    typeof opts?.id === "string" && opts.id.trim().length > 0
      ? sanitizeIdSlug(opts.id)
      : `bp-${sanitizeIdSlug(name)}`;
  const created_at =
    typeof opts?.createdAt === "string" && !Number.isNaN(Date.parse(opts.createdAt))
      ? new Date(opts.createdAt).toISOString()
      : new Date().toISOString();
  const editorial_notes = sanitizeEditorialNotes(opts?.editorial_notes);
  const tags = sanitizeTags(opts?.tags);

  return {
    id,
    name,
    created_at,
    source_filename: fingerprint.filename,
    fingerprint,
    ...(editorial_notes ? { editorial_notes } : {}),
    ...(tags ? { tags } : {}),
  };
}

/**
 * Formats a `StyleBlueprint` into a compact, strictly genre-neutral guidance block for the Director.
 * Translates structural rhythm, luminance balance, audio cadence, and editorial notes onto the
 * user's own footage while explicitly forbidding copying any reference subject matter or literal copy.
 */
export function formatStyleBlueprintForDirector(bp: StyleBlueprint): string {
  const fp = sanitizeFingerprint(bp.fingerprint);
  const lines: string[] = [];

  lines.push(`ACTIVE STYLE BLUEPRINT: "${bp.name}" (source: ${bp.source_filename})`);
  lines.push(
    "Transfer Rule: Apply ONLY the structural pacing, framing cadence, luminance/color balance, and audio rhythm below to the user's OWN footage and brief. NEVER copy the reference video's topic, literal text, names, branding, or unrelated visual motifs."
  );

  lines.push(
    `- Shot Cadence: target ~${round2(fp.avg_shot_sec)}s avg / ${round2(fp.median_shot_sec)}s median shot length (${round1(fp.cuts_per_minute)} cuts/min; range ${round2(fp.min_shot_sec)}s-${round2(fp.max_shot_sec)}s; opening 5s hook has ${fp.opening_5s_cuts} cut${fp.opening_5s_cuts === 1 ? "" : "s"}).`
  );

  const paletteNote =
    fp.dominant_palette.length > 0
      ? ` Reference tonal swatches (optional accents only if compatible with user footage): ${fp.dominant_palette.slice(0, 5).join(", ")}.`
      : "";
  lines.push(
    `- Luminance & Color Balance: ${describeBrightness(fp.avg_brightness)} (brightness ${round2(fp.avg_brightness)}, contrast ${round2(fp.avg_contrast)}, saturation ${round2(fp.avg_saturation)}, ${describeWarmth(fp.warmth_bias)} bias ${round2(fp.warmth_bias)}).${paletteNote}`
  );

  if (fp.has_audio) {
    const bpmPart = fp.bpm !== null && fp.bpm !== undefined ? `, tempo ~${round1(fp.bpm)} BPM` : "";
    lines.push(
      `- Audio Cadence: ${fp.audio_class}${bpmPart}, speech density ${Math.round(fp.speech_ratio * 100)}%, avg pause ${round2(fp.avg_pause_sec)}s (${fp.pause_count} pauses), energy range ${round2(fp.energy_dynamic_range)}.`
    );
  } else {
    lines.push("- Audio Cadence: reference has no audio; follow the user's brief and project audio assets.");
  }

  const notes = sanitizeEditorialNotes(bp.editorial_notes);
  if (notes) {
    if (notes.pacing_summary) lines.push(`- Pacing Notes: ${notes.pacing_summary}`);
    if (notes.framing_and_layout) lines.push(`- Framing & Layout: ${notes.framing_and_layout}`);
    if (notes.typography_style) lines.push(`- Typography Style: ${notes.typography_style}`);
    if (notes.color_and_lighting) lines.push(`- Color & Lighting: ${notes.color_and_lighting}`);
    if (notes.audio_and_rhythm) lines.push(`- Audio & Rhythm: ${notes.audio_and_rhythm}`);
    if (notes.do_not_copy) lines.push(`- Do Not Copy: ${notes.do_not_copy}`);
  }

  return lines.join("\n");
}

/**
 * Defensively parses and sanitizes a stored/untrusted JSON value into a valid `StyleBlueprint`,
 * returning `null` if the payload is structurally invalid.
 */
export function normalizeStyleBlueprint(raw: unknown): StyleBlueprint | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const obj = parsed as Record<string, unknown>;
  if (!obj.fingerprint || typeof obj.fingerprint !== "object" || Array.isArray(obj.fingerprint)) {
    return null;
  }

  const rawFp = obj.fingerprint as Partial<ReferenceVideoFingerprint>;
  const hasCoreMetric =
    typeof rawFp.filename === "string" ||
    typeof rawFp.duration_sec === "number" ||
    typeof rawFp.width === "number";
  if (!hasCoreMetric) return null;

  const fingerprint = sanitizeFingerprint(rawFp as ReferenceVideoFingerprint);
  const sourceFilename =
    typeof obj.source_filename === "string" && obj.source_filename.trim().length > 0
      ? obj.source_filename.trim()
      : fingerprint.filename;

  const name =
    typeof obj.name === "string" && obj.name.trim().length > 0
      ? obj.name.trim()
      : `${sourceFilename.replace(/\.[^.]+$/, "") || "Reference"} Style`;

  const id =
    typeof obj.id === "string" && obj.id.trim().length > 0
      ? sanitizeIdSlug(obj.id)
      : `bp-${sanitizeIdSlug(name)}`;

  const created_at =
    typeof obj.created_at === "string" && !Number.isNaN(Date.parse(obj.created_at))
      ? new Date(obj.created_at).toISOString()
      : new Date(0).toISOString();

  const editorial_notes = sanitizeEditorialNotes(obj.editorial_notes);
  const tags = sanitizeTags(obj.tags);

  return {
    id,
    name,
    created_at,
    source_filename: sourceFilename,
    fingerprint,
    ...(editorial_notes ? { editorial_notes } : {}),
    ...(tags ? { tags } : {}),
  };
}
