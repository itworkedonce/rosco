interface FileEntry {
  path: string
  category: 'artboard' | 'token' | 'asset' | 'plugin' | 'doc'
  size: number
  lastModified: number
  gitStatus?: 'M' | 'U' | 'A' | 'D'
}

interface ExplorerContext {
  artifacts: Array<{ id: string; name: string }>
  selectedNode: { frameId: string; selector?: string; nodeId?: string; tag?: string } | null
  selection: { frameId: string | null }
  workspaceFiles: FileEntry[]
  activePlugins: string[]
  lastTelemetry: { lastEditedPath?: string; lastEditedAt?: number } | null
}

interface ExplorerBridge {
  uploadAsset: (filename: string, mimeType: string, base64: string) => Promise<{ path: string; size: number }>
  applyBatchPatch: (artifactId: string, operations: Array<Record<string, unknown>>, intent: string) => Promise<unknown>
  focusArtifact: (artifactId: string) => Promise<void>
  notify: (message: string) => void
}

const pulseUntil = new Map<string, number>()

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
  name: 'File Explorer',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  description: 'Workspace files, assets with drag-and-drop upload, tokens, and artboard navigation.',
  commands: [
    {
      id: 'focus-first-artboard',
      label: 'Focus primary artboard',
      run: (ctx: ExplorerContext) => {
        const first = ctx.artifacts[0]
        return first ? [{ type: 'focus-artifact' as const, artifactId: first.id }] : []
      },
    },
  ],
  panel(ctx: ExplorerContext) {
    const now = Date.now()
    if (ctx.lastTelemetry?.lastEditedPath && ctx.lastTelemetry.lastEditedAt) {
      if (now - ctx.lastTelemetry.lastEditedAt < 900) {
        pulseUntil.set(ctx.lastTelemetry.lastEditedPath, ctx.lastTelemetry.lastEditedAt + 800)
      }
    }

    const showGit = ctx.activePlugins.includes('git-sync')
    const artboards = ctx.workspaceFiles.filter((f) => f.category === 'artboard')
    const tokens = ctx.workspaceFiles.filter((f) => f.category === 'token')
    const assets = ctx.workspaceFiles.filter((f) => f.category === 'asset')
    const plugins = ctx.workspaceFiles.filter((f) => f.category === 'plugin')

    const renderRow = (entry: FileEntry, extraHtml = '') => {
      const pulsing = (pulseUntil.get(entry.path) ?? 0) > now
      const gitBadge =
        showGit && entry.gitStatus
          ? '<span style="font-size:10px;font-weight:600;padding:1px 4px;border-radius:4px;background:rgba(37,99,235,.12);color:#1d4ed8">' +
            esc(entry.gitStatus) +
            '</span>'
          : ''
      const rowBg = pulsing ? 'rgba(16,185,129,.16)' : 'transparent'
      const rowBorder = pulsing ? '#10b981' : 'rgba(113,113,122,.2)'
      return (
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 7px;margin-bottom:3px;border-radius:6px;border:1px solid ' +
        rowBorder +
        ';background:' +
        rowBg +
        ';transition:background 300ms ease,border-color 300ms ease">' +
        '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px" title="' +
        esc(entry.path) +
        '">' +
        esc(baseName(entry.path)) +
        '</span>' +
        '<span style="display:flex;align-items:center;gap:4px;flex:none">' +
        gitBadge +
        extraHtml +
        '</span>' +
        '</div>'
      )
    }

    const artboardRows = artboards
      .map((entry) => {
        const artifactId = baseName(entry.path).replace(/\.html$/i, '')
        const btn =
          '<button type="button" data-patch=\'' +
          esc(JSON.stringify({ type: 'focus-artifact', artifactId })) +
          '\' style="padding:2px 6px;border:1px solid rgba(113,113,122,.3);border-radius:4px;background:transparent;cursor:pointer;font-size:10px">Focus</button>'
        return renderRow(entry, btn)
      })
      .join('')

    const assetRows = assets
      .map((entry) => {
        const filename = baseName(entry.path)
        const btn =
          '<button type="button" data-insert-asset="' +
          esc(filename) +
          '" style="padding:2px 6px;border:1px solid rgba(113,113,122,.3);border-radius:4px;background:transparent;cursor:pointer;font-size:10px">Insert</button>'
        return renderRow(entry, btn)
      })
      .join('')

    const tokenRows = tokens.map((entry) => renderRow(entry)).join('')
    const pluginRows = plugins.map((entry) => renderRow(entry)).join('')

    return {
      title: 'File Explorer',
      html:
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<div id="fe-dropzone" style="padding:9px;border:1px dashed rgba(113,113,122,.4);border-radius:8px;text-align:center;font-size:11px">' +
        'Drop image/SVG asset here or <label style="text-decoration:underline;cursor:pointer">browse<input id="fe-file-input" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" style="display:none" /></label>' +
        '</div>' +
        '<div><div style="font-size:10px;font-weight:600;opacity:.65;margin-bottom:4px">ARTBOARDS (' +
        String(artboards.length) +
        ')</div>' +
        (artboardRows || '<div style="opacity:.6;font-size:11px">None</div>') +
        '</div>' +
        '<div><div style="font-size:10px;font-weight:600;opacity:.65;margin-bottom:4px">TOKENS (' +
        String(tokens.length) +
        ')</div>' +
        (tokenRows || '<div style="opacity:.6;font-size:11px">None</div>') +
        '</div>' +
        '<div><div style="font-size:10px;font-weight:600;opacity:.65;margin-bottom:4px">ASSETS (' +
        String(assets.length) +
        ')</div>' +
        (assetRows || '<div style="opacity:.6;font-size:11px">No assets yet</div>') +
        '</div>' +
        '<details><summary style="font-size:10px;font-weight:600;opacity:.65;cursor:pointer">PLUGINS (' +
        String(plugins.length) +
        ')</summary><div style="margin-top:4px">' +
        pluginRows +
        '</div></details>' +
        '</div>',
    }
  },
  hydrate(root: HTMLElement, ctx: ExplorerContext, bridge: ExplorerBridge) {
    const dropzone = root.querySelector('#fe-dropzone') as HTMLElement | null
    const fileInput = root.querySelector('#fe-file-input') as HTMLInputElement | null

    const uploadFile = async (file: File) => {
      const buf = await file.arrayBuffer()
      const base64 = toBase64(buf)
      const res = await bridge.uploadAsset(file.name, file.type || 'image/png', base64)
      bridge.notify(`Uploaded ${res.path} (${res.size} bytes)`)
    }

    dropzone?.addEventListener('dragover', (ev) => {
      ev.preventDefault()
      dropzone.style.borderColor = '#10b981'
    })
    dropzone?.addEventListener('dragleave', () => {
      dropzone.style.borderColor = 'rgba(113,113,122,.4)'
    })
    dropzone?.addEventListener('drop', (ev) => {
      ev.preventDefault()
      dropzone.style.borderColor = 'rgba(113,113,122,.4)'
      const file = ev.dataTransfer?.files?.[0]
      if (file) void uploadFile(file)
    })
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0]
      if (file) void uploadFile(file)
    })

    for (const btn of Array.from(root.querySelectorAll('[data-insert-asset]'))) {
      btn.addEventListener('click', () => {
        const filename = btn.getAttribute('data-insert-asset') ?? ''
        if (!filename) return
        const targetFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
        const nodeId = ctx.selectedNode?.nodeId ?? ctx.selectedNode?.selector
        if (!targetFrameId) {
          bridge.notify('No artboard selected to insert asset into.')
          return
        }
        const assetSrc = `./assets/${filename}`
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
    }

    const activePulse = Array.from(pulseUntil.values()).some((until) => until > Date.now())
    if (activePulse) {
      window.setTimeout(() => {
        const rendered = plugin.panel(ctx)
        root.innerHTML = rendered.html
        plugin.hydrate(root, ctx, bridge)
      }, 820)
    }
  },
}

export default plugin
