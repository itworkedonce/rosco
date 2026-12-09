# Rosco (Semantic Canvas)

**Rosco** is a local-first HTML5/CSS design canvas editor for humans and AI agents. Designs are stored directly on disk as plain HTML5 artboards, CSS tokens, and keyed YAML/JSON files—rendered live in the browser and edited by AI agents over a built-in local MCP server.

## Key Features

- **Native Canvas Editor (`src/`)** — React-based stage, layers, inspector, tokens, and live UI theming (`--ui-*`).
- **HTML5 Design Engine (`packages/design-engine/`)** — `<rosco-use>` component slot compilation, scoped CSS hoisting, font injection, and undo history (`AiUndoRingBuffer`).
- **Local-First Server (`server/`)** — Bun HTTP/WebSocket server persisting artifacts, tokens, comments, and layout directly to disk.
- **21-Tool Local MCP (`packages/local-mcp/`)** — Low-latency stdio MCP server for AI agents to inspect, edit, and theme the canvas.
- **Sandboxed Plugins (`src/components/PluginDock.tsx`, `.canvas/plugins/`)** — Isolated `allow-scripts` iframe microkernel.

## Quick Start

```bash
bun install
bun run dev
```

## Verification

```bash
bun run verify:fast
bun run verify:all
```

## Documentation

- [docs/INDEX.md](./docs/INDEX.md) — Architecture, roadmap, and design system docs.
- [AGENTS.md](./AGENTS.md) — Project map, guardrails, and verification gates.
