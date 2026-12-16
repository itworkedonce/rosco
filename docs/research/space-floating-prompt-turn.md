---
topic: space-floating-prompt-turn
date: 2026-12-11
status: adopted
---

# Stay-Open Floating Prompt Turn on Space

## Context

In a local-first canvas workflow where the live spread is the primary visual medium, reserving permanent chrome for a text input box takes up canvas space when the user is just viewing or nudging elements. Opening a compact, stay-open floating turn on Space (when not typing in a text field or panning) lets the user prompt or dictate on the current selection or canvas, iterate visually until the result looks right, and explicitly Save or Discard the turn.

## External Sources

- Rosco Semantic Canvas notebook context (`docs/ARCHITECTURE.md`, .agents/rules/copilot-proposals.md, .agents/rules/ui-slots.md, and conversation design notes):
  - Keep floating overlays anchored and portaled to document.body so parent containers or backdrop-filter sidebars do not clip or trap them[cite: 1, 15].
  - Keep visual canvas/token edits tracked in AiUndoRingBuffer (`Cmd+Z` / `Ctrl+Z`) via atomic disk writes, while keeping Copilot chat messages, health pings, and unconfirmed/discarded turn previews outside the undo stack[cite: 1, 3, 17].
  - Support explicit @canvas vs. @copilot routing through PromptBar / CopilotOverlay and localCopilot.ts (`POST /api/copilot/chat` & `POST /api/copilot/ping`)[cite: 1, 3, 15].

## Decision / Influence on Rosco

- Sleek Stay-Open Pill (`max-width: ~320px`, portaled to `document.body`):
  - Composing state: Compact row with a scope/target chip (`Sel (N)` or Canvas, @canvas / @copilot toggle) and an input field (`Space` opens when non-typing and not panning, Enter submits, Esc dismisses/discards).
  - Iterating state (stays open after submit): Keeps a minimal 1–2 line reply summary (a concise diff badge for @canvas since the live canvas shows the result, or a short 1–2 line reply for `@copilot`), keeps the input ready for follow-up nudges, and provides Save (`Cmd+Enter` or click) and Discard (`Esc` or click).
- Turn Lifecycle & Undo Discipline:
  - Capture a turnBaseline snapshot on turn start without pushing intermediate nudges to AiUndoRingBuffer.
  - Save: Commits the final turn state atomically to disk and records a single AiUndoRingBuffer checkpoint from turnBaseline to the final state.
  - Discard: Restores turnBaseline cleanly and closes the floating box without polluting AiUndoRingBuffer or leaving stray edits.
- System Constraint for Floating Turns: Keep model responses concise and visual-first (short diff summary for @canvas edits; ≤ 2 short sentences for @copilot unless detail is requested).

## Target Files

- `src/components/FloatingPromptTurn.tsx` & `src/components/PromptBar.tsx` — on-demand `Space` invocation, scope/target routing (`@canvas` / `@app` with `@copilot` alias), inline `@app` proposal review/preview controls, and stay-open turn controls (`Save` / `Discard` / `<` `>` history navigation).
- `src/lib/promptComposer.ts` — shared prompt routing, direct command parsers, and turn send pipeline.
- `src/components/CopilotOverlay.tsx` — anchored floating turn/proposal rendering portaled to `document.body`.
- `src/pages/CanvasPage.tsx` — guard `Space` key handling against text inputs, inline editors, and pan mode, and wire turn baseline / `Save` / `Discard` lifecycle.
- `src/lib/history.ts` — ensure `Save` records a single atomic `AiUndoRingBuffer` entry while `Discard` and `@app` replies stay out of the undo stack.
