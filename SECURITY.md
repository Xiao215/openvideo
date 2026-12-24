# Security Policy

## Local-First Privacy Model

OpenVideo is designed to run locally on your machine:

- **Localhost-Only API Bridge:** The Node development API daemon (`apps/desktop/server/devServer.mjs`) binds strictly to `127.0.0.1` and validates local/Tauri CORS origins.
- **Local Credential Storage:** Optional Google OAuth 2.0 (PKCE) tokens and MCP connector configs are stored locally under `~/.cutgraph/` — never inside your project folder or git repository.
- **Bring-Your-Own AI:** OpenVideo only sends prompts and explicitly inspected frame samples to the OpenAI-compatible endpoint you configure in AI Settings.

## Reporting a Vulnerability

If you discover a security vulnerability (such as path traversal in media serving, unsafe command execution in FFmpeg/CLI calls, or credential leakage):

1. **Do not** open a public GitHub issue with exploit details.
2. Report it privately using GitHub's **Security Advisories** ("Report a vulnerability" in the Security tab of this repository).
3. Include reproduction steps, affected file paths, and impact. We aim to acknowledge reports within 72 hours.
