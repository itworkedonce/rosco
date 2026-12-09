---
name: visual-audit
description: Performs opt-in browser and visual inspection for UI, CSS token, --ui-* theme override, or artboard layout changes. Activate only when UI appearance, studio chrome slots, light/dark modes, or visual layout must be verified in a browser.
---

# Visual Audit

1. **Confirm the local dev server:**
   - Verify the app is reachable (e.g., `http://127.0.0.1:4499`) or start it with `bun run dev`.

2. **Inspect target slots and tokens:**
   - Reference `.agents/rules/ui-slots.md` for `data-slot` hooks (`app-shell`, `side-rail`, `layers-panel`, `inspector`, `activity-panel`, `prompt-bar`, `copilot-overlay`, `top-bar`) and `--ui-*` CSS variables.

3. **Verify themes, reduced transparency, and bypass:**
   - Check both light mode and `.dark` mode.
   - Verify `@media (prefers-reduced-transparency: reduce)` forces opaque `var(--surface)` backgrounds and disables `backdrop-filter`.
   - Confirm `?reset-ui` (`http://127.0.0.1:4499/?reset-ui`) bypasses `.canvas/ui-theme.css` without deleting it.

4. **Verify floating overlay portals:**
   - Confirm `Modal`, `Popover`, `DropdownMenu`, `ContextMenu`, `Select`, `Tooltip`, `ConfirmDialog`, and `Toast` portal to `document.body` and render above adjacent panels.

5. **Capture screenshots only if requested and clean up:**
   - Take targeted screenshots only when explicitly asked.
   - Remove any temporary `.canvas/ui-theme.css` overrides (`DELETE /api/ui-theme` or delete the file) and temporary screenshots afterward.

## Gotchas

- **Opt-in only:** Never run visual or browser inspection unasked on pure logic or backend refactors; keep vision/screenshot payloads out of routine turns.
- **Portal trapping:** Floating overlays must portal to `document.body` so `backdrop-filter`, `transform`, or `opacity` on panels never traps menus or popovers.
- **Clean workspace:** Never commit temporary screenshots or `.canvas/ui-theme.css`.
