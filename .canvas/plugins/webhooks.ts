interface WebhookRecord {
  id: string
  url: string
  events: string[]
  enabled: boolean
  createdAt: number
  lastStatus: number | null
  lastAt: number | null
  lastError: string | null
  failures: number
}

interface WebhooksBridge {
  fetchLocal: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => Promise<{ ok: boolean; status: number; body: string }>
  notify: (message: string) => void
}

const ALL_EVENTS = [
  'comment.created',
  'comment.replied',
  'comment.resolved',
  'frame.created',
  'task.completed',
  'task.failed',
] as const

let hooksCache: WebhookRecord[] = []
let loadedOnce = false
let loading = false
let urlDraft = ''
let selectedEvents: string[] = [...ALL_EVENTS]
let revealedSecret: { id: string; secret: string } | null = null
let statusNote = ''
let errorNote = ''

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function healthSummary(hook: WebhookRecord): { text: string; badgeClass: string } {
  if (!hook.enabled) return { text: 'Off', badgeClass: '' }
  if (!hook.lastAt) return { text: 'No deliveries', badgeClass: '' }
  if (hook.failures > 0) {
    return { text: `Failing (${hook.failures}×) · ${hook.lastError ?? 'error'}`, badgeClass: 'doop-badge-warn' }
  }
  return { text: `HTTP ${hook.lastStatus ?? 200}`, badgeClass: 'doop-badge-success' }
}

const plugin = {
  id: 'webhooks',
  name: 'Webhooks',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'developer' as const,
  zone: 'floating' as const,
  description: 'Outbound HMAC-SHA256 webhook subscriptions (X-Doop-Signature) with secret rotation and test delivery.',
  panel() {
    const eventChecks = ALL_EVENTS.map((ev) => {
      const checked = selectedEvents.includes(ev)
      return (
        `<label class="doop-row" style="font-size:10.5px;cursor:pointer">` +
        `<input type="checkbox" data-wh-ev="${ev}" ${checked ? 'checked' : ''} />` +
        `<span class="doop-mono">${ev}</span>` +
        `</label>`
      )
    }).join('')

    const secretBanner = revealedSecret
      ? `<div class="doop-section" style="background:var(--brand-soft);padding:6px 8px;border-radius:6px">` +
        `<div style="font-weight:600;font-size:11px">Signing Secret (shown once)</div>` +
        `<div class="doop-mono" style="font-size:10.5px;word-break:break-all;margin-top:2px">${esc(revealedSecret.secret)}</div>` +
        `<div class="doop-muted" style="margin-top:2px">Header: X-Doop-Signature: sha256=HMAC_SHA256(secret, body)</div>` +
        `</div>`
      : ''

    const listHtml = hooksCache
      .map((hook) => {
        const health = healthSummary(hook)
        return (
          `<div class="doop-section" style="gap:4px">` +
          `<div class="doop-row-between">` +
          `<span style="font-weight:600;font-size:11px">${esc(hostOf(hook.url))}</span>` +
          `<span class="doop-badge ${health.badgeClass}">${esc(health.text)}</span>` +
          `</div>` +
          `<div class="doop-mono doop-muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(hook.url)}</div>` +
          `<div class="doop-muted">${esc(hook.events.join(' · '))}</div>` +
          `<div class="doop-row" style="flex-wrap:wrap;margin-top:4px">` +
          `<button type="button" class="doop-btn doop-btn-sm" data-wh-test="${esc(hook.id)}">Test</button>` +
          `<button type="button" class="doop-btn doop-btn-sm" data-wh-rotate="${esc(hook.id)}">Rotate</button>` +
          `<button type="button" class="doop-btn doop-btn-sm" data-wh-toggle="${esc(hook.id)}">${hook.enabled ? 'Disable' : 'Enable'}</button>` +
          `<button type="button" class="doop-btn doop-btn-danger doop-btn-sm" data-wh-del="${esc(hook.id)}">Remove</button>` +
          `</div>` +
          `</div>`
        )
      })
      .join('')

    return {
      title: 'Webhooks',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-section">` +
        `<div class="doop-row">` +
        `<input id="wh-url" type="url" class="doop-input" value="${esc(urlDraft)}" placeholder="https://hooks.example.com/doop" style="flex:1" />` +
        `<button id="wh-add" type="button" class="doop-btn doop-btn-primary doop-btn-sm">Add</button>` +
        `</div>` +
        `<div class="doop-grid-2" style="margin-top:6px">${eventChecks}</div>` +
        `</div>` +
        secretBanner +
        (errorNote ? `<div class="doop-muted" style="color:var(--accent-ink)">${esc(errorNote)}</div>` : '') +
        (statusNote ? `<div class="doop-muted" style="color:var(--success-ink)">${esc(statusNote)}</div>` : '') +
        (loading && !loadedOnce
          ? `<div class="doop-muted">Loading webhooks…</div>`
          : listHtml || `<div class="doop-muted">No webhooks configured.</div>`) +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, _ctx: unknown, bridge: WebhooksBridge) {
    const rerender = () => {
      const next = plugin.panel()
      root.innerHTML = next.html
      plugin.hydrate(root, _ctx, bridge)
    }

    const loadHooks = async () => {
      if (loading) return
      loading = true
      try {
        const res = await bridge.fetchLocal('/api/webhooks')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const parsed = JSON.parse(res.body) as WebhookRecord[]
        hooksCache = Array.isArray(parsed) ? parsed : []
        loadedOnce = true
        errorNote = ''
      } catch (err) {
        errorNote = err instanceof Error ? err.message : 'Failed to load webhooks'
      } finally {
        loading = false
        rerender()
      }
    }

    if (!loadedOnce && !loading) {
      void loadHooks()
    }

    const urlInput = root.querySelector('#wh-url') as HTMLInputElement | null
    urlInput?.addEventListener('input', () => {
      urlDraft = urlInput.value
    })

    root.querySelectorAll('[data-wh-ev]').forEach((el) => {
      el.addEventListener('change', () => {
        const ev = el.getAttribute('data-wh-ev')
        if (!ev) return
        const checked = (el as HTMLInputElement).checked
        selectedEvents = checked ? [...new Set([...selectedEvents, ev])] : selectedEvents.filter((x) => x !== ev)
      })
    })

    root.querySelector('#wh-add')?.addEventListener('click', () => {
      const url = urlDraft.trim()
      if (!url || selectedEvents.length === 0) return
      errorNote = ''
      statusNote = ''
      void bridge
        .fetchLocal('/api/webhooks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, events: selectedEvents }),
        })
        .then(async (res) => {
          const parsed = JSON.parse(res.body) as WebhookRecord & { secret?: string; error?: string }
          if (!res.ok) throw new Error(parsed.error || `HTTP ${res.status}`)
          urlDraft = ''
          if (parsed.secret) revealedSecret = { id: parsed.id, secret: parsed.secret }
          statusNote = 'Webhook created'
          bridge.notify('Webhook created')
          await loadHooks()
        })
        .catch((err: unknown) => {
          errorNote = err instanceof Error ? err.message : 'Failed to create webhook'
          rerender()
        })
    })

    root.querySelectorAll('[data-wh-test]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-wh-test')
        if (!id) return
        void bridge
          .fetchLocal(`/api/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST', body: '{}' })
          .then(async (res) => {
            const out = JSON.parse(res.body) as { ok: boolean; status: number | null; error?: string }
            statusNote = out.ok ? `Test ping delivered (HTTP ${out.status})` : ''
            errorNote = out.ok ? '' : `Test ping failed: ${out.error ?? 'no response'}`
            await loadHooks()
          })
          .catch((err: unknown) => {
            errorNote = err instanceof Error ? err.message : 'Test failed'
            rerender()
          })
      })
    })

    root.querySelectorAll('[data-wh-rotate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-wh-rotate')
        if (!id) return
        void bridge
          .fetchLocal(`/api/webhooks/${encodeURIComponent(id)}/rotate`, { method: 'POST', body: '{}' })
          .then(async (res) => {
            const out = JSON.parse(res.body) as { secret?: string; error?: string }
            if (!res.ok || !out.secret) throw new Error(out.error || `HTTP ${res.status}`)
            revealedSecret = { id, secret: out.secret }
            statusNote = 'Signing secret rotated'
            errorNote = ''
            rerender()
          })
          .catch((err: unknown) => {
            errorNote = err instanceof Error ? err.message : 'Rotate failed'
            rerender()
          })
      })
    })

    root.querySelectorAll('[data-wh-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-wh-toggle')
        const hook = hooksCache.find((h) => h.id === id)
        if (!hook) return
        void bridge
          .fetchLocal(`/api/webhooks/${encodeURIComponent(hook.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: !hook.enabled }),
          })
          .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            await loadHooks()
          })
          .catch((err: unknown) => {
            errorNote = err instanceof Error ? err.message : 'Toggle failed'
            rerender()
          })
      })
    })

    root.querySelectorAll('[data-wh-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-wh-del')
        if (!id) return
        void bridge
          .fetchLocal(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' })
          .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            if (revealedSecret?.id === id) revealedSecret = null
            statusNote = 'Webhook removed'
            await loadHooks()
          })
          .catch((err: unknown) => {
            errorNote = err instanceof Error ? err.message : 'Delete failed'
            rerender()
          })
      })
    })
  },
}

export default plugin
