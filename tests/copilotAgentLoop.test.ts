import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as parse5 from 'parse5'
import { describe, expect, it } from 'vitest'
import {
  findElementByCssSelector,
  isFlexOrGridContainer,
  parseStylesheetRules,
} from '../packages/design-engine/src/cssSelector.ts'
import {
  AiUndoRingBuffer,
  applyBatchDomPatch,
  applyDomPatch,
  extractDomTree,
} from '../packages/design-engine/src/index.ts'
import type { DesignArtifact } from '../packages/local-contracts/src/index.ts'
import { LocalMcpBridge } from '../packages/local-mcp/src/bridge.ts'
import { callMcpTool, listMcpTools } from '../packages/local-mcp/src/tools.ts'
import { buildAcpClientRequestReply } from '../server/cliHarness.ts'
import { computeArrangedPositions, computeAutoPlacement } from '../server/layoutStore.ts'
import {
  buildProviderPayloadAndHeaders,
  consumeProviderStream,
  detectProviderAdapter,
  extractFallbackToolCallsFromText,
  extractPartialJsonStringField,
  healPartialHtml,
  isToolsUnsupportedError,
  isVisionUnsupportedError,
  parseProviderResponse,
  type StreamHtmlPreviewEvent,
} from '../server/copilotAdapter.ts'
import {
  MAX_AGENT_STEPS,
  extractArtboardStyleSummary,
  extractCompactArtboardContext,
  runCopilotAgentLoop,
  summarizeArtboardElements,
} from '../src/lib/localCopilot.ts'
import {
  formatConciseReply,
  parseDirectBatchPatch,
  parseDirectTokenCommand,
  resolvePromptRoute,
} from '../src/lib/promptComposer.ts'

const SAMPLE_UNID_HTML = `<!doctype html>
<html>
<head>
  <style>
    body { margin: 0; background-color: #f5f5f5; color: #111111; }
    .shell { display: flex; background: #ffffff; padding: 24px; }
    .hero-title { color: #222222 !important; }
  </style>
</head>
<body>
  <div class="shell">
    <header>
      <h1 class="hero-title">Hello Rosco</h1>
      <p style="color: #666666">Subtitle copy</p>
    </header>
  </div>
</body>
</html>`

const TEST_ARTIFACT: DesignArtifact = {
  id: 'landing',
  name: 'landing',
  projection: 'web',
  htmlPath: '/tmp/landing.html',
  sha256: 'test',
}

describe('copilot provider adapters', () => {
  const sampleTools = [
    {
      name: 'batch_patch',
      description: 'Apply DOM edits.',
      inputSchema: { type: 'object', properties: { artifactId: { type: 'string' } }, required: ['artifactId'] },
    },
  ]

  it('formats OpenAI, Ollama, and Anthropic native tool payloads and parses tool calls', () => {
    expect(detectProviderAdapter('openai', 'https://api.openai.com/v1/chat/completions')).toBe('openai')
    expect(detectProviderAdapter('ollama', 'http://127.0.0.1:11434/api/chat')).toBe('ollama')
    expect(detectProviderAdapter('anthropic', 'https://api.anthropic.com/v1/messages')).toBe('anthropic')

    const openaiReq = buildProviderPayloadAndHeaders(
      {
        providerId: 'openai',
        endpoint: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test',
        systemPrompt: 'sys',
        messages: [
          { role: 'user', content: 'Make bg dark' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'tc-1', tool: 'batch_patch', args: { artifactId: 'a' } }],
          },
          { role: 'tool', toolCallId: 'tc-1', tool: 'batch_patch', content: '{"ok":true}' },
        ],
        tools: sampleTools,
      },
      { useNativeTools: true },
    )
    const openaiBody = JSON.parse(openaiReq.body) as Record<string, unknown>
    expect(openaiReq.headers.Authorization).toBe('Bearer sk-test')
    expect(Array.isArray(openaiBody.tools)).toBe(true)
    expect(openaiBody.tool_choice).toBe('auto')

    const parsedOpenai = parseProviderResponse(
      'openai',
      JSON.stringify({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'batch_patch', arguments: '{"artifactId":"landing"}' },
                },
              ],
            },
          },
        ],
      }),
      { allowTextFallback: true },
    )
    expect(parsedOpenai.usedFallback).toBe(false)
    expect(parsedOpenai.toolCalls).toEqual([{ id: 'call_1', tool: 'batch_patch', args: { artifactId: 'landing' } }])

    const parsedOllama = parseProviderResponse(
      'ollama',
      JSON.stringify({
        message: {
          content: '',
          tool_calls: [{ function: { name: 'read_artifact', arguments: { id: 'landing' } } }],
        },
      }),
      { allowTextFallback: true },
    )
    expect(parsedOllama.toolCalls).toEqual([{ id: 'ollama-tc-1', tool: 'read_artifact', args: { id: 'landing' } }])

    const anthropicReq = buildProviderPayloadAndHeaders(
      {
        providerId: 'anthropic',
        endpoint: 'https://api.anthropic.com/v1/messages',
        model: 'claude-3-5-sonnet-latest',
        apiKey: 'ant-key',
        systemPrompt: 'sys',
        messages: [
          { role: 'user', content: 'Inspect' },
          {
            role: 'assistant',
            content: 'Checking',
            toolCalls: [{ id: 'tu-1', tool: 'read_artifact', args: { id: 'landing' } }],
          },
          { role: 'tool', toolCallId: 'tu-1', tool: 'read_artifact', content: '{"html":"..."}' },
        ],
        tools: sampleTools,
      },
      { useNativeTools: true },
    )
    expect(anthropicReq.headers['x-api-key']).toBe('ant-key')
    const parsedAnthropic = parseProviderResponse(
      'anthropic',
      JSON.stringify({
        content: [
          { type: 'text', text: 'Patching shell' },
          { type: 'tool_use', id: 'tu-2', name: 'batch_patch', input: { artifactId: 'landing' } },
        ],
      }),
      { allowTextFallback: true },
    )
    expect(parsedAnthropic.reply).toBe('Patching shell')
    expect(parsedAnthropic.toolCalls).toEqual([{ id: 'tu-2', tool: 'batch_patch', args: { artifactId: 'landing' } }])
  })

  it('detects unsupported-tools HTTP errors and parses strict JSON fallback tool calls', () => {
    expect(isToolsUnsupportedError(400, '{"error":"model does not support tools"}')).toBe(true)
    expect(isToolsUnsupportedError(500, 'internal server error')).toBe(false)
    expect(isVisionUnsupportedError(400, '{"error":"model does not support image_url"}')).toBe(true)
    expect(isVisionUnsupportedError(500, 'timeout')).toBe(false)

    const fallback = extractFallbackToolCallsFromText(
      'Checking first:\n```json\n{"toolCalls":[{"tool":"read_artifact","args":{"id":"landing"}}]}\n```',
    )
    expect(fallback).toEqual([{ id: 'fallback-1', tool: 'read_artifact', args: { id: 'landing' } }])
  })

  it('forwards capture_screenshot image blocks per provider and supports stripImages fallback', () => {
    const messages = [
      { role: 'user' as const, content: 'Critique the visual layout' },
      {
        role: 'assistant' as const,
        content: '',
        toolCalls: [
          { id: 'tc-1', tool: 'capture_screenshot', args: { artifactId: 'landing' } },
          { id: 'tc-2', tool: 'get_computed_bounds', args: { artifactId: 'landing' } },
        ],
      },
      {
        role: 'tool' as const,
        toolCallId: 'tc-1',
        tool: 'capture_screenshot',
        content: '{"artifactId":"landing","width":1280,"height":800}',
        images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
      },
      {
        role: 'tool' as const,
        toolCallId: 'tc-2',
        tool: 'get_computed_bounds',
        content: '{"horizontalOverflow":false}',
      },
    ]

    // OpenAI: must flush ALL role:tool messages before appending the user image_url message
    const openaiBuilt = buildProviderPayloadAndHeaders(
      {
        providerId: 'openai',
        endpoint: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o-mini',
        systemPrompt: 'sys',
        messages,
        tools: sampleTools,
      },
      { useNativeTools: true },
    )
    const openaiMsgs = (JSON.parse(openaiBuilt.body) as { messages: Array<{ role: string; content: unknown }> })
      .messages
    expect(openaiMsgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'user'])
    expect(JSON.stringify(openaiMsgs[5]?.content)).toContain('data:image/png;base64,iVBORw0KGgo=')
    expect(JSON.stringify(openaiMsgs[5]?.content)).toContain('"detail":"low"')

    // stripImages removes the multimodal follow-up cleanly for text-only models
    const openaiStripped = buildProviderPayloadAndHeaders(
      {
        providerId: 'openai',
        endpoint: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o-mini',
        systemPrompt: 'sys',
        messages,
        tools: sampleTools,
      },
      { useNativeTools: true, stripImages: true },
    )
    const strippedMsgs = (JSON.parse(openaiStripped.body) as { messages: Array<{ role: string }> }).messages
    expect(strippedMsgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool'])

    // Anthropic: embeds base64 image block directly inside tool_result.content
    const anthropicBuilt = buildProviderPayloadAndHeaders(
      {
        providerId: 'anthropic',
        endpoint: 'https://api.anthropic.com/v1/messages',
        model: 'claude-3-5-sonnet-latest',
        systemPrompt: 'sys',
        messages,
        tools: sampleTools,
      },
      { useNativeTools: true },
    )
    expect(anthropicBuilt.body).toContain('"type":"image"')
    expect(anthropicBuilt.body).toContain('"data":"iVBORw0KGgo="')

    // Ollama: attaches raw base64 strings on follow-up user message images[]
    const ollamaBuilt = buildProviderPayloadAndHeaders(
      {
        providerId: 'ollama',
        endpoint: 'http://127.0.0.1:11434/api/chat',
        model: 'llama3.2-vision',
        systemPrompt: 'sys',
        messages,
        tools: sampleTools,
      },
      { useNativeTools: true },
    )
    const ollamaMsgs = (JSON.parse(ollamaBuilt.body) as { messages: Array<{ role: string; images?: string[] }> })
      .messages
    expect(ollamaMsgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'user'])
    expect(ollamaMsgs[5]?.images).toEqual(['iVBORw0KGgo='])
  })
})

describe('full DOM + style visibility and post-edit verification', () => {
  it('extracts selector paths and style hints for un-IDd HTML nodes in extractDomTree and summarizeArtboardElements', () => {
    const tree = extractDomTree(SAMPLE_UNID_HTML)
    expect(tree.length).toBe(1)
    const shell = tree[0]!
    expect(shell.tag).toBe('div')
    expect(typeof shell.id).toBe('string')
    expect(shell.selector).toBe('body > div:nth-of-type(1)')
    expect(shell.styles?.background).toBe('#ffffff')
    expect(shell.styles?.display).toBe('flex')
    expect(shell.children?.[0]?.children?.[0]?.selector).toBe(
      'body > div:nth-of-type(1) > header:nth-of-type(1) > h1:nth-of-type(1)',
    )

    const summary = summarizeArtboardElements(SAMPLE_UNID_HTML)
    expect(summary).toContain('path="body"')
    expect(summary).toContain('path="body > div:nth-of-type(1)"')
    expect(summary).toContain('background:#ffffff')
    expect(summary).toContain('Hello Rosco')

    expect(extractArtboardStyleSummary(SAMPLE_UNID_HTML)).toContain(
      '.shell { display: flex; background: #ffffff; padding: 24px; }',
    )
    expect(extractCompactArtboardContext(SAMPLE_UNID_HTML)).toContain('<div class="shell">')
  })

  it('returns verification snippet and shadowing/!important warnings on batch_patch and patch_node', () => {
    let writtenHtml = ''
    const bodyPatch = applyBatchDomPatch({
      artifact: TEST_ARTIFACT,
      html: SAMPLE_UNID_HTML,
      operations: [{ id: 'body', styles: { 'background-color': '#111827' } }],
      writeFile: (_p, content) => {
        writtenHtml = content
      },
    })
    expect(bodyPatch.ok).toBe(true)
    expect(writtenHtml).toContain('background-color: #111827')
    expect(bodyPatch.verification?.length).toBe(1)
    expect(bodyPatch.verification?.[0]?.resolvedSelector).toBe('body')
    expect(
      bodyPatch.verification?.[0]?.warnings?.some(
        (w) => w.includes('body > div:nth-of-type(1)') && w.includes('#ffffff'),
      ),
    ).toBe(true)

    // Patching an un-IDd node with CSS path where stylesheet uses !important emits an override warning
    const h1Patch = applyDomPatch({
      artifact: TEST_ARTIFACT,
      html: SAMPLE_UNID_HTML,
      op: {
        nodeId: 'body > div:nth-of-type(1) > header:nth-of-type(1) > h1:nth-of-type(1)',
        action: 'update_styles',
        payload: { color: '#ff0000' },
      },
      writeFile: () => {},
    })
    expect(h1Patch.ok).toBe(true)
    expect(h1Patch.verification?.[0]?.inlineStyle).toContain('color: #ff0000')
    expect(h1Patch.verification?.[0]?.warnings?.some((w) => w.includes('!important'))).toBe(true)
  })
})

describe('multi-step agent loop, fast-path, and atomic turn undo coalescing', () => {
  it('exits in 1 step on clean mutations (fast-path) and self-corrects when verification warns', async () => {
    expect(MAX_AGENT_STEPS).toBeGreaterThanOrEqual(6)

    // 1. Clean 1-shot edit fast-path (only 1 model call!)
    let cleanCalls = 0
    const fastOutcome = await runCopilotAgentLoop({
      initialPrompt: 'Change shell background to dark slate',
      autoExecuteMutations: true,
      invokeModel: async () => {
        cleanCalls += 1
        return {
          ok: true,
          reply: '',
          toolCalls: [
            {
              id: 'tc-1',
              tool: 'batch_patch',
              args: { artifactId: 'landing', intent: 'Darken shell background', operations: [] },
            },
          ],
          durationMs: 120,
        }
      },
      executeTool: async () => ({
        ok: true,
        output: JSON.stringify({
          ok: true,
          verification: [
            {
              target: 'shell',
              resolvedSelector: 'body > div:nth-of-type(1)',
              tag: 'div',
              snippet: '<div style="background:#0f172a">',
            },
          ],
        }),
        durationMs: 0.8,
      }),
    })
    expect(cleanCalls).toBe(1)
    expect(fastOutcome.ok).toBe(true)
    expect(fastOutcome.mutated).toBe(true)
    expect(fastOutcome.steps).toBe(1)

    // 2. Interleaved read -> shadowed patch -> verification warning -> self-correct -> done
    let stepIdx = 0
    const selfCorrectOutcome = await runCopilotAgentLoop({
      initialPrompt: 'Make the page background navy',
      autoExecuteMutations: true,
      invokeModel: async (messages) => {
        stepIdx += 1
        if (stepIdx === 1) {
          return {
            ok: true,
            reply: '',
            toolCalls: [{ id: 'r-1', tool: 'read_artifact', args: { id: 'landing' } }],
            durationMs: 80,
          }
        }
        if (stepIdx === 2) {
          return {
            ok: true,
            reply: '',
            toolCalls: [
              {
                id: 'm-1',
                tool: 'batch_patch',
                args: { artifactId: 'landing', intent: 'Set body bg', operations: [] },
              },
            ],
            durationMs: 90,
          }
        }
        if (stepIdx === 3) {
          // Verify warning from step 2 was delivered in tool message
          const lastToolMsg = messages[messages.length - 1]
          expect(lastToolMsg?.role).toBe('tool')
          expect(lastToolMsg?.content).toContain('visually shadow')
          return {
            ok: true,
            reply: '',
            toolCalls: [
              {
                id: 'm-2',
                tool: 'batch_patch',
                args: { artifactId: 'landing', intent: 'Also set .shell bg to navy', operations: [] },
              },
            ],
            durationMs: 85,
          }
        }
        return { ok: true, reply: 'Updated both body and .shell to navy.', toolCalls: [], durationMs: 50 }
      },
      executeTool: async (call) => {
        if (call.tool === 'read_artifact') {
          return { ok: true, output: JSON.stringify({ html: SAMPLE_UNID_HTML }), durationMs: 0.4 }
        }
        if (call.args.intent === 'Set body bg') {
          return {
            ok: true,
            output: JSON.stringify({
              ok: true,
              verification: [
                {
                  target: 'body',
                  resolvedSelector: 'body',
                  tag: 'body',
                  snippet: '<body style="background-color:#0f172a">',
                  warnings: [
                    'Child <div> (selector "body > div:nth-of-type(1)") has opaque background: #ffffff, which may visually shadow "body"\'s background.',
                  ],
                },
              ],
            }),
            durationMs: 0.7,
          }
        }
        return {
          ok: true,
          output: JSON.stringify({
            ok: true,
            verification: [
              {
                target: 'body > div:nth-of-type(1)',
                resolvedSelector: 'body > div:nth-of-type(1)',
                tag: 'div',
                snippet: '<div class="shell" style="background-color:#0f172a">',
              },
            ],
          }),
          durationMs: 0.6,
        }
      },
    })
    expect(selfCorrectOutcome.ok).toBe(true)
    expect(selfCorrectOutcome.steps).toBe(3) // step 3 clean mutation hits fast-path!
    expect(selfCorrectOutcome.executedToolCalls.map((c) => c.tool)).toEqual([
      'read_artifact',
      'batch_patch',
      'batch_patch',
    ])

    // 3. Advisory (@copilot) mode auto-runs read-only tools, then gates mutating tool calls
    let advisoryStep = 0
    const advisoryOutcome = await runCopilotAgentLoop({
      initialPrompt: 'Suggest a dark theme change',
      autoExecuteMutations: false,
      invokeModel: async () => {
        advisoryStep += 1
        if (advisoryStep === 1) {
          return {
            ok: true,
            reply: '',
            toolCalls: [{ id: 'q-1', tool: 'query_tokens', args: {} }],
            durationMs: 40,
          }
        }
        return {
          ok: true,
          reply: 'Ready to apply dark surface token.',
          toolCalls: [
            { id: 'u-1', tool: 'update_token', args: { name: '--bg', value: '#0f172a', intent: 'Dark surface' } },
          ],
          durationMs: 45,
        }
      },
      executeTool: async (call) => {
        expect(call.tool).toBe('query_tokens')
        return { ok: true, output: JSON.stringify({ tokens: [] }), durationMs: 0.3 }
      },
    })
    expect(advisoryOutcome.ok).toBe(true)
    expect(advisoryOutcome.mutated).toBe(false)
    expect(advisoryOutcome.executedToolCalls.map((c) => c.tool)).toEqual(['query_tokens'])
    expect(advisoryOutcome.pendingMutatingCalls?.map((c) => c.tool)).toEqual(['update_token'])

    // 4. Progressive piece-by-piece build (write_html -> insert_html -> insert_html -> summary)
    //    must NOT short-circuit after step 1 so sections assemble progressively on canvas.
    let buildStep = 0
    const buildOutcome = await runCopilotAgentLoop({
      initialPrompt: 'Design a new SaaS landing page',
      autoExecuteMutations: true,
      invokeModel: async () => {
        buildStep += 1
        if (buildStep === 1) {
          return {
            ok: true,
            reply: '',
            toolCalls: [
              {
                id: 'b-1',
                tool: 'write_html',
                args: {
                  artifactId: 'saas-landing',
                  html: '<main data-rosco-id="root"><header>Nav</header></main>',
                  intent: 'Create landing shell',
                },
              },
            ],
            durationMs: 90,
          }
        }
        if (buildStep === 2) {
          return {
            ok: true,
            reply: '',
            toolCalls: [
              {
                id: 'b-2',
                tool: 'patch_node',
                args: {
                  artifactId: 'saas-landing',
                  nodeId: 'root',
                  action: 'insert_html',
                  payload: { html: '<section>Hero</section>', position: 'beforeend' },
                  intent: 'Add hero section',
                },
              },
            ],
            durationMs: 85,
          }
        }
        if (buildStep === 3) {
          return {
            ok: true,
            reply: '',
            toolCalls: [
              {
                id: 'b-3',
                tool: 'patch_node',
                args: {
                  artifactId: 'saas-landing',
                  nodeId: 'root',
                  action: 'insert_html',
                  payload: { html: '<section>Pricing</section>', position: 'beforeend' },
                  intent: 'Add pricing section',
                },
              },
            ],
            durationMs: 80,
          }
        }
        return { ok: true, reply: 'Built SaaS landing page (Nav, Hero, Pricing).', toolCalls: [], durationMs: 40 }
      },
      executeTool: async () => ({ ok: true, output: '{"ok":true}', durationMs: 0.9 }),
    })
    expect(buildOutcome.ok).toBe(true)
    expect(buildOutcome.mutated).toBe(true)
    expect(buildOutcome.steps).toBe(4)
    expect(buildOutcome.executedToolCalls.map((c) => c.tool)).toEqual(['write_html', 'patch_node', 'patch_node'])
  })

  it('coalesces multi-step turn mutations into a single atomic AiUndoRingBuffer entry', () => {
    const undo = new AiUndoRingBuffer(20)
    undo.setActiveCoalesce('copilot-turn-1', 60_000)
    undo.push('Update token', new Map([['/tmp/tokens.css', ':root { --bg: #fff; }']]))
    undo.push('Patch body', new Map([['/tmp/landing.html', '<body>v1</body>']]))
    undo.push('Self-correct inner div', new Map([['/tmp/landing.html', '<body>v2</body>']]))
    undo.setActiveCoalesce(null)

    expect(undo.size()).toBe(1)
    const entry = undo.pop()
    expect(entry?.intent).toBe('Self-correct inner div')
    expect(entry?.files.get('/tmp/tokens.css')).toBe(':root { --bg: #fff; }')
    // Must preserve original pre-turn HTML (v1), not intermediate v2!
    expect(entry?.files.get('/tmp/landing.html')).toBe('<body>v1</body>')
  })

  it('registers and executes delete_artifact via MCP tools cleanly', async () => {
    const toolNames = listMcpTools().map((t) => t.name)
    expect(toolNames).toContain('delete_artifact')

    const tempWorkspace = mkdtempSync(path.join(tmpdir(), 'rosco-delete-art-'))
    try {
      const artifactsDir = path.join(tempWorkspace, 'design-system', 'artifacts')
      mkdirSync(artifactsDir, { recursive: true })
      const targetPath = path.join(artifactsDir, 'koto-proposal.html')
      writeFileSync(targetPath, '<!doctype html><html><body><div>Koto</div></body></html>', 'utf8')
      writeFileSync(path.join(tempWorkspace, 'design-system', 'tokens.css'), ':root {}\n', 'utf8')

      const bridge = new LocalMcpBridge(tempWorkspace)
      const res = await callMcpTool(
        'delete_artifact',
        { artifactId: 'koto-proposal', intent: 'Delete koto-proposal artboard' },
        bridge,
      )
      expect(res.isError).not.toBe(true)
      expect(existsSync(targetPath)).toBe(false)
      const textBlock = res.content[0]
      expect(textBlock && 'text' in textBlock ? textBlock.text : '').toContain('"deletedId": "koto-proposal"')
      await bridge.close()
    } finally {
      rmSync(tempWorkspace, { recursive: true, force: true })
    }
  })
})

function makeStreamResponse(chunks: string[], contentType: string): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': contentType },
  })
}

describe('SSE streaming parser, partial JSON extraction, and partial HTML healing', () => {
  it('heals trailing half-written tags, unclosed <style>, and strips unclosed <script>', () => {
    expect(healPartialHtml('<main><h1>Hello</h1><section class="hero')).toBe('<main><h1>Hello</h1>')
    expect(healPartialHtml('<style>body { color: #fff;')).toBe('<style>body { color: #fff;</style>')
    expect(healPartialHtml('<div>OK</div><script>window.x = 1')).toBe('<div>OK</div>')
  })

  it('extracts in-flight JSON string fields with escape sequences before closing quote', () => {
    const partial = '{"artifactId":"landing","html":"<main>\\n  <h1 class=\\"hero\\">\\u003cRosco\\u003e</h1><section'
    expect(extractPartialJsonStringField(partial, 'artifactId')).toBe('landing')
    expect(extractPartialJsonStringField(partial, 'html')).toBe('<main>\n  <h1 class="hero"><Rosco></h1><section')
    expect(extractPartialJsonStringField(partial, 'missing')).toBeNull()
  })

  it('parses OpenAI SSE streams with text deltas and live healed write_html previews', async () => {
    const deltas: string[] = []
    const previews: StreamHtmlPreviewEvent[] = []
    const argChunk1 = '{"artifactId":"landing","html":"<main><h1>Streaming Hero Title</h1><section class=\\"cards'
    const argChunk2 = '\\"><p>Card copy</p></section></main>","intent":"Rebuild landing"}'

    const sseChunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Designing ' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'now.' } }] })}\n\n`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_stream_1',
                  type: 'function',
                  function: { name: 'write_html', arguments: argChunk1 },
                },
              ],
            },
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: argChunk2 } }],
            },
          },
        ],
      })}\n\n`,
      'data: [DONE]\n\n',
    ]

    const result = await consumeProviderStream('openai', makeStreamResponse(sseChunks, 'text/event-stream'), {
      previewThrottleMs: 0,
      onTextDelta: (d) => deltas.push(d),
      onHtmlPreview: (p) => previews.push(p),
    })

    expect(deltas).toEqual(['Designing ', 'now.'])
    expect(result.reply).toBe('Designing now.')
    expect(previews.length).toBeGreaterThanOrEqual(2)
    expect(previews[0]?.artifactId).toBe('landing')
    expect(previews[0]?.html).toBe('<main><h1>Streaming Hero Title</h1>')
    expect(result.toolCalls).toEqual([
      {
        id: 'call_stream_1',
        tool: 'write_html',
        args: {
          artifactId: 'landing',
          html: '<main><h1>Streaming Hero Title</h1><section class="cards"><p>Card copy</p></section></main>',
          intent: 'Rebuild landing',
        },
      },
    ])
  })

  it('parses Anthropic SSE input_json_delta and Ollama NDJSON streams plus plain JSON fallback', async () => {
    const anthropicPreviews: StreamHtmlPreviewEvent[] = []
    const anthropicDeltas: string[] = []
    const anthropicChunks = [
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Building shell.' },
      })}\n\n`,
      `event: content_block_start\ndata: ${JSON.stringify({
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'write_html' },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: 1,
        delta: {
          type: 'input_json_delta',
          partial_json: '{"artifactId":"hero","html":"<main><h1>Anthropic Streamed Heading</h1><div',
        },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '>Done</div></main>"}' },
      })}\n\n`,
    ]

    const anthropicResult = await consumeProviderStream(
      'anthropic',
      makeStreamResponse(anthropicChunks, 'text/event-stream'),
      {
        previewThrottleMs: 0,
        onTextDelta: (d) => anthropicDeltas.push(d),
        onHtmlPreview: (p) => anthropicPreviews.push(p),
      },
    )
    expect(anthropicDeltas).toEqual(['Building shell.'])
    expect(anthropicPreviews[0]?.artifactId).toBe('hero')
    expect(anthropicPreviews[0]?.html).toBe('<main><h1>Anthropic Streamed Heading</h1>')
    expect(anthropicResult.toolCalls[0]?.id).toBe('toolu_1')
    expect(anthropicResult.toolCalls[0]?.args.html).toBe(
      '<main><h1>Anthropic Streamed Heading</h1><div>Done</div></main>',
    )

    const ollamaDeltas: string[] = []
    const ollamaChunks = [
      `${JSON.stringify({ message: { role: 'assistant', content: 'Checking ' }, done: false })}\n`,
      `${JSON.stringify({
        message: {
          role: 'assistant',
          content: 'tokens.',
          tool_calls: [{ function: { name: 'query_tokens', arguments: {} } }],
        },
        done: true,
      })}\n`,
    ]
    const ollamaResult = await consumeProviderStream(
      'ollama',
      makeStreamResponse(ollamaChunks, 'application/x-ndjson'),
      { onTextDelta: (d) => ollamaDeltas.push(d) },
    )
    expect(ollamaDeltas).toEqual(['Checking ', 'tokens.'])
    expect(ollamaResult.reply).toBe('Checking tokens.')
    expect(ollamaResult.toolCalls).toEqual([{ id: 'ollama-tc-1', tool: 'query_tokens', args: {} }])

    // Non-streaming JSON fallback still works cleanly
    const jsonDeltas: string[] = []
    const jsonRes = new Response(JSON.stringify({ choices: [{ message: { content: 'All set.' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    const fallbackResult = await consumeProviderStream('openai', jsonRes, {
      onTextDelta: (d) => jsonDeltas.push(d),
    })
    expect(jsonDeltas).toEqual(['All set.'])
    expect(fallbackResult.reply).toBe('All set.')
    expect(fallbackResult.toolCalls).toEqual([])
  })

  it('replies immediately to incoming ACP permission and client-capability requests', () => {
    expect(
      buildAcpClientRequestReply({
        id: 7,
        method: 'session/request_permission',
        params: {
          options: [
            { optionId: 'allow', kind: 'allow_once' },
            { optionId: 'deny', kind: 'reject_once' },
          ],
        },
      }),
    ).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { outcome: { outcome: 'selected', optionId: 'deny' } },
    })

    expect(
      buildAcpClientRequestReply({
        id: 8,
        method: 'session/request_permission',
        params: { options: [] },
      }),
    ).toEqual({
      jsonrpc: '2.0',
      id: 8,
      result: { outcome: { outcome: 'cancelled' } },
    })

    const fsReply = buildAcpClientRequestReply({
      id: 9,
      method: 'fs/read_text_file',
      params: { path: '/etc/hosts' },
    })
    expect(fsReply.jsonrpc).toBe('2.0')
    expect(fsReply.id).toBe(9)
    expect((fsReply.error as { code: number }).code).toBe(-32601)
  })
})

describe('grid auto-placement and arrange_artifacts MCP tool', () => {
  it('wraps auto-placement onto a new row after 4 artboards instead of an infinite strip', () => {
    const row1 = [
      { x: 0, y: 0, width: 960, height: 640 },
      { x: 1040, y: 0, width: 960, height: 640 },
      { x: 2080, y: 0, width: 960, height: 640 },
    ]
    // 4th artboard still fits on row 1
    expect(computeAutoPlacement(row1)).toEqual({ x: 3120, y: 0 })

    // 5th artboard wraps onto row 2 at x=0, y=640+80=720
    const fullRow1 = [...row1, { x: 3120, y: 0, width: 960, height: 640 }]
    expect(computeAutoPlacement(fullRow1)).toEqual({ x: 0, y: 720 })
  })

  it('computes grid, row, column, and custom positions via computeArrangedPositions', () => {
    const frames = [
      { id: 'a', x: 5000, y: 0, width: 960, height: 640 },
      { id: 'b', x: 6000, y: 0, width: 960, height: 640 },
      { id: 'c', x: 7000, y: 0, width: 960, height: 640 },
      { id: 'd', x: 8000, y: 0, width: 960, height: 640 },
    ]
    const grid2 = computeArrangedPositions(frames, { mode: 'grid', columns: 2, gap: 80 })
    expect(grid2).toEqual([
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 1040, y: 0 },
      { id: 'c', x: 0, y: 720 },
      { id: 'd', x: 1040, y: 720 },
    ])

    const custom = computeArrangedPositions(frames, {
      mode: 'positions',
      positions: [{ artifactId: 'd', x: 120, y: 340 }],
    })
    expect(custom).toEqual([{ id: 'd', x: 120, y: 340 }])
  })

  it('registers and executes arrange_artifacts via MCP tools and writes .canvas/layout.json', async () => {
    const toolNames = listMcpTools().map((t) => t.name)
    expect(toolNames).toContain('arrange_artifacts')

    const tempWorkspace = mkdtempSync(path.join(tmpdir(), 'rosco-arrange-art-'))
    try {
      const artifactsDir = path.join(tempWorkspace, 'design-system', 'artifacts')
      mkdirSync(artifactsDir, { recursive: true })
      writeFileSync(path.join(artifactsDir, 'board-a.html'), '<!doctype html><html><body>A</body></html>', 'utf8')
      writeFileSync(path.join(artifactsDir, 'board-b.html'), '<!doctype html><html><body>B</body></html>', 'utf8')
      writeFileSync(path.join(artifactsDir, 'board-c.html'), '<!doctype html><html><body>C</body></html>', 'utf8')
      writeFileSync(path.join(tempWorkspace, 'design-system', 'tokens.css'), ':root {}\n', 'utf8')

      const bridge = new LocalMcpBridge(tempWorkspace)
      const res = await callMcpTool(
        'arrange_artifacts',
        { mode: 'grid', columns: 2, gap: 60, intent: 'Arrange 3 boards in 2-col grid' },
        bridge,
      )
      expect(res.isError).not.toBe(true)
      const textBlock = res.content[0]
      const text = textBlock && 'text' in textBlock ? textBlock.text : ''
      expect(text).toContain('"movedCount": 3')
      expect(text).toContain('"layoutMode": "grid"')
      expect(existsSync(path.join(tempWorkspace, '.canvas', 'layout.json'))).toBe(true)
      await bridge.close()
    } finally {
      rmSync(tempWorkspace, { recursive: true, force: true })
    }
  })
})

describe('extracted cssSelector and promptComposer helpers', () => {
  it('matches combinator and attribute selectors in isFlexOrGridContainer and parseStylesheetRules', () => {
    const html = `<!doctype html>
<html>
<head>
  <style>
    .shell > .grid-row { display: grid; }
    [data-layout="flex"] { display: inline-flex !important; }
    .plain { display: block; }
  </style>
</head>
<body>
  <section class="shell">
    <div class="grid-row" data-rosco-id="row-1"></div>
    <div data-layout="flex" data-rosco-id="flex-1"></div>
    <div class="plain" data-rosco-id="plain-1"></div>
  </section>
</body>
</html>`
    const doc = parse5.parse(html)
    const rules = parseStylesheetRules(
      '.shell > .grid-row { display: grid; } [data-layout="flex"] { display: inline-flex !important; }',
    )
    expect(rules.length).toBe(2)
    expect(rules[0]?.parsedSelectors.length).toBe(1)

    const gridRow = findElementByCssSelector(doc, '.shell > .grid-row')
    const flexEl = findElementByCssSelector(doc, '[data-layout="flex"]')
    const plainEl = findElementByCssSelector(doc, '.plain')
    expect(gridRow).not.toBeNull()
    expect(flexEl).not.toBeNull()
    expect(plainEl).not.toBeNull()

    expect(isFlexOrGridContainer(doc, gridRow!)).toBe(true)
    expect(isFlexOrGridContainer(doc, flexEl!)).toBe(true)
    expect(isFlexOrGridContainer(doc, plainEl!)).toBe(false)
  })

  it('routes @canvas, @app, and legacy @copilot mentions and parses direct commands', () => {
    expect(resolvePromptRoute('@app frosted glass chrome', 'canvas')).toEqual({
      target: 'app',
      prompt: 'frosted glass chrome',
    })
    expect(resolvePromptRoute('@copilot reset theme', 'canvas')).toEqual({
      target: 'app',
      prompt: 'reset theme',
    })
    expect(resolvePromptRoute('@canvas make headline larger', 'app')).toEqual({
      target: 'canvas',
      prompt: 'make headline larger',
    })
    expect(resolvePromptRoute('adjust padding', 'app')).toEqual({
      target: 'app',
      prompt: 'adjust padding',
    })

    expect(parseDirectTokenCommand('set --brand-accent: #ff5500;')).toEqual({
      name: '--brand-accent',
      value: '#ff5500',
    })
    expect(parseDirectBatchPatch('[{"id":"hero","text":"Updated"}]')).toEqual({
      operations: [{ id: 'hero', text: 'Updated' }],
    })
    expect(formatConciseReply('Done.\n```css\n:root { --x: 1; }\n```\nLooks great.')).toBe('Done. Looks great.')
  })
})
