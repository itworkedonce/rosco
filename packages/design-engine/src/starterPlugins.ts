export interface StarterPluginFile {
  filename: string
  content: string
}

export const STARTER_TOKEN_INSPECTOR_PLUGIN = `interface TokenEntry {
  name: string
  type: string
  value: string
}

interface PluginContext {
  tokens: TokenEntry[]
  tokenDiff: {
    added: Array<{ name: string; value: string }>
    edited: Array<{ name: string; baseValue: string; currentValue: string }>
    unused: string[]
    summary: string
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'token-inspector',
  name: 'Token Inspector',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  description: 'Inspect active CSS tokens, baseline deltas, and unused definitions.',
  commands: [
    {
      id: 'clear-session-override',
      label: 'Clear session @layer overrides',
      run: () => [{ type: 'set-session-override' as const, css: '' }],
    },
  ],
  panel(ctx: PluginContext) {
    const editedMap = new Map(ctx.tokenDiff.edited.map((e) => [e.name, e.baseValue]))
    const addedSet = new Set(ctx.tokenDiff.added.map((a) => a.name))
    const rows = ctx.tokens
      .slice(0, 24)
      .map((t) => {
        const baseVal = editedMap.get(t.name)
        const isAdded = addedSet.has(t.name)
        const badge = isAdded
          ? '<span style="color:#0f7a45;font-weight:600">NEW</span>'
          : baseVal
            ? '<span style="color:#a8481a;font-weight:600" title="Baseline: ' +
              escapeHtml(baseVal) +
              '">EDITED</span>'
            : ''
        const swatch =
          t.type === 'color' || t.value.startsWith('#') || t.value.startsWith('rgb')
            ? '<span style="display:inline-block;width:10px;height:10px;border-radius:3px;border:1px solid rgba(0,0,0,.15);background:' +
              escapeHtml(t.value) +
              '"></span>'
            : ''
        return (
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid rgba(128,128,128,.15)">' +
          '<div style="display:flex;align-items:center;gap:6px;min-width:0">' +
          swatch +
          '<code style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          escapeHtml(t.name) +
          '</code>' +
          badge +
          '</div>' +
          '<code style="font-size:11px;opacity:.75">' +
          escapeHtml(t.value) +
          '</code>' +
          '</div>'
        )
      })
      .join('')

    return {
      title: 'Token Inspector',
      html:
        '<div style="font-family:system-ui,sans-serif;font-size:12px">' +
        '<div style="display:flex;justify-content:space-between;margin-bottom:8px;opacity:.8">' +
        '<span>' +
        escapeHtml(ctx.tokenDiff.summary) +
        '</span>' +
        '<span>' +
        String(ctx.tokens.length) +
        ' total</span>' +
        '</div>' +
        (rows || '<p style="opacity:.6">No tokens defined in tokens.css.</p>') +
        '</div>',
    }
  },
}

export default plugin
`

export const STARTER_MISSING_TOKEN_RESOLVER_PLUGIN = `interface MissingToken {
  tokenName: string
  artifactIds: string[]
  occurrences: number
  suggestions: Array<{ name: string; value: string; score: number }>
}

interface PluginContext {
  missingTokens: MissingToken[]
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'missing-token-resolver',
  name: 'Missing Token Resolver',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  description: 'Detect unresolved var(--*) token references and apply bulk semantic replacements.',
  commands: [
    {
      id: 'auto-resolve-all',
      label: 'Auto-resolve all with top match',
      run: (ctx: PluginContext) => {
        const replacements: Record<string, string> = {}
        for (const item of ctx.missingTokens) {
          const top = item.suggestions[0]
          if (top) replacements[item.tokenName] = top.name
        }
        if (Object.keys(replacements).length === 0) {
          return [{ type: 'notify' as const, message: 'No missing token references found.' }]
        }
        return [
          {
            type: 'resolve-missing-tokens' as const,
            replacements,
            intent: 'Auto-resolve missing tokens via plugin',
          },
        ]
      },
    },
  ],
  panel(ctx: PluginContext) {
    if (ctx.missingTokens.length === 0) {
      return {
        title: 'Missing Token Resolver',
        html: '<div style="font-family:system-ui,sans-serif;font-size:12px;color:#0f7a45">All var(--*) token references resolve cleanly.</div>',
      }
    }

    const rows = ctx.missingTokens
      .map((m) => {
        const best = m.suggestions[0]
        const actionBtn = best
          ? '<button data-patch="' +
            escapeHtml(
              JSON.stringify({
                type: 'resolve-missing-tokens',
                replacements: { [m.tokenName]: best.name },
                intent: 'Resolve ' + m.tokenName + ' -> ' + best.name,
              }),
            ) +
            '" style="padding:3px 8px;border-radius:6px;border:1px solid rgba(128,128,128,.3);background:transparent;cursor:pointer;font-size:11px">Replace with ' +
            escapeHtml(best.name) +
            '</button>'
          : ''
        return (
          '<div style="padding:6px 0;border-bottom:1px solid rgba(128,128,128,.15)">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">' +
          '<code style="color:#d0341f;font-size:11px">' +
          escapeHtml(m.tokenName) +
          '</code>' +
          '<span style="font-size:11px;opacity:.7">' +
          String(m.occurrences) +
          'x in ' +
          escapeHtml(m.artifactIds.join(', ')) +
          '</span>' +
          '</div>' +
          '<div style="margin-top:4px;display:flex;gap:6px;align-items:center">' +
          actionBtn +
          '</div>' +
          '</div>'
        )
      })
      .join('')

    return {
      title: 'Missing Token Resolver',
      html:
        '<div style="font-family:system-ui,sans-serif;font-size:12px">' +
        rows +
        '<div style="margin-top:8px">' +
        '<button data-patch="' +
        escapeHtml('{"type":"open-missing-token-modal"}') +
        '" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(128,128,128,.35);background:transparent;cursor:pointer;font-size:11px">Open Bulk Resolver Modal</button>' +
        '</div>' +
        '</div>',
    }
  },
}

export default plugin
`

export const STARTER_SESSION_TIMELINE_PLUGIN = `interface PluginContext {
  session: {
    mode: 'local' | 'parallel' | 'live'
    branch: string | null
    roomId: string | null
    peerCount: number
    lastCheckpointAt: number | null
  }
  tokenDiff: {
    summary: string
    added: Array<{ name: string }>
    edited: Array<{ name: string }>
  }
  artifacts: Array<{ id: string }>
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'session-timeline',
  name: 'Session Timeline',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  description: 'Track active Git branch / live room session state and create design-system checkpoints.',
  commands: [
    {
      id: 'checkpoint',
      label: 'Create Git checkpoint',
      run: () => [{ type: 'session-checkpoint' as const, message: 'checkpoint: session timeline snapshot' }],
    },
  ],
  panel(ctx: PluginContext) {
    const label =
      ctx.session.mode === 'live' && ctx.session.roomId
        ? 'Live Room: ' + ctx.session.roomId + ' (' + String(ctx.session.peerCount) + ' peers)'
        : ctx.session.branch
          ? 'Branch: ' + ctx.session.branch
          : 'Local Workspace'

    const lastCheckpoint = ctx.session.lastCheckpointAt
      ? new Date(ctx.session.lastCheckpointAt).toLocaleTimeString()
      : 'None yet'

    return {
      title: 'Session Timeline',
      html:
        '<div style="font-family:system-ui,sans-serif;font-size:12px;display:flex;flex-direction:column;gap:8px">' +
        '<div><strong>' +
        escapeHtml(label) +
        '</strong></div>' +
        '<div style="opacity:.8">' +
        escapeHtml(ctx.tokenDiff.summary) +
        ' · ' +
        String(ctx.artifacts.length) +
        ' artboards</div>' +
        '<div style="font-size:11px;opacity:.7">Last checkpoint: ' +
        escapeHtml(lastCheckpoint) +
        '</div>' +
        '<div>' +
        '<button data-patch="' +
        escapeHtml('{"type":"session-checkpoint","message":"checkpoint: studio session"}') +
        '" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(128,128,128,.35);background:transparent;cursor:pointer;font-size:11px">Save Checkpoint Commit</button>' +
        '</div>' +
        '</div>',
    }
  },
}

export default plugin
`

export const STARTER_CONTRAST_A11Y_LENS_PLUGIN = `interface TokenEntry {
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
`

export const STARTER_RESPONSIVE_VIEWPORT_BAR_PLUGIN = `interface PluginContext {
  selection: {
    frameId: string | null
  }
  artifacts: Array<{ id: string; width?: number; height?: number }>
}

const PRESETS = [
  { label: 'Mobile 375×812', width: 375, height: 812 },
  { label: 'Tablet 768×1024', width: 768, height: 1024 },
  { label: 'Desktop 1280×800', width: 1280, height: 800 },
  { label: 'Wide 1440×900', width: 1440, height: 900 },
]

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'responsive-viewport-bar',
  name: 'Responsive Viewport Bar',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  description: 'Resize the active artboard across responsive breakpoint presets.',
  commands: PRESETS.map((preset) => ({
    id: 'vp-' + String(preset.width),
    label: preset.label,
    run: (ctx: PluginContext) => [
      {
        type: 'set-viewport' as const,
        width: preset.width,
        height: preset.height,
        ...(ctx.selection.frameId ? { frameId: ctx.selection.frameId } : {}),
      },
    ],
  })),
  panel(ctx: PluginContext) {
    const targetId = ctx.selection.frameId ?? ctx.artifacts[0]?.id ?? null
    const buttons = PRESETS.map((preset) => {
      const payload = JSON.stringify({
        type: 'set-viewport',
        width: preset.width,
        height: preset.height,
        ...(targetId ? { frameId: targetId } : {}),
      })
      return (
        '<button data-patch="' +
        escapeHtml(payload) +
        '" style="padding:5px 9px;border-radius:6px;border:1px solid rgba(128,128,128,.3);background:transparent;cursor:pointer;font-size:11px">' +
        escapeHtml(preset.label) +
        '</button>'
      )
    }).join('')

    return {
      title: 'Responsive Viewport Bar',
      html:
        '<div style="font-family:system-ui,sans-serif;font-size:12px">' +
        '<div style="margin-bottom:8px;opacity:.8">Target frame: <code>' +
        escapeHtml(targetId ?? 'none selected') +
        '</code></div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px">' +
        buttons +
        '</div>' +
        '</div>',
    }
  },
}

export default plugin
`

export const STARTER_PLUGIN_FILES: readonly StarterPluginFile[] = [
  { filename: 'token-inspector.ts', content: STARTER_TOKEN_INSPECTOR_PLUGIN },
  { filename: 'missing-token-resolver.ts', content: STARTER_MISSING_TOKEN_RESOLVER_PLUGIN },
  { filename: 'session-timeline.ts', content: STARTER_SESSION_TIMELINE_PLUGIN },
  { filename: 'contrast-a11y-lens.ts', content: STARTER_CONTRAST_A11Y_LENS_PLUGIN },
  { filename: 'responsive-viewport-bar.ts', content: STARTER_RESPONSIVE_VIEWPORT_BAR_PLUGIN },
]
