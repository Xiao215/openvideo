## Summary
Briefly describe what this PR changes and why.

## Type of Change
- [ ] Bug fix
- [ ] New feature / editing capability
- [ ] UI / UX refinement
- [ ] Refactor / performance improvement
- [ ] Documentation / CI

## Verification Checklist
- [ ] `pnpm check` passes (`typecheck`, `lint:rust`, `test` for Rust `video-core` + Vitest, and `build:desktop`)
- [ ] `pnpm eval:director` passes (Director + Visual Critic eval harness)
- [ ] `pnpm test:e2e` passes (headless Chromium E2E with 0 console/page errors and zero leftover test projects)
- [ ] Server route syntax checked (`node --check apps/desktop/server/devServer.mjs apps/desktop/server/routes/*.mjs`) *(if server files changed)*
- [ ] Visually verified in the live studio (attach screenshot for UI changes)
