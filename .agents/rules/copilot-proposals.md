# Rosco `@app` & `@canvas` Proposal Schemas

This document records the structured JSON/CSS proposal schemas, naming boundaries, and unified MCP tool-calling loop supported by the in-app `@app` and `@canvas` prompt composers (`src/lib/localCopilot.ts`, `src/lib/copilot/*`, `src/lib/promptComposer.ts`, `src/components/PromptBar.tsx`, `src/components/FloatingPromptTurn.tsx`, `src/components/CopilotOverlay.tsx`).

## Naming Boundary (UI vs. Frozen Internal Contracts)

- **User-facing brand & routing:** **Rosco**, `@canvas` (instant artboard/token mutations with coalesced `⌘Z` undo), and `@app` (studio chrome, `.canvas/ui-theme.css`, plugins & design proposals — confirmation-gated by default). `@copilot` is accepted only as a silent input alias for `@app` in `resolvePromptRoute`.
- **Frozen internal identifiers (do not rename without migration):** `src/lib/localCopilot.ts` (public facade), `src/lib/copilotSettings.ts`, `rosco:local-copilot` localStorage key, `POST /api/copilot/chat`, `GET /api/copilot/ping`, and `[data-slot="copilot-overlay"]`.
- **New extractions:** Prefer `Rosco` / `Prompt` naming for newly created components or helpers (e.g., `FloatingPromptTurn.tsx`, `promptComposer.ts`) while keeping the frozen facades and contracts intact.

## 0. Unified MCP Tool Calls (All 21 Tools)

In-app `@app` and `@canvas` share the exact same 21-tool registry (`packages/local-mcp/src/tools.ts`) as external MCP clients via `GET /api/mcp/tools` and `POST /api/mcp/call` (`server/index.ts`, `api.callMcpTool` in `src/lib/api.ts`).

- **Single tool call:**
  ```json
  {
    "tool": "write_html",
    "args": { "artifactId": "starter", "html": "...", "intent": "..." },
    "intent": "<short summary>"
  }
  ```
- **Batch tool calls:**
  ```json
  {
    "toolCalls": [
      { "tool": "update_token", "args": { "name": "--brand", "value": "#111", "intent": "..." } },
      { "tool": "write_html", "args": { "artifactId": "starter", "html": "...", "intent": "..." } }
    ],
    "intent": "<short summary>"
  }
  ```
- **Multi-turn read-only loop:** When a reply emits only read-only MCP tools (`list_artifacts`, `read_artifact`, `query_tokens`, `get_design_rules`, `check_tokens`, `inspect_layout`, `get_computed_bounds`, `capture_screenshot`, `get_selection`, `list_plugins`, `read_plugin`, `get_plugin_contract`, `get_ui_theme`), `submitLocalCopilotPrompt` executes them automatically and feeds results back to the model.
- **Mutating tool calls:** Auto-applied in `@canvas` mode (`autoExecuteMutations: true` with coalesced `AiUndoRingBuffer` rollback), or confirmation-gated in `@app` mode via **Run N MCP Tool(s)** / **Apply UI Theme** (with in-memory CSS preview) in `CopilotOverlay.tsx` and inline in `FloatingPromptTurn.tsx`.

## 1. Artwork Token Deletion & Purge (`design-system/tokens.css`)

- **Purge all artwork tokens:**
  ```json
  { "purgeTokens": true, "intent": "<short summary>" }
  ```
- **Delete specific artwork tokens:**
  ```json
  { "deleteTokens": ["--token-a", "--token-b"], "intent": "<short summary>" }
  ```
- **Execution & Undo:**
  - Parsed by `parseCopilotTokenProposal()` and applied by `applyCopilotTokenProposal()` in `src/lib/localCopilot.ts`.
  - Calls `api.deleteTokens(canvasId, { names, purgeAll, intent })` → `POST /api/canvases/:id/tokens/delete` → `localStore.deleteTokensAsync(...)` (`server/localStore.ts`).
  - Validates alias dependencies against remaining tokens, stages deletions in `design-engine` (preserving `/* @rosco-fonts:start */`), writes `design-system/tokens.css` atomically, and pushes a single `AiUndoRingBuffer` snapshot (`Cmd+Z` / `Ctrl+Z`).
  - In `@canvas` mode, `sendPrompt` (`src/lib/promptComposer.ts`) auto-applies `tokenProposal`. In `@app` mode, `CopilotOverlay.tsx` and `FloatingPromptTurn.tsx` render **Purge Tokens** / **Delete Tokens** and **< 1 ms Undo**.

## 2. Artboard DOM / Style Batch Patch

```json
{
  "artifactId": "<frameId>",
  "intent": "<short summary>",
  "operations": [{ "id": "<exact data-rosco-id>", "styles": { "background-color": "..." }, "text": "..." }]
}
```

- Parsed by `parseCopilotPatchProposal()` and applied via `api.batchPatch(...)`.
- Never invent an `id` or pass `frameId` unless it appears as a `data-rosco-id` element in the active artboard.

## 3. Studio Shell UI Theme Overrides (`.canvas/ui-theme.css`)

- **Apply CSS overrides:**
  ```json
  { "uiThemeCss": "<css>", "intent": "<short summary>" }
  ```
  (Or a fenced ` ```css ` block targeting `[data-slot="..."]` or `--ui-*` variables; see `.agents/rules/ui-slots.md`.)
- **Reset studio shell UI theme:**
  ```json
  { "uiThemeReset": true, "intent": "<short summary>" }
  ```
- Parsed by `parseCopilotUiThemeProposal()` and applied via `applyCopilotUiThemeProposal()` (`api.saveUiTheme` / `api.resetUiTheme`).
