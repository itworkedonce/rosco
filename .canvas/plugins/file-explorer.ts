interface FileEntry {
  path: string
  category: 'artboard' | 'token' | 'asset' | 'plugin' | 'doc'
  size: number
  lastModified: number
  gitStatus?: 'M' | 'U' | 'A' | 'D'
}

interface ArtifactSummary {
  id: string
  name: string
  width: number
  height: number
}

interface ExplorerContext {
  artifacts: ArtifactSummary[]
  selectedNode: { frameId: string; selector?: string; nodeId?: string; tag?: string } | null
  selection: { frameId: string | null }
  workspaceFiles: FileEntry[]
  activePlugins: string[]
  lastTelemetry: { lastEditedPath?: string; lastEditedAt?: number } | null
}

interface ExplorerBridge {
  uploadAsset: (filename: string, mimeType: string, base64: string) => Promise<{ path: string; size: number }>
  applyBatchPatch: (artifactId: string, operations: Array<Record<string, unknown>>, intent: string) => Promise<unknown>
  fetchLocal: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => Promise<{ ok: boolean; status: number; body: string }>
  focusArtifact: (artifactId: string) => Promise<void>
  selectNode: (frameId: string, nodeId?: string | null) => Promise<void>
  sendPatch: (patch: Record<string, unknown>) => Promise<void>
  notify: (message: string) => void
}

const pulseUntil = new Map<string, number>()
let showNewForm = false
let draftFrameName = ''
const draftFrameW = 1280
const draftFrameH = 800
let canvasBgColor = '#f4f4f5'
let canvasPageId = 'page-1'
let bgLoadedOnce = false

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function baseName(path: string): string {
  const parts = path.split('/')
  return parts[parts.length - 1] ?? path
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return btoa(binary)
}

const plugin = {
  id: 'file-explorer',
  name: 'Files & Pages',
  version: '1.1.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'left' as const,
  description: 'Artboard pages, canvas background, categorized workspace files, write pulse, and asset upload.',
  panel(ctx: ExplorerContext) {
    const showGit = ctx.activePlugins.includes('git-sync')
    const now = Date.now()
    if (ctx.lastTelemetry?.lastEditedPath && ctx.lastTelemetry.lastEditedAt) {
      if (now - ctx.lastTelemetry.lastEditedAt < 900) {
        pulseUntil.set(ctx.lastTelemetry.lastEditedPath, ctx.lastTelemetry.lastEditedAt + 800)
      }
    }

    const activeFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id ?? null

    const artboardRows = ctx.artifacts
      .map((a) => {
        const isSelected = a.id === activeFrameId
        return (
          `<div class="doop-tree-row" data-selected="${isSelected ? 'true' : 'false'}" data-frame-row="${esc(a.id)}">` +
          `<span class="doop-badge" style="padding:1px 4px">#</span>` +
          `<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:${isSelected ? '600' : '500'}">${esc(a.name || a.id)}</span>` +
          `<span class="doop-muted" style="font-family:var(--doop-mono);font-size:10px">${Math.round(a.width)}×${Math.round(a.height)}</span>` +
          `<span class="doop-tree-actions">` +
          `<button type="button" class="doop-btn-icon" title="Delete artboard" data-delete-frame="${esc(a.id)}">×</button>` +
          `</span>` +
          `</div>`
        )
      })
      .join('')

    const newFormHtml = showNewForm
      ? `<div class="doop-section" style="margin-top:6px;gap:6px">` +
        `<input id="fe-new-name" class="doop-input" placeholder="artboard-name" value="${esc(draftFrameName)}" />` +
        `<div class="doop-grid-2">` +
        `<div class="doop-field"><span class="doop-field-prefix">W</span><input id="fe-new-w" type="number" class="doop-field-input" value="${draftFrameW}" /></div>` +
        `<div class="doop-field"><span class="doop-field-prefix">H</span><input id="fe-new-h" type="number" class="doop-field-input" value="${draftFrameH}" /></div>` +
        `</div>` +
        `<div class="doop-row">` +
        `<button type="button" class="doop-btn doop-btn-primary doop-btn-sm" id="fe-create-frame-btn" style="flex:1">Create</button>` +
        `<button type="button" class="doop-btn doop-btn-sm" id="fe-cancel-frame-btn">Cancel</button>` +
        `</div>` +
        `</div>`
      : ''

    const groups: Array<{ title: string; key: FileEntry['category'] }> = [
      { title: 'Artboards', key: 'artboard' },
      { title: 'Tokens & Design', key: 'token' },
      { title: 'Assets', key: 'asset' },
      { title: 'Plugins', key: 'plugin' },
      { title: 'Docs', key: 'doc' },
    ]

    const sectionsHtml = groups
      .map((group) => {
        const items = ctx.workspaceFiles.filter((f) => f.category === group.key)
        if (items.length === 0) return ''
        const rows = items
          .map((file) => {
            const pulsed = (pulseUntil.get(file.path) ?? 0) > now
            const gitBadge =
              showGit && file.gitStatus
                ? `<span class="doop-badge ${file.gitStatus === 'M' ? 'doop-badge-warn' : 'doop-badge-success'}">${esc(file.gitStatus)}</span>`
                : ''
            const artifactId = group.key === 'artboard' ? baseName(file.path).replace(/\.(html|data\.yaml)$/, '') : null
            const insertBtn =
              group.key === 'asset'
                ? `<button type="button" class="doop-btn doop-btn-sm" data-insert-asset="${esc(baseName(file.path))}">Insert</button>`
                : ''
            return (
              `<div class="doop-tree-row" data-selected="false" style="padding:3px 6px;${pulsed ? 'background:color-mix(in srgb,var(--doop-brand) 12%,transparent)' : ''}">` +
              (artifactId
                ? `<button type="button" class="doop-btn-ghost" style="flex:1;min-width:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 2px;font-size:11px" data-focus-artifact="${esc(artifactId)}">${esc(baseName(file.path))}</button>`
                : `<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--doop-mono);font-size:11px">${esc(baseName(file.path))}</span>`) +
              `<span class="doop-row" style="gap:4px;flex-shrink:0">${gitBadge}${insertBtn}<span class="doop-muted" style="font-size:10px">${Math.max(1, Math.round(file.size / 1024))}k</span></span>` +
              `</div>`
            )
          })
          .join('')
        return (
          `<div class="doop-section">` +
          `<div class="doop-section-hd"><span class="doop-section-title">${esc(group.title)}</span><span class="doop-badge">${items.length}</span></div>` +
          `<div style="display:flex;flex-direction:column;gap:2px">${rows}</div>` +
          `</div>`
        )
      })
      .join('')

    return {
      title: 'Files & Pages',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd">` +
        `<span class="doop-section-title">Artboards (${ctx.artifacts.length})</span>` +
        `<button type="button" class="doop-btn doop-btn-sm" id="fe-toggle-new">+ New</button>` +
        `</div>` +
        `<div style="display:flex;flex-direction:column;gap:2px">${artboardRows || '<span class="doop-muted">No artboards yet.</span>'}</div>` +
        newFormHtml +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Canvas Background</span></div>` +
        `<div class="doop-row">` +
        `<input id="fe-bg-color" type="color" class="doop-swatch" value="${esc(canvasBgColor)}" style="width:28px;height:24px" />` +
        `<input id="fe-bg-hex" class="doop-input" value="${esc(canvasBgColor)}" style="flex:1" />` +
        `<button type="button" class="doop-btn doop-btn-sm" id="fe-bg-reset" title="Reset canvas background">Reset</button>` +
        `</div>` +
        `</div>` +
        `<div id="fe-dropzone" class="doop-section" style="border-style:dashed;align-items:center;text-align:center;padding:10px;cursor:pointer">` +
        `<span style="font-size:11px;font-weight:500">Drop image asset or browse</span>` +
        `<input id="fe-file-input" type="file" accept="image/*" style="display:none" />` +
        `<button type="button" id="fe-browse-btn" class="doop-btn doop-btn-sm">Upload Image Asset</button>` +
        `</div>` +
        sectionsHtml +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: ExplorerContext, bridge: ExplorerBridge) {
    if (!bgLoadedOnce) {
      bgLoadedOnce = true
      void bridge
        .fetchLocal('/api/canvases/default')
        .then((res) => {
          if (!res.ok) return
          const parsed = JSON.parse(res.body) as {
            activePageId?: string
            pages?: Array<{ id: string; background?: string | null }>
          }
          const page = parsed.pages?.find((p) => p.id === parsed.activePageId) ?? parsed.pages?.[0]
          if (page) {
            canvasPageId = page.id
            if (page.background && /^#[0-9a-f]{6}$/i.test(page.background)) {
              canvasBgColor = page.background
              const cEl = root.querySelector('#fe-bg-color') as HTMLInputElement | null
              const hEl = root.querySelector('#fe-bg-hex') as HTMLInputElement | null
              if (cEl) cEl.value = canvasBgColor
              if (hEl) hEl.value = canvasBgColor
            }
          }
        })
        .catch(() => {})
    }

    const rerender = () => {
      const next = plugin.panel(ctx)
      root.innerHTML = next.html
      plugin.hydrate(root, ctx, bridge)
    }

    root.querySelector('#fe-toggle-new')?.addEventListener('click', () => {
      showNewForm = !showNewForm
      rerender()
    })

    root.querySelector('#fe-cancel-frame-btn')?.addEventListener('click', () => {
      showNewForm = false
      rerender()
    })

    root.querySelector('#fe-create-frame-btn')?.addEventListener('click', () => {
      const nameInput = root.querySelector('#fe-new-name') as HTMLInputElement | null
      const wInput = root.querySelector('#fe-new-w') as HTMLInputElement | null
      const hInput = root.querySelector('#fe-new-h') as HTMLInputElement | null
      const name = (nameInput?.value ?? '').trim() || `artboard-${ctx.artifacts.length + 1}`
      const width = Number(wInput?.value ?? 1280) || 1280
      const height = Number(hInput?.value ?? 800) || 800
      draftFrameName = ''
      showNewForm = false
      void bridge.sendPatch({ type: 'create-frame', name, width, height })
    })

    root.querySelectorAll('[data-frame-row]').forEach((el) => {
      el.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('[data-delete-frame]')) return
        const id = el.getAttribute('data-frame-row')
        if (id) void bridge.focusArtifact(id)
      })
    })

    root.querySelectorAll('[data-delete-frame]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        const frameId = btn.getAttribute('data-delete-frame')
        if (frameId) void bridge.sendPatch({ type: 'delete-frame', frameId })
      })
    })

    const applyBg = (color: string | null) => {
      if (color) canvasBgColor = color
      void bridge
        .fetchLocal(`/api/canvases/default/pages/${encodeURIComponent(canvasPageId)}/background`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ color }),
        })
        .then((res) => {
          if (res.ok) bridge.notify(color ? `Canvas background ${color}` : 'Reset canvas background')
        })
    }

    const bgColorInput = root.querySelector('#fe-bg-color') as HTMLInputElement | null
    const bgHexInput = root.querySelector('#fe-bg-hex') as HTMLInputElement | null
    bgColorInput?.addEventListener('change', () => {
      const val = bgColorInput.value
      if (bgHexInput) bgHexInput.value = val
      applyBg(val)
    })
    bgHexInput?.addEventListener('change', () => {
      const val = bgHexInput.value.trim()
      if (/^#[0-9a-f]{6}$/i.test(val) && bgColorInput) bgColorInput.value = val
      if (val) applyBg(val)
    })
    root.querySelector('#fe-bg-reset')?.addEventListener('click', () => {
      canvasBgColor = '#f4f4f5'
      if (bgColorInput) bgColorInput.value = canvasBgColor
      if (bgHexInput) bgHexInput.value = canvasBgColor
      applyBg(null)
    })

    const uploadFile = async (file: File) => {
      const buffer = await file.arrayBuffer()
      const base64 = toBase64(buffer)
      const uploaded = await bridge.uploadAsset(file.name, file.type || 'image/png', base64)
      bridge.notify(`Uploaded ${uploaded.path}`)
    }

    const fileInput = root.querySelector('#fe-file-input') as HTMLInputElement | null
    const browseBtn = root.querySelector('#fe-browse-btn')
    const dropzone = root.querySelector('#fe-dropzone')
    browseBtn?.addEventListener('click', () => fileInput?.click())
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0]
      if (file) void uploadFile(file)
    })
    dropzone?.addEventListener('dragover', (e) => {
      e.preventDefault()
    })
    dropzone?.addEventListener('drop', (e) => {
      e.preventDefault()
      const file = (e as DragEvent).dataTransfer?.files?.[0]
      if (file) void uploadFile(file)
    })

    root.querySelectorAll('[data-focus-artifact]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const artifactId = btn.getAttribute('data-focus-artifact')
        if (artifactId) void bridge.focusArtifact(artifactId)
      })
    })

    root.querySelectorAll('[data-insert-asset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const filename = btn.getAttribute('data-insert-asset')
        if (!filename) return
        const targetFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
        if (!targetFrameId) {
          bridge.notify('Select an artboard first to insert asset')
          return
        }
        const assetSrc = `/assets/${filename}`
        const nodeId = ctx.selectedNode?.nodeId
        if (nodeId && ctx.selectedNode?.tag?.toLowerCase() === 'img') {
          void bridge
            .applyBatchPatch(
              targetFrameId,
              [{ id: nodeId, attrs: { src: assetSrc, alt: filename } }],
              `Set src=${assetSrc}`,
            )
            .then(() => bridge.notify(`Inserted ${assetSrc} on ${targetFrameId}`))
          return
        }
        void bridge
          .applyBatchPatch(
            targetFrameId,
            [
              {
                id: nodeId ?? 'body',
                html: `<img src="${assetSrc}" alt="${filename}" style="max-width:100%;height:auto;display:block" />`,
              },
            ],
            `Insert asset ${assetSrc}`,
          )
          .then(() => bridge.notify(`Updated ${targetFrameId} with ${assetSrc}`))
          .catch(() => bridge.notify(`Asset URL ready: ${assetSrc}`))
      })
    })

    const activePulse = Array.from(pulseUntil.values()).some((until) => until > Date.now())
    if (activePulse) {
      window.setTimeout(() => {
        rerender()
      }, 820)
    }
  },
}

export default plugin
