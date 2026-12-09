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

const ICO_BUDDY =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="12" rx="3"/><path d="M12 2v6"/><circle cx="9" cy="14" r="1"/><circle cx="15" cy="14" r="1"/></svg>'
const ICO_SNAP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>'
const ICO_WRENCH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>'
const ICO_CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'studio-buddy',
  name: 'Studio Buddy',
  version: '1.2.0',
  contractVersion: '1.0' as const,
  category: 'developer' as const,
  zone: 'floating' as const,
  iconSvg: ICO_BUDDY,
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
        actionHtml: `<button type="button" class="rosco-btn rosco-btn-primary rosco-btn-sm" data-patch='{"type":"open-missing-token-modal"}'><span class="rosco-ico">${ICO_WRENCH}</span>Fix</button>`,
      })
    }

    if (offGrid.length > 0) {
      suggestions.push({
        title: `${offGrid.length} off-grid artboard(s)`,
        detail: offGrid.map((a) => `${a.id}(${a.x},${a.y})`).join(', '),
        actionHtml: `<button id="sb-fix-grid" type="button" class="rosco-btn rosco-btn-primary rosco-btn-sm"><span class="rosco-ico">${ICO_SNAP}</span>Snap 8px</button>`,
      })
    }

    if (ctx.tokenDiff.unused.length > 0) {
      suggestions.push({
        title: `${ctx.tokenDiff.unused.length} unused token(s) in tokens.css`,
        detail: ctx.tokenDiff.unused.slice(0, 4).join(', '),
        actionHtml: `<button type="button" class="rosco-btn rosco-btn-sm" data-patch='{"type":"notify","message":"Open Tokens inspector to review unused tokens."}'>Review</button>`,
      })
    }

    const itemsHtml =
      suggestions.length > 0
        ? suggestions
            .map(
              (s) =>
                `<div class="rosco-section" style="gap:6px">` +
                `<div class="rosco-row-between">` +
                `<div style="min-width:0"><div style="font-weight:600;font-size:11px">${esc(s.title)}</div>` +
                `<div class="rosco-muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.detail)}</div></div>` +
                s.actionHtml +
                `</div>` +
                `</div>`,
            )
            .join('')
        : `<div class="rosco-section"><span class="rosco-badge rosco-badge-success"><span class="rosco-ico">${ICO_CHECK}</span>All artboards aligned on 8px grid &amp; tokens resolved.</span></div>`

    return {
      title: 'Studio Buddy',
      html:
        `<div class="rosco-stack">` +
        `<div class="rosco-section">` +
        `<div class="rosco-row-between"><span class="rosco-row" style="gap:5px"><span class="rosco-ico">${ICO_BUDDY}</span><span class="rosco-section-title">Telemetry</span></span><span class="rosco-badge">${
          duration !== undefined ? `${duration.toFixed(2)}ms` : 'idle'
        }</span></div>` +
        `<span class="rosco-muted">${ctx.lastTelemetry?.lastEditedPath ? esc(ctx.lastTelemetry.lastEditedPath) : 'Waiting for batch_patch telemetry'}</span>` +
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
