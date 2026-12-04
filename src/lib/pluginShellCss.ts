/**
 * Native Doop inspector stylesheet & theme variables injected into sandboxed plugin srcDoc iframes.
 * Mirrors light (:root) and dark (.dark) design tokens from src/styles.css.
 */
export const PLUGIN_SHELL_CSS = `
:root {
  color-scheme: light;
  --paper: #fdfdfd;
  --canvas: #f5f5f5;
  --paper-deep: #f0f0f0;
  --surface: #ffffff;
  --sub: #f7f7f7;
  --ink: #111111;
  --ink-soft: #5f5e5b;
  --ink-faint: #9c9b99;
  --ink-ghost: #b8b8b8;
  --line: #dcdcdc;
  --line-soft: #ececec;
  --code: #17171b;
  --code-ink: #e9e9ee;
  --brand: #0177d3;
  --brand-soft: rgba(1, 119, 211, 0.12);
  --accent-ink: #d0341f;
  --success: #1fc16b;
  --success-ink: #0f7a45;
  --warning: #ff8447;
  --warning-ink: #a8481a;
  --shadow-ring: 0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px -1px rgba(0, 0, 0, 0.06);
  --shadow-ring-focus: 0 0 0 2px rgba(1, 119, 211, 0.22), 0 0 0 1px rgba(1, 119, 211, 0.55);
  --radius-tag: 4px;
  --radius-row: 7px;
  --radius-control: 8px;
  --font-ui: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-mono: 'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

html.dark, .dark {
  color-scheme: dark;
  --paper: #141414;
  --canvas: #141414;
  --paper-deep: #2a2a2a;
  --surface: #1c1c1c;
  --sub: #242424;
  --ink: #f2f2f2;
  --ink-soft: #a9a8a5;
  --ink-faint: #7a7976;
  --ink-ghost: #5c5c5c;
  --line: rgba(255, 255, 255, 0.13);
  --line-soft: rgba(255, 255, 255, 0.08);
  --brand: #3a9bef;
  --brand-soft: rgba(58, 155, 239, 0.16);
  --accent-ink: #ff6b57;
  --success: #2fd47c;
  --success-ink: #6fd8a0;
  --warning: #ff9a66;
  --warning-ink: #ffb58c;
  --shadow-ring: 0 0 0 1px rgba(255, 255, 255, 0.09), 0 1px 2px rgba(0, 0, 0, 0.35);
  --shadow-ring-focus: 0 0 0 2px rgba(58, 155, 239, 0.32), 0 0 0 1px rgba(58, 155, 239, 0.65);
}

* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  font-family: var(--font-ui);
  font-size: 12px;
  line-height: 1.4;
  color: var(--ink);
  background: transparent;
  -webkit-font-smoothing: antialiased;
}
body {
  padding: 8px 10px 12px;
}
button, input, select, textarea {
  font: inherit;
  color: inherit;
}
code, .doop-mono {
  font-family: var(--font-mono);
}

/* Scrollbar hiding matching Doop PanelBody */
* { scrollbar-width: thin; scrollbar-color: var(--line) transparent; }

/* Sections & Headers */
.doop-stack { display: flex; flex-direction: column; gap: 8px; }
.doop-section {
  border-bottom: 1px solid var(--line-soft);
  padding: 8px 0 10px;
}
.doop-section:last-child { border-bottom: none; padding-bottom: 2px; }
.doop-section-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}
.doop-section-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-soft);
  letter-spacing: 0.01em;
}
.doop-muted { color: var(--ink-faint); font-size: 11px; }

/* Grid & Rows */
.doop-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.doop-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.doop-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.doop-row-between { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }

/* Compact Property Input Fields & Drag Scrubbers */
.doop-field {
  display: flex;
  align-items: center;
  height: 26px;
  min-width: 0;
  border-radius: var(--radius-row);
  background: var(--sub);
  box-shadow: inset 0 0 0 1px var(--line-soft);
  padding: 0 6px;
  gap: 5px;
  transition: box-shadow 120ms ease;
}
.doop-field:focus-within {
  background: var(--surface);
  box-shadow: var(--shadow-ring-focus);
}
.doop-field-prefix {
  flex: none;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--ink-faint);
  user-select: none;
}
[data-scrub] {
  cursor: ew-resize;
}
[data-scrub]:hover {
  color: var(--ink);
}
.doop-field-input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  outline: none;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
  padding: 0;
}
.doop-field-unit {
  flex: none;
  font-size: 10px;
  color: var(--ink-ghost);
  user-select: none;
}

.doop-input, .doop-select, .doop-textarea {
  width: 100%;
  min-width: 0;
  border-radius: var(--radius-row);
  border: 1px solid var(--line-soft);
  background: var(--sub);
  color: var(--ink);
  font-size: 11.5px;
  padding: 4px 7px;
  outline: none;
}
.doop-input, .doop-select { height: 26px; }
.doop-input:focus, .doop-select:focus, .doop-textarea:focus {
  background: var(--surface);
  border-color: var(--brand);
  box-shadow: 0 0 0 2px var(--brand-soft);
}

/* Buttons & Segmented Controls */
.doop-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: var(--radius-row);
  border: 1px solid var(--line-soft);
  background: var(--surface);
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.doop-btn:hover { background: var(--paper-deep); border-color: var(--line); }
.doop-btn-primary {
  background: var(--ink);
  color: var(--surface);
  border-color: transparent;
}
.doop-btn-primary:hover { opacity: 0.9; background: var(--ink); }
.doop-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--ink-soft);
}
.doop-btn-ghost:hover { background: var(--paper-deep); color: var(--ink); }
.doop-btn-sm { height: 22px; padding: 0 7px; font-size: 10.5px; }
.doop-btn-icon { width: 24px; height: 24px; padding: 0; }
.doop-btn-danger { color: var(--accent-ink); border-color: rgba(208, 52, 31, 0.25); }
.doop-btn-danger:hover { background: rgba(208, 52, 31, 0.1); }

.doop-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-row);
  background: var(--sub);
  border: 1px solid var(--line-soft);
}
.doop-seg-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-soft);
  font-size: 11px;
  cursor: pointer;
}
.doop-seg-btn:hover { color: var(--ink); }
.doop-seg-btn[data-active='true'] {
  background: var(--surface);
  color: var(--ink);
  font-weight: 500;
  box-shadow: var(--shadow-ring);
}

/* Badges & Chips */
.doop-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: var(--radius-tag);
  font-size: 10px;
  font-weight: 600;
  background: var(--paper-deep);
  color: var(--ink-soft);
}
.doop-badge-brand { background: var(--brand-soft); color: var(--brand); }
.doop-badge-success { background: rgba(31, 193, 107, 0.15); color: var(--success-ink); }
.doop-badge-warn { background: rgba(255, 132, 71, 0.18); color: var(--warning-ink); }

/* Visual Margin / Padding Box Model Diagram */
.doop-box-model {
  position: relative;
  border: 1px dashed var(--line);
  border-radius: var(--radius-control);
  background: var(--sub);
  padding: 18px 22px;
  font-family: var(--font-mono);
  font-size: 10px;
  user-select: none;
}
.doop-box-tag {
  position: absolute;
  top: 3px;
  left: 6px;
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ink-faint);
}
.doop-box-pad {
  position: relative;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--brand-soft);
  padding: 18px 22px;
}
.doop-box-core {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  border-radius: 4px;
  border: 1px solid var(--brand);
  background: var(--surface);
  color: var(--ink);
  font-size: 10.5px;
  font-weight: 500;
}
.doop-box-val {
  position: absolute;
  width: 34px;
  height: 15px;
  border: 0;
  background: transparent;
  text-align: center;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--ink-soft);
  padding: 0;
  outline: none;
  border-radius: 3px;
}
.doop-box-val:focus {
  background: var(--surface);
  color: var(--ink);
  box-shadow: 0 0 0 1px var(--brand);
}
.doop-box-t { top: 2px; left: 50%; transform: translateX(-50%); }
.doop-box-b { bottom: 2px; left: 50%; transform: translateX(-50%); }
.doop-box-l { left: 1px; top: 50%; transform: translateY(-50%); width: 20px; }
.doop-box-r { right: 1px; top: 50%; transform: translateY(-50%); width: 20px; }

/* 3x3 Flex/Grid Alignment Matrix */
.doop-align-matrix {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  grid-template-rows: repeat(3, 1fr);
  width: 78px;
  height: 78px;
  padding: 4px;
  border-radius: var(--radius-row);
  background: var(--sub);
  border: 1px solid var(--line-soft);
  flex: none;
}
.doop-align-cell {
  display: grid;
  place-items: center;
  border: 0;
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  padding: 0;
}
.doop-align-cell:hover { background: var(--paper-deep); }
.doop-align-dot {
  width: 4px;
  height: 4px;
  border-radius: 1px;
  background: var(--ink-faint);
  transition: transform 120ms ease, background-color 120ms ease;
}
.doop-align-cell[data-active='true'] .doop-align-dot {
  width: 8px;
  height: 8px;
  border-radius: 3px;
  background: var(--brand);
}

/* Color Swatch Wells & Native Color Picker */
.doop-color-well {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 6px;
  border-radius: var(--radius-row);
  background: var(--sub);
  box-shadow: inset 0 0 0 1px var(--line-soft);
}
.doop-color-well:focus-within { background: var(--surface); box-shadow: var(--shadow-ring-focus); }
.doop-swatch {
  position: relative;
  width: 14px;
  height: 14px;
  border-radius: 4px;
  border: 1px solid rgba(128, 128, 128, 0.35);
  flex: none;
  overflow: hidden;
  cursor: pointer;
}
.doop-swatch input[type='color'] {
  position: absolute;
  inset: -4px;
  width: 24px;
  height: 24px;
  opacity: 0;
  cursor: pointer;
}

/* Breadcrumb Bar */
.doop-breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 4px 6px;
  border-radius: var(--radius-row);
  background: var(--sub);
  border: 1px solid var(--line-soft);
  font-size: 10.5px;
}
.doop-crumb-btn {
  border: 0;
  background: transparent;
  padding: 1px 4px;
  border-radius: 4px;
  color: var(--ink-soft);
  cursor: pointer;
  font-family: var(--font-mono);
  font-size: 10.5px;
}
.doop-crumb-btn:hover { background: var(--paper-deep); color: var(--ink); }
.doop-crumb-btn[data-active='true'] { background: var(--brand-soft); color: var(--brand); font-weight: 600; }

/* Layer Tree Rows */
.doop-tree-row {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding-right: 4px;
  border-radius: var(--radius-row);
  cursor: pointer;
  user-select: none;
  font-size: 11.5px;
  color: var(--ink-soft);
}
.doop-tree-row:hover { background: var(--sub); color: var(--ink); }
.doop-tree-row[data-hovered='true'] { background: var(--sub); box-shadow: inset 0 0 0 1px var(--brand-soft); }
.doop-tree-row[data-selected='true'] { background: var(--brand-soft); color: var(--ink); font-weight: 500; }
.doop-tree-indent {
  position: relative;
  display: inline-block;
  width: 14px;
  height: 26px;
  flex: none;
}
.doop-tree-indent::before {
  content: '';
  position: absolute;
  left: 6px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--line-soft);
}
.doop-tree-actions {
  display: none;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex: none;
}
.doop-tree-row:hover .doop-tree-actions,
.doop-tree-row[data-selected='true'] .doop-tree-actions {
  display: flex;
}

/* Spacing Ruler Bars & Typography Specimens */
.doop-token-bar-track {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: var(--paper-deep);
  overflow: hidden;
}
.doop-token-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--brand);
}
.doop-type-specimen {
  padding: 5px 8px;
  border-radius: var(--radius-row);
  background: var(--sub);
  border: 1px solid var(--line-soft);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Inline SVG Icons & Structured Source Picker */
.doop-ico {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.doop-ico svg {
  width: 14px;
  height: 14px;
}
.doop-source-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.doop-source-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: var(--radius-control);
  border: 1px solid var(--line-soft);
  background: var(--paper-deep);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.doop-source-row:hover {
  background: var(--hover);
  border-color: var(--line);
}
.doop-source-icon {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--surface);
  border: 1px solid var(--line-soft);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-soft);
  flex-shrink: 0;
}
.doop-source-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.doop-source-title {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
}
.doop-source-desc {
  font-size: 10.5px;
  color: var(--ink-faint);
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.doop-preview-box {
  padding: 7px 8px;
  border-radius: var(--radius-row);
  border: 1px solid var(--line-soft);
  background: var(--paper-deep);
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 150px;
  overflow-y: auto;
}
.doop-check-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  font-size: 11px;
  cursor: pointer;
}
.doop-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--ink-soft);
  background: transparent;
  border: 0;
  padding: 2px 4px;
  border-radius: 5px;
  cursor: pointer;
}
.doop-back-btn:hover {
  background: var(--hover);
  color: var(--ink);
}
`
