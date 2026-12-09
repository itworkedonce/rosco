# Rosco Semantic Canvas — Roadmap

## Completed Milestones

### Phase 0 — Contracts & HTML5 Design-System Skeleton

- Established `packages/local-contracts`, `packages/design-engine`, `packages/local-mcp`, and `design-system/` (`tokens.css`, `DESIGN.md`, `artifacts/`, `components/`).
- Defined canonical `ProjectionKind`, `DomPatchOp`, `LayoutInspectionReport`, and `LOCAL_MCP_TOOLS` contracts.

### Phase 1 — Strip Cloud, Auth & SQL DB (`chore/prune-cloud-db`)

- Removed `better-auth`, PGlite, Drizzle ORM, PostHog telemetry, and cloud/billing/account routes.
- Implemented `server/localStore.ts` and `.rosco-runtime.json` so `bun run dev` boots directly into a local-first `default` canvas.

### Phase 2 — Real-Time HTML5 Design Engine & Canvas Sync (`feat/design-engine`)

- Built `packages/design-engine` (`store.ts`, `renderer.ts`, `sync.ts`, `patcher.ts`, `linter.ts`) backed by plain HTML5, `tokens.css`, flat `@scope` components, and optional keyed `.data.yaml` + leaf `data-field` bindings.
- Wired `/_preview/:frameId`, `morphdom` hot updates, the property inspector, and `bun run sync:data`.

### Phase 3 — Local `stdio` MCP Server (`feat/local-mcp`)

- Built `packages/local-mcp` (`stdio.ts`, `bridge.ts`, `tools.ts`) with `@modelcontextprotocol/sdk`, dual-mode live HTTP/WS bridge + headless disk fallback, strict `stdout` JSON-RPC framing, and `scripts/verify-mcp.ts`.

### Phase 4 — Multi-Workspace Switcher & Single-Player File Loop

- Added hot-reloading multi-workspace switching (`POST /api/workspace/open`, `WorkspaceSwitcher`, clean `fs.watch` teardown) and starter scaffolding.
- Implemented immediate MCP disk flushes, `Bun.hash` self-echo suppression, and the intent-labeled 20-entry `AiUndoRingBuffer` (`POST /api/undo-ai`).

### Phase 5 — Session Engine, Plugin Harness & Fast MCP Runtime

- Split write policy: immediate disk flushes for MCP mutations vs. `100–150 ms` `DebouncedHashGuardedWriter` for 60fps UI drags.
- Added transactional `batch_patch`, live browser RPC layout/screenshot inspection, `tokenAwareness` diagnostics, and the initial sandboxed plugin harness.

### Phase 6 — Core Studio Kernel, Spatial Layout & Plugin Microkernel

- Added `{ x, y }` spatial artboard coordinates (`layoutStore.ts` / `.canvas/layout.json`), unified the right-hand plugin host into `PluginDock` (`sandbox="allow-scripts"`), and exposed MCP plugin-authoring tools (`get_plugin_contract`, `list_plugins`, `read_plugin`, `write_plugin`, `toggle_plugin`).

### Phase 7 — Prompt-Driven Core UI Customization & Agent Polish

- Added semantic `data-slot` hooks and `.canvas/ui-theme.css` live `--ui-*` token overrides (`src/lib/uiTheme.ts`, `get_ui_theme` / `update_ui_theme` MCP tools, `?reset-ui`).
- Preserved unified 5-tab Settings, `agentSettings.ts`, `localCopilot.ts`, and `copilotSettings.ts`; ensured floating overlays portal to `document.body`.

### Phase 8 — Senior Engineering Red-Team & Systems Stress Audit

- Audited and hardened 6 domains (**13 P0, 6 P1** fixed and verified in [phase-8-red-team-report.md](./phase-8-red-team-report.md)):
  - Undo coalescing (`800 ms`) & `exceptClientId` / monotonic `updatedAt` WS guards.
  - Box-model-aware Flex/Grid drag & `patcher.ts` `reorder_node` cleanup.
  - Recursive `<rosco-use>` slot expansion & component watcher closure.
  - Standalone HTML export integrity, sandbox/CORS hardening, and runtime fault recovery.

### Phase 9 — Differential Audit, Hidden MVP Restoration & Plugin Parity

- Completed differential audit against `c5760ff9` ([phase-9-audit-report.md](./phase-9-audit-report.md)).
- Restored daily design tools, `CommentsPanel` + `ActivityPanel`/`SideRail` `'comments'` tab, comment anchor/reply sync, `POST /api/redo-ai` (`Cmd+Shift+Z`), and `writeConflict` banner.
- Added `registerTool` left-rail plugin registration, `import-studio.ts` multi-step `SourcePicker`, and inline SVG icon parity across all 6 starter plugins.

### Deep Rename — Doop → Rosco (`2026-12-04`)

- Full codebase rebrand across 687 files and 32 renamed paths ([rebrand-rosco.md](./rebrand-rosco.md)): `<rosco-use>`, `/* @rosco-fonts:start */`, `rosco:local-copilot`, `.rosco-runtime.json`, `cli/rosco.ts`, and rebuilt CLI/extension artifacts.

---

## Active & Upcoming Initiatives

- **Tauri v2 Desktop Shell (`feat/tauri-desktop`):** Wrap Rosco in a native Tauri v2 shell with sidecar lifecycle management, native workspace switching, and clean production HTML export. See [plans/tauri-desktop.md](./plans/tauri-desktop.md).

---

## Known Baseline Gaps

Tracked from [rebrand-rosco.md](./rebrand-rosco.md) (pre-existing at baseline):

- `scripts/verify-phase9.ts` fails at line 411 (`undefined !== 0` on `layoutReverted.data.positions['artifacts/starter.html']?.x`).
- `tests/roscoCli.test.ts` / `vitest` fail due to missing `../server/screenshot.ts` in `tests/browser.ts`.
- `tests/roscoCliPackage.test.ts` (`carries its own version and one dependency-free file`) fails on `npm pack --dry-run --json`.
- `scripts/build-chatgpt-plugin.mjs` fails when `zip` is not in `$PATH`.
