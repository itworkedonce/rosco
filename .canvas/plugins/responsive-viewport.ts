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

const ICO_MOBILE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2" width="10" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>'
const ICO_TABLET =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>'
const ICO_DESKTOP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>'
const ICO_SWAP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 16 4-4-4-4"/><path d="M3 12h8"/><path d="m17 8-4 4 4 4"/><path d="M21 12h-8"/></svg>'

const PRESETS = [
  { label: '375', width: 375, height: 812, icon: ICO_MOBILE },
  { label: '768', width: 768, height: 1024, icon: ICO_TABLET },
  { label: '1280', width: 1280, height: 800, icon: ICO_DESKTOP },
]

function targetFrame(ctx: ViewportContext): ViewportArtifact | undefined {
  const id = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
  return ctx.artifacts.find((a) => a.id === id) ?? ctx.artifacts[0]
}

const plugin = {
  id: 'responsive-viewport',
  name: 'Viewport',
  version: '1.2.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'top-bar' as const,
  iconSvg: ICO_DESKTOP,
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
        html: `<div class="rosco-section"><span class="rosco-muted">No artboard selected.</span></div>`,
      }
    }
    const w = Math.round(f.width)
    const h = Math.round(f.height)

    const presetBtns = PRESETS.map((p) => {
      const active = Math.abs(w - p.width) <= 2
      return (
        `<button type="button" class="rosco-seg-btn" style="display:inline-flex;align-items:center;justify-content:center;gap:4px" data-active="${active ? 'true' : 'false'}" data-vp-w="${p.width}" data-vp-h="${p.height}">` +
        `<span class="rosco-ico">${p.icon}</span><span>${p.label}</span></button>`
      )
    }).join('')

    return {
      title: 'Viewport',
      html:
        `<div class="rosco-stack">` +
        `<div class="rosco-section">` +
        `<div class="rosco-section-hd"><span class="rosco-section-title">Active Artboard</span><span class="rosco-badge rosco-badge-brand">${f.name || f.id}</span></div>` +
        `<div class="rosco-seg">${presetBtns}</div>` +
        `<div class="rosco-row">` +
        `<div class="rosco-field" style="flex:1"><span class="rosco-field-prefix" data-scrub="rv-w" data-scrub-step="4">W</span><input id="rv-w" type="number" class="rosco-field-input" value="${w}" min="160" max="4096" /></div>` +
        `<button type="button" class="rosco-btn rosco-btn-sm" id="rv-flip" title="Swap width & height"><span class="rosco-ico">${ICO_SWAP}</span></button>` +
        `<div class="rosco-field" style="flex:1"><span class="rosco-field-prefix" data-scrub="rv-h" data-scrub-step="4">H</span><input id="rv-h" type="number" class="rosco-field-input" value="${h}" min="160" max="6000" /></div>` +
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
