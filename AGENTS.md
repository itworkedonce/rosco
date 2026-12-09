# Rosco Semantic Canvas — Project Map & Invariants

## Orchestration & Subtask Policy

- **Default Executor (`Hydrogen`):** Use **Hydrogen** by default for everyday coding tasks, targeted UI/token tweaks, localized fixes, and routine passes. Keep execution direct and lightweight to avoid unnecessary token or quota burn.
- **Orchestrator & Delegator (`Neon` for Architecture & Complex Tasks):** Bring in **Neon** when a task is architectural, high-risk, or genuinely complex/multi-part. Neon scopes the problem, splits only genuinely distinct work into focused subtasks, delegates cleanly, and reports a concise summary.
- **No Over-Orchestration on Simple Requests:** Do not break small, single-target, or straightforward tasks into multi-subtask plans or extra subagent fan-out.
- **Guardrails & Verification:** All work—whether run directly by Hydrogen or coordinated by Neon—must follow the **Non-Negotiable Guardrails** and **Mandatory Verification Gate** above[cite: 11].

## Architecture & Directory Map

- **Native Core (`src/components/`, `src/pages/CanvasPage.tsx`):** 60fps React canvas editor (`Stage.tsx`, `SideRail.tsx`, `Inspector.tsx`, `ElementPanel.tsx`, `PagePanel.tsx`, `LayersPanel.tsx`, `TokensPanel.tsx`, `ActivityPanel.tsx`, `PromptBar.tsx`, `TopBar.tsx`, `SettingsModal.tsx`). Floating overlays (`modal`, `popover`, `dropdown-menu`, `context-menu`, `select`, `tooltip`, `alert-dialog`, `toast`) portal to `document.body`.
- **Client State & Bridges (`src/lib/`):** `store.ts`, `history.ts` (server-backed `api.undoAiEdit()` + 20-entry metadata stack), `uiTheme.ts` (`--ui-*` tokens + `?reset-ui`), `agentSettings.ts`, `localCopilot.ts`, `copilotSettings.ts` (`rosco:local-copilot`), `api.ts`, `ws.ts`.
- **Sandboxed Plugins (`src/components/PluginDock.tsx`, `.canvas/plugins/`):** Isolated `sandbox="allow-scripts"` iframes (**never** `allow-same-origin`). Contract files `.canvas/plugin-contract.d.ts` and `packages/plugin-contract/plugin-contract.d.ts` must remain `< 150` lines and byte-for-byte identical.
- **Design Engine (`packages/design-engine/src/`):** `store.ts` (preserves `/* @rosco-fonts:start */` in `design-system/tokens.css`), `renderer.ts` (`<rosco-use>` compilation + font injection), `starterPlugins.ts`.
- **Local Server (`server/`):** Bun HTTP/WS server (`index.ts`, `localStore.ts`, `fontStore.ts`, `memoryStore.ts`, `commentStore.ts`, `webhookStore.ts`, `uiThemeStore.ts`, `pluginHost.ts`).
- **Local MCP (`packages/local-mcp/`, `packages/local-contracts/`):** `21/21` registered tools (including `get_ui_theme` and `update_ui_theme`), target `< 2.0 ms` `p50` latency.
- **Rules:** Follow `.agents/rules/architecture.md`, `.agents/rules/architecture_guardrails.md`, and `.agents/rules/ui-slots.md`.

## Non-Negotiable Guardrails

- **Security & Runtime:** Zero `allow-same-origin` on plugin iframes; zero static `Bun.*` calls in client/shared code; zero explicit `any` in modified/created TS/TSX files.
- **Persistence & Undo:** Every canvas/DOM/token mutation writes atomically to disk and registers in `AiUndoRingBuffer` (`Cmd+Z` / `Ctrl+Z`).
- **Preserved Subsystems:** Keep the unified 5-tab Settings (`general | appearance | fonts | agents | plugins`), `src/lib/agentSettings.ts`, `src/components/AgentsSettingsPane.tsx`, `src/lib/localCopilot.ts` (`POST /api/copilot/chat` & `/api/copilot/ping`), `src/lib/copilotSettings.ts`, and `.canvas/ui-theme.css` live overrides intact.
- **Clean Working Tree:** Leave live dev-server files (`design-system/artifacts/nan-fonts.html`, `.canvas/plugins.config.json`, `.canvas/comments.json`, `.canvas/layout.json`, `assets/`, `.rosco-runtime.json`) untouched and never leave `.canvas/ui-theme.css` in the repo root after verification scripts.

## Mandatory Verification Gate (Run Before Every Merge)

1. `bun run typecheck`
2. `bun run build`
3. `bun run check:contract && bunx oxlint --type-aware --deny-warnings && bunx eslint --max-warnings 0 --no-warn-ignored && bunx prettier --check <touched-files>`
4. `bun run scripts/verify-phase4.ts && bun run scripts/verify-phase5.ts && bun run scripts/verify-phase6.ts && bun run scripts/verify-phase7.ts && bun run scripts/verify-phase8.ts && bun run scripts/verify-phase9.ts && bun run scripts/verify-mcp.ts && bun test tests/actionRegistry.test.ts`
