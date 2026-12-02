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
  version: '1.1.0',
  contractVersion: '1.0' as const,
  category: 'developer' as const,
  zone: 'floating' as const,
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
        actionHtml: `<button type="button" class="doop-btn doop-btn-primary doop-btn-sm" data-patch='{"type":"open-missing-token-modal"}'>Fix</button>`,
      })
    }

    if (offGrid.length > 0) {
      suggestions.push({
        title: `${offGrid.length} off-grid artboard(s)`,
        detail: offGrid.map((a) => `${a.id}(${a.x},${a.y})`).join(', '),
        actionHtml: `<button id="sb-fix-grid" type="button" class="doop-btn doop-btn-primary doop-btn-sm">Snap 8px</button>`,
      })
    }

    if (ctx.tokenDiff.unused.length > 0) {
      suggestions.push({
        title: `${ctx.tokenDiff.unused.length} unused token(s) in tokens.css`,
        detail: ctx.tokenDiff.unused.slice(0, 4).join(', '),
        actionHtml: `<button type="button" class="doop-btn doop-btn-sm" data-patch='{"type":"notify","message":"Open Tokens inspector to review unused tokens."}'>Review</button>`,
      })
    }

    const itemsHtml =
      suggestions.length > 0
        ? suggestions
            .map(
              (s) =>
                `<div class="doop-section" style="gap:6px">` +
                `<div class="doop-row-between">` +
                `<div style="min-width:0"><div style="font-weight:600;font-size:11px">${esc(s.title)}</div>` +
                `<div class="doop-muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.detail)}</div></div>` +
                s.actionHtml +
                `</div>` +
                `</div>`,
            )
            .join('')
        : `<div class="doop-section"><span class="doop-badge doop-badge-success">All artboards aligned on 8px grid & tokens resolved.</span></div>`

    return {
      title: 'Studio Buddy',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-section">` +
        `<div class="doop-row-between"><span class="doop-section-title">Telemetry</span><span class="doop-badge">${
          duration !== undefined ? `${duration.toFixed(2)}ms` : 'idle'
        }</span></div>` +
        `<span class="doop-muted">${ctx.lastTelemetry?.lastEditedPath ? esc(ctx.lastTelemetry.lastEditedPath) : 'Waiting for batch_patch telemetry'}</span>` +
        `</div>` +
        itemsHtml +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: BuddyContext, bridge: BuddyBridge) {
    root.querySelector('#sb-fix-grid')?.addEventListener('click', () => {
      const offGrid = ctx.artifacts.filter((a) => a.x % 8 !== 0 || a.y % 8 !== 0)
      void Promise.all(
        offGrid.map((a) => bridge.setArtboardPosition(a.id, Math.round(a.x / 8) * 8, Math.round(a.y / 8) * 8)),
      ).then(() => bridge.notify(`Snapped ${offGrid.length} artboard(s) to 8px grid.`))
    })
  },
}

export default plugin
