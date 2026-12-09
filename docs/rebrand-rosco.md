# Deep Rename: Doop → Rosco

**Date:** 2026-12-04
**Scope:** Full fork rebrand from **Doop** (`doop` / `DOOP`) to **Rosco** (`rosco` / `ROSCO`).

## Why Rename

Since diverging from upstream `kgoedecke/doop` at `7bace587` (`chore: strip cloud, auth, SQL DB, and add local-first workspace stub`), this fork has diverged substantially (**33 commits**, **621 files changed**, **+37,194 / -318,301 lines** prior to the rename):

- **Local-first persistence** replacing cloud auth, SQL DB, and multi-tenancy (`server/localStore.ts`, `design-system/`, `.canvas/`).
- **HTML5 Design Engine** (`packages/design-engine/`) with `<rosco-use>` slot compilation, token awareness, font injection, and server-backed `AiUndoRingBuffer`.
- **21-tool Local Stdio MCP Server** (`packages/local-mcp/`, `packages/local-contracts/`).
- **Sandboxed Plugin Microkernel** (`src/components/PluginDock.tsx`, `.canvas/plugins/`).
- **Live UI Theming & Local Copilot** (`--ui-*` / `.canvas/ui-theme.css`, `POST /api/copilot/chat`).

## Summary of Changes

1. **Renamed 32 files & directories** from `doop`/`Doop` to `rosco`/`Rosco`:
   - CLI & build scripts: `cli/rosco.ts`, `cli/rosco-storybook.ts`, `cli/rosco`, `cli/dist/rosco.mjs`, `scripts/build-rosco-cli.mjs`, `scripts/pack-rosco-cli.mjs`, `scripts/rosco-cli-bundle.mjs`
   - Public & extension assets: `public/rosco-sync.js`, `public/cli/rosco.mjs`, `public/cli/rosco-storybook.mjs`, `public/claude-extension/rosco.mcpb`, `vscode-extension/media/rosco.svg`, `cursor-plugin/skills/rosco-design`
   - Native mobile & desktop: `ios/Rosco/`, `ios/Rosco.xcodeproj/`, `ios/RoscoActivity/`, `ios/BlitzKit/include/roscoblitz.h`, `android/.../design/rosco/`, `android/.../rosco_logo.xml`, `desktop/`
   - Tests: `tests/roscoCli.test.ts`, `tests/roscoCliArgs.test.ts`, `tests/roscoCliPackage.test.ts`
2. **Codebase-wide case-preserving text replacement (687 files):**
   - `DOOP` → `ROSCO`, `Doop` → `Rosco`, `doop` → `rosco` across `package.json`, `AGENTS.md`, `src/`, `server/`, `shared/`, `packages/`, `design-system/`, `cli/`, `desktop/`, `ios/`, `android/`, extensions, workflows, docs, and tests.
   - Updated key identifiers: `<rosco-use>`, `/* @rosco-fonts:start */`, `rosco:local-copilot`, `.rosco-runtime.json`, `rosco.design`, `design.rosco.*`.
   - `rg -i "doop"` returns zero matches in tracked/text files (only untracked `.doop-runtime.json` if still present on disk from a prior dev run).
3. **Rebuilt generated artifacts:**
   - `public/claude-extension/rosco.mcpb` (`bun scripts/build-claude-extension.mjs`)
   - `public/cli/rosco.mjs` (`bun scripts/build-rosco-cli.mjs`)
   - `public/cli/rosco-storybook.mjs` (`bun scripts/build-storybook-cli.mjs`)
   - `dist/` (`bun run build`)

## Verification Status

Passed after the rename:

- `bun run typecheck` — **PASS**
- `bun run build` — **PASS**
- `bun run check:contract` — **PASS** (138 lines, 3 copies byte-for-byte identical)
- `bunx oxlint --type-aware --deny-warnings` — **PASS**
- `bunx eslint --max-warnings 0 --no-warn-ignored` — **PASS**
- `scripts/verify-phase4.ts` through `scripts/verify-phase8.ts` — **PASS**
- `scripts/verify-mcp.ts` — **PASS** (21/21 tools, `p50=1.24ms`)
- `bun test tests/actionRegistry.test.ts tests/roscoCliArgs.test.ts` — **PASS** (`12/12` and `3/3`)

Pre-existing / environment gaps (also observed at baseline before the rename):

- `scripts/verify-phase9.ts` fails at line 411 (`undefined !== 0` on `layoutReverted.data.positions['artifacts/starter.html']?.x`).
- `tests/roscoCli.test.ts` / `vitest` fail due to missing `../server/screenshot.ts` in `tests/browser.ts`.
- `tests/roscoCliPackage.test.ts` (`carries its own version and one dependency-free file`) fails on `npm pack --dry-run --json`.
- `scripts/build-chatgpt-plugin.mjs` fails because `zip` is not in `$PATH`.
