interface TokenEntry {
  name: string
  type: string
  value: string
}

interface PluginContext {
  tokens: TokenEntry[]
}

function parseHexRgb(raw: string): [number, number, number] | null {
  const hex = raw.trim().replace(/^#/, '')
  if (hex.length === 3) {
    const r = parseInt(hex[0]! + hex[0]!, 16)
    const g = parseInt(hex[1]! + hex[1]!, 16)
    const b = parseInt(hex[2]! + hex[2]!, 16)
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b]
  }
  if (hex.length >= 6) {
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b]
  }
  return null
}

function luminance(rgb: [number, number, number]): number {
  const channels = rgb.map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = luminance(a)
  const l2 = luminance(b)
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const plugin = {
  id: 'contrast-a11y-lens',
  name: 'Contrast & A11y Lens',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  description: 'Audit WCAG AA/AAA contrast ratios across surface and ink color tokens.',
  panel(ctx: PluginContext) {
    const bgToken = ctx.tokens.find((t) => t.name === '--color-surface' || t.name === '--color-bg')
    const bgRgb = bgToken ? parseHexRgb(bgToken.value) : null
    if (!bgToken || !bgRgb) {
      return {
        title: 'Contrast & A11y Lens',
        html: '<div style="font-family:system-ui,sans-serif;font-size:12px;opacity:.7">Define hex --color-surface or --color-bg tokens to measure contrast.</div>',
      }
    }

    const pairs = ctx.tokens
      .filter((t) => t.name !== bgToken.name && (t.type === 'color' || t.value.startsWith('#')))
      .map((t) => {
        const fgRgb = parseHexRgb(t.value)
        if (!fgRgb) return null
        const ratio = contrastRatio(bgRgb, fgRgb)
        return { name: t.name, value: t.value, ratio }
      })
      .filter((item): item is { name: string; value: string; ratio: number } => item !== null)
      .slice(0, 12)

    const rows = pairs
      .map((pair) => {
        const passAA = pair.ratio >= 4.5
        const badgeColor = passAA ? '#0f7a45' : pair.ratio >= 3 ? '#a8481a' : '#d0341f'
        const grade = pair.ratio >= 7 ? 'AAA' : passAA ? 'AA' : pair.ratio >= 3 ? 'AA Large' : 'Fail'
        return (
          '<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid rgba(128,128,128,.15)">' +
          '<code style="font-size:11px">' +
          escapeHtml(pair.name) +
          '</code>' +
          '<span style="font-size:11px;font-weight:600;color:' +
          badgeColor +
          '">' +
          pair.ratio.toFixed(2) +
          ':1 (' +
          grade +
          ')</span>' +
          '</div>'
        )
      })
      .join('')

    return {
      title: 'Contrast & A11y Lens',
      html:
        '<div style="font-family:system-ui,sans-serif;font-size:12px">' +
        '<div style="margin-bottom:6px;opacity:.8">Against <code>' +
        escapeHtml(bgToken.name) +
        '</code> (' +
        escapeHtml(bgToken.value) +
        ')</div>' +
        (rows || '<div style="opacity:.6">No comparable hex color tokens found.</div>') +
        '</div>',
    }
  },
}

export default plugin
