import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LOCAL_MCP_TOOLS } from '../packages/local-contracts/src/index.ts'

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id?: number | string
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

interface ToolTextContent {
  type: 'text'
  text: string
}

interface ToolImageContent {
  type: 'image'
  data: string
  mimeType: string
}

type ToolContentBlock = ToolTextContent | ToolImageContent

interface ToolCallEnvelope {
  isError?: boolean
  content?: ToolContentBlock[]
}

interface ToolMetric {
  label: string
  tool: string
  durationMs: number
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index] ?? 0
}

class StdioMcpClient {
  private child: ChildProcessWithoutNullStreams
  private nextId = 1
  private buffer = ''
  private pending = new Map<
    number,
    { resolve: (res: JsonRpcResponse) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  private stderrLines: string[] = []
  public stdoutLineCount = 0
  public invalidStdoutLines: string[] = []

  constructor(cwd: string) {
    this.child = spawn('bun', ['run', 'packages/local-mcp/src/stdio.ts'], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk
      for (;;) {
        const newlineIndex = this.buffer.indexOf('\n')
        if (newlineIndex === -1) break
        const rawLine = this.buffer.slice(0, newlineIndex).replace(/\r$/, '')
        this.buffer = this.buffer.slice(newlineIndex + 1)
        if (!rawLine.trim()) continue

        this.stdoutLineCount += 1
        let parsed: unknown
        try {
          parsed = JSON.parse(rawLine) as unknown
        } catch {
          this.invalidStdoutLines.push(rawLine)
          continue
        }
        if (typeof parsed !== 'object' || parsed === null || (parsed as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
          this.invalidStdoutLines.push(rawLine)
          continue
        }
        const msg = parsed as JsonRpcResponse
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id)
          if (entry) {
            clearTimeout(entry.timer)
            this.pending.delete(msg.id)
            entry.resolve(msg)
          }
        }
      }
    })

    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) this.stderrLines.push(line)
      }
    })

    this.child.on('exit', (code) => {
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer)
        entry.reject(new Error(`MCP process exited (code ${String(code)}) before response for id=${id}`))
      }
      this.pending.clear()
    })
  }

  request(method: string, params?: unknown, timeoutMs = 15000): Promise<JsonRpcResponse> {
    const id = this.nextId
    this.nextId += 1
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Timed out waiting for ${method} (id=${id}) after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(`${payload}\n`)
    })
  }

  notify(method: string, params?: unknown): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
    this.child.stdin.write(`${payload}\n`)
  }

  async close(): Promise<void> {
    if (this.buffer.trim()) {
      this.invalidStdoutLines.push(this.buffer)
      this.buffer = ''
    }
    this.child.stdin.end()
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null || this.child.killed) {
        resolve()
        return
      }
      const killTimer = setTimeout(() => {
        this.child.kill('SIGTERM')
      }, 600)
      this.child.once('exit', () => {
        clearTimeout(killTimer)
        resolve()
      })
    })
  }

  getStderrSummary(): string {
    return this.stderrLines.join('\n')
  }
}

function parseToolJson<T>(envelope: ToolCallEnvelope): T {
  const firstText = envelope.content?.find((item): item is ToolTextContent => item.type === 'text')
  assert.ok(firstText, 'Expected text content block in tool response')
  return JSON.parse(firstText.text) as T
}

async function main(): Promise<void> {
  const workspaceRoot = process.cwd()
  const artifactsDir = path.join(workspaceRoot, 'design-system', 'artifacts')
  const tokensCssPath = path.join(workspaceRoot, 'design-system', 'tokens.css')
  const originalTokensCss = readFileSync(tokensCssPath, 'utf8')

  const client = new StdioMcpClient(workspaceRoot)
  const metrics: ToolMetric[] = []

  const callTool = async (
    tool: string,
    args: Record<string, unknown>,
    label = tool,
  ): Promise<{ envelope: ToolCallEnvelope; durationMs: number }> => {
    const start = performance.now()
    const res = await client.request('tools/call', { name: tool, arguments: args })
    const durationMs = performance.now() - start
    assert.equal(res.error, undefined, `JSON-RPC error on ${label}: ${JSON.stringify(res.error)}`)
    const envelope = res.result as ToolCallEnvelope
    metrics.push({ label, tool, durationMs })
    return { envelope, durationMs }
  }

  try {
    // 1. Initialize & notifications/initialized
    const initRes = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'verify-mcp', version: '0.1.0' },
    })
    assert.equal(initRes.error, undefined, `initialize failed: ${JSON.stringify(initRes.error)}`)
    client.notify('notifications/initialized')

    // 2. tools/list
    const listRes = await client.request('tools/list')
    assert.equal(listRes.error, undefined, `tools/list failed: ${JSON.stringify(listRes.error)}`)
    const toolsList = (listRes.result as { tools: Array<{ name: string; inputSchema: { type: string } }> }).tools
    assert.equal(toolsList.length, LOCAL_MCP_TOOLS.length, `Expected ${LOCAL_MCP_TOOLS.length} tools`)
    for (const expectedName of LOCAL_MCP_TOOLS) {
      const found = toolsList.find((t) => t.name === expectedName)
      assert.ok(found, `Missing tool "${expectedName}" in tools/list`)
      assert.equal(found.inputSchema.type, 'object', `Tool "${expectedName}" missing object inputSchema`)
    }

    // 3. get_design_rules (< 15ms)
    const rulesCall = await callTool('get_design_rules', {})
    assert.notEqual(rulesCall.envelope.isError, true, 'get_design_rules returned error')
    const rulesData = parseToolJson<{ path: string; content: string; durationMs: number }>(rulesCall.envelope)
    assert.ok(rulesData.content.includes('Pure HTML5'), 'DESIGN.md content should be returned')
    assert.ok(rulesCall.durationMs < 15, `get_design_rules took ${rulesCall.durationMs.toFixed(2)}ms (>= 15ms)`)

    // 4. query_tokens
    const queryCall = await callTool('query_tokens', { type: 'color', query: '--color-*' })
    assert.notEqual(queryCall.envelope.isError, true, 'query_tokens returned error')
    const queryData = parseToolJson<{ count: number; tokens: Array<{ name: string }> }>(queryCall.envelope)
    assert.ok(queryData.count > 0, 'Expected color tokens from tokens.css')
    assert.ok(
      queryData.tokens.some((t) => t.name === '--color-primary'),
      'Expected --color-primary token',
    )

    // 5. list_artifacts
    const listArtifactsCall = await callTool('list_artifacts', {})
    assert.notEqual(listArtifactsCall.envelope.isError, true, 'list_artifacts returned error')
    const listArtifactsData = parseToolJson<{ artifacts: Array<{ id: string }> }>(listArtifactsCall.envelope)
    assert.ok(
      listArtifactsData.artifacts.some((a) => a.id === 'welcome'),
      'Expected welcome artifact in list_artifacts',
    )

    // 6. read_artifact
    const readWelcomeCall = await callTool('read_artifact', { id: 'welcome' })
    assert.notEqual(readWelcomeCall.envelope.isError, true, 'read_artifact(welcome) returned error')
    const welcomeData = parseToolJson<{
      artifact: { id: string }
      html: string
      tokenSummary: { total: number; themes: string[]; referencedTokens: string[] }
    }>(readWelcomeCall.envelope)
    assert.equal(welcomeData.artifact.id, 'welcome')
    assert.ok(welcomeData.tokenSummary.total > 0, 'Expected non-zero tokenSummary.total')
    assert.ok(welcomeData.tokenSummary.referencedTokens.length > 0, 'Expected referencedTokens on welcome')

    // 7. check_tokens (< 15ms)
    const checkWelcomeCall = await callTool('check_tokens', { artifactId: 'welcome' })
    assert.notEqual(checkWelcomeCall.envelope.isError, true, 'check_tokens returned error')
    const checkData = parseToolJson<{ ok: boolean; durationMs: number; issues: unknown[] }>(checkWelcomeCall.envelope)
    assert.equal(typeof checkData.ok, 'boolean')
    assert.ok(
      checkWelcomeCall.durationMs < 15,
      `check_tokens took ${checkWelcomeCall.durationMs.toFixed(2)}ms (>= 15ms)`,
    )

    // 8. write_html guard rejections + valid scratchpad write
    const badNumeric = await callTool(
      'write_html',
      {
        artifactId: 'mcp-verify.scratchpad',
        html: '<!doctype html><html><body><span data-field="plans.0.price">$10</span></body></html>',
      },
      'write_html (guard: numeric data-field)',
    )
    assert.equal(badNumeric.envelope.isError, true, 'Expected numeric data-field rejection')

    const badShadow = await callTool(
      'write_html',
      {
        artifactId: 'mcp-verify.scratchpad',
        html: '<!doctype html><html><body><div><template shadowrootmode="open"></template></div></body></html>',
      },
      'write_html (guard: shadowrootmode)',
    )
    assert.equal(badShadow.envelope.isError, true, 'Expected shadowrootmode rejection')

    const badNonLeaf = await callTool(
      'write_html',
      {
        artifactId: 'mcp-verify.scratchpad',
        html: '<!doctype html><html><body><div data-field="hero.title"><span>Nested</span></div></body></html>',
      },
      'write_html (guard: non-leaf data-field)',
    )
    assert.equal(badNonLeaf.envelope.isError, true, 'Expected non-leaf data-field rejection')

    const scratchpadHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>MCP Verify Scratchpad</title>
    <link rel="stylesheet" href="../tokens.css" />
    <style>
      body {
        margin: 0;
        padding: var(--space-6);
        background-color: var(--color-bg);
        color: var(--color-text);
        font-family: var(--font-sans);
      }
      .card {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
        padding: var(--space-6);
        background-color: var(--color-surface);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
      }
    </style>
  </head>
  <body>
    <main class="card" data-doop-id="mvmain">
      <h1 data-doop-id="mvtitle" data-field="plans.pro.title">Starter</h1>
      <p data-doop-id="mvprice" data-field="plans.pro.price">$0/mo</p>
      <div data-doop-id="mvwrap"><span>Wrapper child</span></div>
    </main>
  </body>
</html>
`
    const goodWrite = await callTool(
      'write_html',
      { artifactId: 'mcp-verify.scratchpad', html: scratchpadHtml },
      'write_html (valid scratchpad)',
    )
    assert.notEqual(goodWrite.envelope.isError, true, 'Valid scratchpad write_html failed')

    // 9. promote_to_artifact (web + slides + keyed .data.yaml)
    const promoteCall = await callTool('promote_to_artifact', {
      sourceId: 'mcp-verify.scratchpad',
      name: 'mcp-verify',
      projections: ['web', 'slides'],
      data: {
        plans: {
          pro: {
            title: 'Pro Plan',
            price: '$49/mo',
          },
        },
      },
    })
    assert.notEqual(promoteCall.envelope.isError, true, 'promote_to_artifact failed')
    const promoteData = parseToolJson<{
      name: string
      dataPath?: string
      artifacts: Array<{ id: string }>
      lintReports: Array<{ artifactId: string; ok: boolean }>
    }>(promoteCall.envelope)
    assert.equal(promoteData.name, 'mcp-verify')
    assert.ok(promoteData.dataPath?.endsWith('mcp-verify.data.yaml'), 'Expected mcp-verify.data.yaml')
    assert.deepEqual(
      promoteData.artifacts.map((a) => a.id),
      ['mcp-verify.web', 'mcp-verify.slides'],
    )
    assert.ok(
      promoteData.lintReports.every((r) => r.ok),
      `Expected clean token lint on promoted artifacts: ${JSON.stringify(promoteData.lintReports)}`,
    )

    // 10. patch_node (update_styles, set_position_mode, leaf update_text syncing siblings, non-leaf REFUSED)
    const patchStyleCall = await callTool(
      'patch_node',
      {
        artifactId: 'mcp-verify.web',
        nodeId: 'mvmain',
        action: 'update_styles',
        payload: { 'background-color': 'var(--color-surface-elevated)' },
      },
      'patch_node (update_styles)',
    )
    const patchStyleRes = parseToolJson<{ ok: boolean; disposition: string }>(patchStyleCall.envelope)
    assert.equal(patchStyleRes.ok, true)
    assert.equal(patchStyleRes.disposition, 'CARRIED')

    const patchPinCall = await callTool(
      'patch_node',
      {
        artifactId: 'mcp-verify.web',
        nodeId: 'mvwrap',
        action: 'set_position_mode',
        payload: { mode: 'pinned', x: 24, y: 24 },
      },
      'patch_node (set_position_mode: pinned)',
    )
    const patchPinRes = parseToolJson<{ ok: boolean; disposition: string }>(patchPinCall.envelope)
    assert.equal(patchPinRes.ok, true)
    assert.equal(patchPinRes.disposition, 'CARRIED')

    const patchFlowCall = await callTool(
      'patch_node',
      {
        artifactId: 'mcp-verify.web',
        nodeId: 'mvwrap',
        action: 'set_position_mode',
        payload: { mode: 'flow' },
      },
      'patch_node (set_position_mode: flow)',
    )
    const patchFlowRes = parseToolJson<{ ok: boolean; disposition: string }>(patchFlowCall.envelope)
    assert.equal(patchFlowRes.ok, true)
    assert.equal(patchFlowRes.disposition, 'CARRIED')

    const patchLeafTextCall = await callTool(
      'patch_node',
      {
        artifactId: 'mcp-verify.web',
        nodeId: 'mvprice',
        action: 'update_text',
        payload: { text: '$59/mo' },
      },
      'patch_node (leaf update_text)',
    )
    const patchLeafTextRes = parseToolJson<{ ok: boolean; disposition: string; updatedFiles: string[] }>(
      patchLeafTextCall.envelope,
    )
    assert.equal(patchLeafTextRes.ok, true)
    assert.equal(patchLeafTextRes.disposition, 'CARRIED')
    assert.ok(
      patchLeafTextRes.updatedFiles.some((f) => f.endsWith('mcp-verify.slides.html')),
      'Expected sibling mcp-verify.slides.html to sync on leaf update_text',
    )

    const patchNonLeafCall = await callTool(
      'patch_node',
      {
        artifactId: 'mcp-verify.web',
        nodeId: 'mvwrap',
        action: 'update_text',
        payload: { text: 'Should refuse' },
      },
      'patch_node (non-leaf REFUSED)',
    )
    const patchNonLeafRes = parseToolJson<{ ok: boolean; disposition: string }>(patchNonLeafCall.envelope)
    assert.equal(patchNonLeafRes.ok, false)
    assert.equal(patchNonLeafRes.disposition, 'REFUSED')

    // 11. update_token (temporary token restored in finally)
    const updateTokenCall = await callTool('update_token', {
      name: '--color-mcp-verify-temp',
      value: '#10b981',
      type: 'color',
    })
    assert.notEqual(updateTokenCall.envelope.isError, true, 'update_token failed')
    const updateTokenData = parseToolJson<{ ok: boolean; name: string; value: string }>(updateTokenCall.envelope)
    assert.equal(updateTokenData.ok, true)
    assert.equal(updateTokenData.name, '--color-mcp-verify-temp')

    // 12. get_selection
    const selectionCall = await callTool('get_selection', {})
    assert.notEqual(selectionCall.envelope.isError, true, 'get_selection failed')
    const selectionData = parseToolJson<{ mode: string; frameIds: string[]; nodes: unknown[] }>(selectionCall.envelope)
    assert.ok(Array.isArray(selectionData.frameIds))
    assert.ok(Array.isArray(selectionData.nodes))

    // 13. inspect_layout
    const inspectCall = await callTool('inspect_layout', {
      artifactId: 'mcp-verify.web',
      width: 1280,
      height: 800,
    })
    assert.notEqual(inspectCall.envelope.isError, true, 'inspect_layout failed')
    const inspectData = parseToolJson<{
      artifactId: string
      viewport: { width: number; height: number }
      issues: unknown[]
      nodes: Array<{ nodeId: string; tag: string; rect: { width: number; height: number } }>
    }>(inspectCall.envelope)
    assert.equal(inspectData.artifactId, 'mcp-verify.web')
    assert.ok(inspectData.nodes.length >= 4, 'Expected real rendered nodes with rects')
    const mainNode = inspectData.nodes.find((n) => n.nodeId === 'mvmain')
    assert.ok(mainNode && mainNode.rect.width > 0 && mainNode.rect.height > 0, 'Expected non-zero rect for mvmain')

    // 14. capture_screenshot
    const screenshotCall = await callTool('capture_screenshot', {
      artifactId: 'mcp-verify.web',
      width: 1280,
      height: 800,
    })
    assert.notEqual(screenshotCall.envelope.isError, true, 'capture_screenshot failed')
    const imageBlock = screenshotCall.envelope.content?.find((item): item is ToolImageContent => item.type === 'image')
    assert.ok(imageBlock, 'Expected image content block from capture_screenshot')
    assert.equal(imageBlock.mimeType, 'image/png')
    assert.ok(imageBlock.data.startsWith('iVBORw0KGgo'), 'Expected valid PNG base64 header')
    const screenshotMeta = parseToolJson<{ artifactId: string; byteLength: number; width: number; height: number }>(
      screenshotCall.envelope,
    )
    assert.equal(screenshotMeta.artifactId, 'mcp-verify.web')
    assert.ok(screenshotMeta.byteLength > 100, 'Expected non-trivial PNG byteLength')

    await client.close()
    assert.equal(
      client.invalidStdoutLines.length,
      0,
      `Found stray non-JSON-RPC stdout lines: ${JSON.stringify(client.invalidStdoutLines)}`,
    )
    assert.ok(client.stdoutLineCount > 0, 'Expected JSON-RPC responses on stdout')

    const durations = metrics.map((m) => m.durationMs)
    const p50 = percentile(durations, 50)
    const p95 = percentile(durations, 95)

    console.log('\n=== MCP End-to-End Verification Results ===')
    console.log(`Stdout JSON-RPC lines: ${client.stdoutLineCount} (invalid: ${client.invalidStdoutLines.length})`)
    console.log(`Tools registered: ${toolsList.length}/${LOCAL_MCP_TOOLS.length}`)
    for (const m of metrics) {
      console.log(`  - ${m.label.padEnd(36)} ${m.durationMs.toFixed(2)} ms`)
    }
    console.log(
      `Summary latencies across ${metrics.length} tool calls: p50=${p50.toFixed(2)}ms, p95=${p95.toFixed(2)}ms`,
    )
    if (client.getStderrSummary()) {
      console.log(`Captured stderr lines:\n${client.getStderrSummary()}`)
    }
  } finally {
    await client.close().catch(() => {})
    if (existsSync(artifactsDir)) {
      for (const name of readdirSync(artifactsDir)) {
        if (name.startsWith('mcp-verify.')) {
          rmSync(path.join(artifactsDir, name), { force: true })
        }
      }
    }
    writeFileSync(tokensCssPath, originalTokensCss, 'utf8')
  }
}

main().catch((err: unknown) => {
  console.error('verify-mcp failed:', err)
  process.exit(1)
})
