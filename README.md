# OpenVideo

**An open-source, local-first, agent-native video editor.**  
Built with a **Rust + FFmpeg deterministic media engine** (`crates/video-core`), a **closed-loop multimodal AI Director & Visual Critic** (`packages/shared`), and an **Obsidian Studio UI** (`apps/desktop` — **Tauri v2 Native Desktop App** + **Local Web Studio**) that ships crisp H.264/AAC **MP4** videos and `.fcpxml` timelines for DaVinci Resolve, Final Cut Pro, and Premiere Pro.

---

## Desktop App or Website? Both.

OpenVideo shares one codebase across three run modes — **100% local-first** (your footage never gets uploaded to a third-party cloud video server):

| Mode | Command | How It Runs |
|---|---|---|
| **Native Desktop App** | `pnpm desktop:dev` / `pnpm desktop:build` | Compiles a native macOS / Windows / Linux desktop app via **Tauri v2**, invoking the Rust `video-core` engine directly over native IPC. |
| **Local Web Studio** | `pnpm dev` | Runs the exact same React 19 + Three.js WebGL2 studio in your browser (`http://localhost:1425`) backed by the local localhost-only Rust API bridge (`http://127.0.0.1:4242`). |
| **Headless Rust CLI** | `cargo run --release -p video-cli -- ...` | Scriptable CLI for media indexing, signal extraction, timeline linting, FCPXML export, and MP4 rendering. |

---

## Key Features

### 1. Deterministic Local Media Signal Graph (`crates/video-core`)
- Parallel indexing (via Rayon) of **Videos (`.mp4`, `.mov`, `.mkv`, `.webm`)**, **Photos (including Apple `.HEIC`)**, **Audio (`.mp3`, `.wav`, `.m4a`, or YouTube audio via `yt-dlp`)**, and **Structured Data (`.csv`, `.md`, `.json`)**.
- Extracts sharpness, exposure, contrast, saturation, dominant palette, orientation, `dHash` scene-cluster deduplication, audio RMS loudness curves, VAD speech intervals, **BPM**, and **beat grids**.

### 2. Bring-Your-Own OpenAI-Compatible AI + Closed-Loop Visual Self-Review (`packages/shared`)
- Works with any OpenAI-compatible `/v1/chat/completions` endpoint: **Ollama**, **OpenAI**, **OpenRouter**, or a local CLI bridge (`http://127.0.0.1:8787/v1`).
- **Multi-Pass Agent Architecture**:
  - **See Media**: Multimodal VLM visually inspects and captions kept footage.
  - **Story Plan**: Drafts an interactive, editable Beat Sheet before modifying clips.
  - **Timeline Diff & Close-Call Duels**: Proposes non-destructive green/amber/red diff hunks with **`Before | Split | After`** preview and side-by-side Duel Cards.
  - **Closed-Loop `Auto-Review` Visual Critic**: Renders real composited frames into a 2×2 contact sheet, scores 5 axes (*Typography*, *Composition*, *Graphics Craft*, *Motion Flow*, *Prompt Fidelity*), and automatically runs a refinement pass when visual defects are detected.
- **100% Procedural Motion & 3D Graphics** (zero AI-generated pixel slop): Interactive Three.js WebGL2 3D Travel Globe renderer (from CSV itineraries), programmatic Canvas2D animations (`custom_canvas`), kinetic intros, stinger wipes, lower-thirds, callouts, and stat rollups.
- **Multimodal Context & Connectors**: Drag-and-drop images, CSVs, briefs, and media into chat, or connect **Google Drive**, **Gmail** (OAuth 2.0 + PKCE), or any Streamable HTTP **MCP server**.

### 3. Pro-NLE Obsidian Studio UX (`apps/desktop`)
- **Sample-Accurate 200-Hz PCM Waveforms** on both `A2 ♪` soundtrack and audio-bearing `V1` video clips, with directly draggable white **Fade-In / Fade-Out** handles and horizontal **Volume** line.
- **Direct Manipulation**: Drag media cards straight from the Media Bin onto `V1` / `V2` / `A2`, drag overlays on the live video canvas, **double-click** canvas graphics to edit text inline, single-click empty video frame to play/pause, and right-click clips for quick actions.
- **Magnetic Beat / Cut / Playhead Snap (`N`)**, live **10-segment Transport Audio VU Meter**, flicker-free video scrubbing, timeline branching (`main 16:9` → `shorts-9x16`), inline **`⌘K`** edits, and **Spatial Pinning**.

---

## Architecture

```mermaid
flowchart LR
  UI["apps/desktop\nReact 19 + Three.js WebGL2\n(Tauri v2 Desktop / Vite Web)"]
  SH["packages/shared\nAgent Planner · Diff Engine · VLM Critic · CSV 3D Parser"]
  API["Tauri IPC  /  Local API Bridge\n127.0.0.1:4242"]
  CORE["crates/video-core (Rust)\nSignals · Linter · FCPXML · FFmpeg Renderer"]
  LLM["OpenAI-Compatible LLM / VLM\nOllama · OpenAI · OpenRouter · Local Bridge"]

  UI <--> SH
  SH <--> LLM
  UI <--> API
  API <--> CORE
```

---

## Quick Start

### Prerequisites
- **Node.js** `>= 20` and **pnpm** `>= 9` (`corepack enable`)
- **Rust** toolchain (`rustup` / `cargo`)
- **FFmpeg & FFprobe** (`brew install ffmpeg` on macOS, `apt install ffmpeg` on Ubuntu/Debian)
- Optional: **`yt-dlp`** (`brew install yt-dlp`) for fetching soundtrack audio by URL

### 1. Install Dependencies & Build Rust CLI

```bash
git clone https://github.com/Xiao215/openvideo.git
cd openvideo
pnpm install
pnpm build:cli
```

### 2. Run OpenVideo

**Local Web Studio (fastest dev loop):**
```bash
pnpm dev
# Studio UI:  http://localhost:1425
# Local API:  http://127.0.0.1:4242
```

**Native Tauri Desktop App:**
```bash
pnpm desktop:dev
```

### 3. Connect Your AI Model
Click the model button in the top-right bar to configure any OpenAI-compatible provider:
- **Ollama (local & free):** `http://127.0.0.1:11434/v1`
- **OpenAI:** `https://api.openai.com/v1`
- **Local CLI Bridge:** `http://127.0.0.1:8787/v1`

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Space` / `K` | Play / Pause (or single-click empty video canvas) |
| `J` / `L` (`⇧`) | Jump back / forward 1s (5s with Shift) |
| `←` / `→` or `,` / `.` | Step exact 1 frame (`⇧` = ±1s) |
| `↑` / `↓` | Jump to Previous / Next cut |
| `⌘B` or `S` | Blade — Split clip at playhead |
| `⌘D` | Duplicate selected clip |
| `[` / `]` | Trim selected clip ±0.2s |
| `N` | Toggle Magnetic Snap (beats, cuts & playhead) |
| `T` | Add animated graphic at playhead |
| `+` / `-` / `⇧Z` | Zoom timeline in / out / Zoom to Fit |
| `M` | Mute / Unmute selected clip or master audio |
| `⌘K` | Inline AI edit on selected clip or range |
| `⌘Z` / `⌘⇧Z` | Undo / Redo |
| `⌘S` / `⌘E` | Save project / Export MP4 & FCPXML |
| `?` or `⌘/` | Open full Keyboard Shortcuts sheet |

---

## Development & Verification

Run the full quality gate (TypeScript typecheck, Rust Clippy with `-D warnings`, Rust + Vitest unit tests, and desktop production build):

```bash
pnpm check
```

Individual commands:
```bash
pnpm typecheck      # TypeScript checks across shared + desktop
pnpm lint:rust      # cargo clippy --workspace --all-targets -- -D warnings
pnpm test           # Rust video-core tests + Vitest shared tests
pnpm build:desktop  # Production frontend bundle
pnpm desktop:build  # Native Tauri desktop bundle
```

---

## Contributing

Contributions are warmly welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

## License

Licensed under the [MIT License](LICENSE).
