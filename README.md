<p align="center">
  <img src="./docs/openvideo-logo.svg" alt="OpenVideo Logo" width="64" height="64" />
</p>

<h1 align="center">OpenVideo</h1>

<p align="center">
  <strong>The open-source, local-first, agent-native video editor.</strong><br />
  Pair a real multi-track Rust + FFmpeg timeline with any OpenAI-compatible AI model and ship crisp 1080p MP4s &amp; XML timelines.
</p>

<p align="center">
  <a href="https://xiao215.github.io/openvideo/">Website</a> ·
  <a href="#download--install">Download</a> ·
  <a href="#key-features">Features</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img src="./docs/studio-preview.png" alt="OpenVideo Studio" width="100%" />
</p>

---

## Desktop App or Web Studio? Both.

OpenVideo shares one codebase across three run modes — **100% local-first** (your footage never leaves your machine):

| Mode | Command | How It Runs |
|---|---|---|
| **Native Desktop App** | `pnpm desktop:dev` / `pnpm desktop:build` | Compiles a native macOS / Linux / Windows app via **Tauri v2**, invoking the Rust `video-core` engine directly over native IPC. |
| **Local Web Studio** | `pnpm dev` | Runs the exact same React 19 + Three.js WebGL2 studio in your browser (`http://localhost:1425`) backed by the localhost Rust API bridge (`http://127.0.0.1:4242`). |
| **Headless Rust CLI** | `cargo run --release -p video-cli -- ...` | Scriptable CLI for media indexing, signal extraction, timeline linting, XML export, and MP4 rendering. |

---

## Key Features

### 1. Agent-Native Director, Thinking Reveal & Closed-Loop Visual Self-Review (`packages/shared`)
- **Bring Your Own AI**: Works with any OpenAI-compatible `/v1/chat/completions` endpoint — **Ollama**, **OpenAI**, **OpenRouter**, or a local CLI bridge (`http://127.0.0.1:8787/v1`).
- **Collapsible Thinking Process Reveal**: Shows live step progress while generating and collapses into a **`Thought for Ns · K steps ▾`** disclosure above each Director reply (capturing provider `reasoning_content` / `<think>` blocks and Director rationale).
- **Non-Destructive Timeline Diffs & Alternate Takes**: Preview every AI edit with **`Before | Split | After`**, apply or discard individual changes, and compare alternate takes side by side.
- **Closed-Loop Visual Self-Review**: Renders 4 distinct composited frames into a contact sheet, scores 5 craft axes (*Typography*, *Composition*, *Graphics Craft*, *Motion Flow*, *Prompt Fidelity*), and automatically refines visual issues.
- **Multimodal Context & Connectors**: Drag images, CSVs, briefs, or media into chat, use `@mentions` and `/` slash actions, or connect **Google Drive**, **Gmail** (OAuth 2.0 + PKCE), or any Streamable HTTP **MCP server**.

### 2. Everyday AI Video Editing Tools
- **Text-Based Transcript Editing & Word-Synced Auto-Captions**: Edit talking-head & narrated video by cutting words or removing filler words (`um`, `uh`, etc.) in the **Transcript** tab, and switch live between **`Clean`**, **`Pop`**, and **`Cinema`** versioned captions (`fx.wordCaption`).
- **Smart Auto-Reframe (`16:9 ↔ 9:16`)**: Detects subject focal points and adapts crop/pan motion and safe zones for vertical Shorts/Reels.
- **Semantic B-Roll Auto-Matcher**: Matches spoken phrases or story beats to visually indexed Media Bin assets and proposes timed `V2` cutaways.
- **Long-to-Short Highlight Finder**: Ranks the top 2–3 highlight windows by speech hooks, energy peaks, and sharpness with 1-click **Fork 9:16 Short**.
- **Auto Color Match & Drop/J-Cut Pacing**: Normalizes exposure/contrast/saturation across clips from real photometry, aligns transitions to musical drops, and adds subtle J-cut dialogue leads.
- **100% Programmatic Motion & 3D Graphics**: Interactive Three.js WebGL2 3D scenes, real-tile route maps, kinetic titles, stinger wipes, lower thirds, and charts — zero blurry generative video artifacts.

### 3. Pro-NLE Studio Timeline (`apps/desktop` + `crates/video-core`)
- **Full-Bleed Filmstrip & Sample-Accurate PCM Waveforms**: Direct `V1 ↔ V2` clip dragging, golden trim grips, bowtie transitions, collapsible color-coded `FX` stack with live 60fps Canvas2D hover previews, and draggable `A2` fade/volume controls.
- **Deterministic Local Media Indexing (Rust + FFmpeg)**: Parallel Rayon indexing of Videos, Photos (including Apple `.HEIC`), Audio (plus optional `yt-dlp` audio URLs), and CSV datasets with BPM, beat grids, energy curves, and speech activity detection.
- **Crisp Export**: Renders H.264/AAC **MP4** or exports **XML** (`.fcpxml`) for Final Cut Pro, Premiere Pro, and DaVinci Resolve.

---

## Architecture

```mermaid
flowchart LR
  UI["apps/desktop\nReact 19 + Lazy Three.js WebGL2\n(Tauri v2 Desktop / Vite Web)"]
  SH["packages/shared\nDirector · Diff Engine · Visual Critic · Studio AI Tools"]
  API["Tauri IPC / Local API Bridge\n127.0.0.1:4242"]
  CORE["crates/video-core (Rust)\nSignals · Linter · XML · FFmpeg Renderer"]
  LLM["OpenAI-Compatible LLM / VLM\nOllama · OpenAI · OpenRouter · Local Bridge"]

  UI <--> SH
  SH <--> LLM
  UI <--> API
  API <--> CORE
```

---

## Download & Install

### Option 1: One-Click Desktop Installers (Recommended)

Download the prebuilt **OpenVideo** installer for your OS from [**GitHub Releases**](https://github.com/Xiao215/openvideo/releases/latest) (built automatically via GitHub Actions):

| Platform | Installer | FFmpeg Setup |
|---|---|---|
| **macOS (Apple Silicon / Intel)** | `OpenVideo_*_aarch64.dmg` / `*_x64.dmg` | `brew install ffmpeg` |
| **Windows (64-bit)** | `OpenVideo_*_x64-setup.exe` or `.msi` | `winget install Gyan.FFmpeg` |
| **Linux (x86_64)** | `OpenVideo_*_amd64.AppImage` or `.deb` | `sudo apt install ffmpeg` |

> **macOS first launch:** Unsigned community builds show a Gatekeeper warning on first open. Right-click **OpenVideo.app** → **Open** once (or run `xattr -cr /Applications/OpenVideo.app`).

---

## Build from Source (Developers)

### Prerequisites
- **Node.js** `>= 20` and **pnpm** `>= 9` (`corepack enable`)
- **Rust** toolchain (`rustup` / `cargo`)
- **FFmpeg & FFprobe** (`brew install ffmpeg` on macOS, `apt install ffmpeg` on Ubuntu/Debian)
- Optional: **`yt-dlp`** (`brew install yt-dlp`) for fetching soundtrack audio by URL

### 1. Clone, Install & Build Rust Engine

```bash
git clone https://github.com/Xiao215/openvideo.git
cd openvideo
pnpm install
pnpm build:cli
```

### 2. Launch or Package OpenVideo

```bash
# Native Tauri Desktop App (dev mode)
pnpm desktop:dev

# Build a standalone installer (.dmg / .exe / .AppImage)
pnpm desktop:build

# Or Local Web Studio (http://localhost:1425)
pnpm dev

# Preview the static product website locally (http://localhost:4173)
pnpm site
```

### 3. Cutting a GitHub Release (with In-App "Restart to Update")

Push a version tag to automatically build and publish macOS, Windows, and Linux installers via [`.github/workflows/release.yml`](./.github/workflows/release.yml):

```bash
git tag v0.2.0
git push origin v0.2.0
```

To enable signed in-app **Restart to Update** packages (`latest.json` + `.sig` signatures), generate a Tauri signing keypair once and add the repository secrets:

```bash
pnpm --filter @video-editor/desktop tauri signer generate -w ~/.tauri/openvideo.key
```

Add these GitHub Actions secrets in **Settings → Secrets and variables → Actions**:
- `TAURI_SIGNING_PRIVATE_KEY`: contents of `~/.tauri/openvideo.key`
- `TAURI_SIGNING_PUBLIC_KEY`: contents of `~/.tauri/openvideo.key.pub`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` *(optional)*: key password if you set one

**Rolling Beta Channel:** Every app code push to `main` automatically builds a signed rolling pre-release (`beta` tag, versioned `nextPatch-beta.<run_number>`) via [`.github/workflows/beta.yml`](./.github/workflows/beta.yml). Switch **Settings → Integrations & App → Update channel** to **Beta** to auto-update from every new `main` build.

### 4. Connect Your AI Model
Click the model pill in the top-right bar to configure any OpenAI-compatible provider:
- **Ollama (local & free):** `http://127.0.0.1:11434/v1`
- **OpenAI:** `https://api.openai.com/v1`
- **Local CLI Bridge:** `http://127.0.0.1:8787/v1`

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Space` / `K` | Play / Pause (resets shuttle speed to `1×`) |
| `J` / `K` / `L` | NLE variable-speed shuttle: `J` reverse (`-1×`/`-2×`/`-4×`), `K` pause & reset, `L` forward (`1×`/`2×`/`4×`) |
| `←` / `→` or `,` / `.` | Step exact 1 frame (`⇧` = ±1s) |
| `↑` / `↓` | Jump to Previous / Next cut |
| `⌘B` or `S` | Blade — Split clip at playhead |
| `⌥⌘B` | Detach Audio from selected video clip to `A3+` |
| `⌘D` | Duplicate selected clip or FX graphic |
| `[` / `]` | Trim selected clip ±0.2s |
| `R` | Toggle Ripple Edit mode (close gaps vs. lift in place) |
| `N` | Toggle Magnetic Snap (beats, cuts & playhead) |
| `T` | Add animated title at playhead |
| `+` / `-` / `⇧Z` | Zoom timeline in / out / Zoom to Fit |
| `M` | Mute / Unmute selected clip or master audio |
| `⌘1` / `⌘2` | Switch Tracks / Transcript view |
| `F` | Toggle Full-Page Video Preview (`Esc` to exit) |
| `⌘K` | Focus Video Agent composer with selected `@clip`/`@overlay`/`@time` context |
| `/` & `@` in chat | Open Slash Actions & `@` Mentions |
| `⇧Tab` in chat | Toggle Plan ↔ Turbo mode |
| `⌘Z` / `⌘⇧Z` | Undo / Redo |
| `⌘S` / `⌘E` | Save project / Export Video |
| `?` or `⌘/` | Open full Keyboard Shortcuts sheet |

---

## Development & Verification

```bash
# Run full check suite (TypeScript typecheck + Rust clippy + all Rust & Vitest tests + desktop build)
pnpm check

# Run Director + Visual Critic evaluation harness
pnpm eval:director

# Run self-contained headless Chromium E2E suite (auto-spawns Studio if not running)
pnpm test:e2e
```

## Contributing & License

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).  
Released under the [MIT License](./LICENSE).
