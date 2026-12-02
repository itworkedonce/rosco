interface InspectorArtifact {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
}

interface BreadcrumbItem {
  nodeId: string
  tag: string
  label: string
}

interface InspectorSelectedNode {
  frameId: string
  selector?: string
  nodeId?: string
  tag?: string
  idAttr?: string
  classes?: string[]
  field?: string
  text?: string
  attrs?: Record<string, string>
  inlineStyles?: Record<string, string>
  computedStyles?: Record<string, string>
  breadcrumb?: BreadcrumbItem[]
}

interface TokenEntry {
  name: string
  type: string
  value: string
}

interface InspectorContext {
  artifacts: InspectorArtifact[]
  tokens: TokenEntry[]
  selectedNode: InspectorSelectedNode | null
  selection: { frameId: string | null; frameIds: string[]; nodeIds: string[] }
}

interface InspectorBridge {
  applyBatchPatch: (artifactId: string, operations: Array<Record<string, unknown>>, intent: string) => Promise<unknown>
  setArtboardPosition: (frameId: string, x: number, y: number) => Promise<unknown>
  focusArtifact: (artifactId: string) => Promise<void>
  selectNode: (frameId: string, nodeId?: string | null) => Promise<void>
  notify: (message: string) => void
}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function numVal(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback
  const n = parseFloat(raw)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : fallback
}

function hexForColorInput(raw: string | undefined, fallback = '#000000'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
  const m = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  if (m) {
    const r = Math.min(255, Number(m[1])).toString(16).padStart(2, '0')
    const g = Math.min(255, Number(m[2])).toString(16).padStart(2, '0')
    const b = Math.min(255, Number(m[3])).toString(16).padStart(2, '0')
    return `#${r}${g}${b}`
  }
  return fallback
}

function getStyle(node: InspectorSelectedNode | null, prop: string, fallback = ''): string {
  if (!node) return fallback
  return node.inlineStyles?.[prop] ?? node.computedStyles?.[prop] ?? fallback
}

function normAlignToken(raw: string): 'start' | 'center' | 'end' {
  const v = raw.toLowerCase()
  if (v.includes('end')) return 'end'
  if (v === 'center') return 'center'
  return 'start'
}

const SHADOW_PRESETS = [
  { label: 'None', value: 'none' },
  { label: 'SM', value: '0 1px 2px rgba(0,0,0,0.06)' },
  { label: 'MD', value: '0 4px 12px rgba(0,0,0,0.1)' },
  { label: 'LG', value: '0 12px 28px rgba(0,0,0,0.16)' },
]

const FONT_FAMILIES = [
  { label: 'Sans (Inter)', value: 'Inter, ui-sans-serif, system-ui, sans-serif' },
  { label: 'Token Sans', value: 'var(--font-sans, Inter, system-ui, sans-serif)' },
  { label: 'Display', value: 'var(--font-display, Inter, system-ui, sans-serif)' },
  { label: 'Serif', value: 'Georgia, Cambria, Times New Roman, serif' },
  { label: 'Monospace', value: 'JetBrains Mono, ui-monospace, monospace' },
]

const plugin = {
  id: 'node-inspector',
  name: 'Design',
  version: '1.1.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'right' as const,
  description:
    'Full visual Inspector: breadcrumb, X/Y/W/H, box model, flex/grid alignment matrix, typography, fills, borders, text & attrs.',
  commands: [
    {
      id: 'snap-selected-grid',
      label: 'Snap selected artboard to 8px grid',
      run: (ctx: InspectorContext) => {
        const targetId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
        const artboard = ctx.artifacts.find((a) => a.id === targetId)
        if (!artboard) return []
        return [
          {
            type: 'set-artboard-position' as const,
            frameId: artboard.id,
            x: Math.round(artboard.x / 8) * 8,
            y: Math.round(artboard.y / 8) * 8,
          },
        ]
      },
    },
  ],
  panel(ctx: InspectorContext) {
    const activeFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id ?? null
    const artboard = ctx.artifacts.find((a) => a.id === activeFrameId) ?? null
    const sel = ctx.selectedNode

    if (!artboard && !sel) {
      return {
        title: 'Design',
        html: `<div class="doop-section"><span class="doop-muted">Select an artboard or element on canvas to inspect its design properties.</span></div>`,
      }
    }

    const breadcrumbHtml =
      sel?.breadcrumb && sel.breadcrumb.length > 0
        ? `<div class="doop-breadcrumb">` +
          sel.breadcrumb
            .map((crumb, idx) => {
              const isLast = idx === sel.breadcrumb!.length - 1
              return (
                (idx > 0 ? `<span class="doop-muted">/</span>` : '') +
                `<button type="button" class="doop-crumb-btn" data-active="${isLast ? 'true' : 'false'}" data-crumb-node="${esc(crumb.nodeId)}">${esc(crumb.label || crumb.tag)}</button>`
              )
            })
            .join('') +
          `</div>`
        : ''

    if (!sel) {
      const a = artboard!
      return {
        title: 'Design',
        html:
          `<div class="doop-stack">` +
          `<div class="doop-section">` +
          `<div class="doop-section-hd"><span class="doop-section-title">Artboard</span><span class="doop-badge doop-badge-brand">${esc(a.name || a.id)}</span></div>` +
          `<div class="doop-grid-2">` +
          `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-art-x" data-scrub-step="4">X</span><input id="ni-art-x" type="number" class="doop-field-input" value="${Math.round(a.x)}" /></div>` +
          `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-art-y" data-scrub-step="4">Y</span><input id="ni-art-y" type="number" class="doop-field-input" value="${Math.round(a.y)}" /></div>` +
          `</div>` +
          `<div class="doop-row-between"><span class="doop-muted">Dimensions</span><span class="doop-badge">${Math.round(a.width)} × ${Math.round(a.height)}</span></div>` +
          `<button type="button" id="ni-focus-art" class="doop-btn doop-btn-sm">Focus Artboard on Stage</button>` +
          `</div>` +
          `<div class="doop-section"><span class="doop-muted">Double-click inside the artboard or pick a layer to inspect element spacing, layout, typography & fill.</span></div>` +
          `</div>`,
      }
    }

    const colorTokens = ctx.tokens.filter(
      (t) => t.type === 'color' || t.value.startsWith('#') || t.value.startsWith('rgb'),
    )
    const tokenColorOptions = colorTokens
      .map((t) => `<option value="var(--${esc(t.name)})">${esc(t.name)} (${esc(t.value)})</option>`)
      .join('')

    const wVal = numVal(sel.computedStyles?.width, 0)
    const hVal = numVal(sel.computedStyles?.height, 0)
    const xVal = numVal(sel.computedStyles?.['x-pos'], 0)
    const yVal = numVal(sel.computedStyles?.['y-pos'], 0)
    const rotVal = numVal(sel.computedStyles?.rotation, 0)

    const mt = numVal(getStyle(sel, 'margin-top', '0'))
    const mr = numVal(getStyle(sel, 'margin-right', '0'))
    const mb = numVal(getStyle(sel, 'margin-bottom', '0'))
    const ml = numVal(getStyle(sel, 'margin-left', '0'))
    const pt = numVal(getStyle(sel, 'padding-top', '0'))
    const pr = numVal(getStyle(sel, 'padding-right', '0'))
    const pb = numVal(getStyle(sel, 'padding-bottom', '0'))
    const pl = numVal(getStyle(sel, 'padding-left', '0'))

    const displayRaw = getStyle(sel, 'display', 'block').toLowerCase()
    const displayMode = displayRaw.includes('flex')
      ? 'flex'
      : displayRaw.includes('grid')
        ? 'grid'
        : displayRaw === 'none'
          ? 'none'
          : 'block'
    const flexDir = getStyle(sel, 'flex-direction', 'row').toLowerCase().includes('column') ? 'column' : 'row'
    const flexWrap = getStyle(sel, 'flex-wrap', 'nowrap').toLowerCase().includes('wrap') ? 'wrap' : 'nowrap'
    const justifyNorm = normAlignToken(getStyle(sel, 'justify-content', 'flex-start'))
    const alignNorm = normAlignToken(getStyle(sel, 'align-items', 'flex-start'))
    const rowGap = numVal(getStyle(sel, 'row-gap', getStyle(sel, 'gap', '0')))
    const colGap = numVal(getStyle(sel, 'column-gap', getStyle(sel, 'gap', '0')))

    const alignCells: string[] = []
    const tokens3: Array<'start' | 'center' | 'end'> = ['start', 'center', 'end']
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        const jTok = flexDir === 'row' ? tokens3[col]! : tokens3[row]!
        const aTok = flexDir === 'row' ? tokens3[row]! : tokens3[col]!
        const active = justifyNorm === jTok && alignNorm === aTok
        const jCss = jTok === 'start' ? 'flex-start' : jTok === 'end' ? 'flex-end' : 'center'
        const aCss = aTok === 'start' ? 'flex-start' : aTok === 'end' ? 'flex-end' : 'center'
        alignCells.push(
          `<button type="button" class="doop-align-cell" data-active="${active ? 'true' : 'false'}" data-align-j="${jCss}" data-align-a="${aCss}" title="${jCss} / ${aCss}"><span class="doop-align-dot"></span></button>`,
        )
      }
    }

    const fontFam = getStyle(sel, 'font-family', FONT_FAMILIES[0]!.value)
    const fontSize = numVal(getStyle(sel, 'font-size', '14'), 14)
    const fontWeight = getStyle(sel, 'font-weight', '400')
    const lineHeight = getStyle(sel, 'line-height', '1.4')
    const letterSpacing = getStyle(sel, 'letter-spacing', '0px')
    const textAlign = getStyle(sel, 'text-align', 'left').toLowerCase()
    const textColor = getStyle(sel, 'color', '#111827')
    const bgColor = getStyle(sel, 'background-color', 'transparent')
    const opacityPct = Math.round((parseFloat(getStyle(sel, 'opacity', '1')) || 1) * 100)
    const radiusVal = numVal(getStyle(sel, 'border-radius', '0'))
    const borderWidth = numVal(getStyle(sel, 'border-width', '0'))
    const borderStyle = getStyle(sel, 'border-style', 'none')
    const borderColor = getStyle(sel, 'border-color', '#d4d4d8')
    const boxShadow = getStyle(sel, 'box-shadow', 'none')
    const canPatch = Boolean(sel.nodeId)

    const nodeBadge = `${sel.tag ?? 'node'}${sel.idAttr ? `#${sel.idAttr}` : ''}${sel.nodeId ? ` · ${sel.nodeId}` : ''}`
    const flexControlsHtml =
      displayMode === 'flex' || displayMode === 'grid'
        ? `<div class="doop-grid-2">` +
          `<div class="doop-seg">` +
          `<button type="button" class="doop-seg-btn" data-active="${flexDir === 'row' ? 'true' : 'false'}" data-style-prop="flex-direction" data-style-val="row">Row →</button>` +
          `<button type="button" class="doop-seg-btn" data-active="${flexDir === 'column' ? 'true' : 'false'}" data-style-prop="flex-direction" data-style-val="column">Col ↓</button>` +
          `</div>` +
          `<div class="doop-seg">` +
          `<button type="button" class="doop-seg-btn" data-active="${flexWrap === 'nowrap' ? 'true' : 'false'}" data-style-prop="flex-wrap" data-style-val="nowrap">NoWrap</button>` +
          `<button type="button" class="doop-seg-btn" data-active="${flexWrap === 'wrap' ? 'true' : 'false'}" data-style-prop="flex-wrap" data-style-val="wrap">Wrap</button>` +
          `</div>` +
          `</div>` +
          `<div class="doop-row" style="align-items:flex-start;gap:10px">` +
          `<div class="doop-align-matrix">${alignCells.join('')}</div>` +
          `<div style="flex:1;display:flex;flex-direction:column;gap:5px">` +
          `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-row-gap">RG</span><input id="ni-row-gap" type="number" class="doop-field-input" value="${rowGap}" data-live-style="row-gap" data-unit="px" /><span class="doop-field-unit">px</span></div>` +
          `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-col-gap">CG</span><input id="ni-col-gap" type="number" class="doop-field-input" value="${colGap}" data-live-style="column-gap" data-unit="px" /><span class="doop-field-unit">px</span></div>` +
          `</div>` +
          `</div>`
        : ''

    return {
      title: 'Design',
      html:
        `<div class="doop-stack">` +
        breadcrumbHtml +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Selected Node</span><span class="doop-badge doop-badge-brand">${esc(nodeBadge)}</span></div>` +
        (!canPatch
          ? `<span class="doop-muted" style="color:var(--doop-warn)">Synthetic node without data-doop-id — switch to a stamped element to patch HTML directly.</span>`
          : '') +
        `<div class="doop-grid-2">` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-x">X</span><input id="ni-x" type="number" class="doop-field-input" value="${xVal}" data-live-style="left" data-unit="px" /></div>` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-y">Y</span><input id="ni-y" type="number" class="doop-field-input" value="${yVal}" data-live-style="top" data-unit="px" /></div>` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-w">W</span><input id="ni-w" type="number" class="doop-field-input" value="${wVal}" data-live-style="width" data-unit="px" /></div>` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-h">H</span><input id="ni-h" type="number" class="doop-field-input" value="${hVal}" data-live-style="height" data-unit="px" /></div>` +
        `</div>` +
        `<div class="doop-grid-2">` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-rot">∠</span><input id="ni-rot" type="number" class="doop-field-input" value="${rotVal}" /><span class="doop-field-unit">deg</span></div>` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-opacity" min="0" max="100">α</span><input id="ni-opacity" type="number" min="0" max="100" class="doop-field-input" value="${opacityPct}" /><span class="doop-field-unit">%</span></div>` +
        `</div>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Box Model</span><span class="doop-muted">Margin / Padding</span></div>` +
        `<div class="doop-box-model">` +
        `<span class="doop-box-tag">margin</span>` +
        `<input class="doop-box-val doop-box-t" type="number" value="${mt}" data-live-style="margin-top" data-unit="px" title="margin-top" />` +
        `<input class="doop-box-val doop-box-r" type="number" value="${mr}" data-live-style="margin-right" data-unit="px" title="margin-right" />` +
        `<input class="doop-box-val doop-box-b" type="number" value="${mb}" data-live-style="margin-bottom" data-unit="px" title="margin-bottom" />` +
        `<input class="doop-box-val doop-box-l" type="number" value="${ml}" data-live-style="margin-left" data-unit="px" title="margin-left" />` +
        `<div class="doop-box-pad">` +
        `<span class="doop-box-tag">padding</span>` +
        `<input class="doop-box-val doop-box-t" type="number" value="${pt}" data-live-style="padding-top" data-unit="px" title="padding-top" />` +
        `<input class="doop-box-val doop-box-r" type="number" value="${pr}" data-live-style="padding-right" data-unit="px" title="padding-right" />` +
        `<input class="doop-box-val doop-box-b" type="number" value="${pb}" data-live-style="padding-bottom" data-unit="px" title="padding-bottom" />` +
        `<input class="doop-box-val doop-box-l" type="number" value="${pl}" data-live-style="padding-left" data-unit="px" title="padding-left" />` +
        `<div class="doop-box-core">${Math.round(wVal)} × ${Math.round(hVal)}</div>` +
        `</div>` +
        `</div>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Layout</span><span class="doop-badge">${esc(displayMode)}</span></div>` +
        `<div class="doop-seg">` +
        (['block', 'flex', 'grid', 'none'] as const)
          .map(
            (d) =>
              `<button type="button" class="doop-seg-btn" data-active="${displayMode === d ? 'true' : 'false'}" data-style-prop="display" data-style-val="${d}">${d}</button>`,
          )
          .join('') +
        `</div>` +
        flexControlsHtml +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Typography</span></div>` +
        `<select id="ni-font-family" class="doop-select">${FONT_FAMILIES.map((f) => `<option value="${esc(f.value)}" ${fontFam.toLowerCase().includes(f.label.split(' ')[0]!.toLowerCase()) ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select>` +
        `<div class="doop-grid-2">` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-font-size">Aa</span><input id="ni-font-size" type="number" class="doop-field-input" value="${fontSize}" data-live-style="font-size" data-unit="px" /><span class="doop-field-unit">px</span></div>` +
        `<select id="ni-font-weight" class="doop-select">${['300', '400', '500', '600', '700', '800'].map((w) => `<option value="${w}" ${String(fontWeight) === w ? 'selected' : ''}>Weight ${w}</option>`).join('')}</select>` +
        `<div class="doop-field"><span class="doop-field-prefix">LH</span><input id="ni-line-height" class="doop-field-input" value="${esc(lineHeight)}" data-live-style="line-height" /></div>` +
        `<div class="doop-field"><span class="doop-field-prefix">LS</span><input id="ni-letter-spacing" class="doop-field-input" value="${esc(letterSpacing)}" data-live-style="letter-spacing" /></div>` +
        `</div>` +
        `<div class="doop-seg">` +
        (['left', 'center', 'right', 'justify'] as const)
          .map(
            (a) =>
              `<button type="button" class="doop-seg-btn" data-active="${textAlign === a ? 'true' : 'false'}" data-style-prop="text-align" data-style-val="${a}">${a}</button>`,
          )
          .join('') +
        `</div>` +
        `<div class="doop-row">` +
        `<input id="ni-text-color-picker" type="color" class="doop-swatch" value="${hexForColorInput(textColor, '#111827')}" style="width:26px;height:24px" />` +
        `<input id="ni-text-color" class="doop-input" value="${esc(textColor)}" data-live-style="color" style="flex:1" />` +
        (colorTokens.length > 0
          ? `<select class="doop-select" data-token-target="color" style="width:86px"><option value="">Token…</option>${tokenColorOptions}</select>`
          : '') +
        `</div>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Fill, Border & Shadow</span></div>` +
        `<div class="doop-row">` +
        `<input id="ni-bg-picker" type="color" class="doop-swatch" value="${hexForColorInput(bgColor, '#ffffff')}" style="width:26px;height:24px" />` +
        `<input id="ni-bg-color" class="doop-input" value="${esc(bgColor)}" data-live-style="background-color" style="flex:1" />` +
        (colorTokens.length > 0
          ? `<select class="doop-select" data-token-target="background-color" style="width:86px"><option value="">Token…</option>${tokenColorOptions}</select>`
          : '') +
        `</div>` +
        `<div class="doop-grid-2">` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-radius">R</span><input id="ni-radius" type="number" class="doop-field-input" value="${radiusVal}" data-live-style="border-radius" data-unit="px" /><span class="doop-field-unit">px</span></div>` +
        `<div class="doop-field"><span class="doop-field-prefix" data-scrub="ni-border-w">B</span><input id="ni-border-w" type="number" class="doop-field-input" value="${borderWidth}" data-live-style="border-width" data-unit="px" /><span class="doop-field-unit">px</span></div>` +
        `</div>` +
        `<div class="doop-row">` +
        `<input id="ni-border-picker" type="color" class="doop-swatch" value="${hexForColorInput(borderColor, '#d4d4d8')}" style="width:24px;height:22px" />` +
        `<input id="ni-border-color" class="doop-input" value="${esc(borderColor)}" data-live-style="border-color" style="flex:1" />` +
        `<select id="ni-border-style" class="doop-select" style="width:80px">${['none', 'solid', 'dashed', 'dotted'].map((s) => `<option value="${s}" ${borderStyle === s ? 'selected' : ''}>${s}</option>`).join('')}</select>` +
        `</div>` +
        `<div class="doop-seg">${SHADOW_PRESETS.map((s) => `<button type="button" class="doop-seg-btn" data-active="${boxShadow === s.value ? 'true' : 'false'}" data-style-prop="box-shadow" data-style-val="${esc(s.value)}">${s.label}</button>`).join('')}</div>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Content & Attributes</span></div>` +
        `<textarea id="ni-text" class="doop-textarea" rows="2" placeholder="Text content">${esc(sel.text ?? '')}</textarea>` +
        `<div class="doop-grid-2">` +
        `<input id="ni-attr-id" class="doop-input" placeholder="#id" value="${esc(sel.idAttr ?? '')}" />` +
        `<input id="ni-attr-field" class="doop-input" placeholder="data-field" value="${esc(sel.field ?? '')}" />` +
        `</div>` +
        `<input id="ni-attr-class" class="doop-input" placeholder="class list (space separated)" value="${esc((sel.classes ?? []).join(' '))}" />` +
        `</div>` +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: InspectorContext, bridge: InspectorBridge) {
    const activeFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id ?? null
    const artboard = ctx.artifacts.find((a) => a.id === activeFrameId) ?? null
    const sel = ctx.selectedNode

    if (!sel && artboard) {
      const xIn = root.querySelector('#ni-art-x') as HTMLInputElement | null
      const yIn = root.querySelector('#ni-art-y') as HTMLInputElement | null
      const commitPos = () => {
        const nx = Number(xIn?.value ?? artboard.x)
        const ny = Number(yIn?.value ?? artboard.y)
        if (Number.isFinite(nx) && Number.isFinite(ny)) {
          void bridge.setArtboardPosition(artboard.id, nx, ny)
        }
      }
      xIn?.addEventListener('change', commitPos)
      yIn?.addEventListener('change', commitPos)
      root.querySelector('#ni-focus-art')?.addEventListener('click', () => {
        void bridge.focusArtifact(artboard.id)
      })
      return
    }

    if (!sel) return

    root.querySelectorAll('[data-crumb-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nodeId = btn.getAttribute('data-crumb-node')
        if (nodeId) void bridge.selectNode(sel.frameId, nodeId)
      })
    })

    const patchNode = (op: Record<string, unknown>, intent: string) => {
      if (!sel.nodeId) {
        bridge.notify('Selected node has no data-doop-id; select a layer node to patch')
        return
      }
      void bridge.applyBatchPatch(sel.frameId, [{ id: sel.nodeId, ...op }], intent)
    }

    root.querySelectorAll('[data-live-style]').forEach((el) => {
      const input = el as HTMLInputElement
      const prop = input.getAttribute('data-live-style')
      const unit = input.getAttribute('data-unit') ?? ''
      if (!prop) return
      input.addEventListener('change', () => {
        const raw = input.value.trim()
        if (!raw) return
        const formatted = unit && /^-?\d+(\.\d+)?$/.test(raw) ? `${raw}${unit}` : raw
        patchNode({ style: { [prop]: formatted } }, `Set ${prop}: ${formatted}`)
      })
    })

    root.querySelectorAll('[data-style-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prop = btn.getAttribute('data-style-prop')
        const val = btn.getAttribute('data-style-val')
        if (prop && val !== null) {
          patchNode({ style: { [prop]: val } }, `Set ${prop}: ${val}`)
        }
      })
    })

    root.querySelectorAll('[data-align-j]').forEach((cell) => {
      cell.addEventListener('click', () => {
        const j = cell.getAttribute('data-align-j')
        const a = cell.getAttribute('data-align-a')
        if (j && a) {
          patchNode({ style: { 'justify-content': j, 'align-items': a } }, `Align ${j} / ${a}`)
        }
      })
    })

    root.querySelector('#ni-rot')?.addEventListener('change', (ev) => {
      const deg = Number((ev.target as HTMLInputElement).value)
      if (Number.isFinite(deg)) {
        patchNode({ style: { transform: `rotate(${deg}deg)` } }, `Rotate ${deg}deg`)
      }
    })

    root.querySelector('#ni-opacity')?.addEventListener('change', (ev) => {
      const pct = Math.max(0, Math.min(100, Number((ev.target as HTMLInputElement).value)))
      if (Number.isFinite(pct)) {
        patchNode({ style: { opacity: String(Math.round(pct) / 100) } }, `Opacity ${pct}%`)
      }
    })

    root.querySelector('#ni-font-family')?.addEventListener('change', (ev) => {
      const val = (ev.target as HTMLSelectElement).value
      patchNode({ style: { 'font-family': val } }, `Set font-family`)
    })

    root.querySelector('#ni-font-weight')?.addEventListener('change', (ev) => {
      const val = (ev.target as HTMLSelectElement).value
      patchNode({ style: { 'font-weight': val } }, `Set font-weight ${val}`)
    })

    root.querySelector('#ni-border-style')?.addEventListener('change', (ev) => {
      const val = (ev.target as HTMLSelectElement).value
      patchNode({ style: { 'border-style': val } }, `Set border-style ${val}`)
    })

    const bindColorPicker = (pickerId: string, textId: string, prop: string) => {
      const picker = root.querySelector(`#${pickerId}`) as HTMLInputElement | null
      const text = root.querySelector(`#${textId}`) as HTMLInputElement | null
      picker?.addEventListener('change', () => {
        if (text) text.value = picker.value
        patchNode({ style: { [prop]: picker.value } }, `Set ${prop} ${picker.value}`)
      })
    }
    bindColorPicker('ni-text-color-picker', 'ni-text-color', 'color')
    bindColorPicker('ni-bg-picker', 'ni-bg-color', 'background-color')
    bindColorPicker('ni-border-picker', 'ni-border-color', 'border-color')

    root.querySelectorAll('[data-token-target]').forEach((selectEl) => {
      selectEl.addEventListener('change', () => {
        const select = selectEl as HTMLSelectElement
        const prop = select.getAttribute('data-token-target')
        if (prop && select.value) {
          patchNode({ style: { [prop]: select.value } }, `Bind ${prop} -> ${select.value}`)
        }
      })
    })

    root.querySelector('#ni-text')?.addEventListener('change', (ev) => {
      const text = (ev.target as HTMLTextAreaElement).value
      patchNode({ text }, 'Update text content')
    })

    root.querySelector('#ni-attr-id')?.addEventListener('change', (ev) => {
      const val = (ev.target as HTMLInputElement).value.trim()
      patchNode({ attrs: { id: val || null } }, `Set id=${val}`)
    })

    root.querySelector('#ni-attr-field')?.addEventListener('change', (ev) => {
      const val = (ev.target as HTMLInputElement).value.trim()
      patchNode({ attrs: { 'data-field': val || null } }, `Set data-field=${val}`)
    })

    root.querySelector('#ni-attr-class')?.addEventListener('change', (ev) => {
      const val = (ev.target as HTMLInputElement).value.trim()
      patchNode({ attrs: { class: val || null } }, `Update classes`)
    })
  },
}

export default plugin
