import { useState } from 'react'
import { Check, ChevronDown, FolderOpen, RotateCcw, Sparkles } from 'lucide-react'
import { api, errorMessage } from '../lib/api'
import { useStore } from '../lib/store'
import { cn } from '@/lib/utils'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Tooltip } from './ui/tooltip'

export function WorkspaceSwitcher({ onNotice }: { onNotice?: (text: string) => void }) {
  const workspace = useStore((s) => s.workspace)
  const setWorkspace = useStore((s) => s.setWorkspace)
  const setAiUndo = useStore((s) => s.setAiUndo)
  const [open, setOpen] = useState(false)
  const [pathDraft, setPathDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function refreshWorkspace(): Promise<void> {
    const info = await api.getLocalWorkspace()
    setWorkspace({
      workspaceRoot: info.workspaceRoot,
      name: info.name,
      readiness: info.readiness,
      recent: info.recent,
    })
    setAiUndo(info.aiUndo)
  }

  async function handleSwitch(targetPath: string): Promise<void> {
    const clean = targetPath.trim()
    if (!clean || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.switchWorkspace(clean)
      setWorkspace(res.workspace)
      setAiUndo(res.aiUndo)
      setOpen(false)
      onNotice?.(`Opened workspace ${res.workspace.name}`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to switch workspace'))
    } finally {
      setBusy(false)
    }
  }

  async function handleInitStarter(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.initWorkspace()
      setWorkspace(res.workspace)
      setAiUndo(res.aiUndo)
      setOpen(false)
      onNotice?.(`Initialized starter design system (${res.createdFiles.length} files)`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to initialize starter workspace'))
    } finally {
      setBusy(false)
    }
  }

  const label = workspace?.name || 'Workspace'
  const needsInit = workspace?.readiness.needsInit === true

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setError(null)
          setPathDraft(workspace?.workspaceRoot ?? '')
          void refreshWorkspace().catch(() => {})
        }
      }}
    >
      <Tooltip label={workspace?.workspaceRoot ?? 'Switch local workspace'} side="bottom" align="start">
        <PopoverTrigger asChild>
          <Button variant="bare" size="sm" className="h-7 gap-1.5 rounded-control px-2 text-body font-medium text-ink">
            <FolderOpen className="size-3.5 text-ink-soft" />
            <span className="max-w-36 truncate">{label}</span>
            {needsInit && (
              <Badge tone="accent" shape="tag">
                Empty
              </Badge>
            )}
            <ChevronDown className="size-3 text-ink-faint" />
          </Button>
        </PopoverTrigger>
      </Tooltip>

      <PopoverContent align="start" className="w-80 border border-line-soft p-3">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">Active workspace</span>
              {needsInit && (
                <Badge tone="accent" shape="tag">
                  Needs starter
                </Badge>
              )}
            </div>
            <p className="truncate font-mono text-micro text-ink-faint" title={workspace?.workspaceRoot}>
              {workspace?.workspaceRoot ?? 'Loading…'}
            </p>
          </div>

          {needsInit && (
            <Button
              variant="primary"
              size="sm"
              className="w-full justify-center gap-1.5"
              disabled={busy}
              onClick={() => void handleInitStarter()}
            >
              <Sparkles className="size-3.5" />
              Initialize Starter
            </Button>
          )}

          <div className="flex flex-col gap-1.5 border-t border-line-soft pt-2.5">
            <span className="text-label font-medium text-ink-soft">Open folder by path</span>
            <div className="flex items-center gap-1.5">
              <Input
                variant="mono"
                inputSize="sm"
                placeholder="/path/to/project"
                value={pathDraft}
                disabled={busy}
                onChange={(e) => setPathDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleSwitch(pathDraft)
                  }
                }}
              />
              <Button
                variant="default"
                size="sm"
                disabled={busy || !pathDraft.trim()}
                onClick={() => void handleSwitch(pathDraft)}
              >
                Open
              </Button>
            </div>
            {error && <p className="text-micro text-accent-ink">{error}</p>}
          </div>

          {(workspace?.recent.length ?? 0) > 0 && (
            <div className="flex flex-col gap-1 border-t border-line-soft pt-2.5">
              <span className="text-label font-medium text-ink-soft">Recent workspaces</span>
              <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
                {workspace!.recent.map((entry) => {
                  const active = entry.path === workspace?.workspaceRoot
                  return (
                    <Button
                      key={entry.path}
                      variant="bare"
                      size="sm"
                      disabled={busy}
                      className={cn(
                        'h-auto w-full justify-between gap-2 rounded-row px-2 py-1.5 text-left font-normal',
                        active && 'bg-sub font-medium text-ink',
                      )}
                      title={entry.path}
                      onClick={() => void handleSwitch(entry.path)}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-label text-ink">{entry.name}</span>
                        <span className="truncate font-mono text-micro text-ink-faint">{entry.path}</span>
                      </span>
                      {active && <Check className="size-3.5 shrink-0 text-ink-soft" />}
                    </Button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function AiUndoButton({ onNotice }: { onNotice?: (text: string) => void }) {
  const aiUndo = useStore((s) => s.aiUndo)
  const setAiUndo = useStore((s) => s.setAiUndo)
  const [busy, setBusy] = useState(false)

  if (aiUndo.count === 0 || !aiUndo.latest) return null
  const latest = aiUndo.latest

  async function handleRevert(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      const res = await api.undoAiEdit()
      setAiUndo(res.aiUndo)
      if (res.ok && res.revertedIntent) {
        onNotice?.(`Reverted AI edit: ${res.revertedIntent} (${res.durationMs.toFixed(2)} ms)`)
      }
    } catch (err) {
      onNotice?.(errorMessage(err, 'Failed to revert AI edit'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Tooltip label={`Revert AI edit: ${latest.intent}`} side="bottom">
      <Button
        variant="bare"
        size="sm"
        disabled={busy}
        className="h-7 gap-1.5 rounded-control px-2 text-body font-medium text-ink"
        onClick={() => void handleRevert()}
      >
        <RotateCcw className="size-3.5 text-accent-ink" />
        <span>Revert AI Edit</span>
        <span className="max-w-36 truncate font-normal text-ink-faint">{latest.intent}</span>
        {aiUndo.count > 1 && (
          <Badge tone="outline" shape="tag">
            {aiUndo.count}
          </Badge>
        )}
      </Button>
    </Tooltip>
  )
}

export function EmptyWorkspaceStarter({ onNotice }: { onNotice?: (text: string) => void }) {
  const workspace = useStore((s) => s.workspace)
  const setWorkspace = useStore((s) => s.setWorkspace)
  const setAiUndo = useStore((s) => s.setAiUndo)
  const frameCount = useStore((s) => s.canvas?.frames.length ?? 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!workspace?.readiness.needsInit || frameCount > 0) return null

  async function handleInit(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.initWorkspace()
      setWorkspace(res.workspace)
      setAiUndo(res.aiUndo)
      onNotice?.(`Initialized starter design system (${res.createdFiles.length} files)`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to initialize starter files'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-20 grid place-items-center p-6">
      <div className="pointer-events-auto flex w-full max-w-md flex-col gap-3 rounded-card border border-line-soft bg-surface p-5 shadow-pop">
        <div className="flex items-center gap-2">
          <FolderOpen className="size-4 text-ink-soft" />
          <h2 className="text-lead font-semibold text-ink">Empty design workspace</h2>
        </div>
        <p className="text-body text-ink-soft">
          <span className="font-mono text-caption text-ink">{workspace.workspaceRoot}</span> has no{' '}
          <span className="font-mono text-caption">tokens.css</span> or HTML5 artboards yet.
        </p>
        {error && <p className="text-caption text-accent-ink">{error}</p>}
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="primary" size="md" disabled={busy} className="gap-1.5" onClick={() => void handleInit()}>
            <Sparkles className="size-3.5" />
            Initialize Starter Design System
          </Button>
        </div>
      </div>
    </div>
  )
}
