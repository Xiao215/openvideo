import { chatCompletionJson, type ChatContentPart } from "./openaiClient";
import { timelineDuration } from "./diffUtils";
import type {
  CraftSubscores,
  OpenAiConfig,
  Project,
  RenderedFrameSample,
  Timeline,
  TimelineDiff,
  VisualCritiqueIssue,
  VisualReviewReport,
} from "./types";

export interface InspectionMoment {
  timeSec: number;
  label: string;
}

/**
 * Pick 4 strategic timestamps to render and visually inspect.
 * - If a recent diff added/edited a `custom_canvas` or kinetic overlay, samples 4 moments
 *   spanning that overlay so the VLM critic sees true temporal motion progression (t0 -> t1 -> t2 -> t3).
 * - If the timeline features a 3D scene (e.g. Travel Globe), inspects Intro, Early Journey, Mid Flight, and Outro.
 * - Otherwise inspects Hook, Early/Graphic beat, Mid Peak, and Closing shot.
 */
export function pickInspectionTimestamps(
  timeline: Timeline,
  project?: Project | null,
  diff?: TimelineDiff | null
): InspectionMoment[] {
  const total = Math.max(0.5, timelineDuration(timeline));
  const clampT = (t: number) =>
    Math.round(Math.max(0.1, Math.min(total - 0.1, t)) * 100) / 100;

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
    const isSubtitleOnly = (o: Timeline["overlays"][number]) =>
      /fx\.subtitleBar\s*\(/.test(o.render_code ?? "") &&
      !/fx\.(chapterCard|comparisonBars|processFlow|tacticalMap|mapRoute|dataChart|diagonalSplit|photoStack|kineticTitle|metricCallout|bentoGrid|flowDiagram|scaleCompare|quoteStrips)\s*\(/.test(
        o.render_code ?? ""
      );
    const isCreditOrScrim = (o: Timeline["overlays"][number]) =>
      (/fx\.sourceCredit\s*\(/.test(o.render_code ?? "") &&
        !/fx\.(chapterCard|comparisonBars|processFlow|tacticalMap|mapRoute|dataChart|diagonalSplit|photoStack|kineticTitle|metricCallout|bentoGrid|flowDiagram|scaleCompare|quoteStrips)\s*\(/.test(
          o.render_code ?? ""
        )) ||
      /^(?:credit|cr\d+|scrim|素材来源|字幕底部渐变)/i.test(`${o.id} ${o.text || ""}`);
    const isStinger = (o: Timeline["overlays"][number]) =>
      o.duration < 1.3 || /fx\.stinger\s*\(/.test(o.render_code ?? "") || /burn|stinger|wipe|flash/i.test(o.text ?? "");
    const isFullAmbient = (o: Timeline["overlays"][number]) =>
      o.duration >= total * 0.8 &&
      !/fx\.(paperBg|auroraBg|mapRoute|tacticalMap|dataChart|bentoGrid|browserWindow|photoStack|chapterCard|diagonalSplit|comparisonBars|processFlow|flowDiagram)\s*\(/.test(
        o.render_code ?? ""
      );

    const heroCards = customOverlays.filter(
      (o) => !isSubtitleOnly(o) && !isCreditOrScrim(o) && !isStinger(o) && !isFullAmbient(o)
    );
    const ambientOvs = customOverlays.filter(
      (o) => !isSubtitleOnly(o) && !isCreditOrScrim(o) && !isStinger(o) && isFullAmbient(o)
    );
    const stingerOvs = customOverlays.filter((o) => isStinger(o));

    // Spread 4 inspection slots evenly across ALL hero scenes (e.g. Scene 1, 2, 3, 4 across the full video!)
    const prioritized: Array<{ ov: Timeline["overlays"][number]; frac: number }> = [];
    if (heroCards.length <= 4) {
      for (const ov of heroCards) {
        prioritized.push({ ov, frac: 0.58 });
      }
    } else {
      const pickedIndices = new Set<number>([
        0,
        Math.floor((heroCards.length - 1) / 3),
        Math.floor(((heroCards.length - 1) * 2) / 3),
        heroCards.length - 1,
      ]);
      for (const idx of Array.from(pickedIndices).sort((a, b) => a - b)) {
        prioritized.push({ ov: heroCards[idx]!, frac: 0.58 });
      }
    }
    if (prioritized.length < 4 && stingerOvs.length > 0) {
      prioritized.push({ ov: stingerOvs[0]!, frac: 0.5 });
    }
    if (prioritized.length < 4 && ambientOvs.length > 0) {
      prioritized.push({ ov: ambientOvs[0]!, frac: 0.25 });
    }
    prioritized.sort((a, b) => a.ov.timeline_start - b.ov.timeline_start);

    // Deduplicate overlapping overlay midpoints so all 4 review panels inspect genuinely distinct moments!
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
      if (deduped.length >= 4) break;
    }

    // Backfill any remaining slots (up to 4) with well-spaced moments across the full timeline
    if (deduped.length < 4 && total >= 3) {
      const fallbacks: Array<[number, string]> = [
        [clampT(Math.min(1.2, total * 0.08)), "Opening Hook"],
        [clampT(total * 0.36), "Early Beat"],
        [clampT(total * 0.66), "Mid Peak"],
        [clampT(total * 0.9), "Closing Beat"],
      ];
      for (const [ft, flabel] of fallbacks) {
        if (deduped.length >= 4) break;
        if (deduped.some((m) => Math.abs(m.timeSec - ft) < 0.9)) continue;
        deduped.push({ timeSec: ft, label: flabel });
      }
      deduped.sort((a, b) => a.timeSec - b.timeSec);
    }

    return deduped;
  }

  const focusOverlay =
    timeline.overlays.find((o) => changedOverlayIds.has(o.id) && o.kind === "custom_canvas") ??
    timeline.overlays.find((o) => changedOverlayIds.has(o.id)) ??
    customOverlays[customOverlays.length - 1];

  if (focusOverlay && focusOverlay.duration >= 0.8) {
    const s = focusOverlay.timeline_start;
    const d = focusOverlay.duration;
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

  // 3. General timeline: sample Hook, Early Graphic/Transition, Mid Peak, Closing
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
  }

  // 6. Scene-vs-Caption Boundary Sync Check: flag graphic scene switches that jump mid-sentence!
  const subOverlays = timeline.overlays.filter(
    (o) =>
      o.kind === "subtitle" ||
      (o.kind === "custom_canvas" &&
        /fx\.subtitleBar\s*\(/.test(o.render_code ?? "") &&
        !/fx\.(chapterCard|comparisonBars|processFlow|tacticalMap|mapRoute|dataChart|bentoGrid|flowDiagram)\s*\(/.test(
          o.render_code ?? ""
        ))
  );
  if (subOverlays.length >= 2) {
    const sceneCards = timeline.overlays.filter(
      (o) =>
        o.kind === "custom_canvas" &&
        o.duration >= 2.5 &&
        o.timeline_start >= 1.5 &&
        !/fx\.subtitleBar\s*\(/.test(o.render_code ?? "") &&
        !/fx\.sourceCredit\s*\(/.test(o.render_code ?? "")
    );
    for (const sc of sceneCards) {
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
  contactSheetDataUrl?: string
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

  // Use the flagship Director model (e.g. Claude Sonnet) for high-craft visual judgment & reliable JSON!
  const criticCfg: OpenAiConfig = {
    ...cfg,
    model: cfg.model || cfg.visionModel || "sonnet",
  };

  const activeSubtitleAt = (ts: number): string => {
    const sub = timeline.overlays.find(
      (o) =>
        (o.kind === "subtitle" || /fx\.subtitleBar\s*\(/.test(o.render_code ?? "")) &&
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

  const staticIssues = auditCustomCanvasCode(timeline);
  const staticAlertBlock =
    staticIssues.length > 0
      ? `\nSTATIC CANVAS2D CODE AUDIT ALERTS (CONFIRMED BUGS — MUST BE PENALIZED & FIXED):\n${staticIssues
          .map((s) => `- [${s.severity.toUpperCase()} @ ${s.timestamp_sec}s] ${s.observation}`)
          .join("\n")}\n`
      : "";

  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `You are a Ruthless Cinema Art Director & VFX Supervisor reviewing ACTUAL RENDERED OUTPUT FRAMES of a video edited in OpenVideo.
Judge against Apple Keynote / Spotify Wrapped / National Geographic documentary broadcast quality — NEVER grade leniently!

PROJECT: "${project.name}" (${timeline.width}×${timeline.height} @ ${timeline.fps}fps, look=${timeline.color_look || "natural"})
USER INTENT: ${userIntent || "Cinema-grade, polished, visually engaging video cut"}
PANELS IN 2x2 CONTACT SHEET (left-to-right, top-to-bottom): ${frameLegend}
ACTIVE OVERLAYS: ${overlaySummary || "(none)"}${staticAlertBlock}

NON-GENERATIVE CONSTRAINT: OpenVideo NEVER generates AI images or AI video. Every fix_directive MUST use the user's real Media Bin footage + deterministic programmatic Canvas2D \`fx.*\` helpers, FFmpeg motion/color/transitions, or layout adjustments — never suggest generating new AI artwork or stock photos.

STRICT FAILURE-MODE CHECKLIST (penalize heavily if ANY appear):
1. Ghosted / Double-Rendered / Blurred Text or Shapes (CRITICAL): ANY double-drawn text, sharp colored shadow-clone offset below/beside text or icons/pins (from leaked ctx.shadowOffsetY/shadowColor), smeared/overlapping labels, or clipped PiP pill text -> IMMEDIATELY mark severity "critical" on typography (<50) and verdict "refine"!
2. Overdraw / Additive Blowout: overlapping glowing trails, particles, or beacons clipping into harsh white/yellow blobs -> mark severity "critical" on graphics_craft (<65).
3. Texture / Map Pixelation, Cheap Gradients, or Unnecessary Opaque Backdrops: blurry low-res terrain, dated glossy cylinder gradients, awkward hand-coded cards/charts/splits when built-in fx.* helpers exist, OR opaque fx.paperBg/fx.auroraBg completely covering real user footage when a translucent backdropDim veil would keep the B-roll alive -> mark severity "high" on graphics_craft (<74).
4. HUD / Subject Collision, Cartoon Outlines, or Weak Hierarchy: text colliding with focal subjects, chunky highlighter rectangles behind individual words, thick cartoon black strokes around letters, loud neon card outlines, or cramped bottom cards -> mark severity "high" on typography/composition (<70).
5. Static / Lifeless Progression: minimal visual evolution across Panels #1 -> #4 -> mark severity "high" on motion_flow.
6. Caption / Narration vs. On-Screen Graphic Desync (CRITICAL): Compare the visible subtitle text (and Active Caption in the panel legend) against the chart/map/slide shown in that exact panel! If the caption is still talking about the PREVIOUS section (e.g. citing GDP percentages while the slide already jumped to "Three Solutions") OR talking about the NEXT section before the graphic appears -> IMMEDIATELY mark severity "critical" on prompt_fidelity (<55) & motion_flow (<55), verdict "refine", and specify the exact overlay timeline_start/duration adjustment needed to lock graphics to the matching caption cues!

Score 5 axes (0-100):
- "typography": razor-sharp crispness (ZERO double/ghosted text or hard drop-shadow bleed!), contrast, editorial hierarchy, legibility, safe margins, zero clipping/overlap (NOTE: if the user requested purely visual effects/creatures/equalizers without text, score typography >= 88 and do NOT demand unwanted text!)
- "composition": balance, focal clarity, negative space, clean upper/lower separation, zero HUD clutter
- "graphics_craft": cinema lighting & color grade, sharp detail, bold hero scale (penalize tiny <5% specks or faint invisible ripples!), zero additive blowout, clean vector pins/icons (ZERO double-ring shadow clones!)
- "motion_flow": cross-panel progression (#1 -> #2 -> #3 -> #4), smooth animation & pacing
- "prompt_fidelity": how impressively the rendered output delivers the user's vision

Keep strings concise (<20 words each, max 4 issues, max 3 strengths) so the JSON is crisp and complete.
Return ONLY raw valid JSON (no markdown fences):
{"subscores":{"typography":88,"composition":85,"graphics_craft":82,"motion_flow":84,"prompt_fidelity":86},"overall_score":85,"verdict":"refine","summary":"Concise 1-sentence verdict.","strengths":["Strength 1","Strength 2"],"issues":[{"severity":"high","timestamp_sec":2.1,"axis":"graphics_craft","observation":"Specific flaw seen in panel","fix_directive":"Specific actionable fix"}]}`,
    },
  ];

  if (contactSheetDataUrl) {
    parts.push({
      type: "image_url",
      image_url: { url: contactSheetDataUrl, detail: cfg.visionDetail ?? "high" },
    });
  } else {
    for (const frame of frames) {
      parts.push({
        type: "text",
        text: `Frame ${frame.label} at t=${frame.timestamp_sec.toFixed(1)}s:`,
      });
      parts.push({
        type: "image_url",
        image_url: { url: frame.data_url, detail: cfg.visionDetail ?? "high" },
      });
    }
  }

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
      [{ role: "user", content: parts }],
      { maxTokens: 3200, signal }
    );
  } catch (firstErr) {
    if (signal?.aborted) throw firstErr;
    // One clean automatic retry (handles occasional cli-bridge empty response)
    raw = await chatCompletionJson<RawCritique>(
      criticCfg,
      [{ role: "user", content: parts }],
      { maxTokens: 3200, signal }
    );
  }

  const subscores: CraftSubscores = {
    typography: clampScore(raw.subscores?.typography, 80),
    composition: clampScore(raw.subscores?.composition, 80),
    graphics_craft: clampScore(raw.subscores?.graphics_craft, 78),
    motion_flow: clampScore(raw.subscores?.motion_flow, 80),
    prompt_fidelity: clampScore(raw.subscores?.prompt_fidelity, 80),
  };

  const weighted = Math.round(
    subscores.graphics_craft * 0.28 +
      subscores.composition * 0.22 +
      subscores.typography * 0.18 +
      subscores.motion_flow * 0.16 +
      subscores.prompt_fidelity * 0.16
  );
  const overall_score = clampScore(raw.overall_score ?? weighted, weighted);

  const validAxes = new Set<keyof CraftSubscores>([
    "typography",
    "composition",
    "graphics_craft",
    "motion_flow",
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

  // Merge deterministic static Canvas2D code-audit issues first so VLM can never overlook shadow leaks or state bugs!
  const issues: VisualCritiqueIssue[] = [...staticIssues, ...vlmIssues].slice(0, 5);
  const hasCriticalStatic = staticIssues.some((s) => s.severity === "critical");
  if (hasCriticalStatic) {
    subscores.typography = Math.min(subscores.typography, 52);
    subscores.graphics_craft = Math.min(subscores.graphics_craft, 58);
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
        ? `${staticIssues[0]!.observation}`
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

If this edit uses "custom_canvas" overlays, PREFER OpenVideo's built-in state-isolated fx.* helpers (fx.chapterCard, fx.diagonalSplit, fx.comparisonBars, fx.processFlow, fx.mapRoute, fx.stinger, fx.vfx, fx.photoStack, fx.browserWindow, fx.terminalCard, fx.bentoGrid, fx.kineticTitle, fx.wordCaption, fx.wordPop, fx.dataChart) instead of hand-rolling raw ctx.shadowOffsetY/ctx.arc boilerplate! When real footage exists on V1, keep B-roll alive underneath infographics via backdropDim instead of opaque fx.paperBg/fx.auroraBg. If writing any custom ctx shadows, ALWAYS wrap them in ctx.save()/ctx.restore() and reset shadowColor='transparent', shadowOffsetX=0, shadowOffsetY=0, shadowBlur=0 so text & icons stay razor-sharp with ZERO ghosted double-rendering, aiming for 90+/100 on Pass ${
    report.pass + 1
  }!`;
}
