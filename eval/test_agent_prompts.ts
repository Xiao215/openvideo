import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  applyInlineRangeEdit,
  commitDiffToProject,
  resolveAllHunks,
  timelineDuration,
  type OpenAiConfig,
  type Project,
  type SpatialPin,
  type TimeRange,
  type Timeline,
} from "../packages/shared/src/index.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_BIN = path.join(ROOT, "target/release/video-cli");
const TRACE_OUT = path.join(ROOT, "eval/output/agent_traces.json");

const AI_CFG: OpenAiConfig = {
  baseUrl: "http://127.0.0.1:8787/v1",
  apiKey: "",
  model: "sonnet",
  visionModel: "haiku",
  timeoutMs: 120_000,
};

interface TestCase {
  id: string;
  name: string;
  projectDir: string;
  prompt: string;
  range?: TimeRange;
  pin?: SpatialPin | null;
  check: (proj: Project, proposed: Timeline, hunks: number) => string[];
}

function loadProj(projectDir: string): Project {
  const raw = fs.readFileSync(path.join(projectDir, "project.json"), "utf8");
  return JSON.parse(raw) as Project;
}

function runRustLint(proj: Project, proposed: Timeline, tag: string): { score: number; passed: boolean; issues: unknown[] } {
  const tmpDir = path.join(ROOT, "eval/output", `_tmp_trace_${tag}.vproj`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const copy: Project = {
    ...proj,
    project_dir: tmpDir,
    branches: { ...proj.branches, [proj.active_branch]: proposed },
    pending_diff: null,
  };
  fs.writeFileSync(path.join(tmpDir, "project.json"), JSON.stringify(copy, null, 2));
  const out = execFileSync(CLI_BIN, ["lint", "--project", tmpDir], { encoding: "utf8" });
  const jsonStart = out.indexOf("{");
  const parsed = JSON.parse(out.slice(jsonStart));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return parsed;
}

const CASES: TestCase[] = [
  {
    id: "p1_noir_pacing",
    name: "Pacing + Noir B&W Style + Title",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Make the whole video punchier (~1.6s cuts), switch to Noir B&W look with 2.39:1 letterbox and film grain, and add a bold 'TORONTO NOIR' title.",
    check: (_proj, tl) => {
      const errs: string[] = [];
      if (tl.color_look !== "noir_bw") errs.push(`Expected color_look=noir_bw, got ${tl.color_look}`);
      if (!tl.letterbox) errs.push("Expected letterbox=true");
      if ((tl.film_grain ?? 0) < 0.05) errs.push(`Expected film_grain>0.05, got ${tl.film_grain}`);
      const v1 = tl.video_clips.filter((c) => c.track === 1);
      const avg = v1.reduce((s, c) => s + c.duration, 0) / Math.max(1, v1.length);
      if (avg > 2.2) errs.push(`Expected punchy avg duration <=2.2s, got ${avg.toFixed(2)}s`);
      const hasTitle = tl.overlays.some((o) => o.text.toUpperCase().includes("TORONTO NOIR"));
      if (!hasTitle) errs.push("Missing 'TORONTO NOIR' title overlay");
      return errs;
    },
  },
  {
    id: "p2_pin_zoom_typewriter",
    name: "Inline Range Cmd+K + Spatial Pin Zoom",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Zoom onto the yellow chair at the pinned spot and add a typewriter lower-third callout 'LAKEFRONT BENCH'.",
    range: { start: 5.0, end: 11.0 },
    pin: { x: 0.82, y: 0.8, time: 6.5 },
    check: (_proj, tl) => {
      const errs: string[] = [];
      const clipAtPin = tl.video_clips.find(
        (c) => c.track === 1 && 6.5 >= c.timeline_start && 6.5 <= c.timeline_start + c.duration
      );
      if (!clipAtPin) {
        errs.push("No clip found at t=6.5s");
      } else {
        if (clipAtPin.motion.end_scale < 1.25)
          errs.push(`Expected zoom end_scale>=1.25, got ${clipAtPin.motion.end_scale}`);
        if (clipAtPin.motion.end_x < 0.68)
          errs.push(`Expected end_x near 0.82 (>=0.68), got ${clipAtPin.motion.end_x}`);
      }
      const ov = tl.overlays.find((o) => o.text.toUpperCase().includes("LAKEFRONT BENCH"));
      if (!ov) errs.push("Missing 'LAKEFRONT BENCH' overlay");
      else if (ov.animation !== "typewriter")
        errs.push(`Expected animation=typewriter, got ${ov.animation}`);
      return errs;
    },
  },
  {
    id: "p3_programmatic_graphics",
    name: "Stat Counter + Kinetic Lower-Third + Chapter Bar",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Add an animated stat counter '28 MOMENTS · 1 DAY' at 0:08 and a kinetic lower-third 'WATERFRONT SUNSET' at 0:16, plus enable the chapter progress bar.",
    check: (_proj, tl) => {
      const errs: string[] = [];
      const stat = tl.overlays.find(
        (o) => o.kind === "stat_counter" && o.text.includes("28")
      );
      if (!stat) errs.push("Missing stat_counter overlay containing '28'");
      const lt = tl.overlays.find(
        (o) =>
          o.kind === "lower_third" &&
          o.text.toUpperCase().includes("WATERFRONT SUNSET")
      );
      if (!lt) errs.push("Missing lower_third overlay 'WATERFRONT SUNSET'");
      if (!tl.chapter_bar) errs.push("Expected chapter_bar=true");
      return errs;
    },
  },
  {
    id: "p4_vertical_short",
    name: "9:16 Vertical Short Adaptation (15s, 6 shots)",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Turn this into a snappy 15-second 9:16 vertical short keeping only the top 6 most dramatic shots.",
    check: (_proj, tl) => {
      const errs: string[] = [];
      if (tl.width !== 1080 || tl.height !== 1920)
        errs.push(`Expected 1080x1920, got ${tl.width}x${tl.height}`);
      const v1 = tl.video_clips.filter((c) => c.track === 1);
      if (v1.length < 5 || v1.length > 7)
        errs.push(`Expected 5..7 shots, got ${v1.length}`);
      const dur = timelineDuration(tl);
      if (dur < 11 || dur > 19) errs.push(`Expected ~15s (11..19s), got ${dur.toFixed(1)}s`);
      const dangling = tl.overlays.filter((o) => o.timeline_start >= dur);
      if (dangling.length > 0) errs.push(`Found ${dangling.length} dangling overlays past end`);
      return errs;
    },
  },
  {
    id: "p5_icml_spotlight_speed",
    name: "ICML Demo: Spotlight Box + Intro Speedup",
    projectDir: path.join(ROOT, "eval/output/icml_demo.vproj"),
    prompt:
      "Add a spotlight box around the theorem equation at (0.48, 0.48) from 0:11 to 0:15 labeled 'THEOREM 1' and speed up the opening intro clip to 1.4x.",
    check: (_proj, tl) => {
      const errs: string[] = [];
      const spot = tl.overlays.find(
        (o) =>
          o.kind === "spotlight" &&
          Math.abs(o.x - 0.48) <= 0.15 &&
          Math.abs(o.y - 0.48) <= 0.15 &&
          Math.abs(o.timeline_start - 11) <= 2
      );
      if (!spot) errs.push("Missing spotlight overlay near (0.48,0.48) at ~11s");
      const first = tl.video_clips.find((c) => c.track === 1);
      if (!first || first.speed < 1.3 || first.speed > 1.6)
        errs.push(`Expected first clip speed ~1.4x, got ${first?.speed}`);
      return errs;
    },
  },
  {
    id: "p6_narrative_reorder",
    name: "Narrative Reorder: Night Hook + Dip-to-Black Flashback",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Open with the Toronto Night aerial skyline video first as a mystery hook, then transition with a dip-to-black into the autumn daytime photos.",
    check: (proj, tl) => {
      const errs: string[] = [];
      const nightAsset = proj.assets.find((a) => {
        const lower = a.filename.toLowerCase();
        return lower.includes("toronto") && lower.includes("night");
      });
      const v1 = tl.video_clips.filter((c) => c.track === 1);
      if (!nightAsset) {
        errs.push("Test fixture missing Toronto Night asset");
      } else if (v1[0]?.asset_id !== nightAsset.id) {
        errs.push(
          `Expected first clip to be Toronto Night (${nightAsset.id}), got ${v1[0]?.asset_id} (${v1[0]?.label})`
        );
      }
      const firstDayIdx = v1.findIndex((c) => c.asset_id !== nightAsset?.id);
      if (firstDayIdx < 1 || v1[firstDayIdx]?.transition_in !== "dip_black") {
        errs.push(
          `Expected first daytime clip (#${firstDayIdx}) transition_in=dip_black, got ${v1[firstDayIdx]?.transition_in}`
        );
      }
      return errs;
    },
  },
  {
    id: "p7_vector_callout",
    name: "Vector Callout Pointer + Leader Line",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Add a glowing vector callout pointer at (0.35, 0.42) from 0:04 to 0:08 reading 'CN TOWER' with subtext '553M OBSERVATION DECK' in amber (#f5b642).",
    check: (_proj, tl) => {
      const errs: string[] = [];
      const co = tl.overlays.find(
        (o) => o.kind === "callout" && o.text.toUpperCase().includes("CN TOWER")
      );
      if (!co) errs.push("Missing callout overlay 'CN TOWER'");
      else {
        if (Math.abs(co.x - 0.35) > 0.12 || Math.abs(co.y - 0.42) > 0.12)
          errs.push(`Callout position (${co.x}, ${co.y}) far from (0.35, 0.42)`);
        if (!co.subtext || !co.subtext.includes("553"))
          errs.push(`Expected subtext containing '553', got ${co.subtext}`);
      }
      return errs;
    },
  },
  {
    id: "p8_creator_subtitles",
    name: "Pro Creator Subtitle Pills Across Story Arc",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Add 3 crisp creator-style subtitle pills synced across the opening, middle, and finale narrating the day-to-night journey.",
    check: (_proj, tl) => {
      const errs: string[] = [];
      const subs = tl.overlays.filter((o) => o.kind === "subtitle");
      if (subs.length < 3) errs.push(`Expected >=3 subtitle overlays, got ${subs.length}`);
      return errs;
    },
  },
  {
    id: "p9_v2_pip_and_grade",
    name: "V2 Picture-in-Picture B-Roll + Per-Clip Color Grade",
    projectDir: path.join(ROOT, "eval/output/showcase_mixed.vproj"),
    prompt:
      "Layer the Toronto Night aerial video as a V2 picture-in-picture cutaway (track 2) from 0:05 to 0:09 over the daytime clips, and warm up the first clip slightly (+0.08 brightness, 1.15 saturation).",
    check: (_proj, tl) => {
      const errs: string[] = [];
      const v2 = tl.video_clips.filter((c) => c.track === 2);
      if (v2.length === 0) errs.push("Missing V2 (track=2) PiP clip");
      const first = tl.video_clips.find((c) => c.track === 1);
      if (!first || (first.color.brightness < 0.03 && first.color.saturation < 1.08)) {
        errs.push(
          `Expected first clip color lift, got brightness=${first?.color.brightness}, sat=${first?.color.saturation}`
        );
      }
      return errs;
    },
  },
];

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith("--only="))?.split("=")[1];
  const activeCases = onlyArg ? CASES.filter((c) => c.id === onlyArg) : CASES;
  console.log(`\n🎬 CutGraph ${onlyArg ? `Single-Case (${onlyArg})` : "10-Prompt"} Live Agent Stress-Test (model=${AI_CFG.model} @ ${AI_CFG.baseUrl})\n`);
  const traces: Array<Record<string, unknown>> = [];
  let passedCount = 0;

  for (const tc of activeCases) {
    const proj = loadProj(tc.projectDir);
    const base = proj.branches[proj.active_branch]!;
    const range = tc.range ?? { start: 0, end: timelineDuration(base) };
    const t0 = Date.now();
    console.log(`▶ [${tc.id}] ${tc.name}...`);
    try {
      const res = await applyInlineRangeEdit(AI_CFG, proj, tc.prompt, range, tc.pin ?? null);
      const elapsedMs = Date.now() - t0;

      // Also verify commitDiffToProject round-trip!
      const committedProj = commitDiffToProject({
        ...proj,
        pending_diff: resolveAllHunks(res.diff, "accepted"),
      });
      const committedTl = committedProj.branches[committedProj.active_branch]!;

      const failures = tc.check(proj, committedTl, res.diff.hunks.length);
      const lint = runRustLint(proj, committedTl, tc.id);
      const ok = failures.length === 0;
      if (ok) passedCount++;

      console.log(
        `  ${ok ? "✅ PASS" : "❌ FAIL"} (${(elapsedMs / 1000).toFixed(1)}s | hunks=${res.diff.hunks.length} | lint=${lint.score}/100 | clips=${committedTl.video_clips.length} | overlays=${committedTl.overlays.length})`
      );
      console.log(`  Reply: ${res.reply}`);
      if (!ok) {
        for (const f of failures) console.log(`    ↳ ${f}`);
      }

      traces.push({
        id: tc.id,
        name: tc.name,
        prompt: tc.prompt,
        range,
        pin: tc.pin ?? null,
        ok,
        elapsedMs,
        reply: res.reply,
        hunkCount: res.diff.hunks.length,
        hunkKinds: res.diff.hunks.map((h) => `${h.kind}: ${h.summary}`),
        lintScore: lint.score,
        lintIssues: lint.issues,
        failures,
        style: {
          width: committedTl.width,
          height: committedTl.height,
          color_look: committedTl.color_look,
          letterbox: committedTl.letterbox,
          vignette: committedTl.vignette,
          film_grain: committedTl.film_grain,
          chapter_bar: committedTl.chapter_bar,
        },
        clipCount: committedTl.video_clips.length,
        totalDuration: timelineDuration(committedTl),
        overlays: committedTl.overlays.map((o) => ({
          id: o.id,
          kind: o.kind,
          animation: o.animation,
          start: o.timeline_start,
          dur: o.duration,
          text: o.text,
          x: o.x,
          y: o.y,
        })),
      });

      // Save p9 (V2 PiP + Callout / Grade showcase) or p4 (9:16 vertical short) for real MP4 render testing!
      if (tc.id === "p4_vertical_short" && ok) {
        const verticalDir = path.join(ROOT, "eval/output/toronto_vertical_short.vproj");
        fs.mkdirSync(verticalDir, { recursive: true });
        fs.writeFileSync(
          path.join(verticalDir, "project.json"),
          JSON.stringify({ ...committedProj, name: "Toronto Vertical Short (9:16)", project_dir: verticalDir }, null, 2)
        );
      }
      if (tc.id === "p7_vector_callout" && ok) {
        const calloutDir = path.join(ROOT, "eval/output/toronto_callout_test.vproj");
        fs.mkdirSync(calloutDir, { recursive: true });
        fs.writeFileSync(
          path.join(calloutDir, "project.json"),
          JSON.stringify({ ...committedProj, name: "Toronto Callout Test", project_dir: calloutDir }, null, 2)
        );
      }
    } catch (e) {
      const elapsedMs = Date.now() - t0;
      console.log(`  💥 ERROR (${(elapsedMs / 1000).toFixed(1)}s): ${e}`);
      traces.push({
        id: tc.id,
        name: tc.name,
        prompt: tc.prompt,
        ok: false,
        elapsedMs,
        error: String(e),
      });
    }
  }

  // Prompt #10: Multi-turn conversation memory follow-up!
  const runMultiTurn = !onlyArg || onlyArg === "p10_multiturn_followup";
  const totalTests = activeCases.length + (runMultiTurn ? 1 : 0);
  if (runMultiTurn) {
  console.log(`▶ [p10_multiturn_followup] Multi-Turn Memory Follow-Up...`);
  const t10 = Date.now();
  try {
    const baseProj = loadProj(path.join(ROOT, "eval/output/showcase_mixed.vproj"));
    const baseTl = baseProj.branches[baseProj.active_branch]!;
    const fullRange = { start: 0, end: timelineDuration(baseTl) };
    const turn1Prompt = "Add a bold title 'GOLDEN HOUR' at 0:12 for 3 seconds.";
    const r1 = await applyInlineRangeEdit(AI_CFG, baseProj, turn1Prompt, fullRange, null, {
      skillId: "travel_montage",
    });
    const afterTurn1 = commitDiffToProject({
      ...baseProj,
      pending_diff: resolveAllHunks(r1.diff, "accepted"),
    });

    const turn2Prompt =
      "Actually change that title to 'LAKE ONTARIO DUSK', switch its animation to typewriter, and move it 2 seconds earlier.";
    const r2 = await applyInlineRangeEdit(AI_CFG, afterTurn1, turn2Prompt, fullRange, null, {
      skillId: "travel_montage",
      history: [
        { role: "user", content: turn1Prompt },
        { role: "assistant", content: r1.reply },
      ],
    });
    const afterTurn2 = commitDiffToProject({
      ...afterTurn1,
      pending_diff: resolveAllHunks(r2.diff, "accepted"),
    });
    const finalTl = afterTurn2.branches[afterTurn2.active_branch]!;
    const errs: string[] = [];
    const updatedOv = finalTl.overlays.find((o) =>
      o.text.toUpperCase().includes("LAKE ONTARIO DUSK")
    );
    const staleOv = finalTl.overlays.find((o) =>
      o.text.toUpperCase().includes("GOLDEN HOUR")
    );
    if (!updatedOv) errs.push("Missing updated 'LAKE ONTARIO DUSK' overlay");
    else {
      if (updatedOv.animation !== "typewriter")
        errs.push(`Expected animation=typewriter, got ${updatedOv.animation}`);
      if (updatedOv.timeline_start > 11.2)
        errs.push(`Expected moved earlier (<=11.2s), got ${updatedOv.timeline_start}s`);
    }
    if (staleOv) errs.push("Left stale 'GOLDEN HOUR' overlay behind");
    const lint = runRustLint(afterTurn2, finalTl, "p10_multiturn_followup");
    const ok = errs.length === 0;
    if (ok) passedCount++;
    const elapsedMs = Date.now() - t10;
    console.log(
      `  ${ok ? "✅ PASS" : "❌ FAIL"} (${(elapsedMs / 1000).toFixed(1)}s | turn2 hunks=${r2.diff.hunks.length} | lint=${lint.score}/100)`
    );
    console.log(`  Turn 2 Reply: ${r2.reply}`);
    if (!ok) for (const f of errs) console.log(`    ↳ ${f}`);
    traces.push({
      id: "p10_multiturn_followup",
      name: "Multi-Turn Memory Follow-Up",
      prompt: `${turn1Prompt} -> ${turn2Prompt}`,
      ok,
      elapsedMs,
      reply: r2.reply,
      hunkCount: r2.diff.hunks.length,
      lintScore: lint.score,
      failures: errs,
    });
  } catch (e) {
    console.log(`  💥 ERROR: ${e}`);
    traces.push({ id: "p10_multiturn_followup", ok: false, error: String(e) });
  }
  }

  if (!onlyArg) {
    fs.writeFileSync(
      TRACE_OUT,
      JSON.stringify({ model: AI_CFG.model, passedCount, total: totalTests, traces }, null, 2)
    );
  }
  console.log(`\n📊 Summary: ${passedCount}/${totalTests} passed.\n`);
  if (passedCount < totalTests) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
