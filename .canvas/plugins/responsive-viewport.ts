interface ViewportArtifact {
  id: string
  name: string
  width: number
  height: number
}

interface ViewportContext {
  artifacts: ViewportArtifact[]
  selectedNode: { frameId: string } | null
  selection: { frameId: string | null }
}

const PRESETS = [
  { id: 'mobile', label: 'Mobile', width: 390, height: 844 },
  { id: 'tablet', label: 'Tablet', width: 768, height: 1024 },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { id: 'wide', label: 'Wide', width: 1920, height: 1080 },
] as const

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'responsive-viewport',
  name: 'Responsive Viewport',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  description: 'Resize active artboards across Mobile, Tablet, Desktop, and custom viewport presets.',
  commands: PRESETS.map((preset) => ({
    id: `viewport-${preset.id}`,
    label: `Set viewport: ${preset.label} (${preset.width}x${preset.height})`,
    run: (ctx: ViewportContext) => {
      const targetId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
      if (!targetId) return []
      return [{ type: 'set-viewport' as const, frameId: targetId, width: preset.width, height: preset.height }]
    },
  })),
  panel(ctx: ViewportContext) {
    const targetId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
    const target = ctx.artifacts.find((a) => a.id === targetId)

    const buttons = PRESETS.map((preset) => {
      const active = target && target.width === preset.width && target.height === preset.height
      const patch = target
        ? { type: 'set-viewport', frameId: target.id, width: preset.width, height: preset.height }
        : { type: 'notify', message: 'Select an artboard first.' }
      return (
        '<button type="button" data-patch=\'' +
        esc(JSON.stringify(patch)) +
        '\' style="display:flex;justify-content:space-between;align-items:center;width:100%;padding:6px 8px;margin-bottom:5px;border-radius:6px;border:1px solid ' +
        (active ? '#2563eb' : 'rgba(113,113,122,.28)') +
        ';background:' +
        (active ? 'rgba(37,99,235,.08)' : 'transparent') +
        ';cursor:pointer;font-size:11px">' +
        '<span>' +
        preset.label +
        '</span>' +
        '<code style="font-size:10px;opacity:.75">' +
        String(preset.width) +
        ' × ' +
        String(preset.height) +
        '</code>' +
        '</button>'
      )
    }).join('')

    return {
      title: 'Responsive Viewport',
      html:
        '<div>' +
        '<div style="margin-bottom:8px;font-size:11px;opacity:.8">Target: <strong>' +
        esc(target ? `${target.name} (${target.width}×${target.height})` : 'No artboard') +
        '</strong></div>' +
        buttons +
        (target
          ? '<div style="margin-top:8px;display:grid;grid-template-columns:1fr 1fr auto;gap:6px;align-items:center">' +
            '<input id="rv-w" type="number" value="' +
            String(target.width) +
            '" style="padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px;font-size:11px" />' +
            '<input id="rv-h" type="number" value="' +
            String(target.height) +
            '" style="padding:4px 6px;border:1px solid rgba(113,113,122,.3);border-radius:5px;font-size:11px" />' +
            '<button id="rv-apply" type="button" data-frame="' +
            esc(target.id) +
            '" style="padding:5px 9px;border:none;border-radius:6px;background:#18181b;color:#fff;cursor:pointer;font-size:11px">Apply</button>' +
            '</div>'
          : '') +
        '</div>',
    }
  },
  hydrate(
    root: HTMLElement,
    _ctx: ViewportContext,
    bridge: { notify: (msg: string) => void } & { sendPatch?: (p: Record<string, unknown>) => void },
  ) {
    const applyBtn = root.querySelector('#rv-apply') as HTMLButtonElement | null
    applyBtn?.addEventListener('click', () => {
      const frameId = applyBtn.getAttribute('data-frame') ?? ''
      const width = Number((root.querySelector('#rv-w') as HTMLInputElement | null)?.value ?? 0)
      const height = Number((root.querySelector('#rv-h') as HTMLInputElement | null)?.value ?? 0)
      if (!frameId || width < 120 || height < 120) {
        bridge.notify('Enter valid width and height (>= 120px).')
        return
      }
      parent.postMessage(
        {
          source: 'sc-plugin-host',
          pluginId: 'responsive-viewport',
          type: 'patch',
          patch: { type: 'set-viewport', frameId, width, height },
        },
        '*',
      )
    })
  },
}

export default plugin
