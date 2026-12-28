---
name: openvideo-bugbash-refinement
description: >-
  Use this skill when bug-bashing OpenVideo, reproducing reference videos, debugging
  bad AI video outputs, tuning Director/Critic/Scout prompts, or adding new motion
  graphics templates and agent tools. Enforces root-cause engineering over niche prompt
  patches so generated videos never converge onto a single repetitive style.
---

# OpenVideo Bug-Bash & Self-Refinement Runbook

When a generated video looks wrong, has a visual/audio defect, or fails to match a reference style, follow this strict triage ladder so fixes improve **every** future video without overfitting prompts.

## Step 1 — Diagnose the True Failure Layer First
Inspect the actual `project.json`, `chat_history.json`, rendered frames, and tool outputs before touching any prompt:
- **Schema / Tool Contract Defect:** Did the agent guess a prop name or call the wrong tool because `packages/shared/src/agentTools/schemas.ts` omitted field shapes or exposed irrelevant tools?
- **Renderer / Runtime Defect:** Did `motionEffectsToolkit.ts`, `narrativeToolkit.ts`, `customCanvasRunner.ts`, or `crates/video-core/` draw `"undefined"`, leak a shadow/default string, miscalculate duration, or mis-score a pure-motion cut?
- **Capability Gap:** Is an underlying editing, audio, or animation primitive missing?

## Step 2 — Fix in Code Before Touching Prompts
1. **Fix contracts & guards in code:** Document exact parameter shapes in `schemas.ts`, normalize safe aliases in `motionTemplates.ts`, guard Canvas2D `fillText` calls against `undefined`/`null`, and keep Rust + TypeScript linter/export logic in parity.
2. **Keep new primitives composable and theme-neutral:** If adding a new motion primitive or template, parameterize palette, typography, backdrop opacity, and energy — never bake in one reference video's copy, language defaults, or rigid visual look.
3. **Context-gate tools:** Hide speech/B-roll/video-clip-only tools when the active project has no matching assets so the agent has a focused, low-noise toolset.

## Step 3 — Strict Generality Gate for Any Prompt or Critic Edit
Only update prompts (`packages/shared/src/fxGuide.ts`, `directorLoop.ts`, `agent.ts`, `critic.ts`, `skills.ts`, `resourceScout.ts`) when a universal craft principle is genuinely missing:
- **Reject niche band-aids:** Never add rules tailored to a single test video (e.g., specific cities, financial terms, travel clichés, or hardcoded "always use dark frosted glass with gold hairlines").
- **Reject technique & helper-name overfitting:** Never require specific `fx.*` helper names via static regex checks or tell every scene to use one fixed effect combo (e.g., forcing `fx.camera({ drift })` + `fx.ambientField` + fixed beat lengths on every video). Expose primitives as optional tools; let the brief decide when to use them.
- **Outcome-only Critic & linter alerts:** Evaluate observed visual/temporal/audio outcomes (clipping, overlap, desync, contrast, audio clash, unintended dead freezes) without dictating a single canned `fx.*` fix in `fix_directive`, and never punish clean solid backgrounds or deliberate calm reading holds when they fit the user's genre.
- **Prevent style convergence:** Prompts and Critic rubrics must evaluate craft **relative to the user's requested genre and mood** (motion-design showcase, product launch, creator/social edit, music montage, tutorial, vlog, or documentary).
- **No duplicate catalogs:** Keep `fx.*` documentation in `packages/shared/src/fxGuide.ts` as the single source of truth.
- **Welcome bespoke creativity:** Prefer typed templates for standard charts, chapters, maps, and UI mockups, while explicitly allowing original custom Canvas2D choreography whenever the user requests custom motion design.

## Step 4 — Verify & Land Cleanly
1. Add a regression test (e.g., in `packages/shared/src/motionTemplates.test.ts`, `directorLoop.test.ts`, `tests/e2e/studio.spec.mjs`, or `crates/video-core`).
2. Run verification:
   - `pnpm --filter @video-editor/shared test && pnpm -r typecheck && pnpm --filter @video-editor/desktop build`
   - `cargo test -p video-core --lib && cargo build --release --bin video-cli` (if Rust changed)
   - `pnpm test:e2e` (for UI/studio/API changes)
3. Inspect `git status --short`, stage only exact modified files, commit, and push.
