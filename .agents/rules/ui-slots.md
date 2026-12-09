# Studio UI Customization Slots & Tokens (`.canvas/ui-theme.css`)

Semantic Canvas exposes stable `data-slot` hooks and `--ui-*` CSS custom properties across the native Rosco Studio shell so users and local AI agents can restyle the studio chrome safely without touching React source files.

## 1. Live-Reloading Override Stylesheet

- **Workspace file:** `.canvas/ui-theme.css` (created only on explicit write; never created passively on startup or `GET /api/ui-theme`).
- **Live reload:** Edits saved to `.canvas/ui-theme.css` (via the Appearance settings editor, external editor, MCP `update_ui_theme`, or `POST /api/ui-theme`) are watched by `UiThemeWatcher` and broadcast over WebSocket (`ui-theme:updated`) to inject/update `<style id="rosco-ui-theme">` in `<head>` with zero page reload, preserving selection and stage pan/zoom.
- **Emergency bypass:** Append `?reset-ui` (e.g. `http://127.0.0.1:4499/?reset-ui`) to bypass `.canvas/ui-theme.css` in the current browser tab without deleting the file.
- **REST routes:**
  - `GET /api/ui-theme` -> `{ exists, css, path, updatedAt }`
  - `POST /api/ui-theme` with `{ css: string }` -> writes `.canvas/ui-theme.css` (256 KiB cap) and broadcasts `ui-theme:updated`
  - `DELETE /api/ui-theme` -> deletes `.canvas/ui-theme.css` and broadcasts empty `ui-theme:updated`
- **MCP tools:**
  - `get_ui_theme()` -> returns `{ mode, exists, css, path, updatedAt }`
  - `update_ui_theme({ css?, reset? })` -> writes CSS or removes `.canvas/ui-theme.css` when `reset: true` (or blank `css`)

## 2. Core Shell `data-slot` Hooks

| Selector                        | Target Element                                                        | Notes                                                                        |
| ------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `[data-slot="app-shell"]`       | Root studio container (`CanvasPage`)                                  | Sets `--chrome-top`, `--rail-left`, `--chrome-left`, `--chrome-right`.       |
| `[data-slot="side-rail"]`       | Right-side icon islands (`SideRail`)                                  | Applied to both floating `<Toolbar>` islands and the docked wrapper `<div>`. |
| `[data-slot="brand-logo"]`      | Studio brand logo (`Logo` & top-bar `RoscoMark`)                      | Inline agent marks inside chat/toasts stay unaffected when hidden.           |
| `[data-slot="panel-icon"]`      | Panel tab icons & rail button icon wrappers                           | Wraps icons in `PanelIconTab`, `SideRail`, and `LayersRailToggle`.           |
| `[data-slot="header-controls"]` | Top bar controls cluster (`SessionHeaderControls`)                    | Holds token diff badge, Compare, Share, Plugins, Settings button.            |
| `[data-slot="layers-panel"]`    | Left Layers/Components/Tokens drawer (`LayersPanel`)                  | Also carries `data-panel-root=""`.                                           |
| `[data-slot="tokens-panel"]`    | Tokens section container (`TokensSection`)                            | Wraps theme picker and grouped token rows.                                   |
| `[data-slot="inspector"]`       | Right-hand property drawer (`Inspector`, `ElementPanel`, `PagePanel`) | Also carries `data-panel-root=""`.                                           |
| `[data-slot="activity-panel"]`  | Right-hand Agents/Activity/Memory drawer (`ActivityPanel`)            | Also carries `data-panel-root=""`.                                           |
| `[data-slot="prompt-bar"]`      | Unified prompt & copilot composer (`PromptBar`)                       | Docked at the foot of the Agents tab (`@canvas` & `@copilot` routing).       |
| `[data-slot="copilot-overlay"]` | Transient `@copilot` floating overlay (`CopilotOverlay`)              | Anchored to `prompt-bar` and portaled directly to `document.body`.           |

### Helpful Sub-Slots

- `[data-panel-root]` — present on every `<Panel>` root (`layers-panel`, `inspector`, `activity-panel`) so `PagesPanel` measurements and scrollbar-hiding rules remain intact when `data-slot` is specialized.
- `[data-slot="panel-header"]`, `[data-slot="panel-body"]`, `[data-slot="panel-tabs"]`, `[data-slot="panel-icon-tab"]`, `[data-slot="panel-search"]`
- `[data-slot="comments-panel"]`, `[data-slot="comment-draft-pin"]`
- `[data-slot="top-bar"]` (`data-variant="canvas" | "docked" | "solid"`), `[data-slot="bar-pill"]`
- `[data-slot="toolbar"]`, `[data-slot="toolbar-button"]`, `[data-slot="toolbar-dot"]`, `[data-slot="plugin-tool-button"]`

## 3. Root `--ui-*` CSS Custom Properties

| Variable                  | Default            | Purpose                                                                                                                                |
| ------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `--ui-surface-bg`         | `var(--surface)`   | Background of core panels (`layers-panel`, `inspector`, `activity-panel`, `prompt-bar`) and panel headers.                             |
| `--ui-surface-elevated`   | `var(--surface)`   | Background of floating pills, toolbars, docked top bar, and docked side rail.                                                          |
| `--ui-backdrop-blur`      | `0px`              | Backdrop blur applied to core panels/rails/bars when `html[data-ui-theme-active]` is present.                                          |
| `--ui-border-color`       | `var(--line-soft)` | Border color for docked panels, panel headers, and composer dividers.                                                                  |
| `--ui-rail-width`         | `40px`             | Width of vertical icon rails (`SideRail`, `LayersRailToggle`, `Toolbar`).                                                              |
| `--ui-left-drawer-width`  | `264px`            | Default width of `layers-panel` (read dynamically by `CanvasPage` chrome layout).                                                      |
| `--ui-right-drawer-width` | `280px`            | Default width of `activity-panel` (read dynamically by `CanvasPage` chrome layout).                                                    |
| `--ui-panel-padding`      | `12px`             | Horizontal padding for composer and panel sections.                                                                                    |
| `--ui-radius`             | `14px`             | Corner radius for floating panels (`BarPill` scales via `calc(var(--ui-radius) - 4px)`, `Toolbar` via `calc(var(--ui-radius) - 2px)`). |
| `--ui-accent`             | `var(--brand)`     | Studio brand accent (`--color-brand`, `::selection`, focus elevation rings).                                                           |

## 4. Stacking-Context & Accessibility Safety

- **Portals:** `Modal`, `Popover`, `DropdownMenu`, `ContextMenu`, `Select`, `Tooltip`, `ConfirmDialog`, and `Toast` all portal explicitly to `document.body`. Applying `backdrop-filter`, `transform`, or `opacity` to `[data-slot="layers-panel"]`, `[data-slot="inspector"]`, `[data-slot="activity-panel"]`, `[data-slot="side-rail"]`, or `[data-slot="bar-pill"]` will never trap popovers, menus, or tooltips underneath adjacent panels.
- **Reduced transparency:** `src/styles.css` includes a `@media (prefers-reduced-transparency: reduce)` fallback forcing opaque `var(--surface)` backgrounds and disabling `backdrop-filter`. Custom translucent themes should also provide an explicit `@media (prefers-reduced-transparency: reduce)` fallback.

## 5. Copy-Paste Recipes

### Frosted Glass (with Reduced-Transparency Fallback)

```css
/* rosco:ui-theme preset:frosted-glass */
:root {
  --ui-surface-bg: rgba(255, 255, 255, 0.74);
  --ui-surface-elevated: rgba(255, 255, 255, 0.82);
  --ui-backdrop-blur: 16px;
  --ui-border-color: rgba(17, 17, 17, 0.08);
}

.dark {
  --ui-surface-bg: rgba(26, 26, 28, 0.74);
  --ui-surface-elevated: rgba(32, 32, 36, 0.82);
  --ui-backdrop-blur: 16px;
  --ui-border-color: rgba(255, 255, 255, 0.12);
}

:is(
  [data-slot='layers-panel'],
  [data-slot='inspector'],
  [data-slot='activity-panel'],
  [data-slot='side-rail'],
  [data-slot='toolbar'],
  [data-slot='bar-pill'],
  [data-slot='top-bar'][data-variant='docked']
) {
  -webkit-backdrop-filter: blur(var(--ui-backdrop-blur)) saturate(140%);
  backdrop-filter: blur(var(--ui-backdrop-blur)) saturate(140%);
  border: 1px solid var(--ui-border-color);
}

:is(
  [data-slot='layers-panel'] [data-slot='panel-header'],
  [data-slot='inspector'] [data-slot='panel-header'],
  [data-slot='activity-panel'] [data-slot='panel-header'],
  [data-slot='prompt-bar']
) {
  background-color: transparent;
}

@media (prefers-reduced-transparency: reduce) {
  :root,
  .dark {
    --ui-surface-bg: var(--surface);
    --ui-surface-elevated: var(--surface);
    --ui-backdrop-blur: 0px;
  }

  :is(
    [data-slot='layers-panel'],
    [data-slot='inspector'],
    [data-slot='activity-panel'],
    [data-slot='side-rail'],
    [data-slot='toolbar'],
    [data-slot='bar-pill'],
    [data-slot='top-bar'][data-variant='docked']
  ) {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    background-color: var(--surface);
  }
}
```

### Hide Brand Logo

```css
/* rosco:ui-theme */
[data-slot='brand-logo'] {
  display: none;
}
```

### Compact Studio

```css
/* rosco:ui-theme preset:compact-studio */
:root {
  --ui-panel-padding: 8px;
  --ui-rail-width: 34px;
  --ui-left-drawer-width: 232px;
  --ui-right-drawer-width: 256px;
  --ui-radius: 10px;
}

[data-panel-root] [data-slot='panel-header'] {
  height: 36px;
  padding-left: 10px;
  padding-right: 8px;
}
```

### Custom Accent Color

```css
/* rosco:ui-theme */
:root {
  --ui-accent: #7c3aed;
}

.dark {
  --ui-accent: #a78bfa;
}
```

### Panel Icon Overrides

```css
/* rosco:ui-theme */
[data-slot='panel-icon'] svg {
  stroke-width: 1.5;
  color: var(--ui-accent);
}
```
