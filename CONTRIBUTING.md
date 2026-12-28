# Contributing to OpenVideo

Thank you for your interest in contributing to **OpenVideo**! Whether you are fixing a timeline bug, adding a procedural motion graphic, improving Rust FFmpeg rendering, or polishing the Obsidian Studio UX, your help is welcome.

## Monorepo Layout

```text
openvideo/
├── crates/
│   ├── video-core/      # Rust media indexer, signal analysis, timeline linter, FCPXML & FFmpeg MP4 renderer
│   └── video-cli/       # Headless Rust CLI wrapping video-core
├── packages/
│   └── shared/          # Shared TypeScript schema, timeline diff engine, AI Director, VLM Critic & CSV 3D parser
├── apps/
│   └── desktop/         # React 19 + Three.js WebGL2 Studio UI, Tauri v2 native shell, and local Node API bridge
└── eval/                # Optional benchmark & end-to-end prompt evaluation scripts
```

## Local Setup

1. Install prerequisites: **Node.js >= 20**, **pnpm >= 9**, **Rust (stable)**, and **FFmpeg / FFprobe**.
2. Install JS dependencies and build the Rust CLI binary:
   ```bash
   pnpm install
   pnpm build:cli
   ```
3. Start the studio in your preferred mode:
   - **Web Studio:** `pnpm dev` (`http://localhost:1425`)
   - **Native Tauri Desktop App:** `pnpm desktop:dev`

## Verification Checklist Before Opening a PR

Run the full verification commands locally — [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) enforces the same checks on every PR:

```bash
# TypeScript typecheck + Rust clippy + all Rust & Vitest unit tests + desktop production bundle
pnpm check

# Director + Visual Critic deterministic eval harness
pnpm eval:director

# Self-contained headless Chromium E2E regression suite (auto-spawns Studio if not running)
pnpm test:e2e
```

If you modify files under `apps/desktop/server/`, also verify route syntax directly:

```bash
node --check apps/desktop/server/devServer.mjs apps/desktop/server/routes/*.mjs
```

`pnpm check` runs:
- `pnpm typecheck` (`tsc --noEmit` across `packages/shared` and `apps/desktop`)
- `pnpm lint:rust` (`cargo clippy --workspace --all-targets -- -D warnings`)
- `pnpm test` (`cargo test --workspace` + `vitest run`)
- `pnpm build:desktop` (Vite production bundle)

## Engineering Guidelines

- **Deterministic Graphics First:** Prefer procedural Canvas2D, SVG, Three.js WebGL2, and FFmpeg filters over generative pixel imagery so every cut stays crisp, editable, and reproducible.
- **Keep It Local-First:** Never send user media or API keys to undocumented external services. Keep the local dev server bound to `127.0.0.1`.
- **Non-Destructive Edits:** Agent actions should emit reversible `TimelineDiff` proposals with undo history.
- **No Personal Paths or Media in Commits:** Never commit local `.vproj` directories, personal videos/photos, API keys, or OAuth tokens.
- **Write Focused Unit Tests:** Add Rust tests in `crates/video-core/src/` or TypeScript tests in `packages/shared/src/shared.test.ts` for new logic.

## Pull Request Process

1. Fork the repository and create a feature branch (`git checkout -b feat/your-feature`).
2. Keep commits focused and descriptive.
3. Run `pnpm check`, `pnpm eval:director`, and `pnpm test:e2e`, and verify your changes visually in the studio if touching UI.
4. Open a PR using the repository PR template with clear before/after context (and screenshots/clips for UI changes).
