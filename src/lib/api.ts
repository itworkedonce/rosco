import { useStore } from './store'
import { frameHtmlReady } from './pages'
import { COMPOSES_HEADER } from '../../shared/frameCompose'
import { frameSource } from './frameCompose'
import type { StackWrite } from '../../shared/frameStack'
import type { WebhookDeliveryResult, WebhookEventType, WebhookInfo } from '../../shared/webhooks'
import type {
  AiUndoState,
  ClientCanvas,
  CanvasMeta,
  ElementComment,
  Frame,
  MissingTokenReference,
  PluginConfig,
  PluginSummary,
  SessionStateInfo,
  TokenDiffReport,
  TokenGardenReport,
  WireCanvas,
  WorkspaceInfo,
} from '../../shared/types'
import type { CommentAnchorInput } from '../../shared/comments'
import type {
  ComponentCode,
  ComponentProp,
  ComponentSnapshot,
  PartOverride,
  WireComponentDef,
} from '../../shared/components'

/** What the server says about a component beyond the definition itself. */
export interface ComponentInfo {
  id: string
  name: string
  signature: string
  description?: string
  usage: string
  instances: number
  main_missing?: boolean
  code?: ComponentCode
  library_update_available?: { from_rev: number; to_rev: number; canvas_id: string }
  rev: number
  usage_by_frame: { id: string; name: string; instances: number; approved: boolean }[]
}

export interface ComponentImpact {
  component: WireComponentDef
  impact: {
    instances: number
    frames: { id: string; name: string; instances: number; approved: boolean }[]
    approvals_affected: number
  }
}

export interface InstanceChangeInput {
  instanceId: string
  props?: Record<string, string>
  overrides?: Record<string, PartOverride>
  reset?: boolean | string[]
  detach?: boolean
}
import type { CustomFont } from '../../shared/fonts'
import type { CanvasSkills, Skill } from '../../shared/skills'
import type { AgentRole } from '../../shared/agents'
import type { DesignToken, DesignTokenInput, ThemeRename, TokenEdit, TokenResult } from '../../shared/designTokens'
import type {
  BatchPatchOperation,
  BatchPatchResult,
  ComputedBoundsResult,
  DomPatchOp,
  DomPatchResult,
} from '../../packages/local-contracts/src/index'

/** someone a comment may @mention */
export interface CanvasPerson {
  id: string
  name: string
  image?: string
}

import { getIdentity } from './identity'

function agentScope(workspaceId: string | undefined): string {
  return workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ''
}

function actor() {
  const { clientId, name } = getIdentity()
  return { clientId, name, kind: 'user' as const }
}

export class ApiError extends Error {
  status: number
  body: Record<string, unknown>
  constructor(status: number, text: string) {
    super(`${status} ${text}`)
    this.status = status
    try {
      this.body = JSON.parse(text)
    } catch {
      this.body = {}
    }
  }
}

export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return String(err.body.error ?? err.body.message ?? fallback)
  return fallback
}

export async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    /* this client composes frames itself, so answers carry their source */
    headers: { 'Content-Type': 'application/json', [COMPOSES_HEADER]: '1' },
    ...init,
  })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  return res.json()
}

let commentAgentHook: ((comment: ElementComment, text: string) => void) | null = null

export function registerCommentAgentHook(fn: (comment: ElementComment, text: string) => void): void {
  commentAgentHook = fn
}

export const api = {
  listWebhooks: () => req<WebhookInfo[]>('/api/webhooks'),
  createWebhook: (input: { url: string; events: WebhookEventType[] }) =>
    req<WebhookInfo & { secret: string }>('/api/webhooks', { method: 'POST', body: JSON.stringify(input) }),
  updateWebhook: (id: string, patch: { url?: string; events?: WebhookEventType[]; enabled?: boolean }) =>
    req<WebhookInfo>(`/api/webhooks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteWebhook: (id: string) => req<{ ok: boolean }>(`/api/webhooks/${id}`, { method: 'DELETE' }),
  /* font libraries: workspace fonts (.canvas/fonts.json + tokens.css) */
  getFontsState: () => req<{ googleFonts: string[]; customFonts: CustomFont[] }>('/api/fonts'),
  setGoogleFonts: (families: string[]) =>
    req<{ googleFonts: string[]; customFonts: CustomFont[] }>('/api/fonts/google', {
      method: 'PUT',
      body: JSON.stringify({ families }),
    }),
  listFonts: (workspaceId?: string) =>
    req<CustomFont[]>(`/api/canvases/${encodeURIComponent(workspaceId || 'default')}/fonts`),
  uploadFont: (file: File, _workspaceId?: string, meta?: { family?: string; weight?: string; style?: string }) =>
    req<CustomFont>('/api/fonts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        ...(meta?.family?.trim() ? { 'X-Font-Family': encodeURIComponent(meta.family.trim()) } : {}),
        ...(meta?.weight?.trim() ? { 'X-Font-Weight': encodeURIComponent(meta.weight.trim()) } : {}),
        ...(meta?.style?.trim() ? { 'X-Font-Style': encodeURIComponent(meta.style.trim()) } : {}),
      },
      body: file,
    }),
  deleteFont: (id: string) => req<{ ok: boolean }>(`/api/fonts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  copilotChat: (
    input: { url: string; headers?: Record<string, string>; body: string; timeoutMs?: number },
    options?: { signal?: AbortSignal },
  ) =>
    req<{ ok: boolean; status: number; contentType: string; body: string }>('/api/copilot/chat', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
  copilotStructuredChat: (
    input: {
      providerId?: string
      url: string
      model: string
      apiKey?: string
      headers?: Record<string, string>
      systemPrompt: string
      messages: Array<
        | { role: 'user'; content: string }
        | {
            role: 'assistant'
            content: string
            toolCalls?: Array<{ id: string; tool: string; args: Record<string, unknown> }>
          }
        | {
            role: 'tool'
            toolCallId: string
            tool: string
            content: string
            isError?: boolean
            images?: Array<{ mimeType: string; data: string }>
          }
      >
      tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>
      disableNativeTools?: boolean
      stripImages?: boolean
      timeoutMs?: number
    },
    options?: { signal?: AbortSignal },
  ) =>
    req<{
      ok: boolean
      status: number
      contentType: string
      body: string
      adapter?: 'openai' | 'anthropic' | 'ollama'
      usedFallback?: boolean
      strippedImages?: boolean
      reply: string
      toolCalls: Array<{ id: string; tool: string; args: Record<string, unknown> }>
      error?: string
    }>('/api/copilot/chat', {
      method: 'POST',
      body: JSON.stringify({ ...input, structured: true }),
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
  copilotStructuredStream: async (
    input: {
      providerId?: string
      url: string
      model: string
      apiKey?: string
      headers?: Record<string, string>
      systemPrompt: string
      messages: Array<
        | { role: 'user'; content: string }
        | {
            role: 'assistant'
            content: string
            toolCalls?: Array<{ id: string; tool: string; args: Record<string, unknown> }>
          }
        | {
            role: 'tool'
            toolCallId: string
            tool: string
            content: string
            isError?: boolean
            images?: Array<{ mimeType: string; data: string }>
          }
      >
      tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>
      disableNativeTools?: boolean
      stripImages?: boolean
      timeoutMs?: number
    },
    options?: {
      signal?: AbortSignal
      onTextDelta?: (delta: string) => void
      onHtmlPreview?: (preview: { tool: string; artifactId?: string; html: string }) => void
    },
  ): Promise<{
    ok: boolean
    status: number
    body: string
    adapter?: 'openai' | 'anthropic' | 'ollama'
    usedFallback?: boolean
    strippedImages?: boolean
    reply: string
    toolCalls: Array<{ id: string; tool: string; args: Record<string, unknown> }>
    error?: string
  }> => {
    const res = await fetch('/api/copilot/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [COMPOSES_HEADER]: '1' },
      body: JSON.stringify(input),
      ...(options?.signal ? { signal: options.signal } : {}),
    })
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (!contentType.includes('text/event-stream') || !res.body) {
      const text = await res.text()
      try {
        const parsed = JSON.parse(text) as {
          ok?: boolean
          status?: number
          body?: string
          adapter?: 'openai' | 'anthropic' | 'ollama'
          usedFallback?: boolean
          strippedImages?: boolean
          reply?: string
          toolCalls?: Array<{ id: string; tool: string; args: Record<string, unknown> }>
          error?: string
        }
        return {
          ok: Boolean(parsed.ok),
          status: typeof parsed.status === 'number' ? parsed.status : res.status,
          body: typeof parsed.body === 'string' ? parsed.body : text,
          adapter: parsed.adapter,
          usedFallback: parsed.usedFallback,
          strippedImages: parsed.strippedImages,
          reply: typeof parsed.reply === 'string' ? parsed.reply : '',
          toolCalls: Array.isArray(parsed.toolCalls) ? parsed.toolCalls : [],
          error: parsed.error,
        }
      } catch {
        return {
          ok: false,
          status: res.status,
          body: text,
          reply: '',
          toolCalls: [],
          error: `Stream returned HTTP ${res.status}: ${text.slice(0, 200)}`,
        }
      }
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let eventName = ''
    let finalResult: {
      ok: boolean
      status: number
      body: string
      adapter?: 'openai' | 'anthropic' | 'ollama'
      usedFallback?: boolean
      strippedImages?: boolean
      reply: string
      toolCalls: Array<{ id: string; tool: string; args: Record<string, unknown> }>
      error?: string
    } | null = null
    let streamedReply = ''

    const handleEvent = (ev: string, dataStr: string) => {
      if (!dataStr) return
      let payload: Record<string, unknown>
      try {
        const raw = JSON.parse(dataStr) as unknown
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
        payload = raw as Record<string, unknown>
      } catch {
        return
      }
      if (ev === 'text' && typeof payload.delta === 'string') {
        streamedReply += payload.delta
        options?.onTextDelta?.(payload.delta)
      } else if (ev === 'html_preview' && typeof payload.html === 'string') {
        options?.onHtmlPreview?.({
          tool: typeof payload.tool === 'string' ? payload.tool : 'write_html',
          artifactId: typeof payload.artifactId === 'string' ? payload.artifactId : undefined,
          html: payload.html,
        })
      } else if (ev === 'done') {
        finalResult = {
          ok: payload.ok !== false,
          status: typeof payload.status === 'number' ? payload.status : 200,
          body: '',
          adapter:
            payload.adapter === 'openai' || payload.adapter === 'anthropic' || payload.adapter === 'ollama'
              ? payload.adapter
              : undefined,
          usedFallback: payload.usedFallback === true,
          strippedImages: payload.strippedImages === true,
          reply: typeof payload.reply === 'string' ? payload.reply : streamedReply,
          toolCalls: Array.isArray(payload.toolCalls)
            ? (payload.toolCalls as Array<{ id: string; tool: string; args: Record<string, unknown> }>)
            : [],
        }
      } else if (ev === 'error') {
        finalResult = {
          ok: false,
          status: typeof payload.status === 'number' ? payload.status : 502,
          body: '',
          reply: '',
          toolCalls: [],
          error: typeof payload.error === 'string' ? payload.error : 'Provider stream failed.',
        }
      }
    }

    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        while (true) {
          const nl = buffer.indexOf('\n')
          if (nl === -1) break
          const line = buffer.slice(0, nl).replace(/\r$/, '')
          buffer = buffer.slice(nl + 1)
          if (line === '') {
            eventName = ''
          } else if (line.startsWith('event:')) {
            eventName = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            handleEvent(eventName || 'message', line.slice(5).trim())
          }
        }
      }
    } finally {
      reader.releaseLock()
    }

    return (
      finalResult ?? {
        ok: true,
        status: 200,
        body: '',
        reply: streamedReply,
        toolCalls: [],
      }
    )
  },
  copilotPing: (url: string, options?: { signal?: AbortSignal }) =>
    req<{ ok: boolean; reachable: boolean; latencyMs: number; status?: number; timedOut?: boolean; error?: string }>(
      '/api/copilot/ping',
      {
        method: 'POST',
        body: JSON.stringify({ url }),
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    ),
  cliHarnesses: (options?: { refresh?: boolean; models?: boolean }) => {
    const params = new URLSearchParams()
    if (options?.models) params.set('models', '1')
    if (options?.refresh) params.set('refresh', '1')
    const qs = params.toString()
    return req<{
      ok: boolean
      harnesses: Array<{
        id: 'agy' | 'claude' | 'codex' | 'opencode'
        label: string
        command: string
        installed: boolean
        supported: boolean
        path: string | null
        version: string | null
        models: Array<{ id: string; label: string }>
        defaultModel: string
        latencyMs: number
        error?: string
      }>
    }>(`/api/copilot/cli/harnesses${qs ? `?${qs}` : ''}`)
  },
  cliHarnessStatus: (id: string, options?: { models?: boolean; refresh?: boolean; signal?: AbortSignal }) => {
    const params = new URLSearchParams()
    if (options?.models) params.set('models', '1')
    if (options?.refresh) params.set('refresh', '1')
    const qs = params.toString()
    return req<{
      ok: boolean
      harness: {
        id: 'agy' | 'claude' | 'codex' | 'opencode'
        label: string
        command: string
        installed: boolean
        supported: boolean
        path: string | null
        version: string | null
        models: Array<{ id: string; label: string }>
        defaultModel: string
        latencyMs: number
        error?: string
      }
    }>(`/api/copilot/cli/status/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`, {
      ...(options?.signal ? { signal: options.signal } : {}),
    })
  },
  cliHarnessChat: (
    input: {
      harness: 'agy' | 'claude' | 'codex' | 'opencode'
      model?: string
      systemPrompt?: string
      prompt?: string
      messages?: Array<
        | { role: 'user'; content: string }
        | {
            role: 'assistant'
            content: string
            toolCalls?: Array<{ id: string; tool: string; args: Record<string, unknown> }>
          }
        | { role: 'tool'; toolCallId: string; tool: string; content: string; isError?: boolean }
      >
      tools?: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>
      timeoutMs?: number
    },
    options?: { signal?: AbortSignal },
  ) =>
    req<{
      ok: boolean
      reply: string
      toolCalls?: Array<{ id: string; tool: string; args: Record<string, unknown> }>
      usedFallback?: boolean
      latencyMs: number
      error?: string
    }>('/api/copilot/cli/chat', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
  getUiTheme: () => req<{ exists: boolean; css: string; path: string; updatedAt: number | null }>('/api/ui-theme'),
  saveUiTheme: (css: string) =>
    req<{ ok: boolean; exists: boolean; css: string; path: string; updatedAt: number | null }>('/api/ui-theme', {
      method: 'POST',
      body: JSON.stringify({ css }),
    }),
  resetUiTheme: () =>
    req<{ ok: boolean; exists: boolean; css: string; path: string; updatedAt: number | null }>('/api/ui-theme', {
      method: 'DELETE',
    }),
  canvasFonts: (canvasId: string) => req<CustomFont[]>(`/api/canvases/${canvasId}/fonts`),
  /** skills: a workspace's, or without one the signed-in person's own */
  listSkills: (workspaceId?: string) => req<Skill[]>(`/api/skills${agentScope(workspaceId)}`),
  /** The skills a request on this canvas can name (handle and description
   *  only), and the scope this viewer may add one to. */
  canvasSkills: (canvasId: string) => req<CanvasSkills>(`/api/canvases/${encodeURIComponent(canvasId)}/skills`),
  /** a canvas's team (the built-in agents it has on, then its custom ones) */
  canvasTeam: (canvasId: string) => req<AgentRole[]>(`/api/canvases/${canvasId}/agents`),
  rotateWebhookSecret: (id: string) => req<{ secret: string }>(`/api/webhooks/${id}/rotate`, { method: 'POST' }),
  testWebhook: (id: string) => req<WebhookDeliveryResult>(`/api/webhooks/${id}/test`, { method: 'POST' }),
  listCanvases: () => req<CanvasMeta[]>('/api/canvases'),
  getCanvas: (id: string) => req<ClientCanvas>(`/api/canvases/${id}`),
  deleteCanvas: (id: string) => req(`/api/canvases/${id}`, { method: 'DELETE' }),
  createCanvas: (name: string, workspaceId?: string) =>
    req<ClientCanvas>('/api/canvases', { method: 'POST', body: JSON.stringify({ name, workspaceId }) }),
  duplicateCanvas: (id: string) => req<ClientCanvas>(`/api/canvases/${id}/duplicate`, { method: 'POST' }),
  renameCanvas: (id: string, name: string) =>
    req('/api/canvases/' + id, { method: 'PATCH', body: JSON.stringify({ name, actor: actor() }) }),
  guidelineHistory: (canvasId: string, name: string) =>
    req<{ markdown: string; savedAt: number; savedBy: string }[]>(
      `/api/canvases/${canvasId}/guidelines/${encodeURIComponent(name)}/history`,
    ),
  /* empty markdown deletes the guide; title is the pretty display name */
  setGuideline: (canvasId: string, name: string, markdown: string, title?: string) =>
    req(`/api/canvases/${canvasId}/guidelines/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify({ markdown, ...(title !== undefined ? { title } : {}) }),
    }),
  /* design tokens */
  createTokens: (canvasId: string, tokens: DesignTokenInput[], intent?: string) =>
    req<{ results: TokenResult[]; tokens: DesignToken[] }>(`/api/canvases/${canvasId}/tokens`, {
      method: 'POST',
      body: JSON.stringify({ tokens, ...(intent ? { intent } : {}) }),
    }),
  setToken: (canvasId: string, name: string, edit: Omit<TokenEdit, 'name'> & { intent?: string }) =>
    req<{ result: TokenResult; tokens: DesignToken[] }>(
      `/api/canvases/${canvasId}/tokens/${encodeURIComponent(name)}`,
      {
        method: 'PUT',
        body: JSON.stringify(edit),
      },
    ),
  setTokenThemes: (canvasId: string, themes: string[], renames: ThemeRename[] = []) =>
    req<{ themes: string[]; tokens: DesignToken[] }>(`/api/canvases/${canvasId}/token-themes`, {
      method: 'PUT',
      body: JSON.stringify({ themes, ...(renames.length ? { renames } : {}) }),
    }),
  deleteToken: (canvasId: string, name: string, intent?: string) =>
    req<{ ok: boolean; tokens: DesignToken[] }>(`/api/canvases/${canvasId}/tokens/${encodeURIComponent(name)}`, {
      method: 'DELETE',
      ...(intent ? { body: JSON.stringify({ intent }) } : {}),
    }),
  deleteTokens: (canvasId: string, opts: { names?: string[]; purgeAll?: boolean; intent?: string }) =>
    req<{ ok: boolean; deleted: string[]; tokens: DesignToken[] }>(`/api/canvases/${canvasId}/tokens/delete`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
  listMcpTools: () =>
    req<{
      ok: boolean
      tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>
    }>('/api/mcp/tools'),
  callMcpTool: (tool: string, args: Record<string, unknown> = {}, options?: { undoCoalesceKey?: string }) =>
    req<{
      ok: boolean
      isError?: boolean
      content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
      durationMs: number
      error?: string
    }>('/api/mcp/call', {
      method: 'POST',
      body: JSON.stringify({
        tool,
        args,
        ...(options?.undoCoalesceKey ? { undoCoalesceKey: options.undoCoalesceKey } : {}),
      }),
    }),
  callMcpTools: (
    toolCalls: Array<{ tool: string; args?: Record<string, unknown> }>,
    options?: { undoCoalesceKey?: string },
  ) =>
    req<{
      ok: boolean
      isError?: boolean
      failedIndex?: number
      results?: Array<{
        tool: string
        ok: boolean
        isError: boolean
        content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
      }>
      durationMs: number
      error?: string
    }>('/api/mcp/call', {
      method: 'POST',
      body: JSON.stringify({
        toolCalls,
        ...(options?.undoCoalesceKey ? { undoCoalesceKey: options.undoCoalesceKey } : {}),
      }),
    }),
  /* design memory */
  pinReference: (canvasId: string, frameId: string) =>
    req<import('../../shared/types').MemoryReference>(`/api/canvases/${canvasId}/references`, {
      method: 'POST',
      body: JSON.stringify({ frameId }),
    }),
  unpinReference: (canvasId: string, refId: string) =>
    req(`/api/canvases/${canvasId}/references/${refId}`, { method: 'DELETE' }),
  addDecision: (
    canvasId: string,
    input: { text: string; summary?: string; frameId?: string; source?: 'feedback' | 'comment' | 'chat' },
  ) =>
    req<import('../../shared/types').DesignDecision>(`/api/canvases/${canvasId}/decisions`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  resolveProposal: (canvasId: string, proposalId: string, accept: boolean) =>
    req(`/api/canvases/${canvasId}/proposals/${proposalId}`, { method: 'POST', body: JSON.stringify({ accept }) }),
  /* raw image bytes -> permanent /a/ URL (5 MB on Free, 100 MB on Pro; type sniffed server-side) */
  uploadAsset: async (canvasId: string, blob: Blob) => {
    const res = await fetch(`/api/canvases/${canvasId}/assets`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
    })
    if (!res.ok) {
      if (res.status === 413) throw new Error('image exceeds the 100 MB limit')
      const text = await res.text()
      let msg = `${res.status} ${text}`
      try {
        msg = JSON.parse(text).error || msg
      } catch {
        /* non-JSON error body */
      }
      throw new Error(msg)
    }
    return res.json() as Promise<{ url: string; mime: string; size: number }>
  },
  setPages: (
    canvasId: string,
    pages: import('../../shared/types').CanvasPageInfo[],
    expectedPages: import('../../shared/types').CanvasPageInfo[],
  ) =>
    req<import('../../shared/types').CanvasPageInfo[]>(`/api/canvases/${canvasId}/pages`, {
      method: 'PUT',
      body: JSON.stringify({ pages, expectedPages }),
    }),
  setFlowStart: (canvasId: string, pageId: string, frameId: string | null) =>
    req<import('../../shared/types').CanvasPageInfo[]>(
      `/api/canvases/${canvasId}/pages/${encodeURIComponent(pageId)}/flow-start`,
      { method: 'PUT', body: JSON.stringify({ frameId }) },
    ),
  setPageBackground: (canvasId: string, pageId: string, color: string | null) =>
    req<import('../../shared/types').CanvasPageInfo[]>(
      `/api/canvases/${canvasId}/pages/${encodeURIComponent(pageId)}/background`,
      { method: 'PUT', body: JSON.stringify({ color }) },
    ),
  putGuide: (canvasId: string, guide: import('../../shared/types').CanvasGuide) =>
    req<import('../../shared/types').CanvasGuide>(`/api/canvases/${canvasId}/guides/${guide.id}`, {
      method: 'PUT',
      body: JSON.stringify({ pageId: guide.pageId, axis: guide.axis, at: guide.at }),
    }),
  deleteGuide: (canvasId: string, guideId: string) =>
    req<{ ok: true }>(`/api/canvases/${canvasId}/guides/${guideId}`, { method: 'DELETE' }),
  duplicatePage: (canvasId: string, pageId: string) =>
    req<{
      page: import('../../shared/types').CanvasPageInfo
      pages: import('../../shared/types').CanvasPageInfo[]
      frames: Frame[]
    }>(`/api/canvases/${canvasId}/pages/${pageId}/duplicate`, { method: 'POST' }),
  createFrame: (canvasId: string, input: Partial<Frame> & { name: string }) =>
    req<Frame>(`/api/canvases/${canvasId}/frames`, {
      method: 'POST',
      body: JSON.stringify({
        pageId:
          useStore.getState().canvas?.id === canvasId ? (useStore.getState().activePageId ?? undefined) : undefined,
        ...input,
        ...(typeof input.html === 'string' ? { html: frameSource(input.html) } : {}),
        actor: actor(),
      }),
    }),
  updateFrame: async (frameId: string, patch: Partial<Frame>, expectedUpdatedAt?: number) => {
    /* HTML made from a frame whose page this browser has not read (or holds
       stale) would save a blank or old design over the real one */
    if (patch.html !== undefined && !frameHtmlReady(useStore.getState(), frameId))
      throw new Error('This page is still loading; try again in a moment.')
    /* only ever a frame's source leaves this browser: on a canvas on an actor the edit
       is stored as sent, with no server pass to take composed blocks out again */
    const sent = patch.html === undefined ? patch : { ...patch, html: frameSource(patch.html) }
    return await req<Frame>('/api/frames/' + frameId, {
      method: 'PATCH',
      body: JSON.stringify({ ...sent, expectedUpdatedAt, actor: actor() }),
    })
  },
  patchNode: (frameId: string, op: DomPatchOp, intent?: string) =>
    req<DomPatchResult>(`/api/frames/${encodeURIComponent(frameId)}/patch`, {
      method: 'POST',
      body: JSON.stringify({ ...op, ...(intent ? { intent } : {}) }),
    }),
  batchPatch: (
    frameId: string,
    operations: readonly BatchPatchOperation[],
    intent: string,
    position?: { x: number; y: number },
  ) =>
    req<BatchPatchResult>(`/api/frames/${encodeURIComponent(frameId)}/batch-patch`, {
      method: 'POST',
      body: JSON.stringify({ operations, intent, ...(position ? { position } : {}) }),
    }),
  debouncedFrameEdit: (frameId: string, patch: Partial<Frame> & { baseHash?: string | null; flush?: boolean }) =>
    req<{ ok: boolean; frame?: Frame; write?: { ok: boolean; conflict?: boolean; reason?: string } }>(
      `/api/frames/${encodeURIComponent(frameId)}/ui-edit`,
      {
        method: 'POST',
        body: JSON.stringify({ ...patch, actor: actor() }),
      },
    ),
  debouncedTokenEdit: (
    canvasId: string,
    input: { name: string; value: string; theme?: string; baseHash?: string | null; flush?: boolean },
  ) =>
    req<{ ok: boolean; tokens?: DesignToken[]; write?: { ok: boolean; conflict?: boolean; reason?: string } }>(
      `/api/canvases/${encodeURIComponent(canvasId)}/tokens/ui-edit`,
      {
        method: 'POST',
        body: JSON.stringify({ ...input, actor: actor() }),
      },
    ),
  getComputedBounds: (frameId: string, opts?: { width?: number; height?: number; timeoutMs?: number }) =>
    req<ComputedBoundsResult>(`/api/frames/${encodeURIComponent(frameId)}/computed-bounds`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
  getTokenDiff: () => req<TokenDiffReport>('/api/tokens/diff'),
  getTokenUsage: () =>
    req<{ usage: Record<string, import('../../shared/types').TokenUsageEntry> }>('/api/tokens/usage'),
  getDomTrees: () =>
    req<{ domTree: Record<string, import('../../packages/plugin-contract/plugin-contract').PluginDomNode[]> }>(
      '/api/dom-trees',
    ),
  upsertArtifact: (id: string, html: string, intent?: string) =>
    req<{ ok: boolean; artifact: import('../../packages/local-contracts/src/index').DesignArtifact }>(
      `/api/artifacts/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ html, ...(intent ? { intent } : {}) }),
      },
    ),
  setSessionOverrideCss: (css: string) =>
    req<{ sessionOverrideCss: string; diff: TokenDiffReport }>('/api/tokens/session-override', {
      method: 'PUT',
      body: JSON.stringify({ css }),
    }),
  getMissingTokens: () => req<{ missing: MissingTokenReference[] }>('/api/tokens/missing'),
  resolveMissingTokens: (replacements: Readonly<Record<string, string>>, intent?: string) =>
    req<{
      ok: boolean
      updatedFiles: string[]
      changedArtifacts: string[]
      aiUndo: AiUndoState
      missing: MissingTokenReference[]
    }>('/api/tokens/resolve-missing', {
      method: 'POST',
      body: JSON.stringify({ replacements, ...(intent ? { intent } : {}) }),
    }),
  gardenTokens: () => req<TokenGardenReport>('/api/tokens/garden'),
  getSessionState: () => req<SessionStateInfo>('/api/sessions'),
  createParallelSession: (input: { name: string; useWorktree?: boolean; worktreePath?: string; baseRef?: string }) =>
    req<{ ok: boolean; session: SessionStateInfo }>('/api/sessions/parallel', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  checkpointSession: (message?: string) =>
    req<{
      ok: boolean
      checkpoint: { committed: boolean; sha: string | null; branch: string | null; message: string }
      session: SessionStateInfo
    }>('/api/sessions/checkpoint', {
      method: 'POST',
      body: JSON.stringify(message ? { message } : {}),
    }),
  createLiveSession: (roomId?: string) =>
    req<{ ok: boolean; roomId: string; session: SessionStateInfo }>('/api/sessions/live', {
      method: 'POST',
      body: JSON.stringify(roomId ? { roomId } : {}),
    }),
  switchSession: (input: { branch?: string; worktreePath?: string; roomId?: string | null }) =>
    req<{ ok: boolean; session: SessionStateInfo }>('/api/sessions/switch', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listPlugins: () => req<{ config: PluginConfig; plugins: PluginSummary[] }>('/api/plugins'),
  reloadPlugins: () =>
    req<{ ok: boolean; config: PluginConfig; plugins: PluginSummary[] }>('/api/plugins/reload', { method: 'POST' }),
  togglePlugin: (id: string, enabled: boolean) =>
    req<{ ok: boolean; config: PluginConfig; plugins: PluginSummary[] }>('/api/plugins/toggle', {
      method: 'POST',
      body: JSON.stringify({ id, enabled }),
    }),
  getPluginContract: () => req<{ version: string; contract: string }>('/api/plugins/contract'),
  getWorkspaceFiles: () =>
    req<{
      files: Array<{
        path: string
        category: 'artboard' | 'token' | 'asset' | 'plugin' | 'doc'
        size: number
        lastModified: number
        gitStatus?: 'M' | 'U' | 'A' | 'D'
      }>
      gitSyncEnabled: boolean
    }>('/api/plugins/workspace-files'),
  uploadWorkspaceAsset: (input: { filename: string; mimeType: string; base64: string }) =>
    req<{ ok: boolean; path: string; filename: string; mimeType: string; size: number }>('/api/assets', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  pluginFetch: (
    input: { url: string; method?: string; headers?: Record<string, string>; body?: string },
    options?: { signal?: AbortSignal },
  ) =>
    req<{ ok: boolean; status: number; contentType: string; body: string }>('/api/plugins/fetch', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
  pluginBundle: (entryPath: string) =>
    req<{ ok: boolean; code: string }>('/api/plugins/bundle', {
      method: 'POST',
      body: JSON.stringify({ entryPath }),
    }),
  getLayout: () =>
    req<{
      positions: Record<string, { x: number; y: number }>
      frames: Array<{ id: string; x: number; y: number; width: number; height: number }>
    }>('/api/layout'),
  patchLayout: (input: {
    positions?: Record<string, { x: number; y: number; width?: number; height?: number }>
    frameId?: string
    x?: number
    y?: number
    width?: number
    height?: number
  }) =>
    req<{
      ok: boolean
      positions: Record<string, { x: number; y: number }>
      frames: Array<{ id: string; x: number; y: number }>
    }>('/api/layout', {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  getGitDiff: () =>
    req<{ isGitRepo: boolean; branch: string | null; files: Array<{ status: string; path: string }>; summary: string }>(
      '/api/sessions/diff',
    ),
  pushGitBranch: () =>
    req<{ ok: boolean; branch: string | null; output: string }>('/api/sessions/push', { method: 'POST' }),
  getPluginSource: (id: string) =>
    req<{
      id: string
      name: string
      sourcePath: string
      source: string
      contract: string
      contractVersion: string
      ok: boolean
      error?: string
    }>(`/api/plugins/${encodeURIComponent(id)}/source`),
  getLocalWorkspace: () => req<WorkspaceInfo & { aiUndo: AiUndoState; echoSuppressedCount: number }>('/api/workspace'),
  switchWorkspace: (targetPath: string) =>
    req<{ ok: boolean; workspace: WorkspaceInfo; canvas: WireCanvas; aiUndo: AiUndoState }>('/api/workspace/switch', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath }),
    }),
  initWorkspace: () =>
    req<{
      ok: boolean
      createdFiles: string[]
      workspace: WorkspaceInfo
      canvas: WireCanvas
      aiUndo: AiUndoState
    }>('/api/workspace/init', { method: 'POST' }),
  getAiUndo: () => req<AiUndoState>('/api/undo-ai'),
  undoAiEdit: () =>
    req<{
      ok: boolean
      revertedIntent?: string
      revertedFiles: string[]
      durationMs: number
      aiUndo: AiUndoState
      error?: string
    }>('/api/undo-ai', { method: 'POST' }),
  redoAiEdit: () =>
    req<{
      ok: boolean
      redoneIntent?: string
      appliedFiles: string[]
      durationMs: number
      aiUndo: AiUndoState
      error?: string
    }>('/api/redo-ai', { method: 'POST' }),
  components: (canvasId: string) => req<ComponentInfo[]>(`/api/canvases/${canvasId}/components`),
  componentPreview: (canvasId: string, componentId: string) =>
    req<{ html: string; width: number; height: number; variants: number }>(
      `/api/canvases/${canvasId}/components/${componentId}/preview`,
    ),
  createComponent: (canvasId: string, body: { name: string; frameId: string; element: string; description?: string }) =>
    req<{ component: WireComponentDef; frames: Frame[] }>(`/api/canvases/${canvasId}/components`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateComponent: (
    canvasId: string,
    componentId: string,
    body: {
      name?: string
      description?: string
      props?: ComponentProp[]
      code?: ComponentCode | null
    },
  ) =>
    req<ComponentImpact>(`/api/canvases/${canvasId}/components/${componentId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  /** a soft delete: no frame changes, instances keep their markup, and it can be restored */
  deleteComponent: (canvasId: string, componentId: string) =>
    req<{ deleted: string; instances_kept: number; frames: number }>(
      `/api/canvases/${canvasId}/components/${componentId}`,
      { method: 'DELETE' },
    ),
  /** bring a deleted component back (`restoreComponent` below puts one back to an earlier revision) */
  undeleteComponent: (canvasId: string, componentId: string) =>
    req<{ component: WireComponentDef; main: 'kept' | 'written' | 'none' }>(
      `/api/canvases/${canvasId}/components/${componentId}/undelete`,
      { method: 'POST' },
    ),
  restoreComponent: (canvasId: string, componentId: string, rev: number) =>
    req<ComponentImpact>(`/api/canvases/${canvasId}/components/${componentId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ rev }),
    }),
  importComponent: (canvasId: string, sourceCanvasId: string, component: string) =>
    req<WireComponentDef>(`/api/canvases/${canvasId}/components/import`, {
      method: 'POST',
      body: JSON.stringify({ sourceCanvasId, component }),
    }),
  /** a component's kept earlier revisions, oldest first: not part of the canvas the room sends */
  componentRevisions: (canvasId: string, componentId: string) =>
    req<{ rev: number; revisions: ComponentSnapshot[] }>(
      `/api/canvases/${canvasId}/components/${componentId}/revisions`,
    ),
  insertInstance: (
    frameId: string,
    body: { component: string; props?: Record<string, string>; target?: string; position?: string },
  ) =>
    req<{ frame: Frame; instanceId: string }>(`/api/frames/${frameId}/instances`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  changeInstances: (frameId: string, changes: InstanceChangeInput[]) =>
    req<{ frame: Frame; missing: string[] }>(`/api/frames/${frameId}/instances`, {
      method: 'PATCH',
      body: JSON.stringify({ changes }),
    }),
  /* several frames' stacking order at once, all or nothing */
  restackFrames: (canvasId: string, frames: StackWrite[]) =>
    req<Frame[]>(`/api/canvases/${canvasId}/stack`, { method: 'PUT', body: JSON.stringify({ frames }) }),
  deleteFrame: (frameId: string, expectedUpdatedAt?: number) =>
    req('/api/frames/' + frameId, { method: 'DELETE', body: JSON.stringify({ expectedUpdatedAt, actor: actor() }) }),
  /** x/y: where the comment was left, in frame design px */
  /** a comment on an element (its positional selector, which the server turns into a stamped
   *  data-rosco-id, or the id it already carries) or, with neither, on the frame at the point */
  addComment: async (
    frameId: string,
    input: {
      selector?: string
      elementId?: string
      snippet: string
      /** the people picked from the @ list, for names several share */
      mentions?: string[]
      text: string
      x: number
      y: number
      elementOrigin?: { x: number; y: number }
    },
  ) => {
    const comment = await req<ElementComment>(`/api/frames/${frameId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ ...input, from: actor().name }),
    })
    commentAgentHook?.(comment, input.text)
    return comment
  },
  /** the stable id of the element a positional selector names, stamped into the frame if needed */
  ensureElementId: (frameId: string, selector: string, snippet?: string) =>
    req<{ elementId: string }>(`/api/frames/${frameId}/element-id`, {
      method: 'POST',
      body: JSON.stringify({ selector, ...(snippet ? { snippet } : {}) }),
    }),
  /** a comment pinned to a point on the canvas (world coordinates on a page) rather than to an element */
  addCanvasComment: (
    canvasId: string,
    input: { pageId: string; x: number; y: number; text: string; mentions?: string[] },
  ) =>
    req<ElementComment>(`/api/canvases/${canvasId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ ...input, from: actor().name }),
    }),
  /** `mentions`: the people picked from the @ list, for names several share */
  replyComment: async (commentId: string, text: string, mentions: string[] = []) => {
    const reply = await req<ElementComment>(`/api/comments/${commentId}/replies`, {
      method: 'POST',
      body: JSON.stringify({ text, mentions, from: actor().name }),
    })
    commentAgentHook?.(reply, text)
    return reply
  },
  resolveComment: (commentId: string, resolved?: boolean) =>
    req<ElementComment>(`/api/comments/${commentId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({
        from: actor().name,
        ...(resolved !== undefined ? { resolved } : {}),
      }),
    }),
  /** who a comment on this canvas may @mention: owner, members, workspace members */
  canvasPeople: (canvasId: string) => req<CanvasPerson[]>(`/api/canvases/${canvasId}/people`),
  /** re-pin a thread (its root or any reply names it) where its pin was dropped */
  moveComment: (commentId: string, anchor: CommentAnchorInput) =>
    req<ElementComment>(`/api/comments/${commentId}/anchor`, { method: 'PATCH', body: JSON.stringify(anchor) }),
  retryComment: (commentId: string) => req(`/api/comments/${commentId}/retry`, { method: 'POST' }),
  completeCard: (canvasId: string, cardId: string) =>
    req(`/api/canvases/${canvasId}/cards/${cardId}/done`, { method: 'POST' }),
  retryCard: (canvasId: string, cardId: string) =>
    req(`/api/canvases/${canvasId}/cards/${cardId}/retry`, { method: 'POST' }),
  stopCard: (canvasId: string, cardId: string) =>
    req(`/api/canvases/${canvasId}/cards/${cardId}/stop`, { method: 'POST' }),
}
