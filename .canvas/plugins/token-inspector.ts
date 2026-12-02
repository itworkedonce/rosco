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

interface TokenUsageTarget {
  artifactId: string
  nodeId?: string
  selector?: string
}

interface TokenUsageEntry {
  count: number
  targets: TokenUsageTarget[]
}

interface TokenInspectorContext {
  tokens: TokenEntry[]
  tokenDiff: {
    added: Array<{ name: string; value: string }>
    edited: Array<{ name: string; baseValue: string; currentValue: string }>
    unused: string[]
    summary: string
  }
  tokenUsage: Record<string, TokenUsageEntry>
  missingTokens: MissingTokenItem[]
}

interface TokenInspectorBridge {
  updateToken: (name: string, value: string, theme?: string) => Promise<unknown>
  createToken: (input: { name: string; type: string; value: string; intent?: string }) => Promise<unknown>
  renameToken: (oldName: string, newName: string, intent?: string) => Promise<unknown>
  deleteToken: (name: string, intent?: string) => Promise<unknown>
  selectNode: (frameId: string, nodeId?: string | null) => Promise<void>
  notify: (message: string) => void
}

let categoryFilter: 'all' | 'color' | 'typography' | 'spacing' | 'other' = 'all'
let searchQuery = ''
let showCreateForm = false
let editingRename: string | null = null
let expandedUsageToken: string | null = null

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function classifyToken(t: TokenEntry): 'color' | 'typography' | 'spacing' | 'other' {
  const tp = t.type.toLowerCase()
  const nm = t.name.toLowerCase()
  const val = t.value.trim()
  if (tp === 'color' || nm.includes('color') || val.startsWith('#') || val.startsWith('rgb') || val.startsWith('hsl')) {
    return 'color'
  }
  if (
    tp.includes('font') ||
    tp.includes('typo') ||
    nm.includes('font') ||
    nm.includes('text-') ||
    nm.includes('leading') ||
    nm.includes('tracking')
  ) {
    return 'typography'
  }
  if (tp.includes('space') || tp.includes('gap') || nm.includes('space') || nm.includes('gap') || nm.includes('pad')) {
    return 'spacing'
  }
  return 'other'
}

function hexOrFallback(value: string): string {
  const t = value.trim()
  if (/^#[0-9a-f]{6}$/i.test(t)) return t
  if (/^#[0-9a-f]{3}$/i.test(t)) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`
  }
  return '#3b82f6'
}

function pxMetric(value: string): number {
  const n = parseFloat(value)
  if (!Number.isFinite(n)) return 0
  if (value.includes('rem')) return Math.min(100, Math.max(4, n * 16 * 1.4))
  return Math.min(100, Math.max(4, n * 1.4))
}

const plugin = {
  id: 'token-inspector',
  name: 'Tokens',
  version: '1.1.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'right' as const,
  description:
    'Token Inspector: categorized visual design tokens with live color pickers, spacing rulers, typography specimens, usage tracking & CRUD.',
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
    const unusedSet = new Set(ctx.tokenDiff.unused)

    const missingHtml =
      ctx.missingTokens.length > 0
        ? `<div class="doop-section" style="border-color:color-mix(in srgb,var(--doop-warn) 45%,transparent)">` +
          `<div class="doop-section-hd"><span class="doop-section-title" style="color:var(--doop-warn)">Missing Tokens (${ctx.missingTokens.length})</span></div>` +
          ctx.missingTokens
            .slice(0, 6)
            .map((m) => {
              const top = m.suggestions[0]
              const patchJson = top
                ? JSON.stringify({
                    type: 'resolve-missing-tokens',
                    replacements: { [m.tokenName]: top.name },
                    intent: `Replace --${m.tokenName} with --${top.name}`,
                  })
                : ''
              return (
                `<div class="doop-row-between" style="gap:6px">` +
                `<span style="font-family:var(--doop-mono);font-size:11px">--${esc(m.tokenName)} (${m.occurrences}×)</span>` +
                (top
                  ? `<button type="button" class="doop-btn doop-btn-sm" data-patch='${esc(patchJson)}'>Use --${esc(top.name)}</button>`
                  : `<span class="doop-muted">No match</span>`) +
                `</div>`
              )
            })
            .join('') +
          `</div>`
        : ''

    const createFormHtml = showCreateForm
      ? `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">New Token</span></div>` +
        `<input id="ti-new-name" class="doop-input" placeholder="token-name (e.g. brand-accent)" />` +
        `<div class="doop-grid-2">` +
        `<select id="ti-new-type" class="doop-select">` +
        `<option value="color">color</option><option value="spacing">spacing</option><option value="font">font</option><option value="radius">radius</option><option value="shadow">shadow</option>` +
        `</select>` +
        `<input id="ti-new-val" class="doop-input" placeholder="#3b82f6 or 16px" value="#3b82f6" />` +
        `</div>` +
        `<div class="doop-row">` +
        `<button type="button" id="ti-create-submit" class="doop-btn doop-btn-primary doop-btn-sm" style="flex:1">Create</button>` +
        `<button type="button" id="ti-create-cancel" class="doop-btn doop-btn-sm">Cancel</button>` +
        `</div>` +
        `</div>`
      : ''

    const q = searchQuery.trim().toLowerCase()
    const filtered = ctx.tokens.filter((t) => {
      if (categoryFilter !== 'all' && classifyToken(t) !== categoryFilter) return false
      if (q && !t.name.toLowerCase().includes(q) && !t.value.toLowerCase().includes(q)) return false
      return true
    })

    const rowsHtml = filtered
      .map((t) => {
        const cat = classifyToken(t)
        const base = editedMap.get(t.name)
        const isAdded = addedSet.has(t.name)
        const usage = ctx.tokenUsage[t.name]
        const usageCount = usage?.count ?? 0
        const isUnused = usageCount === 0 && unusedSet.has(t.name)

        const statusBadge = isAdded
          ? `<span class="doop-badge doop-badge-success">NEW</span>`
          : base !== undefined
            ? `<span class="doop-badge doop-badge-warn" title="Was ${esc(base)}">EDITED</span>`
            : isUnused
              ? `<span class="doop-badge">0×</span>`
              : ''

        const usagePill =
          usageCount > 0
            ? `<button type="button" class="doop-badge doop-badge-brand" data-toggle-usage="${esc(t.name)}" title="Show used nodes">Used in ${usageCount}</button>`
            : ''

        const previewHtml =
          cat === 'color'
            ? `<input type="color" class="doop-swatch" data-token-color="${esc(t.name)}" value="${hexOrFallback(t.value)}" style="width:24px;height:22px;flex-shrink:0" />`
            : cat === 'spacing'
              ? `<div class="doop-token-bar-track" style="width:68px;flex-shrink:0"><div class="doop-token-bar-fill" style="width:${pxMetric(t.value)}%"></div></div>`
              : cat === 'typography'
                ? `<span class="doop-type-specimen" style="${t.name.includes('size') ? `font-size:${esc(t.value)}` : `font-family:${esc(t.value)}`}">Ag</span>`
                : `<span class="doop-badge" style="padding:1px 5px">${esc(t.type)}</span>`

        const renameRowHtml =
          editingRename === t.name
            ? `<div class="doop-row" style="margin-top:4px">` +
              `<input class="doop-input" data-rename-input="${esc(t.name)}" value="${esc(t.name)}" style="flex:1" />` +
              `<button type="button" class="doop-btn doop-btn-primary doop-btn-sm" data-rename-save="${esc(t.name)}">Save</button>` +
              `<button type="button" class="doop-btn doop-btn-sm" data-rename-cancel="1">×</button>` +
              `</div>`
            : ''

        const usageTargetsHtml =
          expandedUsageToken === t.name && usage && usage.targets.length > 0
            ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">` +
              usage.targets
                .slice(0, 12)
                .map((tgt) => {
                  const lbl = tgt.nodeId
                    ? `${tgt.artifactId}#${tgt.nodeId}`
                    : `${tgt.artifactId}:${tgt.selector ?? 'css'}`
                  return `<button type="button" class="doop-btn doop-btn-sm" data-jump-frame="${esc(tgt.artifactId)}" data-jump-node="${esc(tgt.nodeId ?? '')}">${esc(lbl)}</button>`
                })
                .join('') +
              `</div>`
            : ''

        return (
          `<div class="doop-section" style="padding:7px;gap:5px">` +
          `<div class="doop-row-between" style="gap:4px">` +
          `<span style="font-family:var(--doop-mono);font-size:11px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">--${esc(t.name)}</span>` +
          `<span class="doop-row" style="gap:4px;flex-shrink:0">${statusBadge}${usagePill}` +
          `<button type="button" class="doop-btn-icon" data-rename-open="${esc(t.name)}" title="Rename token" style="width:18px;height:18px">✎</button>` +
          `<button type="button" class="doop-btn-icon" data-delete-token="${esc(t.name)}" title="Delete token" style="width:18px;height:18px">×</button>` +
          `</span>` +
          `</div>` +
          `<div class="doop-row">` +
          previewHtml +
          `<input class="doop-input" data-token-input="${esc(t.name)}" value="${esc(t.value)}" style="flex:1" />` +
          `</div>` +
          renameRowHtml +
          usageTargetsHtml +
          `</div>`
        )
      })
      .join('')

    return {
      title: 'Tokens',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd">` +
        `<span class="doop-section-title">${ctx.tokens.length} Design Tokens</span>` +
        `<button type="button" id="ti-new-btn" class="doop-btn doop-btn-sm">+ Token</button>` +
        `</div>` +
        `<span class="doop-muted">${esc(ctx.tokenDiff.summary || 'In sync with baseline')}</span>` +
        `<input id="ti-search" class="doop-input" placeholder="Filter token name or value…" value="${esc(searchQuery)}" />` +
        `<div class="doop-seg">` +
        (
          [
            ['all', 'All'],
            ['color', 'Colors'],
            ['typography', 'Type'],
            ['spacing', 'Space'],
            ['other', 'Other'],
          ] as const
        )
          .map(
            ([id, lbl]) =>
              `<button type="button" class="doop-seg-btn" data-active="${categoryFilter === id ? 'true' : 'false'}" data-cat="${id}">${lbl}</button>`,
          )
          .join('') +
        `</div>` +
        `</div>` +
        createFormHtml +
        missingHtml +
        `<div class="doop-stack" style="gap:6px">${rowsHtml || '<span class="doop-muted">No matching tokens.</span>'}</div>` +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: TokenInspectorContext, bridge: TokenInspectorBridge) {
    const rerender = () => {
      const next = plugin.panel(ctx)
      root.innerHTML = next.html
      plugin.hydrate(root, ctx, bridge)
    }

    const searchInput = root.querySelector('#ti-search') as HTMLInputElement | null
    searchInput?.addEventListener('input', () => {
      searchQuery = searchInput.value
      const caret = searchInput.selectionStart ?? searchQuery.length
      rerender()
      const restored = root.querySelector('#ti-search') as HTMLInputElement | null
      restored?.focus()
      restored?.setSelectionRange(caret, caret)
    })

    root.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.getAttribute('data-cat') as typeof categoryFilter | null
        if (cat) {
          categoryFilter = cat
          rerender()
        }
      })
    })

    root.querySelector('#ti-new-btn')?.addEventListener('click', () => {
      showCreateForm = !showCreateForm
      rerender()
    })
    root.querySelector('#ti-create-cancel')?.addEventListener('click', () => {
      showCreateForm = false
      rerender()
    })
    root.querySelector('#ti-create-submit')?.addEventListener('click', () => {
      const name = (root.querySelector('#ti-new-name') as HTMLInputElement | null)?.value.trim() ?? ''
      const type = (root.querySelector('#ti-new-type') as HTMLSelectElement | null)?.value ?? 'color'
      const value = (root.querySelector('#ti-new-val') as HTMLInputElement | null)?.value.trim() ?? ''
      if (!name || !value) {
        bridge.notify('Provide token name and value')
        return
      }
      showCreateForm = false
      void bridge
        .createToken({ name: name.replace(/^--/, ''), type, value })
        .then(() => bridge.notify(`Created --${name.replace(/^--/, '')}`))
    })

    root.querySelectorAll('[data-token-input]').forEach((el) => {
      const input = el as HTMLInputElement
      const name = input.getAttribute('data-token-input')
      if (!name) return
      input.addEventListener('change', () => {
        const val = input.value.trim()
        if (!val) return
        void bridge.updateToken(name, val).then(() => bridge.notify(`Updated --${name}`))
      })
    })

    root.querySelectorAll('[data-token-color]').forEach((el) => {
      const picker = el as HTMLInputElement
      const name = picker.getAttribute('data-token-color')
      if (!name) return
      picker.addEventListener('change', () => {
        const textIn = root.querySelector(`[data-token-input="${CSS.escape(name)}"]`) as HTMLInputElement | null
        if (textIn) textIn.value = picker.value
        void bridge.updateToken(name, picker.value).then(() => bridge.notify(`Updated --${name}`))
      })
    })

    root.querySelectorAll('[data-rename-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nm = btn.getAttribute('data-rename-open')
        editingRename = editingRename === nm ? null : nm
        rerender()
      })
    })
    root.querySelectorAll('[data-rename-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingRename = null
        rerender()
      })
    })
    root.querySelectorAll('[data-rename-save]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const oldName = btn.getAttribute('data-rename-save')
        if (!oldName) return
        const input = root.querySelector(`[data-rename-input="${CSS.escape(oldName)}"]`) as HTMLInputElement | null
        const newName = (input?.value ?? '').trim().replace(/^--/, '')
        editingRename = null
        if (!newName || newName === oldName) {
          rerender()
          return
        }
        void bridge.renameToken(oldName, newName).then(() => bridge.notify(`Renamed --${oldName} -> --${newName}`))
      })
    })

    root.querySelectorAll('[data-delete-token]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-delete-token')
        if (!name) return
        void bridge.deleteToken(name).then(() => bridge.notify(`Deleted --${name}`))
      })
    })

    root.querySelectorAll('[data-toggle-usage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-toggle-usage')
        expandedUsageToken = expandedUsageToken === name ? null : name
        rerender()
      })
    })

    root.querySelectorAll('[data-jump-frame]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const frameId = btn.getAttribute('data-jump-frame')
        const nodeId = btn.getAttribute('data-jump-node') || null
        if (frameId) void bridge.selectNode(frameId, nodeId)
      })
    })
  },
}

export default plugin
