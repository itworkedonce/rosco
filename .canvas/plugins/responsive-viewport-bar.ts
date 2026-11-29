interface PluginContext {
  selection: {
    frameId: string | null
  }
  artifacts: Array<{ id: string; width?: number; height?: number }>
}

const PRESETS = [
  { label: 'Mobile 375×812', width: 375, height: 812 },
  { label: 'Tablet 768×1024', width: 768, height: 1024 },
  { label: 'Desktop 1280×800', width: 1280, height: 800 },
  { label: 'Wide 1440×900', width: 1440, height: 900 },
]

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const plugin = {
  id: 'responsive-viewport-bar',
  name: 'Responsive Viewport Bar',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  description: 'Resize the active artboard across responsive breakpoint presets.',
  commands: PRESETS.map((preset) => ({
    id: 'vp-' + String(preset.width),
    label: preset.label,
    run: (ctx: PluginContext) => [
      {
        type: 'set-viewport' as const,
        width: preset.width,
        height: preset.height,
        ...(ctx.selection.frameId ? { frameId: ctx.selection.frameId } : {}),
      },
    ],
  })),
  panel(ctx: PluginContext) {
    const targetId = ctx.selection.frameId ?? ctx.artifacts[0]?.id ?? null
    const buttons = PRESETS.map((preset) => {
      const payload = JSON.stringify({
        type: 'set-viewport',
        width: preset.width,
        height: preset.height,
        ...(targetId ? { frameId: targetId } : {}),
      })
      return (
        '<button data-patch="' +
        escapeHtml(payload) +
        '" style="padding:5px 9px;border-radius:6px;border:1px solid rgba(128,128,128,.3);background:transparent;cursor:pointer;font-size:11px">' +
        escapeHtml(preset.label) +
        '</button>'
      )
    }).join('')

    return {
      title: 'Responsive Viewport Bar',
      html:
        '<div style="font-family:system-ui,sans-serif;font-size:12px">' +
        '<div style="margin-bottom:8px;opacity:.8">Target frame: <code>' +
        escapeHtml(targetId ?? 'none selected') +
        '</code></div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px">' +
        buttons +
        '</div>' +
        '</div>',
    }
  },
}

export default plugin
