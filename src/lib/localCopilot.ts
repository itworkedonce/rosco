import { create } from 'zustand'
import { AGENT_ROLES, mentionedRoles } from '../../shared/agents'
import type { ElementComment } from '../../shared/types'
import { api, registerCommentAgentHook } from './api'
import { AGENT_PROVIDERS, getAgentSettings } from './agentSettings'
import { getCopilotSettings } from './copilotSettings'
import { useStore } from './store'
import { applyUiThemeCss } from './uiTheme'
import {
  COPILOT_CHAT_TIMEOUT_MS,
  COPILOT_CLI_TIMEOUT_MS,
  MAX_AGENT_STEPS,
  StreamPreviewSession,
  extractVerificationWarningsFromToolOutput,
  isProgressiveBuildToolCall,
  runCopilotAgentLoop,
  runInferenceTurn,
  type AgentLoopMessage,
  type AgentLoopOutcome,
  type AgentToolExecutionResult,
  type InferenceTurnResult,
  type StructuredToolCall,
} from './copilot/agentLoop'
import {
  buildSystemPrompt,
  ensureMcpToolCatalog,
  extractArtboardStyleSummary,
  extractCompactArtboardContext,
  summarizeArtboardElements,
} from './copilot/context'
import {
  READ_ONLY_MCP_TOOLS,
  executeCopilotPatchProposal,
  executeCopilotTokenProposal,
  executeCopilotToolCallsProposal,
  executeCopilotUiThemeProposal,
  executeRevertUiThemeProposal,
  extractMcpImages,
  extractTargetFrameIdFromMcpResult,
  flyToFrameWhenReady,
  normalizeSingleToolCall,
  parseCopilotPatchProposal,
  parseCopilotTokenProposal,
  parseCopilotToolCallsProposal,
  parseCopilotUiThemeProposal,
  recordCopilotActivity,
  summarizeMcpContent,
  undoCopilotAiEdit,
  type AgentToolImage,
  type CopilotEndpointStatus,
  type CopilotMessage,
  type CopilotPatchProposal,
  type CopilotTokenProposal,
  type CopilotToolCall,
  type CopilotToolCallsProposal,
  type CopilotUiThemeProposal,
} from './copilot/proposals'

export {
  MAX_AGENT_STEPS,
  extractArtboardStyleSummary,
  extractCompactArtboardContext,
  extractVerificationWarningsFromToolOutput,
  isProgressiveBuildToolCall,
  parseCopilotPatchProposal,
  parseCopilotTokenProposal,
  parseCopilotToolCallsProposal,
  parseCopilotUiThemeProposal,
  runCopilotAgentLoop,
  summarizeArtboardElements,
  undoCopilotAiEdit,
}
export type {
  AgentLoopMessage,
  AgentLoopOutcome,
  AgentToolExecutionResult,
  AgentToolImage,
  CopilotEndpointStatus,
  CopilotMessage,
  CopilotPatchProposal,
  CopilotTokenProposal,
  CopilotToolCall,
  CopilotToolCallsProposal,
  CopilotUiThemeProposal,
  InferenceTurnResult,
  StructuredToolCall,
}

interface LocalCopilotState {
  messages: CopilotMessage[]
  busy: boolean
  endpointStatus: CopilotEndpointStatus
  latencyMs: number | null
  addMessage: (msg: CopilotMessage) => void
  updateMessage: (id: string, patch: Partial<CopilotMessage>) => void
  clearMessages: (canvasId: string) => void
  setBusy: (busy: boolean) => void
  setEndpointHealth: (status: CopilotEndpointStatus, latencyMs: number | null) => void
}

export const useLocalCopilot = create<LocalCopilotState>((set) => ({
  messages: [],
  busy: false,
  endpointStatus: 'idle',
  latencyMs: null,
  addMessage: (msg) => set((s) => ({ messages: [...s.messages, msg].slice(-40) })),
  updateMessage: (id, patch) =>
    set((s) => ({
      messages: s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    })),
  clearMessages: (canvasId) => set((s) => ({ messages: s.messages.filter((m) => m.canvasId !== canvasId) })),
  setBusy: (busy) => set({ busy }),
  setEndpointHealth: (endpointStatus, latencyMs) => set({ endpointStatus, latencyMs }),
}))

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
}

export async function probeCopilotEndpoint(): Promise<void> {
  const settings = getCopilotSettings()
  const agentSettings = getAgentSettings()
  const activeMeta = AGENT_PROVIDERS.find((p) => p.id === agentSettings.activeProvider)
  const activeProfile = agentSettings.providers[agentSettings.activeProvider]
  const endpoint = settings.endpoint || activeProfile.endpoint
  const apiKey = activeProfile.apiKey.trim()
  const store = useLocalCopilot.getState()

  if (activeMeta?.kind === 'cli' && activeMeta.cliHarness) {
    store.setEndpointHealth('checking', store.latencyMs)
    try {
      const res = await api.cliHarnessStatus(activeMeta.cliHarness)
      store.setEndpointHealth(res.harness.installed ? 'ready' : 'offline', res.harness.latencyMs)
    } catch {
      store.setEndpointHealth('offline', null)
    }
    return
  }

  if (!isLoopbackUrl(endpoint)) {
    if (activeMeta?.requiresKey && !apiKey) {
      store.setEndpointHealth('key-required', null)
    } else if (store.endpointStatus === 'key-required' || store.endpointStatus === 'checking') {
      store.setEndpointHealth('idle', store.latencyMs)
    }
    return
  }

  store.setEndpointHealth('checking', store.latencyMs)
  try {
    const res = await api.copilotPing(endpoint)
    store.setEndpointHealth(res.reachable ? 'ready' : 'offline', res.latencyMs)
  } catch {
    store.setEndpointHealth('offline', null)
  }
}

const LOCAL_AGENT_COLOR = '#f97316'
let activeCopilotController: AbortController | null = null

export function cancelLocalCopilotPrompt(): boolean {
  if (!activeCopilotController) return false
  activeCopilotController.abort(new DOMException('Cancelled by user', 'AbortError'))
  activeCopilotController = null
  return true
}

export async function submitLocalCopilotPrompt(params: {
  canvasId: string
  prompt: string
  scopeLabel?: string
  targetArtifactId?: string
  conciseTurn?: boolean
  autoExecuteMutations?: boolean
}): Promise<void> {
  const clean = params.prompt.trim()
  if (!clean) return

  const copilot = useLocalCopilot.getState()
  if (copilot.busy) return

  const settings = getCopilotSettings()
  const agentSettings = getAgentSettings()
  const activeMeta = AGENT_PROVIDERS.find((p) => p.id === agentSettings.activeProvider)
  const activeProfile = agentSettings.providers[agentSettings.activeProvider]
  const isCli = activeMeta?.kind === 'cli' && Boolean(activeMeta.cliHarness)
  const endpoint = settings.endpoint || activeProfile.endpoint
  const model = settings.model || activeProfile.model
  const apiKey = activeProfile.apiKey.trim()

  const now = Date.now()
  const userId = `u-${now}`
  const assistantId = `a-${now}`
  const undoCoalesceKey = `copilot-turn-${now}-${Math.random().toString(36).slice(2, 7)}`
  const fallbackFrameId =
    params.targetArtifactId ??
    useStore.getState().selectedElement?.frameId ??
    useStore.getState().selectedId ??
    useStore.getState().canvas?.frames[0]?.id

  const controller = new AbortController()
  activeCopilotController = controller
  const stepTimeoutMs = isCli ? COPILOT_CLI_TIMEOUT_MS : COPILOT_CHAT_TIMEOUT_MS
  const turnTimeoutMs = Math.max(stepTimeoutMs * 4, 300_000)
  const turnSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(turnTimeoutMs)])
  const stepSignalRef: { current: AbortSignal | null } = { current: null }

  copilot.setBusy(true)
  copilot.addMessage({
    id: userId,
    canvasId: params.canvasId,
    role: 'user',
    text: clean,
    scopeLabel: params.scopeLabel,
    status: 'done',
    createdAt: now,
  })
  copilot.addMessage({
    id: assistantId,
    canvasId: params.canvasId,
    role: 'assistant',
    text: '',
    modelName: model,
    status: 'streaming',
    createdAt: now + 1,
  })

  const existingFrameIdsAtStart = new Set((useStore.getState().canvas?.frames ?? []).map((f) => f.id))
  const pannedFrames = new Set<string>()
  const previewSession = new StreamPreviewSession({
    fallbackFrameId,
    actorName: model || 'Rosco',
    actorColor: LOCAL_AGENT_COLOR,
  })

  try {
    const mcpTools = await ensureMcpToolCatalog()
    const systemPrompt = buildSystemPrompt(mcpTools, {
      conciseTurn: params.conciseTurn,
      targetArtifactId: fallbackFrameId,
    })
    const intent = clean.slice(0, 60)

    const outcome = await runCopilotAgentLoop({
      initialPrompt: clean,
      autoExecuteMutations: params.autoExecuteMutations === true,
      maxSteps: MAX_AGENT_STEPS,
      normalizeCall: (call) => normalizeSingleToolCall(call, fallbackFrameId),
      invokeModel: (messages, opts) => {
        let stepStreamedText = ''
        const stepSignal = AbortSignal.any([turnSignal, AbortSignal.timeout(stepTimeoutMs)])
        stepSignalRef.current = stepSignal
        return runInferenceTurn({
          providerId: agentSettings.activeProvider,
          isCli,
          cliHarness: activeMeta?.cliHarness,
          endpoint,
          model,
          apiKey,
          systemPrompt,
          messages,
          tools: mcpTools,
          disableNativeTools: opts.disableNativeTools,
          stripImages: opts.stripImages,
          signal: stepSignal,
          onEndpointHealth: (status, latencyMs) => copilot.setEndpointHealth(status, latencyMs),
          onTextDelta: (delta) => {
            stepStreamedText += delta
            copilot.updateMessage(assistantId, { text: stepStreamedText })
          },
          onHtmlPreview:
            params.autoExecuteMutations === true ? (preview) => previewSession.applyPreview(preview) : undefined,
        })
      },
      executeTool: async (call) => {
        const targetId =
          (typeof call.args.artifactId === 'string' && call.args.artifactId.trim()) ||
          (call.tool === 'read_artifact' && typeof call.args.id === 'string' && call.args.id.trim()) ||
          fallbackFrameId
        if (!READ_ONLY_MCP_TOOLS.has(call.tool) && call.tool !== 'delete_artifact') {
          previewSession.markStreaming(targetId)
        }
        const res = await api.callMcpTool(call.tool, call.args, { undoCoalesceKey })
        const summaryText = res.error ?? summarizeMcpContent(res.content)
        if (res.ok && !res.isError) {
          if (targetId && !READ_ONLY_MCP_TOOLS.has(call.tool)) {
            previewSession.markCommitted(targetId)
          }
          if (call.tool === 'write_html' || call.tool === 'promote_to_artifact') {
            const createdId = extractTargetFrameIdFromMcpResult(call.tool, call.args, summaryText) ?? targetId
            if (createdId && !existingFrameIdsAtStart.has(createdId) && !pannedFrames.has(createdId)) {
              pannedFrames.add(createdId)
              flyToFrameWhenReady(createdId, { select: true })
            }
          } else if (call.tool === 'arrange_artifacts') {
            const firstMoved = extractTargetFrameIdFromMcpResult(call.tool, call.args, summaryText)
            if (firstMoved) {
              flyToFrameWhenReady(firstMoved, { select: false })
            }
          }
        }
        const images = extractMcpImages(res.content)
        return {
          ok: res.ok && !res.isError,
          output: summaryText,
          durationMs: typeof res.durationMs === 'number' ? res.durationMs : 0,
          ...(images.length > 0 ? { images } : {}),
        }
      },
    })

    if (!outcome.ok) {
      previewSession.rollbackUncommitted()
      copilot.updateMessage(assistantId, {
        status: 'error',
        modelDurationMs: outcome.modelDurationMs || undefined,
        text: outcome.errorText ?? 'Model request failed.',
      })
      return
    }

    const usedScreenshot = outcome.executedToolCalls.some((c) => c.tool === 'capture_screenshot')

    if (outcome.mutated) {
      const store = useStore.getState()
      const undoState = await api.getAiUndo().catch(() => null)
      if (undoState) {
        store.setAiUndo(undoState)
      }
      if (outcome.touchedUiTheme) {
        const uiTheme = await api.getUiTheme().catch(() => null)
        if (uiTheme) {
          applyUiThemeCss(uiTheme.css, { updatedAt: uiTheme.updatedAt })
        }
      }
      store.bumpTokenTick()
      const appliedMutatingTools = outcome.executedToolCalls.filter((c) => !READ_ONLY_MCP_TOOLS.has(c.tool))
      store.pushNotice(
        `Applied ${appliedMutatingTools.length} MCP tool call(s) (${outcome.mcpDurationMs.toFixed(1)} ms)`,
      )
      recordCopilotActivity(`${intent} (${appliedMutatingTools.map((c) => c.tool).join(', ')})`, fallbackFrameId)

      const appliedProposal: CopilotToolCallsProposal = {
        toolCalls: outcome.executedToolCalls,
        intent,
        applied: true,
        appliedDurationMs: outcome.mcpDurationMs,
        results: outcome.executedResults,
      }
      copilot.updateMessage(assistantId, {
        status: 'done',
        text: outcome.reply,
        modelDurationMs: outcome.modelDurationMs,
        ...(usedScreenshot ? { usedScreenshot: true } : {}),
        toolCallsProposal: appliedProposal,
      })
      return
    }

    const pendingToolCallsProposal: CopilotToolCallsProposal | undefined =
      outcome.pendingMutatingCalls && outcome.pendingMutatingCalls.length > 0
        ? { toolCalls: outcome.pendingMutatingCalls, intent }
        : parseCopilotToolCallsProposal(outcome.reply, intent)
    const proposal = pendingToolCallsProposal
      ? undefined
      : parseCopilotPatchProposal(outcome.reply, fallbackFrameId, intent)
    const uiThemeProposal = pendingToolCallsProposal ? undefined : parseCopilotUiThemeProposal(outcome.reply, intent)
    const tokenProposal = pendingToolCallsProposal ? undefined : parseCopilotTokenProposal(outcome.reply, intent)
    copilot.updateMessage(assistantId, {
      status: 'done',
      text: outcome.reply,
      modelDurationMs: outcome.modelDurationMs,
      ...(usedScreenshot ? { usedScreenshot: true } : {}),
      ...(pendingToolCallsProposal ? { toolCallsProposal: pendingToolCallsProposal } : {}),
      ...(proposal ? { proposal } : {}),
      ...(uiThemeProposal ? { uiThemeProposal } : {}),
      ...(tokenProposal ? { tokenProposal } : {}),
    })
  } catch (err) {
    previewSession.rollbackUncommitted()
    if (controller.signal.aborted) {
      copilot.updateMessage(assistantId, {
        status: 'error',
        text: 'Request cancelled.',
      })
      return
    }
    copilot.setEndpointHealth('offline', null)
    const turnTimedOut = turnSignal.aborted && !controller.signal.aborted
    const isTimeout =
      (err instanceof Error && err.name === 'TimeoutError') ||
      turnTimedOut ||
      Boolean(stepSignalRef.current?.aborted && !controller.signal.aborted)
    const elapsedLimitSec = Math.round((turnTimedOut ? turnTimeoutMs : stepTimeoutMs) / 1000)
    copilot.updateMessage(assistantId, {
      status: 'error',
      text: isTimeout
        ? `Model request timed out after ${elapsedLimitSec}s (${endpoint}).`
        : `Model inference unavailable (${endpoint}): ${err instanceof Error ? err.message : String(err)}`,
    })
  } finally {
    previewSession.clearStreams()
    if (activeCopilotController === controller) {
      activeCopilotController = null
    }
    copilot.setBusy(false)
  }
}

export async function applyCopilotProposal(messageId: string, proposal: CopilotPatchProposal): Promise<void> {
  return executeCopilotPatchProposal(messageId, proposal, useLocalCopilot.getState().updateMessage)
}

export async function applyCopilotUiThemeProposal(messageId: string, proposal: CopilotUiThemeProposal): Promise<void> {
  return executeCopilotUiThemeProposal(messageId, proposal, useLocalCopilot.getState().updateMessage)
}

export async function revertCopilotUiThemeProposal(messageId: string, proposal: CopilotUiThemeProposal): Promise<void> {
  return executeRevertUiThemeProposal(messageId, proposal, useLocalCopilot.getState().updateMessage)
}

export async function applyCopilotTokenProposal(messageId: string, proposal: CopilotTokenProposal): Promise<void> {
  return executeCopilotTokenProposal(messageId, proposal, useLocalCopilot.getState().updateMessage)
}

export async function applyCopilotToolCallsProposal(
  messageId: string,
  proposal: CopilotToolCallsProposal,
): Promise<void> {
  return executeCopilotToolCallsProposal(messageId, proposal, useLocalCopilot.getState().updateMessage)
}

async function handleCommentAgentMention(comment: ElementComment, text: string): Promise<void> {
  const store = useStore.getState()
  const roster = store.canvas?.team ?? AGENT_ROLES
  const matchedRoles = mentionedRoles(text, roster)
  const promptMention = text.match(/@(canvas|app|copilot)\b/i)
  if (matchedRoles.length === 0 && !promptMention) return
  const canvasId = store.canvas?.id
  if (!canvasId) return

  const root = comment.parentId ? (store.comments.find((c) => c.id === comment.parentId) ?? comment) : comment
  const targetFrameId = root.frameId ?? comment.frameId
  const targetLabel = root.elementId ? `${targetFrameId ?? 'canvas'}#${root.elementId}` : (targetFrameId ?? 'canvas')
  const roleHint =
    matchedRoles.length > 0
      ? matchedRoles.map((r) => `Role: ${r.name} (@${r.id})\nInstructions: ${r.brief}`).join('\n\n')
      : ''
  const cleanInstruction = text.replace(/@[a-z0-9_-]+/gi, '').trim()
  const prompt = [
    roleHint,
    `Comment on ${targetLabel}: "${root.text}"`,
    cleanInstruction && cleanInstruction !== root.text ? `Follow-up instruction: "${cleanInstruction}"` : '',
    root.snippet ? `Element snippet: ${root.snippet}` : '',
    'Execute the requested change on the artboard/tokens.',
  ]
    .filter(Boolean)
    .join('\n')

  const mention = promptMention?.[1]?.toLowerCase()
  const autoExec = mention !== 'copilot' && mention !== 'app'
  store.setPanelTab('tasks')
  await submitLocalCopilotPrompt({
    canvasId,
    prompt,
    scopeLabel: targetLabel,
    targetArtifactId: targetFrameId,
    autoExecuteMutations: autoExec,
  })

  if (!autoExec) return
  const latest = [...useLocalCopilot.getState().messages]
    .reverse()
    .find((m) => m.canvasId === canvasId && m.role === 'assistant')
  if (!latest) return
  if (latest.toolCallsProposal && !latest.toolCallsProposal.applied) {
    await applyCopilotToolCallsProposal(latest.id, latest.toolCallsProposal)
  } else if (latest.proposal && !latest.proposal.applied) {
    await applyCopilotProposal(latest.id, latest.proposal)
  } else if (latest.tokenProposal && !latest.tokenProposal.applied) {
    await applyCopilotTokenProposal(latest.id, latest.tokenProposal)
  }
}

registerCommentAgentHook((comment, text) => {
  void handleCommentAgentMention(comment, text).catch((err) => {
    useStore.getState().pushNotice(err instanceof Error ? err.message : 'Comment agent execution failed')
  })
})
