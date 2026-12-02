interface TokenEntry {
  name: string
  type: string
  value: string
  themes?: Record<string, string>
}

interface MissingTokenItem {
  tokenName: string
  artifactIds: string[]
  occurrences: number
  suggestions: Array<{ name: string; value: string; score: number }>
}

interface TokenInspectorContext {
  tokens: TokenEntry[]
  tokenDiff: {
    added: Array<{ name: string; value: string }>
    edited: Array<{ name: string; baseValue: string; currentValue: string }>
    unused: string[]
    summary: string
  }
  missingTokens: MissingTokenItem[]
}

interface TokenInspectorBridge {
  updateToken: (name: string, value: string, theme?: string) => Promise<unknown>
  notify: (message: string) => void
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'token-inspector',
  name: 'Token Inspector',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  description: 'Inspect CSS tokens, edit values live, and resolve missing var(--*) token references.',
  commands: [
    {
      id: 'clear-session-override',
      label: 'Clear session @layer overrides',
      run: () => [{ type: 'set-session-override' as const, css: '' }],
    },
    {
      id: 'open-missing-token-resolver',
      label: 'Open missing token resolver modal',
      run: () => [{ type: 'open-missing-token-modal' as const }],
    },
  ],
  panel(ctx: TokenInspectorContext) {
    const editedMap = new Map(ctx.tokenDiff.edited.map((e) => [e.name, e.baseValue]))
    const addedSet = new Set(ctx.tokenDiff.added.map((a) => a.name))

    const missingHtml =
      ctx.missingTokens.length > 0
        ? '<div style="padding:8px;border:1px solid rgba(180,83,9,.35);border-radius:8px;background:rgba(245,158,11,.08);margin-bottom:8px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
          '<strong style="font-size:11px">Missing Tokens (' +
          String(ctx.missingTokens.length) +
          ')</strong>' +
          '<button type="button" data-patch=\'{"type":"open-missing-token-modal"}\' style="padding:3px 7px;border:none;border-radius:5px;background:#b45309;color:#fff;cursor:pointer;font-size:10px">Open Modal</button>' +
          '</div>' +
          ctx.missingTokens
            .slice(0, 6)
            .map((m) => {
              const first = m.suggestions[0]
              const fixBtn = first
                ? '<button type="button" data-patch=\'' +
                  escapeHtml(
                    JSON.stringify({
                      type: 'resolve-missing-tokens',
                      replacements: { [m.tokenName]: first.name },
                      intent: `Map ${m.tokenName} to ${first.name}`,
                    }),
                  ) +
                  '\' style="padding:2px 6px;border:1px solid rgba(180,83,9,.45);border-radius:4px;background:#fff;cursor:pointer;font-size:10px">Fix -> ' +
                  escapeHtml(first.name) +
                  '</button>'
                : '<span style="font-size:10px;opacity:.7">' + String(m.occurrences) + 'x</span>'
              return (
                '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:3px 0">' +
                '<code style="font-size:11px">' +
                escapeHtml(m.tokenName) +
                '</code>' +
                fixBtn +
                '</div>'
              )
            })
            .join('') +
          '</div>'
        : ''

    const rows = ctx.tokens
      .slice(0, 30)
      .map((t, index) => {
        const baseVal = editedMap.get(t.name)
        const isAdded = addedSet.has(t.name)
        const badge = isAdded
          ? '<span style="color:#0f7a45;font-weight:600;font-size:10px">NEW</span>'
          : baseVal
            ? '<span style="color:#a8481a;font-weight:600;font-size:10px" title="Baseline: ' +
              escapeHtml(baseVal) +
              '">EDITED</span>'
            : ''
        const swatch =
          t.type === 'color' || t.value.startsWith('#') || t.value.startsWith('rgb')
            ? '<span style="display:inline-block;width:10px;height:10px;border-radius:3px;border:1px solid rgba(0,0,0,.15);flex:none;background:' +
              escapeHtml(t.value) +
              '"></span>'
            : ''
        return (
          '<div style="display:grid;grid-template-columns:minmax(0,1fr) 92px auto;align-items:center;gap:6px;padding:5px 0;border-bottom:1px solid rgba(128,128,128,.15)">' +
          '<div style="display:flex;align-items:center;gap:5px;min-width:0">' +
          swatch +
          '<code style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          escapeHtml(t.name) +
          '</code>' +
          badge +
          '</div>' +
          '<input data-token-input="' +
          String(index) +
          '" type="text" value="' +
          escapeHtml(t.value) +
          '" style="padding:2px 5px;border:1px solid rgba(113,113,122,.28);border-radius:4px;font-size:11px;font-family:ui-monospace,monospace" />' +
          '<button data-token-save="' +
          String(index) +
          '" data-token-name="' +
          escapeHtml(t.name) +
          '" type="button" style="padding:2px 6px;border:1px solid rgba(113,113,122,.3);border-radius:4px;background:transparent;cursor:pointer;font-size:10px">Save</button>' +
          '</div>'
        )
      })
      .join('')

    return {
      title: 'Token Inspector',
      html:
        '<div>' +
        '<div style="display:flex;justify-content:space-between;margin-bottom:8px;opacity:.8;font-size:11px">' +
        '<span>' +
        escapeHtml(ctx.tokenDiff.summary) +
        '</span>' +
        '<span>' +
        String(ctx.tokens.length) +
        ' total</span>' +
        '</div>' +
        missingHtml +
        (rows || '<p style="opacity:.6">No tokens defined in tokens.css.</p>') +
        '</div>',
    }
  },
  hydrate(root: HTMLElement, _ctx: TokenInspectorContext, bridge: TokenInspectorBridge) {
    for (const btn of Array.from(root.querySelectorAll('[data-token-save]'))) {
      btn.addEventListener('click', () => {
        const idx = btn.getAttribute('data-token-save')
        const name = btn.getAttribute('data-token-name')
        if (!idx || !name) return
        const input = root.querySelector(`[data-token-input="${idx}"]`) as HTMLInputElement | null
        const value = input?.value.trim() ?? ''
        if (!value) return
        void bridge.updateToken(name, value).then(() => bridge.notify(`Updated ${name} = ${value}`))
      })
    }
  },
}

export default plugin
