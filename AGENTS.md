# OpenVideo Engineering & Prompt Guidelines

## 1. Never Fix Bug-Bash Defects With Niche Prompts (Anti-Convergence Rule)
- **Root-cause in code, schemas, and renderers first — not prompt patches.** When a bug-bash or sample video fails (e.g., `"undefined"` drawn on canvas, desynced audio, bad prop names, wrong linter score), fix the underlying tool schema, normalizer, renderer guard, or linter logic instead of appending ad-hoc instructions to system prompts.
- **Keep prompts, skills, and the Visual Critic strictly genre-neutral.** Never hardcode reference-video copy, specific city/topic examples, or one brand aesthetic (e.g., forcing every video into dark frosted documentary glass) into Director, Critic, or Resource Scout prompts. Doing so causes all generated videos to converge onto the same repetitive theme and style.
- **No technique or helper-name overfitting:** New motion/graphics primitives (`fx.camera`, `fx.ambientField`, `fx.track`, `fx.morphShape`, etc.) belong in the toolkit catalog as *optional* capabilities — never in a static code regex requiring specific helper names, and never in a prompt checklist telling every scene to use the same recipe (e.g., forcing camera drift or animated mesh backdrops onto every cut, which makes every video converge onto the same cliché).
- **Outcome-only Critic & linter diagnostics:** Static audits and Visual Critic alerts must evaluate real visual, temporal, or audio *outcomes* (e.g., clipping, low contrast, audio clashes, unintended freezes) and stay **solution-agnostic** in `fix_directive`s — never prescribing one canned `fx.*` fix, and always respecting minimalist, editorial, or calm-paced briefs where flat fields or deliberate reading holds are intentional.
- **Generality gate for every prompt edit:** Before adding a rule to `directorLoop.ts`, `agent.ts`, `critic.ts`, `skills.ts`, or `fxGuide.ts`, verify that it holds across **all** video genres (motion-design showcases, product promos, social/creator reels, tutorials, music montages, vlogs, and documentaries) and lets the user's brief dictate palette, typography, and pacing.
- **Single source of truth:** Keep Canvas2D toolkit docs centralized in `packages/shared/src/fxGuide.ts`, keep `add_or_update_motion_template` prop schemas in `packages/shared/src/agentTools/schemas.ts` synchronized with `packages/shared/src/motionTemplates.ts`, and context-gate irrelevant tools by project state.

## 2. Studio UI & Icon Standards
- **No native OS emojis in UI chrome.** Always use crisp vector icons from `lucide-react` (never raw emojis like `🔒`, `🎙`, `🔊`, `✂`, `⏮`, `⏭`).
- **Containment at every zoom level.** Keep timeline clip badges, overlays, and transport controls bounded inside their containers with clean ellipsis truncation or compact narrow-width indicators.

## 3. Verification & Git Hygiene
- Run relevant tests (`pnpm --filter @video-editor/shared test`, `pnpm -r typecheck`, `pnpm --filter @video-editor/desktop build`, `pnpm test:e2e`, and `cargo test -p video-core` when touching Rust) before committing.
- Always inspect `git status --short` and stage exact files (`git add <files>`); never run `git add -A`.
