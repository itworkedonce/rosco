import { useEffect, useState } from 'react'
import { Check, CopyPlus, FileText, Paintbrush, RotateCcw, SlidersHorizontal, Sparkles } from 'lucide-react'
import { api } from '../lib/api'
import { setCopilotSettings, useCopilotSettings } from '../lib/copilotSettings'
import { useAgentSettings } from '../lib/agentSettings'
import {
  applyCopilotProposal,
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
import { Input } from './ui/input'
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

export function LocalCopilotThread({ canvasId }: { canvasId: string }) {
  const settings = useCopilotSettings()
  const agentSettings = useAgentSettings()
  const messages = useLocalCopilot((s) => s.messages.filter((m) => m.canvasId === canvasId))
  const endpointStatus = useLocalCopilot((s) => s.endpointStatus)
  const latencyMs = useLocalCopilot((s) => s.latencyMs)
  const clearMessages = useLocalCopilot((s) => s.clearMessages)
  const aiUndo = useStore((s) => s.aiUndo)
  const selectedId = useStore((s) => s.selectedId)
  const frames = useStore((s) => s.canvas?.frames ?? [])

  const [configOpen, setConfigOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [rulesText, setRulesText] = useState('')
  const [rulesBusy, setRulesBusy] = useState(false)
  const [variationBusy, setVariationBusy] = useState(false)

  useEffect(() => {
    void probeCopilotEndpoint()
  }, [settings.endpoint, agentSettings.activeProvider, agentSettings.providers])

  async function handleToggleRules(): Promise<void> {
    const next = !rulesOpen
    setRulesOpen(next)
    if (!next || rulesText) return
    setRulesBusy(true)
    try {
      const res = await fetch('/api/design-rules')
      if (res.ok) {
        const data = (await res.json()) as { content?: string; rules?: string }
        setRulesText(data.content ?? data.rules ?? '')
      } else {
        setRulesText('No DESIGN.md rules found.')
      }
    } catch {
      setRulesText('Unable to load DESIGN.md.')
    } finally {
      setRulesBusy(false)
    }
  }

  async function handleQuickVariation(): Promise<void> {
    const base = frames.find((f) => f.id === selectedId) ?? frames[0]
    if (!base || variationBusy) return
    setVariationBusy(true)
    try {
      const target = `${base.id}-var-${Date.now().toString(36).slice(-3)}`
      await api.batchPatch(
        base.id,
        [{ op: 'clone_artboard', source: base.id, target }],
        `Clone variation of ${base.id}`,
      )
      const undoState = await api.getAiUndo().catch(() => null)
      if (undoState) useStore.getState().setAiUndo(undoState)
      useStore.getState().pushNotice(`Cloned variation ${target}`)
    } catch (err) {
      useStore.getState().pushNotice(err instanceof Error ? err.message : 'Failed to clone variation')
    } finally {
      setVariationBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-none items-center justify-between gap-1 border-b border-line-soft px-3 py-1.5">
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
          {aiUndo.count > 0 && (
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
          <Button
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-caption text-ink-soft hover:text-ink"
            title="Clone artboard variation"
            disabled={frames.length === 0 || variationBusy}
            onClick={() => void handleQuickVariation()}
          >
            <CopyPlus className="size-3" />
            <span>Var</span>
          </Button>
          <Button
            variant={rulesOpen ? 'primary' : 'ghost'}
            size="sm"
            className="h-6 gap-1 px-1.5 text-caption"
            title="View DESIGN.md rules"
            onClick={() => void handleToggleRules()}
          >
            <FileText className="size-3" />
          </Button>
          <Button
            variant={configOpen ? 'primary' : 'ghost'}
            size="sm"
            className="h-6 px-1.5"
            aria-label="Configure local LLM endpoint"
            title="Configure local LLM endpoint"
            onClick={() => setConfigOpen((v) => !v)}
          >
            <SlidersHorizontal className="size-3" />
          </Button>
        </div>
      </div>

      {configOpen && (
        <div className="flex flex-none flex-col gap-1.5 border-b border-line-soft bg-paper px-3 py-2">
          <Input
            variant="mono"
            inputSize="sm"
            aria-label="Loopback LLM endpoint"
            value={settings.endpoint}
            onChange={(e) => setCopilotSettings({ endpoint: e.target.value })}
            placeholder="http://127.0.0.1:11434/api/chat"
          />
          <div className="flex items-center gap-1.5">
            <Input
              variant="mono"
              inputSize="sm"
              aria-label="Local model name"
              value={settings.model}
              onChange={(e) => setCopilotSettings({ model: e.target.value })}
              placeholder="llama3.2"
            />
            {messages.length > 0 && (
              <Button variant="ghost" size="sm" className="shrink-0" onClick={() => clearMessages(canvasId)}>
                Clear
              </Button>
            )}
          </div>
        </div>
      )}

      {rulesOpen && (
        <div className="max-h-36 flex-none overflow-y-auto border-b border-line-soft bg-paper px-3 py-2">
          <pre className="whitespace-pre-wrap font-mono text-micro leading-relaxed text-ink-soft">
            {rulesBusy ? 'Loading DESIGN.md…' : rulesText || 'No DESIGN.md rules found.'}
          </pre>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-3 py-2.5">
        {messages.length === 0 ? (
          <p className="py-4 text-center text-caption text-ink-faint">
            Ask your local loopback model to refine styles, update copy, restyle the studio UI, or propose atomic DOM
            patches.
          </p>
        ) : (
          messages.map((msg) => <CopilotBubble key={msg.id} message={msg} />)
        )}
      </div>
    </div>
  )
}

function CopilotBubble({ message }: { message: CopilotMessage }) {
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState<string | null>(null)
  const [themeBusy, setThemeBusy] = useState(false)
  const [themeError, setThemeError] = useState<string | null>(null)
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
    </div>
  )
}
