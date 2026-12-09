# Rosco Copilot & `@canvas` Proposal Schemas

This document records the structured JSON/CSS proposal schemas and unified MCP tool-calling loop supported by the in-app `@copilot` and `@canvas` prompt bar (`src/lib/localCopilot.ts`, `src/components/PromptBar.tsx`, `src/components/CopilotOverlay.tsx`).

## 0. Unified MCP Tool Calls (All 21 Tools)

In-app `@copilot` and `@canvas` share the exact same 21-tool registry (`packages/local-mcp/src/tools.ts`) as external MCP clients via `GET /api/mcp/tools` and `POST /api/mcp/call` (`server/index.ts`, `api.callMcpTool` in `src/lib/api.ts`).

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
- **Multi-turn read-only loop:** When a reply emits only read-only MCP tools (`list_artifacts`, `read_artifact`, `query_tokens`, `get_design_rules`, `check_tokens`, `inspect_layout`, `get_computed_bounds`, `capture_screenshot`, `get_selection`, `list_plugins`, `read_plugin`, `get_plugin_contract`, `get_ui_theme`), `submitLocalCopilotPrompt` executes them automatically (up to 4 turns) and feeds results back to the model.
- **Mutating tool calls:** Auto-applied in `@canvas` mode (`PromptBar.tsx`), or rendered with **Run N MCP Tool(s)** and **< 1 ms Undo** in `CopilotOverlay.tsx` via `applyCopilotToolCallsProposal()`.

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
  - In `@canvas` mode, `PromptBar.tsx` auto-applies `tokenProposal`. In `@copilot` mode, `CopilotOverlay.tsx` renders **Purge Tokens** / **Delete Tokens** and **< 1 ms Undo**.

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
