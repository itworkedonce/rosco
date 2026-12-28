import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Eye, EyeOff, Paintbrush, RotateCcw, Sparkles, Trash2, Wrench, X } from 'lucide-react'
import { useCopilotSettings } from '../lib/copilotSettings'
import {
  applyCopilotProposal,
  applyCopilotTokenProposal,
  applyCopilotToolCallsProposal,
  applyCopilotUiThemeProposal,
  probeCopilotEndpoint,
  revertCopilotUiThemeProposal,
  undoCopilotAiEdit,
  useLocalCopilot,
  type CopilotEndpointStatus,
  type CopilotMessage,
} from '../lib/localCopilot'
import { useStore } from '../lib/store'
import { applyUiThemeCss, getUiThemeSnapshot, type UiThemeSnapshot } from '../lib/uiTheme'
import { Markdown } from './Markdown'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { DotMatrix } from './ui/dot-matrix'
import { cn } from '@/lib/utils'

function statusDotClass(status: CopilotEndpointStatus): string {
  switch (status) {
    case 'ready':
      return 'bg-success'
    case 'offline':
      return 'bg-accent-ink'
    case 'key-required':
      return 'bg-warning'
    case 'checking':
      return 'bg-brand animate-pulse'
    default:
      return 'bg-ink-faint'
  }
}

function statusLabel(status: CopilotEndpointStatus): string {
  switch (status) {
    case 'ready':
      return 'Ready'
    case 'offline':
      return 'Offline'
    case 'key-required':
      return 'API key required'
    case 'checking':
      return 'Checking…'
    default:
      return 'Click to check endpoint'
  }
}

interface OverlayPosition {
  right: number
  bottom: number
  width: number
  maxHeight: number
}

const VIEWPORT_MARGIN = 12

function computeAnchorPosition(anchor: HTMLElement | null): OverlayPosition {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  if (!anchor) {
    return {
      right: VIEWPORT_MARGIN,
      bottom: 84,
      width: Math.min(340, vw - VIEWPORT_MARGIN * 2),
      maxHeight: Math.min(420, vh - 120),
    }
  }
  const rect = anchor.getBoundingClientRect()
  const width = Math.min(Math.max(rect.width, 320), vw - VIEWPORT_MARGIN * 2)
  const right = Math.max(VIEWPORT_MARGIN, vw - rect.right)
  const bottom = Math.max(VIEWPORT_MARGIN, vh - rect.top + 8)
  const maxHeight = Math.max(180, Math.min(440, vh - bottom - VIEWPORT_MARGIN))
  return { right, bottom, width, maxHeight }
}

/** Transient floating overlay for Rosco `@app` responses and gated proposals,
 *  anchored to the unified PromptBar and portaled directly to `document.body`. */
export function CopilotOverlay({
  canvasId,
  open,
  anchorRef,
  onClose,
}: {
  canvasId: string
  open: boolean
  anchorRef: RefObject<HTMLDivElement | null>
  onClose: () => void
}) {
  const settings = useCopilotSettings()
  const messages = useLocalCopilot((s) => s.messages.filter((m) => m.canvasId === canvasId))
  const endpointStatus = useLocalCopilot((s) => s.endpointStatus)
  const latencyMs = useLocalCopilot((s) => s.latencyMs)
  const clearMessages = useLocalCopilot((s) => s.clearMessages)
  const aiUndoCount = useStore((s) => s.aiUndo.count)
  const listRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<OverlayPosition>(() => computeAnchorPosition(null))

  useLayoutEffect(() => {
    if (!open) return
    const update = () => setPos(computeAnchorPosition(anchorRef.current))
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, anchorRef])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const lastMessageLength = messages[messages.length - 1]?.text.length ?? 0

  useLayoutEffect(() => {
    if (!open) return
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [open, messages.length, lastMessageLength])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div
      data-slot="copilot-overlay"
      role="dialog"
      aria-label="Rosco"
      style={{
        right: `${pos.right}px`,
        bottom: `${pos.bottom}px`,
        width: `${pos.width}px`,
        maxHeight: `${pos.maxHeight}px`,
      }}
      className="fixed z-[70] flex flex-col overflow-hidden rounded-panel border border-[var(--ui-border-color)] bg-[var(--ui-surface-elevated,var(--surface))] text-body text-ink shadow-pop"
    >
      <div className="flex flex-none items-center justify-between gap-2 border-b border-[var(--ui-border-color)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="size-3.5 flex-none text-brand" />
          <span className="truncate text-caption font-medium text-ink">Rosco · {settings.model}</span>
          <Button
            variant="bare"
            size="sm"
            className="h-auto flex-none gap-1 rounded-tag px-1 py-0.5 text-micro text-ink-faint transition-colors hover:bg-paper-deep hover:text-ink"
            title={`${statusLabel(endpointStatus)} — click to check endpoint`}
            aria-label={`Rosco endpoint status: ${statusLabel(endpointStatus)}`}
            onClick={() => void probeCopilotEndpoint()}
          >
            <span className={cn('size-1.5 rounded-full', statusDotClass(endpointStatus))} />
            {latencyMs !== null && endpointStatus === 'ready' ? (
              <span className="font-mono">{latencyMs}ms</span>
            ) : endpointStatus === 'key-required' ? (
              <span>key</span>
            ) : endpointStatus === 'offline' ? (
              <span>offline</span>
            ) : null}
          </Button>
        </div>
        <div className="flex items-center gap-1">
          {aiUndoCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-1.5 text-caption text-ink-soft hover:text-ink"
              title="Revert last AI edit (< 1 ms)"
              onClick={() => void undoCopilotAiEdit()}
            >
              <RotateCcw className="size-3" />
              <span>Undo</span>
            </Button>
          )}
          {messages.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-caption text-ink-soft hover:text-ink"
              onClick={() => clearMessages(canvasId)}
            >
              Clear
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-6 rounded-full text-ink-faint hover:text-ink"
            aria-label="Close Rosco overlay"
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      <div
        ref={listRef}
        className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-3 py-2.5"
      >
        {messages.length === 0 ? (
          <p className="py-3 text-center text-caption text-ink-faint">
            Use <code className="font-mono">@app</code> (review before apply) to customize Rosco Studio (
            <code className="font-mono">.canvas/ui-theme.css</code>, plugins) or{' '}
            <code className="font-mono">@canvas</code> for instant artboard edits with{' '}
            <code className="font-mono">⌘Z</code> undo.
          </p>
        ) : (
          messages.map((msg) => <CopilotBubble key={msg.id} message={msg} />)
        )}
      </div>
    </div>,
    document.body,
  )
}

function formatDurationMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`
  if (ms >= 10) return `${Math.round(ms)}ms`
  return `${ms.toFixed(1)}ms`
}

export function CopilotBubble({ message }: { message: CopilotMessage }) {
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState<string | null>(null)
  const [themeBusy, setThemeBusy] = useState(false)
  const [themeError, setThemeError] = useState<string | null>(null)
  const [themePreviewing, setThemePreviewing] = useState(false)
  const prePreviewThemeRef = useRef<UiThemeSnapshot | null>(null)
  const [tokenBusy, setTokenBusy] = useState(false)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [toolsBusy, setToolsBusy] = useState(false)
  const [toolsError, setToolsError] = useState<string | null>(null)
  const aiUndoCount = useStore((s) => s.aiUndo.count)

  const stopThemePreview = useCallback(() => {
    const saved = prePreviewThemeRef.current
    if (!saved) return
    prePreviewThemeRef.current = null
    setThemePreviewing(false)
    applyUiThemeCss(saved.css, { updatedAt: saved.updatedAt })
  }, [])

  useEffect(() => {
    return () => {
      stopThemePreview()
    }
  }, [stopThemePreview])

  if (message.role === 'user') {
    return (
      <div className="flex max-w-[88%] flex-col items-end gap-1 self-end">
        {message.scopeLabel && (
          <Badge tone="outline" shape="tag" className="text-micro">
            {message.scopeLabel}
          </Badge>
        )}
        <p className="rounded-card bg-sub px-2.5 py-1.5 text-body break-words whitespace-pre-line text-ink">
          {message.text}
        </p>
      </div>
    )
  }

  const mcpDurationMs =
    message.toolCallsProposal?.appliedDurationMs ??
    message.proposal?.appliedDurationMs ??
    message.uiThemeProposal?.appliedDurationMs ??
    message.tokenProposal?.appliedDurationMs
  const showTimingRow =
    message.status !== 'streaming' && (message.modelDurationMs !== undefined || mcpDurationMs !== undefined)

  return (
    <div className="flex flex-col gap-1.5 text-body text-ink-soft">
      {message.status === 'streaming' ? (
        <span className="flex items-center gap-2 text-caption text-ink-faint">
          <DotMatrix /> Running local inference…
        </span>
      ) : message.status === 'error' ? (
        <p className="rounded-row border border-line-soft bg-paper px-2.5 py-1.5 text-caption break-words text-accent-ink">
          {message.text}
        </p>
      ) : (
        <Markdown source={message.text} />
      )}

      {message.proposal && (
        <div className="flex flex-col gap-2 rounded-card border border-line-soft bg-paper p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-mono text-caption font-medium text-ink">
              {message.proposal.artifactId} · {message.proposal.operations.length} op
              {message.proposal.operations.length === 1 ? '' : 's'}
            </span>
            {message.proposal.applied && (
              <Badge tone="success" shape="tag" className="gap-1 text-micro">
                <Check className="size-2.5" />
                Applied
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {!message.proposal.applied ? (
              <Button
                variant="primary"
                size="sm"
                className="h-7 flex-1 text-caption"
                disabled={applying}
                onClick={() => {
                  setApplying(true)
                  setApplyError(null)
                  void applyCopilotProposal(message.id, message.proposal!)
                    .catch((err: unknown) => setApplyError(err instanceof Error ? err.message : 'Apply failed'))
                    .finally(() => setApplying(false))
                }}
              >
                {applying ? 'Applying…' : 'Apply Patch'}
              </Button>
            ) : (
              aiUndoCount > 0 && (
                <Button
                  variant="default"
                  size="sm"
                  className="h-7 flex-1 gap-1 text-caption"
                  onClick={() => void undoCopilotAiEdit()}
                >
                  <RotateCcw className="size-3" />
                  <span>&lt; 1 ms Undo</span>
                </Button>
              )
            )}
          </div>
          {applyError && <p className="text-caption text-accent-ink">{applyError}</p>}
        </div>
      )}

      {message.uiThemeProposal && (
        <div className="flex flex-col gap-2 rounded-card border border-line-soft bg-paper p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 truncate font-mono text-caption font-medium text-ink">
              <Paintbrush className="size-3 flex-none text-brand" />
              <span className="truncate">
                {message.uiThemeProposal.reset ? 'Reset .canvas/ui-theme.css' : '.canvas/ui-theme.css'}
              </span>
            </span>
            {message.uiThemeProposal.applied ? (
              <Badge tone="success" shape="tag" className="gap-1 text-micro">
                <Check className="size-2.5" />
                Active
              </Badge>
            ) : themePreviewing ? (
              <Badge tone="outline" shape="tag" className="gap-1 text-micro text-brand">
                <Eye className="size-2.5" />
                Preview
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {!message.uiThemeProposal.applied ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-caption text-ink-soft"
                  disabled={themeBusy}
                  title="Preview CSS overrides in memory without writing .canvas/ui-theme.css"
                  onClick={() => {
                    if (themePreviewing) {
                      stopThemePreview()
                    } else {
                      prePreviewThemeRef.current = getUiThemeSnapshot()
                      setThemePreviewing(true)
                      applyUiThemeCss(message.uiThemeProposal!.reset ? '' : message.uiThemeProposal!.css)
                    }
                  }}
                >
                  {themePreviewing ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                  <span>{themePreviewing ? 'Stop' : 'Preview'}</span>
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  className="h-7 flex-1 text-caption"
                  disabled={themeBusy}
                  onClick={() => {
                    setThemeBusy(true)
                    setThemeError(null)
                    const savedCss = prePreviewThemeRef.current?.css
                    prePreviewThemeRef.current = null
                    setThemePreviewing(false)
                    const targetProposal =
                      savedCss !== undefined
                        ? { ...message.uiThemeProposal!, previousCss: savedCss }
                        : message.uiThemeProposal!
                    void applyCopilotUiThemeProposal(message.id, targetProposal)
                      .catch((err: unknown) => setThemeError(err instanceof Error ? err.message : 'Apply failed'))
                      .finally(() => setThemeBusy(false))
                  }}
                >
                  {themeBusy ? 'Applying…' : 'Apply UI Theme'}
                </Button>
              </>
            ) : (
              <Button
                variant="default"
                size="sm"
                className="h-7 flex-1 gap-1 text-caption"
                disabled={themeBusy}
                onClick={() => {
                  setThemeBusy(true)
                  setThemeError(null)
                  void revertCopilotUiThemeProposal(message.id, message.uiThemeProposal!)
                    .catch((err: unknown) => setThemeError(err instanceof Error ? err.message : 'Revert failed'))
                    .finally(() => setThemeBusy(false))
                }}
              >
                <RotateCcw className="size-3" />
                <span>Revert UI Theme</span>
              </Button>
            )}
          </div>
          {themeError && <p className="text-caption text-accent-ink">{themeError}</p>}
        </div>
      )}

      {message.tokenProposal && (
        <div className="flex flex-col gap-2 rounded-card border border-line-soft bg-paper p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 truncate font-mono text-caption font-medium text-ink">
              <Trash2 className="size-3 flex-none text-brand" />
              <span className="truncate">
                {message.tokenProposal.purgeTokens
                  ? 'Purge design-system/tokens.css'
                  : `Delete ${message.tokenProposal.deleteTokens?.length ?? 0} token(s)`}
              </span>
            </span>
            {message.tokenProposal.applied && (
              <Badge tone="success" shape="tag" className="gap-1 text-micro">
                <Check className="size-2.5" />
                Applied
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {!message.tokenProposal.applied ? (
              <Button
                variant="primary"
                size="sm"
                className="h-7 flex-1 text-caption"
                disabled={tokenBusy}
                onClick={() => {
                  setTokenBusy(true)
                  setTokenError(null)
                  void applyCopilotTokenProposal(message.id, message.tokenProposal!)
                    .catch((err: unknown) => setTokenError(err instanceof Error ? err.message : 'Apply failed'))
                    .finally(() => setTokenBusy(false))
                }}
              >
                {tokenBusy ? 'Applying…' : message.tokenProposal.purgeTokens ? 'Purge Tokens' : 'Delete Tokens'}
              </Button>
            ) : (
              aiUndoCount > 0 && (
                <Button
                  variant="default"
                  size="sm"
                  className="h-7 flex-1 gap-1 text-caption"
                  onClick={() => void undoCopilotAiEdit()}
                >
                  <RotateCcw className="size-3" />
                  <span>&lt; 1 ms Undo</span>
                </Button>
              )
            )}
          </div>
          {tokenError && <p className="text-caption text-accent-ink">{tokenError}</p>}
        </div>
      )}

      {message.toolCallsProposal && (
        <div className="flex flex-col gap-2 rounded-card border border-line-soft bg-paper p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 truncate font-mono text-caption font-medium text-ink">
              <Wrench className="size-3 flex-none text-brand" />
              <span className="truncate">{message.toolCallsProposal.toolCalls.map((c) => c.tool).join(', ')}</span>
            </span>
            {message.toolCallsProposal.applied && (
              <Badge tone="success" shape="tag" className="gap-1 text-micro">
                <Check className="size-2.5" />
                Applied
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {!message.toolCallsProposal.applied ? (
              <Button
                variant="primary"
                size="sm"
                className="h-7 flex-1 text-caption"
                disabled={toolsBusy}
                onClick={() => {
                  setToolsBusy(true)
                  setToolsError(null)
                  void applyCopilotToolCallsProposal(message.id, message.toolCallsProposal!)
                    .catch((err: unknown) => setToolsError(err instanceof Error ? err.message : 'Apply failed'))
                    .finally(() => setToolsBusy(false))
                }}
              >
                {toolsBusy
                  ? 'Running…'
                  : `Run ${message.toolCallsProposal.toolCalls.length} MCP Tool${message.toolCallsProposal.toolCalls.length === 1 ? '' : 's'}`}
              </Button>
            ) : (
              aiUndoCount > 0 && (
                <Button
                  variant="default"
                  size="sm"
                  className="h-7 flex-1 gap-1 text-caption"
                  onClick={() => void undoCopilotAiEdit()}
                >
                  <RotateCcw className="size-3" />
                  <span>&lt; 1 ms Undo</span>
                </Button>
              )
            )}
          </div>
          {toolsError && <p className="text-caption text-accent-ink">{toolsError}</p>}
        </div>
      )}

      {showTimingRow && (
        <div className="flex flex-wrap items-center gap-1.5 font-mono text-micro text-ink-faint">
          {message.modelDurationMs !== undefined && (
            <Badge tone="outline" shape="tag" className="gap-1 text-micro">
              <span>{message.modelName ? `${message.modelName}:` : 'Model:'}</span>
              <span className="text-ink">{formatDurationMs(message.modelDurationMs)}</span>
            </Badge>
          )}
          {mcpDurationMs !== undefined && (
            <Badge tone="success" shape="tag" className="gap-1 text-micro">
              <span>MCP:</span>
              <span>{formatDurationMs(mcpDurationMs)}</span>
            </Badge>
          )}
        </div>
      )}
    </div>
  )
}

const FLOATING_TURN_WIDTH = 320
const FLOATING_TURN_EST_HEIGHT = 116
const FLOATING_TURN_GAP = 14

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n))
}

function getSelectedObjectRect(): DOMRect | null {
  if (typeof document === 'undefined') return null
  const elOutline = document.querySelector('[data-element-outline]')
  if (elOutline) {
    const r = elOutline.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) return r
  }
  const frameSelections = [...document.querySelectorAll('[data-frame-selection]')]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
  if (frameSelections.length === 0) return null
  const left = Math.min(...frameSelections.map((r) => r.left))
  const top = Math.min(...frameSelections.map((r) => r.top))
  const right = Math.max(...frameSelections.map((r) => r.right))
  const bottom = Math.max(...frameSelections.map((r) => r.bottom))
  return new DOMRect(left, top, right - left, bottom - top)
}

function computeFloatingTurnPosition(): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const boxW = Math.min(FLOATING_TURN_WIDTH, vw - VIEWPORT_MARGIN * 2)
  const boxH = FLOATING_TURN_EST_HEIGHT
  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - boxW - VIEWPORT_MARGIN)
  const maxTop = Math.max(VIEWPORT_MARGIN, vh - boxH - VIEWPORT_MARGIN)

  const target = getSelectedObjectRect()
  if (target) {
    // Prefer placing beside/below/above the selected object without overlapping it.
    if (target.bottom + FLOATING_TURN_GAP + boxH <= vh - VIEWPORT_MARGIN) {
      return {
        left: clamp(target.left, VIEWPORT_MARGIN, maxLeft),
        top: target.bottom + FLOATING_TURN_GAP,
      }
    }
    if (target.right + FLOATING_TURN_GAP + boxW <= vw - VIEWPORT_MARGIN) {
      return {
        left: target.right + FLOATING_TURN_GAP,
        top: clamp(target.top, VIEWPORT_MARGIN, maxTop),
      }
    }
    if (target.top - FLOATING_TURN_GAP - boxH >= VIEWPORT_MARGIN) {
      return {
        left: clamp(target.left, VIEWPORT_MARGIN, maxLeft),
        top: target.top - FLOATING_TURN_GAP - boxH,
      }
    }
    if (target.left - FLOATING_TURN_GAP - boxW >= VIEWPORT_MARGIN) {
      return {
        left: target.left - FLOATING_TURN_GAP - boxW,
        top: clamp(target.top, VIEWPORT_MARGIN, maxTop),
      }
    }
  }

  const stageRect =
    typeof document !== 'undefined' ? document.querySelector('.stage')?.getBoundingClientRect() : undefined
  if (stageRect && stageRect.width > 0 && stageRect.height > 0) {
    return {
      left: clamp(stageRect.left + (stageRect.width - boxW) / 2, VIEWPORT_MARGIN, maxLeft),
      top: clamp(stageRect.top + stageRect.height / 2 - boxH / 2, VIEWPORT_MARGIN, maxTop),
    }
  }
  return {
    left: clamp((vw - boxW) / 2, VIEWPORT_MARGIN, maxLeft),
    top: clamp(vh / 2 - boxH / 2, VIEWPORT_MARGIN, maxTop),
  }
}

/** Anchored stay-open floating turn shell portaled directly to `document.body`. */
export function FloatingTurnPortal({
  open,
  working = false,
  ariaLabel = 'Floating prompt turn',
  className,
  children,
}: {
  open: boolean
  working?: boolean
  ariaLabel?: string
  className?: string
  children: ReactNode
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const initialPos = useMemo(() => (open ? computeFloatingTurnPosition() : null), [open])
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null)
  const activePos = dragPos ?? initialPos

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    const target = e.target instanceof Element ? e.target : null
    if (!target || !target.closest('[data-drag-handle]')) return
    if (target.closest('button, textarea, input, select, a, [role="button"]')) return
    const rect = boxRef.current?.getBoundingClientRect()
    if (!rect) return
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    const startLeft = rect.left
    const startTop = rect.top
    const vw = window.innerWidth
    const vh = window.innerHeight
    const maxLeft = Math.max(VIEWPORT_MARGIN, vw - rect.width - VIEWPORT_MARGIN)
    const maxTop = Math.max(VIEWPORT_MARGIN, vh - rect.height - VIEWPORT_MARGIN)

    const onMove = (ev: PointerEvent) => {
      setDragPos({
        left: clamp(startLeft + (ev.clientX - startX), VIEWPORT_MARGIN, maxLeft),
        top: clamp(startTop + (ev.clientY - startY), VIEWPORT_MARGIN, maxTop),
      })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  if (typeof document === 'undefined') return null
  return createPortal(
    <AnimatePresence onExitComplete={() => setDragPos(null)}>
      {open && activePos && (
        <motion.div
          ref={boxRef}
          key="floating-turn"
          data-slot="copilot-overlay"
          data-variant="floating-turn"
          data-working={working ? 'true' : undefined}
          role="dialog"
          aria-label={ariaLabel}
          onPointerDown={onPointerDown}
          initial={{ opacity: 0, y: 8, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 460, damping: 32, mass: 0.65 }}
          style={{
            left: `${activePos.left}px`,
            top: `${activePos.top}px`,
            transformOrigin: 'center bottom',
          }}
          className={cn(
            'fixed z-[70] flex w-[min(360px,calc(100vw-24px))] max-w-[360px] flex-col overflow-hidden rounded-panel border border-code bg-code text-body text-code-ink shadow-modal',
            className,
          )}
        >
          <div
            aria-hidden
            className={cn('h-[2px] w-full flex-none', working ? 'animate-pulse bg-signal' : 'bg-warning')}
          />
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
