interface DomTreeNode {
  id: string
  tag: string
  name?: string
  classes?: string[]
  field?: string
  text?: string
  children?: DomTreeNode[]
}

interface LayersArtifact {
  id: string
  name: string
}

interface LayersContext {
  artifacts: LayersArtifact[]
  domTree: Record<string, DomTreeNode[]>
  selectedNode: { frameId: string; nodeId?: string; selector?: string; tag?: string } | null
  hoveredNode: { frameId: string; nodeId: string } | null
  selection: { frameId: string | null }
}

interface LayersBridge {
  selectNode: (frameId: string, nodeId?: string | null) => Promise<void>
  hoverNode: (frameId: string | null, nodeId?: string | null) => Promise<void>
  focusArtifact: (artifactId: string) => Promise<void>
  applyBatchPatch: (artifactId: string, operations: Array<Record<string, unknown>>, intent: string) => Promise<unknown>
  notify: (message: string) => void
}

let filterQuery = ''
const collapsedIds = new Set<string>()

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function collapseKey(frameId: string, nodeId: string): string {
  return `${frameId}:${nodeId}`
}

function nodeMatches(node: DomTreeNode, q: string): boolean {
  if (!q) return true
  const needle = q.toLowerCase()
  const hay = [node.tag, node.name ?? '', node.field ?? '', node.text ?? '', ...(node.classes ?? [])]
    .join(' ')
    .toLowerCase()
  if (hay.includes(needle)) return true
  return (node.children ?? []).some((child) => nodeMatches(child, q))
}

interface SiblingLookup {
  prevId: string | null
  nextId: string | null
  isRoot: boolean
}

function findSiblings(nodes: DomTreeNode[], targetId: string, depth = 0): SiblingLookup | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    if (!node) continue
    if (node.id === targetId) {
      return {
        prevId: i > 0 ? (nodes[i - 1]?.id ?? null) : null,
        nextId: i + 1 < nodes.length ? (nodes[i + 1]?.id ?? null) : null,
        isRoot: depth === 0 || node.tag === 'body' || node.tag === 'html',
      }
    }
    if (node.children && node.children.length > 0) {
      const found = findSiblings(node.children, targetId, depth + 1)
      if (found) return found
    }
  }
  return null
}

function renderTreeRows(frameId: string, nodes: DomTreeNode[], ctx: LayersContext, depth: number, q: string): string {
  let out = ''
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    if (!node || !nodeMatches(node, q)) continue
    const children = node.children ?? []
    const hasChildren = children.length > 0
    const collapsed = collapsedIds.has(collapseKey(frameId, node.id)) && !q
    const isSelected = ctx.selectedNode?.frameId === frameId && ctx.selectedNode?.nodeId === node.id
    const isHovered = ctx.hoveredNode?.frameId === frameId && ctx.hoveredNode?.nodeId === node.id
    const isRoot = depth === 0 || node.tag === 'body' || node.tag === 'html'
    const label = node.name || (node.classes?.[0] ? `.${node.classes[0]}` : '') || node.text?.slice(0, 22) || node.tag
    const indents = Array.from({ length: depth }, () => `<span class="doop-tree-indent"></span>`).join('')
    const prevSiblingId = i > 0 ? (nodes[i - 1]?.id ?? '') : ''
    const nextSiblingId = i + 1 < nodes.length ? (nodes[i + 1]?.id ?? '') : ''

    out +=
      `<div class="doop-tree-row" data-layer-frame="${esc(frameId)}" data-layer-node="${esc(node.id)}" data-selected="${isSelected ? 'true' : 'false'}" data-hovered="${isHovered ? 'true' : 'false'}">` +
      indents +
      (hasChildren
        ? `<button type="button" class="doop-btn-icon" data-toggle-frame="${esc(frameId)}" data-toggle-node="${esc(node.id)}" title="${collapsed ? 'Expand' : 'Collapse'}" style="width:16px;height:16px;font-size:10px">${collapsed ? '▸' : '▾'}</button>`
        : `<span style="width:16px;display:inline-block;text-align:center;opacity:.35;font-size:9px">•</span>`) +
      `<span class="doop-badge" style="padding:0 4px;font-size:9px;text-transform:lowercase">${esc(node.tag)}</span>` +
      `<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px">${esc(label)}</span>` +
      (node.field ? `<span class="doop-badge doop-badge-brand" style="font-size:9px">${esc(node.field)}</span>` : '') +
      `<span class="doop-tree-actions">` +
      (prevSiblingId
        ? `<button type="button" class="doop-btn-icon" data-act="up" data-frame="${esc(frameId)}" data-node="${esc(node.id)}" data-target="${esc(prevSiblingId)}" title="Move Up" style="width:18px;height:18px">↑</button>`
        : '') +
      (nextSiblingId
        ? `<button type="button" class="doop-btn-icon" data-act="down" data-frame="${esc(frameId)}" data-node="${esc(node.id)}" data-target="${esc(nextSiblingId)}" title="Move Down" style="width:18px;height:18px">↓</button>`
        : '') +
      (!isRoot
        ? `<button type="button" class="doop-btn-icon" data-act="dup" data-frame="${esc(frameId)}" data-node="${esc(node.id)}" title="Duplicate" style="width:18px;height:18px">⧉</button>` +
          `<button type="button" class="doop-btn-icon" data-act="del" data-frame="${esc(frameId)}" data-node="${esc(node.id)}" title="Delete" style="width:18px;height:18px">×</button>`
        : '') +
      `</span>` +
      `</div>`

    if (hasChildren && !collapsed) {
      out += renderTreeRows(frameId, children, ctx, depth + 1, q)
    }
  }
  return out
}

const plugin = {
  id: 'layers',
  name: 'Layers',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'left' as const,
  description:
    'Expandable DOM tree outline per artboard with hover highlight, selection sync, reorder, duplicate, and delete.',
  panel(ctx: LayersContext) {
    const activeFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id ?? null
    const artboards = ctx.artifacts.slice().sort((a, b) => {
      if (a.id === activeFrameId) return -1
      if (b.id === activeFrameId) return 1
      return 0
    })

    const treesHtml = artboards
      .map((artboard) => {
        const nodes = ctx.domTree[artboard.id] ?? []
        const isCurrentFrame = artboard.id === activeFrameId
        const rows = renderTreeRows(artboard.id, nodes, ctx, 0, filterQuery)
        return (
          `<div class="doop-section">` +
          `<div class="doop-section-hd">` +
          `<button type="button" class="doop-btn-ghost" data-focus-frame="${esc(artboard.id)}" style="padding:1px 4px;font-weight:600;font-size:11px;color:${isCurrentFrame ? 'var(--doop-brand)' : 'inherit'}">${esc(artboard.name || artboard.id)}</button>` +
          `<span class="doop-badge">${nodes.length} root</span>` +
          `</div>` +
          `<div style="display:flex;flex-direction:column;gap:1px">${rows || '<span class="doop-muted">No matching layers.</span>'}</div>` +
          `</div>`
        )
      })
      .join('')

    return {
      title: 'Layers',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-row">` +
        `<input id="layers-filter" class="doop-input" placeholder="Filter tag, class, field, text…" value="${esc(filterQuery)}" style="flex:1" />` +
        `<button type="button" class="doop-btn doop-btn-sm" id="layers-expand-all" title="Expand all nodes">All</button>` +
        `</div>` +
        (treesHtml || `<div class="doop-section"><span class="doop-muted">No artboards loaded.</span></div>`) +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: LayersContext, bridge: LayersBridge) {
    const rerender = () => {
      const next = plugin.panel(ctx)
      root.innerHTML = next.html
      plugin.hydrate(root, ctx, bridge)
    }

    const filterInput = root.querySelector('#layers-filter') as HTMLInputElement | null
    filterInput?.addEventListener('input', () => {
      filterQuery = filterInput.value
      const caret = filterInput.selectionStart ?? filterQuery.length
      rerender()
      const restored = root.querySelector('#layers-filter') as HTMLInputElement | null
      restored?.focus()
      restored?.setSelectionRange(caret, caret)
    })

    root.querySelector('#layers-expand-all')?.addEventListener('click', () => {
      collapsedIds.clear()
      rerender()
    })

    root.querySelectorAll('[data-focus-frame]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const frameId = btn.getAttribute('data-focus-frame')
        if (frameId) {
          void bridge.focusArtifact(frameId)
          void bridge.selectNode(frameId, null)
        }
      })
    })

    root.querySelectorAll('[data-toggle-node]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        const frameId = btn.getAttribute('data-toggle-frame')
        const nodeId = btn.getAttribute('data-toggle-node')
        if (!frameId || !nodeId) return
        const key = collapseKey(frameId, nodeId)
        if (collapsedIds.has(key)) collapsedIds.delete(key)
        else collapsedIds.add(key)
        rerender()
      })
    })

    root.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        const act = btn.getAttribute('data-act')
        const frameId = btn.getAttribute('data-frame')
        const nodeId = btn.getAttribute('data-node')
        const targetId = btn.getAttribute('data-target')
        if (!frameId || !nodeId) return

        if (act === 'up' && targetId) {
          void bridge
            .applyBatchPatch(
              frameId,
              [{ op: 'reorder_node', id: nodeId, targetId, place: 'before' }],
              `Move ${nodeId} before ${targetId}`,
            )
            .then(() => bridge.notify(`Moved ${nodeId} up`))
          return
        }
        if (act === 'down' && targetId) {
          void bridge
            .applyBatchPatch(
              frameId,
              [{ op: 'reorder_node', id: nodeId, targetId, place: 'after' }],
              `Move ${nodeId} after ${targetId}`,
            )
            .then(() => bridge.notify(`Moved ${nodeId} down`))
          return
        }
        if (act === 'dup') {
          void bridge
            .applyBatchPatch(frameId, [{ op: 'duplicate_node', id: nodeId, place: 'after' }], `Duplicate ${nodeId}`)
            .then(() => bridge.notify(`Duplicated ${nodeId}`))
          return
        }
        if (act === 'del') {
          const nodes = ctx.domTree[frameId] ?? []
          const info = findSiblings(nodes, nodeId)
          if (info?.isRoot) return
          void bridge
            .applyBatchPatch(frameId, [{ id: nodeId, delete: true }], `Delete ${nodeId}`)
            .then(() => bridge.notify(`Deleted ${nodeId}`))
        }
      })
    })

    root.querySelectorAll('[data-layer-node]').forEach((row) => {
      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('button')) return
        const frameId = row.getAttribute('data-layer-frame')
        const nodeId = row.getAttribute('data-layer-node')
        if (frameId && nodeId) {
          void bridge.selectNode(frameId, nodeId)
        }
      })
      row.addEventListener('mouseenter', () => {
        const frameId = row.getAttribute('data-layer-frame')
        const nodeId = row.getAttribute('data-layer-node')
        if (frameId && nodeId) void bridge.hoverNode(frameId, nodeId)
      })
      row.addEventListener('mouseleave', () => {
        void bridge.hoverNode(null, null)
      })
    })
  },
}

export default plugin
