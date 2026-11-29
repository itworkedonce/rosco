interface TokenEntry {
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
            ? '<span style="color:#a8481a;font-weight:600" title="Baseline: ' + escapeHtml(baseVal) + '">EDITED</span>'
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
