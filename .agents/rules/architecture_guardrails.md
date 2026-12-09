# Project Architecture & Stack Guardrails

These rules apply permanently across all phases, orchestrators, and subagents in this repository.

## 1. Runtime & Language Standard

- **Package Manager & Script Runner:** Use Bun (`bun install`, `bun run`, `bunx`).
- **Portable TypeScript Imports:** Always use standard `node:*` built-ins (`node:fs`, `node:path`, `node:crypto`) rather than proprietary `Bun.*` APIs so all modules remain 100% compatible with Node 22+, Vite, and Tauri.
- **No Proprietary DSLs or Compilers:** Never introduce `.astro` frontmatter, JSX template compilers, Mustache/Handlebars (`{{...}}`), `data-bind`, `data-loop`, or custom schema languages.

## 2. Local-First Scope

- No authentication (`better-auth`), SQL databases (`PGlite`, `Drizzle`), telemetry (`PostHog`), cloud sync, or billing/account flows.
- Single implicit local workspace (`id: "default"`) backed by Git-tracked files on disk.

## 3. HTML5, CSS Tokens & Component Rules

- **Authoring Format:** Pure HTML5 documents in `design-system/artifacts/` (`<name>.html`, `<name>.web.html`, `<name>.slides.html`, `<name>.spec.html`).
- **Design Tokens:** Style components and non-`scratchpad` artifacts using CSS custom properties (`var(--token)`) defined in `design-system/tokens.css`.
- **Flat Components (No Shadow DOM):** Reusable components live in `design-system/components/<tag-name>.html` using native HTML5 `<slot>` and CSS `@scope`—never `shadowrootmode` or Shadow DOM.
- **Layout Modes:** Default to CSS Flex/Grid (`flow` mode). Only use `position: absolute` (`pinned` mode) for floating badges or callouts.

## 4. Keyed `.data.yaml` & `data-field` Guardrails

- Structured data lives in optional sibling keyed YAML files (`<name>.data.yaml`) bound to HTML elements via `data-field="dot.path"`.
- **No Numeric Array Indices:** Reject any `data-field` path containing numeric segments (e.g., `plans.0.price`). Always require stable map keys (e.g., `plans.pro.price`).
- **Leaf-Only Text Protection:** Text-bound `data-field` attributes may only target leaf elements with no child HTML tags. Refuse text write-backs (`disposition: "REFUSED"`) if the element contains child elements.
- **Tag-Aware Bindings:** Update `src` on `<img>`, `href` on `<a>`, and `textContent` on leaf text elements.
- **Graceful Fallback:** If a sibling `<name>.data.yaml` is missing or deleted, preserve the inline HTML fallback content and emit a non-fatal warning.

## 5. Native Core vs. Sandboxed Plugin Microkernel Boundary

- **Native Core (`src/components/`):** Directly authors canonical project artifacts (`design-system/artifacts/*.html`, `design-system/tokens.css`, `design-system/components/<tag>.html`, `.canvas/layout.json`) at 60fps, requires rich browser ergonomics (collapsible drag-and-drop trees, unclipped portal color pickers/popovers, drag-to-canvas insertion, global shortcuts `Cmd+Z` / `Cmd+K` / arrow nudging), or controls global workspace state (unified 5-tab Rosco Settings, Fonts & Agents configuration, Project Memory, Workspace Switcher, AI Undo, Compare, Share).
  - Canonical React core panels (`LayersPanel`, `PagesPanel`, `TokensSection`, `ComponentsPanel`, `Inspector`, `ElementPanel`, `PagePanel`, `ActivityPanel` including `CommentsPanel` and `MemoryPanel`, `CanvasComments`, `SideRail`, and the 5-tab `SettingsModal` hosting `GeneralSettings`, `AppearanceSettings`, `FontsSettingsPane`, `AgentsSettingsPane`, `PluginsSettingsPane`) live natively in `src/components/` and mount directly in `src/pages/CanvasPage.tsx` and `src/components/Stage.tsx`.
  - Core panel mutations and font/memory writes route through `LocalStore` and `DesignEngine`, recording HTML/token snapshots in `AiUndoRingBuffer` for sub-millisecond `< 1 ms` rollback and keeping `.canvas/layout.json`, `.canvas/comments.json`, `.canvas/fonts.json`, and `.canvas/memory.json` authoritative without iframe reload loops.
- **Sandboxed Plugin Microkernel (`PluginDock` with `sandbox="allow-scripts"`, strictly NO `allow-same-origin`):** Hosts default Studio Tools (`responsive-viewport`, `a11y-layout-lens`, `import-studio`), opt-in extensions disabled by default (`webhooks`, `git-sync`, `studio-buddy`), Phase 8 developer plugins, and custom extensions authored via MCP `write_plugin`.
  - Plugins execute inside isolated `<iframe sandbox="allow-scripts">` frames fed by `ActiveTabContextGate`, with `plugin-contract.d.ts` synced byte-for-byte between `.canvas/plugin-contract.d.ts` and `packages/plugin-contract/plugin-contract.d.ts` (`< 150` lines).
  - Stage SVG overlays emitted via `renderStageOverlay` mount inside `<svg id="stage-plugin-overlay">` inside `.world` (`Stage.tsx`) with `overflow: visible` and `pointer-events: none` so overlays lock 1:1 with pan/zoom transforms.
