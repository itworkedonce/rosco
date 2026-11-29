import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Eye, GitBranch, Layers, Plug, Radio, Save } from 'lucide-react'
import type { DesignToken } from '../../shared/designTokens'
import { api, errorMessage } from '../lib/api'
import { useStore } from '../lib/store'
import { cn } from '@/lib/utils'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Tooltip } from './ui/tooltip'

export function SessionHeaderControls({ onNotice }: { onNotice?: (text: string) => void }) {
  const session = useStore((s) => s.session)
  const tokenDiff = useStore((s) => s.tokenDiff)
  const missingTokens = useStore((s) => s.missingTokens)
  const compareBaseline = useStore((s) => s.compareBaseline)
  const pluginDockOpen = useStore((s) => s.pluginDockOpen)
  const tokenTick = useStore((s) => s.tokenTick)
  const workspaceRoot = useStore((s) => s.workspace?.workspaceRoot ?? '')

  const setSession = useStore((s) => s.setSession)
  const setTokenDiff = useStore((s) => s.setTokenDiff)
  const setMissingTokens = useStore((s) => s.setMissingTokens)
  const setCompareBaseline = useStore((s) => s.setCompareBaseline)
  const setMissingTokenModalOpen = useStore((s) => s.setMissingTokenModalOpen)
  const setPluginDockOpen = useStore((s) => s.setPluginDockOpen)

  const [open, setOpen] = useState(false)
  const [branchDraft, setBranchDraft] = useState('')
  const [busy, setBusy] = useState(false)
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

  async function handleCreateBranch(useWorktree: boolean): Promise<void> {
    const clean = branchDraft.trim()
    if (!clean || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.createParallelSession({ name: clean, useWorktree })
      setSession(res.session)
      setBranchDraft('')
      setOpen(false)
      onNotice?.(`Switched to ${useWorktree ? 'worktree' : 'branch'} ${res.session.branch ?? clean}`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to create parallel session'))
    } finally {
      setBusy(false)
    }
  }

  async function handleSwitchBranch(branch: string): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.switchSession({ branch })
      setSession(res.session)
      setOpen(false)
      onNotice?.(`Switched to branch ${branch}`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to switch branch'))
    } finally {
      setBusy(false)
    }
  }

  async function handleCheckpoint(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.checkpointSession('checkpoint: studio session')
      setSession(res.session)
      onNotice?.(res.checkpoint.committed ? `Committed ${res.checkpoint.sha ?? ''}` : res.checkpoint.message)
    } catch (err) {
      setError(errorMessage(err, 'Checkpoint commit failed'))
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateLiveRoom(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.createLiveSession()
      setSession(res.session)
      onNotice?.(`Started encrypted live room ${res.roomId}`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to create live room'))
    } finally {
      setBusy(false)
    }
  }

  const sessionLabel =
    session?.mode === 'live' && session.roomId ? `Live: ${session.roomId}` : session?.branch ? session.branch : 'Local'
  const diffLabel = tokenDiff?.summary ?? 'Tokens: +0 new · 0 edited'
  const hasTokenChanges = (tokenDiff?.added.length ?? 0) > 0 || (tokenDiff?.edited.length ?? 0) > 0

  return (
    <div className="flex items-center gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) setError(null)
        }}
      >
        <Tooltip label="Parallel Git sessions, live Yjs rooms & checkpoints" side="bottom">
          <PopoverTrigger asChild>
            <Button
              variant="bare"
              size="sm"
              className="h-7 gap-1.5 rounded-control px-2 text-body font-medium text-ink"
            >
              {session?.mode === 'live' ? (
                <Radio className="size-3.5 text-success-ink" />
              ) : (
                <GitBranch className="size-3.5 text-ink-soft" />
              )}
              <span className="max-w-28 truncate">{sessionLabel}</span>
              <span className="max-w-40 truncate font-normal text-ink-faint max-xl:hidden">{diffLabel}</span>
            </Button>
          </PopoverTrigger>
        </Tooltip>

        <PopoverContent align="start" className="w-80 border border-line-soft p-3">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <span className="text-caption font-semibold text-ink">Session Engine</span>
                <span className="text-micro text-ink-faint">{diffLabel}</span>
              </div>
              <Badge tone={session?.mode === 'live' ? 'success' : 'outline'} shape="tag">
                {session?.mode ?? 'local'}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="default"
                size="sm"
                className="gap-1.5"
                disabled={busy || !session?.isGitRepo}
                onClick={() => void handleCheckpoint()}
              >
                <Save className="size-3.5" />
                Checkpoint
              </Button>
              <Button
                variant="default"
                size="sm"
                className="gap-1.5"
                disabled={busy}
                onClick={() => void handleCreateLiveRoom()}
              >
                <Radio className="size-3.5" />
                Live Room
              </Button>
            </div>

            {session?.isGitRepo && (
              <div className="flex flex-col gap-1.5 border-t border-line-soft pt-2.5">
                <span className="text-label font-medium text-ink-soft">New parallel branch / worktree</span>
                <div className="flex items-center gap-1.5">
                  <Input
                    variant="mono"
                    inputSize="sm"
                    placeholder="feat/new-look"
                    value={branchDraft}
                    disabled={busy}
                    onChange={(e) => setBranchDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleCreateBranch(false)
                      }
                    }}
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busy || !branchDraft.trim()}
                    onClick={() => void handleCreateBranch(false)}
                  >
                    Branch
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={busy || !branchDraft.trim()}
                    onClick={() => void handleCreateBranch(true)}
                  >
                    Worktree
                  </Button>
                </div>

                {session.branches.length > 0 && (
                  <div className="mt-1 flex max-h-32 flex-col gap-0.5 overflow-y-auto">
                    {session.branches.map((branchName) => {
                      const active = branchName === session.branch
                      return (
                        <Button
                          key={branchName}
                          variant="bare"
                          size="sm"
                          disabled={busy}
                          className={cn(
                            'h-auto w-full justify-between rounded-row px-2 py-1 text-left font-normal',
                            active && 'bg-sub font-medium text-ink',
                          )}
                          onClick={() => void handleSwitchBranch(branchName)}
                        >
                          <span className="truncate font-mono text-caption">{branchName}</span>
                          {active && <Check className="size-3.5 shrink-0 text-ink-soft" />}
                        </Button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {error && <p className="text-micro text-accent-ink">{error}</p>}
          </div>
        </PopoverContent>
      </Popover>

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
            <span className="max-lg:hidden">Baseline</span>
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

      <Tooltip label="Toggle single-file Plugin Dock" side="bottom">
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
    </div>
  )
}
