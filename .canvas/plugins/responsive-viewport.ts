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

interface ViewportBridge {
  sendPatch: (patch: Record<string, unknown>) => Promise<void>
  notify: (message: string) => void
}

const PRESETS = [
  { label: 'Mobile · 375', width: 375, height: 812 },
  { label: 'Tablet · 768', width: 768, height: 1024 },
  { label: 'Desktop · 1280', width: 1280, height: 800 },
]

function targetFrame(ctx: ViewportContext): ViewportArtifact | undefined {
  const id = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
  return ctx.artifacts.find((a) => a.id === id) ?? ctx.artifacts[0]
}

const plugin = {
  id: 'responsive-viewport',
  name: 'Viewport',
  version: '1.1.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'top-bar' as const,
  description: 'Resize artboards across Mobile (375), Tablet (768), Desktop (1280), orientation flip, and custom W×H.',
  commands: [
    {
      id: 'viewport-mobile',
      label: 'Resize active artboard to Mobile (375×812)',
      run: (ctx: ViewportContext) => {
        const f = targetFrame(ctx)
        return f ? [{ type: 'set-viewport' as const, frameId: f.id, width: 375, height: 812 }] : []
      },
    },
    {
      id: 'viewport-tablet',
      label: 'Resize active artboard to Tablet (768×1024)',
      run: (ctx: ViewportContext) => {
        const f = targetFrame(ctx)
        return f ? [{ type: 'set-viewport' as const, frameId: f.id, width: 768, height: 1024 }] : []
      },
    },
    {
      id: 'viewport-desktop',
      label: 'Resize active artboard to Desktop (1280×800)',
      run: (ctx: ViewportContext) => {
        const f = targetFrame(ctx)
        return f ? [{ type: 'set-viewport' as const, frameId: f.id, width: 1280, height: 800 }] : []
      },
    },
  ],
  panel(ctx: ViewportContext) {
    const f = targetFrame(ctx)
    if (!f) {
      return {
        title: 'Viewport',
        html: `<div class="doop-section"><span class="doop-muted">No artboard selected.</span></div>`,
      }
    }
    const w = Math.round(f.width)
    const h = Math.round(f.height)

    const presetBtns = PRESETS.map((p) => {
      const active = Math.abs(w - p.width) <= 2
      return `<button type="button" class="doop-seg-btn" data-active="${active ? 'true' : 'false'}" data-vp-w="${p.width}" data-vp-h="${p.height}">${p.label}</button>`
    }).join('')

    return {
      title: 'Viewport',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Active Artboard</span><span class="doop-badge doop-badge-brand">${f.name || f.id}</span></div>` +
        `<div class="doop-seg">${presetBtns}</div>` +
        `<div class="doop-row">` +
        `<div class="doop-field" style="flex:1"><span class="doop-field-prefix" data-scrub="rv-w" data-scrub-step="4">W</span><input id="rv-w" type="number" class="doop-field-input" value="${w}" min="160" max="4096" /></div>` +
        `<button type="button" class="doop-btn doop-btn-sm" id="rv-flip" title="Swap width & height">W ↔ H</button>` +
        `<div class="doop-field" style="flex:1"><span class="doop-field-prefix" data-scrub="rv-h" data-scrub-step="4">H</span><input id="rv-h" type="number" class="doop-field-input" value="${h}" min="160" max="6000" /></div>` +
        `</div>` +
        `</div>` +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: ViewportContext, bridge: ViewportBridge) {
    const f = targetFrame(ctx)
    if (!f) return

    const sendSize = (width: number, height: number) => {
      const cleanW = Math.max(160, Math.min(4096, Math.round(width)))
      const cleanH = Math.max(160, Math.min(6000, Math.round(height)))
      void bridge.sendPatch({ type: 'set-viewport', frameId: f.id, width: cleanW, height: cleanH })
    }

    root.querySelectorAll('[data-vp-w]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = Number(btn.getAttribute('data-vp-w'))
        const h = Number(btn.getAttribute('data-vp-h'))
        if (Number.isFinite(w) && Number.isFinite(h)) sendSize(w, h)
      })
    })

    root.querySelector('#rv-flip')?.addEventListener('click', () => {
      sendSize(f.height, f.width)
    })

    const wInput = root.querySelector('#rv-w') as HTMLInputElement | null
    const hInput = root.querySelector('#rv-h') as HTMLInputElement | null
    const commitInputs = () => {
      const nextW = Number(wInput?.value ?? f.width)
      const nextH = Number(hInput?.value ?? f.height)
      if (Number.isFinite(nextW) && Number.isFinite(nextH)) sendSize(nextW, nextH)
    }
    wInput?.addEventListener('change', commitInputs)
    hInput?.addEventListener('change', commitInputs)
  },
}

export default plugin
