interface CommentRecord {
  id: string
  canvasId: string
  frameId?: string
  elementId?: string
  snippet: string
  pageId?: string
  x?: number
  y?: number
  from: string
  text: string
  at: number
  resolvedBy?: string
  resolvedAt?: number
  parentId?: string
}

interface CommentsArtifact {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
}

interface CommentsContext {
  artifacts: CommentsArtifact[]
  selectedNode: { frameId: string; nodeId?: string } | null
  selection: { frameId: string | null }
  session: { mode: 'local' | 'parallel' | 'live'; peerCount: number }
}

interface CommentsBridge {
  fetchLocal: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => Promise<{ ok: boolean; status: number; body: string }>
  focusArtifact: (artifactId: string) => Promise<void>
  selectNode: (frameId: string, nodeId?: string | null) => Promise<void>
  renderStageOverlay: (svgMarkup: string | null) => Promise<void>
  notify: (message: string) => void
}

let filterMode: 'open' | 'resolved' = 'open'
let showStagePins = false
let commentsCache: CommentRecord[] = []
let loadedOnce = false
let loading = false
let lastError = ''
const replyDrafts: Record<string, string> = {}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function buildPinOverlay(ctx: CommentsContext, comments: CommentRecord[]): string {
  const openRoots = comments.filter((c) => !c.parentId && !c.resolvedAt)
  const byFrame = new Map(ctx.artifacts.map((a) => [a.id, a]))
  return openRoots
    .map((c, idx) => {
      const frame = c.frameId ? byFrame.get(c.frameId) : undefined
      const px = frame ? frame.x + (c.x ?? 24) : (c.x ?? 40)
      const py = frame ? frame.y + (c.y ?? 24) : (c.y ?? 40)
      return (
        `<g transform="translate(${px}, ${py})">` +
        `<circle r="11" fill="#0177d3" stroke="#ffffff" stroke-width="2" />` +
        `<text y="3.5" text-anchor="middle" fill="#ffffff" font-size="10" font-weight="600" font-family="ui-sans-serif,sans-serif">${idx + 1}</text>` +
        `</g>`
      )
    })
    .join('')
}

const plugin = {
  id: 'comments',
  name: 'Comments',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'floating' as const,
  description: 'Element-anchored comment threads, replies, resolve toggles, and opt-in stage pins.',
  panel(ctx: CommentsContext) {
    const roots = commentsCache.filter((c) => !c.parentId)
    const openRoots = roots.filter((c) => !c.resolvedAt)
    const resolvedRoots = roots.filter((c) => Boolean(c.resolvedAt))
    const visible = filterMode === 'open' ? openRoots : resolvedRoots
    const repliesByParent = new Map<string, CommentRecord[]>()
    for (const c of commentsCache) {
      if (!c.parentId) continue
      const list = repliesByParent.get(c.parentId) ?? []
      list.push(c)
      repliesByParent.set(c.parentId, list)
    }

    const sessionLabel = ctx.session.mode === 'live' ? `live · ${ctx.session.peerCount} peer(s)` : ctx.session.mode
    const targetFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
    const targetLabel = ctx.selectedNode?.nodeId
      ? `${ctx.selectedNode.frameId}#${ctx.selectedNode.nodeId}`
      : targetFrameId
        ? `${targetFrameId}`
        : 'Canvas'

    const threadHtml = visible
      .map((root) => {
        const replies = (repliesByParent.get(root.id) ?? []).slice().sort((a, b) => a.at - b.at)
        const replyList = replies
          .map(
            (r) =>
              `<div style="margin-top:4px;padding:4px 6px;border-radius:5px;background:var(--sub);font-size:11px">` +
              `<b>${esc(r.from)}</b>: ${esc(r.text)}</div>`,
          )
          .join('')

        return (
          `<div class="doop-section" style="gap:4px">` +
          `<div class="doop-row-between">` +
          `<span style="font-weight:600;font-size:11px">${esc(root.from)}</span>` +
          `<div class="doop-row">` +
          (root.frameId
            ? `<button type="button" class="doop-btn doop-btn-ghost doop-btn-sm" data-cmt-jump="${esc(root.id)}">Jump</button>`
            : '') +
          `<button type="button" class="doop-btn doop-btn-sm" data-cmt-resolve="${esc(root.id)}">${
            root.resolvedAt ? 'Reopen' : 'Resolve'
          }</button>` +
          `</div>` +
          `</div>` +
          `<div style="font-size:11.5px">${esc(root.text)}</div>` +
          (root.frameId
            ? `<div class="doop-muted">${esc(root.frameId)}${root.elementId ? `#${esc(root.elementId)}` : ''}</div>`
            : `<div class="doop-muted">Canvas pin</div>`) +
          replyList +
          `<div class="doop-row" style="margin-top:4px">` +
          `<input type="text" class="doop-input" data-cmt-reply-input="${esc(root.id)}" value="${esc(replyDrafts[root.id] ?? '')}" placeholder="Reply…" style="flex:1;height:22px;font-size:11px" />` +
          `<button type="button" class="doop-btn doop-btn-sm" data-cmt-reply-send="${esc(root.id)}">Send</button>` +
          `</div>` +
          `</div>`
        )
      })
      .join('')

    return {
      title: 'Comments',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-row-between">` +
        `<span class="doop-badge ${ctx.session.mode === 'live' ? 'doop-badge-success' : ''}">${esc(sessionLabel)}</span>` +
        `<button id="cmt-toggle-pins" type="button" class="doop-btn doop-btn-sm ${showStagePins ? 'doop-btn-primary' : ''}">${
          showStagePins ? 'Hide Stage Pins' : 'Show Stage Pins'
        }</button>` +
        `</div>` +
        `<div class="doop-seg" style="width:100%">` +
        `<button type="button" class="doop-seg-btn" data-active="${filterMode === 'open' ? 'true' : 'false'}" data-cmt-filter="open">Open (${openRoots.length})</button>` +
        `<button type="button" class="doop-seg-btn" data-active="${filterMode === 'resolved' ? 'true' : 'false'}" data-cmt-filter="resolved">Resolved (${resolvedRoots.length})</button>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-row-between" style="margin-bottom:4px"><span class="doop-muted">Pin to: ${esc(targetLabel)}</span></div>` +
        `<div class="doop-row">` +
        `<input id="cmt-new-text" type="text" class="doop-input" placeholder="Leave a comment…" style="flex:1" />` +
        `<button id="cmt-add" type="button" class="doop-btn doop-btn-primary doop-btn-sm">Post</button>` +
        `</div>` +
        `</div>` +
        (lastError ? `<div class="doop-muted" style="color:var(--accent-ink)">${esc(lastError)}</div>` : '') +
        (loading && !loadedOnce
          ? `<div class="doop-muted">Loading comments…</div>`
          : threadHtml || `<div class="doop-muted">No ${filterMode} comments yet.</div>`) +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: CommentsContext, bridge: CommentsBridge) {
    const rerender = () => {
      const next = plugin.panel(ctx)
      root.innerHTML = next.html
      plugin.hydrate(root, ctx, bridge)
    }

    const syncOverlay = () => {
      if (showStagePins) {
        void bridge.renderStageOverlay(buildPinOverlay(ctx, commentsCache))
      }
    }

    const loadComments = async () => {
      if (loading) return
      loading = true
      try {
        const res = await bridge.fetchLocal('/api/canvases/default/comments')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = JSON.parse(res.body) as { comments?: CommentRecord[] }
        commentsCache = Array.isArray(data.comments) ? data.comments : []
        loadedOnce = true
        lastError = ''
        syncOverlay()
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Failed to load comments'
      } finally {
        loading = false
        rerender()
      }
    }

    if (!loadedOnce && !loading) {
      void loadComments()
    } else {
      syncOverlay()
    }

    root.querySelector('#cmt-toggle-pins')?.addEventListener('click', () => {
      showStagePins = !showStagePins
      if (!showStagePins) {
        void bridge.renderStageOverlay(null)
      } else {
        void bridge.renderStageOverlay(buildPinOverlay(ctx, commentsCache))
      }
      rerender()
    })

    root.querySelectorAll('[data-cmt-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-cmt-filter') as 'open' | 'resolved' | null
        if (next && next !== filterMode) {
          filterMode = next
          rerender()
        }
      })
    })

    root.querySelector('#cmt-add')?.addEventListener('click', () => {
      const input = root.querySelector('#cmt-new-text') as HTMLInputElement | null
      const text = input?.value.trim() ?? ''
      if (!text) return
      const frameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
      const route = frameId ? `/api/frames/${encodeURIComponent(frameId)}/comments` : '/api/canvases/default/comments'
      const body = frameId
        ? {
            text,
            ...(ctx.selectedNode?.nodeId ? { elementId: ctx.selectedNode.nodeId } : {}),
            x: 24,
            y: 24,
          }
        : { text, pageId: 'page-1', x: 40, y: 40 }

      void bridge
        .fetchLocal(route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          bridge.notify('Comment posted')
          await loadComments()
        })
        .catch((err: unknown) => {
          lastError = err instanceof Error ? err.message : 'Failed to post comment'
          rerender()
        })
    })

    root.querySelectorAll('[data-cmt-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cmt-jump')
        const target = commentsCache.find((c) => c.id === id)
        if (!target?.frameId) return
        void bridge.focusArtifact(target.frameId)
        if (target.elementId) {
          void bridge.selectNode(target.frameId, target.elementId)
        }
      })
    })

    root.querySelectorAll('[data-cmt-resolve]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cmt-resolve')
        if (!id) return
        void bridge
          .fetchLocal(`/api/comments/${encodeURIComponent(id)}/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
          .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            await loadComments()
          })
          .catch((err: unknown) => {
            lastError = err instanceof Error ? err.message : 'Failed to update comment'
            rerender()
          })
      })
    })

    root.querySelectorAll('[data-cmt-reply-input]').forEach((el) => {
      el.addEventListener('input', () => {
        const id = el.getAttribute('data-cmt-reply-input')
        if (id) replyDrafts[id] = (el as HTMLInputElement).value
      })
    })

    root.querySelectorAll('[data-cmt-reply-send]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cmt-reply-send')
        if (!id) return
        const text = (replyDrafts[id] ?? '').trim()
        if (!text) return
        void bridge
          .fetchLocal(`/api/comments/${encodeURIComponent(id)}/replies`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
          })
          .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            replyDrafts[id] = ''
            await loadComments()
          })
          .catch((err: unknown) => {
            lastError = err instanceof Error ? err.message : 'Failed to send reply'
            rerender()
          })
      })
    })
  },
}

export default plugin
