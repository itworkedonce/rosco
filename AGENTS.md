# Rosco Semantic Canvas — Tier-1 Constitution

## Orchestration & 4-Step Turn Workflow

- **Routing:** Use **Hydrogen** by default for routine coding, UI/token tweaks, and localized fixes. Use **Neon** only for architectural, high-risk, or genuinely multi-part work. Never over-orchestrate simple single-target tasks.
- **Turn Cadence:** `1. Explore & Plan` -> `2. Scope & Implement` -> `3. Verify` -> `4. Checkpoint` (report only observed outputs and keep the tree clean).

## Architecture Map

- **Native Core (`src/components/`, `src/pages/CanvasPage.tsx`):** 60fps React canvas editor (`Stage.tsx`, `SideRail.tsx`, `Inspector.tsx`, `ElementPanel.tsx`, `PagePanel.tsx`, `LayersPanel.tsx`, `TokensPanel.tsx`, `ActivityPanel.tsx`, `PromptBar.tsx`, `FloatingPromptTurn.tsx`, `TopBar.tsx`, `SettingsModal.tsx`). Floating overlays (`modal`, `popover`, `dropdown-menu`, `context-menu`, `select`, `tooltip`, `alert-dialog`, `toast`) portal to `document.body`.
- **Client State (`src/lib/`):** `store.ts`, `history.ts` (`api.undoAiEdit()` + 20-entry metadata stack), `uiTheme.ts` (`--ui-*` + `?reset-ui`), `agentSettings.ts`, `localCopilot.ts` (facade over `src/lib/copilot/`), `copilotSettings.ts` (`rosco:local-copilot`), `promptComposer.ts`, `api.ts`, `ws.ts`.
- **Sandboxed Plugins (`src/components/PluginDock.tsx`, `.canvas/plugins/`):** Isolated `sandbox="allow-scripts"` iframes fed by `ActiveTabContextGate`.
- **Design Engine (`packages/design-engine/src/`):** `store.ts` (preserves `/* @rosco-fonts:start */` in `design-system/tokens.css`), `renderer.ts` (`<rosco-use>` compilation + font injection), `patcher.ts`, `cssSelector.ts`, `starterPlugins.ts`.
- **Local Server (`server/`):** Bun HTTP/WS server (`index.ts`, `localStore.ts`, `layoutStore.ts`, `copilotAdapter.ts`, `cliHarness.ts`, `fontStore.ts`, `memoryStore.ts`, `commentStore.ts`, `webhookStore.ts`, `uiThemeStore.ts`, `pluginHost.ts`).
- **Local MCP (`packages/local-mcp/`, `packages/local-contracts/`):** `23` registered tools (including `delete_artifact`, `arrange_artifacts`, `get_ui_theme`, and `update_ui_theme`), target `< 2.0 ms` `p50` latency.

## Non-Negotiable Guardrails & Sync Pairs

- **Security & Runtime:** Zero `allow-same-origin` on plugin iframes; zero static `Bun.*` calls in client, shared, or `packages/` code; zero explicit `any` in modified or created TS/TSX files.
- **Persistence & Undo:** Every canvas, DOM, or token mutation writes atomically to disk and pushes to `AiUndoRingBuffer` (`Cmd+Z`/`Ctrl+Z`).
- **Contract Sync Pair:** Keep `.canvas/plugin-contract.d.ts`, `packages/plugin-contract/plugin-contract.d.ts`, and `STARTER_PLUGIN_CONTRACT_DTS` in `packages/design-engine/src/starterPlugins.ts` byte-identical and `< 150` lines.
- **Preserved Subsystems:** Keep the 5-tab Settings (`general | appearance | fonts | agents | plugins`), `src/lib/agentSettings.ts`, `src/components/AgentsSettingsPane.tsx`, `src/lib/localCopilot.ts` (`POST /api/copilot/chat` & `/api/copilot/ping`), `src/lib/copilotSettings.ts`, and `.canvas/ui-theme.css` live overrides intact.
- **Clean Working Tree:** Never stage or modify live runtime files (`design-system/artifacts/nan-fonts.html`, `.canvas/plugins.config.json`, `.canvas/comments.json`, `.canvas/layout.json`, `assets/`, `.rosco-runtime.json`), and never leave `.canvas/ui-theme.css` in the repo root after verification scripts.

## Verification Gate

- **Routine Turns:** `bun run verify:fast` and `bunx prettier --check <touched-files>`.
- **Before Every Merge:** `bun run verify:all` and `bunx prettier --check <touched-files>`.
- **Docs & Rules Sync:** Whenever `AGENTS.md`, `.agents/rules/*.md`, or `docs/**/*.md` is added or updated, link new docs in `docs/INDEX.md` and run `bun run notebook:sync`.

## Progressive Disclosure

- `.agents/rules/architecture.md` — Runtime, HTML5/CSS tokens, keyed `.data.yaml`, and Native Core vs. Plugin Microkernel boundary.
- `.agents/rules/ui-slots.md` — UI slot contracts and overlay portal rules.
- `.agents/rules/copilot-proposals.md` — Local copilot proposal schema and application flow.
- `.agents/skills/` — Task-specific skills and procedures.
- `docs/INDEX.md` — Repository documentation index.
