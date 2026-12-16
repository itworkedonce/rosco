import type { BatchPatchOperation } from '../../../packages/local-contracts/src/index'
import { api } from '../api'
import { getAgentSettings } from '../agentSettings'
import { getCopilotSettings } from '../copilotSettings'
import { useStore } from '../store'
import { applyUiThemeCss, getUiThemeSnapshot } from '../uiTheme'

export interface CopilotPatchProposal {
  artifactId: string
  intent: string
  operations: BatchPatchOperation[]
  applied?: boolean
  appliedDurationMs?: number
}

export interface CopilotUiThemeProposal {
  css: string
  reset?: boolean
  intent: string
  applied?: boolean
  appliedDurationMs?: number
  previousCss?: string
}

export interface CopilotTokenProposal {
  deleteTokens?: string[]
  purgeTokens?: boolean
  intent: string
  applied?: boolean
  appliedDurationMs?: number
  deletedCount?: number
}

export interface CopilotToolCall {
  tool: string
  args: Record<string, unknown>
}

export interface CopilotToolCallsProposal {
  toolCalls: CopilotToolCall[]
  intent: string
  applied?: boolean
  appliedDurationMs?: number
  results?: Array<{ tool: string; ok: boolean; summary: string }>
}

export type CopilotEndpointStatus = 'idle' | 'checking' | 'ready' | 'offline' | 'key-required'

export interface CopilotMessage {
  id: string
  canvasId: string
  role: 'user' | 'assistant'
  text: string
  scopeLabel?: string
  modelName?: string
  modelDurationMs?: number
  usedScreenshot?: boolean
  status: 'streaming' | 'done' | 'error'
  proposal?: CopilotPatchProposal
  uiThemeProposal?: CopilotUiThemeProposal
  tokenProposal?: CopilotTokenProposal
  toolCallsProposal?: CopilotToolCallsProposal
  createdAt: number
}

export interface AgentToolImage {
  mimeType: string
  data: string
}

export const READ_ONLY_MCP_TOOLS = new Set([
  'list_artifacts',
  'read_artifact',
  'query_tokens',
  'get_design_rules',
  'check_tokens',
  'inspect_layout',
  'get_computed_bounds',
  'capture_screenshot',
  'get_selection',
  'list_plugins',
  'read_plugin',
  'get_plugin_contract',
  'get_ui_theme',
])

const ARTIFACT_TARGET_TOOLS = new Set([
  'batch_patch',
  'patch_node',
  'write_html',
  'delete_artifact',
  'check_tokens',
  'inspect_layout',
  'get_computed_bounds',
  'capture_screenshot',
])

function isBatchOpRecord(val: unknown): val is BatchPatchOperation {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val))
}

function isToolCallRecord(val: unknown): val is CopilotToolCall {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false
  const rec = val as Record<string, unknown>
  return typeof rec.tool === 'string' && rec.tool.trim().length > 0
}

export function parseCopilotPatchProposal(
  reply: string,
  fallbackArtifactId: string | undefined,
  promptIntent: string,
): CopilotPatchProposal | undefined {
  const codeBlockRe = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = codeBlockRe.exec(reply)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        const ops = parsed.filter(isBatchOpRecord)
        if (ops.length > 0 && fallbackArtifactId) {
          return { artifactId: fallbackArtifactId, intent: promptIntent, operations: ops }
        }
      } else if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>
        if (Array.isArray(rec.operations)) {
          const ops = rec.operations.filter(isBatchOpRecord)
          const artifactId =
            typeof rec.artifactId === 'string' && rec.artifactId.trim() ? rec.artifactId.trim() : fallbackArtifactId
          const intent = typeof rec.intent === 'string' && rec.intent.trim() ? rec.intent.trim() : promptIntent
          if (ops.length > 0 && artifactId) {
            return { artifactId, intent, operations: ops }
          }
        }
      }
    } catch {
      /* ignore non-JSON fenced blocks */
    }
  }
  return undefined
}

export function parseCopilotUiThemeProposal(reply: string, promptIntent: string): CopilotUiThemeProposal | undefined {
  const jsonBlockRe = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = jsonBlockRe.exec(reply)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        const intent = typeof rec.intent === 'string' && rec.intent.trim() ? rec.intent.trim() : promptIntent
        if (rec.uiThemeReset === true) {
          return { css: '', reset: true, intent }
        }
        if (typeof rec.uiThemeCss === 'string' && rec.uiThemeCss.trim()) {
          return { css: rec.uiThemeCss.trim(), intent }
        }
      }
    } catch {
      /* ignore non-JSON fenced blocks */
    }
  }

  const cssBlockRe = /```css\s*([\s\S]*?)```/gi
  while ((match = cssBlockRe.exec(reply)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    if (raw.includes('data-slot=') || raw.includes('--ui-') || raw.includes('rosco:ui-theme')) {
      return { css: raw, intent: promptIntent }
    }
  }

  return undefined
}

export function parseCopilotTokenProposal(reply: string, promptIntent: string): CopilotTokenProposal | undefined {
  const jsonBlockRe = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = jsonBlockRe.exec(reply)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        const intent = typeof rec.intent === 'string' && rec.intent.trim() ? rec.intent.trim() : promptIntent
        if (rec.purgeTokens === true) {
          return { purgeTokens: true, intent }
        }
        if (Array.isArray(rec.deleteTokens)) {
          const names = rec.deleteTokens
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter((item) => item.length > 0)
          if (names.length > 0) {
            return { deleteTokens: names, intent }
          }
        }
      }
    } catch {
      /* ignore non-JSON fenced blocks */
    }
  }
  return undefined
}

export function parseCopilotToolCallsProposal(
  reply: string,
  promptIntent: string,
): CopilotToolCallsProposal | undefined {
  const jsonBlockRe = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = jsonBlockRe.exec(reply)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        const intent = typeof rec.intent === 'string' && rec.intent.trim() ? rec.intent.trim() : promptIntent
        if (typeof rec.tool === 'string' && rec.tool.trim()) {
          const args =
            rec.args && typeof rec.args === 'object' && !Array.isArray(rec.args)
              ? (rec.args as Record<string, unknown>)
              : {}
          return { toolCalls: [{ tool: rec.tool.trim(), args }], intent }
        }
        if (Array.isArray(rec.toolCalls)) {
          const calls = rec.toolCalls.filter(isToolCallRecord).map((c) => ({
            tool: c.tool.trim(),
            args: c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {},
          }))
          if (calls.length > 0) {
            return { toolCalls: calls, intent }
          }
        }
      }
    } catch {
      /* ignore non-JSON fenced blocks */
    }
  }
  return undefined
}

export function summarizeMcpContent(content: Array<{ type: string; text?: string }>): string {
  const texts = content.map((c) => (typeof c.text === 'string' ? c.text : '')).filter((t) => t.length > 0)
  return texts.join('\n').slice(0, 4000) || '(ok)'
}

export function extractMcpImages(content: Array<{ type: string; data?: string; mimeType?: string }>): AgentToolImage[] {
  const images: AgentToolImage[] = []
  for (const item of content) {
    if (item.type === 'image' && typeof item.data === 'string' && item.data.length > 0) {
      images.push({ mimeType: item.mimeType || 'image/png', data: item.data })
      if (images.length >= 2) break
    }
  }
  return images
}

export function flyToFrameWhenReady(frameId: string, options: { select?: boolean } = {}): void {
  const cleanId = frameId.trim()
  if (!cleanId) return
  const focusNow = (): boolean => {
    const store = useStore.getState()
    if (!store.canvas?.frames.some((f) => f.id === cleanId)) return false
    if (options.select !== false) store.select(cleanId)
    store.requestFlyTo(cleanId)
    return true
  }
  if (focusNow()) return

  let done = false
  const finish = () => {
    if (done) return
    done = true
    unsub()
    clearTimeout(timer)
  }
  const unsub = useStore.subscribe(() => {
    if (focusNow()) finish()
  })
  const timer = setTimeout(finish, 2500)
}

export function extractTargetFrameIdFromMcpResult(
  tool: string,
  args: Record<string, unknown>,
  summaryText: string,
): string | null {
  try {
    const parsed = JSON.parse(summaryText) as Record<string, unknown>
    if (tool === 'write_html') {
      const art = parsed.artifact as Record<string, unknown> | undefined
      if (art && typeof art.id === 'string' && art.id.trim()) return art.id.trim()
      if (typeof args.artifactId === 'string' && args.artifactId.trim()) return args.artifactId.trim()
    }
    if (tool === 'promote_to_artifact') {
      const created = Array.isArray(parsed.created) ? parsed.created : []
      const first = created[0] as Record<string, unknown> | undefined
      if (first && typeof first.id === 'string' && first.id.trim()) return first.id.trim()
    }
    if (tool === 'arrange_artifacts') {
      const frames = Array.isArray(parsed.frames) ? parsed.frames : []
      const first = frames[0] as Record<string, unknown> | undefined
      if (first && typeof first.id === 'string' && first.id.trim()) return first.id.trim()
    }
  } catch {
    if (tool === 'write_html' && typeof args.artifactId === 'string' && args.artifactId.trim()) {
      return args.artifactId.trim()
    }
  }
  return null
}

export function normalizeSingleToolCall(call: CopilotToolCall, explicitFallbackArtifactId?: string): CopilotToolCall {
  const state = useStore.getState()
  const fallbackId = state.selectedElement?.selector ?? 'body'
  const fallbackArtifactId =
    explicitFallbackArtifactId ?? state.selectedElement?.frameId ?? state.selectedId ?? state.canvas?.frames[0]?.id

  if (call.tool === 'delete_artifact') {
    const artifactId =
      (typeof call.args.artifactId === 'string' && call.args.artifactId.trim()) ||
      (typeof call.args.id === 'string' && call.args.id.trim()) ||
      fallbackArtifactId
    const intent =
      (typeof call.args.intent === 'string' && call.args.intent.trim()) ||
      (artifactId ? `Delete ${artifactId} artboard` : 'Delete artboard')
    const nextArgs: Record<string, unknown> = { ...call.args, intent }
    delete nextArgs.id
    if (artifactId) nextArgs.artifactId = artifactId
    return { ...call, args: nextArgs }
  }

  if (call.tool === 'read_artifact') {
    const id =
      (typeof call.args.id === 'string' && call.args.id.trim()) ||
      (typeof call.args.artifactId === 'string' && call.args.artifactId.trim()) ||
      fallbackArtifactId
    return id ? { ...call, args: { ...call.args, id } } : call
  }

  if (call.tool === 'patch_node') {
    const artifactId = (typeof call.args.artifactId === 'string' && call.args.artifactId.trim()) || fallbackArtifactId
    const nodeId =
      (typeof call.args.nodeId === 'string' && call.args.nodeId.trim()) ||
      (typeof call.args.id === 'string' && call.args.id.trim()) ||
      (typeof call.args.selector === 'string' && call.args.selector.trim()) ||
      fallbackId
    const intent = (typeof call.args.intent === 'string' && call.args.intent.trim()) || `Patch ${nodeId}`
    return {
      ...call,
      args: {
        ...call.args,
        ...(artifactId ? { artifactId } : {}),
        nodeId,
        intent,
      },
    }
  }

  if (call.tool !== 'batch_patch') {
    if (ARTIFACT_TARGET_TOOLS.has(call.tool)) {
      const artifactId = (typeof call.args.artifactId === 'string' && call.args.artifactId.trim()) || fallbackArtifactId
      if (artifactId && call.args.artifactId !== artifactId) {
        return { ...call, args: { ...call.args, artifactId } }
      }
    }
    return call
  }

  if (!Array.isArray(call.args.operations)) return call
  const operations = call.args.operations.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const rec = raw as Record<string, unknown>
    const existing =
      (typeof rec.id === 'string' && rec.id.trim()) ||
      (typeof rec.nodeId === 'string' && rec.nodeId.trim()) ||
      (typeof rec.selector === 'string' && rec.selector.trim()) ||
      (typeof rec.target === 'string' && rec.target.trim()) ||
      ''
    const out: Record<string, unknown> = { ...rec, id: existing || fallbackId }
    if (out.styles === undefined) {
      if (rec.style && typeof rec.style === 'object' && !Array.isArray(rec.style)) {
        out.styles = rec.style
      } else if (rec.css && typeof rec.css === 'object' && !Array.isArray(rec.css)) {
        out.styles = rec.css
      } else if (rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)) {
        const payload = rec.payload as Record<string, unknown>
        if (payload.styles && typeof payload.styles === 'object' && !Array.isArray(payload.styles)) {
          out.styles = payload.styles
        } else if (rec.action === 'update_styles') {
          out.styles = payload
        }
        if (out.text === undefined && typeof payload.text === 'string') {
          out.text = payload.text
        }
      }
    }
    if (out.text === undefined && typeof rec.textContent === 'string') {
      out.text = rec.textContent
    }
    if (
      out.attrs === undefined &&
      rec.attributes &&
      typeof rec.attributes === 'object' &&
      !Array.isArray(rec.attributes)
    ) {
      out.attrs = rec.attributes
    }
    return out
  })
  const artifactId =
    typeof call.args.artifactId === 'string' && call.args.artifactId.trim() ? call.args.artifactId : fallbackArtifactId
  const intent =
    typeof call.args.intent === 'string' && call.args.intent.trim() ? call.args.intent.trim() : 'Batch DOM patch'
  return {
    ...call,
    args: {
      ...call.args,
      ...(artifactId ? { artifactId } : {}),
      intent,
      operations,
    },
  }
}

export function normalizeToolCalls(
  toolCalls: CopilotToolCallsProposal['toolCalls'],
): CopilotToolCallsProposal['toolCalls'] {
  return toolCalls.map((call) => normalizeSingleToolCall(call))
}

export function recordCopilotActivity(message: string, frameId?: string): void {
  const settings = getCopilotSettings()
  const agentSettings = getAgentSettings()
  const activeProfile = agentSettings.providers[agentSettings.activeProvider]
  const actorName = settings.model || activeProfile.model || 'Rosco'
  useStore.getState().pushActivity({
    id: `copilot-act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    actorName,
    actorKind: 'agent',
    actorColor: 'var(--brand, #f97316)',
    message,
    ...(frameId ? { frameId } : {}),
    at: Date.now(),
  })
}

export type UpdateMessageFn = (id: string, patch: Partial<CopilotMessage>) => void

export async function executeCopilotPatchProposal(
  messageId: string,
  proposal: CopilotPatchProposal,
  updateMessage: UpdateMessageFn,
): Promise<void> {
  const startedAt = performance.now()
  const res = await api.batchPatch(proposal.artifactId, proposal.operations, proposal.intent)
  const fallbackMs = Math.max(0.1, performance.now() - startedAt)
  if (!res.ok) {
    throw new Error(res.reason ?? 'Batch patch failed')
  }
  const appliedDurationMs = typeof res.durationMs === 'number' ? res.durationMs : fallbackMs
  const undoState = await api.getAiUndo().catch(() => null)
  if (undoState) {
    useStore.getState().setAiUndo(undoState)
  }
  useStore.getState().bumpTokenTick()
  updateMessage(messageId, {
    proposal: {
      ...proposal,
      applied: true,
      appliedDurationMs,
    },
  })
  useStore.getState().pushNotice(`Applied "${proposal.intent}" (${appliedDurationMs.toFixed(1)} ms)`)
  recordCopilotActivity(`Applied "${proposal.intent}" (${proposal.operations.length} op(s))`, proposal.artifactId)
}

export async function executeCopilotUiThemeProposal(
  messageId: string,
  proposal: CopilotUiThemeProposal,
  updateMessage: UpdateMessageFn,
): Promise<void> {
  const previousCss = proposal.previousCss ?? getUiThemeSnapshot().css
  const startedAt = performance.now()
  const res = proposal.reset ? await api.resetUiTheme() : await api.saveUiTheme(proposal.css)
  const appliedDurationMs = Math.max(0.1, performance.now() - startedAt)
  applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
  updateMessage(messageId, {
    uiThemeProposal: {
      ...proposal,
      applied: true,
      appliedDurationMs,
      previousCss,
    },
  })
  useStore
    .getState()
    .pushNotice(proposal.reset ? 'Reset studio UI theme overrides' : `Applied UI theme "${proposal.intent}"`)
  recordCopilotActivity(proposal.reset ? 'Reset studio UI theme overrides' : `Applied UI theme "${proposal.intent}"`)
}

export async function executeRevertUiThemeProposal(
  messageId: string,
  proposal: CopilotUiThemeProposal,
  updateMessage: UpdateMessageFn,
): Promise<void> {
  const prev = proposal.previousCss ?? ''
  const res = prev.trim() === '' ? await api.resetUiTheme() : await api.saveUiTheme(prev)
  applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
  updateMessage(messageId, {
    uiThemeProposal: {
      ...proposal,
      applied: false,
    },
  })
  useStore.getState().pushNotice(`Reverted UI theme "${proposal.intent}"`)
}

export async function undoCopilotAiEdit(): Promise<void> {
  const res = await api.undoAiEdit()
  if (!res.ok) {
    throw new Error(res.error ?? 'Nothing to undo')
  }
  useStore.getState().setAiUndo(res.aiUndo)
  useStore.getState().bumpTokenTick()
  useStore.getState().pushNotice(`Reverted "${res.revertedIntent ?? 'AI edit'}" in ${res.durationMs.toFixed(2)} ms`)
}

export async function executeCopilotTokenProposal(
  messageId: string,
  proposal: CopilotTokenProposal,
  updateMessage: UpdateMessageFn,
): Promise<void> {
  const store = useStore.getState()
  const canvasId = store.canvas?.id
  if (!canvasId) throw new Error('No active canvas')
  const startedAt = performance.now()
  const res = await api.deleteTokens(canvasId, {
    names: proposal.deleteTokens,
    purgeAll: proposal.purgeTokens,
    intent: proposal.intent,
  })
  const appliedDurationMs = Math.max(0.1, performance.now() - startedAt)
  store.setTokensLocal(res.tokens, store.canvas?.tokenThemes ?? [])
  const undoState = await api.getAiUndo().catch(() => null)
  if (undoState) {
    store.setAiUndo(undoState)
  }
  store.bumpTokenTick()
  updateMessage(messageId, {
    tokenProposal: {
      ...proposal,
      applied: true,
      appliedDurationMs,
      deletedCount: res.deleted.length,
    },
  })
  store.pushNotice(
    proposal.purgeTokens
      ? `Purged ${res.deleted.length} token(s) from tokens.css (${appliedDurationMs.toFixed(1)} ms)`
      : `Deleted ${res.deleted.length} token(s) from tokens.css (${appliedDurationMs.toFixed(1)} ms)`,
  )
  recordCopilotActivity(
    proposal.purgeTokens
      ? `Purged ${res.deleted.length} token(s) from tokens.css`
      : `Deleted ${res.deleted.length} token(s) from tokens.css`,
  )
}

export async function executeCopilotToolCallsProposal(
  messageId: string,
  proposal: CopilotToolCallsProposal,
  updateMessage: UpdateMessageFn,
): Promise<void> {
  const startedAt = performance.now()
  const normalizedCalls = normalizeToolCalls(proposal.toolCalls)
  const undoCoalesceKey = `proposal-${messageId}`
  const existingBefore = new Set((useStore.getState().canvas?.frames ?? []).map((f) => f.id))
  const batchRes = await api.callMcpTools(normalizedCalls, { undoCoalesceKey })
  const results = (batchRes.results ?? []).map((r) => ({
    tool: r.tool,
    ok: r.ok && !r.isError,
    summary: summarizeMcpContent(r.content),
  }))

  if (!batchRes.ok || batchRes.isError) {
    const failed = typeof batchRes.failedIndex === 'number' ? results[batchRes.failedIndex] : results.find((r) => !r.ok)
    throw new Error(
      batchRes.error ?? (failed ? `${failed.tool} failed: ${failed.summary}` : 'MCP tool execution failed.'),
    )
  }

  for (let i = 0; i < normalizedCalls.length; i++) {
    const call = normalizedCalls[i]!
    const resItem = results[i]
    if (!resItem?.ok) continue
    if (call.tool === 'write_html' || call.tool === 'promote_to_artifact') {
      const createdId = extractTargetFrameIdFromMcpResult(call.tool, call.args, resItem.summary)
      if (createdId && !existingBefore.has(createdId)) {
        flyToFrameWhenReady(createdId, { select: true })
        break
      }
    } else if (call.tool === 'arrange_artifacts') {
      const firstMoved = extractTargetFrameIdFromMcpResult(call.tool, call.args, resItem.summary)
      if (firstMoved) {
        flyToFrameWhenReady(firstMoved, { select: false })
        break
      }
    }
  }

  const touchedUiTheme = proposal.toolCalls.some((c) => c.tool === 'update_ui_theme')
  const appliedDurationMs =
    typeof batchRes.durationMs === 'number' ? batchRes.durationMs : Math.max(0.1, performance.now() - startedAt)
  const store = useStore.getState()
  const undoState = await api.getAiUndo().catch(() => null)
  if (undoState) {
    store.setAiUndo(undoState)
  }
  if (touchedUiTheme) {
    const uiTheme = await api.getUiTheme().catch(() => null)
    if (uiTheme) {
      applyUiThemeCss(uiTheme.css, { updatedAt: uiTheme.updatedAt })
    }
  }
  store.bumpTokenTick()
  updateMessage(messageId, {
    toolCallsProposal: {
      ...proposal,
      applied: true,
      appliedDurationMs,
      results,
    },
  })
  store.pushNotice(`Applied ${proposal.toolCalls.length} MCP tool call(s) (${appliedDurationMs.toFixed(1)} ms)`)
  recordCopilotActivity(`${proposal.intent} (${proposal.toolCalls.map((c) => c.tool).join(', ')})`)
}
