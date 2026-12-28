import {
  instrumentCustomCanvasCode,
  SANDBOX_KEY_GUARD_PARAM,
  SANDBOX_SHADOWED_GLOBALS,
} from "./canvasSandbox";
import { chatCompletionJson, type ChatContentPart } from "./openaiClient";
import { assetById, timelineDuration } from "./diffUtils";
import type {
  CraftSubscores,
  MediaAsset,
  OpenAiConfig,
  Project,
  RenderedFrameSample,
  Timeline,
  TimelineDiff,
  VisualCritiqueIssue,
  VisualReviewReport,
} from "./types";

const HERO_FX_PATTERN =
  /fx\.(chapterCard|comparisonBars|processFlow|galleryFrame|editorialNotes|tacticalMap|mapRoute|dataChart|diagonalSplit|photoStack|kineticTitle|kineticType|metricCallout|bentoGrid|browserWindow|terminalCard|svgDrawOn|wordPop|flowDiagram|scaleCompare|quoteStrips|timelineRibbon|splitCard|bouncePhysics|morphShape|appMockup|drawParticleText|steppedWipe|circleReveal|keycap)\s*\(/;

const FULL_SCENE_FX_PATTERN =
  /fx\.(paperBg|auroraBg|mapRoute|tacticalMap|dataChart|bentoGrid|browserWindow|terminalCard|svgDrawOn|photoStack|chapterCard|diagonalSplit|comparisonBars|processFlow|flowDiagram|timelineRibbon|splitCard|kineticType|bouncePhysics|morphShape|appMockup|drawParticleText|steppedWipe|circleReveal|keycap)\s*\(/;

export interface InspectionMoment {
  timeSec: number;
  label: string;
}

/**
 * Pick 4–9 strategic timestamps to render and visually inspect, scaling dynamically with video length & complexity:
 * - Short/4-scene timelines: 4 crisp frames (2x2 contact sheet).
 * - Medium multi-clip/multi-scene videos (>=35s with >=6 clips or >=5 hero graphics): 6 frames (3x2).
 * - Long multi-clip videos (>=75s with >=9 clips or >=7 hero graphics): 9 frames (3x3) so late acts are never blind!
 */
export function pickInspectionTimestamps(
  timeline: Timeline,
  project?: Project | null,
  diff?: TimelineDiff | null
): InspectionMoment[] {
  const total = Math.max(0.5, timelineDuration(timeline));
  const clampT = (t: number) =>
    Math.round(Math.max(0.1, Math.min(total - 0.1, t)) * 100) / 100;
  const v1Clips = timeline.video_clips
    .filter((c) => c.track === 1 && !c.is_adjustment_layer)
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start);

  // 1. Check if a custom_canvas or newly changed overlay is the hero of this edit
  const changedOverlayIds = new Set(
    (diff?.hunks ?? [])
      .filter((h) => h.after_overlay)
      .map((h) => h.after_overlay!.id)
  );
  const customOverlays = timeline.overlays
    .filter((o) => o.kind === "custom_canvas")
    .sort((a, b) => a.timeline_start - b.timeline_start);

  // If the timeline has multiple custom_canvas overlays, prioritize distinct HERO graphic scenes
  // evenly across the FULL timeline (NEVER waste inspection slots on subtitle bars, credits, or scrims!).
  if (customOverlays.length >= 2) {
    const isSubtitleOnly = (o: Timeline["overlays"][number]) => isSubtitleOverlay(o);
    const isCreditOrScrim = (o: Timeline["overlays"][number]) =>
      (/fx\.sourceCredit\s*\(/.test(o.render_code ?? "") &&
        !HERO_FX_PATTERN.test(o.render_code ?? "")) ||
      /^(?:credit|cr\d+|scrim|素材来源|字幕底部渐变)/i.test(`${o.id} ${o.text || ""}`);
    const isStinger = (o: Timeline["overlays"][number]) =>
      o.duration < 1.3 ||
      /fx\.stinger\s*\(/.test(o.render_code ?? "") ||
      (o.duration < 1.8 && /burn|stinger|wipe|flash/i.test(o.text ?? ""));
    const isFullAmbient = (o: Timeline["overlays"][number]) =>
      o.duration >= total * 0.8 &&
      !FULL_SCENE_FX_PATTERN.test(o.render_code ?? "");

    const heroCards = customOverlays.filter(
      (o) => !isSubtitleOnly(o) && !isCreditOrScrim(o) && !isStinger(o) && !isFullAmbient(o)
    );
    const ambientOvs = customOverlays.filter(
      (o) => !isSubtitleOnly(o) && !isCreditOrScrim(o) && !isStinger(o) && isFullAmbient(o)
    );
    const stingerOvs = customOverlays.filter((o) => isStinger(o));

    const isPureMotion = v1Clips.length === 0;
    const targetSlots =
      total >= 75 && (heroCards.length >= 7 || v1Clips.length >= 9)
        ? 9
        : (total >= 35 && (heroCards.length >= 5 || v1Clips.length >= 6)) ||
          (isPureMotion && heroCards.length >= 3)
        ? 6
        : 4;

    // Spread inspection slots evenly across ALL hero scenes across the full video!
    // On pure-motion timelines with <= 3 hero scenes, sample paired (mid + late) moments so the Critic sees motion evolution!
    const prioritized: Array<{ ov: Timeline["overlays"][number]; frac: number }> = [];
    if (isPureMotion && heroCards.length >= 2 && heroCards.length * 2 <= targetSlots) {
      for (const ov of heroCards) {
        prioritized.push({ ov, frac: 0.3 });
        prioritized.push({ ov, frac: 0.72 });
      }
    } else if (heroCards.length <= targetSlots) {
      for (const ov of heroCards) {
        prioritized.push({ ov, frac: 0.54 });
      }
      if (isPureMotion && heroCards.length < targetSlots) {
        for (const ov of heroCards) {
          if (prioritized.length >= targetSlots) break;
          if (ov.duration >= 2.8) prioritized.push({ ov, frac: 0.78 });
        }
      }
    } else {
      const pickedIndices = new Set<number>();
      for (let i = 0; i < targetSlots; i++) {
        pickedIndices.add(Math.round((i * (heroCards.length - 1)) / Math.max(1, targetSlots - 1)));
      }
      for (const idx of Array.from(pickedIndices).sort((a, b) => a - b)) {
        prioritized.push({ ov: heroCards[idx]!, frac: 0.54 });
      }
    }
    if (prioritized.length < targetSlots && stingerOvs.length > 0) {
      prioritized.push({ ov: stingerOvs[0]!, frac: 0.5 });
    }
    if (prioritized.length < targetSlots && ambientOvs.length > 0) {
      prioritized.push({ ov: ambientOvs[0]!, frac: 0.25 });
    }
    prioritized.sort((a, b) => a.ov.timeline_start - b.ov.timeline_start);

    // Deduplicate overlapping overlay midpoints so every review panel inspects a genuinely distinct moment!
    const deduped: InspectionMoment[] = [];
    for (const { ov, frac } of prioritized) {
      const t = clampT(ov.timeline_start + ov.duration * frac);
      if (deduped.some((m) => Math.abs(m.timeSec - t) < 0.9)) continue;
      deduped.push({
        timeSec: t,
        label: ov.text?.trim()
          ? `Scene ${deduped.length + 1}: ${ov.text.trim().slice(0, 22)}`
          : `Scene ${deduped.length + 1}`,
      });
      if (deduped.length >= targetSlots) break;
    }

    // Backfill any remaining slots with evenly distributed moments (preferring uncovered V1 clips!)
    if (deduped.length < targetSlots && total >= 3) {
      for (let i = 0; i < targetSlots && deduped.length < targetSlots; i++) {
        const frac = 0.08 + (0.84 * i) / Math.max(1, targetSlots - 1);
        const ft = clampT(total * frac);
        if (deduped.some((m) => Math.abs(m.timeSec - ft) < 0.9)) continue;
        const hitClip = v1Clips.find((c) => ft >= c.timeline_start && ft <= c.timeline_start + c.duration);
        deduped.push({
          timeSec: ft,
          label: hitClip?.label ? `Shot: ${hitClip.label.slice(0, 18)}` : `Beat ${deduped.length + 1}`,
        });
      }
      deduped.sort((a, b) => a.timeSec - b.timeSec);
    }

    return deduped;
  }

  const focusOverlay =
    timeline.overlays.find((o) => changedOverlayIds.has(o.id) && o.kind === "custom_canvas" && !isSubtitleOverlay(o)) ??
    timeline.overlays.find((o) => changedOverlayIds.has(o.id) && !isSubtitleOverlay(o)) ??
    customOverlays.filter((o) => !isSubtitleOverlay(o)).slice(-1)[0];

  if (focusOverlay && focusOverlay.duration >= 0.8) {
    const s = focusOverlay.timeline_start;
    const d = focusOverlay.duration;
    // Avoid single-overlay tunnel vision on longer timelines: if a single short overlay covers < 35%
    // of a >= 15s cut (e.g. a 3s intro card on a 45s video), inspect 2 beats inside it + 2 across the rest!
    if (total >= 15 && d < total * 0.35) {
      const picks: InspectionMoment[] = [
        { timeSec: clampT(s + d * 0.24), label: `${focusOverlay.text || focusOverlay.kind} (Entry)` },
        { timeSec: clampT(s + d * 0.72), label: `${focusOverlay.text || focusOverlay.kind} (Peak)` },
      ];
      const candidates: Array<[number, string]> = [
        [clampT(Math.min(1.0, total * 0.08)), "Opening Hook"],
        [clampT(total * 0.38), "Mid Scene"],
        [clampT(total * 0.68), "Act 2 Beat"],
        [clampT(total * 0.9), "Closing Beat"],
      ];
      for (const [ct, clabel] of candidates) {
        if (picks.length >= 4) break;
        if (ct >= s - 0.5 && ct <= s + d + 0.5) continue;
        if (picks.some((p) => Math.abs(p.timeSec - ct) < 1.0)) continue;
        picks.push({ timeSec: ct, label: clabel });
      }
      return picks.sort((a, b) => a.timeSec - b.timeSec);
    }
    return [
      { timeSec: clampT(s + d * 0.16), label: "Entry" },
      { timeSec: clampT(s + d * 0.42), label: "Early Motion" },
      { timeSec: clampT(s + d * 0.68), label: "Peak Action" },
      { timeSec: clampT(s + d * 0.88), label: "Exit / Resolve" },
    ];
  }

  // 2. Check if this timeline contains a 3D WebGL scene asset (e.g., Travel Globe)
  const has3d =
    project &&
    timeline.video_clips.some((c) => {
      const a = project.assets.find((x) => x.id === c.asset_id);
      return a?.kind === "scene_3d";
    });
  if (has3d && total >= 10) {
    return [
      { timeSec: clampT(Math.min(2.0, total * 0.04)), label: "3D Intro" },
      { timeSec: clampT(total * 0.24), label: "Early Route" },
      { timeSec: clampT(total * 0.56), label: "Mid Flight" },
      { timeSec: clampT(total * 0.94), label: "Finale Card" },
    ];
  }

  // 3. General footage-driven timeline: scale 4 -> 6 -> 9 slots across distinct clips so long cuts are fully inspected!
  const targetGeneralSlots =
    total >= 75 && v1Clips.length >= 9
      ? 9
      : total >= 35 && v1Clips.length >= 6
      ? 6
      : 4;

  if (targetGeneralSlots > 4 && v1Clips.length >= targetGeneralSlots) {
    const picks: InspectionMoment[] = [];
    for (let i = 0; i < targetGeneralSlots; i++) {
      const cIdx = Math.round((i * (v1Clips.length - 1)) / (targetGeneralSlots - 1));
      const c = v1Clips[cIdx]!;
      const t = clampT(c.timeline_start + Math.min(c.duration * 0.5, Math.max(0.4, c.duration * 0.45)));
      if (picks.some((p) => Math.abs(p.timeSec - t) < 0.9)) continue;
      picks.push({
        timeSec: t,
        label: c.label ? `Shot ${i + 1}: ${c.label.slice(0, 18)}` : `Shot ${i + 1}`,
      });
    }
    if (picks.length >= 4) return picks.sort((a, b) => a.timeSec - b.timeSec);
  }

  const firstOverlay = timeline.overlays[0];
  const earlyT = firstOverlay
    ? clampT(firstOverlay.timeline_start + firstOverlay.duration * 0.5)
    : clampT(total * 0.28);

  return [
    { timeSec: clampT(Math.min(1.0, total * 0.08)), label: "Opening Hook" },
    { timeSec: earlyT, label: firstOverlay ? `Graphic (${firstOverlay.kind})` : "Act 1" },
    { timeSec: clampT(total * 0.62), label: "Mid Peak" },
    { timeSec: clampT(total * 0.9), label: "Closing Beat" },
  ];
}

function clampScore(v: unknown, fallback = 75): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function isSubtitleOverlay(o: Timeline["overlays"][number]): boolean {
  return (
    o.kind === "subtitle" ||
    (o.kind === "custom_canvas" &&
      /(?:fx\.subtitleBar|fx\.wordCaption)\s*\(/.test(o.render_code ?? "") &&
      !HERO_FX_PATTERN.test(o.render_code ?? ""))
  );
}

export function isHeroSceneOverlay(o: Timeline["overlays"][number]): boolean {
  if (o.kind !== "custom_canvas") return false;
  if (o.duration < 2.0) return false;
  if (isSubtitleOverlay(o)) return false;
  const code = o.render_code ?? "";
  if (/fx\.sourceCredit\s*\(/.test(code) && !HERO_FX_PATTERN.test(code)) {
    return false;
  }
  if (/^(?:credit|cr\d+|scrim|素材来源|字幕底部渐变)/i.test(`${o.id} ${o.text || ""}`)) {
    return false;
  }
  if (/fx\.stinger\s*\(/.test(code) || (o.duration < 1.8 && /burn|stinger|wipe|flash/i.test(o.text ?? ""))) {
    return false;
  }
  return true;
}

/**
 * Deterministic timeline table pairing BOTH hero graphic scenes AND V1 video shots
 * with every overlapping spoken subtitle cue so the Reviewer catches semantic visual-vs-narration
 * mismatches on slide explainers AND footage-driven vlogs/documentaries alike!
 */
export function buildSceneCaptionAlignmentSummary(
  timeline: Timeline,
  assets: MediaAsset[] = []
): string {
  const subs = timeline.overlays
    .filter(isSubtitleOverlay)
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const scenes = timeline.overlays
    .filter(isHeroSceneOverlay)
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start);

  if (subs.length === 0) return "";

  const lines: string[] = [];
  if (scenes.length > 0) {
    for (const sc of scenes) {
      const scStart = sc.timeline_start;
      const scEnd = sc.timeline_start + sc.duration;
      const overlapping = subs.filter((sub) => {
        const subStart = sub.timeline_start;
        const subEnd = sub.timeline_start + sub.duration;
        const overlap = Math.min(scEnd, subEnd) - Math.max(scStart, subStart);
        return overlap >= 0.35;
      });
      const label = (sc.text || sc.id).replace(/\s+/g, " ").slice(0, 42);
      lines.push(`- Scene ${sc.id} "${label}" [${scStart.toFixed(1)}s..${scEnd.toFixed(1)}s]:`);
      if (overlapping.length === 0) {
        lines.push(`    (no spoken caption active during this scene)`);
      } else {
        for (const sub of overlapping) {
          const subStart = sub.timeline_start;
          const subEnd = sub.timeline_start + sub.duration;
          const splitFlag =
            subStart < scStart - 0.8 || subEnd > scEnd + 0.8 ? " [BOUNDARY SPLIT]" : "";
          lines.push(
            `    · [${subStart.toFixed(1)}s..${subEnd.toFixed(1)}s] "${(sub.text || "").replace(/\s+/g, " ").slice(0, 64)}"${splitFlag}`
          );
        }
      }
    }

    const maxSceneEnd = Math.max(...scenes.map((s) => s.timeline_start + s.duration));
    const maxSubEnd = Math.max(...subs.map((s) => s.timeline_start + s.duration));
    if (maxSubEnd - maxSceneEnd > 2.2) {
      lines.push(
        `! TIMELINE TAIL DRIFT: Last hero scene ends at ${maxSceneEnd.toFixed(1)}s while spoken captions continue until ${maxSubEnd.toFixed(1)}s (${(maxSubEnd - maxSceneEnd).toFixed(1)}s uncovered tail — likely unwarped scene durations vs real TTS duration!).`
      );
    }
  } else {
    // Footage-driven cut (V1 clips + narration, no custom_canvas slides): pair V1 visual shots against spoken captions!
    const v1 = timeline.video_clips
      .filter((c) => c.track === 1 && !c.is_adjustment_layer)
      .slice()
      .sort((a, b) => a.timeline_start - b.timeline_start);
    for (const c of v1.slice(0, 24)) {
      const cStart = c.timeline_start;
      const cEnd = c.timeline_start + c.duration;
      const overlapping = subs.filter((sub) => {
        const overlap = Math.min(cEnd, sub.timeline_start + sub.duration) - Math.max(cStart, sub.timeline_start);
        return overlap >= 0.35;
      });
      if (overlapping.length === 0) continue;
      const asset = assetById(assets, c.asset_id);
      const visDesc = (asset?.signals.visual_caption || c.label || asset?.filename || c.asset_id)
        .replace(/\s+/g, " ")
        .slice(0, 56);
      const spokenJoined = overlapping
        .map((s) => (s.text || "").replace(/\s+/g, " ").slice(0, 48))
        .join(" / ");
      lines.push(
        `- V1 ${c.id} [${cStart.toFixed(1)}s..${cEnd.toFixed(1)}s] visual="${visDesc}" <-> speech="${spokenJoined.slice(0, 120)}"`
      );
    }
  }

  return lines.join("\n");
}

/**
 * Compact Editorial Pacing & Shot-Flow Ledger so the Critic sees the ENTIRE V1/V2 cut rhythm,
 * transitions, shot scale/role variety, lighting continuity, and beat-drop sync (not just overlays!).
 */
export function buildEditorialFlowSummary(timeline: Timeline, assets: MediaAsset[]): string {
  const v1 = timeline.video_clips
    .filter((c) => c.track === 1 && !c.is_adjustment_layer)
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start);
  const v2 = timeline.video_clips
    .filter((c) => c.track >= 2 && !c.is_adjustment_layer)
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start);
  if (v1.length === 0 && v2.length === 0) return "";

  const canvasOrient =
    timeline.width > timeline.height * 1.05
      ? "landscape"
      : timeline.height > timeline.width * 1.05
      ? "portrait"
      : "square";
  const durs = v1.map((c) => c.duration);
  const avgDur = durs.length > 0 ? durs.reduce((a, b) => a + b, 0) / durs.length : 0;
  const minDur = durs.length > 0 ? Math.min(...durs) : 0;
  const maxDur = durs.length > 0 ? Math.max(...durs) : 0;

  // Check beat alignment of V1 cuts against A2 BGM beats when available
  const bgm = timeline.audio_clips.find((a) => a.track === 2);
  const bgmAsset = bgm ? assetById(assets, bgm.asset_id) : undefined;
  const rawBeats = bgmAsset?.signals.beats ?? [];
  const bgmStart = bgm?.timeline_start ?? 0;
  const bgmEnd = bgm ? bgm.timeline_start + bgm.duration : Infinity;
  const bgmSourceIn = bgm?.source_in ?? 0;
  const beats = rawBeats
    .map((b) => bgmStart + (b - bgmSourceIn))
    .filter((t) => t >= bgmStart - 0.05 && t <= bgmEnd + 0.05);
  let beatAlignedCuts = 0;
  if (beats.length > 0 && v1.length > 1) {
    for (let i = 1; i < v1.length; i++) {
      const cutT = v1[i]!.timeline_start;
      if (beats.some((b) => Math.abs(b - cutT) <= 0.16)) beatAlignedCuts++;
    }
  }

  const lines: string[] = [
    `V1 Rhythm: ${v1.length} clips, avg ${avgDur.toFixed(1)}s (min ${minDur.toFixed(1)}s, max ${maxDur.toFixed(1)}s), canvas=${canvasOrient}${
      beats.length > 0 && v1.length > 1
        ? `, beat-synced cuts=${beatAlignedCuts}/${v1.length - 1}`
        : ""
    }${v2.length > 0 ? `, V2+ layers=${v2.length}` : ""}`,
  ];

  for (const c of v1.slice(0, 24)) {
    const a = assetById(assets, c.asset_id);
    const metaParts: string[] = [];
    if (a?.signals.editorial_role) metaParts.push(a.signals.editorial_role);
    if (a?.signals.shot_scale) metaParts.push(a.signals.shot_scale);
    if (a?.signals.lighting) metaParts.push(a.signals.lighting);
    if (a?.signals.orientation && a.signals.orientation !== canvasOrient) {
      metaParts.push(`ORIENT_MISMATCH:${a.signals.orientation}`);
    }
    if (typeof a?.signals.camera_stability === "number" && a.signals.camera_stability < 45 && !c.stabilize) {
      metaParts.push(`SHAKY(${Math.round(a.signals.camera_stability)})`);
    }
    const tr = c.transition_in && c.transition_in !== "cut" ? ` tr=${c.transition_in}` : "";
    const spd = c.speed_ramp?.points?.length ? " ramp" : c.speed !== 1 ? ` ${c.speed}x` : "";
    lines.push(
      `- ${c.id} [${c.timeline_start.toFixed(1)}s..${(c.timeline_start + c.duration).toFixed(1)}s, ${c.duration.toFixed(1)}s] ${c.asset_id} S${a?.signals.scene_group ?? 0}${tr}${spd}${
        metaParts.length ? ` (${metaParts.join(", ")})` : ""
      } "${(c.label || a?.filename || c.asset_id).slice(0, 32)}"`
    );
  }
  return lines.join("\n");
}

const GIMMICKY_TRANSITIONS = new Set([
  "pixelize",
  "radial",
  "circle_open",
  "wipe_right",
  "flash_white",
  "slide_up",
  "slide_left",
]);

/**
 * Deterministic Editorial Pacing, Shot-Flow & Overlay Legibility Auditor:
 * catches reading-speed overload, same-region graphic collisions, jump-cut scene repetition,
 * gimmicky transition spam, and unstabilized shaky footage without relying on 4 sampled stills!
 */
export function auditEditorialPacingAndOverlays(
  timeline: Timeline,
  assets: MediaAsset[]
): VisualCritiqueIssue[] {
  const issues: VisualCritiqueIssue[] = [];

  // 1. Reading-speed legibility check on text/title/lower_third overlays
  for (const ov of timeline.overlays) {
    if (isSubtitleOverlay(ov) || ov.kind === "stinger_wipe" || ov.kind === "viewfinder") continue;
    const subClean = (ov.subtext || "").startsWith("caption:") ? "" : (ov.subtext || "");
    const rawText = `${ov.text || ""} ${subClean}`.trim();
    if (!rawText) continue;
    const cjkChars = (rawText.match(/[\u4e00-\u9fff]/g) ?? []).length;
    const latinWords = rawText
      .replace(/[\u4e00-\u9fff]/g, " ")
      .split(/\s+/)
      .filter(Boolean).length;
    const effectiveWords = latinWords + cjkChars * 0.6;
    if (effectiveWords >= 6 && ov.duration > 0) {
      const wps = effectiveWords / ov.duration;
      if (wps > 5.5) {
        issues.push({
          severity: "high",
          timestamp_sec: Math.round(ov.timeline_start * 100) / 100,
          axis: "pacing_flow",
          observation: `Overlay ${ov.id} ("${ov.text.slice(0, 28)}") shows ~${Math.round(effectiveWords)} words in only ${ov.duration.toFixed(1)}s (${wps.toFixed(1)} wps — too fast to read).`,
          fix_directive: `Extend ${ov.id} duration to at least ${Math.ceil(effectiveWords / 3.5)}s or tighten the copy to <=5 concise words.`,
        });
      }
    }
  }

  // 2. Same-region simultaneous non-subtitle overlay collision check
  const nonSub = timeline.overlays
    .filter((o) => !isSubtitleOverlay(o) && o.kind !== "custom_canvas")
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start);
  for (let i = 0; i < nonSub.length; i++) {
    for (let j = i + 1; j < nonSub.length; j++) {
      const a = nonSub[i]!;
      const b = nonSub[j]!;
      if (b.timeline_start >= a.timeline_start + a.duration - 0.15) break;
      const dist = Math.hypot((a.x ?? 0.5) - (b.x ?? 0.5), (a.y ?? 0.5) - (b.y ?? 0.5));
      if (dist < 0.14) {
        issues.push({
          severity: "high",
          timestamp_sec: Math.round(b.timeline_start * 100) / 100,
          axis: "composition",
          observation: `Overlays ${a.id} and ${b.id} overlap simultaneously at nearly identical coordinates (${(b.x ?? 0.5).toFixed(2)}, ${(b.y ?? 0.5).toFixed(2)}).`,
          fix_directive: `Separate ${a.id} and ${b.id} in time or vertically reposition one into an open safe margin.`,
        });
      }
    }
  }

  // 3. Adjacent same-scene_group jump cuts & gimmicky transition spam on V1
  const v1 = timeline.video_clips
    .filter((c) => c.track === 1 && !c.is_adjustment_layer)
    .slice()
    .sort((a, b) => a.timeline_start - b.timeline_start);
  let consecutiveSameScene = 0;
  let firstSameSceneT = 0;
  let gimmickyCount = 0;
  let firstGimmickT = 0;
  const shakyUnstabilized: Array<{ id: string; t: number }> = [];

  for (let i = 0; i < v1.length; i++) {
    const cur = v1[i]!;
    const curAsset = assetById(assets, cur.asset_id);
    if (cur.transition_in && GIMMICKY_TRANSITIONS.has(cur.transition_in)) {
      if (gimmickyCount === 0) firstGimmickT = cur.timeline_start;
      gimmickyCount++;
    }
    if (
      typeof curAsset?.signals.camera_stability === "number" &&
      curAsset.signals.camera_stability < 45 &&
      !cur.stabilize
    ) {
      shakyUnstabilized.push({ id: cur.id, t: cur.timeline_start });
    }
    if (i > 0) {
      const prev = v1[i - 1]!;
      const prevAsset = assetById(assets, prev.asset_id);
      if (
        prevAsset &&
        curAsset &&
        prevAsset.id !== curAsset.id &&
        prevAsset.signals.scene_group > 0 &&
        prevAsset.signals.scene_group === curAsset.signals.scene_group
      ) {
        if (consecutiveSameScene === 0) firstSameSceneT = cur.timeline_start;
        consecutiveSameScene++;
      }
    }
  }

  if (consecutiveSameScene >= 2) {
    issues.push({
      severity: "polish",
      timestamp_sec: Math.round(firstSameSceneT * 100) / 100,
      axis: "pacing_flow",
      observation: `${consecutiveSameScene} consecutive V1 cuts jump between shots from the same scene_group, creating visual jump-cut monotony.`,
      fix_directive: `Interleave contrasting shot scales or distinct scene_groups between repeated angles via edit_video_clips.`,
    });
  }
  if (gimmickyCount >= 4 && v1.length > 0 && gimmickyCount / v1.length > 0.45) {
    issues.push({
      severity: "high",
      timestamp_sec: Math.round(firstGimmickT * 100) / 100,
      axis: "pacing_flow",
      observation: `${gimmickyCount} of ${v1.length} cuts use flashy transitions (wipe/pixelize/radial/flash), breaking editorial restraint.`,
      fix_directive: `Replace most transitions with clean 'cut' or subtle 'crossfade' (0.35s) via edit_video_clips, reserving 1–2 accents for chapter shifts.`,
    });
  }
  if (shakyUnstabilized.length > 0) {
    const ids = shakyUnstabilized.slice(0, 4).map((x) => x.id).join(", ");
    issues.push({
      severity: "polish",
      timestamp_sec: Math.round(shakyUnstabilized[0]!.t * 100) / 100,
      axis: "motion_flow",
      observation: `Handheld clips (${ids}) have low measured camera stability (<45/100) with stabilization disabled.`,
      fix_directive: `Enable stabilize: true via edit_video_clips on ${ids} to smooth handheld camera shake.`,
    });
  }

  return issues;
}

/**
 * Deterministic Static Canvas2D Defect Linter for AI-authored `custom_canvas` overlays.
 * Catches real rendering bugs that low-res thumbnails miss (e.g., leaked ctx.shadowOffsetY +
 * ctx.shadowColor after shadowBlur=0 causing sharp ghosted double-text/double-shapes!).
 */
export function auditCustomCanvasCode(timeline: Timeline): VisualCritiqueIssue[] {
  const issues: VisualCritiqueIssue[] = [];
  for (const ov of timeline.overlays) {
    if (ov.kind !== "custom_canvas" || !ov.render_code) continue;
    const code = ov.render_code;
    const midT = Math.round((ov.timeline_start + ov.duration * 0.5) * 100) / 100;

    // 0a. Static AST sandbox security & syntax guard — blocks DOM/network/Tauri/prototype escapes
    const sandboxCheck = instrumentCustomCanvasCode(code);
    if (!sandboxCheck.ok) {
      const isSyntaxErr = /^Syntax error/i.test(sandboxCheck.reason);
      issues.push({
        severity: "critical",
        timestamp_sec: midT,
        axis: "graphics_craft",
        observation: isSyntaxErr
          ? `Overlay ${ov.id} ("${ov.text || "custom_canvas"}") has invalid JavaScript syntax (${sandboxCheck.reason}) and renders completely blank.`
          : `Overlay ${ov.id} ("${ov.text || "custom_canvas"}") failed sandbox validation (${sandboxCheck.reason}) and will not execute.`,
        fix_directive: isSyntaxErr
          ? `Fix the syntax error in ${ov.id}'s render_code or replace it with a built-in MOGRT via add_or_update_motion_template.`
          : `Rewrite ${ov.id} using valid pure Canvas2D drawing / fx.* helpers with no host globals or dynamic code evaluation, or use add_or_update_motion_template.`,
      });
      continue;
    }

    // 0b. Deterministic strict-mode runtime signature check — exact parity with customCanvasRunner.ts!
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      new Function(
        "ctx",
        "w",
        "h",
        "t",
        "dur",
        "p",
        "accent",
        "fx",
        SANDBOX_KEY_GUARD_PARAM,
        ...SANDBOX_SHADOWED_GLOBALS,
        `"use strict";\n${sandboxCheck.code}`
      );
    } catch (syntaxErr) {
      const errMsg = syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr);
      issues.push({
        severity: "critical",
        timestamp_sec: midT,
        axis: "graphics_craft",
        observation: `Overlay ${ov.id} ("${ov.text || "custom_canvas"}") has invalid JavaScript syntax (${errMsg}) and renders completely blank.`,
        fix_directive: `Fix the syntax error in ${ov.id}'s render_code or replace it with a built-in MOGRT via add_or_update_motion_template.`,
      });
      continue;
    }

    // 1. Shadow state leak: non-zero shadowOffsetY/X + shadowColor set, then shadowBlur=0 without clearing shadowColor/offset!
    const setsNonZeroShadowOffset =
      /shadowOffset[XY]\s*=\s*(?!0\b)[^;,\n]+/.test(code);
    const setsShadowColor =
      /shadowColor\s*=\s*['"](?!transparent|none|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))[^'"]+['"]/.test(
        code
      );
    const zerosBlurOnly =
      /shadowBlur\s*=\s*0\b/.test(code) &&
      !/shadowOffsetY\s*=\s*0\b/.test(code);
    const drawsAfterShadow =
      /fillText\s*\(|strokeText\s*\(/.test(code);

    if (setsNonZeroShadowOffset && setsShadowColor && zerosBlurOnly && drawsAfterShadow) {
      issues.push({
        severity: "critical",
        timestamp_sec: midT,
        axis: "typography",
        observation: `Overlay ${ov.id} ("${ov.text || "custom_canvas"}") leaks ctx.shadowColor & ctx.shadowOffsetY after shadowBlur=0, causing sharp double-ghosted text and pins.`,
        fix_directive: `Rewrite ${ov.id} using OpenVideo's built-in state-isolated fx.* helper (e.g. fx.mapRoute / fx.photoCard / fx.kineticTitle) OR wrap every shadow in ctx.save()/ctx.restore() and explicitly reset shadowColor='transparent', shadowOffsetX=0, shadowOffsetY=0, shadowBlur=0 before drawing text.`,
      });
    }

    // 2. Non-deterministic Math.random() causes flickering frames during export
    if (/\bMath\.random\s*\(/.test(code)) {
      issues.push({
        severity: "high",
        timestamp_sec: midT,
        axis: "motion_flow",
        observation: `Overlay ${ov.id} ("${ov.text || "custom_canvas"}") uses Math.random(), which flickers unpredictably between preview and 1080p export.`,
        fix_directive: `Replace Math.random() in ${ov.id} with deterministic sin/cos hashing or built-in fx.vfx("particles", t, ...).`,
      });
    }

    // 3. Unbalanced ctx.save() / ctx.restore() can corrupt subsequent overlays
    const saves = (code.match(/\bctx\.save\s*\(\s*\)/g) ?? []).length;
    const restores = (code.match(/\bctx\.restore\s*\(\s*\)/g) ?? []).length;
    if (saves !== restores) {
      issues.push({
        severity: "high",
        timestamp_sec: midT,
        axis: "graphics_craft",
        observation: `Overlay ${ov.id} has unbalanced ctx.save() (${saves}) vs ctx.restore() (${restores}), risking leaked canvas state.`,
        fix_directive: `Balance every ctx.save() with a matching ctx.restore() inside ${ov.id}.`,
      });
    }

    // 4. Aesthetic anti-pattern: heavy cartoon strokeText outlines (thick black stroke around text)
    if (/\bstrokeText\s*\(/.test(code) && /lineWidth\s*=\s*(?:[4-9]|\d{2,}|Math\.max\(\s*[4-9])/.test(code)) {
      issues.push({
        severity: "high",
        timestamp_sec: midT,
        axis: "typography",
        observation: `Overlay ${ov.id} ("${ov.text || "custom_canvas"}") uses a thick cartoon strokeText outline instead of soft cinema drop shadow or fx.wordCaption().`,
        fix_directive: `Replace thick strokeText in ${ov.id} with fx.wordCaption(...) or soft shadowColor/shadowBlur typography.`,
      });
    }

    // 5. Aesthetic anti-pattern: hand-rolled caption loop instead of versioned fx.wordCaption()
    if (
      (ov.id.startsWith("cap_") || (ov.subtext || "").startsWith("caption:")) &&
      !/fx\.wordCaption\s*\(/.test(code)
    ) {
      issues.push({
        severity: "high",
        timestamp_sec: midT,
        axis: "typography",
        observation: `Caption ${ov.id} uses frozen hand-rolled Canvas2D code instead of the versioned fx.wordCaption() primitive.`,
        fix_directive: `Replace ${ov.id} render_code with fx.wordCaption(words, t, dur, { style: "clean" }).`,
      });
    }

    // 5b. Microscopic raw canvas font sizes (<16px) outside source credits
    if (
      !/fx\.sourceCredit\s*\(/.test(code) &&
      !/^(?:credit|cr\d+)/i.test(ov.id) &&
      /ctx\.font\s*=\s*['"`][^'"`]*\b(?:[89]|1[0-5])px\b/.test(code)
    ) {
      issues.push({
        severity: "high",
        timestamp_sec: midT,
        axis: "typography",
        observation: `Overlay ${ov.id} ("${ov.text || "custom_canvas"}") draws microscopic <16px text that becomes unreadable on 1080p/mobile playback.`,
        fix_directive: `Increase font sizes in ${ov.id} to >=24px for badges/labels and >=36px for headings, or use built-in fx.* helpers.`,
      });
    }
  }

  // 6. Scene-vs-Caption Boundary & Tail Sync Check: flag graphic scene switches that jump mid-sentence
  // OR end far earlier than the real voiceover/subtitle track (classic sign of unwarped planned timing!).
  const subOverlays = timeline.overlays.filter(isSubtitleOverlay);
  if (subOverlays.length >= 2) {
    const sceneCards = timeline.overlays.filter(isHeroSceneOverlay);
    for (const sc of sceneCards) {
      if (sc.timeline_start < 1.5) continue;
      const splitSub = subOverlays.find(
        (sub) =>
          sc.timeline_start > sub.timeline_start + 0.8 &&
          sc.timeline_start < sub.timeline_start + sub.duration - 0.8
      );
      if (splitSub) {
        issues.push({
          severity: "high",
          timestamp_sec: Math.round(sc.timeline_start * 100) / 100,
          axis: "motion_flow",
          observation: `Scene "${sc.text || sc.id}" jumps on screen at ${sc.timeline_start.toFixed(1)}s right in the middle of spoken caption "${splitSub.text.slice(0, 26)}" (${splitSub.timeline_start.toFixed(1)}s..${(splitSub.timeline_start + splitSub.duration).toFixed(1)}s).`,
          fix_directive: `Align "${sc.id}" timeline_start (and previous scene end) to a clean sentence boundary (${(splitSub.timeline_start + splitSub.duration).toFixed(1)}s or ${splitSub.timeline_start.toFixed(1)}s) so graphics stay synced with narration.`,
        });
      }
    }

    if (sceneCards.length >= 2) {
      const maxSceneEnd = Math.max(...sceneCards.map((s) => s.timeline_start + s.duration));
      const maxSubEnd = Math.max(...subOverlays.map((s) => s.timeline_start + s.duration));
      if (maxSubEnd - maxSceneEnd > 2.5) {
        issues.push({
          severity: "critical",
          timestamp_sec: Math.round(maxSceneEnd * 100) / 100,
          axis: "prompt_fidelity",
          observation: `Graphic scenes end at ${maxSceneEnd.toFixed(1)}s while spoken captions run until ${maxSubEnd.toFixed(1)}s (${(maxSubEnd - maxSceneEnd).toFixed(1)}s drift — scenes jump ahead of voiceover!).`,
          fix_directive: `Re-map every hero graphic overlay's timeline_start and duration to match its corresponding spoken subtitle cue range across 0.0s..${maxSubEnd.toFixed(1)}s without moving locked subtitles.`,
        });
      }
    }
  }

  return issues;
}

const SOURCED_BROLL_TAGS = new Set([
  "sourced",
  "broll",
  "youtube",
  "pexels",
  "pixabay",
  "wikimedia",
  "stock",
]);

export function isSourcedBrollAsset(asset: MediaAsset | undefined): boolean {
  if (!asset || asset.kind !== "video") return false;
  if (asset.attribution?.source) return true;
  return (asset.signals.tags ?? []).some((t) => SOURCED_BROLL_TAGS.has(t.toLowerCase()));
}

export function hasDetectedSpeech(asset: MediaAsset | undefined): boolean {
  if (!asset) return false;
  return (
    (asset.signals.speech_segments?.length ?? 0) > 0 ||
    Boolean(asset.signals.transcript && asset.signals.transcript.trim().length > 0)
  );
}

/**
 * Compact audio-mix ledger passed to the Reviewer so it is never "deaf" to overlapping
 * B-roll music, unducked BGM under voiceover, or unintended embedded clip audio.
 */
export function buildAudioMixSummary(timeline: Timeline, assets: MediaAsset[]): string {
  const lines: string[] = [];
  for (const au of timeline.audio_clips) {
    const asset = assetById(assets, au.asset_id);
    const trackMuted = Boolean(timeline.track_states?.[`A${au.track}`]?.muted);
    lines.push(
      `- A${au.track} ${au.id} "${asset?.filename ?? au.asset_id}" [${au.timeline_start.toFixed(1)}s..${(
        au.timeline_start + au.duration
      ).toFixed(1)}s] vol=${Math.round(au.volume * 100)}% fade=${(au.fade_in || 0).toFixed(1)}s/${(au.fade_out || 0).toFixed(1)}s duck=${au.duck_under_speech ? "on" : "off"}${
        asset?.signals.bgm_has_vocals ? " [VOCAL_BGM]" : ""
      }${asset?.signals.audio_mood ? ` mood=${asset.signals.audio_mood}` : ""}${
        trackMuted ? " [TRACK MUTED]" : ""
      }`
    );
  }
  const unmutedVideoClips = timeline.video_clips
    .filter((c) => {
      if (c.is_adjustment_layer || c.volume <= 0.05) return false;
      if (timeline.track_states?.[`V${c.track}`]?.muted) return false;
      const asset = assetById(assets, c.asset_id);
      return Boolean(asset && asset.kind === "video" && asset.has_audio);
    })
    .sort((a, b) => a.timeline_start - b.timeline_start);
  if (unmutedVideoClips.length > 0) {
    lines.push("Unmuted embedded video clip audio:");
    for (const c of unmutedVideoClips) {
      const asset = assetById(assets, c.asset_id);
      const kindTag = isSourcedBrollAsset(asset)
        ? "SOURCED B-ROLL"
        : hasDetectedSpeech(asset)
        ? "speech"
        : "ambient/no-speech";
      lines.push(
        `- V${c.track} ${c.id} "${asset?.filename ?? c.asset_id}" [${c.timeline_start.toFixed(1)}s..${(
          c.timeline_start + c.duration
        ).toFixed(1)}s] vol=${Math.round(c.volume * 100)}% (${kindTag})`
      );
    }
  }
  return lines.join("\n");
}

/**
 * Deterministic Audio Mix Defect Linter:
 * 1) Catches unmuted sourced stock/YouTube B-roll (or loud non-speech V1/V2 clips) clashing with A2 BGM or A1 VO.
 * 2) Catches A2 BGM overlapping A1 VO with duck_under_speech=false and high volume.
 */
export function auditAudioMix(timeline: Timeline, assets: MediaAsset[]): VisualCritiqueIssue[] {
  const issues: VisualCritiqueIssue[] = [];
  const activeAudio = timeline.audio_clips.filter(
    (au) => au.volume > 0.05 && !timeline.track_states?.[`A${au.track}`]?.muted
  );
  const bgmClips = activeAudio.filter((au) => au.track === 2);
  const voClips = activeAudio.filter((au) => {
    if (au.track !== 1) return false;
    const asset = assetById(assets, au.asset_id);
    return asset?.kind !== "video";
  });

  const overlapsAny = (
    list: Timeline["audio_clips"],
    start: number,
    end: number
  ): boolean =>
    list.some((au) => au.timeline_start < end - 0.1 && au.timeline_start + au.duration > start + 0.1);

  if (bgmClips.length > 0 || voClips.length > 0) {
    const clashingSourced: Array<{ id: string; start: number; vol: number }> = [];
    const clashingAmbient: Array<{ id: string; start: number; vol: number }> = [];

    for (const c of timeline.video_clips) {
      if (c.is_adjustment_layer || c.volume <= 0.25) continue;
      if (timeline.track_states?.[`V${c.track}`]?.muted) continue;
      const asset = assetById(assets, c.asset_id);
      if (!asset || asset.kind !== "video" || !asset.has_audio) continue;
      if (hasDetectedSpeech(asset)) continue;
      const cStart = c.timeline_start;
      const cEnd = c.timeline_start + c.duration;
      if (!overlapsAny(bgmClips, cStart, cEnd) && !overlapsAny(voClips, cStart, cEnd)) continue;

      if (isSourcedBrollAsset(asset)) {
        clashingSourced.push({ id: c.id, start: cStart, vol: c.volume });
      } else if (c.volume > 0.45) {
        clashingAmbient.push({ id: c.id, start: cStart, vol: c.volume });
      }
    }

    if (clashingSourced.length > 0) {
      const sampleIds = clashingSourced.slice(0, 6).map((c) => c.id).join(", ");
      const more = clashingSourced.length > 6 ? ` (+${clashingSourced.length - 6} more)` : "";
      const loudCount = clashingSourced.filter((c) => c.vol >= 0.5).length;
      issues.push({
        severity: loudCount >= 2 ? "critical" : "high",
        timestamp_sec: Math.round(clashingSourced[0]!.start * 100) / 100,
        axis: "audio_mix",
        observation: `${clashingSourced.length} unmuted sourced B-roll clip${
          clashingSourced.length === 1 ? "" : "s"
        } (${sampleIds}${more}) play embedded audio/music on top of your soundtrack/voiceover.`,
        fix_directive: `Set volume: 0 via edit_video_clips (batch_update with filter="sourced_broll") on ${sampleIds}${more} so baked-in audio never clashes with A2 BGM or A1 VO.`,
      });
    } else if (clashingAmbient.length > 0) {
      const sampleIds = clashingAmbient.slice(0, 5).map((c) => c.id).join(", ");
      issues.push({
        severity: "high",
        timestamp_sec: Math.round(clashingAmbient[0]!.start * 100) / 100,
        axis: "audio_mix",
        observation: `Loud non-speech clip audio (${sampleIds}) competes with A2 BGM / A1 voiceover.`,
        fix_directive: `Mute (volume: 0) or lower non-speech B-roll clips (${sampleIds}) to <= 0.18 ambient level so the soundtrack and voiceover stay clean.`,
      });
    }
  }

  // 2. Dual-speech collision: A1 VO talking simultaneously on top of an unmuted talking-head V1/V2 clip!
  if (voClips.length > 0) {
    const dualSpeech = timeline.video_clips.filter((c) => {
      if (c.is_adjustment_layer || c.volume <= 0.25) return false;
      if (timeline.track_states?.[`V${c.track}`]?.muted) return false;
      const asset = assetById(assets, c.asset_id);
      if (!asset || asset.kind !== "video" || !asset.has_audio) return false;
      if (!hasDetectedSpeech(asset) && asset.signals.audio_class !== "speech") return false;
      return overlapsAny(voClips, c.timeline_start, c.timeline_start + c.duration);
    });
    if (dualSpeech.length > 0) {
      const ids = dualSpeech.slice(0, 4).map((c) => c.id).join(", ");
      issues.push({
        severity: "critical",
        timestamp_sec: Math.round(dualSpeech[0]!.timeline_start * 100) / 100,
        axis: "audio_mix",
        observation: `Dual speech collision: A1 voiceover talks directly over unmuted spoken dialogue on V${dualSpeech[0]!.track} (${ids}).`,
        fix_directive: `Mute (${ids}) or shift A1 voiceover so two voices never talk simultaneously.`,
      });
    }
  }

  if (voClips.length > 0 && bgmClips.length > 0) {
    const unducked = bgmClips.filter(
      (bgm) =>
        bgm.duck_under_speech === false &&
        bgm.volume > 0.45 &&
        overlapsAny(voClips, bgm.timeline_start, bgm.timeline_start + bgm.duration)
    );
    if (unducked.length > 0) {
      const ids = unducked.map((b) => b.id).join(", ");
      issues.push({
        severity: "high",
        timestamp_sec: Math.round(unducked[0]!.timeline_start * 100) / 100,
        axis: "audio_mix",
        observation: `Background music (${ids}) overlaps A1 voiceover at high volume with duck_under_speech disabled.`,
        fix_directive: `Enable duck_under_speech: true (or lower volume <= 0.35) on ${ids} via edit_audio_and_style so voiceover stays crisp.`,
      });
    }
    const vocalBgm = bgmClips.filter((bgm) => {
      const asset = assetById(assets, bgm.asset_id);
      return (
        asset?.signals.bgm_has_vocals === true &&
        bgm.volume > 0.28 &&
        overlapsAny(voClips, bgm.timeline_start, bgm.timeline_start + bgm.duration)
      );
    });
    if (vocalBgm.length > 0) {
      issues.push({
        severity: "high",
        timestamp_sec: Math.round(vocalBgm[0]!.timeline_start * 100) / 100,
        axis: "audio_mix",
        observation: `Vocal-heavy BGM (${vocalBgm[0]!.id}) plays under A1 narration, risking lyrics clashing with spoken voiceover.`,
        fix_directive: `Swap to an instrumental BGM track or lower ${vocalBgm[0]!.id} volume <= 0.22 with duck_under_speech: true.`,
      });
    }
  }

  // 3. Abrupt BGM segment joins (0s fade between sequential A2 music clips) & mid-video dead-silence voids
  const sortedBgm = bgmClips.slice().sort((a, b) => a.timeline_start - b.timeline_start);
  for (let i = 1; i < sortedBgm.length; i++) {
    const prev = sortedBgm[i - 1]!;
    const cur = sortedBgm[i]!;
    const gap = cur.timeline_start - (prev.timeline_start + prev.duration);
    if (Math.abs(gap) <= 0.5 && (prev.fade_out || 0) < 0.15 && (cur.fade_in || 0) < 0.15) {
      issues.push({
        severity: "high",
        timestamp_sec: Math.round(cur.timeline_start * 100) / 100,
        axis: "audio_mix",
        observation: `Abrupt music splice between ${prev.id} and ${cur.id} at ${cur.timeline_start.toFixed(1)}s with 0s fade-out/fade-in.`,
        fix_directive: `Add fade_out: 0.6 on ${prev.id} and fade_in: 0.5 on ${cur.id} via edit_audio_and_style for a smooth musical bridge.`,
      });
      break;
    }
  }

  const totalDur = timelineDuration(timeline);
  if (totalDur >= 8 && activeAudio.length > 0) {
    const intervals = [
      ...activeAudio.map((a) => [a.timeline_start, a.timeline_start + a.duration] as [number, number]),
      ...timeline.video_clips
        .filter((c) => !c.is_adjustment_layer && c.volume > 0.15 && !timeline.track_states?.[`V${c.track}`]?.muted && assetById(assets, c.asset_id)?.has_audio)
        .map((c) => [c.timeline_start, c.timeline_start + c.duration] as [number, number]),
    ].sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [s, e] of intervals) {
      if (merged.length === 0 || s > merged[merged.length - 1]![1]) {
        merged.push([s, e]);
      } else {
        merged[merged.length - 1]![1] = Math.max(merged[merged.length - 1]![1], e);
      }
    }
    for (let i = 1; i < merged.length; i++) {
      const voidStart = merged[i - 1]![1];
      const voidEnd = merged[i]![0];
      if (voidEnd - voidStart >= 2.5) {
        issues.push({
          severity: "high",
          timestamp_sec: Math.round(voidStart * 100) / 100,
          axis: "audio_mix",
          observation: `${(voidEnd - voidStart).toFixed(1)}s dead-silence void from ${voidStart.toFixed(1)}s to ${voidEnd.toFixed(1)}s where all audio drops out.`,
          fix_directive: `Extend A2 BGM or bridge the audio gap across ${voidStart.toFixed(1)}s..${voidEnd.toFixed(1)}s via edit_audio_and_style.`,
        });
        break;
      }
    }
  }

  return issues;
}

/**
 * Closed-Loop Visual Critic (inspired by Renderer-in-the-Loop / ManimAgent / FrontierCutBench).
 * Inspects ACTUAL composited frames rendered by CutGraph's live Canvas2D + WebGL2 engine
 * across 5 concrete studio-craft dimensions and outputs pixel-grounded fix directives.
 */
export async function critiqueRenderedFrames(
  cfg: OpenAiConfig,
  project: Project,
  timeline: Timeline,
  frames: RenderedFrameSample[],
  userIntent?: string,
  pass = 1,
  signal?: AbortSignal,
  contactSheetDataUrl?: string,
  projectMemory?: string,
  reviewVideoDataUrl?: string
): Promise<VisualReviewReport> {
  if (frames.length === 0) {
    return {
      pass,
      overall_score: 80,
      verdict: "ship",
      subscores: {
        typography: 80,
        composition: 80,
        graphics_craft: 80,
        motion_flow: 80,
        prompt_fidelity: 80,
      },
      summary: "No rendered frames were available for visual inspection.",
      strengths: [],
      issues: [],
      sampled_frames: [],
    };
  }

  // Prefer dedicated visionModel when configured (matching agent.ts & resourceScout.ts)
  const criticCfg: OpenAiConfig = {
    ...cfg,
    model: cfg.visionModel || cfg.model || "",
  };

  const activeSubtitleAt = (ts: number): string => {
    const sub = timeline.overlays.find(
      (o) =>
        isSubtitleOverlay(o) &&
        ts >= o.timeline_start &&
        ts <= o.timeline_start + o.duration
    );
    return sub?.text ? ` | Active Caption: "${sub.text.slice(0, 44)}"` : "";
  };

  const frameLegend = frames
    .map(
      (f, i) =>
        `Panel #${i + 1}: "${f.label}" at t=${f.timestamp_sec.toFixed(1)}s${activeSubtitleAt(f.timestamp_sec)}`
    )
    .join(" | ");

  const overlaySummary = timeline.overlays
    .map(
      (o) =>
        `${o.id} [${o.kind}] "${o.text}" (${o.timeline_start.toFixed(1)}s..${(
          o.timeline_start + o.duration
        ).toFixed(1)}s${o.render_code ? `, custom_canvas ${o.render_code.length} chars` : ""})`
    )
    .join("\n");

  const deadStillFrames = frames.filter(
    (fr) => typeof fr.motion_delta === "number" && fr.motion_delta < 0.8
  );
  const frameMotionIssues: VisualCritiqueIssue[] = [];
  if (deadStillFrames.length >= 2) {
    const first = deadStillFrames[0]!;
    frameMotionIssues.push({
      severity: "polish",
      timestamp_sec: first.timestamp_sec,
      axis: "motion_flow",
      observation: `${deadStillFrames.length} sampled scenes (including "${first.label}" at ${first.timestamp_sec.toFixed(1)}s) show near-zero pixel change over +0.55s (delta ${first.motion_delta!.toFixed(2)}/255).`,
      fix_directive: `Evaluate against the user's requested style: if the brief calls for kinetic energy rather than deliberate calm/editorial reading holds, tighten scene pacing or let subjects/typography continue evolving across each beat in a way that fits the concept.`,
    });
  }

  const staticIssues = [
    ...auditCustomCanvasCode(timeline),
    ...auditAudioMix(timeline, project.assets),
    ...auditEditorialPacingAndOverlays(timeline, project.assets),
    ...frameMotionIssues,
  ];
  const staticAlertBlock =
    staticIssues.length > 0
      ? `\nSTATIC CODE, PACING & AUDIO MIX AUDIT ALERTS (CONFIRMED BUGS — MUST BE PENALIZED & FIXED):\n${staticIssues
          .map((s) => `- [${s.severity.toUpperCase()} · ${s.axis} @ ${s.timestamp_sec}s] ${s.observation}`)
          .join("\n")}\n`
      : "";

  const editorialFlowSummary = buildEditorialFlowSummary(timeline, project.assets);
  const editorialFlowBlock = editorialFlowSummary
    ? `\nEDITORIAL SHOT LIST & PACING FLOW (CHECK RHYTHM, SHOT VARIETY, TRANSITIONS, ORIENTATION & BEAT SYNC!):\n${editorialFlowSummary}\n`
    : "";

  const audioMixSummary = buildAudioMixSummary(timeline, project.assets);
  const audioMixBlock = audioMixSummary
    ? `\nAUDIO MIX LEDGER (CHECK FOR CLASHING B-ROLL AUDIO, DUAL SPEECH, DEAD SILENCE, ABRUPT SPLICES OR UNDUCKED MUSIC!):\n${audioMixSummary}\n`
    : "";

  const alignmentSummary = buildSceneCaptionAlignmentSummary(timeline, project.assets);
  const alignmentBlock = alignmentSummary
    ? `\nVISUAL ↔ CAPTION ALIGNMENT MAP (CHECK EVERY GRAPHIC OR V1 SHOT AGAINST ITS SPOKEN CAPTIONS!):\n${alignmentSummary}\n`
    : "";

  const memoryBlock = projectMemory?.trim()
    ? `\nPROJECT MEMORY (PERSISTENT CREATIVE RULES FOR THIS PROJECT):\n${projectMemory.trim().slice(0, 2400)}\n`
    : "";

  const gridLabel = frames.length <= 4 ? "2x2" : frames.length <= 6 ? "3x2" : "3x3";
  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `You are a Ruthless Art Director, Motion Designer, Sound Designer & Lead Film Editor reviewing ACTUAL RENDERED OUTPUT FRAMES plus the full Shot-Flow and Audio Mix ledgers of a video edited in OpenVideo.
Judge against studio-grade broadcast craft FOR THE USER'S REQUESTED GENRE & MOOD (whether motion-design showcase, product commercial, creator/social edit, music montage, tutorial, or documentary) — NEVER force one genre's aesthetic onto another, NEVER grade leniently, and ONLY emit actionable in-NLE fixes (never complain about inherent camera quality the editor cannot reshoot)!

PROJECT: "${project.name}" (${timeline.width}×${timeline.height} @ ${timeline.fps}fps, look=${timeline.color_look || "natural"})
USER INTENT: ${userIntent || "Cinema-grade, polished, visually engaging video cut"}
PANELS IN ${gridLabel} CONTACT SHEET (left-to-right, top-to-bottom): ${frameLegend}
ACTIVE OVERLAYS: ${overlaySummary || "(none)"}${editorialFlowBlock}${audioMixBlock}${alignmentBlock}${memoryBlock}${staticAlertBlock}

NON-GENERATIVE CONSTRAINT: OpenVideo NEVER generates AI images or AI video. Every fix_directive MUST use the user's real Media Bin footage + deterministic programmatic Canvas2D graphics (\`fx.*\` or clean custom Canvas2D), FFmpeg motion/color/transitions, audio mix controls, or layout adjustments — never suggest generating new AI artwork or stock photos.

STRICT FAILURE-MODE CHECKLIST (penalize heavily if ANY appear):
1. Ghosted / Double-Rendered / Broken Text or Shapes (CRITICAL): ANY double-drawn text, sharp colored shadow-clone offset below/beside text or icons (from leaked ctx.shadowOffsetY/shadowColor), literal "undefined"/"NaN", smeared/overlapping labels, or clipped pill text -> IMMEDIATELY mark severity "critical" on typography (<50) and verdict "refine"!
2. Overdraw / Additive Blowout: overlapping glowing trails, particles, or beacons clipping into harsh unreadable blobs -> mark severity "critical" on graphics_craft (<65).
3. Texture / Map Pixelation, Clumsy Graphics, or Unnecessary Opaque Backdrops: blurry low-res maps, crude unbalanced shapes, OR opaque backdrops completely covering real V1 user footage when a translucent backdropDim veil would keep the B-roll alive -> mark severity "high" on graphics_craft (<74). (Do NOT penalize bespoke custom Canvas2D art or bold palettes when they are well-crafted and fit the user's brief!)
4. Subject Collision or Weak Visual Hierarchy: text colliding with focal subjects, messy clashing outlines/strokes that hurt readability, cramped layouts, or unclear focal point -> mark severity "high" on typography/composition (<70).
5. Lifeless Progression or Broken Editorial Pacing: monotonous identical shot/scene durations, abrupt disconnected cuts when continuity is expected, unintentional dead holds where the brief calls for kinetic motion, gimmicky transition spam, or text disappearing too fast to read -> mark severity "high" on motion_flow (<68) & pacing_flow (<70), verdict "refine". (Do NOT penalize clean solid/minimalist backgrounds or deliberate reading holds when they fit the user's aesthetic!)
6. Visual / Narration Desync (CRITICAL): Compare visible subtitles & the VISUAL ↔ CAPTION ALIGNMENT MAP against both graphics AND V1 footage! If narration talks about one subject/chapter while the visual already jumped ahead or shows an unrelated clip -> IMMEDIATELY mark severity "critical" on prompt_fidelity (<55) & pacing_flow (<55), verdict "refine", and specify the exact clip/overlay timing or swap needed!
7. Undersized Micro-Typography & Hollow Oversized Cards (HIGH): Inspect EVERY badge, step number, axis label, and diagram card! Tiny speck-sized numbers or huge mostly-empty boxes (>65% dead space) -> mark severity "high" on typography (<70) & composition (<72), verdict "refine".
8. Poor Page Harmony, Watermarks, or Low Legibility (HIGH): Penalize low-contrast text over busy footage without a scrim, truncated words, mismatched language placeholders (e.g. English defaults on non-English slides), uncoordinated palettes, or stock watermarks visible in any panel -> mark severity "high" on composition/typography (<72), verdict "refine".
9. Audio Mix, Continuity & Balance (HIGH/CRITICAL): Check the AUDIO MIX LEDGER! Penalize unmuted sourced B-roll clashing with BGM/VO, dual simultaneous speech, vocal BGM clashing with narration, unducked music under VO, abrupt 0s music splices, or >2.5s dead-silence voids -> score audio_mix (<65) and prescribe exact edit_video_clips / edit_audio_and_style fixes!

Score 7 axes (0-100):
- "typography": razor-sharp crispness (ZERO ghosted text!), effortless legibility, strong contrast, readable sizes, safe margins (if purely visual cut without text, score >= 88)
- "composition": overall visual harmony (视觉协调), balanced proportions & breathing room, cohesive color palette between footage and graphics, focal clarity, zero watermarks or clutter
- "graphics_craft": cinema lighting & color grade, sharp detail, bold hero scale, clean vector motion design
- "motion_flow": cross-panel visual progression, smooth animation & camera motion
- "pacing_flow": shot rhythm, cut cadence, shot-scale variety, restrained transitions, beat alignment, comfortable reading speed
- "audio_mix": clean BGM/VO balance, muted B-roll hygiene, smooth fades/bridges, zero dual-speech or dead-silence voids (if intentionally silent cut with 0 audio tracks, score >= 85)
- "prompt_fidelity": how impressively the rendered output delivers the user's creative vision

Keep strings concise (<20 words each, max 4 issues, max 3 strengths) so the JSON is crisp and complete.
Return ONLY raw valid JSON (no markdown fences):
{"subscores":{"typography":88,"composition":85,"graphics_craft":82,"motion_flow":84,"pacing_flow":84,"audio_mix":86,"prompt_fidelity":86},"overall_score":85,"verdict":"refine","summary":"Concise 1-sentence verdict.","strengths":["Strength 1","Strength 2"],"issues":[{"severity":"high","timestamp_sec":2.1,"axis":"graphics_craft","observation":"Specific flaw seen in panel","fix_directive":"Specific actionable fix"}]}`,
    },
  ];

  const baseParts = [...parts];
  if (contactSheetDataUrl) {
    baseParts.push({
      type: "image_url",
      image_url: { url: contactSheetDataUrl, detail: cfg.visionDetail ?? "high" },
    });
  } else {
    for (const frame of frames) {
      baseParts.push({
        type: "text",
        text: `Frame ${frame.label} at t=${frame.timestamp_sec.toFixed(1)}s:`,
      });
      baseParts.push({
        type: "image_url",
        image_url: { url: frame.data_url, detail: cfg.visionDetail ?? "high" },
      });
    }
  }

  // Optional native Video+Audio critique mode (for video-capable models like Gemini 2.5):
  // attaches a lightweight rendered review proxy alongside the contact sheet so the Critic
  // can directly watch motion fluidity, transitions, and listen to audio balance — with
  // automatic fallback to contact-sheet-only if the model rejects `video_url`.
  const fullParts: ChatContentPart[] = reviewVideoDataUrl
    ? [
        ...baseParts,
        {
          type: "text",
          text: "Attached rendered review proxy clip (inspect motion smoothness, transition timing, and real audio mix directly):",
        },
        {
          type: "video_url",
          video_url: { url: reviewVideoDataUrl },
        },
      ]
    : baseParts;

  type RawCritique = {
    subscores?: Partial<CraftSubscores>;
    overall_score?: number;
    verdict?: string;
    summary?: string;
    strengths?: string[];
    issues?: Array<Partial<VisualCritiqueIssue>>;
  };

  let raw: RawCritique;
  try {
    raw = await chatCompletionJson<RawCritique>(
      criticCfg,
      [{ role: "user", content: fullParts }],
      { maxTokens: 3200, signal }
    );
  } catch (firstErr) {
    if (signal?.aborted || !reviewVideoDataUrl) throw firstErr;
    // Graceful fallback: if video_url was attached and rejected, retry with contact sheet only
    raw = await chatCompletionJson<RawCritique>(
      criticCfg,
      [{ role: "user", content: baseParts }],
      { maxTokens: 3200, signal }
    );
  }

  const subscores: CraftSubscores = {
    typography: clampScore(raw.subscores?.typography, 80),
    composition: clampScore(raw.subscores?.composition, 80),
    graphics_craft: clampScore(raw.subscores?.graphics_craft, 78),
    motion_flow: clampScore(raw.subscores?.motion_flow, 80),
    pacing_flow: clampScore(raw.subscores?.pacing_flow, clampScore(raw.subscores?.motion_flow, 80)),
    audio_mix: clampScore(raw.subscores?.audio_mix, 85),
    prompt_fidelity: clampScore(raw.subscores?.prompt_fidelity, 80),
  };

  const weighted = Math.round(
    subscores.graphics_craft * 0.21 +
      subscores.composition * 0.18 +
      subscores.typography * 0.14 +
      subscores.motion_flow * 0.12 +
      (subscores.pacing_flow ?? 80) * 0.12 +
      (subscores.audio_mix ?? 85) * 0.11 +
      subscores.prompt_fidelity * 0.12
  );
  const overall_score = clampScore(raw.overall_score ?? weighted, weighted);

  const validAxes = new Set<keyof CraftSubscores>([
    "typography",
    "composition",
    "graphics_craft",
    "motion_flow",
    "pacing_flow",
    "audio_mix",
    "prompt_fidelity",
  ]);
  const vlmIssues: VisualCritiqueIssue[] = (raw.issues ?? [])
    .filter((i) => i && typeof i.observation === "string" && i.observation.trim().length > 0)
    .slice(0, 5)
    .map((i) => ({
      severity:
        i.severity === "critical" || i.severity === "high" || i.severity === "polish"
          ? i.severity
          : "high",
      timestamp_sec: Number.isFinite(Number(i.timestamp_sec))
        ? Number(i.timestamp_sec)
        : frames[0]!.timestamp_sec,
      axis: validAxes.has(i.axis as keyof CraftSubscores)
        ? (i.axis as keyof CraftSubscores)
        : "graphics_craft",
      observation: String(i.observation).trim(),
      fix_directive: String(i.fix_directive || "Improve visual clarity and polish.").trim(),
    }));

  // Non-starving merge: preserve top deterministic static alerts AND VLM visual findings so static alerts never drown out visual critique!
  const sevRank = (s: VisualCritiqueIssue["severity"]) => (s === "critical" ? 0 : s === "high" ? 1 : 2);
  const sortedStatic = staticIssues.slice().sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
  const mergedIssues: VisualCritiqueIssue[] = [];
  const pushUnique = (iss: VisualCritiqueIssue) => {
    const dup = mergedIssues.some(
      (e) => e.axis === iss.axis && Math.abs(e.timestamp_sec - iss.timestamp_sec) <= 1.2
    );
    if (!dup) mergedIssues.push(iss);
  };
  for (const s of sortedStatic.slice(0, 3)) pushUnique(s);
  for (const v of vlmIssues) {
    if (mergedIssues.length >= 6) break;
    pushUnique(v);
  }
  for (const s of sortedStatic.slice(3)) {
    if (mergedIssues.length >= 6) break;
    pushUnique(s);
  }
  const issues = mergedIssues;
  const hasCriticalStatic = staticIssues.some((s) => s.severity === "critical");
  if (hasCriticalStatic) {
    const hasTypoStatic = staticIssues.some((s) => s.severity === "critical" && s.axis === "typography");
    const hasSyncStatic = staticIssues.some(
      (s) => s.severity === "critical" && (s.axis === "prompt_fidelity" || s.axis === "motion_flow" || s.axis === "pacing_flow")
    );
    const hasAudioStatic = staticIssues.some((s) => s.severity === "critical" && s.axis === "audio_mix");
    if (hasTypoStatic) {
      subscores.typography = Math.min(subscores.typography, 52);
      subscores.graphics_craft = Math.min(subscores.graphics_craft, 58);
    }
    if (hasSyncStatic) {
      subscores.prompt_fidelity = Math.min(subscores.prompt_fidelity, 54);
      subscores.motion_flow = Math.min(subscores.motion_flow, 54);
      if (typeof subscores.pacing_flow === "number") {
        subscores.pacing_flow = Math.min(subscores.pacing_flow, 54);
      }
    }
    if (hasAudioStatic && typeof subscores.audio_mix === "number") {
      subscores.audio_mix = Math.min(subscores.audio_mix, 48);
    }
  }
  const adjustedOverall = hasCriticalStatic ? Math.min(overall_score, 62) : overall_score;

  const hasSevere = issues.some((i) => i.severity === "critical" || i.severity === "high");
  const verdict: "ship" | "refine" =
    adjustedOverall >= 88 && !hasSevere && raw.verdict !== "refine" ? "ship" : "refine";

  return {
    pass,
    overall_score: adjustedOverall,
    verdict,
    subscores,
    summary:
      hasCriticalStatic
        ? `${sortedStatic[0]!.observation}`
        : typeof raw.summary === "string" && raw.summary.trim()
        ? raw.summary.trim()
        : `Visual Craft Score: ${adjustedOverall}/100.`,
    strengths: Array.isArray(raw.strengths)
      ? raw.strengths.map(String).filter(Boolean).slice(0, 4)
      : [],
    issues,
    sampled_frames: frames,
  };
}

/**
 * Convert a VisualReviewReport into a razor-sharp "Semantic Gradient" revision prompt
 * for the Director Agent's autonomous refinement pass.
 */
export function buildRefinementInstruction(
  originalInstruction: string,
  report: VisualReviewReport
): string {
  const issueLines = report.issues
    .map(
      (iss, idx) =>
        `${idx + 1}. [${iss.severity.toUpperCase()} · ${iss.axis} @ ${iss.timestamp_sec.toFixed(
          1
        )}s] Observed: ${iss.observation}\n   FIX DIRECTIVE: ${iss.fix_directive}`
    )
    .join("\n");

  const keepLines =
    report.strengths.length > 0
      ? `\nPRESERVE THESE STRENGTHS:\n- ${report.strengths.join("\n- ")}`
      : "";

  return `VISUAL SELF-REFINEMENT PASS (Pass ${report.pass} scored ${report.overall_score}/100).
ORIGINAL USER REQUEST: ${originalInstruction}

I rendered your Pass ${report.pass} cut and inspected the actual output pixels (attached below). Fix EVERY issue listed below while keeping unchanged clip IDs stable:
${issueLines || "- Elevate visual craft, contrast, depth, shading, and animation fluidity to broadcast quality."}
${keepLines}

TIMING & SYNC LOCK: Voiceover audio and synced subtitle timestamps are LOCKED — NEVER shift subtitle cues or shorten total video duration below the final spoken caption. When fixing any graphic/caption mismatch, update each hero graphic overlay's timeline_start and duration so it starts and ends cleanly on its matching spoken subtitle boundaries.

For "custom_canvas" overlays, match the aesthetic of the user's request — use typed templates / \`fx.*\` helpers for clean standard charts, chapters, maps, or UI mockups, and keep bespoke Canvas2D craft razor-sharp when the prompt calls for custom motion design. When real footage exists on V1, let B-roll breathe underneath infographics via translucent backdropDim instead of opaque backgrounds. Always isolate custom shadows inside ctx.save()/ctx.restore() and reset shadowColor='transparent', shadowOffsetX=0, shadowOffsetY=0, shadowBlur=0 so text & shapes stay crisp with ZERO ghosting, aiming for 90+/100 on Pass ${
    report.pass + 1
  }!`;
}

/**
 * Classifies whether a timeline diff represents a fresh assembly or a major visual edit
 * (warranting automatic Visual Self-Review under the default `major_only` policy) versus
 * a small incremental tweak (where the user can invoke `/review` on demand via the composer suggestion).
 */
export function isMajorVisualEdit(baseTimeline: Timeline, diff: TimelineDiff): boolean {
  if (!diff.hunks || diff.hunks.length === 0) return false;

  const isVisualHunk = (h: TimelineDiff["hunks"][number]): boolean => {
    if (h.kind === "add_clip" || h.kind === "remove_clip") return true;
    if (h.kind === "add_overlay") {
      if (h.after_overlay && isSubtitleOverlay(h.after_overlay)) return false;
      return true;
    }
    if (h.kind === "remove_overlay") {
      const prevOv = baseTimeline.overlays.find((o) => o.id === h.target_id);
      if (prevOv && isSubtitleOverlay(prevOv)) return false;
      return true;
    }
    if (h.kind === "modify_clip") {
      if (!h.before_clip || !h.after_clip) return true;
      const { volume: _bVol, ...bVis } = h.before_clip;
      const { volume: _aVol, ...aVis } = h.after_clip;
      return JSON.stringify(bVis) !== JSON.stringify(aVis);
    }
    if (h.kind === "modify_style") {
      const s = h.after_style;
      if (!s) return false;
      return (
        (s.width !== undefined && s.width !== baseTimeline.width) ||
        (s.height !== undefined && s.height !== baseTimeline.height) ||
        (s.color_look !== undefined && s.color_look !== baseTimeline.color_look) ||
        (s.lut_preset !== undefined && (s.lut_preset || "none") !== (baseTimeline.lut_preset || "none")) ||
        (s.lut_path !== undefined && (s.lut_path || "") !== (baseTimeline.lut_path || "")) ||
        (s.letterbox !== undefined && Boolean(s.letterbox) !== Boolean(baseTimeline.letterbox)) ||
        (s.vignette !== undefined && Boolean(s.vignette) !== Boolean(baseTimeline.vignette)) ||
        (s.film_grain !== undefined && Math.abs((s.film_grain || 0) - (baseTimeline.film_grain || 0)) > 0.01) ||
        (s.chapter_bar !== undefined && Boolean(s.chapter_bar) !== Boolean(baseTimeline.chapter_bar))
      );
    }
    return false;
  };

  const visualHunks = diff.hunks.filter(isVisualHunk);
  if (visualHunks.length === 0) return false;

  const baseV1Count = baseTimeline.video_clips.filter((c) => c.track === 1 && !c.is_adjustment_layer).length;
  const baseHeroOverlayCount = baseTimeline.overlays.filter((o) => !isSubtitleOverlay(o)).length;
  const baseVisualCount = baseV1Count + baseHeroOverlayCount;

  // 1. Fresh build from an empty timeline
  if (baseVisualCount === 0) {
    return visualHunks.some((h) => h.kind === "add_clip" || h.kind === "add_overlay");
  }

  // 2. Multi-scene / multi-clip structural rewrite (>= 3 visual hunks or >= 2 custom_canvas additions)
  if (visualHunks.length >= 3) return true;
  const addedHeroCanvasCount = visualHunks.filter(
    (h) => h.kind === "add_overlay" && h.after_overlay?.kind === "custom_canvas"
  ).length;
  if (addedHeroCanvasCount >= 2) return true;

  // 3. Touches >= 40% of existing visual elements when there are at least 2 visual items
  if (baseVisualCount >= 2 && visualHunks.length / baseVisualCount >= 0.4 && visualHunks.length >= 2) {
    return true;
  }

  return false;
}
