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

  // If the timeline is a multi-scene animated explainer (2+ custom_canvas scenes), inspect EVERY act!
  if (customOverlays.length >= 2) {
    const picks = customOverlays.slice(0, 4);
    return picks.map((ov, idx) => ({
      timeSec: clampT(ov.timeline_start + ov.duration * 0.62),
      label: ov.text?.trim() ? `Scene ${idx + 1}: ${ov.text.trim().slice(0, 22)}` : `Scene ${idx + 1}`,
    }));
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

  const frameLegend = frames
    .map((f, i) => `Panel #${i + 1}: "${f.label}" at t=${f.timestamp_sec.toFixed(1)}s`)
    .join(" | ");

  const overlaySummary = timeline.overlays
    .map(
      (o) =>
        `${o.id} [${o.kind}] "${o.text}" (${o.timeline_start.toFixed(1)}s..${(
          o.timeline_start + o.duration
        ).toFixed(1)}s${o.render_code ? `, custom_canvas ${o.render_code.length} chars` : ""})`
    )
    .join("\n");

  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `You are a Ruthless Cinema Art Director & VFX Supervisor reviewing ACTUAL RENDERED OUTPUT FRAMES of a video edited in OpenVideo.
Judge against Apple Keynote / Spotify Wrapped / National Geographic documentary broadcast quality — NEVER grade leniently!

PROJECT: "${project.name}" (${timeline.width}×${timeline.height} @ ${timeline.fps}fps, look=${timeline.color_look || "natural"})
USER INTENT: ${userIntent || "Cinema-grade, polished, visually engaging video cut"}
PANELS IN 2x2 CONTACT SHEET (left-to-right, top-to-bottom): ${frameLegend}
ACTIVE OVERLAYS: ${overlaySummary || "(none)"}

STRICT FAILURE-MODE CHECKLIST (penalize heavily if ANY appear):
1. Overdraw / Additive Blowout: overlapping glowing trails, particles, or beacons clipping into harsh white/yellow blobs -> mark severity "critical" on graphics_craft (<65).
2. Texture / Map Pixelation on Zoom: blurry low-res map terrain, blocky sprites, or flat plastic shading -> mark severity "high" on graphics_craft (<72).
3. Garish / Cartoonish Palette: overly saturated bright green/royal-blue graphics instead of moody, desaturated cinema obsidian/deep-slate contrast -> mark severity "high".
4. HUD / Subject Collision or Weak Hierarchy: text colliding with focal subjects, cramped bottom cards, or generic uniform typography lacking display personality -> mark severity "high" on typography/composition.
5. Static / Lifeless Progression: minimal visual evolution across Panels #1 -> #4 -> mark severity "high" on motion_flow.

Score 5 axes (0-100):
- "typography": contrast, expressive editorial hierarchy, legibility, safe margins, zero clipping/overlap (NOTE: if the user requested purely visual effects/creatures/equalizers without text, score typography >= 88 and do NOT demand unwanted text!)
- "composition": balance, focal clarity, negative space, clean upper/lower separation, zero HUD clutter
- "graphics_craft": cinema lighting & color grade, sharp detail, bold hero scale (penalize tiny <5% specks or faint invisible ripples!), zero additive blowout, realistic proportions & paths
- "motion_flow": cross-panel progression (#1 -> #2 -> #3 -> #4), smooth animation & pacing
- "prompt_fidelity": how impressively the rendered output delivers the user's vision

Keep strings concise (<18 words each, max 3 issues, max 3 strengths) so the JSON is crisp and complete.
Return ONLY raw valid JSON (no markdown fences):
{"subscores":{"typography":88,"composition":85,"graphics_craft":82,"motion_flow":84,"prompt_fidelity":86},"overall_score":85,"verdict":"refine","summary":"Concise 1-sentence verdict.","strengths":["Strength 1","Strength 2"],"issues":[{"severity":"high","timestamp_sec":2.1,"axis":"graphics_craft","observation":"Specific flaw seen in panel","fix_directive":"Specific actionable fix"}]}`,
    },
  ];

  if (contactSheetDataUrl) {
    parts.push({
      type: "image_url",
      image_url: { url: contactSheetDataUrl, detail: "auto" },
    });
  } else {
    for (const frame of frames) {
      parts.push({
        type: "text",
        text: `Frame ${frame.label} at t=${frame.timestamp_sec.toFixed(1)}s:`,
      });
      parts.push({
        type: "image_url",
        image_url: { url: frame.data_url, detail: "auto" },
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
  const issues: VisualCritiqueIssue[] = (raw.issues ?? [])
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

  const hasSevere = issues.some((i) => i.severity === "critical" || i.severity === "high");
  const verdict: "ship" | "refine" =
    overall_score >= 88 && !hasSevere && raw.verdict !== "refine" ? "ship" : "refine";

  return {
    pass,
    overall_score,
    verdict,
    subscores,
    summary:
      typeof raw.summary === "string" && raw.summary.trim()
        ? raw.summary.trim()
        : `Visual Craft Score: ${overall_score}/100.`,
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

If this edit uses a "custom_canvas" overlay, UPGRADE its "render_code" substantially — add rich multi-layer shading, specular highlights, atmospheric rim glow, soft shadows, refined silhouette anatomy/proportions, smooth organic easing, and balanced composition so Pass ${
    report.pass + 1
  } scores 90+/100!`;
}
