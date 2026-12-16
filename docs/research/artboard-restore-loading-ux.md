---
topic: artboard-restore-loading-ux
date: 2026-12-16
status: proposed
---

# Artboard Restore & Cold-Mount Loading UX

## Context

When an artboard/artifact is deleted (via UI Delete, `Cmd+Z`, or the `delete_artifact` MCP tool) and then restored via `AiUndoRingBuffer` (`Cmd+Z` or the floating prompt turn `<` / `>` arrows), its `FrameView` and `<iframe>` were unmounted on deletion and must cold-mount again via `<iframe src="/_preview/:frameId">`.

During the brief iframe boot window (HTML fetch, tokens/fonts, `frame-runtime.js` init, and first paint), the user currently sees the frame's `before:bg-white` empty rectangle flash before the artwork paints.

A naive `opacity: 0` gate on `FrameView` until `onLoad` was tested and rejected: it hides the white box, but introduces an awkward ~0.5–1s visual desync where the Layers panel DOM tree already lists the restored artboard while the canvas spot remains visibly blank.

## External Sources

- Observed interactively during Rosco Studio `delete_artifact` + floating-turn `<` / `>` undo testing (2026-12-16).

## Decision / Influence on Rosco

Deferred for a future polish pass. Recommended UX/engineering candidates to evaluate when ready:

1. **Option A — Dormant Iframe Tombstone Pool (0 ms visual restore, best UX for undo & floating turns):**
   - Keep the last 1–3 recently deleted artboard `<iframe>` instances mounted but hidden (`visibility: hidden; pointer-events: none` or parked offscreen) for a short window (e.g., while a floating prompt turn is open, or for 30–60 seconds after delete).
   - Undoing a deletion simply un-hides the already-painted iframe in **0 ms** with zero reload, zero white flash, and zero Layers-vs-canvas desync.
   - Trade-off: Slight temporary memory footprint for 1–3 hidden iframes, easily bounded by an LRU cap + TTL cleanup.

2. **Option B — Cached Frame Thumbnail Backdrop (instant visual placeholder, low memory):**
   - Snapshot or reuse the frame's last rendered preview image before unmount, and render it as the artboard's temporary backdrop while the fresh `<iframe>` boots underneath, crossfading (`80–120 ms`) once `runtimeReady` fires.
   - Trade-off: Requires keeping a lightweight thumbnail cache in memory; slight blur during the ~50–150 ms boot window, then crisp live DOM.

3. **Option C — Intentional Rosco Loading State (minimal shimmer / `<DotMatrix />`):**
   - Replace the stark blank `before:bg-white` backing during `!runtimeReady` with a subtle studio-toned surface (`bg-paper` / gentle shimmer or Rosco's `<DotMatrix />` indicator matching `CopilotOverlay` and streaming artboard chrome), fading out cleanly when `runtimeReady` fires.
   - Trade-off: Still shows a brief loading state, but makes it feel intentional and synchronized with the Layers panel rather than looking like a broken empty artboard.

4. **Rejected Alternative — Blank `opacity: 0` Hide Until `onLoad`:**
   - Hiding the entire `FrameView` wrapper until load eliminates the white flash, but leaves the canvas visually empty while the Layers panel already shows the restored artboard's DOM tree.

## Target Files

- `src/components/FrameView.tsx` — iframe boot transition, optional thumbnail backdrop, or studio loading placeholder.
- `src/components/Stage.tsx` — optional dormant tombstone iframe pool for recently deleted frames.
- `src/components/PromptBar.tsx` — floating-turn lifecycle hooks if tombstone lifetime is scoped to active turns.
