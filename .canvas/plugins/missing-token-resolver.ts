interface MissingToken {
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
