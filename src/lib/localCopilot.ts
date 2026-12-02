import { create } from 'zustand'
import type { BatchPatchOperation } from '../../packages/local-contracts/src/index'
import { api } from './api'
import { getAgentSettings } from './agentSettings'
import { getCopilotSettings } from './copilotSettings'
import { pickedSelectors, useStore } from './store'

export interface CopilotPatchProposal {
  artifactId: string
  intent: string
  operations: BatchPatchOperation[]
  applied?: boolean
  appliedDurationMs?: number
}

export interface CopilotMessage {
  id: string
  canvasId: string
  role: 'user' | 'assistant'
  text: string
  scopeLabel?: string
  status: 'streaming' | 'done' | 'error'
  proposal?: CopilotPatchProposal
  createdAt: number
}

interface LocalCopilotState {
  messages: CopilotMessage[]
  busy: boolean
  addMessage: (msg: CopilotMessage) => void
  updateMessage: (id: string, patch: Partial<CopilotMessage>) => void
  clearMessages: (canvasId: string) => void
  setBusy: (busy: boolean) => void
}

export const useLocalCopilot = create<LocalCopilotState>((set) => ({
  messages: [],
  busy: false,
  addMessage: (msg) => set((s) => ({ messages: [...s.messages, msg].slice(-40) })),
  updateMessage: (id, patch) =>
    set((s) => ({
      messages: s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    })),
  clearMessages: (canvasId) => set((s) => ({ messages: s.messages.filter((m) => m.canvasId !== canvasId) })),
  setBusy: (busy) => set({ busy }),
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

function buildSystemPrompt(): string {
  const state = useStore.getState()
  const canvas = state.canvas
  const frameId = state.selectedElement?.frameId ?? state.selectedId ?? canvas?.frames[0]?.id ?? 'none'
  const frame = canvas?.frames.find((f) => f.id === frameId)
  const picked = state.selectedElement ? pickedSelectors(state) : []
  const tokensPreview = (canvas?.tokens ?? [])
    .slice(0, 16)
    .map((t) => `${t.name}: ${t.value}`)
    .join(', ')

  return [
    'You are the local AI Design Copilot inside Doop Studio.',
    `Active artboard: ${frame ? `${frame.id} (${frame.width}x${frame.height})` : 'none'}.`,
    `Selected selectors: ${picked.length > 0 ? picked.join(', ') : 'none'}.`,
    `Design tokens: ${tokensPreview || 'none'}.`,
    'When proposing DOM or token edits, include a fenced ```json block matching:',
    '{"artifactId": "<frameId>", "intent": "<short summary>", "operations": [{"id": "<data-doop-id>", "styles": {...}, "text": "..."}]}',
  ].join('\n')
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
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
  const activeProfile = agentSettings.providers[agentSettings.activeProvider]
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
    status: 'streaming',
    createdAt: now + 1,
  })

  try {
    const systemPrompt = buildSystemPrompt()
    const payload = isAnthropic
      ? JSON.stringify({
          model,
          max_tokens: 4096,
          system: systemPrompt,
          messages: [{ role: 'user', content: clean }],
        })
      : JSON.stringify({
          model,
          stream: false,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: clean },
          ],
        })

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (isAnthropic && apiKey) {
      headers['x-api-key'] = apiKey
      headers['anthropic-version'] = '2023-06-01'
    } else if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }

    const res = useLoopback
      ? await api.pluginFetch({
          url: endpoint,
          method: 'POST',
          headers,
          body: payload,
        })
      : await api.copilotChat({
          url: endpoint,
          headers,
          body: payload,
        })

    if (!res.ok) {
      copilot.updateMessage(assistantId, {
        status: 'error',
        text: `Model returned HTTP ${res.status}: ${res.body.slice(0, 240)}`,
      })
      return
    }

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

    const proposal = parseCopilotPatchProposal(reply, fallbackFrameId, clean.slice(0, 60))
    copilot.updateMessage(assistantId, {
      status: 'done',
      text: reply,
      ...(proposal ? { proposal } : {}),
    })
  } catch (err) {
    copilot.updateMessage(assistantId, {
      status: 'error',
      text: `Model inference unavailable (${endpoint}): ${err instanceof Error ? err.message : String(err)}`,
    })
  } finally {
    copilot.setBusy(false)
  }
}

export async function applyCopilotProposal(messageId: string, proposal: CopilotPatchProposal): Promise<void> {
  const res = await api.batchPatch(proposal.artifactId, proposal.operations, proposal.intent)
  if (!res.ok) {
    throw new Error(res.reason ?? 'Batch patch failed')
  }
  const undoState = await api.getAiUndo().catch(() => null)
  if (undoState) {
    useStore.getState().setAiUndo(undoState)
  }
  useStore.getState().bumpTokenTick()
  useLocalCopilot.getState().updateMessage(messageId, {
    proposal: {
      ...proposal,
      applied: true,
      ...(typeof res.durationMs === 'number' ? { appliedDurationMs: res.durationMs } : {}),
    },
  })
  const timing = typeof res.durationMs === 'number' ? ` (${res.durationMs.toFixed(1)} ms)` : ''
  useStore.getState().pushNotice(`Applied "${proposal.intent}"${timing}`)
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
