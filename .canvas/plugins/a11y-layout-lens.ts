interface LensArtifact {
  id: string
  name: string
  html: string
  x: number
  y: number
  width: number
  height: number
}

interface LensToken {
  name: string
  value: string
}

interface LensContext {
  artifacts: LensArtifact[]
  tokens: LensToken[]
}

interface LensBridge {
  renderStageOverlay: (svgMarkup: string | null) => Promise<void>
  notify: (message: string) => void
}

let overlayEnabled = false

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function parseHexRgb(hexRaw: string): [number, number, number] | null {
  const hex = hexRaw.trim().replace(/^#/, '')
  if (hex.length === 3) {
    const r = Number.parseInt((hex[0] ?? '0') + (hex[0] ?? '0'), 16)
    const g = Number.parseInt((hex[1] ?? '0') + (hex[1] ?? '0'), 16)
    const b = Number.parseInt((hex[2] ?? '0') + (hex[2] ?? '0'), 16)
    return [r, g, b]
  }
  if (hex.length === 6) {
    const r = Number.parseInt(hex.slice(0, 2), 16)
    const g = Number.parseInt(hex.slice(2, 4), 16)
    const b = Number.parseInt(hex.slice(4, 6), 16)
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b]
  }
  return null
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a)
  const lb = luminance(b)
  const lighter = Math.max(la, lb)
  const darker = Math.min(la, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

interface LensFindings {
  contrastPairs: Array<{ fg: string; bg: string; ratio: number }>
  overlaps: Array<{ a: string; b: string }>
  missingAltCount: number
  minWidthIssues: string[]
}

function analyze(ctx: LensContext): LensFindings {
  const hexTokens = ctx.tokens
    .map((t) => ({ name: t.name, rgb: parseHexRgb(t.value) }))
    .filter((t): t is { name: string; rgb: [number, number, number] } => t.rgb !== null)

  const fgs = hexTokens.filter((t) => /text|ink|fg|accent|primary/i.test(t.name))
  const bgs = hexTokens.filter((t) => /bg|surface|paper|canvas|card/i.test(t.name))

  const contrastPairs: Array<{ fg: string; bg: string; ratio: number }> = []
  for (const fg of fgs.slice(0, 4)) {
    for (const bg of bgs.slice(0, 4)) {
      const ratio = contrastRatio(fg.rgb, bg.rgb)
      contrastPairs.push({ fg: fg.name, bg: bg.name, ratio })
    }
  }

  const overlaps: Array<{ a: string; b: string }> = []
  for (let i = 0; i < ctx.artifacts.length; i += 1) {
    const a = ctx.artifacts[i]
    if (!a) continue
    for (let j = i + 1; j < ctx.artifacts.length; j += 1) {
      const b = ctx.artifacts[j]
      if (!b) continue
      const intersects = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
      if (intersects) overlaps.push({ a: a.id, b: b.id })
    }
  }

  let missingAltCount = 0
  const minWidthIssues: string[] = []
  for (const artboard of ctx.artifacts) {
    const imgTags = artboard.html.match(/<img\b[^>]*>/gi) ?? []
    for (const tag of imgTags) {
      if (!/\balt\s*=\s*(['"]).*?\1/i.test(tag)) missingAltCount += 1
    }
    const widthMatch = artboard.html.match(/min-width\s*:\s*(\d+)px/i)
    const minPx = widthMatch?.[1] ? Number(widthMatch[1]) : 0
    if (minPx > artboard.width) {
      minWidthIssues.push(`${artboard.id} has min-width:${minPx}px > width ${artboard.width}px`)
    }
  }

  return { contrastPairs, overlaps, missingAltCount, minWidthIssues }
}

function buildOverlaySvg(ctx: LensContext, findings: LensFindings): string {
  const overlapIds = new Set(findings.overlaps.flatMap((o) => [o.a, o.b]))
  const rects = ctx.artifacts
    .map((a) => {
      const isOverlap = overlapIds.has(a.id)
      const stroke = isOverlap ? '#dc2626' : '#0284c7'
      const fill = isOverlap ? 'rgba(220,38,38,0.08)' : 'rgba(2,132,199,0.04)'
      const label = `${a.id} (${a.width}x${a.height}) @ ${a.x},${a.y}`
      return (
        `<rect x="${a.x}" y="${a.y}" width="${a.width}" height="${a.height}" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-dasharray="6 4" rx="6" />` +
        `<text x="${a.x + 8}" y="${a.y - 8}" fill="${stroke}" font-size="11" font-family="ui-monospace,monospace">${esc(label)}</text>`
      )
    })
    .join('')
  return rects
}

const plugin = {
  id: 'a11y-layout-lens',
  name: 'A11y & Layout Lens',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  description: 'Audit WCAG 2.1 contrast, artboard overlaps, alt attributes, and render stage bounds SVG overlay.',
  commands: [
    {
      id: 'toggle-stage-bounds-overlay',
      label: 'Render stage bounds SVG overlay',
      run: (ctx: LensContext) => {
        const findings = analyze(ctx)
        return [{ type: 'render-stage-overlay' as const, svg: buildOverlaySvg(ctx, findings) }]
      },
    },
    {
      id: 'clear-stage-bounds-overlay',
      label: 'Clear stage bounds SVG overlay',
      run: () => [{ type: 'render-stage-overlay' as const, svg: null }],
    },
  ],
  panel(ctx: LensContext) {
    const findings = analyze(ctx)
    const contrastRows = findings.contrastPairs
      .map((p) => {
        const passAA = p.ratio >= 4.5
        const color = passAA ? '#0f7a45' : '#b45309'
        return (
          '<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid rgba(128,128,128,.15)">' +
          '<span style="font-size:11px"><code>' +
          esc(p.fg) +
          '</code> / <code>' +
          esc(p.bg) +
          '</code></span>' +
          '<strong style="font-size:11px;color:' +
          color +
          '">' +
          p.ratio.toFixed(2) +
          ':1 ' +
          (passAA ? 'AA' : 'LOW') +
          '</strong>' +
          '</div>'
        )
      })
      .join('')

    const overlapText =
      findings.overlaps.length > 0
        ? findings.overlaps.map((o) => `${o.a} <-> ${o.b}`).join(', ')
        : 'Zero overlapping artboards'

    return {
      title: 'A11y & Layout Lens',
      html:
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<div style="display:flex;gap:6px">' +
        '<button id="lens-toggle-overlay" type="button" style="flex:1;padding:6px 8px;border:none;border-radius:6px;background:' +
        (overlayEnabled ? '#0284c7' : '#18181b') +
        ';color:#fff;cursor:pointer;font-size:11px">' +
        (overlayEnabled ? 'Overlay Active · Click to Refresh' : 'Show Stage Bounds Overlay') +
        '</button>' +
        '<button id="lens-clear-overlay" type="button" style="padding:6px 8px;border:1px solid rgba(113,113,122,.3);border-radius:6px;background:transparent;cursor:pointer;font-size:11px">Clear</button>' +
        '</div>' +
        '<div style="padding:7px;border:1px solid rgba(113,113,122,.22);border-radius:8px;font-size:11px">' +
        '<div><strong>Overlaps:</strong> ' +
        esc(overlapText) +
        '</div>' +
        '<div><strong>Missing img alt:</strong> ' +
        String(findings.missingAltCount) +
        '</div>' +
        (findings.minWidthIssues.length > 0
          ? '<div style="color:#b45309"><strong>Overflow:</strong> ' +
            esc(findings.minWidthIssues.join('; ')) +
            '</div>'
          : '') +
        '</div>' +
        '<div>' +
        '<div style="font-size:10px;font-weight:600;opacity:.65;margin-bottom:4px">CONTRAST PAIRS</div>' +
        (contrastRows ||
          '<div style="opacity:.6;font-size:11px">Add fg/bg hex tokens in tokens.css to audit contrast.</div>') +
        '</div>' +
        '</div>',
    }
  },
  hydrate(root: HTMLElement, ctx: LensContext, bridge: LensBridge) {
    const toggleBtn = root.querySelector('#lens-toggle-overlay') as HTMLButtonElement | null
    const clearBtn = root.querySelector('#lens-clear-overlay') as HTMLButtonElement | null
    toggleBtn?.addEventListener('click', () => {
      overlayEnabled = true
      const findings = analyze(ctx)
      void bridge
        .renderStageOverlay(buildOverlaySvg(ctx, findings))
        .then(() => bridge.notify('Stage bounds SVG overlay rendered.'))
    })
    clearBtn?.addEventListener('click', () => {
      overlayEnabled = false
      void bridge.renderStageOverlay(null).then(() => bridge.notify('Stage overlay cleared.'))
    })
  },
}

export default plugin
