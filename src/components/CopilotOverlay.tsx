import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, Paintbrush, RotateCcw, Sparkles, Trash2, Wrench, X } from 'lucide-react'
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

/** Transient floating overlay for `@copilot` responses and interactive proposals,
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
      aria-label="Local Copilot"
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
          <span className="truncate text-caption font-medium text-ink">{settings.model}</span>
          <Button
            variant="bare"
            size="sm"
            className="h-auto flex-none gap-1 rounded-tag px-1 py-0.5 text-micro text-ink-faint transition-colors hover:bg-paper-deep hover:text-ink"
            title={`${statusLabel(endpointStatus)} — click to check endpoint`}
            aria-label={`Copilot endpoint status: ${statusLabel(endpointStatus)}`}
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
            aria-label="Close Copilot overlay"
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
            Use <code className="font-mono">@copilot</code> to ask your local model for design feedback, patch
            proposals, or <code className="font-mono">.canvas/ui-theme.css</code> shell themes.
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
  const [tokenBusy, setTokenBusy] = useState(false)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [toolsBusy, setToolsBusy] = useState(false)
  const [toolsError, setToolsError] = useState<string | null>(null)
  const aiUndoCount = useStore((s) => s.aiUndo.count)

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
            {message.uiThemeProposal.applied && (
              <Badge tone="success" shape="tag" className="gap-1 text-micro">
                <Check className="size-2.5" />
                Active
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {!message.uiThemeProposal.applied ? (
              <Button
                variant="primary"
                size="sm"
                className="h-7 flex-1 text-caption"
                disabled={themeBusy}
                onClick={() => {
                  setThemeBusy(true)
                  setThemeError(null)
                  void applyCopilotUiThemeProposal(message.id, message.uiThemeProposal!)
                    .catch((err: unknown) => setThemeError(err instanceof Error ? err.message : 'Apply failed'))
                    .finally(() => setThemeBusy(false))
                }}
              >
                {themeBusy ? 'Applying…' : 'Apply UI Theme'}
              </Button>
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
