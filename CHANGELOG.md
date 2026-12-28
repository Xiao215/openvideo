# Changelog

All notable changes to **OpenVideo** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Projects Gallery Start Screen & Navigation**: Full-screen project library with live search, sorting, quick blank-project creation, centered `alertdialog` delete confirmation, and TopBar `< Projects` + Undo/Redo controls.
- **Studio Accessibility & Shortcuts**: Modal keyboard focus trapping (`useModalFocusTrap`), modal hotkey isolation, ARIA dialog/switch polish, `Cmd/Ctrl+K` Video Agent composer focus with selected `@clip`/`@overlay`/`@time` context, and 2-step Reset Defaults confirmation in Settings.
- **Streamlined 3-Stage Export Flow**: Clear `Configure → Exporting → Ready / Download` Export Modal with `-14 LUFS` broadcast loudness mastering toggle, `.srt` subtitle export, `.fcpxml` export, and post-download Reveal in Finder / Explorer.
- **Procedural Motion & Synced SFX Primitives**: Universal Canvas2D motion toolkit (`kineticType`, `stagger`, `withSquash`, `motionTrail`, camera FX, exact polygon morphing, C1 bounce physics) and procedural synced SFX synthesizer.
- **Expanded E2E & CI Verification**: Self-contained Playwright Chromium E2E suite covering API security/cache contracts, Undo/Redo, modal focus trap & isolation, `Cmd/Ctrl+K` composer focus, Settings reset guard, and Gallery search/delete flows.

### Changed
- **Genre-Neutral AI Director & Visual Critic**: Deduplicated Canvas2D FX toolkit guide (`packages/shared/src/fxGuide.ts`), style-adaptive Visual Critic gating, and universal craft prompts free of hardcoded demo copy.
- **Studio UX & Performance**: Borderless right-aligned timeline zoom slider, lazy Three.js/font bundling, non-clickable `"Drafting N edits"` status while the Director streams, and hardened static website release resolver & WAI-ARIA tabs.

### Fixed
- **Preview & Export Parity**: Locked 1:1 native preview canvas aspect ratio across viewport sizes, fixed black-flash alpha export compositing, and added pixelize & split-feather preview parity.
- **Timeline & Rust Engine Reliability**: Fixed right-click context menus across V1/A2/FX tracks, bounded narrow A2/V1 clip badges, eliminated Rust `video-core` clamp panics, OOM edge cases, FCPXML bugs, and Clippy warnings, and added an ErrorBoundary with startup/export resilience.
- **Vector Icon Chrome**: Replaced native OS emojis across Studio chrome, toasts, and shuttle badges with crisp `lucide-react` vector icons.

### Security
- **DNS-Resolved SSRF Protection (`safeFetch.mjs`)**: Validates resolved IP addresses on all outbound requests and redirects, blocking private, loopback (including local API self-targets), link-local/cloud metadata, CGNAT, and IPv4-mapped IPv6 addresses.
- **Localhost CSRF & DNS-Rebinding Guards**: Enforces strict `Host`, `Origin`, and `Sec-Fetch-Site` validation on `127.0.0.1` API routes.
- **Atomic `0o600` Secret Persistence**: Writes settings, API keys, Google OAuth (PKCE) credentials, and MCP configs atomically with `0o700`/`0o600` POSIX permissions under `~/.cutgraph/`.
- **Canvas2D AST Sandbox & Tauri Path Guards**: Hardened `acorn` AST sandbox blocking host/DOM/Tauri IPC globals and computed-key escapes, per-project & render concurrency locks, and canonicalized Tauri/API path-traversal and sensitive-path blocks.

## [0.1.0] - 2026-12-26

### Added
- **Unified Local-First Video Studio**: Single codebase running as a native **Tauri v2** desktop app (macOS / Windows / Linux), Local Web Studio (`http://localhost:1425`), and headless Rust CLI (`video-cli`).
- **Rust + FFmpeg Multi-Track Engine (`crates/video-core`)**: Parallel local media indexing (video, HEIC/JPG photos, audio, CSV), signal analysis (BPM, beat grids, energy curves, speech activity), deterministic timeline linting, `.fcpxml` export, and 1080p H.264/AAC MP4 rendering.
- **Agent-Native Director & Closed-Loop Visual Self-Review (`packages/shared`)**: Bring-your-own OpenAI-compatible AI (`Ollama`, `OpenAI`, `OpenRouter`, local CLI bridge), collapsible Thinking Reveal, non-destructive `Before | Split | After` Timeline Diffs, alternate takes, and 4-frame contact-sheet Visual Critic.
- **Everyday AI Editing Tools**: Text-based Transcript editing & word-synced captions (`Clean`, `Pop`, `Cinema`), subject-aware `16:9 ↔ 9:16` Auto-Reframe, Semantic B-Roll matcher, Highlight Finder, Auto Color Match, and Music-Drop/J-Cut pacing.
- **Unified Studio Settings & Connectors**: Centralized Settings hub for AI models, Director rules, Channel Brand Kit, audio/TTS, export presets, and optional Google Drive, Gmail (OAuth 2.0 + PKCE), and Streamable HTTP MCP connectors.
