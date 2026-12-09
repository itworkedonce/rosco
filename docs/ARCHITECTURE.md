# Rosco Semantic Canvas — Architecture

Rosco Semantic Canvas is a **local-first HTML5 design studio and agent-oversight environment** backed by Git-tracked files on disk (`design-system/` and `.canvas/`), a Bun HTTP/WebSocket server, a sub-millisecond `stdio` MCP server, and a 60fps React canvas editor with a sandboxed plugin microkernel.

## 1. Repository & Runtime Topology

```text
design-system/                  # Canonical design artifacts, components, tokens.css, DESIGN.md
.canvas/                        # Workspace state: plugins/, plugin-contract.d.ts, layout.json, comments.json, ui-theme.css
packages/
  local-contracts/src/index.ts  # Shared TypeScript contracts & 21 LOCAL_MCP_TOOLS
  design-engine/src/            # HTML5 DesignEngine, <rosco-use> renderer, AST patcher, AiUndoRingBuffer
  local-mcp/src/                # Stdio MCP server (bridge.ts, tools.ts, tools/, stdio.ts)
  plugin-contract/              # Canonical plugin-contract.d.ts (< 150 lines, synced with .canvas/)
server/                         # Bun HTTP/WS local server (index.ts, localStore.ts, specialized stores)
src/                            # React 60fps canvas editor (pages/, components/, lib/, hooks/, frame-runtime/)
```

## 2. Local Server, Persistence & Undo (`server/`, `packages/design-engine/`)

- **Bun HTTP/WS Server (`server/index.ts`):** Serves the studio API, `/ws` live state channel, `/_preview/:frameId` rendered artboards, and `/assets/*`. Writes `.rosco-runtime.json` at the workspace root for live discovery by MCP clients.
- **State Stores (`server/`):**
  - `localStore.ts` — Workspace lifecycle, artifact/token/frame mutations, `AiUndoRingBuffer` coordination, and WebSocket broadcast with `exceptClientId` self-echo suppression.
  - `layoutStore.ts` — Spatial `{ x, y, width, height }` artboard coordinates in `.canvas/layout.json`.
  - `componentStore.ts` — Flat `@scope` components and `<rosco-use>` slot expansion.
  - `commentStore.ts` — Threaded canvas/frame/element comments (500-item cap, `.canvas/comments.json`).
  - `fontStore.ts` — Local font discovery and `/* @rosco-fonts:start */` injection in `design-system/tokens.css`.
  - `memoryStore.ts`, `uiThemeStore.ts`, `pluginHost.ts`, `workspaceRegistry.ts`, `sessionManager.ts`, `webhookStore.ts`, `webImporter.ts`, `cliHarness.ts`, `env.ts`.
- **Design Engine (`packages/design-engine/src/`):**
  - `store.ts` — In-memory write-through cache + `fs.watch` with `Bun.hash` self-echo suppression (`fastIo.ts`).
  - `renderer.ts` — Compiles plain HTML5 artifacts, expands `<rosco-use component="...">` and named/default `<slot>` overrides, hoists `@scope` CSS, and injects fonts.
  - `patcher.ts` — AST DOM mutations (`patch_node`, `batch_patch`) with Flex/Grid box-model cleanup on reorder.
  - `sync.ts` & `cli-sync.ts` — Keyed sibling `.data.yaml` + leaf `data-field="dot.path"` synchronization.
  - `linter.ts` & `tokenAwareness.ts` — Token-scale diagnostics and `DESIGN.md` rule enforcement.
  - `starter.ts` & `starterPlugins.ts` — Turnkey workspace scaffolding and starter plugin definitions.
- **Split Write Policy & Undo:**
  - **MCP / Agent Writes:** Broadcast `morphdom` diffs over `/ws` and flush atomically to disk (`await Bun.write`).
  - **Human UI Scrubs:** Update RAM at 60fps and flush via `DebouncedHashGuardedWriter` (`debouncedWriter.ts`), verifying `baseHash` before writing.
  - **`AiUndoRingBuffer` (`aiUndo.ts`):** 20-entry in-memory ring buffer storing pre-mutation file snapshots (`Map<path, content>`) with `intent` labels and an `800 ms` coalescing window (`coalesceKey`) for UI bursts. Exposed via `POST /api/undo-ai` (`Cmd+Z`) and `POST /api/redo-ai` (`Cmd+Shift+Z`).

## 3. Local MCP Server (`packages/local-mcp/`, `packages/local-contracts/`)

`packages/local-mcp/src/stdio.ts` exposes **21 registered tools** (`LOCAL_MCP_TOOLS` in `packages/local-contracts/src/index.ts`) over JSON-RPC on `stdout` (all logs routed to `stderr`). `bridge.ts` auto-discovers `.rosco-runtime.json` to proxy live HTTP/WS calls (including browser RPC layout/screenshot inspection) and falls back to headless disk operations when no server is running.

- **Artifacts & HTML:** `list_artifacts`, `read_artifact`, `write_html`, `promote_to_artifact`
- **Tokens & Rules:** `query_tokens`, `update_token`, `get_design_rules`, `check_tokens`
- **DOM & Layout:** `patch_node`, `batch_patch`, `inspect_layout`, `get_computed_bounds`, `get_selection`, `capture_screenshot`
- **Plugins & UI Theme:** `get_plugin_contract`, `list_plugins`, `read_plugin`, `write_plugin`, `toggle_plugin`, `get_ui_theme`, `update_ui_theme`

## 4. Native Core vs. Sandboxed `PluginDock` Microkernel (`src/`)

- **Native Core (`src/pages/CanvasPage.tsx`, `src/components/`):** Owns the 60fps canvas stage (`Stage.tsx`, `FrameView.tsx`), navigation & rails (`TopBar.tsx`, `SideRail.tsx`, `LayersPanel.tsx`, `PagesPanel.tsx`), inspectors (`Inspector.tsx`, `ElementPanel.tsx`, `PagePanel.tsx`, `TokensPanel.tsx`, `ComponentsPanel.tsx`, `MemoryPanel.tsx`, `ActivityPanel.tsx`, `CommentsPanel.tsx`), `PromptBar.tsx`, and the unified 5-tab `SettingsModal.tsx` (`general | appearance | fonts | agents | plugins`).
- **Floating Overlays:** `modal`, `popover`, `dropdown-menu`, `context-menu`, `select`, `tooltip`, `alert-dialog`, and `toast` portal to `document.body` so `backdrop-filter` sidebars never trap fixed overlays.
- **Sandboxed Plugins (`src/components/PluginDock.tsx`, `.canvas/plugins/`):** Single-file TypeScript plugins run inside isolated `<iframe sandbox="allow-scripts">` (**never** `allow-same-origin`) and communicate over a strict `postMessage` bridge (`src/lib/pluginMessageGate.ts`). Plugins can register left-rail tools (`registerTool`) and stage SVG overlays. `.canvas/plugin-contract.d.ts` and `packages/plugin-contract/plugin-contract.d.ts` must remain `< 150` lines and byte-for-byte identical (`bun run check:contract`).
- **Live UI Theming & Local Copilot:**
  - `.canvas/ui-theme.css` + `src/lib/uiTheme.ts` apply live `--ui-*` token overrides onto semantic `data-slot` hooks (recoverable via `?reset-ui`).
  - `src/lib/localCopilot.ts` (`POST /api/copilot/chat`, `/api/copilot/ping`), `src/lib/copilotSettings.ts` (`rosco:local-copilot`), `src/lib/agentSettings.ts`, and `src/components/AgentsSettingsPane.tsx` manage local AI copilot and agent configuration.

## 5. Studio UI v2 & Design Tokens (`src/styles.css`, `src/components/ui/`)

- **System & Palette:** Rosco UI v2 ("White system", neutral greys) built on Tailwind 4 `@theme` tokens and `shadcn` (`radix-nova` style, `neutral` base, `lucide` icons, aliases in `components.json`). Light is default; `.dark` on `<html>` flips primitives (`rosco-theme` in `localStorage`, managed by `src/lib/theme.ts`).
  - Surfaces: `--paper` (`#fdfdfd`), `--paper-deep` (`#f0f0f0`), `--sub` (`#f7f7f7`), `--canvas` (`#f5f5f5`), `--surface` (`#ffffff`), `--code` (`#17171b`).
  - Ink & Lines: `--ink` (`#111`), `--ink-soft` (`#5f5e5b`), `--ink-faint` (`#9c9b99`), `--ink-ghost` (`#b8b8b8`), `--line` (`#dcdcdc`), `--line-soft` (`#ececec`).
  - Accents & Status: `--brand` (`#0177d3`), `--accent-ink` (failure red), `--success` / `--success-ink`, `--warning` / `--warning-ink`. Primary CTA buttons use ink (`bg-ink text-paper`), reserving `--brand` for live signals.
- **Typography, Radii & Depth:**
  - `--font-ui` / `--font-display`: `'Inter'`; `--font-mono`: `'Geist Mono', ui-monospace, monospace` (values, IDs, key caps); `--font-hero`: `'Hanken Grotesk'` Light; `'Rosco Keys'` inlined subset for shortcut glyphs.
  - Scale tokens: `text-micro` (10px), `text-caption` (11px), `text-label` (12px), `text-body` (12.5px), `text-copy` (13.5px), `text-lead` (15px), `text-heading` (18px), `text-title` (24px), `text-display` (46px). Weights: 400 body, 500 labels/buttons, 600 headings max.
  - Radii & Shadows: `rounded-tag` (4px), `rounded-row` (7px), `rounded-control` (8px), `rounded-pill` (10px), `rounded-card` (12px), `rounded-panel` (14px); `shadow-ring`, `shadow-float`, `shadow-pop` (controls use ring shadows instead of borders).
  - Icons: Lucide via `src/components/ui/icons.tsx` (`ICON_STROKE` 1.15, `ICON_SIZE` `rail` 14px / `button` 16px).

## 6. Code Style & Quality Gates

- **Formatting (`.prettierrc.json`):** `semi: false`, `singleQuote: true`, `printWidth: 120`, `trailingComma: "all"`.
- **Linting (`bun run lint`):** Runs `oxlint --type-aware --deny-warnings .` (`.oxlintrc.json`) followed by `eslint . --max-warnings 0` (`eslint.config.js`). Any warning fails CI.
  - `typescript/no-explicit-any` and `typescript/no-floating-promises` are `error`.
  - `react/set-state-in-effect` and `react/exhaustive-deps` are `error` in `src/`.
  - `no-restricted-syntax` bans `process.env` outside `server/env.ts` and bans raw `<button>`/`<input>`/`<select>`/`<textarea>`, `role="button"`, arbitrary `text-[…]`/`rounded-[…]`, stock Tailwind sizes/radii, weights > `font-semibold`, and hex colors in `src/pages/**`, `src/components/**`, and `src/integrations/**` (compose `src/components/ui/` instead; `LEGACY_CHROME` exempt).
- **TypeScript (`tsconfig.json`):** `strict: true`, `noEmit: true`, `erasableSyntaxOnly`, `verbatimModuleSyntax` (`import type`), `noUncheckedIndexedAccess`, `noFallthroughCasesInSwitch`, `noImplicitOverride`. `bun run typecheck` uses `tsgo` (`@typescript/native-preview`).
- **Commits & Hooks:** Conventional commits enforced by `commitlint.config.js` (CI lints PR titles on squash merge). `.husky/pre-commit` runs `lint-staged`.
