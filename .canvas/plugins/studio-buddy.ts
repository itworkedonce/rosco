interface BuddyArtifact {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
}

interface BuddyContext {
  artifacts: BuddyArtifact[]
  tokenDiff: { unused: string[] }
  missingTokens: Array<{ tokenName: string; suggestions: Array<{ name: string }> }>
  lastTelemetry: { batchPatchDurationMs?: number; lastEditedPath?: string } | null
}

interface BuddyBridge {
  setArtboardPosition: (frameId: string, x: number, y: number) => Promise<unknown>
  notify: (message: string) => void
}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'studio-buddy',
  name: 'Studio Buddy',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'developer' as const,
  description: 'Experimental proactive studio companion reacting to edit telemetry with 1-click fixes.',
  commands: [
    {
      id: 'snap-all-artboards',
      label: 'Snap all artboards to 8px grid',
      run: (ctx: BuddyContext) =>
        ctx.artifacts.map((a) => ({
          type: 'set-artboard-position' as const,
          frameId: a.id,
          x: Math.round(a.x / 8) * 8,
          y: Math.round(a.y / 8) * 8,
        })),
    },
  ],
  panel(ctx: BuddyContext) {
    const offGrid = ctx.artifacts.filter((a) => a.x % 8 !== 0 || a.y % 8 !== 0)
    const duration = ctx.lastTelemetry?.batchPatchDurationMs

    const suggestions: Array<{ title: string; detail: string; actionHtml: string }> = []

    if (ctx.missingTokens.length > 0) {
      suggestions.push({
        title: `${ctx.missingTokens.length} unresolved var(--*) token(s)`,
        detail: `First missing: ${ctx.missingTokens[0]?.tokenName ?? ''}`,
        actionHtml:
          '<button type="button" data-patch=\'{"type":"open-missing-token-modal"}\' style="padding:3px 7px;border:none;border-radius:5px;background:#18181b;color:#fff;cursor:pointer;font-size:10px">Fix</button>',
      })
    }

    if (offGrid.length > 0) {
      suggestions.push({
        title: `${offGrid.length} off-grid artboard(s)`,
        detail: offGrid.map((a) => `${a.id}(${a.x},${a.y})`).join(', '),
        actionHtml:
          '<button id="sb-fix-grid" type="button" style="padding:3px 7px;border:none;border-radius:5px;background:#18181b;color:#fff;cursor:pointer;font-size:10px">Fix</button>',
      })
    }

    if (ctx.tokenDiff.unused.length > 0) {
      suggestions.push({
        title: `${ctx.tokenDiff.unused.length} unused token(s) in tokens.css`,
        detail: ctx.tokenDiff.unused.slice(0, 4).join(', '),
        actionHtml:
          '<button type="button" data-patch=\'{"type":"notify","message":"Open Token Inspector to inspect unused tokens."}\' style="padding:3px 7px;border:1px solid rgba(113,113,122,.3);border-radius:5px;background:transparent;cursor:pointer;font-size:10px">Review</button>',
      })
    }

    const itemsHtml =
      suggestions.length > 0
        ? suggestions
            .map(
              (s) =>
                '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px;border:1px solid rgba(113,113,122,.22);border-radius:8px">' +
                '<div style="min-width:0">' +
                '<div style="font-weight:600;font-size:11px">' +
                esc(s.title) +
                '</div>' +
                '<div style="font-size:10px;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
                esc(s.detail) +
                '</div>' +
                '</div>' +
                s.actionHtml +
                '</div>',
            )
            .join('')
        : '<div style="padding:8px;border:1px solid rgba(16,185,129,.3);border-radius:8px;font-size:11px;color:#0f7a45">All artboards aligned on 8px grid and tokens resolved.</div>'

    return {
      title: 'Studio Buddy',
      html:
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<div style="padding:7px;border-radius:8px;background:rgba(113,113,122,.08);font-size:11px">' +
        '<strong>Telemetry:</strong> ' +
        (duration !== undefined ? `Last batch_patch ${duration.toFixed(2)}ms` : 'Waiting for batch_patch telemetry') +
        (ctx.lastTelemetry?.lastEditedPath ? ` · ${esc(ctx.lastTelemetry.lastEditedPath)}` : '') +
        '</div>' +
        itemsHtml +
        '</div>',
    }
  },
  hydrate(root: HTMLElement, ctx: BuddyContext, bridge: BuddyBridge) {
    const fixGrid = root.querySelector('#sb-fix-grid') as HTMLButtonElement | null
    fixGrid?.addEventListener('click', () => {
      const offGrid = ctx.artifacts.filter((a) => a.x % 8 !== 0 || a.y % 8 !== 0)
      void Promise.all(
        offGrid.map((a) => bridge.setArtboardPosition(a.id, Math.round(a.x / 8) * 8, Math.round(a.y / 8) * 8)),
      ).then(() => bridge.notify(`Snapped ${offGrid.length} artboard(s) to 8px grid.`))
    })
  },
}

export default plugin
