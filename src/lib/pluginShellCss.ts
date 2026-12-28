/**
 * Native Rosco inspector stylesheet & theme variables injected into sandboxed plugin srcDoc iframes.
 * Mirrors light (:root) and dark (.dark) design tokens from src/styles.css.
 */
export const PLUGIN_SHELL_CSS = `
:root {
  color-scheme: light;
  --paper: #d5d8dd;
  --canvas: #aeb3bb;
  --paper-deep: #babec6;
  --surface: #e3e5e8;
  --sub: #c9cdd3;
  --ink: #0e1013;
  --ink-soft: #353941;
  --ink-faint: #525761;
  --ink-ghost: #6e747f;
  --line: #757b85;
  --line-soft: #969ca6;
  --code: #111316;
  --code-ink: #dfe3e8;
  --brand: #006478;
  --brand-soft: #baefff;
  --accent-ink: #c2202f;
  --success: #159c56;
  --success-ink: #0b5d32;
  --warning: #eba800;
  --warning-ink: #6b4300;
  --shadow-ring: 0 0 0 1px #757b85;
  --shadow-ring-focus: 0 0 0 1px #0e1013, 0 0 0 3px #7fe4ff;
  --radius-tag: 0px;
  --radius-row: 1px;
  --radius-control: 1px;
  --font-ui: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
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
input[type='checkbox'], input[type='radio'] {
  accent-color: var(--ink);
  border-radius: 0;
}
code, .rosco-mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

/* Scrollbar hiding matching Rosco PanelBody */
* { scrollbar-width: thin; scrollbar-color: var(--line) transparent; }

/* Sections & Headers */
.rosco-stack { display: flex; flex-direction: column; gap: 8px; }
.rosco-section {
  border-bottom: 1px solid var(--line-soft);
  padding: 8px 0 10px;
}
.rosco-section:last-child { border-bottom: none; padding-bottom: 2px; }
.rosco-section-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}
.rosco-section-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-soft);
  letter-spacing: 0.01em;
}
.rosco-muted { color: var(--ink-faint); font-size: 11px; }

/* Grid & Rows */
.rosco-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.rosco-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.rosco-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.rosco-row-between { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }

/* Compact Property Input Fields & Drag Scrubbers */
.rosco-field {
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
.rosco-field:focus-within {
  background: var(--surface);
  box-shadow: var(--shadow-ring-focus);
}
.rosco-field-prefix {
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
.rosco-field-input {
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
.rosco-field-unit {
  flex: none;
  font-size: 10px;
  color: var(--ink-ghost);
  user-select: none;
}

.rosco-input, .rosco-select, .rosco-textarea {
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
.rosco-input, .rosco-select { height: 26px; }
.rosco-input:focus, .rosco-select:focus, .rosco-textarea:focus {
  background: var(--surface);
  border-color: var(--brand);
  box-shadow: 0 0 0 2px var(--brand-soft);
}

/* Buttons & Segmented Controls */
.rosco-btn {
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
.rosco-btn:hover { background: var(--paper-deep); border-color: var(--line); }
.rosco-btn-primary {
  background: var(--ink);
  color: var(--surface);
  border-color: transparent;
}
.rosco-btn-primary:hover { opacity: 0.9; background: var(--ink); }
.rosco-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--ink-soft);
}
.rosco-btn-ghost:hover { background: var(--paper-deep); color: var(--ink); }
.rosco-btn-sm { height: 22px; padding: 0 7px; font-size: 10.5px; }
.rosco-btn-icon { width: 24px; height: 24px; padding: 0; }
.rosco-btn-danger { color: var(--accent-ink); border-color: rgba(208, 52, 31, 0.25); }
.rosco-btn-danger:hover { background: rgba(208, 52, 31, 0.1); }

.rosco-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-row);
  background: var(--sub);
  border: 1px solid var(--line-soft);
}
.rosco-seg-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--radius-tag);
  background: transparent;
  color: var(--ink-soft);
  font-size: 11px;
  cursor: pointer;
}
.rosco-seg-btn:hover { color: var(--ink); }
.rosco-seg-btn[data-active='true'] {
  background: var(--surface);
  color: var(--ink);
  font-weight: 500;
  box-shadow: var(--shadow-ring);
}

/* Badges & Chips */
.rosco-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: var(--radius-tag);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  font-weight: 500;
  background: var(--paper-deep);
  color: var(--ink-soft);
}
.rosco-badge-brand { background: var(--brand-soft); color: var(--ink); box-shadow: inset 0 0 0 1px var(--brand); }
.rosco-badge-success { background: rgba(31, 193, 107, 0.15); color: var(--success-ink); }
.rosco-badge-warn { background: rgba(255, 132, 71, 0.18); color: var(--warning-ink); }

/* Visual Margin / Padding Box Model Diagram */
.rosco-box-model {
  position: relative;
  border: 1px dashed var(--line);
  border-radius: var(--radius-control);
  background: var(--sub);
  padding: 18px 22px;
  font-family: var(--font-mono);
  font-size: 10px;
  user-select: none;
}
.rosco-box-tag {
  position: absolute;
  top: 3px;
  left: 6px;
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ink-faint);
}
.rosco-box-pad {
  position: relative;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--brand-soft);
  padding: 18px 22px;
}
.rosco-box-core {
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
.rosco-box-val {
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
.rosco-box-val:focus {
  background: var(--surface);
  color: var(--ink);
  box-shadow: 0 0 0 1px var(--brand);
}
.rosco-box-t { top: 2px; left: 50%; transform: translateX(-50%); }
.rosco-box-b { bottom: 2px; left: 50%; transform: translateX(-50%); }
.rosco-box-l { left: 1px; top: 50%; transform: translateY(-50%); width: 20px; }
.rosco-box-r { right: 1px; top: 50%; transform: translateY(-50%); width: 20px; }

/* 3x3 Flex/Grid Alignment Matrix */
.rosco-align-matrix {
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
.rosco-align-cell {
  display: grid;
  place-items: center;
  border: 0;
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  padding: 0;
}
.rosco-align-cell:hover { background: var(--paper-deep); }
.rosco-align-dot {
  width: 4px;
  height: 4px;
  border-radius: 1px;
  background: var(--ink-faint);
  transition: transform 120ms ease, background-color 120ms ease;
}
.rosco-align-cell[data-active='true'] .rosco-align-dot {
  width: 8px;
  height: 8px;
  border-radius: 3px;
  background: var(--brand);
}

/* Color Swatch Wells & Native Color Picker */
.rosco-color-well {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 6px;
  border-radius: var(--radius-row);
  background: var(--sub);
  box-shadow: inset 0 0 0 1px var(--line-soft);
}
.rosco-color-well:focus-within { background: var(--surface); box-shadow: var(--shadow-ring-focus); }
.rosco-swatch {
  position: relative;
  width: 14px;
  height: 14px;
  border-radius: var(--radius-tag);
  border: 1px solid var(--line);
  flex: none;
  overflow: hidden;
  cursor: pointer;
}
.rosco-swatch input[type='color'] {
  position: absolute;
  inset: -4px;
  width: 24px;
  height: 24px;
  opacity: 0;
  cursor: pointer;
}

/* Breadcrumb Bar */
.rosco-breadcrumb {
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
.rosco-crumb-btn {
  border: 0;
  background: transparent;
  padding: 1px 4px;
  border-radius: 4px;
  color: var(--ink-soft);
  cursor: pointer;
  font-family: var(--font-mono);
  font-size: 10.5px;
}
.rosco-crumb-btn:hover { background: var(--paper-deep); color: var(--ink); }
.rosco-crumb-btn[data-active='true'] { background: var(--brand-soft); color: var(--brand); font-weight: 600; }

/* Layer Tree Rows */
.rosco-tree-row {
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
.rosco-tree-row:hover { background: var(--sub); color: var(--ink); }
.rosco-tree-row[data-hovered='true'] { background: var(--sub); box-shadow: inset 0 0 0 1px var(--brand-soft); }
.rosco-tree-row[data-selected='true'] { background: var(--brand-soft); color: var(--ink); font-weight: 500; }
.rosco-tree-indent {
  position: relative;
  display: inline-block;
  width: 14px;
  height: 26px;
  flex: none;
}
.rosco-tree-indent::before {
  content: '';
  position: absolute;
  left: 6px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--line-soft);
}
.rosco-tree-actions {
  display: none;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex: none;
}
.rosco-tree-row:hover .rosco-tree-actions,
.rosco-tree-row[data-selected='true'] .rosco-tree-actions {
  display: flex;
}

/* Spacing Ruler Bars & Typography Specimens */
.rosco-token-bar-track {
  flex: 1;
  height: 6px;
  border-radius: var(--radius-tag);
  background: var(--paper-deep);
  overflow: hidden;
}
.rosco-token-bar-fill {
  height: 100%;
  border-radius: var(--radius-tag);
  background: var(--brand);
}
.rosco-type-specimen {
  padding: 5px 8px;
  border-radius: var(--radius-row);
  background: var(--sub);
  border: 1px solid var(--line-soft);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Inline SVG Icons & Structured Source Picker */
.rosco-ico {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.rosco-ico svg {
  width: 14px;
  height: 14px;
}
.rosco-source-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.rosco-source-row {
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
.rosco-source-row:hover {
  background: var(--hover);
  border-color: var(--line);
}
.rosco-source-icon {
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
.rosco-source-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.rosco-source-title {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
}
.rosco-source-desc {
  font-size: 10.5px;
  color: var(--ink-faint);
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rosco-preview-box {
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
.rosco-check-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  font-size: 11px;
  cursor: pointer;
}
.rosco-back-btn {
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
.rosco-back-btn:hover {
  background: var(--hover);
  color: var(--ink);
}
`
