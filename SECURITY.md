# Security Policy

## Local-First Security Architecture

OpenVideo runs 100% locally on your machine with defense-in-depth protections across the Node API bridge, Tauri desktop runtime, and AI motion-graphics sandbox:

- **Localhost-Only API Bridge, DNS-Rebinding & CSRF Guards:** The local API daemon (`apps/desktop/server/devServer.mjs`) binds strictly to `127.0.0.1`, validates the HTTP `Host` header against local loopback targets (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`), and enforces `Origin` and `Sec-Fetch-Site` checks to block cross-origin and cross-site browser requests (allowing only local Studio and Tauri origins; `GET /api/oauth/google/callback` is the sole OAuth redirect exemption).
- **DNS-Resolved Outbound SSRF Protection:** Outbound server fetches (`apps/desktop/server/safeFetch.mjs` — used by the AI proxy, MCP connectors, TTS probes, and online resource scout) resolve hostnames via DNS and block private, loopback (including self-requests to the local API server), link-local/cloud metadata (`169.254.169.254`, `fd00:ec2::254`, `metadata.google.internal`), CGNAT, and IPv4-mapped IPv6 targets. Redirects are re-validated at every hop and sensitive authorization/API-key headers are stripped on cross-origin redirects.
- **Atomic `0o600` Credential & Settings Persistence:** User settings, provider API keys, optional Google OAuth 2.0 (PKCE) tokens, and MCP connector configurations are stored locally under `~/.cutgraph/` (path retained for backward compatibility) via atomic temp-file + rename writes (`writeJsonAtomic`) with restricted POSIX permissions (`0o700` directory / `0o600` files) — never inside your `.vproj` project folder or git repository.
- **Canvas2D AST Security Sandbox:** AI-authored `custom_canvas` render code is parsed and validated with `acorn` (`packages/shared/src/canvasSandbox.ts`) at tool ingestion, deterministic Critic linting, and live/export rendering. The sandbox shadows and blocks host, DOM, network, reflection, and Tauri IPC globals (`window`, `document`, `fetch`, `Function`, `__TAURI__`, `__TAURI_INTERNALS__`, `__TAURI_IPC__`, `process`, `require`, etc.), rejects `with`/`import()`/unbounded loops, and instruments computed property lookups to prevent dynamic bypasses.
- **Tauri IPC & Media Path-Traversal / Sensitive-Path Guards:** Both the native Rust Tauri commands (`apps/desktop/src-tauri/src/lib.rs`) and local Node API endpoints canonicalize file paths, reject `..` path-traversal segments, scope destructive project/asset operations to `.vproj` directories, and block access to sensitive system and credential paths (such as `/etc`, `~/.ssh`, `~/.cutgraph`, `~/.openvideo`, and `.env*`).
- **Bring-Your-Own AI:** OpenVideo only sends prompts and explicitly inspected frame samples to the OpenAI-compatible endpoint you configure in Studio Settings.

## Reporting a Vulnerability

If you discover a security vulnerability (such as SSRF bypass, sandbox escape, path traversal in media serving or Tauri commands, unsafe command execution in FFmpeg/CLI calls, or credential leakage):

1. **Do not** open a public GitHub issue with exploit details.
2. Report it privately using GitHub's **Security Advisories** ("Report a vulnerability" in the Security tab of this repository).
3. Include reproduction steps, affected file paths, and impact. We aim to acknowledge reports within 72 hours.
