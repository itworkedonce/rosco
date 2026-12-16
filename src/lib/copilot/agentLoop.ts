import { api } from '../api'
import { showFrameHtml } from '../frameCompose'
import { useStore } from '../store'
import type { McpToolCatalogEntry } from './context'
import { READ_ONLY_MCP_TOOLS, type AgentToolImage, type CopilotEndpointStatus, type CopilotToolCall } from './proposals'

export const COPILOT_CHAT_TIMEOUT_MS = 60_000
export const COPILOT_CLI_TIMEOUT_MS = 90_000
export const MAX_AGENT_STEPS = 10

export interface StructuredToolCall {
  id: string
  tool: string
  args: Record<string, unknown>
}

export type AgentLoopMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: StructuredToolCall[] }
  | {
      role: 'tool'
      toolCallId: string
      tool: string
      content: string
      isError?: boolean
      images?: AgentToolImage[]
    }

export interface InferenceTurnResult {
  ok: boolean
  reply: string
  toolCalls: StructuredToolCall[]
  usedFallback?: boolean
  strippedImages?: boolean
  durationMs: number
  errorText?: string
}

export interface AgentToolExecutionResult {
  ok: boolean
  output: string
  durationMs: number
  warnings?: string[]
  images?: AgentToolImage[]
}

export interface AgentLoopOutcome {
  ok: boolean
  reply: string
  errorText?: string
  modelDurationMs: number
  mcpDurationMs: number
  steps: number
  executedToolCalls: CopilotToolCall[]
  executedResults: Array<{ tool: string; ok: boolean; summary: string }>
  pendingMutatingCalls?: CopilotToolCall[]
  mutated: boolean
  touchedUiTheme: boolean
}

export function isProgressiveBuildToolCall(call: CopilotToolCall): boolean {
  if (call.tool === 'write_html' || call.tool === 'promote_to_artifact') return true
  if (call.tool === 'patch_node' && call.args.action === 'insert_html') return true
  if (call.tool === 'batch_patch' && Array.isArray(call.args.operations)) {
    return call.args.operations.some((op) => {
      if (!op || typeof op !== 'object' || Array.isArray(op)) return false
      const rec = op as Record<string, unknown>
      return rec.op === 'clone_artboard' || typeof rec.html === 'string'
    })
  }
  return false
}

export function extractVerificationWarningsFromToolOutput(output: string): string[] {
  const warnings: string[] = []
  try {
    const parsed = JSON.parse(output) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return warnings
    const rec = parsed as Record<string, unknown>
    if (Array.isArray(rec.verification)) {
      for (const item of rec.verification) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const vRec = item as Record<string, unknown>
        if (Array.isArray(vRec.warnings)) {
          for (const w of vRec.warnings) {
            if (typeof w === 'string' && w.trim()) warnings.push(w.trim())
          }
        }
      }
    }
    if (rec.diagnostics && typeof rec.diagnostics === 'object' && !Array.isArray(rec.diagnostics)) {
      const diag = rec.diagnostics as Record<string, unknown>
      if (Array.isArray(diag.warnings)) {
        for (const w of diag.warnings) {
          if (typeof w === 'string' && w.trim()) warnings.push(w.trim())
        }
      }
    }
  } catch {
    /* non-JSON tool output */
  }
  return warnings
}

export async function runCopilotAgentLoop(params: {
  initialPrompt: string
  autoExecuteMutations: boolean
  maxSteps?: number
  normalizeCall?: (call: CopilotToolCall) => CopilotToolCall
  invokeModel: (
    messages: AgentLoopMessage[],
    options: { disableNativeTools: boolean; stripImages: boolean },
  ) => Promise<InferenceTurnResult>
  executeTool: (call: CopilotToolCall) => Promise<AgentToolExecutionResult>
}): Promise<AgentLoopOutcome> {
  const maxSteps = Math.max(1, params.maxSteps ?? MAX_AGENT_STEPS)
  const conversation: AgentLoopMessage[] = [{ role: 'user', content: params.initialPrompt }]
  let reply = ''
  let modelDurationMs = 0
  let mcpDurationMs = 0
  let disableNativeTools = false
  let stripImages = false
  let steps = 0
  const executedToolCalls: CopilotToolCall[] = []
  const executedResults: Array<{ tool: string; ok: boolean; summary: string }> = []
  let mutated = false
  let touchedUiTheme = false

  for (let step = 0; step < maxSteps; step++) {
    steps = step + 1
    const turnRes = await params.invokeModel(conversation, { disableNativeTools, stripImages })
    modelDurationMs += turnRes.durationMs
    if (!turnRes.ok) {
      return {
        ok: false,
        reply: '',
        errorText: turnRes.errorText ?? 'Model request failed.',
        modelDurationMs,
        mcpDurationMs,
        steps,
        executedToolCalls,
        executedResults,
        mutated,
        touchedUiTheme,
      }
    }

    if (turnRes.usedFallback) {
      disableNativeTools = true
    }
    if (turnRes.strippedImages) {
      stripImages = true
    }
    reply = turnRes.reply

    const rawCalls = turnRes.toolCalls
    if (rawCalls.length === 0) {
      return {
        ok: true,
        reply,
        modelDurationMs,
        mcpDurationMs,
        steps,
        executedToolCalls,
        executedResults,
        mutated,
        touchedUiTheme,
      }
    }

    const normalizedStructuredCalls: StructuredToolCall[] = rawCalls.map((c) => {
      const normalized = params.normalizeCall ? params.normalizeCall({ tool: c.tool, args: c.args }) : c
      return { id: c.id, tool: normalized.tool, args: normalized.args }
    })

    const hasReadOnly = normalizedStructuredCalls.some((c) => READ_ONLY_MCP_TOOLS.has(c.tool))
    const hasMutating = normalizedStructuredCalls.some((c) => !READ_ONLY_MCP_TOOLS.has(c.tool))

    // In advisory (@app) mode, keep mutating calls gated behind explicit Apply/Undo confirmation.
    if (hasMutating && !params.autoExecuteMutations) {
      return {
        ok: true,
        reply,
        modelDurationMs,
        mcpDurationMs,
        steps,
        executedToolCalls,
        executedResults,
        pendingMutatingCalls: normalizedStructuredCalls.map((c) => ({ tool: c.tool, args: c.args })),
        mutated,
        touchedUiTheme,
      }
    }

    conversation.push({
      role: 'assistant',
      content: reply,
      toolCalls: normalizedStructuredCalls,
    })

    const stepOutcomes: Array<{ call: StructuredToolCall; result: AgentToolExecutionResult; warnings: string[] }> = []
    if (!hasMutating) {
      const settled = await Promise.all(
        normalizedStructuredCalls.map(async (call) => {
          const result = await params.executeTool({ tool: call.tool, args: call.args })
          const warnings = result.warnings ?? extractVerificationWarningsFromToolOutput(result.output)
          return { call, result, warnings }
        }),
      )
      stepOutcomes.push(...settled)
    } else {
      for (const call of normalizedStructuredCalls) {
        const result = await params.executeTool({ tool: call.tool, args: call.args })
        const warnings = result.warnings ?? extractVerificationWarningsFromToolOutput(result.output)
        stepOutcomes.push({ call, result, warnings })
      }
    }

    let stepHadError = false
    let stepHadWarnings = false
    for (const item of stepOutcomes) {
      mcpDurationMs += item.result.durationMs
      if (!item.result.ok) stepHadError = true
      if (item.warnings.length > 0) stepHadWarnings = true
      const isMut = !READ_ONLY_MCP_TOOLS.has(item.call.tool)
      if (isMut && item.result.ok) {
        mutated = true
        if (item.call.tool === 'update_ui_theme') touchedUiTheme = true
      }
      executedToolCalls.push({ tool: item.call.tool, args: item.call.args })
      executedResults.push({
        tool: item.call.tool,
        ok: item.result.ok,
        summary: item.result.output.slice(0, 600),
      })
      conversation.push({
        role: 'tool',
        toolCallId: item.call.id,
        tool: item.call.tool,
        content: item.result.output,
        isError: !item.result.ok,
        ...(item.result.images && item.result.images.length > 0 ? { images: item.result.images } : {}),
      })
    }

    const hasProgressiveBuild = normalizedStructuredCalls.some((c) => isProgressiveBuildToolCall(c))

    // 1-call fast-path: if a simple targeted mutation (styles/text/token/delete) succeeded with zero errors,
    // zero verification warnings, and no interleaved read tools or progressive section builds, finish immediately.
    if (hasMutating && !hasReadOnly && !stepHadError && !stepHadWarnings && !hasProgressiveBuild) {
      const cleanSummary =
        reply.trim() ||
        normalizedStructuredCalls
          .map((c) => {
            const callIntent = typeof c.args.intent === 'string' && c.args.intent.trim() ? c.args.intent.trim() : ''
            return callIntent || `Applied ${c.tool}`
          })
          .join(' · ')
      return {
        ok: true,
        reply: cleanSummary,
        modelDurationMs,
        mcpDurationMs,
        steps,
        executedToolCalls,
        executedResults,
        mutated,
        touchedUiTheme,
      }
    }
  }

  return {
    ok: true,
    reply:
      reply.trim() ||
      (executedToolCalls.length > 0
        ? `Executed ${executedToolCalls.length} tool call(s): ${executedToolCalls.map((c) => c.tool).join(', ')}`
        : 'Done.'),
    modelDurationMs,
    mcpDurationMs,
    steps,
    executedToolCalls,
    executedResults,
    mutated,
    touchedUiTheme,
  }
}

export async function runInferenceTurn(params: {
  providerId: string
  isCli: boolean
  cliHarness?: Parameters<typeof api.cliHarnessChat>[0]['harness']
  endpoint: string
  model: string
  apiKey: string
  systemPrompt: string
  messages: AgentLoopMessage[]
  tools: McpToolCatalogEntry[]
  disableNativeTools: boolean
  stripImages: boolean
  signal: AbortSignal
  onEndpointHealth: (status: CopilotEndpointStatus, latencyMs: number | null) => void
  onTextDelta?: (delta: string) => void
  onHtmlPreview?: (preview: { tool: string; artifactId?: string; html: string }) => void
}): Promise<InferenceTurnResult> {
  if (params.isCli && params.cliHarness) {
    const cliRes = await api.cliHarnessChat(
      {
        harness: params.cliHarness,
        model: params.model,
        systemPrompt: params.systemPrompt,
        messages: params.messages,
        tools: params.tools,
        timeoutMs: COPILOT_CLI_TIMEOUT_MS,
      },
      { signal: params.signal },
    )
    if (!cliRes.ok) {
      params.onEndpointHealth('offline', cliRes.latencyMs || null)
      return {
        ok: false,
        reply: '',
        toolCalls: [],
        durationMs: cliRes.latencyMs,
        errorText: cliRes.error ?? 'CLI harness request failed.',
      }
    }
    params.onEndpointHealth('ready', cliRes.latencyMs)
    return {
      ok: true,
      reply: cliRes.reply,
      toolCalls: Array.isArray(cliRes.toolCalls) ? cliRes.toolCalls : [],
      usedFallback: true,
      strippedImages: true,
      durationMs: cliRes.latencyMs,
    }
  }

  const startedAt = performance.now()
  const res = await api.copilotStructuredStream(
    {
      providerId: params.providerId,
      url: params.endpoint,
      model: params.model,
      apiKey: params.apiKey,
      systemPrompt: params.systemPrompt,
      messages: params.messages,
      tools: params.tools,
      disableNativeTools: params.disableNativeTools,
      stripImages: params.stripImages,
      timeoutMs: COPILOT_CHAT_TIMEOUT_MS,
    },
    {
      signal: params.signal,
      onTextDelta: params.onTextDelta,
      onHtmlPreview: params.onHtmlPreview,
    },
  )
  const measuredLatency = Math.max(1, Math.round(performance.now() - startedAt))

  if (!res.ok) {
    params.onEndpointHealth('offline', measuredLatency)
    return {
      ok: false,
      reply: '',
      toolCalls: [],
      durationMs: measuredLatency,
      errorText: res.error ?? `Model returned HTTP ${res.status}: ${res.body.slice(0, 240)}`,
    }
  }

  params.onEndpointHealth('ready', measuredLatency)
  return {
    ok: true,
    reply: res.reply,
    toolCalls: Array.isArray(res.toolCalls) ? res.toolCalls : [],
    usedFallback: res.usedFallback,
    strippedImages: res.strippedImages,
    durationMs: measuredLatency,
  }
}

export class StreamPreviewSession {
  private readonly activeStreamFrames = new Set<string>()
  private readonly preStreamHtmlByFrame = new Map<string, string>()
  private readonly committedFrames = new Set<string>()
  private readonly fallbackFrameId: string | undefined
  private readonly actor: { name: string; color: string }

  constructor(params: { fallbackFrameId?: string; actorName: string; actorColor: string }) {
    this.fallbackFrameId = params.fallbackFrameId
    this.actor = { name: params.actorName, color: params.actorColor }
  }

  markStreaming(frameId: string | undefined): void {
    const cleanId = frameId?.trim()
    if (!cleanId || this.activeStreamFrames.has(cleanId)) return
    this.activeStreamFrames.add(cleanId)
    useStore.getState().setStream(cleanId, this.actor)
  }

  applyPreview(preview: { tool: string; artifactId?: string; html: string }): void {
    const targetId = preview.artifactId?.trim() || this.fallbackFrameId
    if (!targetId) return
    this.markStreaming(targetId)
    const storeNow = useStore.getState()
    const existing = storeNow.canvas?.frames.find((f) => f.id === targetId)
    if (!existing) return
    if (!this.preStreamHtmlByFrame.has(targetId)) {
      this.preStreamHtmlByFrame.set(targetId, existing.html)
    }
    storeNow.patchFrameLocal(targetId, { html: preview.html, updatedAt: Date.now() })
    void showFrameHtml(targetId, preview.html)
  }

  markCommitted(frameId: string | undefined): void {
    const cleanId = frameId?.trim()
    if (cleanId) this.committedFrames.add(cleanId)
  }

  rollbackUncommitted(): void {
    const storeNow = useStore.getState()
    const nowTs = Date.now()
    for (const [frameId, prevHtml] of this.preStreamHtmlByFrame) {
      if (this.committedFrames.has(frameId)) continue
      const existing = storeNow.canvas?.frames.find((f) => f.id === frameId)
      if (existing) {
        storeNow.patchFrameLocal(frameId, { html: prevHtml, updatedAt: nowTs })
        void showFrameHtml(frameId, prevHtml)
      }
    }
  }

  clearStreams(): void {
    for (const fid of this.activeStreamFrames) {
      useStore.getState().setStream(fid, null)
    }
    this.activeStreamFrames.clear()
  }
}
