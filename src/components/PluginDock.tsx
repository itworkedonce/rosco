import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Plug, RefreshCw, Wrench, X } from 'lucide-react'
import type { PluginContext, PluginPatch } from '../../packages/plugin-contract/plugin-contract'
import { api, errorMessage } from '../lib/api'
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
  body { margin: 0; padding: 10px; font-family: system-ui, sans-serif; font-size: 12px; color: #111; background: transparent; }
  button { font: inherit; }
</style>
</head>
<body>
<div id="plugin-root">Loading plugin…</div>
<script type="module">
  const pluginId = ${safeId};
  let loadedPlugin = null;
  let blobUrl = null;
  const root = document.getElementById('plugin-root');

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
    try {
      if (msg.type === 'load' && typeof msg.code === 'string') {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        blobUrl = URL.createObjectURL(new Blob([msg.code], { type: 'application/javascript' }));
        const mod = await import(blobUrl);
        loadedPlugin = mod.default || mod.plugin || mod;
      }
      if (loadedPlugin && typeof loadedPlugin.panel === 'function' && msg.ctx) {
        const rendered = loadedPlugin.panel(msg.ctx);
        const html = typeof rendered === 'string' ? rendered : (rendered && rendered.html) || '';
        root.innerHTML = html;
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

export function PluginDock({ canvasId, onNotice }: { canvasId: string; onNotice?: (text: string) => void }) {
  const open = useStore((s) => s.pluginDockOpen)
  const setOpen = useStore((s) => s.setPluginDockOpen)
  const plugins = useStore((s) => s.plugins)
  const setPlugins = useStore((s) => s.setPlugins)
  const canvas = useStore((s) => s.canvas)
  const selectedId = useStore((s) => s.selectedId)
  const selectedIds = useStore((s) => s.selectedIds)
  const selectedElements = useStore((s) => s.selectedElements)
  const tokenDiff = useStore((s) => s.tokenDiff)
  const missingTokens = useStore((s) => s.missingTokens)
  const session = useStore((s) => s.session)
  const workspaceRoot = useStore((s) => s.workspace?.workspaceRoot ?? '')
  const setMissingTokenModalOpen = useStore((s) => s.setMissingTokenModalOpen)

  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null)
  const [runtimeErrors, setRuntimeErrors] = useState<Record<string, string>>({})
  const [repairContext, setRepairContext] = useState<{
    id: string
    name: string
    error: string
    prompt: string
  } | null>(null)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const loadedBundlePluginRef = useRef<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void api
      .listPlugins()
      .then((res) => {
        if (cancelled) return
        setPlugins(res.plugins)
      })
      .catch(() => {
        /* ignore plugin list error */
      })
    return () => {
      cancelled = true
    }
  }, [open, workspaceRoot, setPlugins])

  const activePlugin = useMemo(() => {
    if (plugins.length === 0) return null
    return plugins.find((p) => p.id === selectedPluginId) ?? plugins[0]!
  }, [plugins, selectedPluginId])

  const pluginContext: PluginContext = useMemo(
    () => ({
      selection: {
        frameId: selectedId,
        frameIds: selectedIds,
        nodeIds: selectedElements,
      },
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
        width: f.width,
        height: f.height,
      })),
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
      session: {
        mode: session?.mode ?? 'local',
        branch: session?.branch ?? null,
        roomId: session?.roomId ?? null,
        peerCount: session?.peerCount ?? 0,
        lastCheckpointAt: session?.lastCheckpointAt ?? null,
      },
    }),
    [canvas?.frames, canvas?.tokens, missingTokens, selectedElements, selectedId, selectedIds, session, tokenDiff],
  )

  useEffect(() => {
    if (!open || !activePlugin || !activePlugin.ok) return
    const targetId = activePlugin.id
    let cancelled = false

    const postToFrame = async () => {
      const win = iframeRef.current?.contentWindow
      if (!win) return
      if (loadedBundlePluginRef.current !== targetId) {
        const res = await fetch(`/api/plugins/${encodeURIComponent(targetId)}/bundle.js`)
        if (!res.ok) {
          throw new Error(`Failed to fetch plugin bundle (${res.status})`)
        }
        const code = await res.text()
        if (cancelled) return
        loadedBundlePluginRef.current = targetId
        win.postMessage({ target: 'sc-plugin-frame', pluginId: targetId, type: 'load', code, ctx: pluginContext }, '*')
      } else {
        win.postMessage({ target: 'sc-plugin-frame', pluginId: targetId, type: 'render', ctx: pluginContext }, '*')
      }
    }

    void postToFrame().catch((err: unknown) => {
      if (cancelled) return
      setRuntimeErrors((prev) => ({
        ...prev,
        [targetId]: err instanceof Error ? err.message : String(err),
      }))
    })

    return () => {
      cancelled = true
    }
  }, [activePlugin, open, pluginContext])

  useEffect(() => {
    if (!open) return
    const handlePatch = async (patch: PluginPatch): Promise<void> => {
      switch (patch.type) {
        case 'update-token':
          await api.setToken(canvasId, patch.name, {
            ...(patch.theme ? { themes: { [patch.theme]: patch.value } } : { value: patch.value }),
          })
          onNotice?.(`Updated token ${patch.name}`)
          break
        case 'batch-patch':
          await api.batchPatch(patch.artifactId, patch.operations, patch.intent)
          onNotice?.(`Applied plugin batch patch on ${patch.artifactId}`)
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
      } else if (data.type === 'patch' && data.patch) {
        void handlePatch(data.patch).catch((err: unknown) => {
          onNotice?.(errorMessage(err, 'Plugin patch failed'))
        })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [canvasId, onNotice, open, setMissingTokenModalOpen])

  async function handleReloadPlugins(): Promise<void> {
    loadedBundlePluginRef.current = null
    setRuntimeErrors({})
    try {
      const res = await api.reloadPlugins()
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
      <div className="pointer-events-auto fixed bottom-4 left-1/2 z-30 flex w-[min(640px,calc(100vw-32px))] -translate-x-1/2 flex-col rounded-panel border border-line-soft bg-surface shadow-pop">
        <div className="flex items-center justify-between gap-2 border-b border-line-soft px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
            <Plug className="size-3.5 shrink-0 text-ink-soft" />
            {plugins.map((p) => {
              const selected = activePlugin?.id === p.id
              const hasErr = !p.ok || Boolean(runtimeErrors[p.id])
              return (
                <Button
                  key={p.id}
                  variant={selected ? 'primary' : 'bare'}
                  size="sm"
                  className={cn('h-7 shrink-0 gap-1.5 px-2.5 text-caption', !selected && hasErr && 'text-accent-ink')}
                  onClick={() => {
                    loadedBundlePluginRef.current = null
                    setSelectedPluginId(p.id)
                  }}
                >
                  <span>{p.name}</span>
                  {hasErr && <AlertTriangle className="size-3 text-accent-ink" />}
                </Button>
              )
            })}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="bare" size="icon-sm" title="Reload plugins" onClick={() => void handleReloadPlugins()}>
              <RefreshCw className="size-3.5" />
            </Button>
            <Button variant="bare" size="icon-sm" title="Close plugin dock" onClick={() => setOpen(false)}>
              <X className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex min-h-40 max-h-64 flex-col overflow-hidden p-2">
          {!activePlugin ? (
            <div className="grid flex-1 place-items-center text-body text-ink-faint">
              No plugins found in .canvas/plugins/.
            </div>
          ) : (
            <div className="flex flex-1 flex-col gap-2">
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
                    Repair with Agent
                  </Button>
                </div>
              )}

              {activePlugin.ok && (
                <iframe
                  ref={iframeRef}
                  key={activePlugin.id}
                  title={activePlugin.name}
                  sandbox="allow-scripts"
                  srcDoc={buildSandboxSrcDoc(activePlugin.id)}
                  className="h-48 w-full rounded-control border border-line-soft bg-paper"
                  onLoad={() => {
                    loadedBundlePluginRef.current = null
                    void fetch(`/api/plugins/${encodeURIComponent(activePlugin.id)}/bundle.js`)
                      .then((r) => r.text())
                      .then((code) => {
                        loadedBundlePluginRef.current = activePlugin.id
                        iframeRef.current?.contentWindow?.postMessage(
                          {
                            target: 'sc-plugin-frame',
                            pluginId: activePlugin.id,
                            type: 'load',
                            code,
                            ctx: pluginContext,
                          },
                          '*',
                        )
                      })
                      .catch((err: unknown) => {
                        setRuntimeErrors((prev) => ({
                          ...prev,
                          [activePlugin.id]: err instanceof Error ? err.message : String(err),
                        }))
                      })
                  }}
                />
              )}
            </div>
          )}
        </div>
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
