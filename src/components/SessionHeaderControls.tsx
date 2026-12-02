import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, Eye, Layers, Plug, Radio, Sliders } from 'lucide-react'
import type { DesignToken } from '../../shared/designTokens'
import { exportRoomKey, generateRoomKey } from '../../shared/yjsCrypto'
import { api, errorMessage } from '../lib/api'
import { useStore } from '../lib/store'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { GearIcon } from './ui/icons'
import { Input } from './ui/input'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Tooltip } from './ui/tooltip'

export function SessionHeaderControls({ onNotice }: { onNotice?: (text: string) => void }) {
  const session = useStore((s) => s.session)
  const tokenDiff = useStore((s) => s.tokenDiff)
  const missingTokens = useStore((s) => s.missingTokens)
  const compareBaseline = useStore((s) => s.compareBaseline)
  const pluginDockOpen = useStore((s) => s.pluginDockOpen)
  const plugins = useStore((s) => s.plugins)
  const tokenTick = useStore((s) => s.tokenTick)
  const workspaceRoot = useStore((s) => s.workspace?.workspaceRoot ?? '')

  const setSession = useStore((s) => s.setSession)
  const setTokenDiff = useStore((s) => s.setTokenDiff)
  const setMissingTokens = useStore((s) => s.setMissingTokens)
  const setCompareBaseline = useStore((s) => s.setCompareBaseline)
  const setMissingTokenModalOpen = useStore((s) => s.setMissingTokenModalOpen)
  const setPluginDockOpen = useStore((s) => s.setPluginDockOpen)
  const openSettings = useStore((s) => s.openSettings)

  const [shareOpen, setShareOpen] = useState(false)
  const [shareUrl, setShareUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const savedActiveTokensRef = useRef<{ tokens: DesignToken[]; themes: string[] } | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([api.getSessionState(), api.getTokenDiff(), api.getMissingTokens()])
      .then(([sess, diff, missingRes]) => {
        if (cancelled) return
        setSession(sess)
        setTokenDiff(diff)
        setMissingTokens(missingRes.missing)
      })
      .catch(() => {
        /* ignore ambient session poll errors */
      })
    return () => {
      cancelled = true
    }
  }, [tokenTick, workspaceRoot, setMissingTokens, setSession, setTokenDiff])

  function beginCompareBaseline(): void {
    const state = useStore.getState()
    const canvas = state.canvas
    const diff = state.tokenDiff
    if (!canvas || !diff || diff.baselineTokens.length === 0) return
    savedActiveTokensRef.current = {
      tokens: canvas.tokens ?? [],
      themes: canvas.tokenThemes ?? [],
    }
    state.setTokensLocal(diff.baselineTokens, canvas.tokenThemes ?? [])
    setCompareBaseline(true)
  }

  function endCompareBaseline(): void {
    if (!useStore.getState().compareBaseline) return
    setCompareBaseline(false)
    const saved = savedActiveTokensRef.current
    savedActiveTokensRef.current = null
    if (saved) {
      useStore.getState().setTokensLocal(saved.tokens, saved.themes)
    }
  }

  async function handleStartEncryptedShare(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const [key, roomRes] = await Promise.all([generateRoomKey(), api.createLiveSession()])
      const exportedKey = await exportRoomKey(key)
      setSession(roomRes.session)
      const base = `${location.origin}${location.pathname}`
      const nextUrl = `${base}#room=${encodeURIComponent(roomRes.roomId)},${encodeURIComponent(exportedKey)}`
      setShareUrl(nextUrl)
      if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
        history.replaceState(null, '', `#room=${encodeURIComponent(roomRes.roomId)},${encodeURIComponent(exportedKey)}`)
      }
      onNotice?.(`Encrypted live room ready: ${roomRes.roomId}`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to create encrypted live room'))
    } finally {
      setBusy(false)
    }
  }

  async function handleCopyShareUrl(): Promise<void> {
    if (!shareUrl) return
    try {
      await navigator.clipboard.writeText(shareUrl)
      setCopied(true)
      onNotice?.('Copied encrypted room link')
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      onNotice?.('Copy failed')
    }
  }

  const diffLabel = tokenDiff?.summary ?? 'Tokens: +0 new · 0 edited'
  const hasTokenChanges = (tokenDiff?.added.length ?? 0) > 0 || (tokenDiff?.edited.length ?? 0) > 0
  const isLive = session?.mode === 'live' && Boolean(session.roomId)
  const hasCustomDockPlugins = plugins.some(
    (p) => p.enabled && ((p.zone ?? 'right') === 'left' || (p.zone ?? 'right') === 'right'),
  )

  return (
    <div className="flex items-center gap-1">
      <span className="max-w-44 truncate px-1.5 text-caption text-ink-faint max-xl:hidden">{diffLabel}</span>

      {hasTokenChanges && (
        <Tooltip label="Hold to compare baseline tokens" side="bottom">
          <Button
            variant={compareBaseline ? 'primary' : 'bare'}
            size="sm"
            className="h-7 gap-1 rounded-control px-2 text-caption"
            onPointerDown={beginCompareBaseline}
            onPointerUp={endCompareBaseline}
            onPointerLeave={endCompareBaseline}
            onPointerCancel={endCompareBaseline}
          >
            <Eye className="size-3.5" />
            <span className="max-lg:hidden">Compare</span>
          </Button>
        </Tooltip>
      )}

      {missingTokens.length > 0 && (
        <Tooltip label="Resolve unresolved var(--*) token references" side="bottom">
          <Button
            variant="bare"
            size="sm"
            className="h-7 gap-1 rounded-control px-2 text-caption text-accent-ink"
            onClick={() => setMissingTokenModalOpen(true)}
          >
            <AlertTriangle className="size-3.5" />
            <span>{missingTokens.length} missing</span>
          </Button>
        </Tooltip>
      )}

      <Popover
        open={shareOpen}
        onOpenChange={(next) => {
          setShareOpen(next)
          if (next) setError(null)
        }}
      >
        <Tooltip label="Start an end-to-end encrypted live session" side="bottom">
          <PopoverTrigger asChild>
            <Button
              variant="bare"
              size="sm"
              className="h-7 gap-1.5 rounded-control px-2 text-body font-medium text-ink"
            >
              <Radio className={isLive ? 'size-3.5 text-success-ink' : 'size-3.5 text-ink-soft'} />
              <span>Share</span>
            </Button>
          </PopoverTrigger>
        </Tooltip>

        <PopoverContent align="end" className="w-80 border border-line-soft p-3">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <span className="text-caption font-semibold text-ink">Live Encrypted Session</span>
                <span className="text-micro text-ink-faint">AES-256-GCM key stays in the URL #fragment</span>
              </div>
              <Badge tone={isLive ? 'success' : 'outline'} shape="tag">
                {isLive ? 'live' : 'ready'}
              </Badge>
            </div>

            {!shareUrl ? (
              <Button
                variant="primary"
                size="sm"
                className="w-full justify-center gap-1.5"
                disabled={busy}
                onClick={() => void handleStartEncryptedShare()}
              >
                <Radio className="size-3.5" />
                {busy ? 'Creating encrypted room…' : 'Create E2E Share Link'}
              </Button>
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1.5">
                  <Input readOnly variant="mono" inputSize="sm" value={shareUrl} aria-label="Encrypted room link" />
                  <Button
                    variant="default"
                    size="sm"
                    className="shrink-0 gap-1"
                    onClick={() => void handleCopyShareUrl()}
                  >
                    {copied ? <Check className="size-3.5 text-success-ink" /> : <Copy className="size-3.5" />}
                    <span>{copied ? 'Copied' : 'Copy Link'}</span>
                  </Button>
                </div>
                <Button
                  variant="bare"
                  size="sm"
                  disabled={busy}
                  className="self-start text-caption text-ink-soft"
                  onClick={() => void handleStartEncryptedShare()}
                >
                  Rotate room key
                </Button>
              </div>
            )}

            {error && <p className="text-micro text-accent-ink">{error}</p>}
          </div>
        </PopoverContent>
      </Popover>

      {hasCustomDockPlugins && (
        <Tooltip label="Toggle Custom Plugin Drawer" side="bottom">
          <Button
            variant={pluginDockOpen ? 'primary' : 'bare'}
            size="sm"
            className="h-7 gap-1 rounded-control px-2 text-caption"
            onClick={() => setPluginDockOpen(!pluginDockOpen)}
          >
            {pluginDockOpen ? <Layers className="size-3.5" /> : <Plug className="size-3.5" />}
            <span className="max-lg:hidden">Plugins</span>
          </Button>
        </Tooltip>
      )}

      <Tooltip label="Plugins" side="bottom">
        <Button
          variant="bare"
          size="sm"
          className="h-7 gap-1 rounded-control px-2 text-caption"
          aria-label="Plugin Settings"
          onClick={() => openSettings('plugins')}
        >
          <Sliders className="size-3.5" />
          <span className="max-lg:hidden">Plugins</span>
        </Button>
      </Tooltip>

      <Tooltip label="Settings" side="bottom">
        <Button variant="bare" size="icon-sm" aria-label="Settings" onClick={() => openSettings('general')}>
          <GearIcon className="size-3.5" />
        </Button>
      </Tooltip>
    </div>
  )
}
