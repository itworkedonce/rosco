import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Plug, RefreshCw, Settings2, Wrench, X } from 'lucide-react'
import type { PluginContext, PluginPatch, PluginWorkspaceFile } from '../../packages/plugin-contract/plugin-contract'
import type { BatchPatchOperation } from '../../packages/local-contracts/src/index'
import { api, errorMessage } from '../lib/api'
import { ActiveTabContextGate } from '../lib/pluginMessageGate'
import { useStore } from '../lib/store'
import { cn } from '@/lib/utils'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { MarkdownBlock, Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'

function buildSandboxSrcDoc(pluginId: string): string {
  const safeId = JSON.stringify(pluginId)
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 12px; font-family: system-ui, -apple-system, sans-serif; font-size: 12px; color: #18181b; background: transparent; line-height: 1.45; }
  button { font: inherit; color: inherit; }
  input, select, textarea { font: inherit; color: inherit; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
</style>
</head>
<body>
<div id="plugin-root">Loading plugin…</div>
<script type="module">
  const pluginId = ${safeId};
  let loadedPlugin = null;
  let blobUrl = null;
  let callSeq = 0;
  const pendingCalls = new Map();
  const root = document.getElementById('plugin-root');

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
    updateToken: (name, value, theme) =>
      callHost('updateToken', { name, value, theme }),
    setArtboardPosition: (frameId, x, y) =>
      callHost('setArtboardPosition', { frameId, x, y }),
    focusArtifact: (artifactId) =>
      callHost('focusArtifact', { artifactId }),
    renderStageOverlay: (svg) =>
      callHost('renderStageOverlay', { svg }),
    uploadAsset: (filename, mimeType, base64) =>
      callHost('uploadAsset', { filename, mimeType, base64 }),
    fetchLocal: (url, init) =>
      callHost('fetchLocal', { url, ...(init || {}) }),
    bundleModule: (entryPath) =>
      callHost('bundleModule', { entryPath }),
    notify: (message) =>
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'patch', patch: { type: 'notify', message } }, '*'),
    sendPatch: (patch) =>
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'patch', patch }, '*'),
  };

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
    if (msg.type === 'bridge-result' && typeof msg.callId === 'string') {
      const entry = pendingCalls.get(msg.callId);
      if (!entry) return;
      pendingCalls.delete(msg.callId);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error || 'Bridge call failed'));
      return;
    }
    try {
      if (msg.type === 'load' && typeof msg.code === 'string') {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        blobUrl = URL.createObjectURL(new Blob([msg.code], { type: 'application/javascript' }));
        const mod = await import(blobUrl);
        loadedPlugin = mod.default || mod.plugin || mod;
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
      root.innerHTML = '<pre style="color:#d0341f;white-space:pre-wrap;font-size:11px">' + message.replace(/</g, '&lt;') + '</pre>';
      parent.postMessage({ source: 'sc-plugin-host', pluginId, type: 'error', error: message }, '*');
    }
  });
</script>
</body>
</html>`
}

function sanitizeOverlaySvg(raw: string | null): string | null {
  if (!raw || !raw.trim()) return null
  return raw.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
}

export function PluginDock({ canvasId, onNotice }: { canvasId: string; onNotice?: (text: string) => void }) {
  const open = useStore((s) => s.pluginDockOpen)
  const setOpen = useStore((s) => s.setPluginDockOpen)
  const setPluginSettingsOpen = useStore((s) => s.setPluginSettingsOpen)
  const plugins = useStore((s) => s.plugins)
  const setPlugins = useStore((s) => s.setPlugins)
  const setPluginConfig = useStore((s) => s.setPluginConfig)
  const canvas = useStore((s) => s.canvas)
  const selectedId = useStore((s) => s.selectedId)
  const selectedIds = useStore((s) => s.selectedIds)
  const selectedElement = useStore((s) => s.selectedElement)
  const selectedElements = useStore((s) => s.selectedElements)
  const tokenDiff = useStore((s) => s.tokenDiff)
  const missingTokens = useStore((s) => s.missingTokens)
  const session = useStore((s) => s.session)
  const lastTelemetry = useStore((s) => s.lastTelemetry)
  const setLastTelemetry = useStore((s) => s.setLastTelemetry)
  const setStageOverlaySvg = useStore((s) => s.setStageOverlaySvg)
  const workspaceRoot = useStore((s) => s.workspace?.workspaceRoot ?? '')
  const tokenTick = useStore((s) => s.tokenTick)
  const pluginsTick = useStore((s) => s.pluginsTick)
  const setMissingTokenModalOpen = useStore((s) => s.setMissingTokenModalOpen)

  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null)
  const [workspaceFiles, setWorkspaceFiles] = useState<PluginWorkspaceFile[]>([])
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
  const latestCtxRef = useRef<PluginContext | null>(null)

  const getGate = useCallback((): ActiveTabContextGate<PluginContext> => {
    if (!gateRef.current) {
      gateRef.current = new ActiveTabContextGate<PluginContext>()
    }
    return gateRef.current
  }, [])

  const sendRenderToFrame = useCallback((pluginId: string, ctx: PluginContext): void => {
    iframeRefs.current
      .get(pluginId)
      ?.contentWindow?.postMessage({ target: 'sc-plugin-frame', pluginId, type: 'render', ctx }, '*')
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
  }, [open, workspaceRoot, setPluginConfig, setPlugins])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void api
      .getWorkspaceFiles()
      .then((res) => {
        if (cancelled) return
        setWorkspaceFiles(res.files)
      })
      .catch(() => {
        /* ignore workspace files poll error */
      })
    return () => {
      cancelled = true
    }
  }, [open, workspaceRoot, tokenTick, plugins])

  const enabledPlugins = useMemo(() => plugins.filter((p) => p.enabled), [plugins])

  const activePlugin = useMemo(() => {
    if (enabledPlugins.length === 0) return null
    return enabledPlugins.find((p) => p.id === selectedPluginId) ?? enabledPlugins[0]!
  }, [enabledPlugins, selectedPluginId])
  const activePluginId = activePlugin?.id ?? null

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
      selectedNode: selectedElement
        ? {
            frameId: selectedElement.frameId,
            selector: selectedElement.selector,
            ...(selectedElement.selector.startsWith('doop:') ? { nodeId: selectedElement.selector.slice(5) } : {}),
          }
        : null,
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
      enabledPlugins,
      lastTelemetry,
      missingTokens,
      selectedElement,
      selectedElements,
      selectedId,
      selectedIds,
      session,
      tokenDiff,
      workspaceFiles,
    ],
  )

  useEffect(() => {
    if (!open) {
      getGate().reset()
      iframeRefs.current.clear()
      latestCtxRef.current = null
    }
  }, [open, getGate])

  useEffect(() => {
    bundleCacheRef.current.clear()
    getGate().reset()
  }, [pluginsTick, bundleEpoch, workspaceRoot, getGate])

  useEffect(() => {
    if (!open) return
    const gate = getGate()
    const activeOkIds = new Set(enabledPlugins.filter((p) => p.ok).map((p) => p.id))
    for (const id of gate.getStats().loadedPlugins) {
      if (!activeOkIds.has(id)) {
        gate.removePlugin(id)
        bundleCacheRef.current.delete(id)
      }
    }
  }, [enabledPlugins, open, getGate])

  useEffect(() => {
    if (!open) return
    getGate().onTabActivated(activePluginId, sendRenderToFrame)
  }, [activePluginId, open, pluginsTick, bundleEpoch, workspaceRoot, getGate, sendRenderToFrame])

  useEffect(() => {
    latestCtxRef.current = pluginContext
    if (!open) return
    getGate().onContextChange(pluginContext, sendRenderToFrame)
  }, [pluginContext, open, pluginsTick, bundleEpoch, workspaceRoot, getGate, sendRenderToFrame])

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
        if (stats.activePluginId === pluginId && ctx !== null) {
          win.postMessage({ target: 'sc-plugin-frame', pluginId, type: 'load', code, ctx }, '*')
          gate.markLoaded(pluginId, stats.contextVersion)
        } else {
          win.postMessage({ target: 'sc-plugin-frame', pluginId, type: 'load', code }, '*')
          gate.markLoaded(pluginId)
        }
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
    if (!open) return

    const executeBridgeAction = async (action: string, payload: Record<string, unknown>): Promise<unknown> => {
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
          return result
        }
        case 'updateToken': {
          const name = String(payload.name ?? '')
          const value = String(payload.value ?? '')
          const theme = typeof payload.theme === 'string' ? payload.theme : undefined
          const res = await api.setToken(canvasId, name, theme ? { themes: { [theme]: value } } : { value })
          setLastTelemetry({
            lastEditedPath: 'design-system/tokens.css',
            lastEditedAt: Date.now(),
          })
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
        case 'renderStageOverlay': {
          const svg = typeof payload.svg === 'string' ? sanitizeOverlaySvg(payload.svg) : null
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
          return api.pluginFetch({
            url: String(payload.url ?? ''),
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
        default:
          throw new Error(`Unknown plugin bridge action "${action}"`)
      }
    }

    const handlePatch = async (patch: PluginPatch): Promise<void> => {
      switch (patch.type) {
        case 'update-token':
          await api.setToken(canvasId, patch.name, {
            ...(patch.theme ? { themes: { [patch.theme]: patch.value } } : { value: patch.value }),
          })
          setLastTelemetry({ lastEditedPath: 'design-system/tokens.css', lastEditedAt: Date.now() })
          onNotice?.(`Updated token ${patch.name}`)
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
          onNotice?.(`Applied plugin batch patch on ${patch.artifactId}`)
          break
        }
        case 'set-artboard-position': {
          const res = await api.patchLayout({ frameId: patch.frameId, x: patch.x, y: patch.y })
          useStore.getState().patchLayoutLocal(res.frames)
          break
        }
        case 'focus-artifact':
          useStore.getState().select(patch.artifactId)
          useStore.getState().requestFlyTo(patch.artifactId)
          break
        case 'render-stage-overlay':
          setStageOverlaySvg(sanitizeOverlaySvg(patch.svg))
          break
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
        case 'fetch-local':
          await api.pluginFetch({ url: patch.url, ...(patch.method ? { method: patch.method } : {}) })
          break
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
        void executeBridgeAction(data.action, data.payload ?? {})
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
        void handlePatch(data.patch).catch((err: unknown) => {
          onNotice?.(errorMessage(err, 'Plugin patch failed'))
        })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [canvasId, onNotice, open, setLastTelemetry, setMissingTokenModalOpen, setStageOverlaySvg])

  async function handleReloadPlugins(): Promise<void> {
    bundleCacheRef.current.clear()
    getGate().reset()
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

  if (!open) return null

  const activeError = activePlugin
    ? activePlugin.ok
      ? runtimeErrors[activePlugin.id]
      : (activePlugin.error ?? 'Build failed')
    : undefined

  return (
    <>
      <aside
        data-plugin-dock="right-sidebar"
        className="pointer-events-auto fixed top-14 right-3 bottom-3 z-30 flex w-84 max-w-[calc(100vw-24px)] flex-col rounded-panel border border-line-soft bg-surface shadow-pop"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line-soft px-3 py-2">
          <div className="flex items-center gap-1.5">
            <Plug className="size-3.5 shrink-0 text-ink-soft" />
            <span className="text-caption font-semibold text-ink">Studio Dock</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="bare"
              size="icon-sm"
              title="Plugin settings"
              aria-label="Plugin settings"
              onClick={() => setPluginSettingsOpen(true)}
            >
              <Settings2 className="size-3.5" />
            </Button>
            <Button
              variant="bare"
              size="icon-sm"
              title="Reload plugins"
              aria-label="Reload plugins"
              onClick={() => void handleReloadPlugins()}
            >
              <RefreshCw className="size-3.5" />
            </Button>
            <Button
              variant="bare"
              size="icon-sm"
              title="Close plugin dock"
              aria-label="Close plugin dock"
              onClick={() => setOpen(false)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1 border-b border-line-soft px-2.5 py-2">
          {enabledPlugins.map((p) => {
            const selected = activePlugin?.id === p.id
            const hasErr = !p.ok || Boolean(runtimeErrors[p.id])
            return (
              <Button
                key={p.id}
                variant={selected ? 'primary' : 'bare'}
                size="sm"
                className={cn('h-7 shrink-0 gap-1 px-2 text-caption', !selected && hasErr && 'text-accent-ink')}
                onClick={() => {
                  setSelectedPluginId(p.id)
                }}
              >
                <span>{p.name}</span>
                {hasErr && <AlertTriangle className="size-3 text-accent-ink" />}
              </Button>
            )
          })}
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2">
          {!activePlugin ? (
            <div className="grid flex-1 place-items-center p-4 text-center text-body text-ink-faint">
              No active plugins enabled. Click the gear icon to enable Studio Tools.
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              {activeError && (
                <div className="flex items-center justify-between gap-2 rounded-control border border-line-soft bg-sub px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge tone="admin" shape="tag">
                      Error
                    </Badge>
                    <span className="truncate font-mono text-caption text-accent-ink">{activeError}</span>
                  </div>
                  <Button
                    variant="default"
                    size="sm"
                    className="shrink-0 gap-1.5"
                    onClick={() => void handleRepairWithAgent(activePlugin.id)}
                  >
                    <Wrench className="size-3.5" />
                    Repair
                  </Button>
                </div>
              )}

              {enabledPlugins.map((p) =>
                p.ok ? (
                  <iframe
                    key={`${p.id}:${pluginsTick}:${bundleEpoch}`}
                    ref={(el) => {
                      if (el) {
                        iframeRefs.current.set(p.id, el)
                      } else {
                        iframeRefs.current.delete(p.id)
                      }
                    }}
                    title={p.name}
                    sandbox="allow-scripts"
                    srcDoc={buildSandboxSrcDoc(p.id)}
                    className={cn(
                      'min-h-0 w-full flex-1 rounded-control border border-line-soft bg-paper',
                      activePlugin.id !== p.id && 'hidden',
                    )}
                    onLoad={() => {
                      void loadFrameBundle(p.id)
                    }}
                  />
                ) : null,
              )}
            </div>
          )}
        </div>
      </aside>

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
