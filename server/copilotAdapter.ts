export type CopilotProviderAdapterKind = 'openai' | 'anthropic' | 'ollama'

export interface CopilotToolSchema {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

export interface NormalizedToolCall {
  id: string
  tool: string
  args: Record<string, unknown>
}

export interface NormalizedToolImage {
  mimeType: string
  data: string
}

export type NormalizedAgentMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: NormalizedToolCall[] }
  | {
      role: 'tool'
      toolCallId: string
      tool: string
      content: string
      isError?: boolean
      images?: NormalizedToolImage[]
    }

export interface StructuredTurnRequest {
  providerId?: string
  endpoint: string
  model: string
  apiKey?: string
  headers?: Record<string, string>
  systemPrompt: string
  messages: NormalizedAgentMessage[]
  tools: CopilotToolSchema[]
  disableNativeTools?: boolean
  stripImages?: boolean
}

export interface ParsedProviderTurn {
  reply: string
  toolCalls: NormalizedToolCall[]
  usedFallback: boolean
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val))
}

export function detectProviderAdapter(providerId: string | undefined, endpoint: string): CopilotProviderAdapterKind {
  const id = (providerId ?? '').trim().toLowerCase()
  if (id === 'anthropic') return 'anthropic'
  if (id === 'ollama') return 'ollama'
  try {
    const parsed = new URL(endpoint)
    const pathname = parsed.pathname.toLowerCase()
    if (pathname.endsWith('/v1/messages') || parsed.hostname.toLowerCase().includes('anthropic.com')) {
      return 'anthropic'
    }
    if (pathname.endsWith('/api/chat') && !pathname.includes('/v1/')) {
      return 'ollama'
    }
  } catch {
    /* default to openai-compatible */
  }
  return 'openai'
}

export function isToolsUnsupportedError(status: number, rawBody: string): boolean {
  if (status !== 400 && status !== 404 && status !== 422 && status !== 501) return false
  const lower = rawBody.toLowerCase()
  return (
    lower.includes('does not support tools') ||
    lower.includes('tools is not supported') ||
    lower.includes('tool_use is not supported') ||
    lower.includes('tool use is not supported') ||
    lower.includes('function calling is not supported') ||
    lower.includes('unknown field "tools"') ||
    lower.includes('unrecognized request argument') ||
    lower.includes('not support function') ||
    lower.includes("unsupported parameter: 'tools'") ||
    lower.includes('unsupported parameter: "tools"')
  )
}

export function isVisionUnsupportedError(status: number, rawBody: string): boolean {
  if (status !== 400 && status !== 422 && status !== 501) return false
  const lower = rawBody.toLowerCase()
  return (
    lower.includes('does not support image') ||
    lower.includes('does not support vision') ||
    lower.includes('not support image') ||
    lower.includes('image_url') ||
    lower.includes('multimodal is not supported') ||
    lower.includes('unknown field "images"') ||
    lower.includes('unsupported content type') ||
    (lower.includes('content') && lower.includes('must be a string'))
  )
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string') return {}
  const trimmed = raw.trim()
  if (!trimmed) return {}
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function extractFallbackToolCallsFromText(text: string): NormalizedToolCall[] {
  const trimmed = text.trim()
  if (!trimmed) return []

  const candidates: string[] = []
  const codeBlockRe = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = codeBlockRe.exec(trimmed)) !== null) {
    const block = match[1]?.trim()
    if (block) candidates.push(block)
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    candidates.push(trimmed)
  }

  let seq = 0
  for (const raw of candidates) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!isPlainObject(parsed)) continue
      if (typeof parsed.tool === 'string' && parsed.tool.trim()) {
        seq += 1
        return [
          {
            id: `fallback-${seq}`,
            tool: parsed.tool.trim(),
            args: isPlainObject(parsed.args) ? parsed.args : {},
          },
        ]
      }
      if (Array.isArray(parsed.toolCalls)) {
        const calls: NormalizedToolCall[] = []
        for (const item of parsed.toolCalls) {
          if (!isPlainObject(item)) continue
          const name = typeof item.tool === 'string' ? item.tool.trim() : ''
          if (!name) continue
          seq += 1
          calls.push({
            id: `fallback-${seq}`,
            tool: name,
            args: isPlainObject(item.args) ? item.args : {},
          })
        }
        if (calls.length > 0) return calls
      }
    } catch {
      /* ignore non-JSON blocks */
    }
  }
  return []
}

export function formatToolSchemaFallbackPrompt(tools: readonly CopilotToolSchema[]): string {
  const toolLines = tools.map((tool) => {
    const schema = tool.inputSchema
    const props = isPlainObject(schema.properties) ? schema.properties : {}
    const reqSet = new Set(
      Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : [],
    )
    const argsList = Object.entries(props)
      .map(([k, v]) => {
        const opt = reqSet.has(k) ? '' : '?'
        if (isPlainObject(v)) {
          if (Array.isArray(v.enum)) return `${k}${opt}: ${v.enum.map(String).join('|')}`
          if (typeof v.type === 'string') return `${k}${opt}: ${v.type}`
        }
        return `${k}${opt}`
      })
      .join(', ')
    const desc = tool.description ? ` — ${tool.description.split('.')[0]}` : ''
    return `- ${tool.name}({${argsList}})${desc}`
  })

  return [
    'Strict JSON tool-calling fallback mode (native tools unavailable for this model):',
    'To call one or more Rosco MCP tools, reply with a fenced ```json block matching:',
    '{"toolCalls": [{"tool": "<tool_name>", "args": {...}}], "intent": "<short summary>"}',
    'Available MCP tools:',
    ...toolLines,
  ].join('\n')
}

function flattenMessagesForTextFallback(
  messages: readonly NormalizedAgentMessage[],
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = []
  let pendingToolResults: string[] = []

  const flushToolResults = () => {
    if (pendingToolResults.length === 0) return
    out.push({
      role: 'user',
      content: [
        'Tool execution results:',
        ...pendingToolResults,
        'Verify the results above. If a warning or error indicates the edit was shadowed or failed, issue a follow-up tool call; otherwise summarize concisely.',
      ].join('\n\n'),
    })
    pendingToolResults = []
  }

  for (const msg of messages) {
    if (msg.role === 'tool') {
      pendingToolResults.push(`[${msg.tool}] (${msg.isError ? 'error' : 'ok'}):\n${msg.content}`)
      continue
    }
    flushToolResults()
    if (msg.role === 'user') {
      out.push({ role: 'user', content: msg.content })
    } else {
      const toolJson =
        msg.toolCalls && msg.toolCalls.length > 0
          ? `\n\`\`\`json\n${JSON.stringify({ toolCalls: msg.toolCalls.map((c) => ({ tool: c.tool, args: c.args })) })}\n\`\`\``
          : ''
      out.push({ role: 'assistant', content: `${msg.content}${toolJson}`.trim() || '(calling tools)' })
    }
  }
  flushToolResults()
  return out
}

export function hasToolImages(messages: readonly NormalizedAgentMessage[]): boolean {
  return messages.some((m) => m.role === 'tool' && Array.isArray(m.images) && m.images.length > 0)
}

export function buildProviderPayloadAndHeaders(
  req: StructuredTurnRequest,
  options: { useNativeTools: boolean; stripImages?: boolean; stream?: boolean },
): { adapter: CopilotProviderAdapterKind; headers: Record<string, string>; body: string } {
  const adapter = detectProviderAdapter(req.providerId, req.endpoint)
  const useNativeTools = options.useNativeTools && !req.disableNativeTools && req.tools.length > 0
  const includeImages = !(options.stripImages || req.stripImages)
  const stream = options.stream === true

  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(req.headers ?? {}) }
  if (stream && adapter !== 'ollama') {
    headers.Accept = 'text/event-stream'
  }
  const apiKey = req.apiKey?.trim() ?? ''
  if (adapter === 'anthropic') {
    if (apiKey) headers['x-api-key'] = apiKey
    headers['anthropic-version'] = headers['anthropic-version'] ?? '2023-06-01'
  } else if (apiKey && !headers.Authorization) {
    headers.Authorization = `Bearer ${apiKey}`
  }

  const effectiveSystem = useNativeTools
    ? req.systemPrompt
    : `${req.systemPrompt}\n\n${formatToolSchemaFallbackPrompt(req.tools)}`

  if (!useNativeTools) {
    const flat = flattenMessagesForTextFallback(req.messages)
    const payload =
      adapter === 'anthropic'
        ? {
            model: req.model,
            max_tokens: 4096,
            ...(stream ? { stream: true } : {}),
            system: effectiveSystem,
            messages: flat,
          }
        : {
            model: req.model,
            stream,
            messages: [{ role: 'system', content: effectiveSystem }, ...flat],
          }
    return { adapter, headers, body: JSON.stringify(payload) }
  }

  if (adapter === 'anthropic') {
    const anthropicMessages: Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> =
      []
    let pendingToolBlocks: Array<Record<string, unknown>> = []

    const flushToolBlocks = () => {
      if (pendingToolBlocks.length === 0) return
      anthropicMessages.push({ role: 'user', content: pendingToolBlocks })
      pendingToolBlocks = []
    }

    for (const msg of req.messages) {
      if (msg.role === 'tool') {
        const imgs = includeImages && Array.isArray(msg.images) ? msg.images.filter((i) => i.data) : []
        const content: string | Array<Record<string, unknown>> =
          imgs.length > 0
            ? [
                { type: 'text', text: msg.content },
                ...imgs.map((img) => ({
                  type: 'image',
                  source: { type: 'base64', media_type: img.mimeType || 'image/png', data: img.data },
                })),
              ]
            : msg.content
        pendingToolBlocks.push({
          type: 'tool_result',
          tool_use_id: msg.toolCallId,
          content,
          ...(msg.isError ? { is_error: true } : {}),
        })
        continue
      }
      flushToolBlocks()
      if (msg.role === 'user') {
        anthropicMessages.push({ role: 'user', content: msg.content })
      } else if (msg.toolCalls && msg.toolCalls.length > 0) {
        const blocks: Array<Record<string, unknown>> = []
        if (msg.content.trim()) {
          blocks.push({ type: 'text', text: msg.content })
        }
        for (const tc of msg.toolCalls) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.tool, input: tc.args })
        }
        anthropicMessages.push({ role: 'assistant', content: blocks })
      } else {
        anthropicMessages.push({ role: 'assistant', content: msg.content })
      }
    }
    flushToolBlocks()

    const payload = {
      model: req.model,
      max_tokens: 4096,
      ...(stream ? { stream: true } : {}),
      system: effectiveSystem,
      tools: req.tools.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        input_schema: t.inputSchema,
      })),
      messages: anthropicMessages,
    }
    return { adapter, headers, body: JSON.stringify(payload) }
  }

  if (adapter === 'ollama') {
    const ollamaMessages: Array<Record<string, unknown>> = [{ role: 'system', content: effectiveSystem }]
    let queuedOllamaImages: string[] = []
    const flushOllamaImages = () => {
      if (queuedOllamaImages.length === 0) return
      ollamaMessages.push({
        role: 'user',
        content: 'Attached screenshot(s) returned by capture_screenshot.',
        images: queuedOllamaImages,
      })
      queuedOllamaImages = []
    }
    for (const msg of req.messages) {
      if (msg.role === 'tool') {
        ollamaMessages.push({ role: 'tool', content: msg.content })
        if (includeImages && Array.isArray(msg.images)) {
          for (const img of msg.images) {
            if (img.data) queuedOllamaImages.push(img.data)
          }
        }
        continue
      }
      flushOllamaImages()
      if (msg.role === 'user') {
        ollamaMessages.push({ role: 'user', content: msg.content })
      } else {
        ollamaMessages.push({
          role: 'assistant',
          content: msg.content,
          ...(msg.toolCalls && msg.toolCalls.length > 0
            ? {
                tool_calls: msg.toolCalls.map((tc) => ({
                  function: { name: tc.tool, arguments: tc.args },
                })),
              }
            : {}),
        })
      }
    }
    flushOllamaImages()
    const payload = {
      model: req.model,
      stream,
      tools: req.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description ?? '',
          parameters: t.inputSchema,
        },
      })),
      messages: ollamaMessages,
    }
    return { adapter, headers, body: JSON.stringify(payload) }
  }

  // OpenAI-compatible (OpenAI, LM Studio, Gemini OpenAI-compat, OpenRouter, Custom)
  const openaiMessages: Array<Record<string, unknown>> = [{ role: 'system', content: effectiveSystem }]
  let queuedOpenAiImages: NormalizedToolImage[] = []
  const flushOpenAiImages = () => {
    if (queuedOpenAiImages.length === 0) return
    openaiMessages.push({
      role: 'user',
      content: [
        { type: 'text', text: 'Attached screenshot(s) returned by capture_screenshot:' },
        ...queuedOpenAiImages.map((img) => ({
          type: 'image_url',
          image_url: {
            url: `data:${img.mimeType || 'image/png'};base64,${img.data}`,
            detail: 'low',
          },
        })),
      ],
    })
    queuedOpenAiImages = []
  }

  for (const msg of req.messages) {
    if (msg.role === 'tool') {
      openaiMessages.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: msg.content,
      })
      if (includeImages && Array.isArray(msg.images)) {
        for (const img of msg.images) {
          if (img.data) queuedOpenAiImages.push(img)
        }
      }
      continue
    }
    flushOpenAiImages()
    if (msg.role === 'user') {
      openaiMessages.push({ role: 'user', content: msg.content })
    } else if (msg.toolCalls && msg.toolCalls.length > 0) {
      openaiMessages.push({
        role: 'assistant',
        content: msg.content.trim() ? msg.content : null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.tool,
            arguments: JSON.stringify(tc.args),
          },
        })),
      })
    } else {
      openaiMessages.push({ role: 'assistant', content: msg.content })
    }
  }
  flushOpenAiImages()

  const payload = {
    model: req.model,
    stream,
    tools: req.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description ?? '',
        parameters: t.inputSchema,
      },
    })),
    tool_choice: 'auto',
    messages: openaiMessages,
  }
  return { adapter, headers, body: JSON.stringify(payload) }
}

export function parseProviderResponse(
  adapter: CopilotProviderAdapterKind,
  rawBody: string,
  options: { allowTextFallback: boolean },
): ParsedProviderTurn {
  let reply = rawBody
  const nativeCalls: NormalizedToolCall[] = []

  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>

    if (adapter === 'anthropic' && Array.isArray(parsed.content)) {
      const textParts: string[] = []
      let idx = 0
      for (const block of parsed.content) {
        if (!isPlainObject(block)) continue
        if (block.type === 'text' && typeof block.text === 'string') {
          textParts.push(block.text)
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          idx += 1
          nativeCalls.push({
            id: typeof block.id === 'string' && block.id.trim() ? block.id : `anthropic-tc-${idx}`,
            tool: block.name.trim(),
            args: safeParseJsonObject(block.input),
          })
        }
      }
      reply = textParts.join('\n').trim()
    } else if (isPlainObject(parsed.message)) {
      // Ollama `/api/chat`
      reply = typeof parsed.message.content === 'string' ? parsed.message.content : ''
      if (Array.isArray(parsed.message.tool_calls)) {
        let idx = 0
        for (const tc of parsed.message.tool_calls) {
          if (!isPlainObject(tc)) continue
          const fn = isPlainObject(tc.function) ? tc.function : null
          const name = fn && typeof fn.name === 'string' ? fn.name.trim() : ''
          if (!name) continue
          idx += 1
          nativeCalls.push({
            id: typeof tc.id === 'string' && tc.id.trim() ? tc.id : `ollama-tc-${idx}`,
            tool: name,
            args: safeParseJsonObject(fn?.arguments),
          })
        }
      }
    } else if (Array.isArray(parsed.choices) && parsed.choices.length > 0 && isPlainObject(parsed.choices[0])) {
      // OpenAI-compatible `/v1/chat/completions`
      const msg = isPlainObject(parsed.choices[0].message) ? parsed.choices[0].message : null
      reply = msg && typeof msg.content === 'string' ? msg.content : ''
      if (msg && Array.isArray(msg.tool_calls)) {
        let idx = 0
        for (const tc of msg.tool_calls) {
          if (!isPlainObject(tc)) continue
          const fn = isPlainObject(tc.function) ? tc.function : null
          const name = fn && typeof fn.name === 'string' ? fn.name.trim() : ''
          if (!name) continue
          idx += 1
          nativeCalls.push({
            id: typeof tc.id === 'string' && tc.id.trim() ? tc.id : `openai-tc-${idx}`,
            tool: name,
            args: safeParseJsonObject(fn?.arguments),
          })
        }
      }
    } else if (typeof parsed.response === 'string') {
      reply = parsed.response
    } else if (
      Array.isArray(parsed.content) &&
      isPlainObject(parsed.content[0]) &&
      typeof parsed.content[0].text === 'string'
    ) {
      reply = parsed.content[0].text
    }
  } catch {
    /* keep rawBody as text */
  }

  if (nativeCalls.length > 0) {
    return { reply, toolCalls: nativeCalls, usedFallback: false }
  }

  if (options.allowTextFallback) {
    const fallbackCalls = extractFallbackToolCallsFromText(reply)
    if (fallbackCalls.length > 0) {
      return { reply, toolCalls: fallbackCalls, usedFallback: true }
    }
  }

  return { reply, toolCalls: [], usedFallback: false }
}

export function formatCliConversationPrompt(messages: readonly NormalizedAgentMessage[]): string {
  const flat = flattenMessagesForTextFallback(messages)
  if (flat.length === 0) return ''
  if (flat.length === 1) return flat[0]!.content
  return flat.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content}`).join('\n\n')
}

/** Make partially-streamed HTML paint cleanly without broken tags or half-written scripts. */
export function healPartialHtml(html: string): string {
  let out = html
  const lastOpen = out.lastIndexOf('<')
  if (lastOpen > out.lastIndexOf('>')) {
    out = out.slice(0, lastOpen)
  }
  const lower = out.toLowerCase()
  const scriptAt = lower.lastIndexOf('<script')
  if (scriptAt !== -1 && lower.indexOf('</script', scriptAt) === -1) {
    out = out.slice(0, scriptAt)
  }
  const lowerAfterScript = out.toLowerCase()
  const styleAt = lowerAfterScript.lastIndexOf('<style')
  if (styleAt !== -1 && lowerAfterScript.indexOf('</style', styleAt) === -1) {
    out += '</style>'
  }
  return out
}

/** Extract and decode a (possibly incomplete) JSON string property from an in-flight tool-call JSON buffer. */
export function extractPartialJsonStringField(partialJson: string, fieldName: string): string | null {
  const keyNeedle = `"${fieldName}"`
  let searchFrom = 0
  while (searchFrom < partialJson.length) {
    const keyIdx = partialJson.indexOf(keyNeedle, searchFrom)
    if (keyIdx === -1) return null
    let i = keyIdx + keyNeedle.length
    while (i < partialJson.length && /\s/.test(partialJson[i]!)) i += 1
    if (partialJson[i] !== ':') {
      searchFrom = keyIdx + keyNeedle.length
      continue
    }
    i += 1
    while (i < partialJson.length && /\s/.test(partialJson[i]!)) i += 1
    if (partialJson[i] !== '"') {
      searchFrom = i
      continue
    }
    i += 1
    let decoded = ''
    while (i < partialJson.length) {
      const ch = partialJson[i]!
      if (ch === '"') return decoded
      if (ch === '\\') {
        if (i + 1 >= partialJson.length) return decoded
        const next = partialJson[i + 1]!
        if (next === 'n') {
          decoded += '\n'
          i += 2
        } else if (next === 'r') {
          decoded += '\r'
          i += 2
        } else if (next === 't') {
          decoded += '\t'
          i += 2
        } else if (next === '"' || next === '\\' || next === '/') {
          decoded += next
          i += 2
        } else if (next === 'u') {
          if (i + 5 >= partialJson.length) return decoded
          const hex = partialJson.slice(i + 2, i + 6)
          const cp = Number.parseInt(hex, 16)
          if (Number.isFinite(cp)) decoded += String.fromCharCode(cp)
          i += 6
        } else {
          decoded += next
          i += 2
        }
        continue
      }
      decoded += ch
      i += 1
    }
    return decoded
  }
  return null
}

export interface StreamHtmlPreviewEvent {
  tool: string
  artifactId?: string
  html: string
}

export interface ConsumeProviderStreamCallbacks {
  onTextDelta?: (delta: string) => void
  onHtmlPreview?: (preview: StreamHtmlPreviewEvent) => void
  previewThrottleMs?: number
}

export async function consumeProviderStream(
  adapter: CopilotProviderAdapterKind,
  upstream: Response,
  callbacks: ConsumeProviderStreamCallbacks = {},
): Promise<ParsedProviderTurn> {
  const contentType = (upstream.headers.get('content-type') ?? '').toLowerCase()
  const isStreamBody =
    Boolean(upstream.body) &&
    (contentType.includes('text/event-stream') ||
      contentType.includes('application/x-ndjson') ||
      contentType.includes('application/ndjson') ||
      adapter === 'ollama')

  if (!isStreamBody || !upstream.body) {
    const raw = await upstream.text()
    const parsed = parseProviderResponse(adapter, raw, { allowTextFallback: true })
    if (parsed.reply && callbacks.onTextDelta) callbacks.onTextDelta(parsed.reply)
    return parsed
  }

  const throttleMs = callbacks.previewThrottleMs ?? 75
  let lastPreviewAt = 0
  let lastPreviewLen = 0
  const maybeEmitHtmlPreview = (toolName: string, partialArgs: string) => {
    if (!callbacks.onHtmlPreview || toolName !== 'write_html') return
    const now = Date.now()
    if (now - lastPreviewAt < throttleMs) return
    const rawHtml = extractPartialJsonStringField(partialArgs, 'html')
    if (!rawHtml || rawHtml.length < 32 || rawHtml.length === lastPreviewLen) return
    const healed = healPartialHtml(rawHtml).trim()
    if (!healed) return
    const artifactId = extractPartialJsonStringField(partialArgs, 'artifactId')?.trim() || undefined
    lastPreviewAt = now
    lastPreviewLen = rawHtml.length
    callbacks.onHtmlPreview({ tool: toolName, artifactId, html: healed })
  }

  let reply = ''
  const openaiBuilders = new Map<number, { id: string; name: string; argsBuf: string }>()
  const anthropicBuilders = new Map<number, { id: string; name: string; argsBuf: string }>()
  const ollamaCalls: NormalizedToolCall[] = []

  const processOpenAiJson = (dataStr: string) => {
    if (!dataStr || dataStr === '[DONE]') return
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(dataStr) as unknown
      if (!isPlainObject(raw)) return
      parsed = raw
    } catch {
      return
    }
    const choices = Array.isArray(parsed.choices) ? parsed.choices : []
    const choice0 = choices[0]
    if (!isPlainObject(choice0)) return
    const delta = isPlainObject(choice0.delta) ? choice0.delta : null
    if (!delta) return
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      reply += delta.content
      callbacks.onTextDelta?.(delta.content)
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const rawTc of delta.tool_calls) {
        if (!isPlainObject(rawTc)) continue
        const idx = typeof rawTc.index === 'number' ? rawTc.index : openaiBuilders.size
        const existing = openaiBuilders.get(idx) ?? { id: `openai-tc-${idx + 1}`, name: '', argsBuf: '' }
        if (typeof rawTc.id === 'string' && rawTc.id.trim()) existing.id = rawTc.id.trim()
        const fn = isPlainObject(rawTc.function) ? rawTc.function : null
        if (fn) {
          if (typeof fn.name === 'string' && fn.name) existing.name += fn.name
          if (typeof fn.arguments === 'string' && fn.arguments) existing.argsBuf += fn.arguments
        }
        openaiBuilders.set(idx, existing)
        if (existing.name === 'write_html' && existing.argsBuf.length > 0) {
          maybeEmitHtmlPreview(existing.name, existing.argsBuf)
        }
      }
    }
  }

  const processAnthropicEvent = (dataStr: string) => {
    if (!dataStr || dataStr === '[DONE]') return
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(dataStr) as unknown
      if (!isPlainObject(raw)) return
      parsed = raw
    } catch {
      return
    }
    const evType = typeof parsed.type === 'string' ? parsed.type : ''
    if (evType === 'content_block_start' && isPlainObject(parsed.content_block)) {
      const idx = typeof parsed.index === 'number' ? parsed.index : anthropicBuilders.size
      const block = parsed.content_block
      if (block.type === 'tool_use' && typeof block.name === 'string') {
        anthropicBuilders.set(idx, {
          id: typeof block.id === 'string' && block.id.trim() ? block.id.trim() : `anthropic-tc-${idx + 1}`,
          name: block.name.trim(),
          argsBuf: '',
        })
      }
      return
    }
    if (evType === 'content_block_delta' && isPlainObject(parsed.delta)) {
      const idx = typeof parsed.index === 'number' ? parsed.index : 0
      const delta = parsed.delta
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        reply += delta.text
        callbacks.onTextDelta?.(delta.text)
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const builder = anthropicBuilders.get(idx)
        if (builder) {
          builder.argsBuf += delta.partial_json
          if (builder.name === 'write_html') {
            maybeEmitHtmlPreview(builder.name, builder.argsBuf)
          }
        }
      }
    }
  }

  const processOllamaLine = (line: string) => {
    if (!line.trim()) return
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(line) as unknown
      if (!isPlainObject(raw)) return
      parsed = raw
    } catch {
      return
    }
    const msg = isPlainObject(parsed.message) ? parsed.message : null
    if (!msg) return
    if (typeof msg.content === 'string' && msg.content.length > 0) {
      reply += msg.content
      callbacks.onTextDelta?.(msg.content)
    }
    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        if (!isPlainObject(tc)) continue
        const fn = isPlainObject(tc.function) ? tc.function : null
        const name = fn && typeof fn.name === 'string' ? fn.name.trim() : ''
        if (!name) continue
        ollamaCalls.push({
          id: typeof tc.id === 'string' && tc.id.trim() ? tc.id.trim() : `ollama-tc-${ollamaCalls.length + 1}`,
          tool: name,
          args: safeParseJsonObject(fn?.arguments),
        })
      }
    }
  }

  const reader = upstream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      if (adapter === 'ollama') {
        while (true) {
          const nl = buffer.indexOf('\n')
          if (nl === -1) break
          const line = buffer.slice(0, nl)
          buffer = buffer.slice(nl + 1)
          processOllamaLine(line)
        }
      } else {
        while (true) {
          const sep = buffer.indexOf('\n')
          if (sep === -1) break
          const rawLine = buffer.slice(0, sep).replace(/\r$/, '')
          buffer = buffer.slice(sep + 1)
          if (!rawLine.startsWith('data:')) continue
          const dataStr = rawLine.slice(5).trim()
          if (adapter === 'anthropic') processAnthropicEvent(dataStr)
          else processOpenAiJson(dataStr)
        }
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) {
      if (adapter === 'ollama') {
        processOllamaLine(buffer)
      } else if (buffer.trim().startsWith('data:')) {
        const dataStr = buffer.trim().slice(5).trim()
        if (adapter === 'anthropic') processAnthropicEvent(dataStr)
        else processOpenAiJson(dataStr)
      }
    }
  } finally {
    reader.releaseLock()
  }

  const nativeCalls: NormalizedToolCall[] = []
  if (adapter === 'anthropic') {
    for (const [, b] of [...anthropicBuilders.entries()].sort((a, b) => a[0] - b[0])) {
      if (b.name) nativeCalls.push({ id: b.id, tool: b.name, args: safeParseJsonObject(b.argsBuf) })
    }
  } else if (adapter === 'ollama') {
    nativeCalls.push(...ollamaCalls)
  } else {
    for (const [, b] of [...openaiBuilders.entries()].sort((a, b) => a[0] - b[0])) {
      if (b.name) nativeCalls.push({ id: b.id, tool: b.name, args: safeParseJsonObject(b.argsBuf) })
    }
  }

  if (nativeCalls.length > 0) {
    return { reply, toolCalls: nativeCalls, usedFallback: false }
  }

  const fallbackCalls = extractFallbackToolCallsFromText(reply)
  if (fallbackCalls.length > 0) {
    return { reply, toolCalls: fallbackCalls, usedFallback: true }
  }

  return { reply, toolCalls: [], usedFallback: false }
}
