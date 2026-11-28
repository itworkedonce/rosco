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
