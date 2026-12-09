---
name: verify-and-ship
description: Runs repository verification gates, formats touched files, validates clean working tree status against live runtime artifacts, and checks commit messages. Activate when finishing a coding turn, preparing a commit or PR, or verifying plugin contract sync.
---

# Verify and Ship

1. **Run the verification gate:**
   - Routine turns: `bun run verify:fast`
   - Before merging: `bun run verify:all`
   - If plugin APIs changed, confirm `bun run check:contract` passes.
   - If `AGENTS.md`, `.agents/rules/*.md`, or `docs/**/*.md` changed, link new docs in `docs/INDEX.md` and run `bun run notebook:sync`.

2. **Format and check touched files:**
   - Run `bunx prettier --check <touched-files>` (or `--write` if formatting is needed).

3. **Verify a clean working tree (`git status`):**
   - Confirm no live dev-server runtime files or temporary theme overrides are modified or staged:
     - `design-system/artifacts/nan-fonts.html`
     - `.canvas/plugins.config.json`, `.canvas/comments.json`, `.canvas/layout.json`
     - `assets/`, `.rosco-runtime.json`, `.canvas/ui-theme.css`

4. **Confirm Conventional Commits:**
   - Ensure commit messages match `@commitlint/config-conventional` (e.g., `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`).

## Gotchas

- **Leftover `.canvas/ui-theme.css`:** Verification scripts can create `.canvas/ui-theme.css`. Never leave it in the repo root after running checks.
- **Live runtime files:** Never stage or commit runtime files mutated by a running dev server.
- **3-way contract sync (`check:contract`):** Editing plugin APIs requires `.canvas/plugin-contract.d.ts`, `packages/plugin-contract/plugin-contract.d.ts`, and `STARTER_PLUGIN_CONTRACT_DTS` in `packages/design-engine/src/starterPlugins.ts` to remain byte-identical and under 150 lines.
- **Pre-existing `verify-phase9.ts` baseline:** If `scripts/verify-phase9.ts` fails on a known pre-existing baseline issue unrelated to your diff, report the exact observed failure rather than relaxing assertions.
