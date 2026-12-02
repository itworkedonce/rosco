interface InspectorArtifact {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
}

interface InspectorContext {
  artifacts: InspectorArtifact[]
  selectedNode: { frameId: string; selector?: string; nodeId?: string; tag?: string } | null
  selection: { frameId: string | null; frameIds: string[]; nodeIds: string[] }
}

interface InspectorBridge {
  applyBatchPatch: (artifactId: string, operations: Array<Record<string, unknown>>, intent: string) => Promise<unknown>
  setArtboardPosition: (frameId: string, x: number, y: number) => Promise<unknown>
  focusArtifact: (artifactId: string) => Promise<void>
  notify: (message: string) => void
}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'node-inspector',
  name: 'Node Inspector',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  description: 'Inspect and patch artboard coordinates, DOM nodes, typography, spacing, and text.',
  commands: [
    {
      id: 'snap-selected-grid',
      label: 'Snap selected artboard to 8px grid',
      run: (ctx: InspectorContext) => {
        const targetId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
        const artboard = ctx.artifacts.find((a) => a.id === targetId)
        if (!artboard) return []
        return [
          {
            type: 'set-artboard-position' as const,
            frameId: artboard.id,
            x: Math.round(artboard.x / 8) * 8,
            y: Math.round(artboard.y / 8) * 8,
          },
        ]
      },
    },
  ],
  panel(ctx: InspectorContext) {
    const activeFrameId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id ?? null
    const artboard = activeFrameId ? ctx.artifacts.find((a) => a.id === activeFrameId) : undefined
    const nodeTarget = ctx.selectedNode?.nodeId ?? ctx.selectedNode?.selector ?? null

    const artboardList = ctx.artifacts
      .map((a) => {
        const selected = a.id === activeFrameId
        return (
          '<button type="button" data-patch=\'' +
          esc(JSON.stringify({ type: 'focus-artifact', artifactId: a.id })) +
          '\' style="display:flex;justify-content:space-between;align-items:center;width:100%;padding:5px 7px;margin-bottom:4px;border-radius:6px;border:1px solid ' +
          (selected ? '#2563eb' : 'rgba(113,113,122,.25)') +
          ';background:' +
          (selected ? 'rgba(37,99,235,.08)' : 'transparent') +
          ';cursor:pointer;font-size:11px;text-align:left">' +
          '<span>' +
          esc(a.name) +
          '</span>' +
          '<code style="font-size:10px;opacity:.7">(' +
          String(a.x) +
          ', ' +
          String(a.y) +
          ')</code>' +
          '</button>'
        )
      })
      .join('')

    const spatialEditor = artboard
      ? '<div style="padding:8px;border:1px solid rgba(113,113,122,.25);border-radius:8px;margin-bottom:8px">' +
        '<div style="font-weight:600;margin-bottom:6px">Artboard Layout · ' +
        esc(artboard.name) +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr auto;gap:6px;align-items:center">' +
        '<label style="font-size:10px">X <input id="ni-x" type="number" value="' +
        String(artboard.x) +
        '" style="width:100%;padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px" /></label>' +
        '<label style="font-size:10px">Y <input id="ni-y" type="number" value="' +
        String(artboard.y) +
        '" style="width:100%;padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px" /></label>' +
        '<button id="ni-move" type="button" data-frame="' +
        esc(artboard.id) +
        '" style="align-self:end;padding:5px 9px;border:none;border-radius:6px;background:#18181b;color:#fff;cursor:pointer;font-size:11px">Apply</button>' +
        '</div>' +
        '<div style="margin-top:5px;font-size:10px;opacity:.65">Size: ' +
        String(artboard.width) +
        ' × ' +
        String(artboard.height) +
        ' px</div>' +
        '</div>'
      : '<p style="opacity:.65">No artboards loaded.</p>'

    const nodeEditor =
      artboard && nodeTarget
        ? '<div style="padding:8px;border:1px solid rgba(113,113,122,.25);border-radius:8px;margin-bottom:8px">' +
          '<div style="font-weight:600;margin-bottom:6px">Selected Node · <code>' +
          esc(nodeTarget) +
          '</code></div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px">' +
          '<input id="ni-color" type="text" placeholder="color (e.g. var(--ink))" style="padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px;font-size:11px" />' +
          '<input id="ni-bg" type="text" placeholder="background" style="padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px;font-size:11px" />' +
          '<input id="ni-pad" type="text" placeholder="padding (e.g. 16px)" style="padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px;font-size:11px" />' +
          '<input id="ni-radius" type="text" placeholder="border-radius" style="padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px;font-size:11px" />' +
          '</div>' +
          '<input id="ni-text" type="text" placeholder="Replace leaf text (optional)" style="width:100%;padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px;font-size:11px;margin-bottom:6px" />' +
          '<button id="ni-patch" type="button" data-frame="' +
          esc(artboard.id) +
          '" data-node="' +
          esc(nodeTarget) +
          '" style="width:100%;padding:6px 8px;border:none;border-radius:6px;background:#18181b;color:#fff;cursor:pointer;font-size:11px">Apply Node Patch</button>' +
          '</div>'
        : '<div style="padding:8px;border:1px dashed rgba(113,113,122,.3);border-radius:8px;margin-bottom:8px;opacity:.75">Click any element inside an artboard to inspect and patch styles or leaf text.</div>'

    return {
      title: 'Node Inspector',
      html:
        '<div>' +
        spatialEditor +
        nodeEditor +
        '<div style="font-size:10px;font-weight:600;opacity:.65;margin-bottom:4px">ARTBOARDS (' +
        String(ctx.artifacts.length) +
        ')</div>' +
        artboardList +
        '</div>',
    }
  },
  hydrate(root: HTMLElement, _ctx: InspectorContext, bridge: InspectorBridge) {
    const moveBtn = root.querySelector('#ni-move') as HTMLButtonElement | null
    moveBtn?.addEventListener('click', () => {
      const frameId = moveBtn.getAttribute('data-frame') ?? ''
      const x = Number((root.querySelector('#ni-x') as HTMLInputElement | null)?.value ?? 0)
      const y = Number((root.querySelector('#ni-y') as HTMLInputElement | null)?.value ?? 0)
      if (!frameId || !Number.isFinite(x) || !Number.isFinite(y)) return
      void bridge.setArtboardPosition(frameId, x, y).then(() => bridge.notify(`Moved ${frameId} to (${x}, ${y})`))
    })

    const patchBtn = root.querySelector('#ni-patch') as HTMLButtonElement | null
    patchBtn?.addEventListener('click', () => {
      const frameId = patchBtn.getAttribute('data-frame') ?? ''
      const nodeId = patchBtn.getAttribute('data-node') ?? ''
      if (!frameId || !nodeId) return
      const styles: Record<string, string> = {}
      const color = (root.querySelector('#ni-color') as HTMLInputElement | null)?.value.trim()
      const bg = (root.querySelector('#ni-bg') as HTMLInputElement | null)?.value.trim()
      const pad = (root.querySelector('#ni-pad') as HTMLInputElement | null)?.value.trim()
      const radius = (root.querySelector('#ni-radius') as HTMLInputElement | null)?.value.trim()
      const text = (root.querySelector('#ni-text') as HTMLInputElement | null)?.value.trim()
      if (color) styles.color = color
      if (bg) styles.background = bg
      if (pad) styles.padding = pad
      if (radius) styles['border-radius'] = radius
      const op: Record<string, unknown> = { id: nodeId }
      if (Object.keys(styles).length > 0) op.styles = styles
      if (text) op.text = text
      if (!op.styles && !op.text) {
        bridge.notify('Enter at least one style value or text replacement.')
        return
      }
      void bridge
        .applyBatchPatch(frameId, [op], `Node Inspector patch on ${nodeId}`)
        .then(() => bridge.notify(`Patched ${nodeId} on ${frameId}`))
    })
  },
}

export default plugin
