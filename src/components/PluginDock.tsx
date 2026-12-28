import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Branch as GitBranch,
  Download,
  Plug,
  Renew as RefreshCw,
  Screen as Monitor,
  SettingsAdjust as Settings2,
  Tools as Wrench,
  View as ScanEye,
  WarningAlt as AlertTriangle,
  Webhook,
} from '@carbon/icons-react'
import type {
  PluginContext,
  PluginDomNode,
  PluginPatch,
  PluginSelectedNode,
  PluginToolDef,
  PluginWorkspaceFile,
} from '../../packages/plugin-contract/plugin-contract'
import type { BatchPatchOperation } from '../../packages/local-contracts/src/index'
import type { PluginSummary, PluginZone, TokenUsageEntry } from '../../shared/types'
import { api, errorMessage } from '../lib/api'
import { buildFallbackDomTree, buildFrameDomIndex, type FrameDomIndex } from '../lib/domTreeResolver'
import { computedStyles, inspectElement } from '../lib/frameBridge'
import { ActiveTabContextGate, PluginBridgeRateLimiter } from '../lib/pluginMessageGate'
import { PLUGIN_SHELL_CSS } from '../lib/pluginShellCss'
import { sanitizeInlineSvg, sanitizeStageOverlaySvg } from '../lib/sanitizeSvg'
import { useStore } from '../lib/store'
import { toolForKey } from '../lib/tools'
import { useTheme } from '../lib/theme'
import { cn } from '@/lib/utils'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { MarkdownBlock, Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { Panel, PanelClose, PanelHeader, PanelIconTab, PanelTabs, PanelTabsRoot } from './ui/panel'
import { Toolbar } from './ui/toolbar'
import { Tooltip } from './ui/tooltip'

const ZONE_LIST: readonly PluginZone[] = ['left', 'right', 'top-bar', 'floating']

const DEFAULT_ARTBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; }
  body {
    font-family: system-ui, -apple-system, sans-serif;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--color-surface, #ffffff);
    color: var(--color-text, #111111);
  }
</style>
</head>
<body>
  <section data-rosco-id="root" style="display:flex;flex-direction:column;gap:12px;padding:24px;border:1px solid var(--color-border,#e5e7eb);border-radius:12px">
    <h1 data-rosco-id="title" style="font-size:24px;font-weight:600">New Artboard</h1>
    <p data-rosco-id="copy" style="font-size:14px;color:var(--color-text-muted,#5f5e5b)">Edit styles in Design or ask Rosco.</p>
  </section>
</body>
</html>`

function pluginDisplayLabel(plugin: PluginSummary): string {
  switch (plugin.id) {
    case 'responsive-viewport':
      return 'Viewport'
    case 'a11y-layout-lens':
      return 'Lens'
    case 'import-studio':
      return 'Import'
    case 'webhooks':
      return 'Webhooks'
    case 'git-sync':
      return 'Git'
    case 'studio-buddy':
      return 'Buddy'
    default:
      return plugin.name
  }
}

function PluginIcon({ pluginId }: { pluginId: string }) {
  switch (pluginId) {
    case 'responsive-viewport':
      return <Monitor className="size-3.5" />
    case 'a11y-layout-lens':
      return <ScanEye className="size-3.5" />
    case 'import-studio':
      return <Download className="size-3.5" />
    case 'webhooks':
      return <Webhook className="size-3.5" />
    case 'git-sync':
      return <GitBranch className="size-3.5" />
    case 'studio-buddy':
      return <Bot className="size-3.5" />
    default:
      return <Plug className="size-3.5" />
  }
}

function buildSandboxSrcDoc(pluginId: string, isDark: boolean): string {
  const safeId = JSON.stringify(pluginId)
  return `<!doctype html>
<html class="${isDark ? 'dark' : ''}">
<head>
<meta charset="utf-8" />
<style>${PLUGIN_SHELL_CSS}</style>
</head>
<body>
<div id="plugin-root"><div class="rosco-muted">Loading…</div></div>
<script type="module">
  const pluginId = ${safeId};
  let loadedPlugin = null;
  let latestContext = null;
  let blobUrl = null;
  let callSeq = 0;
  const pendingCalls = new Map();
  const root = document.getElementById('plugin-root');

  function reportSandboxError(err) {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    if (root) {
      root.innerHTML =
        '<pre style="color:var(--accent-ink);white-space:pre-wrap;font-size:11px">' +
        message.replace(/&/g, '&amp;').replace(/</g, '&lt;') +
        '</pre>';
    }
    parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'error', error: message }, '*');
  }

  window.addEventListener('error', (event) => {
    reportSandboxError(event.error || event.message || 'Plugin runtime error');
  });

  window.addEventListener('unhandledrejection', (event) => {
    reportSandboxError(event.reason || 'Unhandled plugin promise rejection');
  });

  function callHost(action, payload) {
    const callId = pluginId + ':' + String(++callSeq);
    return new Promise((resolve, reject) => {
      pendingCalls.set(callId, { resolve, reject });
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'bridge-call', callId, action, payload }, '*');
    });
  }

  const bridge = {
    applyBatchPatch: (artifactId, operations, intent, position) =>
      callHost('applyBatchPatch', { artifactId, operations, intent, position }),
    updateToken: (name, value, theme, intent) =>
      callHost('updateToken', { name, value, theme, intent }),
    createToken: (input) =>
      callHost('createToken', input),
    renameToken: (oldName, newName, intent) =>
      callHost('renameToken', { oldName, newName, intent }),
    deleteToken: (name, intent) =>
      callHost('deleteToken', { name, intent }),
    setArtboardPosition: (frameId, x, y) =>
      callHost('setArtboardPosition', { frameId, x, y }),
    focusArtifact: (artifactId) =>
      callHost('focusArtifact', { artifactId }),
    selectNode: (frameId, nodeId) =>
      callHost('selectNode', { frameId, nodeId: nodeId ?? null }),
    hoverNode: (frameId, nodeId) =>
      callHost('hoverNode', { frameId: frameId ?? null, nodeId: nodeId ?? null }),
    renderStageOverlay: (svg) =>
      callHost('renderStageOverlay', { svg }),
    uploadAsset: (filename, mimeType, base64) =>
      callHost('uploadAsset', { filename, mimeType, base64 }),
    fetchLocal: (url, init) =>
      callHost('fetchLocal', { url, ...(init || {}) }),
    bundleModule: (entryPath) =>
      callHost('bundleModule', { entryPath }),
    registerTool: (tool) =>
      callHost('registerTool', { tool }),
    unregisterTool: (toolId) =>
      callHost('unregisterTool', { toolId }),
    notify: (message) =>
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'patch', patch: { type: 'notify', message } }, '*'),
    sendPatch: (patch) =>
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'patch', patch }, '*'),
  };

  // Generic [data-scrub] horizontal drag-scrubber for numeric inputs
  document.addEventListener('pointerdown', (ev) => {
    const label = ev.target instanceof Element ? ev.target.closest('[data-scrub]') : null;
    if (!label) return;
    const targetId = label.getAttribute('data-scrub');
    const fieldWrap = label.closest('.rosco-field');
    const input = targetId ? document.getElementById(targetId) : fieldWrap?.querySelector('input');
    if (!(input instanceof HTMLInputElement)) return;
    ev.preventDefault();
    const startX = ev.clientX;
    const rawStart = parseFloat(input.value);
    const startVal = Number.isFinite(rawStart) ? rawStart : 0;
    const step = parseFloat(label.getAttribute('data-scrub-step') || '1') || 1;
    let moved = false;
    const onMove = (me) => {
      const dx = me.clientX - startX;
      if (Math.abs(dx) > 2) moved = true;
      if (!moved) return;
      const mult = me.shiftKey ? 5 : 1;
      const next = Math.round((startVal + dx * step * mult) * 100) / 100;
      input.value = String(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  document.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest('[data-patch]') : null;
    if (!target) return;
    const raw = target.getAttribute('data-patch');
    if (!raw) return;
    try {
      const patch = JSON.parse(raw);
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'patch', patch }, '*');
    } catch (err) {
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'error', error: String(err) }, '*');
    }
  });

  window.addEventListener('message', async (ev) => {
    const msg = ev.data;
    if (!msg || msg.target !== 'sc-plugin-frame' || msg.pluginId !== pluginId) return;
    if (msg.type === 'theme') {
      document.documentElement.classList.toggle('dark', Boolean(msg.dark));
      return;
    }
    if (msg.type === 'bridge-result' && typeof msg.callId === 'string') {
      const entry = pendingCalls.get(msg.callId);
      if (!entry) return;
      pendingCalls.delete(msg.callId);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error || 'Bridge call failed'));
      return;
    }
    try {
      if (msg.ctx) latestContext = msg.ctx;
      if (msg.type === 'load' && typeof msg.code === 'string') {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        blobUrl = URL.createObjectURL(new Blob([msg.code], { type: 'application/javascript' }));
        const mod = await import(blobUrl);
        loadedPlugin = mod.default || mod.plugin || mod;
        if (loadedPlugin && Array.isArray(loadedPlugin.tools)) {
          for (const t of loadedPlugin.tools) {
            await bridge.registerTool(t).catch(() => {});
          }
        }
        if (loadedPlugin && typeof loadedPlugin.setup === 'function') {
          await loadedPlugin.setup(bridge);
        }
      }
      if (msg.type === 'tool-activate' && loadedPlugin && typeof msg.toolId === 'string') {
        if (typeof loadedPlugin.onToolActivate === 'function') {
          await loadedPlugin.onToolActivate(msg.toolId, latestContext, bridge);
        }
        if (latestContext && typeof loadedPlugin.panel === 'function') {
          const rendered = loadedPlugin.panel(latestContext, bridge);
          const html = typeof rendered === 'string' ? rendered : (rendered && rendered.html) || '';
          root.innerHTML = html;
          if (typeof loadedPlugin.hydrate === 'function') {
            loadedPlugin.hydrate(root, latestContext, bridge);
          }
        }
        return;
      }
      if (loadedPlugin && msg.ctx) {
        if (typeof loadedPlugin.panel === 'function') {
          const rendered = loadedPlugin.panel(msg.ctx, bridge);
          const html = typeof rendered === 'string' ? rendered : (rendered && rendered.html) || '';
          root.innerHTML = html;
        }
        if (typeof loadedPlugin.hydrate === 'function') {
          loadedPlugin.hydrate(root, msg.ctx, bridge);
        }
        parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'ready' }, '*');
      }
    } catch (err) {
      const message = err instanceof Error ? err.stack || err.message : String(err);
      root.innerHTML = '<pre style="color:var(--accent-ink);white-space:pre-wrap;font-size:11px">' + message.replace(/</g, '&lt;') + '</pre>';
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'error', error: message }, '*');
    }
  });
</script>
</body>
</html>`
}

function slugifyArtifactName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '')
  return slug || `artboard-${Date.now().toString(36)}`
}

export function PluginDock({
  canvasId,
  docked = false,
  rulerInset = 0,
  onNotice,
}: {
  canvasId: string
  docked?: boolean
  rulerInset?: number
  onNotice?: (text: string) => void
}) {
  const { resolved: resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'

  const customDockOpen = useStore((s) => s.pluginDockOpen)
  const setCustomDockOpen = useStore((s) => s.setPluginDockOpen)
  const openSettings = useStore((s) => s.openSettings)
  const plugins = useStore((s) => s.plugins)
  const setPlugins = useStore((s) => s.setPlugins)
  const setPluginConfig = useStore((s) => s.setPluginConfig)
  const canvas = useStore((s) => s.canvas)
  const selectedId = useStore((s) => s.selectedId)
  const selectedIds = useStore((s) => s.selectedIds)
  const selectedElement = useStore((s) => s.selectedElement)
  const selectedElements = useStore((s) => s.selectedElements)
  const hoveredLayer = useStore((s) => s.hoveredLayer)
  const tokenDiff = useStore((s) => s.tokenDiff)
  const missingTokens = useStore((s) => s.missingTokens)
  const session = useStore((s) => s.session)
  const lastTelemetry = useStore((s) => s.lastTelemetry)
  const setLastTelemetry = useStore((s) => s.setLastTelemetry)
  const stageOverlaySvg = useStore((s) => s.stageOverlaySvg)
  const setStageOverlaySvg = useStore((s) => s.setStageOverlaySvg)
  const workspaceRoot = useStore((s) => s.workspace?.workspaceRoot ?? '')
  const tokenTick = useStore((s) => s.tokenTick)
  const pluginsTick = useStore((s) => s.pluginsTick)
  const setMissingTokenModalOpen = useStore((s) => s.setMissingTokenModalOpen)

  const [activeByZone, setActiveByZone] = useState<Record<PluginZone, string | null>>({
    left: null,
    right: null,
    'top-bar': 'responsive-viewport',
    floating: 'studio-buddy',
  })
  const [topBarOpen, setTopBarOpen] = useState(false)
  const [floatingOpen, setFloatingOpen] = useState(false)
  const [workspaceFiles, setWorkspaceFiles] = useState<PluginWorkspaceFile[]>([])
  const [serverDomTrees, setServerDomTrees] = useState<Record<string, PluginDomNode[]>>({})
  const [tokenUsage, setTokenUsage] = useState<Record<string, TokenUsageEntry>>({})
  const [richSelectedNode, setRichSelectedNode] = useState<PluginSelectedNode | null>(null)
  const [hoveredNodeState, setHoveredNodeState] = useState<{ frameId: string; nodeId: string } | null>(null)
  const [runtimeErrors, setRuntimeErrors] = useState<Record<string, string>>({})
  const [bundleEpoch, setBundleEpoch] = useState(0)
  const [repairContext, setRepairContext] = useState<{
    id: string
    name: string
    error: string
    prompt: string
  } | null>(null)

  const iframeRefs = useRef<Map<string, HTMLIFrameElement>>(new Map())
  const bundleCacheRef = useRef<Map<string, string>>(new Map())
  const gateRef = useRef<ActiveTabContextGate<PluginContext> | null>(null)
  const rateLimiterRef = useRef<PluginBridgeRateLimiter | null>(null)
  const latestCtxRef = useRef<PluginContext | null>(null)
  const overlayOwnerRef = useRef<string | null>(null)
  const [initialDark] = useState(isDark)

  const getGate = useCallback((): ActiveTabContextGate<PluginContext> => {
    if (!gateRef.current) {
      gateRef.current = new ActiveTabContextGate<PluginContext>()
    }
    return gateRef.current
  }, [])

  const getRateLimiter = useCallback((): PluginBridgeRateLimiter => {
    if (!rateLimiterRef.current) {
      rateLimiterRef.current = new PluginBridgeRateLimiter(60, 1000)
    }
    return rateLimiterRef.current
  }, [])

  const sendRenderToFrame = useCallback((pluginId: string, ctx: PluginContext): void => {
    iframeRefs.current
      .get(pluginId)
      ?.contentWindow?.postMessage({ target: 'sc-plugin-frame', pluginId, type: 'render', ctx }, '*')
  }, [])

  const refreshEngineState = useCallback(async (): Promise<void> => {
    try {
      const [treesRes, usageRes, filesRes] = await Promise.all([
        api.getDomTrees().catch(() => null),
        api.getTokenUsage().catch(() => null),
        api.getWorkspaceFiles().catch(() => null),
      ])
      if (treesRes) setServerDomTrees(treesRes.domTree)
      if (usageRes) setTokenUsage(usageRes.usage)
      if (filesRes) setWorkspaceFiles(filesRes.files)
    } catch {
      /* ignore background refresh errors */
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void api
      .listPlugins()
      .then((res) => {
        if (cancelled) return
        setPluginConfig(res.config)
        setPlugins(res.plugins)
      })
      .catch(() => {
        /* ignore plugin list error */
      })
    return () => {
      cancelled = true
    }
  }, [workspaceRoot, pluginsTick, setPluginConfig, setPlugins])

  const enabledPlugins = useMemo(() => plugins.filter((p) => p.enabled), [plugins])

  const pluginsByZone = useMemo(() => {
    const grouped: Record<PluginZone, PluginSummary[]> = {
      left: [],
      right: [],
      'top-bar': [],
      floating: [],
    }
    for (const p of enabledPlugins) {
      const zone: PluginZone = p.zone ?? 'right'
      grouped[zone].push(p)
    }
    return grouped
  }, [enabledPlugins])

  const hasOpenPluginZone =
    (topBarOpen && pluginsByZone['top-bar'].length > 0) ||
    (floatingOpen && pluginsByZone.floating.length > 0) ||
    (customDockOpen && (pluginsByZone.left.length > 0 || pluginsByZone.right.length > 0))

  useEffect(() => {
    if (!hasOpenPluginZone) return
    let cancelled = false
    void Promise.all([
      api.getWorkspaceFiles().catch(() => null),
      api.getDomTrees().catch(() => null),
      api.getTokenUsage().catch(() => null),
    ]).then(([filesRes, treesRes, usageRes]) => {
      if (cancelled) return
      if (filesRes) setWorkspaceFiles(filesRes.files)
      if (treesRes) setServerDomTrees(treesRes.domTree)
      if (usageRes) setTokenUsage(usageRes.usage)
    })
    return () => {
      cancelled = true
    }
  }, [hasOpenPluginZone, workspaceRoot, tokenTick, plugins, canvas?.frames])

  // Sync light/dark theme to all mounted plugin iframes
  useEffect(() => {
    for (const [pluginId, frameEl] of iframeRefs.current) {
      frameEl.contentWindow?.postMessage({ target: 'sc-plugin-frame', pluginId, type: 'theme', dark: isDark }, '*')
    }
  }, [isDark])

  // Clear stage overlay if its owning plugin is disabled or unloaded
  useEffect(() => {
    const owner = overlayOwnerRef.current
    if (!owner || stageOverlaySvg === null) return
    const ownerActive = plugins.some((p) => p.id === owner && p.enabled && p.ok)
    if (!ownerActive) {
      overlayOwnerRef.current = null
      setStageOverlaySvg(null)
    }
  }, [plugins, stageOverlaySvg, setStageOverlaySvg])

  // Open a requested plugin from File -> Import or other host actions
  useEffect(() => {
    let lastNonce: number | null = null
    return useStore.subscribe((state) => {
      const req = state.openPluginRequest
      if (!req || req.at === lastNonce) return
      lastNonce = req.at
      const target = state.plugins.find((p) => p.id === req.pluginId && p.enabled && p.ok)
      if (!target) return
      const zone: PluginZone = target.zone ?? 'top-bar'
      setActiveByZone((prev) => ({ ...prev, [zone]: target.id }))
      if (zone === 'top-bar') setTopBarOpen(true)
      else if (zone === 'floating') setFloatingOpen(true)
      else setCustomDockOpen(true)
    })
  }, [setCustomDockOpen])

  const resolvedActiveByZone = useMemo(() => {
    const out: Record<PluginZone, string | null> = {
      left: null,
      right: null,
      'top-bar': null,
      floating: null,
    }
    for (const zone of ZONE_LIST) {
      const list = pluginsByZone[zone]
      if (list.length === 0) {
        out[zone] = null
        continue
      }
      const wanted = activeByZone[zone]
      out[zone] = (wanted && list.find((p) => p.id === wanted)?.id) ?? list[0]!.id
    }
    return out
  }, [activeByZone, pluginsByZone])

  const domTreeByFrame = useMemo(() => {
    if (!hasOpenPluginZone) return {}
    const out: Record<string, PluginDomNode[]> = {}
    for (const frame of canvas?.frames ?? []) {
      out[frame.id] = serverDomTrees[frame.id] ?? buildFallbackDomTree(frame.html)
    }
    return out
  }, [hasOpenPluginZone, canvas?.frames, serverDomTrees])

  const domIndexByFrame = useMemo(() => {
    const map = new Map<string, FrameDomIndex>()
    if (!hasOpenPluginZone) return map
    for (const frame of canvas?.frames ?? []) {
      map.set(frame.id, buildFrameDomIndex(frame.html, domTreeByFrame[frame.id]))
    }
    return map
  }, [hasOpenPluginZone, canvas?.frames, domTreeByFrame])

  // Hydrate rich selectedNode asynchronously via frameBridge when selection changes and a plugin zone is open
  useEffect(() => {
    if (!selectedElement || !hasOpenPluginZone) return
    let cancelled = false
    const { frameId, selector } = selectedElement
    const domIndex = domIndexByFrame.get(frameId)
    const meta = domIndex?.selectorToMeta.get(selector)

    void Promise.all([
      inspectElement(frameId, selector).catch(() => null),
      computedStyles(frameId, selector, [
        'display',
        'position',
        'flex-direction',
        'flex-wrap',
        'justify-content',
        'align-items',
        'width',
        'height',
        'padding-top',
        'padding-right',
        'padding-bottom',
        'padding-left',
        'margin-top',
        'margin-right',
        'margin-bottom',
        'margin-left',
        'gap',
        'row-gap',
        'column-gap',
        'color',
        'background-color',
        'font-size',
        'font-weight',
        'font-family',
        'line-height',
        'letter-spacing',
        'text-align',
        'opacity',
        'border-width',
        'border-style',
        'border-color',
        'border-radius',
        'box-shadow',
        'overflow',
      ]).catch(() => null),
    ]).then(([info, cs]) => {
      if (cancelled) return
      const nodeId = info?.roscoId ?? meta?.nodeId ?? (selector.startsWith('rosco:') ? selector.slice(5) : undefined)
      const computedMap: Record<string, string> = { ...(cs ?? {}) }
      if (info) {
        computedMap.display = info.display
        computedMap.position = info.position
        computedMap['flex-direction'] = info.flexDirection
        computedMap['flex-wrap'] = info.flexWrap
        computedMap['justify-content'] = info.justifyContent
        computedMap['align-items'] = info.alignItems
        computedMap.width = info.width !== null ? `${Math.round(info.width)}px` : info.widthValue
        computedMap.height = info.height !== null ? `${Math.round(info.height)}px` : info.heightValue
        computedMap['x-pos'] = info.geometry.x !== null ? `${Math.round(info.geometry.x)}px` : '0px'
        computedMap['y-pos'] = info.geometry.y !== null ? `${Math.round(info.geometry.y)}px` : '0px'
        computedMap.rotation = info.geometry.rotation !== null ? `${Math.round(info.geometry.rotation)}deg` : '0deg'
        computedMap.color = info.color
        computedMap['background-color'] = info.backgroundColor
        computedMap['font-size'] = info.fontSize !== null ? `${info.fontSize}px` : (computedMap['font-size'] ?? '')
        computedMap['font-weight'] = info.fontWeight
        computedMap['font-family'] = info.fontFamily
        computedMap['text-align'] = info.textAlign
        computedMap.opacity = info.opacity !== null ? String(info.opacity) : '1'
        computedMap['border-radius'] = info.borderRadius !== null ? `${info.borderRadius}px` : '0px'
        computedMap['border-style'] = info.borderStyle
        computedMap['border-color'] = info.borderColor
        computedMap['border-width'] = `${info.borderWidths[0] ?? 0}px`
        if (info.rowGap !== null) computedMap['row-gap'] = `${info.rowGap}px`
        if (info.columnGap !== null) computedMap['column-gap'] = `${info.columnGap}px`
      }

      const hydrated: PluginSelectedNode = {
        frameId,
        selector,
        ...(nodeId ? { nodeId } : {}),
        ...(info?.tag ? { tag: info.tag } : meta?.breadcrumb.at(-1)?.tag ? { tag: meta.breadcrumb.at(-1)!.tag } : {}),
        ...(info?.id ? { idAttr: info.id } : meta?.idAttr ? { idAttr: meta.idAttr } : {}),
        classes: info?.classes ?? meta?.classes ?? [],
        ...(meta?.field ? { field: meta.field } : {}),
        ...(meta?.text !== undefined ? { text: meta.text } : {}),
        ...(meta?.attrs ? { attrs: meta.attrs } : {}),
        ...(info?.inline ? { inlineStyles: info.inline } : {}),
        computedStyles: computedMap,
        ...(meta?.breadcrumb ? { breadcrumb: meta.breadcrumb } : {}),
      }
      setRichSelectedNode(hydrated)
    })

    return () => {
      cancelled = true
    }
  }, [hasOpenPluginZone, selectedElement, domIndexByFrame, canvas?.frames])

  const effectiveSelectedNode: PluginSelectedNode | null = useMemo(() => {
    if (!selectedElement) return null
    if (
      richSelectedNode &&
      richSelectedNode.frameId === selectedElement.frameId &&
      richSelectedNode.selector === selectedElement.selector
    ) {
      return richSelectedNode
    }
    const meta = domIndexByFrame.get(selectedElement.frameId)?.selectorToMeta.get(selectedElement.selector)
    const fallbackNodeId =
      meta?.nodeId ?? (selectedElement.selector.startsWith('rosco:') ? selectedElement.selector.slice(5) : undefined)
    return {
      frameId: selectedElement.frameId,
      selector: selectedElement.selector,
      ...(fallbackNodeId ? { nodeId: fallbackNodeId } : {}),
      ...(meta?.breadcrumb.at(-1)?.tag ? { tag: meta.breadcrumb.at(-1)!.tag } : {}),
      ...(meta?.idAttr ? { idAttr: meta.idAttr } : {}),
      ...(meta?.classes ? { classes: meta.classes } : {}),
      ...(meta?.field ? { field: meta.field } : {}),
      ...(meta?.text ? { text: meta.text } : {}),
      ...(meta?.attrs ? { attrs: meta.attrs } : {}),
      ...(meta?.breadcrumb ? { breadcrumb: meta.breadcrumb } : {}),
    }
  }, [selectedElement, richSelectedNode, domIndexByFrame])

  const effectiveHoveredNode = useMemo(() => {
    if (hoveredNodeState) return hoveredNodeState
    if (!hoveredLayer) return null
    const meta = domIndexByFrame.get(hoveredLayer.frameId)?.selectorToMeta.get(hoveredLayer.selector)
    if (!meta) return null
    return { frameId: hoveredLayer.frameId, nodeId: meta.nodeId }
  }, [hoveredNodeState, hoveredLayer, domIndexByFrame])

  const effectiveTokenUsage = useMemo(() => {
    if (Object.keys(tokenUsage).length > 0) return tokenUsage
    if (tokenDiff?.usage) return tokenDiff.usage
    return {}
  }, [tokenUsage, tokenDiff])

  const pluginContext: PluginContext = useMemo(
    () => ({
      artifacts: (canvas?.frames ?? []).map((f) => ({
        id: f.id,
        name: f.name,
        projection: f.id.endsWith('.slides')
          ? 'slides'
          : f.id.endsWith('.spec')
            ? 'spec'
            : f.id.endsWith('.scratchpad')
              ? 'scratchpad'
              : 'web',
        html: f.html,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
      })),
      domTree: domTreeByFrame,
      selectedNode: effectiveSelectedNode,
      hoveredNode: effectiveHoveredNode,
      selection: {
        frameId: selectedId,
        frameIds: selectedIds,
        nodeIds: selectedElements,
      },
      tokens: (canvas?.tokens ?? []).map((t) => ({
        name: t.name,
        type: t.type,
        value: t.value,
        ...(t.themes ? { themes: t.themes } : {}),
      })),
      tokenDiff: tokenDiff
        ? {
            added: tokenDiff.added,
            edited: tokenDiff.edited,
            removed: tokenDiff.removed,
            unused: tokenDiff.unused,
            summary: tokenDiff.summary,
          }
        : { added: [], edited: [], removed: [], unused: [], summary: 'Tokens: +0 new · 0 edited' },
      tokenUsage: effectiveTokenUsage,
      missingTokens,
      workspaceFiles,
      activePlugins: enabledPlugins.map((p) => p.id),
      session: {
        mode: session?.mode ?? 'local',
        branch: session?.branch ?? null,
        roomId: session?.roomId ?? null,
        peerCount: session?.peerCount ?? 0,
        lastCheckpointAt: session?.lastCheckpointAt ?? null,
      },
      lastTelemetry,
    }),
    [
      canvas?.frames,
      canvas?.tokens,
      domTreeByFrame,
      effectiveHoveredNode,
      effectiveSelectedNode,
      effectiveTokenUsage,
      enabledPlugins,
      lastTelemetry,
      missingTokens,
      selectedElements,
      selectedId,
      selectedIds,
      session,
      tokenDiff,
      workspaceFiles,
    ],
  )

  useEffect(() => {
    bundleCacheRef.current.clear()
    getGate().reset()
  }, [pluginsTick, bundleEpoch, workspaceRoot, getGate])

  useEffect(() => {
    const gate = getGate()
    const activeOkIds = new Set(enabledPlugins.filter((p) => p.ok).map((p) => p.id))
    for (const id of gate.getStats().loadedPlugins) {
      if (!activeOkIds.has(id)) {
        gate.removePlugin(id)
        bundleCacheRef.current.delete(id)
      }
    }
    const store = useStore.getState()
    for (const tool of store.pluginTools) {
      if (!activeOkIds.has(tool.pluginId)) {
        store.unregisterPluginTool(tool.pluginId)
      }
    }
    for (const p of enabledPlugins) {
      gate.registerPluginZone(p.id, p.zone ?? 'right')
    }
  }, [enabledPlugins, getGate])

  useEffect(() => {
    const gate = getGate()
    gate.setZoneOpen('left', customDockOpen && pluginsByZone.left.length > 0, sendRenderToFrame)
    gate.setZoneOpen('right', customDockOpen && pluginsByZone.right.length > 0, sendRenderToFrame)
    gate.setZoneOpen('top-bar', topBarOpen && pluginsByZone['top-bar'].length > 0, sendRenderToFrame)
    gate.setZoneOpen('floating', floatingOpen && pluginsByZone.floating.length > 0, sendRenderToFrame)
  }, [customDockOpen, topBarOpen, floatingOpen, pluginsByZone, getGate, sendRenderToFrame])

  useEffect(() => {
    const gate = getGate()
    for (const zone of ZONE_LIST) {
      gate.onZoneTabActivated(zone, resolvedActiveByZone[zone], sendRenderToFrame)
    }
  }, [resolvedActiveByZone, pluginsTick, bundleEpoch, workspaceRoot, getGate, sendRenderToFrame])

  useEffect(() => {
    latestCtxRef.current = pluginContext
    getGate().onContextChange(pluginContext, sendRenderToFrame)
  }, [pluginContext, pluginsTick, bundleEpoch, workspaceRoot, getGate, sendRenderToFrame])

  const loadFrameBundle = useCallback(
    async (pluginId: string): Promise<void> => {
      try {
        let code = bundleCacheRef.current.get(pluginId)
        if (code === undefined) {
          const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/bundle.js`)
          if (!res.ok) {
            throw new Error(`Failed to fetch plugin bundle (${res.status})`)
          }
          code = await res.text()
          bundleCacheRef.current.set(pluginId, code)
        }

        const win = iframeRefs.current.get(pluginId)?.contentWindow
        if (!win) return

        const gate = getGate()
        const stats = gate.getStats()
        const ctx = latestCtxRef.current
        if (gate.isActiveInOpenZone(pluginId) && ctx !== null) {
          win.postMessage({ target: 'sc-plugin-frame', pluginId, type: 'load', code, ctx }, '*')
          gate.markLoaded(pluginId, stats.contextVersion)
        } else {
          win.postMessage({ target: 'sc-plugin-frame', pluginId, type: 'load', code }, '*')
          gate.markLoaded(pluginId)
        }
        win.postMessage(
          {
            target: 'sc-plugin-frame',
            pluginId,
            type: 'theme',
            dark: document.documentElement.classList.contains('dark'),
          },
          '*',
        )
      } catch (err: unknown) {
        setRuntimeErrors((prev) => ({
          ...prev,
          [pluginId]: err instanceof Error ? err.message : String(err),
        }))
      }
    },
    [getGate],
  )

  useEffect(() => {
    let lastNonce: number | null = null
    return useStore.subscribe((state) => {
      const req = state.activatePluginToolRequest
      if (!req || req.nonce === lastNonce) return
      lastNonce = req.nonce
      state.clearActivatePluginToolRequest(req.nonce)
      const plugin = state.plugins.find((p) => p.id === req.pluginId && p.enabled && p.ok)
      if (!plugin) return
      const zone: PluginZone = plugin.zone ?? 'right'
      if (req.toolId !== 'toggle-lens-overlay') {
        setActiveByZone((prev) => ({ ...prev, [zone]: plugin.id }))
        if (zone === 'top-bar') setTopBarOpen(true)
        else if (zone === 'floating') setFloatingOpen(true)
        else setCustomDockOpen(true)
      }
      const win = iframeRefs.current.get(plugin.id)?.contentWindow
      win?.postMessage(
        {
          target: 'sc-plugin-frame',
          pluginId: plugin.id,
          type: 'tool-activate',
          toolId: req.toolId,
          ctx: latestCtxRef.current,
        },
        '*',
      )
    })
  }, [setCustomDockOpen])

  useEffect(() => {
    const registerPluginToolPayload = (pluginId: string, raw: unknown): boolean => {
      if (typeof raw !== 'object' || raw === null) return false
      const tool = raw as Partial<PluginToolDef>
      const toolId = typeof tool.id === 'string' ? tool.id.trim() : ''
      const label = typeof tool.label === 'string' ? tool.label.trim() : ''
      const iconSvg = typeof tool.iconSvg === 'string' ? sanitizeInlineSvg(tool.iconSvg) : null
      if (!toolId || !label || !iconSvg) return false
      const rawShortcut = typeof tool.shortcut === 'string' ? tool.shortcut.trim() : ''
      const safeShortcut =
        rawShortcut && /^[a-z0-9]$/i.test(rawShortcut) && !toolForKey(rawShortcut.toLowerCase())
          ? rawShortcut.toUpperCase()
          : undefined
      const store = useStore.getState()
      const zone = store.plugins.find((p) => p.id === pluginId)?.zone ?? 'top-bar'
      store.registerPluginTool({
        pluginId,
        toolId,
        label,
        iconSvg,
        ...(safeShortcut ? { shortcut: safeShortcut } : {}),
        zone,
        ...(typeof tool.active === 'boolean' ? { active: tool.active } : {}),
      })
      return true
    }

    const resolveSelectorForNode = (frameId: string, nodeId?: string | null): string | null => {
      if (!nodeId) return null
      const domIdx = domIndexByFrame.get(frameId)
      return domIdx?.nodeIdToSelector.get(nodeId) ?? `[data-rosco-id="${nodeId}"]`
    }

    const executeBridgeAction = async (
      pluginId: string,
      action: string,
      payload: Record<string, unknown>,
    ): Promise<unknown> => {
      switch (action) {
        case 'applyBatchPatch': {
          const artifactId = String(payload.artifactId ?? '')
          const operations = (Array.isArray(payload.operations) ? payload.operations : []) as BatchPatchOperation[]
          const intent = String(payload.intent ?? 'Plugin batch patch')
          const pos = payload.position as { x: number; y: number } | undefined
          const t0 = performance.now()
          const result = await api.batchPatch(artifactId, operations, intent, pos)
          const durationMs =
            typeof result.durationMs === 'number' ? result.durationMs : Number((performance.now() - t0).toFixed(2))
          setLastTelemetry({
            batchPatchDurationMs: durationMs,
            lastEditedPath: `design-system/artifacts/${artifactId}.html`,
            lastEditedAt: Date.now(),
          })
          void refreshEngineState()
          return result
        }
        case 'updateToken': {
          const name = String(payload.name ?? '')
          const value = String(payload.value ?? '')
          const theme = typeof payload.theme === 'string' ? payload.theme : undefined
          const intent =
            typeof payload.intent === 'string' && payload.intent.trim()
              ? payload.intent.trim()
              : `Plugin ${pluginId}: update token ${name}`
          const res = await api.setToken(canvasId, name, {
            ...(theme ? { themes: { [theme]: value } } : { value }),
            intent,
          })
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          return res
        }
        case 'createToken': {
          const name = String(payload.name ?? '')
          const type = String(payload.type ?? 'color') as Parameters<typeof api.createTokens>[1][number]['type']
          const value = String(payload.value ?? '')
          const intent = typeof payload.intent === 'string' ? payload.intent : `Create token ${name}`
          const res = await api.createTokens(canvasId, [{ name, type, value }], intent)
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          return res
        }
        case 'renameToken': {
          const oldName = String(payload.oldName ?? '')
          const newName = String(payload.newName ?? '')
          const intent = typeof payload.intent === 'string' ? payload.intent : `Rename ${oldName} to ${newName}`
          const res = await api.setToken(canvasId, oldName, { newName, intent })
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          return res
        }
        case 'deleteToken': {
          const name = String(payload.name ?? '')
          const intent = typeof payload.intent === 'string' ? payload.intent : `Delete token ${name}`
          const res = await api.deleteToken(canvasId, name, intent)
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          return res
        }
        case 'setArtboardPosition': {
          const frameId = String(payload.frameId ?? '')
          const x = Number(payload.x)
          const y = Number(payload.y)
          const res = await api.patchLayout({ frameId, x, y })
          useStore.getState().patchLayoutLocal(res.frames)
          return res
        }
        case 'focusArtifact': {
          const artifactId = String(payload.artifactId ?? '')
          if (artifactId) {
            useStore.getState().select(artifactId)
            useStore.getState().requestFlyTo(artifactId)
          }
          return { ok: true }
        }
        case 'selectNode': {
          const frameId = String(payload.frameId ?? '')
          const nodeId = typeof payload.nodeId === 'string' ? payload.nodeId : null
          if (frameId) {
            const store = useStore.getState()
            if (store.selectedId !== frameId) {
              store.select(frameId)
            }
            const selector = resolveSelectorForNode(frameId, nodeId)
            if (selector) {
              store.pickElement({ frameId, selector })
            } else {
              store.pickElement(null)
            }
          }
          return { ok: true }
        }
        case 'hoverNode': {
          const frameId = typeof payload.frameId === 'string' ? payload.frameId : null
          const nodeId = typeof payload.nodeId === 'string' ? payload.nodeId : null
          if (frameId && nodeId) {
            setHoveredNodeState({ frameId, nodeId })
            const selector = resolveSelectorForNode(frameId, nodeId)
            useStore.getState().setHoveredLayer(selector ? { frameId, selector } : null)
          } else {
            setHoveredNodeState(null)
            useStore.getState().setHoveredLayer(null)
          }
          return { ok: true }
        }
        case 'renderStageOverlay': {
          const svg = typeof payload.svg === 'string' ? sanitizeStageOverlaySvg(payload.svg) : null
          if (svg) {
            overlayOwnerRef.current = pluginId
          } else if (overlayOwnerRef.current === pluginId || !overlayOwnerRef.current) {
            overlayOwnerRef.current = null
          }
          setStageOverlaySvg(svg)
          return { ok: true }
        }
        case 'uploadAsset': {
          const uploaded = await api.uploadWorkspaceAsset({
            filename: String(payload.filename ?? 'upload.png'),
            mimeType: String(payload.mimeType ?? 'image/png'),
            base64: String(payload.base64 ?? ''),
          })
          const filesRes = await api.getWorkspaceFiles()
          setWorkspaceFiles(filesRes.files)
          setLastTelemetry({
            lastEditedPath: `assets/${uploaded.filename}`,
            lastEditedAt: Date.now(),
          })
          return uploaded
        }
        case 'fetchLocal': {
          const rawUrl = String(payload.url ?? '')
          const resolvedUrl = rawUrl.startsWith('/') ? `${window.location.origin}${rawUrl}` : rawUrl
          return api.pluginFetch({
            url: resolvedUrl,
            ...(typeof payload.method === 'string' ? { method: payload.method } : {}),
            ...(typeof payload.headers === 'object' && payload.headers !== null
              ? { headers: payload.headers as Record<string, string> }
              : {}),
            ...(typeof payload.body === 'string' ? { body: payload.body } : {}),
          })
        }
        case 'bundleModule': {
          return api.pluginBundle(String(payload.entryPath ?? ''))
        }
        case 'registerTool': {
          if (!registerPluginToolPayload(pluginId, payload.tool)) {
            throw new Error('registerTool requires valid id, label, and safe SVG iconSvg')
          }
          return { ok: true }
        }
        case 'unregisterTool': {
          const toolId = typeof payload.toolId === 'string' ? payload.toolId.trim() : undefined
          useStore.getState().unregisterPluginTool(pluginId, toolId || undefined)
          return { ok: true }
        }
        default:
          throw new Error(`Unknown plugin bridge action "${action}"`)
      }
    }

    const handlePatch = async (pluginId: string, patch: PluginPatch): Promise<void> => {
      switch (patch.type) {
        case 'update-token': {
          const intent =
            typeof patch.intent === 'string' && patch.intent.trim()
              ? patch.intent.trim()
              : `Plugin ${pluginId}: update token ${patch.name}`
          await api.setToken(canvasId, patch.name, {
            ...(patch.theme ? { themes: { [patch.theme]: patch.value } } : { value: patch.value }),
            intent,
          })
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          onNotice?.(`Updated token ${patch.name}`)
          break
        }
        case 'create-token':
          await api.createTokens(
            canvasId,
            [
              {
                name: patch.name,
                type: patch.tokenType as Parameters<typeof api.createTokens>[1][number]['type'],
                value: patch.value,
              },
            ],
            patch.intent,
          )
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          onNotice?.(`Created token ${patch.name}`)
          break
        case 'rename-token':
          await api.setToken(canvasId, patch.oldName, {
            newName: patch.newName,
            ...(patch.intent ? { intent: patch.intent } : {}),
          })
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          onNotice?.(`Renamed ${patch.oldName} to ${patch.newName}`)
          break
        case 'delete-token':
          await api.deleteToken(canvasId, patch.name, patch.intent)
          useStore.getState().bumpTokenTick()
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          onNotice?.(`Deleted token ${patch.name}`)
          break
        case 'batch-patch': {
          const t0 = performance.now()
          const out = await api.batchPatch(
            patch.artifactId,
            patch.operations as BatchPatchOperation[],
            patch.intent,
            patch.position,
          )
          const durationMs =
            typeof out.durationMs === 'number' ? out.durationMs : Number((performance.now() - t0).toFixed(2))
          setLastTelemetry({
            batchPatchDurationMs: durationMs,
            lastEditedPath: `design-system/artifacts/${patch.artifactId}.html`,
            lastEditedAt: Date.now(),
          })
          void refreshEngineState()
          onNotice?.(`Applied plugin batch patch on ${patch.artifactId}`)
          break
        }
        case 'set-artboard-position': {
          const res = await api.patchLayout({ frameId: patch.frameId, x: patch.x, y: patch.y })
          useStore.getState().patchLayoutLocal(res.frames)
          break
        }
        case 'create-frame': {
          const slug = slugifyArtifactName(patch.name ?? `artboard-${Date.now().toString(36)}`)
          await api.upsertArtifact(slug, patch.html ?? DEFAULT_ARTBOARD_HTML, `Create artboard ${slug}`)
          if (typeof patch.width === 'number' && typeof patch.height === 'number') {
            await api.updateFrame(slug, { width: patch.width, height: patch.height }).catch(() => {})
          }
          const nextCanvas = await api.getCanvas(canvasId).catch(() => null)
          if (nextCanvas) useStore.getState().setCanvas(nextCanvas)
          useStore.getState().select(slug)
          useStore.getState().requestFlyTo(slug)
          void refreshEngineState()
          onNotice?.(`Created artboard ${slug}`)
          break
        }
        case 'delete-frame': {
          await api.deleteFrame(patch.frameId)
          useStore.getState().removeFrame(patch.frameId)
          if (useStore.getState().selectedId === patch.frameId) {
            useStore.getState().select(null)
          }
          void refreshEngineState()
          onNotice?.(`Deleted artboard ${patch.frameId}`)
          break
        }
        case 'focus-artifact':
          useStore.getState().select(patch.artifactId)
          useStore.getState().requestFlyTo(patch.artifactId)
          break
        case 'select-node': {
          const store = useStore.getState()
          if (store.selectedId !== patch.frameId) store.select(patch.frameId)
          const selector = resolveSelectorForNode(patch.frameId, patch.nodeId)
          if (selector) store.pickElement({ frameId: patch.frameId, selector })
          else store.pickElement(null)
          break
        }
        case 'hover-node': {
          if (patch.frameId && patch.nodeId) {
            setHoveredNodeState({ frameId: patch.frameId, nodeId: patch.nodeId })
            const selector = resolveSelectorForNode(patch.frameId, patch.nodeId)
            useStore.getState().setHoveredLayer(selector ? { frameId: patch.frameId, selector } : null)
          } else {
            setHoveredNodeState(null)
            useStore.getState().setHoveredLayer(null)
          }
          break
        }
        case 'render-stage-overlay': {
          const svg = sanitizeStageOverlaySvg(patch.svg)
          if (svg) {
            overlayOwnerRef.current = pluginId
          } else if (overlayOwnerRef.current === pluginId || !overlayOwnerRef.current) {
            overlayOwnerRef.current = null
          }
          setStageOverlaySvg(svg)
          break
        }
        case 'upload-asset': {
          const uploaded = await api.uploadWorkspaceAsset({
            filename: patch.filename,
            mimeType: patch.mimeType,
            base64: patch.base64,
          })
          const filesRes = await api.getWorkspaceFiles()
          setWorkspaceFiles(filesRes.files)
          setLastTelemetry({ lastEditedPath: `assets/${uploaded.filename}`, lastEditedAt: Date.now() })
          onNotice?.(`Uploaded ${uploaded.path}`)
          break
        }
        case 'fetch-local': {
          const resolvedUrl = patch.url.startsWith('/') ? `${window.location.origin}${patch.url}` : patch.url
          await api.pluginFetch({ url: resolvedUrl, ...(patch.method ? { method: patch.method } : {}) })
          break
        }
        case 'bundle-module':
          await api.pluginBundle(patch.entryPath)
          break
        case 'resolve-missing-tokens': {
          const out = await api.resolveMissingTokens(patch.replacements, patch.intent)
          useStore.getState().setMissingTokens(out.missing)
          useStore.getState().setAiUndo(out.aiUndo)
          useStore.getState().bumpTokenTick()
          onNotice?.(`Resolved ${Object.keys(patch.replacements).length} missing token(s)`)
          break
        }
        case 'set-session-override':
          await api.setSessionOverrideCss(patch.css)
          onNotice?.(patch.css.trim() ? 'Applied session @layer override' : 'Cleared session @layer override')
          break
        case 'session-checkpoint': {
          const res = await api.checkpointSession(patch.message)
          useStore.getState().setSession(res.session)
          onNotice?.(res.checkpoint.committed ? `Checkpoint ${res.checkpoint.sha ?? ''}` : res.checkpoint.message)
          break
        }
        case 'git-branch': {
          const res = await api.createParallelSession({ name: patch.name, useWorktree: patch.useWorktree })
          useStore.getState().setSession(res.session)
          onNotice?.(`Switched to branch ${res.session.branch ?? patch.name}`)
          break
        }
        case 'git-switch': {
          const res = await api.switchSession({ branch: patch.branch })
          useStore.getState().setSession(res.session)
          onNotice?.(`Switched to branch ${patch.branch}`)
          break
        }
        case 'git-push': {
          const res = await api.pushGitBranch()
          onNotice?.(res.output || `Pushed ${res.branch ?? 'branch'}`)
          break
        }
        case 'set-viewport': {
          const frameId = patch.frameId ?? useStore.getState().selectedId ?? useStore.getState().canvas?.frames[0]?.id
          if (!frameId) return
          await api.updateFrame(frameId, { width: patch.width, height: patch.height })
          onNotice?.(`Resized ${frameId} to ${patch.width}×${patch.height}`)
          break
        }
        case 'register-tool':
          registerPluginToolPayload(pluginId, patch.tool)
          break
        case 'unregister-tool':
          useStore.getState().unregisterPluginTool(pluginId, patch.toolId)
          break
        case 'open-missing-token-modal':
          setMissingTokenModalOpen(true)
          break
        case 'notify':
          onNotice?.(patch.message)
          break
      }
    }

    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as {
        source?: string
        pluginId?: string
        type?: string
        callId?: string
        action?: string
        payload?: Record<string, unknown>
        error?: string
        patch?: PluginPatch
      } | null
      if (!data || data.source !== 'sc-plugin-host' || typeof data.pluginId !== 'string') return
      const pid = data.pluginId
      const expectedWin = iframeRefs.current.get(pid)?.contentWindow
      if (!expectedWin || ev.source !== expectedWin) return
      if (ev.origin !== 'null' && ev.origin !== window.location.origin) return

      if (data.type === 'error' && typeof data.error === 'string') {
        setRuntimeErrors((prev) => ({ ...prev, [pid]: data.error! }))
      } else if (data.type === 'ready') {
        setRuntimeErrors((prev) => {
          if (!prev[pid]) return prev
          const next = { ...prev }
          delete next[pid]
          return next
        })
      } else if (data.type === 'bridge-call' && typeof data.callId === 'string' && typeof data.action === 'string') {
        const callId = data.callId
        if (!getRateLimiter().allow(pid)) {
          const errMsg = 'Plugin bridge rate limit exceeded (max 60 messages/sec).'
          setRuntimeErrors((prev) => ({ ...prev, [pid]: errMsg }))
          expectedWin.postMessage(
            { target: 'sc-plugin-frame', pluginId: pid, type: 'bridge-result', callId, ok: false, error: errMsg },
            '*',
          )
          return
        }
        void executeBridgeAction(pid, data.action, data.payload ?? {})
          .then((result) => {
            iframeRefs.current
              .get(pid)
              ?.contentWindow?.postMessage(
                { target: 'sc-plugin-frame', pluginId: pid, type: 'bridge-result', callId, ok: true, data: result },
                '*',
              )
          })
          .catch((err: unknown) => {
            const message = errorMessage(err, 'Bridge call failed')
            iframeRefs.current
              .get(pid)
              ?.contentWindow?.postMessage(
                { target: 'sc-plugin-frame', pluginId: pid, type: 'bridge-result', callId, ok: false, error: message },
                '*',
              )
          })
      } else if (data.type === 'patch' && data.patch) {
        if (!getRateLimiter().allow(pid)) {
          setRuntimeErrors((prev) => ({
            ...prev,
            [pid]: 'Plugin bridge rate limit exceeded (max 60 messages/sec).',
          }))
          return
        }
        void handlePatch(pid, data.patch).catch((err: unknown) => {
          onNotice?.(errorMessage(err, 'Plugin patch failed'))
        })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [
    canvasId,
    domIndexByFrame,
    getRateLimiter,
    onNotice,
    refreshEngineState,
    setLastTelemetry,
    setMissingTokenModalOpen,
    setStageOverlaySvg,
  ])

  async function handleReloadPlugins(): Promise<void> {
    bundleCacheRef.current.clear()
    getGate().reset()
    getRateLimiter().reset()
    setBundleEpoch((prev) => prev + 1)
    setRuntimeErrors({})
    try {
      const res = await api.reloadPlugins()
      setPluginConfig(res.config)
      setPlugins(res.plugins)
      onNotice?.(`Reloaded ${res.plugins.length} plugin(s)`)
    } catch (err) {
      onNotice?.(errorMessage(err, 'Failed to reload plugins'))
    }
  }

  async function handleRepairWithAgent(pluginId: string): Promise<void> {
    try {
      const src = await api.getPluginSource(pluginId)
      const activeErr = runtimeErrors[pluginId] ?? src.error ?? 'Unknown runtime error'
      const prompt = [
        `Repair Semantic Canvas single-file plugin "${src.name}" (${src.sourcePath}).`,
        '',
        `Error:\n${activeErr}`,
        '',
        `Plugin Source:\n\`\`\`ts\n${src.source}\n\`\`\``,
        '',
        `Plugin Contract (plugin-contract.d.ts):\n\`\`\`ts\n${src.contract}\n\`\`\``,
      ].join('\n')
      setRepairContext({ id: src.id, name: src.name, error: activeErr, prompt })
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(prompt).catch(() => {})
      }
    } catch (err) {
      onNotice?.(errorMessage(err, 'Failed to load plugin repair context'))
    }
  }

  const renderPluginFrames = (zonePlugins: PluginSummary[], activeId: string | null) => {
    const active = zonePlugins.find((p) => p.id === activeId) ?? zonePlugins[0] ?? null
    if (!active) {
      return (
        <div className="grid flex-1 place-items-center p-4 text-center text-body text-ink-faint">
          No plugins enabled in this zone.
        </div>
      )
    }
    const activeError = active.ok ? runtimeErrors[active.id] : (active.error ?? 'Build failed')
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {activeError && (
          <div className="mx-2 mt-2 flex items-center justify-between gap-2 rounded-control border border-line-soft bg-sub px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Badge tone="admin" shape="tag">
                Error
              </Badge>
              <span className="truncate font-mono text-caption text-accent-ink">{activeError}</span>
            </div>
            <Button
              variant="default"
              size="sm"
              className="shrink-0 gap-1"
              onClick={() => void handleRepairWithAgent(active.id)}
            >
              <Wrench className="size-3" />
              Repair
            </Button>
          </div>
        )}
        {zonePlugins.map((p) =>
          p.ok ? (
            <iframe
              key={`${p.id}:${pluginsTick}:${bundleEpoch}`}
              ref={(el) => {
                if (el) iframeRefs.current.set(p.id, el)
                else iframeRefs.current.delete(p.id)
              }}
              title={p.name}
              sandbox="allow-scripts"
              srcDoc={buildSandboxSrcDoc(p.id, initialDark)}
              className={cn('min-h-0 w-full flex-1 border-0 bg-transparent', active.id !== p.id && 'hidden')}
              onLoad={() => {
                void loadFrameBundle(p.id)
              }}
            />
          ) : null,
        )}
      </div>
    )
  }

  const leftPlugins = pluginsByZone.left
  const rightPlugins = pluginsByZone.right
  const topBarPlugins = pluginsByZone['top-bar']
  const floatingPlugins = pluginsByZone.floating

  const leftActive = resolvedActiveByZone.left
  const rightActive = resolvedActiveByZone.right
  const topBarActive = resolvedActiveByZone['top-bar']
  const floatingActive = resolvedActiveByZone.floating

  const panelSurface = docked ? 'docked' : 'floating'

  return (
    <>
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 z-30 top-[var(--chrome-top,50px)] max-md:hidden"
        style={rulerInset ? { left: rulerInset } : undefined}
      >
        {/* CUSTOM LEFT PLUGINS: always keep enabled iframes mounted for tool setup; hide panel until toggled */}
        {leftPlugins.length > 0 && (
          <Panel
            data-plugin-dock="left-sidebar"
            surface={panelSurface}
            className={cn(
              'w-66',
              docked ? 'border-r left-[var(--chrome-left)]' : 'top-14 bottom-3.5 left-[var(--chrome-left)]',
              !customDockOpen && 'hidden',
            )}
          >
            <PanelTabsRoot
              value={leftActive ?? ''}
              onValueChange={(nextId) => setActiveByZone((prev) => ({ ...prev, left: nextId }))}
            >
              <PanelHeader className="pl-2 pr-2">
                <PanelTabs aria-label="Custom left plugins">
                  {leftPlugins.map((p) => (
                    <PanelIconTab key={p.id} value={p.id} icon={<PluginIcon pluginId={p.id} />} title={p.name}>
                      {pluginDisplayLabel(p)}
                    </PanelIconTab>
                  ))}
                </PanelTabs>
                <PanelClose label="Close custom plugins" onClick={() => setCustomDockOpen(false)} />
              </PanelHeader>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {renderPluginFrames(leftPlugins, leftActive)}
              </div>
            </PanelTabsRoot>
          </Panel>
        )}

        {/* TOP-BAR ZONE: compact strip hosting responsive-viewport, a11y-layout-lens, opt-in git-sync */}
        {topBarPlugins.length > 0 && (
          <div
            data-plugin-dock="top-bar"
            className="pointer-events-none absolute top-2.5 left-[var(--chrome-left)] z-30 flex flex-col items-start gap-1.5"
          >
            <Toolbar className="pointer-events-auto">
              {topBarPlugins.map((p) => {
                const isSelected = topBarOpen && topBarActive === p.id
                const hasErr = !p.ok || Boolean(runtimeErrors[p.id])
                return (
                  <Tooltip key={p.id} label={p.name} side="bottom">
                    <Button
                      variant={isSelected ? 'primary' : 'bare'}
                      size="sm"
                      className={cn(
                        'h-7 gap-1.5 rounded-row px-2 text-caption',
                        !isSelected && hasErr && 'text-accent-ink',
                      )}
                      onClick={() => {
                        if (isSelected) {
                          setTopBarOpen(false)
                        } else {
                          setActiveByZone((prev) => ({ ...prev, 'top-bar': p.id }))
                          setTopBarOpen(true)
                        }
                      }}
                    >
                      <PluginIcon pluginId={p.id} />
                      <span>{pluginDisplayLabel(p)}</span>
                      {hasErr && <AlertTriangle className="size-3 text-accent-ink" />}
                    </Button>
                  </Tooltip>
                )
              })}
            </Toolbar>

            <Panel surface="floating" className={cn('static w-84 max-w-full', !topBarOpen && 'hidden')}>
              <PanelHeader className="pl-3 pr-2">
                <span className="truncate text-label font-medium text-ink">
                  {topBarPlugins.find((p) => p.id === topBarActive)?.name ?? 'Studio Tool'}
                </span>
                <div className="ml-auto flex items-center gap-0.5">
                  <Button
                    variant="bare"
                    size="icon-sm"
                    className="size-6 rounded-tag text-ink-faint hover:text-ink"
                    title="Reload plugins"
                    aria-label="Reload plugins"
                    onClick={() => void handleReloadPlugins()}
                  >
                    <RefreshCw className="size-3" />
                  </Button>
                  <Button
                    variant="bare"
                    size="icon-sm"
                    className="size-6 rounded-tag text-ink-faint hover:text-ink"
                    title="Plugin settings"
                    aria-label="Plugin settings"
                    onClick={() => openSettings('plugins')}
                  >
                    <Settings2 className="size-3" />
                  </Button>
                  <PanelClose label="Close tool popover" onClick={() => setTopBarOpen(false)} />
                </div>
              </PanelHeader>
              <div className="flex h-72 min-h-0 flex-col overflow-hidden">
                {renderPluginFrames(topBarPlugins, topBarActive)}
              </div>
            </Panel>
          </div>
        )}

        {/* CUSTOM RIGHT PLUGINS: always keep enabled iframes mounted; hide panel until toggled */}
        {rightPlugins.length > 0 && (
          <Panel
            data-plugin-dock="right-sidebar"
            surface={panelSurface}
            className={cn(
              'w-70',
              docked ? 'border-l right-[var(--chrome-right)]' : 'top-2.5 right-[var(--chrome-right)] bottom-14',
              !customDockOpen && 'hidden',
            )}
          >
            <PanelTabsRoot
              value={rightActive ?? ''}
              onValueChange={(nextId) => setActiveByZone((prev) => ({ ...prev, right: nextId }))}
            >
              <PanelHeader className="pl-2 pr-2">
                <PanelTabs aria-label="Custom right plugins">
                  {rightPlugins.map((p) => (
                    <PanelIconTab key={p.id} value={p.id} icon={<PluginIcon pluginId={p.id} />} title={p.name}>
                      {pluginDisplayLabel(p)}
                    </PanelIconTab>
                  ))}
                </PanelTabs>
                <PanelClose label="Close custom plugins" onClick={() => setCustomDockOpen(false)} />
              </PanelHeader>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {renderPluginFrames(rightPlugins, rightActive)}
              </div>
            </PanelTabsRoot>
          </Panel>
        )}

        {/* FLOATING ZONE: stage companion slot (studio-buddy when enabled) */}
        {floatingPlugins.length > 0 && (
          <div
            data-plugin-dock="floating-companion"
            className="pointer-events-none absolute right-[var(--chrome-right)] bottom-14 z-30 flex flex-col items-end gap-2"
          >
            <Panel surface="floating" className={cn('static w-72', !floatingOpen && 'hidden')}>
              <PanelHeader className="pl-3 pr-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-brand">
                    <PluginIcon pluginId={floatingActive ?? ''} />
                  </span>
                  <span className="truncate text-label font-medium text-ink">
                    {floatingPlugins.find((p) => p.id === floatingActive)?.name ?? 'Studio Companion'}
                  </span>
                </div>
                <PanelClose label="Minimize companion" onClick={() => setFloatingOpen(false)} />
              </PanelHeader>
              <div className="flex h-60 min-h-0 flex-col overflow-hidden">
                {renderPluginFrames(floatingPlugins, floatingActive)}
              </div>
            </Panel>
            <Toolbar className="pointer-events-auto">
              {floatingPlugins.map((p) => (
                <Button
                  key={p.id}
                  variant={floatingOpen && floatingActive === p.id ? 'primary' : 'bare'}
                  size="sm"
                  className="h-7 gap-1.5 rounded-row px-2 text-caption"
                  onClick={() => {
                    if (floatingOpen && floatingActive === p.id) {
                      setFloatingOpen(false)
                    } else {
                      setActiveByZone((prev) => ({ ...prev, floating: p.id }))
                      setFloatingOpen(true)
                    }
                  }}
                >
                  <PluginIcon pluginId={p.id} />
                  <span>{p.name}</span>
                </Button>
              ))}
            </Toolbar>
          </div>
        )}
      </div>

      {repairContext && (
        <Modal size="xl" onClose={() => setRepairContext(null)}>
          <ModalTitle>Repair Plugin with Agent — {repairContext.name}</ModalTitle>
          <ModalLede>
            Plugin source, runtime error, and <span className="font-mono text-caption">plugin-contract.d.ts</span> have
            been prepared (and copied to clipboard if permitted).
          </ModalLede>
          <MarkdownBlock>{repairContext.prompt}</MarkdownBlock>
          <ModalActions>
            <Button variant="ghost" onClick={() => setRepairContext(null)}>
              Close
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                useStore.getState().setComposerDraft(canvasId, repairContext.prompt)
                setRepairContext(null)
                onNotice?.('Loaded repair prompt into Agent composer')
              }}
            >
              Send to Agent Composer
            </Button>
          </ModalActions>
        </Modal>
      )}
    </>
  )
}
