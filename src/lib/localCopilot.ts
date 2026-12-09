import { create } from 'zustand'
import type { BatchPatchOperation } from '../../packages/local-contracts/src/index'
import { AGENT_ROLES, mentionedRoles } from '../../shared/agents'
import { api, registerCommentAgentHook } from './api'
import { AGENT_PROVIDERS, getAgentSettings } from './agentSettings'
import { getCopilotSettings } from './copilotSettings'
import { pickedSelectors, useStore } from './store'
import { applyUiThemeCss, getUiThemeSnapshot } from './uiTheme'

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
  status: 'streaming' | 'done' | 'error'
  proposal?: CopilotPatchProposal
  uiThemeProposal?: CopilotUiThemeProposal
  tokenProposal?: CopilotTokenProposal
  toolCallsProposal?: CopilotToolCallsProposal
  createdAt: number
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

function isBatchOpRecord(val: unknown): val is BatchPatchOperation {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val))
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

const READ_ONLY_MCP_TOOLS = new Set([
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

function isToolCallRecord(val: unknown): val is CopilotToolCall {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false
  const rec = val as Record<string, unknown>
  return typeof rec.tool === 'string' && rec.tool.trim().length > 0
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

function summarizeArtboardElements(html: string | undefined): string {
  if (!html) return 'none'
  const matches: string[] = []
  const tagRe = /<([a-zA-Z0-9-]+)\b([^>]*\bdata-rosco-id=["']([^"']+)["'][^>]*)>/gi
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(html)) !== null && matches.length < 35) {
    const tag = match[1]?.toLowerCase() ?? 'div'
    const attrs = match[2] ?? ''
    const roscoId = match[3] ?? ''
    if (!roscoId) continue
    const classMatch = attrs.match(/\bclass=["']([^"']+)["']/i)
    const classLabel = classMatch?.[1]?.trim().split(/\s+/).slice(0, 3).join('.') ?? ''
    matches.push(classLabel ? `${roscoId} (<${tag}.${classLabel}>)` : `${roscoId} (<${tag}>)`)
  }
  return matches.length > 0 ? matches.join(', ') : 'none'
}

interface McpToolCatalogEntry {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

let cachedMcpTools: McpToolCatalogEntry[] | null = null

async function ensureMcpToolCatalog(): Promise<McpToolCatalogEntry[]> {
  if (cachedMcpTools) return cachedMcpTools
  try {
    const res = await api.listMcpTools()
    if (res.ok && Array.isArray(res.tools) && res.tools.length > 0) {
      cachedMcpTools = res.tools
      return cachedMcpTools
    }
  } catch {
    /* fallback to empty */
  }
  return cachedMcpTools ?? []
}

function formatSchemaProp(key: string, prop: unknown, requiredSet: Set<string>): string {
  const req = requiredSet.has(key) ? '' : '?'
  if (prop && typeof prop === 'object' && !Array.isArray(prop)) {
    const rec = prop as Record<string, unknown>
    if (Array.isArray(rec.enum)) {
      const vals = rec.enum.map((v) => String(v)).join('|')
      return `${key}${req}: ${vals}`
    }
    if (typeof rec.type === 'string') {
      return `${key}${req}: ${rec.type}`
    }
  }
  return `${key}${req}`
}

function formatMcpToolCatalog(tools: McpToolCatalogEntry[]): string[] {
  return tools.map((tool) => {
    const schema = tool.inputSchema
    const props =
      schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, unknown>)
        : {}
    const requiredSet = new Set(
      Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : [],
    )
    const argsList = Object.entries(props)
      .map(([k, v]) => formatSchemaProp(k, v, requiredSet))
      .join(', ')
    const desc = tool.description ? ` — ${tool.description.split('.')[0]}` : ''
    return `- ${tool.name} ({${argsList}})${desc}`
  })
}

function buildSystemPrompt(tools: McpToolCatalogEntry[]): string {
  const state = useStore.getState()
  const canvas = state.canvas
  const frameId = state.selectedElement?.frameId ?? state.selectedId ?? canvas?.frames[0]?.id ?? 'none'
  const frame = canvas?.frames.find((f) => f.id === frameId)
  const picked = state.selectedElement ? pickedSelectors(state) : []
  const tokensPreview = (canvas?.tokens ?? [])
    .slice(0, 16)
    .map((t) => `${t.name}: ${t.value}`)
    .join(', ')
  const elementsPreview = summarizeArtboardElements(frame?.html)
  const openComments = (state.comments ?? [])
    .filter((c) => !c.parentId && !c.resolvedAt)
    .slice(0, 10)
    .map((root) => {
      const replies = (state.comments ?? [])
        .filter((r) => r.parentId === root.id)
        .map((r) => `${r.from ?? 'user'}: ${r.text}`)
        .join(' | ')
      const target = root.elementId ? `${root.frameId}#${root.elementId}` : (root.frameId ?? 'canvas')
      return `[${target}] "${root.text}"${replies ? ` (replies: ${replies})` : ''}`
    })
  const toolLines =
    tools.length > 0
      ? formatMcpToolCatalog(tools)
      : [
          '- write_html ({artifactId, html, intent})',
          '- update_token ({name, value, type?: color|opacity|radius|spacing|container|breakpoint|fontFamily|fontWeight|fontSize|lineHeight|letterSpacing, theme?, intent})',
          '- batch_patch ({artifactId?, operations, intent})',
        ]

  return [
    'You are the unified AI Design Copilot inside Rosco Studio with full access to Rosco MCP tools.',
    `Active artboard: ${frame ? `${frame.id} (${frame.width}x${frame.height})` : 'none'}.`,
    `Selected selectors: ${picked.length > 0 ? picked.join(', ') : 'none'}.`,
    `Artboard elements (use these exact data-rosco-id values for "id"): ${elementsPreview}.`,
    `Design tokens: ${tokensPreview || 'none'}.`,
    `Open comments: ${openComments.length > 0 ? openComments.join('; ') : 'none'}.`,
    'You can invoke any Rosco MCP tool using a fenced ```json block:',
    '{"toolCalls": [{"tool": "<tool_name>", "args": {...}}], "intent": "<short summary>"}',
    'Or for a single tool: {"tool": "<tool_name>", "args": {...}, "intent": "<short summary>"}',
    'Available MCP tools (exact schemas from Rosco MCP server):',
    ...toolLines,
    'Read-only tools (list_artifacts, read_artifact, query_tokens, get_design_rules, check_tokens, inspect_layout, get_computed_bounds, get_selection, get_ui_theme, list_plugins, read_plugin, get_plugin_contract) execute automatically and return results to you.',
    'Use write_html to create or populate an empty artboard from scratch.',
    'You may also use legacy shortcuts when convenient:',
    '- {"artifactId": "<frameId>", "intent": "<short summary>", "operations": [{"id": "<exact data-rosco-id>", "styles": {...}, "text": "..."}]}',
    '- {"purgeTokens": true, "intent": "<short summary>"} or {"deleteTokens": ["--token-a"], "intent": "<short summary>"}',
    '- {"uiThemeCss": "<css>", "intent": "<short summary>"} or {"uiThemeReset": true, "intent": "<short summary>"}',
    'Keep artwork tokens (design-system/tokens.css) separate from studio shell UI theme overrides (.canvas/ui-theme.css).',
  ].join('\n')
}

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

const COPILOT_CHAT_TIMEOUT_MS = 35_000
const COPILOT_CLI_TIMEOUT_MS = 90_000
let activeCopilotController: AbortController | null = null

export function cancelLocalCopilotPrompt(): boolean {
  if (!activeCopilotController) return false
  activeCopilotController.abort(new DOMException('Cancelled by user', 'AbortError'))
  activeCopilotController = null
  return true
}

interface InferenceTurnResult {
  ok: boolean
  reply: string
  durationMs: number
  errorText?: string
}

async function runInferenceTurn(params: {
  isCli: boolean
  cliHarness?: Parameters<typeof api.cliHarnessChat>[0]['harness']
  isAnthropic: boolean
  useLoopback: boolean
  endpoint: string
  model: string
  apiKey: string
  systemPrompt: string
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  signal: AbortSignal
}): Promise<InferenceTurnResult> {
  const copilot = useLocalCopilot.getState()
  if (params.isCli && params.cliHarness) {
    const promptText =
      params.messages.length === 1
        ? params.messages[0]!.content
        : params.messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content}`).join('\n\n')
    const cliRes = await api.cliHarnessChat(
      {
        harness: params.cliHarness,
        model: params.model,
        systemPrompt: params.systemPrompt,
        prompt: promptText,
        timeoutMs: COPILOT_CLI_TIMEOUT_MS,
      },
      { signal: params.signal },
    )
    if (!cliRes.ok) {
      copilot.setEndpointHealth('offline', cliRes.latencyMs || null)
      return {
        ok: false,
        reply: '',
        durationMs: cliRes.latencyMs,
        errorText: cliRes.error ?? 'CLI harness request failed.',
      }
    }
    copilot.setEndpointHealth('ready', cliRes.latencyMs)
    return { ok: true, reply: cliRes.reply, durationMs: cliRes.latencyMs }
  }

  const payload = params.isAnthropic
    ? JSON.stringify({
        model: params.model,
        max_tokens: 4096,
        system: params.systemPrompt,
        messages: params.messages,
      })
    : JSON.stringify({
        model: params.model,
        stream: false,
        messages: [{ role: 'system', content: params.systemPrompt }, ...params.messages],
      })

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (params.isAnthropic && params.apiKey) {
    headers['x-api-key'] = params.apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`
  }

  const startedAt = performance.now()
  const res = params.useLoopback
    ? await api.pluginFetch({ url: params.endpoint, method: 'POST', headers, body: payload }, { signal: params.signal })
    : await api.copilotChat({ url: params.endpoint, headers, body: payload }, { signal: params.signal })
  const measuredLatency = Math.max(1, Math.round(performance.now() - startedAt))

  if (!res.ok) {
    copilot.setEndpointHealth('offline', measuredLatency)
    return {
      ok: false,
      reply: '',
      durationMs: measuredLatency,
      errorText: `Model returned HTTP ${res.status}: ${res.body.slice(0, 240)}`,
    }
  }

  copilot.setEndpointHealth('ready', measuredLatency)
  let reply = res.body
  try {
    const parsed = JSON.parse(res.body) as {
      message?: { content?: string }
      choices?: Array<{ message?: { content?: string } }>
      content?: Array<{ text?: string }>
      response?: string
    }
    reply =
      parsed.message?.content ??
      parsed.choices?.[0]?.message?.content ??
      parsed.content?.[0]?.text ??
      parsed.response ??
      res.body
  } catch {
    /* raw body fallback */
  }
  return { ok: true, reply, durationMs: measuredLatency }
}

function summarizeMcpContent(content: Array<{ type: string; text?: string }>): string {
  const texts = content.map((c) => (typeof c.text === 'string' ? c.text : '')).filter((t) => t.length > 0)
  return texts.join('\n').slice(0, 4000) || '(ok)'
}

export async function submitLocalCopilotPrompt(params: {
  canvasId: string
  prompt: string
  scopeLabel?: string
  targetArtifactId?: string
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
  const isAnthropic = agentSettings.activeProvider === 'anthropic'
  const useLoopback = isLoopbackUrl(endpoint) && !apiKey && !isAnthropic

  const now = Date.now()
  const userId = `u-${now}`
  const assistantId = `a-${now}`
  const fallbackFrameId =
    params.targetArtifactId ??
    useStore.getState().selectedElement?.frameId ??
    useStore.getState().selectedId ??
    useStore.getState().canvas?.frames[0]?.id

  const controller = new AbortController()
  activeCopilotController = controller
  const timeoutMs = isCli ? COPILOT_CLI_TIMEOUT_MS : COPILOT_CHAT_TIMEOUT_MS
  const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])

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

  try {
    const mcpTools = await ensureMcpToolCatalog()
    const systemPrompt = buildSystemPrompt(mcpTools)
    const intent = clean.slice(0, 60)
    const conversation: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: clean }]
    let reply = ''
    let modelDurationMs = 0
    const MAX_TOOL_TURNS = 4

    for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
      const turnRes = await runInferenceTurn({
        isCli,
        cliHarness: activeMeta?.cliHarness,
        isAnthropic,
        useLoopback,
        endpoint,
        model,
        apiKey,
        systemPrompt,
        messages: conversation,
        signal: requestSignal,
      })
      modelDurationMs += turnRes.durationMs
      if (!turnRes.ok) {
        copilot.updateMessage(assistantId, {
          status: 'error',
          modelDurationMs: turnRes.durationMs || undefined,
          text: turnRes.errorText ?? 'Model request failed.',
        })
        return
      }
      reply = turnRes.reply

      const toolCalls = parseCopilotToolCallsProposal(reply, intent)
      const allReadOnly =
        toolCalls !== undefined &&
        toolCalls.toolCalls.length > 0 &&
        toolCalls.toolCalls.every((c) => READ_ONLY_MCP_TOOLS.has(c.tool))

      if (!allReadOnly || turn === MAX_TOOL_TURNS - 1) {
        break
      }

      const toolResults = await Promise.all(
        toolCalls.toolCalls.map(async (call) => {
          const res = await api.callMcpTool(call.tool, call.args)
          return {
            tool: call.tool,
            ok: res.ok && !res.isError,
            output: res.error ?? summarizeMcpContent(res.content),
          }
        }),
      )
      conversation.push({ role: 'assistant', content: reply })
      conversation.push({
        role: 'user',
        content: [
          'MCP tool results:',
          ...toolResults.map((r) => `[${r.tool}] (${r.ok ? 'ok' : 'error'}):\n${r.output}`),
          'Continue and respond to the original user request (or emit the mutating toolCalls JSON).',
        ].join('\n\n'),
      })
    }

    const toolCallsProposal = parseCopilotToolCallsProposal(reply, intent)
    const proposal = toolCallsProposal ? undefined : parseCopilotPatchProposal(reply, fallbackFrameId, intent)
    const uiThemeProposal = toolCallsProposal ? undefined : parseCopilotUiThemeProposal(reply, intent)
    const tokenProposal = toolCallsProposal ? undefined : parseCopilotTokenProposal(reply, intent)
    copilot.updateMessage(assistantId, {
      status: 'done',
      text: reply,
      modelDurationMs,
      ...(toolCallsProposal ? { toolCallsProposal } : {}),
      ...(proposal ? { proposal } : {}),
      ...(uiThemeProposal ? { uiThemeProposal } : {}),
      ...(tokenProposal ? { tokenProposal } : {}),
    })
  } catch (err) {
    if (controller.signal.aborted) {
      copilot.updateMessage(assistantId, {
        status: 'error',
        text: 'Request cancelled.',
      })
      return
    }
    copilot.setEndpointHealth('offline', null)
    const isTimeout = err instanceof Error && err.name === 'TimeoutError'
    copilot.updateMessage(assistantId, {
      status: 'error',
      text: isTimeout
        ? `Model request timed out after ${Math.round(timeoutMs / 1000)}s (${endpoint}).`
        : `Model inference unavailable (${endpoint}): ${err instanceof Error ? err.message : String(err)}`,
    })
  } finally {
    if (activeCopilotController === controller) {
      activeCopilotController = null
    }
    copilot.setBusy(false)
  }
}

function recordCopilotActivity(message: string, frameId?: string): void {
  const settings = getCopilotSettings()
  const agentSettings = getAgentSettings()
  const activeProfile = agentSettings.providers[agentSettings.activeProvider]
  const actorName = settings.model || activeProfile.model || 'Copilot'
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

export async function applyCopilotProposal(messageId: string, proposal: CopilotPatchProposal): Promise<void> {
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
  useLocalCopilot.getState().updateMessage(messageId, {
    proposal: {
      ...proposal,
      applied: true,
      appliedDurationMs,
    },
  })
  useStore.getState().pushNotice(`Applied "${proposal.intent}" (${appliedDurationMs.toFixed(1)} ms)`)
  recordCopilotActivity(`Applied "${proposal.intent}" (${proposal.operations.length} op(s))`, proposal.artifactId)
}

export async function applyCopilotUiThemeProposal(messageId: string, proposal: CopilotUiThemeProposal): Promise<void> {
  const previousCss = getUiThemeSnapshot().css
  const startedAt = performance.now()
  const res = proposal.reset ? await api.resetUiTheme() : await api.saveUiTheme(proposal.css)
  const appliedDurationMs = Math.max(0.1, performance.now() - startedAt)
  applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
  useLocalCopilot.getState().updateMessage(messageId, {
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

export async function revertCopilotUiThemeProposal(messageId: string, proposal: CopilotUiThemeProposal): Promise<void> {
  const prev = proposal.previousCss ?? ''
  const res = prev.trim() === '' ? await api.resetUiTheme() : await api.saveUiTheme(prev)
  applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
  useLocalCopilot.getState().updateMessage(messageId, {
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

export async function applyCopilotTokenProposal(messageId: string, proposal: CopilotTokenProposal): Promise<void> {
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
  useLocalCopilot.getState().updateMessage(messageId, {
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

export async function applyCopilotToolCallsProposal(
  messageId: string,
  proposal: CopilotToolCallsProposal,
): Promise<void> {
  const startedAt = performance.now()
  const batchRes = await api.callMcpTools(proposal.toolCalls)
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
  useLocalCopilot.getState().updateMessage(messageId, {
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

async function handleCommentAgentMention(
  comment: import('../../shared/types').ElementComment,
  text: string,
): Promise<void> {
  const store = useStore.getState()
  const roster = store.canvas?.team ?? AGENT_ROLES
  const matchedRoles = mentionedRoles(text, roster)
  const promptMention = text.match(/@(canvas|copilot)\b/i)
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

  store.setPanelTab('tasks')
  await submitLocalCopilotPrompt({
    canvasId,
    prompt,
    scopeLabel: targetLabel,
    targetArtifactId: targetFrameId,
  })

  if (promptMention?.[1]?.toLowerCase() === 'copilot') return
  const latest = [...useLocalCopilot.getState().messages]
    .reverse()
    .find((m) => m.canvasId === canvasId && m.role === 'assistant')
  if (!latest) return
  if (latest.toolCallsProposal) {
    await applyCopilotToolCallsProposal(latest.id, latest.toolCallsProposal)
  } else if (latest.proposal) {
    await applyCopilotProposal(latest.id, latest.proposal)
  } else if (latest.tokenProposal) {
    await applyCopilotTokenProposal(latest.id, latest.tokenProposal)
  }
}

registerCommentAgentHook((comment, text) => {
  void handleCommentAgentMention(comment, text).catch((err) => {
    useStore.getState().pushNotice(err instanceof Error ? err.message : 'Comment agent execution failed')
  })
})
