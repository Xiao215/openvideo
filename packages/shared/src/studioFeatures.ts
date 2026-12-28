import { isSubtitleOverlay } from "./critic";
import {
  assetById,
  createTimelineBranch,
  repackV1Timeline,
  timelineDuration,
} from "./diffUtils";
import { chatCompletionText, extractFirstJsonObject } from "./openaiClient";
import type {
  CaptionStyle,
  FocalPoint,
  HighlightCandidate,
  MediaAsset,
  OpenAiConfig,
  OverlayClip,
  Project,
  TimeRange,
  Timeline,
  TimelineMarker,
  TimelineTranscriptSegment,
  TimelineTranscriptWord,
  TranscriptWord,
  VideoClip,
} from "./types";

const FILLER_SET = new Set([
  "um",
  "umm",
  "uh",
  "uhh",
  "er",
  "erm",
  "ah",
  "ahh",
  "hmm",
  "hm",
  "basically",
  "literally",
  "嗯",
  "呃",
  "啊",
  "那个",
]);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function allocUniqueId(existing: Set<string>, prefix: string): string {
  let seq = existing.size + 1;
  let cand = `${prefix}${String(seq).padStart(2, "0")}`;
  while (existing.has(cand)) {
    seq += 1;
    cand = `${prefix}${String(seq).padStart(2, "0")}`;
  }
  existing.add(cand);
  return cand;
}

export function isFillerWord(raw: string): boolean {
  const cleaned = raw
    .toLowerCase()
    .replace(/^[^a-z0-9\u4e00-\u9fff]+|[^a-z0-9\u4e00-\u9fff]+$/gi, "");
  return FILLER_SET.has(cleaned);
}

/**
 * Tokenize English/CJK text into spoken word tokens while preserving punctuation attached to words.
 */
function tokenizeSpokenWords(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  if (hasCjk && !/\s+/.test(trimmed)) {
    // Group Chinese characters into natural 2-3 char rhythmic chunks
    const chars = Array.from(trimmed);
    const out: string[] = [];
    let buf = "";
    for (const ch of chars) {
      buf += ch;
      if (/[，。！？、；：,.!?;:]/.test(ch) || buf.length >= 2) {
        out.push(buf);
        buf = "";
      }
    }
    if (buf) out.push(buf);
    return out;
  }
  return trimmed.split(/\s+/).filter(Boolean);
}

/**
 * Distributes spoken words accurately across detected speech segments (or full clip duration)
 * proportionally by syllable/character weight.
 */
export function alignScriptToSpeechSegments(
  text: string,
  speechSegments: TimeRange[],
  durationSec: number,
  baseOffset = 0
): TranscriptWord[] {
  const tokens = tokenizeSpokenWords(text);
  if (tokens.length === 0) return [];

  const validSegments = (speechSegments ?? [])
    .filter(
      (s) =>
        s &&
        Number.isFinite(s.start) &&
        Number.isFinite(s.end) &&
        s.end > s.start + 0.04
    )
    .sort((a, b) => a.start - b.start);

  const safeBase = Number.isFinite(baseOffset) ? baseOffset : 0;
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 1;
  const windows: TimeRange[] =
    validSegments.length > 0
      ? validSegments
      : [{ start: safeBase, end: safeBase + Math.max(0.6, safeDur) }];

  const totalSpeech = windows.reduce((sum, w) => sum + Math.max(0.05, w.end - w.start), 0);
  const weights = tokens.map((w) => Math.max(1.5, w.replace(/[^a-z0-9\u4e00-\u9fff]/gi, "").length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  const mapSpeechPosToTime = (pos: number): number => {
    let acc = 0;
    for (const w of windows) {
      const len = Math.max(0.05, w.end - w.start);
      if (pos <= acc + len) {
        return w.start + (pos - acc);
      }
      acc += len;
    }
    return windows[windows.length - 1]!.end;
  };

  let accWeight = 0;
  return tokens.map((word, idx) => {
    const startPos = (accWeight / totalWeight) * totalSpeech;
    accWeight += weights[idx]!;
    const endPos = (accWeight / totalWeight) * totalSpeech;
    const start = round2(mapSpeechPosToTime(startPos));
    const end = round2(Math.max(start + 0.08, mapSpeechPosToTime(endPos)));
    return {
      word,
      start,
      end,
      filler: isFillerWord(word),
    };
  });
}

// ============================================================================
// 1. TEXT-BASED VIDEO EDITING (TRANSCRIPT ENGINE)
// ============================================================================

/**
 * Projects all spoken words from A1 voiceover & V1 video clips onto exact timeline coordinates.
 * Falls back cleanly to existing caption/subtitle overlays if no audio transcript is present yet.
 */
export function buildTimelineTranscript(
  tl: Timeline,
  assets: MediaAsset[]
): TimelineTranscriptSegment[] {
  const segments: TimelineTranscriptSegment[] = [];

  // 1. Voiceover A1 track (track === 1) — skip when track A1 or clip is muted
  const voClips = tl.track_states?.A1?.muted
    ? []
    : tl.audio_clips
        .filter((a) => a.track === 1 && (a.volume ?? 1) > 0.05)
        .sort((a, b) => a.timeline_start - b.timeline_start);

  for (const au of voClips) {
    const asset = assetById(assets, au.asset_id);
    if (!asset) continue;
    const words =
      asset.signals.transcript_words && asset.signals.transcript_words.length > 0
        ? asset.signals.transcript_words
        : asset.signals.transcript
        ? alignScriptToSpeechSegments(
            asset.signals.transcript,
            asset.signals.speech_segments,
            asset.duration_sec
          )
        : [];
    if (words.length === 0) continue;

    const mapped: TimelineTranscriptWord[] = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (w.end <= au.source_in || w.start >= au.source_in + au.duration) continue;
      const tStart = round2(au.timeline_start + Math.max(0, w.start - au.source_in));
      const tEnd = round2(
        au.timeline_start + Math.min(au.duration, Math.max(w.start - au.source_in + 0.08, w.end - au.source_in))
      );
      mapped.push({
        id: `${au.id}-w${i}`,
        word: w.word,
        timeline_start: tStart,
        timeline_end: tEnd,
        source_start: w.start,
        source_end: w.end,
        clip_id: au.id,
        asset_id: asset.id,
        track: "a1",
        filler: w.filler ?? isFillerWord(w.word),
      });
    }
    if (mapped.length > 0) {
      // Group into natural ~10-word sentences for clean reading
      let chunk: TimelineTranscriptWord[] = [];
      let segIdx = 0;
      const flush = () => {
        if (chunk.length === 0) return;
        segments.push({
          id: `${au.id}-seg-${segIdx++}`,
          clip_id: au.id,
          asset_id: asset.id,
          track: "a1",
          label: `Voiceover · ${asset.filename}`,
          timeline_start: chunk[0]!.timeline_start,
          timeline_end: chunk[chunk.length - 1]!.timeline_end,
          text: chunk.map((c) => c.word).join(" "),
          words: chunk,
        });
        chunk = [];
      };
      for (const mw of mapped) {
        if (chunk.length > 0 && mw.timeline_start - chunk[chunk.length - 1]!.timeline_end > 0.75) {
          flush();
        }
        chunk.push(mw);
        if (/[.!?。！？]$/.test(mw.word) || chunk.length >= 14) {
          flush();
        }
      }
      flush();
    }
  }

  // 2. V1 video clips with transcripts — skip when track V1 or clip is muted
  const v1 = tl.track_states?.V1?.muted
    ? []
    : tl.video_clips
        .filter((c) => c.track === 1 && (c.volume ?? 1) > 0.05)
        .sort((a, b) => a.timeline_start - b.timeline_start);

  for (const clip of v1) {
    const asset = assetById(assets, clip.asset_id);
    if (!asset) continue;
    const words =
      asset.signals.transcript_words && asset.signals.transcript_words.length > 0
        ? asset.signals.transcript_words
        : asset.signals.transcript
        ? alignScriptToSpeechSegments(
            asset.signals.transcript,
            asset.signals.speech_segments,
            asset.duration_sec
          )
        : [];
    if (words.length === 0) continue;

    const speed = clip.speed || 1;
    const winStart = clip.source_in;
    const winEnd = clip.source_in + clip.duration * speed;
    const mapped: TimelineTranscriptWord[] = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (w.end <= winStart + 0.02 || w.start >= winEnd - 0.02) continue;
      const clampedStart = Math.max(winStart, w.start);
      const clampedEnd = Math.min(winEnd, Math.max(clampedStart + 0.08, w.end));
      const tStart = round2(clip.timeline_start + (clampedStart - winStart) / speed);
      const tEnd = round2(clip.timeline_start + (clampedEnd - winStart) / speed);
      mapped.push({
        id: `${clip.id}-w${i}`,
        word: w.word,
        timeline_start: tStart,
        timeline_end: tEnd,
        source_start: clampedStart,
        source_end: clampedEnd,
        clip_id: clip.id,
        asset_id: asset.id,
        track: "v1",
        filler: w.filler ?? isFillerWord(w.word),
      });
    }
    if (mapped.length > 0) {
      segments.push({
        id: `${clip.id}-seg`,
        clip_id: clip.id,
        asset_id: asset.id,
        track: "v1",
        label: clip.label || asset.filename,
        timeline_start: mapped[0]!.timeline_start,
        timeline_end: mapped[mapped.length - 1]!.timeline_end,
        text: mapped.map((w) => w.word).join(" "),
        words: mapped,
      });
    }
  }

  segments.sort((a, b) => a.timeline_start - b.timeline_start);
  return segments;
}

/**
 * Descript-style text-based video cut: deletes `[cutStart, cutEnd]` from V1 clips
 * (splitting any clip straddling the cut and advancing `source_in` accurately)
 * and shifts subsequent clips seamlessly.
 */
export function deleteTranscriptRange(
  tl: Timeline,
  assets: MediaAsset[],
  cutStart: number,
  cutEnd: number
): Timeline {
  const start = Math.max(0, cutStart);
  const end = Math.max(start, cutEnd);
  if (end - start < 0.06) return tl;

  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const other = tl.video_clips.filter((c) => c.track !== 1);

  const usedVideoIds = new Set(tl.video_clips.map((c) => c.id));
  const usedAudioIds = new Set(tl.audio_clips.map((a) => a.id));

  const nextV1: VideoClip[] = [];
  let affectedV1Count = 0;
  let affectedBeforeDur = 0;
  let affectedAfterDur = 0;

  for (const clip of v1) {
    const cStart = clip.timeline_start;
    const cEnd = clip.timeline_start + clip.duration;
    // No overlap
    if (cEnd <= start + 0.02 || cStart >= end - 0.02) {
      nextV1.push(clip);
      continue;
    }
    affectedV1Count += 1;
    affectedBeforeDur += clip.duration;

    // Completely inside cut -> remove clip
    if (cStart >= start - 0.02 && cEnd <= end + 0.02) {
      continue;
    }

    const asset = assetById(assets, clip.asset_id);
    const isVideo = asset?.kind === "video";
    const speed = clip.speed || 1;
    const keepLeft = start > cStart + 0.12;
    const keepRight = cEnd > end + 0.12;

    // Left kept piece
    if (keepLeft) {
      const leftDur = round2(start - cStart);
      affectedAfterDur += Math.max(0.5, leftDur);
      nextV1.push({
        ...clip,
        duration: leftDur,
      });
    }
    // Right kept piece
    if (keepRight) {
      const offsetIntoClip = end - cStart;
      const rightDur = round2(cEnd - end);
      const nextSourceIn = isVideo
        ? round2(clip.source_in + offsetIntoClip * speed)
        : clip.source_in;
      affectedAfterDur += Math.max(0.5, rightDur);
      nextV1.push({
        ...clip,
        id: keepLeft ? allocUniqueId(usedVideoIds, `${clip.id}_t`) : clip.id,
        duration: rightDur,
        source_in: nextSourceIn,
        transition_in: "cut",
        transition_sec: 0,
      });
    }
  }

  // Align downstream shift with actual post-repack V1 delta so A1, V2, overlays & markers stay 100% locked
  const effectiveRemoved =
    affectedV1Count > 0
      ? round2(Math.max(0, affectedBeforeDur - affectedAfterDur))
      : round2(end - start);
  const seamStart = round2(Math.max(0, end - effectiveRemoved));

  // Keep V2+ clips in sync with the deleted transcript range
  const nextOther: VideoClip[] = [];
  for (const clip of other) {
    const cStart = clip.timeline_start;
    const cEnd = clip.timeline_start + clip.duration;
    if (cEnd <= start + 0.02) {
      nextOther.push(clip);
      continue;
    }
    if (cStart >= end - 0.02) {
      nextOther.push({
        ...clip,
        timeline_start: round2(Math.max(0, cStart - effectiveRemoved)),
      });
      continue;
    }
    if (cStart >= start - 0.02 && cEnd <= end + 0.02) {
      continue;
    }
    const asset = assetById(assets, clip.asset_id);
    const isVideo = asset?.kind === "video";
    const speed = clip.speed || 1;
    const keepLeft = start > cStart + 0.12;
    const keepRight = cEnd > end + 0.12;
    if (keepLeft && keepRight && isVideo) {
      nextOther.push({ ...clip, duration: round2(start - cStart) });
      nextOther.push({
        ...clip,
        id: allocUniqueId(usedVideoIds, `${clip.id}_t`),
        timeline_start: seamStart,
        duration: round2(cEnd - end),
        source_in: round2(clip.source_in + (end - cStart) * speed),
        transition_in: "cut",
        transition_sec: 0,
      });
    } else if (keepLeft && keepRight) {
      const overlap = Math.min(cEnd, end) - Math.max(cStart, start);
      const trimmedDur = round2(Math.max(0.25, clip.duration - overlap));
      nextOther.push({ ...clip, duration: trimmedDur });
    } else if (keepLeft) {
      nextOther.push({ ...clip, duration: round2(start - cStart) });
    } else if (keepRight) {
      const deltaIn = end - cStart;
      nextOther.push({
        ...clip,
        timeline_start: seamStart,
        duration: round2(cEnd - end),
        source_in: isVideo ? round2(clip.source_in + deltaIn * speed) : clip.source_in,
      });
    }
  }

  // Also ripple/trim any A1 voiceover clips overlapping the deleted range
  const nextAudio = tl.audio_clips.flatMap((au) => {
    if (au.track !== 1) return [au];
    const aStart = au.timeline_start;
    const aEnd = au.timeline_start + au.duration;
    if (aEnd <= start + 0.02) return [au];
    if (aStart >= end - 0.02) {
      return [{ ...au, timeline_start: round2(Math.max(0, aStart - effectiveRemoved)) }];
    }
    const out = [];
    const keepLeft = start > aStart + 0.08;
    const keepRight = aEnd > end + 0.08;
    if (keepLeft) {
      out.push({ ...au, duration: round2(start - aStart) });
    }
    if (keepRight) {
      const cutDelta = end - aStart;
      out.push({
        ...au,
        id: keepLeft ? allocUniqueId(usedAudioIds, `${au.id}_r`) : au.id,
        timeline_start: seamStart,
        duration: round2(aEnd - end),
        source_in: round2(au.source_in + cutDelta),
      });
    }
    return out;
  });

  // Shift/trim overlays accurately across the cut
  const nextOverlays = tl.overlays
    .map((ov) => {
      const oStart = ov.timeline_start;
      const oEnd = oStart + ov.duration;
      if (oEnd <= start + 0.02) return ov;
      if (oStart >= end - 0.02) {
        return { ...ov, timeline_start: round2(Math.max(0, oStart - effectiveRemoved)) };
      }
      if (oStart >= start - 0.02 && oEnd <= end + 0.02) return null;
      const overlap = Math.max(0, Math.min(oEnd, end) - Math.max(oStart, start));
      const remainingDur = ov.duration - overlap;
      if (remainingDur < 0.12) return null;
      const newStart = oStart >= start ? seamStart : oStart;
      return {
        ...ov,
        timeline_start: round2(newStart),
        duration: round2(Math.max(0.25, remainingDur)),
      };
    })
    .filter((o): o is OverlayClip => o !== null);

  const nextMarkers = (tl.markers ?? [])
    .filter((m) => !(m.time > start + 0.02 && m.time < end - 0.02))
    .map((m) =>
      m.time >= end - 0.02
        ? { ...m, time: round2(Math.max(0, m.time - effectiveRemoved)) }
        : m
    );

  return repackV1Timeline(
    {
      ...tl,
      video_clips: [...nextV1, ...nextOther],
      audio_clips: nextAudio,
      overlays: nextOverlays,
      markers: nextMarkers,
    },
    true
  );
}

/**
 * One-click removes all detected filler words ("um", "uh", etc.) from the timeline.
 */
export function removeFillerWordsFromTimeline(
  tl: Timeline,
  assets: MediaAsset[]
): { timeline: Timeline; removedCount: number; removedSec: number } {
  const segments = buildTimelineTranscript(tl, assets);
  const fillerWords = segments
    .flatMap((s) => s.words)
    .filter((w) => w.filler && w.timeline_end - w.timeline_start >= 0.08);

  if (fillerWords.length === 0) {
    return { timeline: tl, removedCount: 0, removedSec: 0 };
  }

  const padded = fillerWords
    .map((w) => ({
      start: Math.max(0, round2(w.timeline_start - 0.02)),
      end: round2(w.timeline_end + 0.02),
    }))
    .sort((a, b) => a.start - b.start);

  // Merge overlapping or adjacent padded intervals so consecutive fillers never double-cut
  const mergedRanges: Array<{ start: number; end: number }> = [];
  for (const r of padded) {
    const prev = mergedRanges[mergedRanges.length - 1];
    if (prev && r.start <= prev.end + 0.04) {
      prev.end = Math.max(prev.end, r.end);
    } else {
      mergedRanges.push({ ...r });
    }
  }

  let current = tl;
  let removedSec = 0;
  // Cut in reverse chronological order so earlier timestamps stay valid
  for (let i = mergedRanges.length - 1; i >= 0; i--) {
    const r = mergedRanges[i]!;
    current = deleteTranscriptRange(current, assets, r.start, r.end);
    removedSec += r.end - r.start;
  }
  return {
    timeline: current,
    removedCount: fillerWords.length,
    removedSec: round2(removedSec),
  };
}

// ============================================================================
// 2. WORD-LEVEL ANIMATED AUTO-CAPTIONS (KARAOKE / POP / CINEMA / BILINGUAL)
// ============================================================================

function buildWordCaptionCanvasCode(
  phraseWords: Array<{ word: string; relStart: number; relEnd: number }>,
  style: CaptionStyle,
  isVertical: boolean,
  yNormOverride?: number
): string {
  const wordsJson = JSON.stringify(phraseWords);
  const yNorm = round2(yNormOverride ?? (isVertical ? 0.76 : 0.87));
  // Thin declarative call into the versioned fx.wordCaption() toolkit primitive —
  // never freezes raw hand-rolled box/stroke Canvas2D boilerplate into project.json!
  return `fx.wordCaption(${wordsJson}, t, dur, { style: ${JSON.stringify(style)}, yNorm: ${yNorm} });`;
}

/**
 * Pick a collision-free vertical band (`yNorm`) for a word caption at `[start, end]`,
 * automatically avoiding active lower-thirds, bottom subtitles, or lower-band graphic overlays.
 */
export function computeSafeCaptionYNorm(
  start: number,
  end: number,
  otherOverlays: OverlayClip[],
  isVertical: boolean
): number {
  const defaultY = isVertical ? 0.76 : 0.87;
  const active = otherOverlays.filter(
    (o) =>
      o.timeline_start < end - 0.05 &&
      o.timeline_start + o.duration > start + 0.05 &&
      !o.id.startsWith("cap_") &&
      !(o.subtext || "").startsWith("caption:")
  );
  if (active.length === 0) return defaultY;

  const occupiesBottom = active.some((o) => {
    if (o.kind === "lower_third" || o.kind === "subtitle") return true;
    const oy = typeof o.y === "number" && Number.isFinite(o.y) ? o.y : 0.5;
    if (oy >= (isVertical ? 0.68 : 0.76)) return true;
    return false;
  });
  if (!occupiesBottom) return defaultY;

  // Check whether the nudged upper-lower band is also occupied (e.g. stacked graphic)
  const nudgedY = isVertical ? 0.62 : 0.72;
  const occupiesMidLower = active.some((o) => {
    const oy = typeof o.y === "number" && Number.isFinite(o.y) ? o.y : 0.5;
    return oy >= nudgedY - 0.08 && oy <= nudgedY + 0.08;
  });
  return occupiesMidLower ? 0.14 : nudgedY;
}

/**
 * Generates crisp, word-timed animated caption overlays from the timeline's transcript.
 * Replaces previous auto-generated `cap_` overlays non-destructively so users can restyle anytime.
 */
export function generateWordCaptions(
  tl: Timeline,
  assets: MediaAsset[],
  style: CaptionStyle = "clean"
): { timeline: Timeline; count: number } {
  const segments = buildTimelineTranscript(tl, assets);
  const allWords = segments.flatMap((s) => s.words).sort((a, b) => a.timeline_start - b.timeline_start);

  if (allWords.length === 0) {
    return { timeline: tl, count: 0 };
  }

  const isVertical = tl.height > tl.width;
  const maxWordsPerCue = isVertical ? 3 : 5;
  const groups: TimelineTranscriptWord[][] = [];
  let buf: TimelineTranscriptWord[] = [];

  for (const w of allWords) {
    const gap = buf.length > 0 ? w.timeline_start - buf[buf.length - 1]!.timeline_end : 0;
    const totalChars = buf.reduce((s, x) => s + x.word.length, 0) + w.word.length;
    if (
      buf.length >= maxWordsPerCue ||
      gap > 0.65 ||
      totalChars > (isVertical ? 22 : 34)
    ) {
      if (buf.length > 0) groups.push(buf);
      buf = [w];
    } else {
      buf.push(w);
    }
    if (/[.!?。！？]$/.test(w.word) && buf.length >= 2) {
      groups.push(buf);
      buf = [];
    }
  }
  if (buf.length > 0) groups.push(buf);

  // Remove any previously auto-generated captions (`cap_` id prefix or `caption:` subtext)
  const keptOverlays = tl.overlays.filter(
    (o) => !o.id.startsWith("cap_") && !(o.subtext || "").startsWith("caption:")
  );

  const captionOverlays: OverlayClip[] = groups.map((grp, idx) => {
    const start = grp[0]!.timeline_start;
    const rawEnd = grp[grp.length - 1]!.timeline_end;
    const hasNext = idx + 1 < groups.length;
    const nextStart = hasNext ? groups[idx + 1]![0]!.timeline_start : rawEnd + 0.5;
    const desiredEnd = Math.max(start + 0.45, rawEnd + 0.14);
    const maxAllowedEnd = hasNext ? Math.max(start + 0.08, nextStart - 0.03) : desiredEnd;
    const end = Math.min(maxAllowedEnd, desiredEnd);
    const rawDur = hasNext
      ? Math.min(Math.max(0.08, nextStart - start - 0.03), Math.max(0.35, end - start))
      : Math.max(0.35, end - start);
    const dur = round2(Math.max(0.08, rawDur));
    const phraseWords = grp.map((w) => {
      const relStart = round2(Math.max(0, w.timeline_start - start));
      const relEnd = round2(Math.max(relStart + 0.08, w.timeline_end - start));
      return { word: w.word, relStart, relEnd };
    });
    const fullText = grp.map((w) => w.word).join(" ");
    const safeYNorm = computeSafeCaptionYNorm(start, start + dur, keptOverlays, isVertical);

    return {
      id: `cap_${String(idx + 1).padStart(2, "0")}`,
      kind: "custom_canvas",
      timeline_start: round2(start),
      duration: dur,
      text: fullText,
      subtext: `caption:${style}`,
      x: 0.5,
      y: safeYNorm,
      font_size: isVertical ? 48 : 38,
      color: "#FFFFFF",
      bg_color: "rgba(10,12,18,0.72)",
      accent_color: style === "pop" ? "#f5b642" : "#6c8cff",
      animation: "pop",
      render_code: buildWordCaptionCanvasCode(phraseWords, style, isVertical, safeYNorm),
    };
  });

  return {
    timeline: {
      ...tl,
      overlays: [...keptOverlays, ...captionOverlays],
    },
    count: captionOverlays.length,
  };
}

// ============================================================================
// 3. SMART AUTO-REFRAME (SUBJECT-AWARE 16:9 <-> 9:16 / 1:1)
// ============================================================================

/**
 * Vision-powered focal point batch detector (finds primary face/subject center `0..1` per asset).
 */
export async function detectFocalPointsBatch(
  config: OpenAiConfig,
  items: Array<{ asset: MediaAsset; thumbBase64: string }>
): Promise<Record<string, FocalPoint>> {
  const results: Record<string, FocalPoint> = {};
  const batchSize = 4;
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    await Promise.all(
      slice.map(async ({ asset, thumbBase64 }) => {
        try {
          const content = await chatCompletionText(
            config,
            [
              {
                role: "system",
                content:
                  'Locate the main visual subject (person/face/hero object) in this frame. Return STRICT JSON ONLY: {"x":0.5,"y":0.4} where x and y are 0.1..0.9 normalized coordinates.',
              },
              {
                role: "user",
                content: [
                  { type: "text", text: `Locate primary subject center for ${asset.filename}.` },
                  {
                    type: "image_url",
                    image_url: { url: `data:image/jpeg;base64,${thumbBase64}` },
                  },
                ],
              },
            ],
            { modelOverride: config.visionModel || config.model, maxTokens: 80 }
          );
          const jsonStr = extractFirstJsonObject(content);
          const parsed = jsonStr ? (JSON.parse(jsonStr) as { x?: number; y?: number }) : {};
          results[asset.id] = {
            x: clamp(Number(parsed.x ?? 0.5), 0.15, 0.85),
            y: clamp(Number(parsed.y ?? 0.42), 0.15, 0.82),
          };
        } catch {
          // Graceful deterministic fallback (upper-third portrait framing)
          results[asset.id] = { x: 0.5, y: 0.42 };
        }
      })
    );
  }
  return results;
}

/**
 * Subject-aware Auto-Reframe: adapts clip pan/crop motion, V2 PiP coordinates, and overlay safe zones
 * cleanly when converting between 16:9, 9:16, and 1:1 aspect ratios.
 */
export interface SubjectTrackPoint {
  t: number;
  x: number;
  y: number;
}

export function smartAutoReframeTimeline(
  tl: Timeline,
  assets: MediaAsset[],
  targetWidth: number,
  targetHeight: number,
  focalOverrides?: Record<string, FocalPoint>,
  focalTracks?: Record<string, SubjectTrackPoint[]>
): Timeline {
  const wasVertical = tl.height > tl.width;
  const isVertical = targetHeight > targetWidth;
  const isSquare = Math.abs(targetWidth - targetHeight) < 40;
  const orientationChanged = wasVertical !== isVertical;

  const dedupKeyframes = (
    pts: Array<{ time_sec: number; value: number; easing: "ease_in_out" }>
  ) => {
    const byTime = new Map<number, { time_sec: number; value: number; easing: "ease_in_out" }>();
    for (const pt of pts) {
      byTime.set(pt.time_sec, pt);
    }
    return Array.from(byTime.values()).sort((a, b) => a.time_sec - b.time_sec);
  };

  const reframedClips: VideoClip[] = tl.video_clips.map((clip) => {
    const asset = assetById(assets, clip.asset_id);
    const focal: FocalPoint =
      focalOverrides?.[clip.asset_id] ??
      asset?.signals.focal_point ?? {
        x: 0.5,
        y: asset?.signals.tags?.some((t) => /person|portrait|face|woman|man|selfie/i.test(t))
          ? 0.38
          : 0.48,
      };

    if (clip.track === 2 && clip.layout === "pip") {
      return {
        ...clip,
        motion: {
          ...clip.motion,
          start_scale: isVertical ? 0.36 : 0.32,
          end_scale: isVertical ? 0.36 : 0.32,
          start_x: isVertical ? 0.5 : 0.78,
          end_x: isVertical ? 0.5 : 0.78,
          start_y: isVertical ? 0.24 : 0.24,
          end_y: isVertical ? 0.24 : 0.24,
        },
      };
    }

    const isUpper = clip.track >= 2;
    const nextStartScale = isUpper
      ? clip.motion.start_scale || 1.0
      : Math.max(1.0, clip.motion.start_scale || 1.0);
    const nextEndScale = isUpper
      ? clip.motion.end_scale || nextStartScale
      : clamp(clip.motion.end_scale || 1.08, 1.04, 1.16);

    // Dynamic multi-point subject tracking when timestamped focal points exist for this asset
    const rawTrack = focalTracks?.[clip.asset_id];
    const clipStartSrc = clip.source_in || 0;
    const clipEndSrc = clipStartSrc + Math.max(0.4, clip.duration) * (clip.speed || 1);
    const inWindowPts = Array.isArray(rawTrack)
      ? rawTrack
          .filter((pt) => pt.t >= clipStartSrc - 0.5 && pt.t <= clipEndSrc + 0.5)
          .sort((a, b) => a.t - b.t)
      : [];

    if (inWindowPts.length >= 2) {
      const kfX = dedupKeyframes(
        inWindowPts.map((pt) => ({
          time_sec: round2(clamp((pt.t - clipStartSrc) / Math.max(0.25, clip.speed || 1), 0, clip.duration)),
          value: round2(clamp(pt.x, 0.16, 0.84)),
          easing: "ease_in_out" as const,
        }))
      );
      const kfY = dedupKeyframes(
        inWindowPts.map((pt) => ({
          time_sec: round2(clamp((pt.t - clipStartSrc) / Math.max(0.25, clip.speed || 1), 0, clip.duration)),
          value: round2(clamp(pt.y, 0.16, 0.84)),
          easing: "ease_in_out" as const,
        }))
      );
      const firstPt = kfX[0]!;
      const lastPt = kfX[kfX.length - 1]!;
      const firstY = kfY[0]!;
      const lastY = kfY[kfY.length - 1]!;
      return {
        ...clip,
        motion: {
          ...clip.motion,
          start_scale: nextStartScale,
          end_scale: nextEndScale,
          start_x: firstPt.value,
          end_x: lastPt.value,
          start_y: firstY.value,
          end_y: lastY.value,
        },
        keyframes: {
          ...(clip.keyframes ?? {}),
          x: kfX,
          y: kfY,
        },
      };
    }

    // Center crop pan smoothly around the subject focal point with gentle cinematic drift
    const driftX = isVertical ? 0.04 : 0.02;
    const driftY = isVertical ? 0.015 : 0.025;
    const sx = round2(clamp(focal.x - driftX * 0.5, 0.18, 0.82));
    const ex = round2(clamp(focal.x + driftX * 0.5, 0.18, 0.82));
    const sy = round2(clamp(focal.y - driftY * 0.5, 0.18, 0.8));
    const ey = round2(clamp(focal.y + driftY * 0.5, 0.18, 0.8));

    // For longer wide-to-vertical clips (>=4s) with camera motion, add a smooth 3-point tracking curve
    const addSmoothMidTrack =
      isVertical &&
      clip.duration >= 4.0 &&
      (asset?.signals.orientation === "landscape" || (asset?.width ?? 0) > (asset?.height ?? 0));

    // Clear stale reframing x/y keyframes while preserving any non-positional keyframes (scale/opacity/blur/rotation)
    const preservedKfs = clip.keyframes
      ? Object.fromEntries(
          Object.entries(clip.keyframes).filter(([k]) => k !== "x" && k !== "y")
        )
      : {};
    const hasPreservedKfs = Object.keys(preservedKfs).length > 0;
    const nextKeyframes = addSmoothMidTrack
      ? {
          ...preservedKfs,
          x: dedupKeyframes([
            { time_sec: 0, value: sx, easing: "ease_in_out" as const },
            { time_sec: round2(clip.duration * 0.5), value: round2(clamp(focal.x, 0.18, 0.82)), easing: "ease_in_out" as const },
            { time_sec: round2(clip.duration), value: ex, easing: "ease_in_out" as const },
          ]),
        }
      : hasPreservedKfs
      ? preservedKfs
      : undefined;

    const updatedClip: VideoClip = {
      ...clip,
      motion: {
        ...clip.motion,
        start_scale: nextStartScale,
        end_scale: nextEndScale,
        start_x: sx,
        end_x: ex,
        start_y: sy,
        end_y: ey,
      },
    };
    if (nextKeyframes) {
      updatedClip.keyframes = nextKeyframes;
    } else {
      delete updatedClip.keyframes;
    }
    return updatedClip;
  });

  // Adapt overlays into vertical/square safe zones (avoid top 13% status bar & bottom 22% social UI)
  const reframedOverlays: OverlayClip[] = tl.overlays.map((ov) => {
    const safeY = isVertical
      ? clamp(ov.y, 0.16, 0.74)
      : isSquare
      ? clamp(ov.y, 0.12, 0.84)
      : clamp(ov.y, 0.08, 0.88);
    const safeX = isVertical ? clamp(ov.x, 0.14, 0.86) : ov.x;
    const nextFont = orientationChanged
      ? isVertical
        ? Math.round(clamp((ov.font_size || 42) * 0.88, 24, 58))
        : Math.round(clamp((ov.font_size || 42) / 0.88, 24, 72))
      : ov.font_size;
    let nextRenderCode = ov.render_code;
    if (typeof nextRenderCode === "string" && /fx\.wordCaption\s*\(/.test(nextRenderCode)) {
      const targetYNorm = isVertical ? 0.76 : isSquare ? 0.82 : 0.87;
      if (/yNorm\s*:\s*[-+]?\d*\.?\d+/.test(nextRenderCode)) {
        nextRenderCode = nextRenderCode.replace(
          /yNorm\s*:\s*[-+]?\d*\.?\d+/g,
          `yNorm: ${targetYNorm}`
        );
      }
    }
    return {
      ...ov,
      x: round2(safeX),
      y: round2(safeY),
      font_size: nextFont,
      ...(nextRenderCode !== ov.render_code ? { render_code: nextRenderCode } : {}),
    };
  });

  return {
    ...tl,
    width: targetWidth,
    height: targetHeight,
    letterbox: isVertical ? false : tl.letterbox,
    video_clips: reframedClips,
    overlays: reframedOverlays,
  };
}

// ============================================================================
// 4. AUTO COLOR MATCH ACROSS CLIPS (HISTOGRAM / SIGNAL NORMALIZATION)
// ============================================================================

/**
 * Matches exposure (brightness), contrast, and saturation across all V1/V2 clips
 * to a hero reference clip (or the median high-quality clip) using measured per-asset photometry.
 */
/**
 * Extract normalized white-balance warmth (-1 cool .. +1 warm) and tint (-1 green .. +1 magenta)
 * from measured signals, falling back seamlessly to `dominant_hex` for legacy projects.
 */
export function extractAssetWhiteBalance(asset: MediaAsset): { warmth: number; tint: number } {
  const sig = asset.signals;
  if (
    typeof sig.color_warmth === "number" &&
    Number.isFinite(sig.color_warmth) &&
    typeof sig.color_tint === "number" &&
    Number.isFinite(sig.color_tint)
  ) {
    return {
      warmth: clamp(sig.color_warmth, -1, 1),
      tint: clamp(sig.color_tint, -1, 1),
    };
  }
  const hex = String(sig.dominant_hex || "").trim();
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return { warmth: 0, tint: 0 };
  const r = parseInt(m[1]!, 16) / 255;
  const g = parseInt(m[2]!, 16) / 255;
  const b = parseInt(m[3]!, 16) / 255;
  const lum = Math.max(0.18, (r + g + b) / 3);
  return {
    warmth: clamp((r - b) / lum, -1, 1),
    tint: clamp(((r + b) * 0.5 - g) / lum, -1, 1),
  };
}

export function autoColorMatchTimeline(
  tl: Timeline,
  assets: MediaAsset[],
  referenceClipId?: string | null
): { timeline: Timeline; referenceLabel: string; matchedCount: number } {
  const visualClips = tl.video_clips.filter((c) => {
    const a = assetById(assets, c.asset_id);
    return a && (a.kind === "photo" || a.kind === "video");
  });
  if (visualClips.length < 2) {
    return { timeline: tl, referenceLabel: "", matchedCount: 0 };
  }

  let refClip = referenceClipId
    ? visualClips.find((c) => c.id === referenceClipId)
    : undefined;

  if (!refClip) {
    // Pick the highest-quality clip with well-balanced exposure (brightness closest to 0.48)
    refClip = [...visualClips].sort((a, b) => {
      const aa = assetById(assets, a.asset_id)!;
      const bb = assetById(assets, b.asset_id)!;
      const scoreA = aa.signals.quality_score - Math.abs(aa.signals.brightness - 0.48) * 60;
      const scoreB = bb.signals.quality_score - Math.abs(bb.signals.brightness - 0.48) * 60;
      return scoreB - scoreA;
    })[0]!;
  }

  const finiteOr = (v: number | undefined | null, fallback: number): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;

  const refAsset = assetById(assets, refClip.asset_id)!;
  const targetB = clamp(finiteOr(refAsset.signals.brightness, 0.48), 0.25, 0.72);
  const targetC = clamp(finiteOr(refAsset.signals.contrast, 0.45), 0.22, 0.75);
  const targetS = clamp(finiteOr(refAsset.signals.saturation, 0.42), 0.18, 0.75);
  const targetWB = extractAssetWhiteBalance(refAsset);

  let matchedCount = 0;
  const nextClips = tl.video_clips.map((clip) => {
    if (clip.id === refClip!.id) {
      // Leave reference clip's intentional grade/LUT intact
      return clip;
    }
    const asset = assetById(assets, clip.asset_id);
    if (!asset || (asset.kind !== "photo" && asset.kind !== "video")) return clip;

    // Gentle damped correction so night/monochrome scenes stay atmospheric while matching cohesion
    const srcB = finiteOr(asset.signals.brightness, 0.48);
    const srcC = finiteOr(asset.signals.contrast, 0.45);
    const srcS = finiteOr(asset.signals.saturation, 0.42);
    const srcWB = extractAssetWhiteBalance(asset);
    const bDelta = clamp((targetB - srcB) * 0.55, -0.16, 0.16);
    const cRatio = clamp(
      1 + ((targetC - srcC) / Math.max(0.25, targetC)) * 0.35,
      0.86,
      1.22
    );
    const sRatio = clamp(
      1 + ((targetS - srcS) / Math.max(0.22, targetS)) * 0.4,
      0.82,
      1.24
    );
    // White-balance alignment: gently bridge warm tungsten vs cool daylight shifts without destroying mood
    const tempDelta = clamp((targetWB.warmth - srcWB.warmth) * 0.45, -0.35, 0.35);
    const tintDelta = clamp((targetWB.tint - srcWB.tint) * 0.38, -0.25, 0.25);

    const nextColor = {
      ...clip.color,
      brightness: round2(bDelta),
      contrast: round2(cRatio),
      saturation: round2(sRatio),
      temperature: Math.abs(tempDelta) > 0.03 ? round2(tempDelta) : (clip.color?.temperature ?? 0),
      tint: Math.abs(tintDelta) > 0.03 ? round2(tintDelta) : (clip.color?.tint ?? 0),
    };
    if (
      Math.abs(nextColor.brightness - (clip.color?.brightness ?? 0)) > 0.015 ||
      Math.abs(nextColor.contrast - (clip.color?.contrast ?? 1)) > 0.02 ||
      Math.abs(nextColor.saturation - (clip.color?.saturation ?? 1)) > 0.02 ||
      Math.abs((nextColor.temperature ?? 0) - (clip.color?.temperature ?? 0)) > 0.03 ||
      Math.abs((nextColor.tint ?? 0) - (clip.color?.tint ?? 0)) > 0.03
    ) {
      matchedCount += 1;
    }
    return { ...clip, color: nextColor };
  });

  return {
    timeline: { ...tl, video_clips: nextClips },
    referenceLabel: refClip.label || refAsset.filename,
    matchedCount,
  };
}

// ============================================================================
// 5. SEMANTIC B-ROLL AUTO-MATCHER (NARRATION -> V2 CUTAWAYS)
// ============================================================================

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "over", "then",
  "when", "just", "very", "have", "been", "were", "they", "them", "your", "our",
  "about", "around", "here", "there", "some", "more", "most", "like", "what",
]);

function extractKeywords(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff\s]/g, " ");
  const tokens = new Set<string>();
  for (const chunk of cleaned.split(/\s+/)) {
    if (!chunk) continue;
    const latinMatches = chunk.match(/[a-z0-9]{2,}/g) ?? [];
    for (const w of latinMatches) {
      if (!STOPWORDS.has(w)) tokens.add(w);
    }
    const cjkRuns = chunk.match(/[\u4e00-\u9fff]+/g) ?? [];
    for (const run of cjkRuns) {
      if (run.length >= 2) {
        if (run.length <= 4) tokens.add(run);
        for (let i = 0; i < run.length - 1; i++) {
          tokens.add(run.slice(i, i + 2));
        }
      }
    }
  }
  return Array.from(tokens);
}

/**
 * Semantically matches spoken transcript segments (or Story Plan beats / V1 narration)
 * against Media Bin visual assets and places timed, non-overlapping V2 cutaways.
 */
export function autoMatchBRollCutaways(
  tl: Timeline,
  assets: MediaAsset[],
  options?: { layout?: "full" | "pip"; maxCutaways?: number }
): { timeline: Timeline; addedCount: number; matches: Array<{ time: number; assetName: string; cue: string }> } {
  const layout = options?.layout ?? "full";
  const maxCutaways = options?.maxCutaways ?? 6;
  const totalDur = timelineDuration(tl);
  if (totalDur < 2) return { timeline: tl, addedCount: 0, matches: [] };

  // Build candidate B-roll pool (kept visual assets; prioritize ones not already overused on V1)
  const v1UseCounts = new Map<string, number>();
  for (const c of tl.video_clips.filter((x) => x.track === 1)) {
    v1UseCounts.set(c.asset_id, (v1UseCounts.get(c.asset_id) ?? 0) + 1);
  }
  const pool = assets.filter(
    (a) => (a.kind === "photo" || a.kind === "video") && !a.signals.culled
  );
  if (pool.length === 0) return { timeline: tl, addedCount: 0, matches: [] };

  // Source cue windows: transcript segments first, fallback to overlays / evenly spaced V1 beats
  const transcriptSegs = buildTimelineTranscript(tl, assets);
  let cueWindows: Array<{ start: number; end: number; text: string }> = transcriptSegs.map((s) => ({
    start: s.timeline_start,
    end: s.timeline_end,
    text: s.text,
  }));

  if (cueWindows.length === 0) {
    // Use overlay text cues or V1 clip labels spaced across timeline
    const textOverlays = tl.overlays
      .filter((o) => o.text.trim().length > 2)
      .sort((a, b) => a.timeline_start - b.timeline_start);
    if (textOverlays.length > 0) {
      cueWindows = textOverlays.map((o) => ({
        start: o.timeline_start,
        end: Math.min(totalDur, o.timeline_start + Math.max(2.2, o.duration)),
        text: `${o.text} ${o.subtext || ""}`,
      }));
    } else {
      const v1 = tl.video_clips
        .filter((c) => c.track === 1)
        .sort((a, b) => a.timeline_start - b.timeline_start);
      cueWindows = v1
        .filter((_, idx) => idx % 2 === 1)
        .map((c) => ({
          start: c.timeline_start + 0.3,
          end: Math.min(totalDur, c.timeline_start + Math.min(3.2, c.duration)),
          text: c.label || assetById(assets, c.asset_id)?.signals.visual_caption || "",
        }));
    }
  }

  const existingV2 = tl.video_clips.filter((c) => c.track === 2);
  const usedClipIds = new Set(tl.video_clips.map((c) => c.id));
  const usedBRoll = new Set<string>(existingV2.map((c) => c.asset_id));
  const addedClips: VideoClip[] = [];
  const matches: Array<{ time: number; assetName: string; cue: string }> = [];
  let lastPlacedEnd = -2;

  for (const cue of cueWindows) {
    if (addedClips.length >= maxCutaways) break;
    const start = round2(Math.max(0.8, cue.start));
    if (start < lastPlacedEnd + 1.4) continue;
    const dur = round2(clamp(cue.end - cue.start, 2.0, 3.6));
    if (start + dur > totalDur - 0.3) continue;

    // Avoid colliding with existing V2 clips
    if (existingV2.some((v) => start < v.timeline_start + v.duration + 0.5 && start + dur > v.timeline_start - 0.5)) {
      continue;
    }

    // Active V1 asset at this timestamp (avoid showing identical shot as cutaway)
    const activeV1 = tl.video_clips.find(
      (c) => c.track === 1 && start >= c.timeline_start && start < c.timeline_start + c.duration
    );

    const cueTokens = extractKeywords(cue.text);
    let bestAsset: MediaAsset | null = null;
    let bestScore = -Infinity;

    for (const a of pool) {
      if (usedBRoll.has(a.id)) continue;
      if (a.kind === "video" && (!Number.isFinite(a.duration_sec) || a.duration_sec < 0.5)) continue;
      if (activeV1 && activeV1.asset_id === a.id && pool.length > 1) continue;

      const hay = `${a.filename} ${a.signals.visual_caption ?? ""} ${a.signals.tags.join(" ")}`.toLowerCase();
      let overlap = 0;
      for (const tok of cueTokens) {
        if (hay.includes(tok)) overlap += 3;
        else if (tok.length >= 4 && hay.includes(tok.slice(0, 4))) overlap += 1.2;
      }
      const unusedBonus = (v1UseCounts.get(a.id) ?? 0) === 0 ? 2.5 : 0;
      const qualityBonus = (a.signals.quality_score || 50) / 40;
      const score = overlap + unusedBonus + qualityBonus;
      if (score > bestScore) {
        bestScore = score;
        bestAsset = a;
      }
    }

    if (!bestAsset) continue;
    usedBRoll.add(bestAsset.id);
    const clipId = allocUniqueId(usedClipIds, "v2_broll_");
    const placedDur =
      bestAsset.kind === "video"
        ? round2(Math.min(dur, bestAsset.duration_sec))
        : dur;
    addedClips.push({
      id: clipId,
      asset_id: bestAsset.id,
      track: 2,
      timeline_start: start,
      duration: placedDur,
      source_in: 0,
      motion:
        layout === "pip"
          ? { start_scale: 0.34, end_scale: 0.34, start_x: 0.78, start_y: 0.24, end_x: 0.78, end_y: 0.24, easing: "ease_in_out" }
          : { start_scale: 1.0, end_scale: 1.08, start_x: 0.5, start_y: 0.48, end_x: 0.5, end_y: 0.48, easing: "ease_in_out" },
      transition_in: "crossfade",
      transition_sec: 0.3,
      color: { brightness: 0, contrast: 1, saturation: 1 },
      speed: 1,
      volume: 0,
      label: `B-Roll: ${bestAsset.filename}`,
      alternatives: [],
      layout,
    });
    matches.push({
      time: start,
      assetName: bestAsset.filename,
      cue: cue.text.slice(0, 48),
    });
    lastPlacedEnd = start + placedDur;
  }

  return {
    timeline: {
      ...tl,
      video_clips: [...tl.video_clips, ...addedClips],
    },
    addedCount: addedClips.length,
    matches,
  };
}

// ============================================================================
// 6. LONG-TO-SHORT HIGHLIGHT FINDER (VIRAL / BEST-MOMENTS EXTRACTOR)
// ============================================================================

const HOOK_WORDS = /\b(secret|best|why|how|never|always|first|finally|amazing|mistake|trick|watch|look|crazy|actually|turn|night|golden)\b/i;

/**
 * Scans a timeline (or long video) and returns the top 2-3 high-impact highlight windows
 * ranked by speech hook density, audio energy peaks, and visual quality & variety.
 */
export function findHighlightMoments(
  tl: Timeline,
  assets: MediaAsset[],
  targetCount = 3,
  targetDurationSec = 15
): HighlightCandidate[] {
  const total = timelineDuration(tl);
  if (total < 3) return [];

  const winDur = Math.min(targetDurationSec, Math.max(6, round2(total * 0.45)));
  const step = Math.max(2, Math.round(winDur * 0.25));
  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const transcriptSegs = buildTimelineTranscript(tl, assets);
  const primaryAudio = tl.audio_clips.find((a) => a.track === 2) ?? tl.audio_clips[0];
  const audioAsset = primaryAudio ? assetById(assets, primaryAudio.asset_id) : undefined;
  const energyCurve = audioAsset?.signals.energy_curve ?? [];

  const rawWindows: HighlightCandidate[] = [];

  for (let start = 0; start <= Math.max(0, total - winDur + 0.5); start += step) {
    // Snap window start to nearest V1 cut boundary if close
    const nearestCut = v1.find((c) => Math.abs(c.timeline_start - start) <= 1.2);
    const snappedStart = round2(nearestCut ? nearestCut.timeline_start : start);
    const snappedEnd = round2(Math.min(total, snappedStart + winDur));
    if (snappedEnd - snappedStart < 4) continue;

    // 1. Visual quality & scene diversity score
    const overlappingClips = v1.filter(
      (c) => c.timeline_start < snappedEnd && c.timeline_start + c.duration > snappedStart
    );
    const scenes = new Set<number>();
    let qualSum = 0;
    for (const c of overlappingClips) {
      const a = assetById(assets, c.asset_id);
      if (a) {
        scenes.add(a.signals.scene_group);
        qualSum += a.signals.quality_score || 60;
      }
    }
    const avgQual = overlappingClips.length > 0 ? qualSum / overlappingClips.length : 60;
    const diversityBonus = Math.min(18, scenes.size * 5);

    // 2. Audio energy peak score (projected cleanly into primaryAudio source coordinates)
    let energyScore = 10;
    if (energyCurve.length > 4 && audioAsset && audioAsset.duration_sec > 0 && primaryAudio) {
      const ovStart = Math.max(snappedStart, primaryAudio.timeline_start);
      const ovEnd = Math.min(snappedEnd, primaryAudio.timeline_start + primaryAudio.duration);
      if (ovEnd > ovStart) {
        const srcStart = Math.max(0, primaryAudio.source_in + (ovStart - primaryAudio.timeline_start));
        const srcEnd = Math.min(
          audioAsset.duration_sec,
          primaryAudio.source_in + (ovEnd - primaryAudio.timeline_start)
        );
        const idx0 = Math.floor((srcStart / audioAsset.duration_sec) * energyCurve.length);
        const idx1 = Math.min(
          energyCurve.length,
          Math.ceil((srcEnd / audioAsset.duration_sec) * energyCurve.length)
        );
        let maxE = 0;
        let sumE = 0;
        let n = 0;
        for (let i = Math.max(0, idx0); i < idx1; i++) {
          const e = energyCurve[i] ?? 0;
          if (e > maxE) maxE = e;
          sumE += e;
          n++;
        }
        const avgE = n > 0 ? sumE / n : 0.4;
        energyScore = clamp(Math.round((maxE * 0.6 + avgE * 0.4) * 28), 4, 26);
      }
    }

    // 3. Speech / hook strength score
    const segsInWin = transcriptSegs.filter(
      (s) => s.timeline_start >= snappedStart - 0.3 && s.timeline_start < snappedEnd
    );
    const combinedText = segsInWin.map((s) => s.text).join(" ").trim();
    const hookBonus = HOOK_WORDS.test(combinedText) ? 14 : combinedText.length > 15 ? 8 : 0;

    // 4. Overlay / graphic richness bonus
    const ovCount = tl.overlays.filter(
      (o) => o.timeline_start >= snappedStart && o.timeline_start < snappedEnd
    ).length;
    const ovBonus = Math.min(10, ovCount * 3);

    const score = clamp(Math.round(avgQual * 0.45 + diversityBonus + energyScore + hookBonus + ovBonus), 52, 99);
    const firstClip = overlappingClips[0];
    const lastClip = overlappingClips[overlappingClips.length - 1];
    const title = combinedText
      ? combinedText.split(/\s+/).slice(0, 6).join(" ")
      : firstClip?.label && lastClip?.label && firstClip.id !== lastClip.id
      ? `${firstClip.label} → ${lastClip.label}`
      : `Highlight ${snappedStart.toFixed(0)}s–${snappedEnd.toFixed(0)}s`;

    const reasons: string[] = [];
    if (energyScore >= 18) reasons.push("music energy peak");
    if (scenes.size >= 3) reasons.push(`${scenes.size} distinct scenes`);
    if (hookBonus >= 14) reasons.push("strong spoken hook");
    if (avgQual >= 78) reasons.push("top visual sharpness");
    if (reasons.length === 0) reasons.push("balanced pacing & framing");

    rawWindows.push({
      id: `hl-${Math.round(snappedStart * 10)}`,
      title: title.slice(0, 52),
      reason: reasons.join(" · "),
      score,
      start_sec: snappedStart,
      end_sec: snappedEnd,
      duration_sec: round2(snappedEnd - snappedStart),
      hook_text: combinedText ? combinedText.slice(0, 90) : undefined,
    });
  }

  // Non-maximum suppression: pick top non-overlapping candidates
  rawWindows.sort((a, b) => b.score - a.score);
  const picked: HighlightCandidate[] = [];
  for (const cand of rawWindows) {
    if (picked.length >= targetCount) break;
    const overlaps = picked.some(
      (p) => Math.min(p.end_sec, cand.end_sec) - Math.max(p.start_sec, cand.start_sec) > cand.duration_sec * 0.35
    );
    if (!overlaps) picked.push(cand);
  }
  return picked.sort((a, b) => a.start_sec - b.start_sec);
}

/**
 * Forks a ready-to-post highlight branch trimmed cleanly to `[candidate.start_sec, candidate.end_sec]`
 * and optionally Auto-Reframed to 9:16 vertical!
 */
export function forkHighlightBranch(
  project: Project,
  candidate: HighlightCandidate,
  vertical9x16 = true,
  focalOverrides?: Record<string, FocalPoint>,
  sourceTimeline?: Timeline
): Project {
  const baseBranchName = `highlight-${Math.round(candidate.start_sec)}s${vertical9x16 ? "-9x16" : ""}`;
  let branchName = baseBranchName;
  let n = 2;
  while (project.branches[branchName]) {
    branchName = `${baseBranchName}-${n++}`;
  }

  const branched = createTimelineBranch(
    project,
    branchName,
    vertical9x16 ? { width: 1080, height: 1920 } : undefined,
    sourceTimeline
  );
  const tl = branched.branches[branchName]!;
  const { start_sec: s, end_sec: e } = candidate;

  const trimmedV1: VideoClip[] = [];
  for (const c of tl.video_clips.filter((x) => x.track === 1).sort((a, b) => a.timeline_start - b.timeline_start)) {
    const cEnd = c.timeline_start + c.duration;
    if (cEnd <= s + 0.05 || c.timeline_start >= e - 0.05) continue;
    const overlapStart = Math.max(s, c.timeline_start);
    const overlapEnd = Math.min(e, cEnd);
    const dur = round2(overlapEnd - overlapStart);
    if (dur < 0.4) continue;
    const asset = assetById(project.assets, c.asset_id);
    const deltaIn = overlapStart - c.timeline_start;
    trimmedV1.push({
      ...c,
      timeline_start: round2(overlapStart - s),
      duration: dur,
      source_in: asset?.kind === "video" ? round2(c.source_in + deltaIn * (c.speed || 1)) : c.source_in,
    });
  }

  const trimmedV2: VideoClip[] = [];
  for (const c of tl.video_clips.filter((x) => x.track !== 1)) {
    const cEnd = c.timeline_start + c.duration;
    if (cEnd <= s + 0.05 || c.timeline_start >= e - 0.05) continue;
    const ovStart = Math.max(s, c.timeline_start);
    const ovEnd = Math.min(e, cEnd);
    const dur = round2(ovEnd - ovStart);
    if (dur < 0.1) continue;
    const asset = assetById(project.assets, c.asset_id);
    const deltaIn = ovStart - c.timeline_start;
    trimmedV2.push({
      ...c,
      timeline_start: round2(ovStart - s),
      duration: dur,
      source_in:
        asset?.kind === "video"
          ? round2(c.source_in + deltaIn * (c.speed || 1))
          : c.source_in,
    });
  }

  const trimmedOverlays: OverlayClip[] = [];
  for (const o of tl.overlays) {
    const oEnd = o.timeline_start + o.duration;
    if (oEnd <= s + 0.05 || o.timeline_start >= e - 0.05) continue;
    const ovStart = Math.max(s, o.timeline_start);
    const ovEnd = Math.min(e, oEnd);
    const dur = round2(ovEnd - ovStart);
    if (dur < 0.1) continue;
    trimmedOverlays.push({
      ...o,
      timeline_start: round2(ovStart - s),
      duration: dur,
    });
  }

  const trimmedAudio = tl.audio_clips
    .map((a) => {
      const aStart = a.timeline_start;
      const aEnd = a.timeline_start + a.duration;
      if (aEnd <= s + 0.05 || aStart >= e - 0.05) return null;
      const ovStart = Math.max(s, aStart);
      const ovEnd = Math.min(e, aEnd);
      let dur = round2(ovEnd - ovStart);
      if (dur < 0.1) return null;
      const audioAsset = assetById(project.assets, a.asset_id);
      let srcIn = round2(a.source_in + (ovStart - aStart));
      if (audioAsset && audioAsset.duration_sec > 0) {
        if (srcIn >= audioAsset.duration_sec - 0.05) return null;
        srcIn = Math.max(0, Math.min(srcIn, audioAsset.duration_sec));
        dur = round2(Math.min(dur, Math.max(0.1, audioAsset.duration_sec - srcIn)));
      }
      return {
        ...a,
        timeline_start: round2(ovStart - s),
        source_in: srcIn,
        duration: dur,
        fade_in: Math.min(0.6, a.fade_in),
        fade_out: Math.min(1.2, a.fade_out),
      };
    })
    .filter((a): a is NonNullable<typeof a> => a !== null);

  let sliced = repackV1Timeline(
    {
      ...tl,
      video_clips: [...trimmedV1, ...trimmedV2],
      overlays: trimmedOverlays,
      audio_clips: trimmedAudio,
    },
    true
  );

  if (vertical9x16) {
    sliced = smartAutoReframeTimeline(sliced, project.assets, 1080, 1920, focalOverrides);
  }

  return {
    ...branched,
    branches: {
      ...branched.branches,
      [branchName]: sliced,
    },
    active_branch: branchName,
  };
}

// ============================================================================
// 7. MUSIC-DROP DETECTION & PRO J/L-CUT PACING UPGRADE
// ============================================================================

/**
 * Detects real musical energy drops / chorus hits from the soundtrack's energy curve + beat grid.
 */
export function detectMusicDrops(audioAsset: MediaAsset | undefined): number[] {
  if (!audioAsset || audioAsset.kind !== "audio") return [];
  const curve = audioAsset.signals.energy_curve ?? [];
  const beats = audioAsset.signals.beats ?? [];
  const dur = audioAsset.duration_sec;
  if (curve.length < 10 || dur <= 0) return [];

  const drops: number[] = [];
  const secPerBin = dur / curve.length;

  for (let i = 4; i < curve.length - 1; i++) {
    const prevAvg = (curve[i - 4]! + curve[i - 3]! + curve[i - 2]! + curve[i - 1]!) / 4;
    const cur = curve[i]!;
    if (cur > 0.42 && cur >= prevAvg * 1.32) {
      let t = i * secPerBin;
      // Snap drop cleanly to nearest detected musical beat within ±0.35s
      if (beats.length > 0) {
        let best = t;
        let bestD = 0.35;
        for (const b of beats) {
          const d = Math.abs(b - t);
          if (d < bestD) {
            bestD = d;
            best = b;
          }
        }
        t = best;
      }
      if (drops.length === 0 || t - drops[drops.length - 1]! >= 3.5) {
        drops.push(round2(t));
      }
    }
  }
  return drops;
}

/**
 * Upgrades pacing with:
 * 1) Snapping major scene transitions onto musical energy drops / chorus hits (+ marking drops),
 * 2) Adding natural 0.35s J-cut audio leads (`j_cut_sec`) on dialogue/speech video cuts.
 */
export function polishPacingWithDropsAndJLCuts(
  tl: Timeline,
  assets: MediaAsset[]
): { timeline: Timeline; dropsAligned: number; jCutsApplied: number } {
  const primaryAudio = tl.audio_clips.find((a) => a.track === 2) ?? tl.audio_clips[0];
  const audioAsset = primaryAudio ? assetById(assets, primaryAudio.asset_id) : undefined;
  const rawDrops = detectMusicDrops(audioAsset);
  const drops = primaryAudio
    ? rawDrops
        .map((d) => round2(primaryAudio.timeline_start + (d - primaryAudio.source_in)))
        .filter(
          (t) =>
            t >= primaryAudio.timeline_start - 0.05 &&
            t <= primaryAudio.timeline_start + primaryAudio.duration + 0.05
        )
    : [];

  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const other = tl.video_clips.filter((c) => c.track !== 1);

  let dropsAligned = 0;
  let jCutsApplied = 0;
  let cursor = 0;

  const polishedV1: VideoClip[] = v1.map((clip, idx) => {
    const start = round2(cursor);
    let dur = Math.max(0.6, clip.duration);
    let jCut = clip.j_cut_sec ?? 0;
    const asset = assetById(assets, clip.asset_id);
    const speed = Math.max(0.25, clip.speed || 1);
    const maxDur =
      asset?.kind === "video" && asset.duration_sec > 0.5 && !clip.freeze_frame
        ? Math.max(0.6, (asset.duration_sec - clip.source_in) / speed)
        : Infinity;

    // 1. Align cut boundary to musical energy drop if within ±0.65s (capped to asset EOF)
    if (idx + 1 < v1.length && drops.length > 0) {
      const desiredEnd = start + dur;
      let nearestDrop: number | null = null;
      let bestDist = 0.65;
      for (const drop of drops) {
        const d = Math.abs(drop - desiredEnd);
        if (d < bestDist) {
          bestDist = d;
          nearestDrop = drop;
        }
      }
      if (nearestDrop !== null) {
        const candDur = nearestDrop - start;
        if (candDur >= 1.1 && candDur <= maxDur + 0.01) {
          dur = round2(Math.min(candDur, maxDur));
          dropsAligned += 1;
        }
      }
    }

    // 2. Add subtle J-cut audio lead on dialogue video clips ONLY when sufficient head handle exists
    if (
      idx > 0 &&
      asset?.kind === "video" &&
      asset.has_audio &&
      clip.volume > 0.1 &&
      clip.source_in >= 0.15 * speed &&
      (asset.signals.speech_segments.length > 0 || Boolean(asset.signals.transcript))
    ) {
      jCut = round2(Math.min(0.35, clip.source_in / speed));
      jCutsApplied += 1;
    }

    cursor = start + dur;
    return {
      ...clip,
      timeline_start: start,
      duration: dur,
      ...(jCut > 0 ? { j_cut_sec: jCut } : {}),
    };
  });

  // Update drop markers cleanly
  const keptMarkers = (tl.markers ?? []).filter((m) => m.kind !== "drop");
  const dropMarkers: TimelineMarker[] = drops
    .filter((d) => d <= cursor)
    .slice(0, 8)
    .map((d, i) => ({
      id: `drop-${i + 1}`,
      time: d,
      label: `Drop ${i + 1}`,
      kind: "drop",
    }));

  return {
    timeline: repackV1Timeline(
      {
        ...tl,
        video_clips: [...polishedV1, ...other],
        markers: [...keptMarkers, ...dropMarkers],
      },
      true
    ),
    dropsAligned,
    jCutsApplied,
  };
}

/**
 * Format a compact, documentary-grade citation string for any externally sourced asset.
 */
export function formatAssetAttribution(asset: MediaAsset, lang: "zh" | "en" = "en"): string | null {
  const attr = asset.attribution;
  if (!attr || !attr.source) return null;
  const parts: string[] = [];
  if (attr.creator && attr.creator.trim()) parts.push(attr.creator.trim().slice(0, 36));
  parts.push(attr.source.trim());
  if (attr.license && attr.license.trim()) parts.push(attr.license.trim());
  const prefix =
    asset.kind === "audio"
      ? lang === "zh"
        ? "音乐来源："
        : "Music: "
      : lang === "zh"
      ? "素材来源："
      : "Source: ";
  return `${prefix}${parts.join(" · ")}`;
}

/**
 * Generate subtle, non-intrusive on-screen documentary corner credit overlays (`fx.sourceCredit`)
 * for every externally sourced visual clip on the timeline + a closing BGM credit if sourced.
 */
export function generateSourceCreditOverlays(
  tl: Timeline,
  assets: MediaAsset[],
  lang: "zh" | "en" = "en"
): { timeline: Timeline; addedCount: number } {
  const keptOverlays = tl.overlays.filter((o) => !o.id.startsWith("credit_"));
  const credits: OverlayClip[] = [];

  for (const clip of tl.video_clips) {
    const asset = assetById(assets, clip.asset_id);
    if (!asset?.attribution) continue;
    const label = formatAssetAttribution(asset, lang);
    if (!label) continue;
    const escaped = JSON.stringify(label);
    credits.push({
      id: `credit_${clip.id}`,
      kind: "custom_canvas",
      timeline_start: round2(clip.timeline_start + 0.15),
      duration: round2(Math.max(0.8, clip.duration - 0.3)),
      text: label.slice(0, 48),
      subtext: "source_credit",
      x: 0.96,
      y: 0.05,
      font_size: 16,
      color: "#e2e8f4",
      bg_color: "transparent",
      animation: "fade",
      render_code: `var env=Math.min(1,t/0.35)*Math.min(1,(dur-t)/0.35);fx.sourceCredit(${escaped},{position:'top-right',alpha:0.74*env});`,
    });
  }

  // Add subtle closing music credit in the final 3.2s if an external soundtrack is used
  const total = timelineDuration(tl);
  for (const ac of tl.audio_clips) {
    const asset = assetById(assets, ac.asset_id);
    if (!asset?.attribution) continue;
    const label = formatAssetAttribution(asset, lang);
    if (!label) continue;
    const dur = Math.min(3.4, Math.max(1.5, total * 0.35));
    const start = Math.max(0, round2(total - dur - 0.15));
    const escaped = JSON.stringify(label);
    credits.push({
      id: `credit_${ac.id}`,
      kind: "custom_canvas",
      timeline_start: start,
      duration: round2(dur),
      text: label.slice(0, 48),
      subtext: "source_credit",
      x: 0.04,
      y: 0.96,
      font_size: 16,
      color: "#e2e8f4",
      bg_color: "transparent",
      animation: "fade",
      render_code: `var env=Math.min(1,t/0.4)*Math.min(1,(dur-t)/0.4);fx.sourceCredit(${escaped},{position:'bottom-left',alpha:0.72*env});`,
    });
    break;
  }

  return {
    timeline: {
      ...tl,
      overlays: [...keptOverlays, ...credits],
    },
    addedCount: credits.length,
  };
}

/**
 * Build a copy-ready attribution & credits block (for YouTube / Bilibili descriptions or Export dialog).
 */
export function buildCreditsTextBlock(tl: Timeline, assets: MediaAsset[]): string {
  const usedIds = new Set<string>([
    ...tl.video_clips.map((c) => c.asset_id),
    ...tl.audio_clips.map((a) => a.asset_id),
  ]);
  const lines: string[] = [];
  for (const a of assets) {
    if (!a.attribution) continue;
    if (usedIds.size > 0 && !usedIds.has(a.id)) continue;
    const attr = a.attribution;
    const role = a.kind === "audio" ? "Music" : a.kind === "photo" ? "Photo" : "Footage";
    const title = attr.title || a.filename;
    const by = attr.creator ? ` by ${attr.creator}` : "";
    const lic = attr.license ? ` (${attr.license})` : "";
    const url = attr.url ? ` — ${attr.url}` : "";
    lines.push(`• ${role}: "${title}"${by} via ${attr.source}${lic}${url}`);
  }
  return lines.join("\n");
}

export interface MeasuredVoiceoverCue {
  text: string;
  start_sec: number;
  end_sec: number;
  duration_sec?: number;
}

function isSubtitleLikeOverlay(ov: OverlayClip): boolean {
  return isSubtitleOverlay(ov);
}

function hasInlineSubtitleBar(ov: OverlayClip): boolean {
  return (
    ov.kind === "custom_canvas" &&
    typeof ov.render_code === "string" &&
    /fx\.subtitleBar\s*\(/.test(ov.render_code) &&
    !isSubtitleLikeOverlay(ov)
  );
}

/**
 * Safely strips inline `fx.subtitleBar(...)` calls from composite scene overlays
 * (handling nested parentheses and string literals) so subtitles are driven exclusively
 * by millisecond-accurate standalone overlays synced to measured TTS cues.
 */
function stripInlineSubtitleBarCalls(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    const rest = code.slice(i);
    const m = rest.match(/^fx\.subtitleBar\s*\(/);
    if (!m) {
      out += code[i++];
      continue;
    }
    let j = i + m[0].length;
    let depth = 1;
    let quote: string | null = null;
    while (j < n && depth > 0) {
      const ch = code[j]!;
      if (quote) {
        if (ch === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else {
        if (ch === "'" || ch === '"' || ch === "`") quote = ch;
        else if (ch === "(") depth++;
        else if (ch === ")") depth--;
      }
      j++;
    }
    out += "void 0";
    i = j;
  }
  return out;
}

function buildVoiceoverTimeWarp(
  plannedStarts: number[],
  measuredCues: MeasuredVoiceoverCue[],
  oldVisualEnd: number,
  targetMinDur: number
): ((t: number) => number) | null {
  const n = Math.min(plannedStarts.length, measuredCues.length);
  if (n === 0 || oldVisualEnd <= 0.2) return null;

  // Check if there is meaningful timing drift (> 0.25s) between planned cues and real TTS
  let maxDrift = Math.abs(targetMinDur - oldVisualEnd);
  for (let i = 0; i < n; i++) {
    maxDrift = Math.max(maxDrift, Math.abs(measuredCues[i]!.start_sec - plannedStarts[i]!));
  }
  if (maxDrift < 0.25) return null;

  const anchors: Array<[number, number]> = [[0, 0]];
  const pushAnchor = (pT: number, aT: number) => {
    const prev = anchors[anchors.length - 1]!;
    if (pT > prev[0] + 0.02 && aT >= prev[1]) {
      anchors.push([pT, aT]);
    }
  };

  for (let i = 0; i < n; i++) {
    const pStart = Math.max(0, Number(plannedStarts[i]) || 0);
    const aStart = Math.max(0, measuredCues[i]!.start_sec);
    const aEnd = Math.max(aStart + 0.2, measuredCues[i]!.end_sec);

    if (pStart > 0.05) {
      pushAnchor(pStart, aStart);
    }

    if (i < n - 1) {
      const nextPStart = Math.max(pStart + 0.2, Number(plannedStarts[i + 1]) || pStart + 2);
      const nextAStart = Math.max(aEnd, measuredCues[i + 1]!.start_sec);
      // Map the planned boundary just before the next cue (e.g. scene cut at 8.0s before cue at 8.2s)
      // straight to the clean silence midpoint between actual cue i and actual cue i+1!
      const pGap = nextPStart - pStart;
      const pBoundary = nextPStart - Math.min(0.25, pGap * 0.1);
      const aBoundary = (aEnd + nextAStart) * 0.5;
      pushAnchor(pBoundary, aBoundary);
    }
  }

  pushAnchor(Math.max(oldVisualEnd, anchors[anchors.length - 1]![0] + 0.1), targetMinDur);

  return (t: number): number => {
    if (t <= 0) return 0;
    const last = anchors[anchors.length - 1]!;
    if (t >= last[0]) {
      return round2(last[1] + (t - last[0]));
    }
    for (let i = 1; i < anchors.length; i++) {
      const [p0, a0] = anchors[i - 1]!;
      const [p1, a1] = anchors[i]!;
      if (t <= p1) {
        const span = Math.max(0.001, p1 - p0);
        const frac = (t - p0) / span;
        return round2(a0 + (a1 - a0) * frac);
      }
    }
    return round2(t);
  };
}

/**
 * Synchronizes Director-authored scene overlays, V1 cuts, subtitle overlays, markers,
 * and A2 BGM duration to the EXACT measured timestamps returned by TTS voiceover synthesis (`cues`).
 * When `plannedStarts` (from the Director's pre-TTS `voiceover.segments`) is provided, applies a
 * monotonic piecewise time-warp so every slide/chart/map/cut transitions right in the breath
 * between narrated sections — NEVER jumping early while the narrator is still finishing the previous section!
 */
export function syncTimelineAndSubtitlesToVoiceover(
  tl: Timeline,
  cues: MeasuredVoiceoverCue[],
  totalVoiceoverSec: number,
  plannedStarts?: number[],
  assets?: MediaAsset[]
): Timeline {
  const validCues: MeasuredVoiceoverCue[] = [];
  const filteredPlannedStarts: number[] = [];
  const hasPlanned = Array.isArray(plannedStarts) && plannedStarts.length > 0;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (
      c &&
      c.text.trim().length > 0 &&
      Number.isFinite(c.start_sec) &&
      Number.isFinite(c.end_sec) &&
      c.end_sec > c.start_sec
    ) {
      validCues.push(c);
      if (hasPlanned && i < plannedStarts!.length) {
        filteredPlannedStarts.push(plannedStarts![i]!);
      }
    }
  }
  if (validCues.length === 0) return tl;

  // Compute pre-extension visual end strictly from V1 clips & non-subtitle overlays
  // (ignoring audio_clips, which may already contain the longer synthesized A1 voiceover!).
  const oldV1End = tl.video_clips
    .filter((c) => c.track === 1)
    .reduce((m, c) => Math.max(m, c.timeline_start + c.duration), 0);
  const existingSubs = tl.overlays.filter(isSubtitleLikeOverlay);
  const inlineSubHosts = tl.overlays.filter(hasInlineSubtitleBar);
  const nonSubOverlays = tl.overlays
    .filter((ov) => !isSubtitleLikeOverlay(ov))
    .map((ov) =>
      hasInlineSubtitleBar(ov) && typeof ov.render_code === "string"
        ? { ...ov, render_code: stripInlineSubtitleBarCalls(ov.render_code) }
        : ov
    );
  const oldNonSubOverlayEnd = nonSubOverlays.reduce(
    (m, ov) => Math.max(m, ov.timeline_start + ov.duration),
    0
  );
  const oldVisualEnd = Math.max(oldV1End, oldNonSubOverlayEnd);

  // Detect preferred subtitle style from Director's standalone OR inline fx.subtitleBar calls
  let preferredStyle: "clean" | "capsule" | "bilingual" | "broadcast" = "clean";
  for (const sub of [...existingSubs, ...inlineSubHosts]) {
    const code = sub.render_code || "";
    const m = code.match(/style\s*:\s*['"](clean|capsule|bilingual|broadcast)['"]/);
    if (m?.[1]) {
      preferredStyle = m[1] as typeof preferredStyle;
      break;
    }
  }

  // Ensure V1 clips, closing scene overlays & A2 BGM cover the full spoken voiceover!
  const targetMinDur = round2(Math.max(totalVoiceoverSec + 0.35, oldVisualEnd));

  // Build piecewise time-warp using lockstep-filtered plannedStarts & validCues
  const warp =
    filteredPlannedStarts.length > 0
      ? buildVoiceoverTimeWarp(filteredPlannedStarts, validCues, oldVisualEnd, targetMinDur)
      : null;

  let syncedNonSubOverlays: OverlayClip[];
  if (warp) {
    syncedNonSubOverlays = nonSubOverlays.map((ov) => {
      const origStart = ov.timeline_start;
      const origEnd = ov.timeline_start + ov.duration;
      const isBriefStinger =
        ov.duration <= 1.0 || /fx\.stinger\s*\(/.test(ov.render_code ?? "");
      const newStart = warp(origStart);
      if (isBriefStinger) {
        return { ...ov, timeline_start: newStart };
      }
      const newEnd =
        origEnd >= oldVisualEnd - 1.5
          ? Math.max(warp(origEnd), targetMinDur)
          : warp(origEnd);
      return {
        ...ov,
        timeline_start: newStart,
        duration: round2(Math.max(0.5, newEnd - newStart)),
      };
    });
  } else if (targetMinDur > oldVisualEnd + 0.05 && nonSubOverlays.length > 0) {
    // Pass 2/3 refinement lock (already warped on Pass 1): extend closing overlays if needed
    syncedNonSubOverlays = nonSubOverlays.map((ov) => {
      const ovEnd = ov.timeline_start + ov.duration;
      if (ovEnd >= oldVisualEnd - 1.5) {
        return { ...ov, duration: round2(Math.max(ov.duration, targetMinDur - ov.timeline_start)) };
      }
      return ov;
    });
  } else {
    syncedNonSubOverlays = nonSubOverlays;
  }

  // Rebuild subtitle overlays locked 1-to-1 to exact measured TTS cues
  let syncedOverlays = syncedNonSubOverlays;
  if (existingSubs.length > 0 || inlineSubHosts.length > 0) {
    const templateBase: OverlayClip = existingSubs[0] ?? {
      id: "sub_vo_1",
      kind: "custom_canvas",
      timeline_start: 0,
      duration: 2,
      text: "",
      x: 0.5,
      y: 0.91,
      font_size: 36,
      color: "#FFFFFF",
      bg_color: "transparent",
      animation: "fade",
      render_code: "",
    };
    const alignedSubs: OverlayClip[] = validCues.map((cue, idx) => {
      const start = round2(Math.max(0, cue.start_sec));
      const dur = round2(Math.max(0.45, cue.end_sec - cue.start_sec));
      const cleanText = cue.text.trim();
      const escaped = JSON.stringify(cleanText);
      const template = existingSubs[idx] ?? templateBase;
      return {
        ...template,
        id: template.id && idx < existingSubs.length ? template.id : `sub_vo_${idx + 1}`,
        kind: "custom_canvas",
        timeline_start: start,
        duration: dur,
        text: cleanText.slice(0, 72),
        render_code: `fx.subtitleBar(${escaped},null,{style:'${preferredStyle}'});`,
      };
    });
    syncedOverlays = [...syncedNonSubOverlays, ...alignedSubs];
  }

  const capVideoDur = (clip: VideoClip, desiredDur: number): number => {
    const safeDesired = Math.max(0.5, desiredDur);
    if (!assets || clip.is_adjustment_layer || clip.freeze_frame) return round2(safeDesired);
    const asset = assetById(assets, clip.asset_id);
    if (!asset || asset.kind !== "video" || asset.duration_sec <= 0.5) return round2(safeDesired);
    const speed = Math.max(0.25, clip.speed || 1);
    const maxDur = Math.max(0.5, (asset.duration_sec - clip.source_in) / speed);
    return round2(Math.min(safeDesired, maxDur));
  };

  // Warp V1 & V2+ clips (respecting locked tracks & capping video durations to asset EOF)
  let nextVideoClips = tl.video_clips;
  const v1 = tl.video_clips
    .filter((c) => c.track === 1)
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const v1Locked = Boolean(tl.track_states?.V1?.locked);

  if (warp) {
    const warpedV1ById = new Map<string, { timeline_start: number; duration: number }>();
    if (v1.length > 0 && !v1Locked) {
      let cursor = 0;
      for (let i = 0; i < v1.length; i++) {
        const clip = v1[i]!;
        const isLast = i === v1.length - 1;
        const targetEnd = isLast
          ? Math.max(warp(clip.timeline_start + clip.duration), targetMinDur)
          : Math.max(cursor + 0.5, warp(clip.timeline_start + clip.duration));
        const dur = capVideoDur(clip, targetEnd - cursor);
        warpedV1ById.set(clip.id, {
          timeline_start: round2(cursor),
          duration: dur,
        });
        cursor = round2(cursor + dur);
      }
    }
    nextVideoClips = tl.video_clips.map((c) => {
      if (c.track === 1) {
        const wv = warpedV1ById.get(c.id);
        return wv ? { ...c, ...wv } : c;
      }
      if (tl.track_states?.[`V${c.track}`]?.locked) return c;
      const newStart = warp(c.timeline_start);
      const newEnd = warp(c.timeline_start + c.duration);
      return {
        ...c,
        timeline_start: round2(newStart),
        duration: capVideoDur(c, newEnd - newStart),
      };
    });
  } else if (v1.length > 0 && !v1Locked) {
    const lastV1 = v1[v1.length - 1]!;
    const v1End = lastV1.timeline_start + lastV1.duration;
    if (v1End < targetMinDur - 0.05) {
      const extra = round2(targetMinDur - v1End);
      nextVideoClips = tl.video_clips.map((c) =>
        c.id === lastV1.id ? { ...c, duration: capVideoDur(c, c.duration + extra) } : c
      );
    }
  }

  const nextAudioClips = tl.audio_clips.map((ac) => {
    if (
      ac.track === 2 &&
      !tl.track_states?.A2?.locked &&
      ac.timeline_start + ac.duration < targetMinDur - 0.05
    ) {
      let nextDur = Math.max(ac.duration, targetMinDur - ac.timeline_start);
      const audioAsset = assets ? assetById(assets, ac.asset_id) : undefined;
      if (audioAsset && audioAsset.duration_sec > 0.5) {
        const maxAuDur = Math.max(0.5, audioAsset.duration_sec - ac.source_in);
        nextDur = Math.min(nextDur, maxAuDur);
      }
      return {
        ...ac,
        duration: round2(nextDur),
        duck_under_speech: true,
      };
    }
    return ac;
  });

  const nextMarkers = warp
    ? (tl.markers ?? []).map((mk) => ({ ...mk, time: warp(mk.time) }))
    : tl.markers;

  return {
    ...tl,
    video_clips: nextVideoClips,
    audio_clips: nextAudioClips,
    overlays: syncedOverlays,
    markers: nextMarkers,
  };
}

function formatSrtTimestamp(sec: number): string {
  const clamped = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const totalMs = Math.round(clamped * 1000);
  const hrs = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function sanitizeSrtCueText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/**
 * Export timeline captions/subtitles into a standard SubRip (`.srt`) string.
 * Extracts timed subtitle overlays (and `fx.subtitleBar`/`fx.wordCaption` overlays),
 * falling back to spoken transcript segments when no subtitle overlays exist.
 */
export function exportTimelineToSrt(tl: Timeline, assets: MediaAsset[] = []): string {
  const cues: Array<{ start: number; end: number; text: string }> = [];

  const subOverlays = tl.overlays
    .filter(
      (o) =>
        o.text.trim().length > 0 &&
        (o.kind === "subtitle" ||
          /fx\.(?:subtitleBar|wordCaption)\s*\(/.test(o.render_code ?? ""))
    )
    .sort((a, b) => a.timeline_start - b.timeline_start);

  for (const ov of subOverlays) {
    const start = Number.isFinite(ov.timeline_start) ? Math.max(0, ov.timeline_start) : 0;
    const dur = Number.isFinite(ov.duration) ? Math.max(0, ov.duration) : 0;
    const end = Math.max(start + 0.25, start + dur);
    const rawSub = ov.subtext?.trim() || "";
    const subLine = rawSub.startsWith("caption:") ? "" : rawSub;
    const lines = sanitizeSrtCueText([ov.text, subLine].filter(Boolean).join("\n"));
    if (!lines) continue;
    cues.push({ start, end, text: lines });
  }

  if (cues.length === 0 && assets.length > 0) {
    const segs = buildTimelineTranscript(tl, assets);
    for (const seg of segs) {
      const cleanText = sanitizeSrtCueText(seg.text || "");
      if (!cleanText) continue;
      const start = Number.isFinite(seg.timeline_start) ? Math.max(0, seg.timeline_start) : 0;
      const segEnd = Number.isFinite(seg.timeline_end) ? seg.timeline_end : start + 0.3;
      cues.push({
        start,
        end: Math.max(start + 0.3, segEnd),
        text: cleanText,
      });
    }
  }

  return cues
    .map(
      (c, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(c.start)} --> ${formatSrtTimestamp(c.end)}\n${c.text}`
    )
    .join("\n\n");
}
