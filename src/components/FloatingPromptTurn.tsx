import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Camera,
  Checkmark as Check,
  ChevronLeft,
  ChevronRight,
  ColorPalette as Paintbrush,
  Tools as Wrench,
  Undo as RotateCcw,
  View as Eye,
  ViewOff as EyeOff,
} from '@carbon/icons-react'
import { api } from '../lib/api'
import { showFrameHtml } from '../lib/frameCompose'
import {
  captureTurnBaseline,
  discardFloatingTurn,
  saveFloatingTurn,
  stepFloatingTurnTo,
  type TurnBaseline,
} from '../lib/history'
import { useT } from '../lib/i18n'
import { MOD_KEY, pressedKey } from '../lib/keys'
import {
  applyCopilotProposal,
  applyCopilotTokenProposal,
  applyCopilotToolCallsProposal,
  applyCopilotUiThemeProposal,
  cancelLocalCopilotPrompt,
  revertCopilotUiThemeProposal,
  useLocalCopilot,
  type CopilotMessage,
} from '../lib/localCopilot'
import {
  autosize,
  clip,
  resolvePromptRoute,
  sendPrompt,
  setComposerSendState,
  useScopeChip,
  type PromptTarget,
} from '../lib/promptComposer'
import { useStore } from '../lib/store'
import { applyUiThemeCss, getUiThemeSnapshot, type UiThemeSnapshot } from '../lib/uiTheme'
import { exceedsCardTargetLimit, MAX_CARD_TARGETS } from '../../shared/cardScope'
import type { DesignToken } from '../../shared/designTokens'
import { FloatingTurnPortal } from './CopilotOverlay'
import { cn } from '@/lib/utils'
import { LayerKindIcon } from './LayerKindIcon'
import { PromptTargetToggle } from './PromptTargetToggle'
import { Button } from './ui/button'
import { ArrowUpIcon, FrameIcon, XIcon } from './ui/icons'
import { Note } from './ui/note'
import { Textarea } from './ui/textarea'

/** Stay-open floating prompt turn opened via Ctrl+A / Cmd+A on the canvas. */
export function FloatingPromptTurn({
  canvasId,
  open,
  onClose,
}: {
  canvasId: string
  open: boolean
  onClose: () => void
}) {
  const working = useStore((s) => s.composerSend?.canvasId === canvasId && s.composerSend.status === 'busy')
  return (
    <FloatingTurnPortal open={open} working={working} ariaLabel="Floating prompt turn">
      <FloatingPromptTurnBody canvasId={canvasId} open={open} onClose={onClose} />
    </FloatingTurnPortal>
  )
}

interface TurnIteration {
  prompt: string
  target: PromptTarget
  summary: string
  usedScreenshot?: boolean
  assistantMessageId?: string
  aiUndoCount: number
  frames: Array<{ id: string; html: string }>
  tokens: DesignToken[]
  isBaseline?: boolean
}

function sameFrameIdSet(a: readonly { id: string }[], b: readonly { id: string }[]): boolean {
  if (a.length !== b.length) return false
  const ids = new Set(a.map((f) => f.id))
  if (ids.size !== b.length) return false
  return b.every((f) => ids.has(f.id))
}

function applyIterationPreviewLocal(iter: TurnIteration) {
  const store = useStore.getState()
  store.setFloatingPromptPreview(true)
  if (store.canvas) {
    store.setTokensLocal(iter.tokens, store.canvas.tokenThemes ?? [])
    store.bumpTokenTick()
  }
  const currentFrames = store.canvas?.frames ?? []
  const now = Date.now()
  for (const snap of iter.frames) {
    const cur = currentFrames.find((f) => f.id === snap.id)
    if (cur) {
      if (cur.html !== snap.html) {
        store.patchFrameLocal(snap.id, { html: snap.html, updatedAt: now })
      }
      void showFrameHtml(snap.id, snap.html)
    }
  }
}

function FloatingAppProposalActions({
  message,
  disabled,
  onPreviewStateChange,
}: {
  message: CopilotMessage
  disabled: boolean
  onPreviewStateChange: (restore: (() => void) | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const prePreviewRef = useRef<UiThemeSnapshot | null>(null)

  const stopPreview = useCallback(() => {
    const saved = prePreviewRef.current
    if (!saved) return
    prePreviewRef.current = null
    setPreviewing(false)
    onPreviewStateChange(null)
    applyUiThemeCss(saved.css, { updatedAt: saved.updatedAt })
  }, [onPreviewStateChange])

  useEffect(() => {
    return () => {
      stopPreview()
    }
  }, [stopPreview])

  if (message.uiThemeProposal) {
    const proposal = message.uiThemeProposal
    const label = proposal.reset ? 'Reset .canvas/ui-theme.css' : '.canvas/ui-theme.css'
    return (
      <div className="mt-1 flex flex-col gap-1 border-t border-[var(--ui-border-color)] pt-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="flex min-w-0 items-center gap-1 truncate font-mono text-micro text-ink">
            <Paintbrush className="size-2.5 flex-none text-brand" />
            <span className="truncate">{label}</span>
          </span>
          <span className="shrink-0 rounded-tag bg-brand/15 px-1.5 py-0.5 font-mono text-micro text-brand">
            {proposal.applied ? 'active' : previewing ? 'preview' : 'review'}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {!proposal.applied ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-2 text-micro text-ink-soft"
                disabled={disabled || busy}
                onClick={() => {
                  if (previewing) {
                    stopPreview()
                  } else {
                    const snapshot = getUiThemeSnapshot()
                    prePreviewRef.current = snapshot
                    setPreviewing(true)
                    onPreviewStateChange(stopPreview)
                    applyUiThemeCss(proposal.reset ? '' : proposal.css)
                  }
                }}
              >
                {previewing ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                <span>{previewing ? 'Stop' : 'Preview'}</span>
              </Button>
              <Button
                variant="primary"
                size="sm"
                className="h-6 flex-1 text-micro"
                disabled={disabled || busy}
                onClick={() => {
                  setBusy(true)
                  setError(null)
                  const savedCss = prePreviewRef.current?.css
                  prePreviewRef.current = null
                  setPreviewing(false)
                  onPreviewStateChange(null)
                  const targetProposal = savedCss !== undefined ? { ...proposal, previousCss: savedCss } : proposal
                  void applyCopilotUiThemeProposal(message.id, targetProposal)
                    .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Apply failed'))
                    .finally(() => setBusy(false))
                }}
              >
                {busy ? 'Applying…' : 'Apply Theme'}
              </Button>
            </>
          ) : (
            <Button
              variant="default"
              size="sm"
              className="h-6 flex-1 gap-1 text-micro"
              disabled={disabled || busy}
              onClick={() => {
                setBusy(true)
                setError(null)
                void revertCopilotUiThemeProposal(message.id, proposal)
                  .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Revert failed'))
                  .finally(() => setBusy(false))
              }}
            >
              <RotateCcw className="size-3" />
              <span>Revert Theme</span>
            </Button>
          )}
        </div>
        {error && <p className="text-micro text-accent-ink">{error}</p>}
      </div>
    )
  }

  if (message.toolCallsProposal) {
    const proposal = message.toolCallsProposal
    return (
      <div className="mt-1 flex flex-col gap-1 border-t border-[var(--ui-border-color)] pt-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="flex min-w-0 items-center gap-1 truncate font-mono text-micro text-ink">
            <Wrench className="size-2.5 flex-none text-brand" />
            <span className="truncate">{proposal.toolCalls.map((c) => c.tool).join(', ')}</span>
          </span>
          <span className="shrink-0 rounded-tag bg-brand/15 px-1.5 py-0.5 font-mono text-micro text-brand">
            {proposal.applied ? 'applied' : 'review'}
          </span>
        </div>
        {!proposal.applied && (
          <Button
            variant="primary"
            size="sm"
            className="h-6 w-full text-micro"
            disabled={disabled || busy}
            onClick={() => {
              setBusy(true)
              setError(null)
              void applyCopilotToolCallsProposal(message.id, proposal)
                .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Apply failed'))
                .finally(() => setBusy(false))
            }}
          >
            {busy ? 'Running…' : `Run ${proposal.toolCalls.length} Tool${proposal.toolCalls.length === 1 ? '' : 's'}`}
          </Button>
        )}
        {error && <p className="text-micro text-accent-ink">{error}</p>}
      </div>
    )
  }

  if (message.proposal && !message.proposal.applied) {
    const proposal = message.proposal
    return (
      <div className="mt-1 flex flex-col gap-1 border-t border-[var(--ui-border-color)] pt-1.5">
        <Button
          variant="primary"
          size="sm"
          className="h-6 w-full text-micro"
          disabled={disabled || busy}
          onClick={() => {
            setBusy(true)
            setError(null)
            void applyCopilotProposal(message.id, proposal)
              .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Apply failed'))
              .finally(() => setBusy(false))
          }}
        >
          {busy ? 'Applying…' : `Apply ${proposal.operations.length} Patch Op(s)`}
        </Button>
        {error && <p className="text-micro text-accent-ink">{error}</p>}
      </div>
    )
  }

  if (message.tokenProposal && !message.tokenProposal.applied) {
    const proposal = message.tokenProposal
    return (
      <div className="mt-1 flex flex-col gap-1 border-t border-[var(--ui-border-color)] pt-1.5">
        <Button
          variant="primary"
          size="sm"
          className="h-6 w-full text-micro"
          disabled={disabled || busy}
          onClick={() => {
            setBusy(true)
            setError(null)
            void applyCopilotTokenProposal(message.id, proposal)
              .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Apply failed'))
              .finally(() => setBusy(false))
          }}
        >
          {busy ? 'Applying…' : proposal.purgeTokens ? 'Purge Tokens' : 'Delete Tokens'}
        </Button>
        {error && <p className="text-micro text-accent-ink">{error}</p>}
      </div>
    )
  }

  return null
}

function FloatingPromptTurnBody({ canvasId, open, onClose }: { canvasId: string; open: boolean; onClose: () => void }) {
  const t = useT()
  const [text, setText] = useState('')
  const [target, setTarget] = useState<PromptTarget>('canvas')
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [phase, setPhase] = useState<'composing' | 'iterating'>('composing')
  const [history, setHistory] = useState<{ items: TurnIteration[]; index: number }>({
    items: [],
    index: -1,
  })
  const [turnError, setTurnError] = useState<string | null>(null)
  const [settling, setSettling] = useState(false)
  const baselineRef = useRef<TurnBaseline | null>(null)
  const restoreThemePreviewRef = useRef<(() => void) | null>(null)
  const wheelLockRef = useRef(0)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const chip = useScopeChip(dismissed)
  const send = useStore((s) => (s.composerSend?.canvasId === canvasId ? s.composerSend : null))
  const working = send?.status === 'busy'
  const busy = working || settling
  const effectiveTarget = resolvePromptRoute(text, target).target
  const currentIteration = history.index >= 0 ? (history.items[history.index] ?? null) : null
  const currentAssistantMessage = useLocalCopilot((s) =>
    currentIteration?.assistantMessageId
      ? (s.messages.find((m) => m.id === currentIteration.assistantMessageId) ?? null)
      : null,
  )

  const handlePreviewStateChange = useCallback((restore: (() => void) | null) => {
    restoreThemePreviewRef.current = restore
  }, [])

  useEffect(() => {
    if (!open) return
    baselineRef.current = captureTurnBaseline(canvasId)
    const id = window.requestAnimationFrame(() => inputRef.current?.focus())
    return () => window.cancelAnimationFrame(id)
  }, [open, canvasId])

  useLayoutEffect(() => {
    if (inputRef.current) autosize(inputRef.current)
  }, [text])

  const handleDiscard = useCallback(async () => {
    if (settling) return
    restoreThemePreviewRef.current?.()
    restoreThemePreviewRef.current = null
    if (busy) {
      cancelLocalCopilotPrompt()
      setComposerSendState(null)
    }
    setSettling(true)
    try {
      useStore.getState().setFloatingPromptPreview(false)
      if (baselineRef.current) await discardFloatingTurn(baselineRef.current)
    } finally {
      baselineRef.current = null
      setHistory({ items: [], index: -1 })
      setText('')
      setPhase('composing')
      setTurnError(null)
      setSettling(false)
      onClose()
    }
  }, [busy, onClose, settling])

  const handleSave = useCallback(async () => {
    if (busy) return
    restoreThemePreviewRef.current?.()
    restoreThemePreviewRef.current = null
    setSettling(true)
    try {
      useStore.getState().setFloatingPromptPreview(false)
      if (baselineRef.current) {
        const targetCount = currentIteration?.aiUndoCount
        await saveFloatingTurn(baselineRef.current, targetCount)
      }
    } finally {
      baselineRef.current = null
      setHistory({ items: [], index: -1 })
      setText('')
      setPhase('composing')
      setTurnError(null)
      setSettling(false)
      onClose()
    }
  }, [busy, currentIteration, onClose])

  useEffect(() => {
    if (!open) return
    const isMac = MOD_KEY === '⌘'
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const modMatch = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!e.repeat && !e.altKey && !e.shiftKey && modMatch && pressedKey(e) === 'a') {
        e.preventDefault()
        e.stopPropagation()
        void handleDiscard()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        void handleDiscard()
        return
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && phase === 'iterating') {
        e.preventDefault()
        e.stopPropagation()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, phase, handleDiscard, handleSave])

  async function handleSubmit() {
    const clean = text.trim()
    if (!clean || busy) return
    if (exceedsCardTargetLimit(chip?.scope)) {
      setTurnError(t('panels.promptTooManyTargets', { count: MAX_CARD_TARGETS }))
      return
    }
    setTurnError(null)
    useStore.getState().setFloatingPromptPreview(false)
    if (currentIteration && history.index < history.items.length - 1 && baselineRef.current) {
      await stepFloatingTurnTo(currentIteration.aiUndoCount, baselineRef.current.epoch)
    }
    const baselineTokens = useStore.getState().canvas?.tokens ?? []
    const result = await sendPrompt({
      canvasId,
      text: clean,
      target,
      files: [],
      scope: chip?.scope,
      scopeLabel: chip?.label,
      onOpenOverlay: () => undefined,
      preserveDraft: true,
      conciseTurn: true,
    })
    if (result) {
      const fresh = await api.getCanvas(canvasId).catch(() => null)
      const storeAfter = useStore.getState()
      const nextFrames = (fresh?.frames ?? storeAfter.canvas?.frames ?? []).map((f) => ({ id: f.id, html: f.html }))
      const nextTokens = [...(fresh?.tokens ?? storeAfter.canvas?.tokens ?? [])]
      const nextIter: TurnIteration = {
        prompt: clean,
        target: result.target,
        summary: result.summary,
        usedScreenshot: result.usedScreenshot,
        assistantMessageId: result.assistantMessageId,
        aiUndoCount: storeAfter.aiUndo.count,
        frames: nextFrames,
        tokens: nextTokens,
      }
      setHistory((cur) => {
        const seeded: TurnIteration[] =
          cur.items.length === 0 && baselineRef.current
            ? [
                {
                  prompt: 'Original (unedited)',
                  target: result.target,
                  summary: 'Original (unedited)',
                  aiUndoCount: baselineRef.current.aiUndoCount,
                  frames: baselineRef.current.frames,
                  tokens: [...baselineTokens],
                  isBaseline: true,
                },
              ]
            : cur.items
        const base = cur.index >= 0 && cur.index < seeded.length - 1 ? seeded.slice(0, cur.index + 1) : seeded
        const updated = [...base, nextIter]
        return { items: updated, index: updated.length - 1 }
      })
      setText('')
      setPhase('iterating')
      window.requestAnimationFrame(() => inputRef.current?.focus())
    } else {
      const errState = useStore.getState().composerSend
      if (errState?.canvasId === canvasId && errState.status === 'error') {
        setTurnError(errState.message)
      }
    }
  }

  async function handleStepIteration(nextIdx: number) {
    if (busy || nextIdx < 0 || nextIdx >= history.items.length) return
    const targetIter = history.items[nextIdx]
    if (!targetIter) return
    const currentFrames = useStore.getState().canvas?.frames ?? []
    const frameSetChanged = !sameFrameIdSet(currentFrames, targetIter.frames)

    if (frameSetChanged && baselineRef.current) {
      setSettling(true)
      try {
        useStore.getState().setFloatingPromptPreview(false)
        await stepFloatingTurnTo(targetIter.aiUndoCount, baselineRef.current.epoch)
        setHistory((cur) => ({ ...cur, index: nextIdx }))
      } finally {
        setSettling(false)
      }
      return
    }

    applyIterationPreviewLocal(targetIter)
    setHistory((cur) => ({ ...cur, index: nextIdx }))
  }

  return (
    <div className="flex flex-col">
      <div
        data-drag-handle=""
        className="flex cursor-grab items-center justify-between gap-1.5 border-b border-white/10 bg-code-bar px-2.5 py-1.5 select-none active:cursor-grabbing"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden
            className={cn(
              'size-1.5 flex-none',
              working ? 'animate-pulse bg-signal' : effectiveTarget === 'app' ? 'bg-signal' : 'bg-warning',
            )}
          />
          {chip ? (
            <span
              className="flex h-5 min-w-0 max-w-[165px] items-center gap-1 rounded-tag border border-white/15 bg-white/[0.07] px-1.5 font-mono text-micro text-code-ink"
              title={chip.label}
            >
              <span className="flex-none text-white/60">
                {chip.kind === 'frame' ? <FrameIcon className="size-3" /> : <LayerKindIcon kind={chip.kind} />}
              </span>
              <span className="truncate">{clip(chip.label || t('panels.promptElement'))}</span>
              <Button
                variant="bare"
                className="size-3.5 flex-none justify-center rounded-tag p-0 text-white/50 hover:bg-white/15 hover:text-white"
                aria-label="Clear scope"
                disabled={busy}
                onClick={() => setDismissed(JSON.stringify(chip.scope))}
              >
                <XIcon className="size-2.5" aria-hidden />
              </Button>
            </span>
          ) : (
            <span className="flex h-5 items-center rounded-tag border border-white/12 bg-white/[0.06] px-1.5 font-mono text-micro text-white/75">
              Canvas
            </span>
          )}
          <PromptTargetToggle
            compact
            tone="carbon"
            effectiveTarget={effectiveTarget}
            disabled={busy}
            onToggle={() => setTarget((cur) => (cur === 'canvas' ? 'app' : 'canvas'))}
          />
        </div>
        <Button
          variant="bare"
          size="icon-sm"
          className="size-5 rounded-tag text-white/55 hover:bg-white/12 hover:text-white"
          aria-label="Discard turn"
          onClick={() => void handleDiscard()}
        >
          <XIcon className="size-3" />
        </Button>
      </div>

      <div className="flex flex-col gap-2 px-3 py-2.5">
        {working ? (
          <span className="sr-only" role="status" aria-live="polite">
            Working on {chip ? clip(chip.label || t('panels.promptElement')) : 'canvas'}…
          </span>
        ) : (
          phase === 'iterating' &&
          currentIteration && (
            <div className="rounded-row border border-white/12 bg-white/[0.05] px-2.5 py-1.5 text-caption text-white/80">
              {currentIteration.isBaseline ? (
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex shrink-0 items-center rounded-tag border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-micro text-white/80">
                    original
                  </span>
                  <span className="truncate text-white/65">Unedited state</span>
                </div>
              ) : currentIteration.target === 'canvas' ? (
                <div className="flex items-start gap-1.5">
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <span className="inline-flex items-center rounded-tag bg-success-on-ink/15 px-1.5 py-0.5 font-mono text-micro text-success-on-ink">
                      @canvas
                    </span>
                    {currentIteration.usedScreenshot && (
                      <span
                        className="inline-flex items-center gap-1 rounded-tag bg-signal/15 px-1.5 py-0.5 font-mono text-micro text-signal"
                        title="Backend screenshot was captured during this turn"
                      >
                        <Camera className="size-2.5" />
                        <span>Screenshot</span>
                      </span>
                    )}
                  </div>
                  <span className="line-clamp-2 min-w-0 text-white/85">{currentIteration.summary}</span>
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="inline-flex items-center rounded-tag bg-signal/15 px-1.5 py-0.5 font-mono text-micro text-signal">
                      @app
                    </span>
                    {currentIteration.usedScreenshot && (
                      <span
                        className="inline-flex items-center gap-1 rounded-tag bg-signal/15 px-1.5 py-0.5 font-mono text-micro text-signal"
                        title="Backend screenshot was captured during this turn"
                      >
                        <Camera className="size-2.5" />
                        <span>Screenshot</span>
                      </span>
                    )}
                  </div>
                  <p className="line-clamp-2 leading-snug text-white/90">{currentIteration.summary}</p>
                  {currentAssistantMessage && (
                    <FloatingAppProposalActions
                      message={currentAssistantMessage}
                      disabled={busy}
                      onPreviewStateChange={handlePreviewStateChange}
                    />
                  )}
                </div>
              )}
            </div>
          )
        )}

        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void handleSubmit()
          }}
        >
          <Textarea
            ref={inputRef}
            variant="bare"
            rows={1}
            aria-label="Floating prompt input"
            placeholder={
              phase === 'iterating'
                ? 'Follow-up nudge…'
                : effectiveTarget === 'app'
                  ? 'Ask @app (review before apply)…'
                  : 'Prompt @canvas…'
            }
            className="min-h-[26px] flex-1 overflow-y-auto px-0.5 py-1 text-copy text-code-ink caret-warning placeholder:text-white/40 md:text-copy"
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
          />
          <Button
            variant="bare"
            size="icon-sm"
            className={cn(
              'size-7 shrink-0 rounded-row border transition-colors',
              busy
                ? 'border-signal/60 bg-signal/20 text-signal hover:bg-signal/30'
                : 'border-warning bg-warning text-code hover:bg-warning/90 disabled:border-white/15 disabled:bg-white/10 disabled:text-white/35 disabled:opacity-100',
            )}
            type={busy ? 'button' : 'submit'}
            aria-label={busy ? 'Cancel prompt' : 'Send prompt'}
            disabled={!busy && !text.trim()}
            onClick={
              busy
                ? () => {
                    cancelLocalCopilotPrompt()
                    setComposerSendState(null)
                  }
                : undefined
            }
          >
            {busy ? <XIcon className="size-3.5" /> : <ArrowUpIcon className="size-3.5" />}
          </Button>
        </form>

        {turnError && (
          <Note tone="error" size="sm" className="text-caption">
            {turnError}
          </Note>
        )}
      </div>

      {phase === 'iterating' && (
        <div className="flex items-center justify-between gap-1.5 border-t border-white/10 bg-code-bar px-2.5 py-1.5">
          <div
            className="flex items-center gap-0.5"
            title="Scroll up/down to step through versions"
            onWheel={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (busy || Math.abs(e.deltaY) < 4) return
              const now = performance.now()
              if (now - wheelLockRef.current < 90) return
              wheelLockRef.current = now
              void handleStepIteration(e.deltaY < 0 ? history.index - 1 : history.index + 1)
            }}
          >
            <Button
              variant="bare"
              size="icon-sm"
              className="size-6 rounded-tag border border-white/12 text-white/70 hover:bg-white/10 hover:text-white"
              aria-label="Previous iteration"
              title={history.index > 0 ? history.items[history.index - 1]?.prompt : 'Previous iteration'}
              disabled={busy || history.index <= 0}
              onClick={() => void handleStepIteration(history.index - 1)}
            >
              <ChevronLeft className="size-3.5" />
            </Button>
            <span className="min-w-[26px] text-center font-mono text-micro tabular-nums text-white/70">
              {history.index}/{Math.max(1, history.items.length - 1)}
            </span>
            <Button
              variant="bare"
              size="icon-sm"
              className="size-6 rounded-tag border border-white/12 text-white/70 hover:bg-white/10 hover:text-white"
              aria-label="Next iteration"
              title={
                history.index < history.items.length - 1 ? history.items[history.index + 1]?.prompt : 'Next iteration'
              }
              disabled={busy || history.index >= history.items.length - 1}
              onClick={() => void handleStepIteration(history.index + 1)}
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="bare"
              size="sm"
              className="h-6 gap-1 rounded-row border border-white/15 px-2 text-micro text-white/75 hover:bg-white/10 hover:text-white"
              disabled={settling}
              onClick={() => void handleDiscard()}
            >
              <RotateCcw className="size-3" />
              <span>Discard</span>
              <kbd className="font-mono text-micro text-white/45">Esc</kbd>
            </Button>
            <Button
              variant="bare"
              size="sm"
              className="h-6 gap-1 rounded-row border border-warning bg-warning px-2 text-micro font-medium text-code hover:bg-warning/90"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              <Check className="size-3" />
              <span>Save</span>
              <kbd className="font-mono text-micro opacity-75">⌘↩</kbd>
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
