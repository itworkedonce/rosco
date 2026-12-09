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
  registerTool?: (tool: {
    id: string
    label: string
    iconSvg: string
    shortcut?: string
    active?: boolean
  }) => Promise<void>
  notify: (message: string) => void
}

const ICO_LENS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'
const ICO_CLEAR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'
const ICO_CONTRAST =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18Z" fill="currentColor"/></svg>'

let overlayEnabled = false
let lastOverlaySvg: string | null = null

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
      minWidthIssues.push(`${artboard.id} min-width:${minPx}px > ${artboard.width}px`)
    }
  }

  return { contrastPairs, overlaps, missingAltCount, minWidthIssues }
}

function buildOverlaySvg(ctx: LensContext, findings: LensFindings): string {
  const overlapIds = new Set(findings.overlaps.flatMap((o) => [o.a, o.b]))
  return ctx.artifacts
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
}

const LENS_TOOL_ID = 'toggle-lens-overlay'

const plugin = {
  id: 'a11y-layout-lens',
  name: 'Contrast Lens',
  version: '1.2.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'top-bar' as const,
  iconSvg: ICO_LENS,
  description: 'Audit WCAG 2.1 contrast, artboard overlaps, alt attributes, and render stage bounds SVG overlay.',
  tools: [{ id: LENS_TOOL_ID, label: 'Layout Lens', iconSvg: ICO_LENS, shortcut: 'L', active: false }],
  async onToolActivate(toolId: string, ctx: LensContext, bridge: LensBridge) {
    if (toolId !== LENS_TOOL_ID) return
    overlayEnabled = !overlayEnabled
    if (!overlayEnabled) {
      lastOverlaySvg = null
      await bridge.renderStageOverlay(null)
      syncRailTool(bridge)
      bridge.notify('Stage overlay cleared.')
      return
    }
    const nextSvg = buildOverlaySvg(ctx, analyze(ctx))
    lastOverlaySvg = nextSvg
    await bridge.renderStageOverlay(nextSvg)
    syncRailTool(bridge)
    bridge.notify('Stage bounds SVG overlay rendered.')
  },
  commands: [
    {
      id: 'toggle-stage-bounds-overlay',
      label: 'Render stage bounds SVG overlay',
      run: (ctx: LensContext) => {
        overlayEnabled = !overlayEnabled
        if (!overlayEnabled) {
          lastOverlaySvg = null
          return [{ type: 'render-stage-overlay' as const, svg: null }]
        }
        const findings = analyze(ctx)
        const svg = buildOverlaySvg(ctx, findings)
        lastOverlaySvg = svg
        return [{ type: 'render-stage-overlay' as const, svg }]
      },
    },
    {
      id: 'clear-stage-bounds-overlay',
      label: 'Clear stage bounds SVG overlay',
      run: () => {
        overlayEnabled = false
        lastOverlaySvg = null
        return [{ type: 'render-stage-overlay' as const, svg: null }]
      },
    },
  ],
  panel(ctx: LensContext) {
    const findings = analyze(ctx)
    const contrastRows = findings.contrastPairs
      .map((p) => {
        const passAAA = p.ratio >= 7
        const passAA = p.ratio >= 4.5
        const badgeCls = passAA ? 'rosco-badge-success' : 'rosco-badge-warn'
        const level = passAAA ? 'AAA' : passAA ? 'AA' : 'LOW'
        return (
          `<div class="rosco-row-between" style="padding:3px 0;border-bottom:1px solid var(--line-soft)">` +
          `<span style="font-family:var(--font-mono);font-size:10px">${esc(p.fg)} / ${esc(p.bg)}</span>` +
          `<span class="rosco-badge ${badgeCls}">${p.ratio.toFixed(2)}:1 ${level}</span>` +
          `</div>`
        )
      })
      .join('')

    const overlapText =
      findings.overlaps.length > 0 ? findings.overlaps.map((o) => `${o.a} ↔ ${o.b}`).join(', ') : 'None'

    return {
      title: 'Contrast & Overflow Lens',
      html:
        `<div class="rosco-stack">` +
        `<div class="rosco-row">` +
        `<button id="lens-toggle-overlay" type="button" class="rosco-btn ${overlayEnabled ? 'rosco-btn-primary' : ''}" style="flex:1"><span class="rosco-ico">${ICO_LENS}</span>${
          overlayEnabled ? 'Overlay Active · Hide' : 'Show Stage Bounds Overlay'
        }</button>` +
        `<button id="lens-clear-overlay" type="button" class="rosco-btn rosco-btn-sm" title="Clear overlay"><span class="rosco-ico">${ICO_CLEAR}</span>Clear</button>` +
        `</div>` +
        `<div class="rosco-section">` +
        `<div class="rosco-row-between"><span class="rosco-muted">Artboard Overlaps</span><span class="rosco-badge ${findings.overlaps.length > 0 ? 'rosco-badge-warn' : 'rosco-badge-success'}">${esc(overlapText)}</span></div>` +
        `<div class="rosco-row-between"><span class="rosco-muted">Missing img alt</span><span class="rosco-badge ${findings.missingAltCount > 0 ? 'rosco-badge-warn' : 'rosco-badge-success'}">${findings.missingAltCount}</span></div>` +
        (findings.minWidthIssues.length > 0
          ? `<span class="rosco-muted" style="color:var(--accent-ink)">Overflow: ${esc(findings.minWidthIssues.join('; '))}</span>`
          : '') +
        `</div>` +
        `<div class="rosco-section">` +
        `<div class="rosco-section-hd"><span class="rosco-row" style="gap:5px"><span class="rosco-ico">${ICO_CONTRAST}</span><span class="rosco-section-title">WCAG Contrast Pairs</span></span><span class="rosco-badge">${findings.contrastPairs.length}</span></div>` +
        (contrastRows || `<span class="rosco-muted">Add fg/bg hex tokens in tokens.css to audit contrast.</span>`) +
        `</div>` +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: LensContext, bridge: LensBridge) {
    if (overlayEnabled) {
      const nextSvg = buildOverlaySvg(ctx, analyze(ctx))
      if (nextSvg !== lastOverlaySvg) {
        lastOverlaySvg = nextSvg
        void bridge.renderStageOverlay(nextSvg)
      }
    }

    const rerender = () => {
      const next = plugin.panel(ctx)
      root.innerHTML = next.html
      plugin.hydrate(root, ctx, bridge)
    }

    root.querySelector('#lens-toggle-overlay')?.addEventListener('click', () => {
      overlayEnabled = !overlayEnabled
      if (!overlayEnabled) {
        lastOverlaySvg = null
        void bridge.renderStageOverlay(null).then(() => {
          syncRailTool(bridge)
          bridge.notify('Stage overlay cleared.')
          rerender()
        })
        return
      }
      const nextSvg = buildOverlaySvg(ctx, analyze(ctx))
      lastOverlaySvg = nextSvg
      void bridge.renderStageOverlay(nextSvg).then(() => {
        syncRailTool(bridge)
        bridge.notify('Stage bounds SVG overlay rendered.')
        rerender()
      })
    })
    root.querySelector('#lens-clear-overlay')?.addEventListener('click', () => {
      overlayEnabled = false
      lastOverlaySvg = null
      void bridge.renderStageOverlay(null).then(() => {
        syncRailTool(bridge)
        bridge.notify('Stage overlay cleared.')
        rerender()
      })
    })
  },
}

function syncRailTool(bridge: LensBridge) {
  if (typeof bridge.registerTool === 'function') {
    void bridge.registerTool({
      id: LENS_TOOL_ID,
      label: 'Layout Lens',
      iconSvg: ICO_LENS,
      shortcut: 'L',
      active: overlayEnabled,
    })
  }
}

export default plugin
