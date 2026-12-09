import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { initializeStarterWorkspace } from '../packages/design-engine/src/index.ts'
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

  constructor(cwd: string, stdioEntry: string) {
    this.child = spawn('bun', ['run', stdioEntry], {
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
  const repoRoot = process.cwd()
  const stdioEntry = path.resolve(repoRoot, 'packages', 'local-mcp', 'src', 'stdio.ts')
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'sc-mcp-verify-'))
  initializeStarterWorkspace(workspaceRoot)

  // Spawn and immediately reap a short-lived process to obtain a guaranteed dead PID for stale .rosco-runtime.json.
  const deadProc = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
  const deadPid = deadProc.pid && deadProc.pid > 0 ? deadProc.pid : 999999
  writeFileSync(
    path.join(workspaceRoot, '.rosco-runtime.json'),
    JSON.stringify(
      {
        workspaceRoot,
        port: 4499,
        wsUrl: 'ws://127.0.0.1:4499/ws',
        previewBaseUrl: 'http://127.0.0.1:4499/_preview',
        pid: deadPid,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  )

  const artifactsDir = path.join(workspaceRoot, 'design-system', 'artifacts')

  const client = new StdioMcpClient(workspaceRoot, stdioEntry)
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
    const initResult = initRes.result as { instructions?: string }
    assert.ok(
      typeof initResult.instructions === 'string' && initResult.instructions.includes('Pure HTML5'),
      'Expected initialize.result.instructions to contain DESIGN.md content',
    )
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

    // 4. query_tokens (proves stale .rosco-runtime.json does not trigger 400ms HTTP timeout)
    const queryCall = await callTool('query_tokens', { type: 'color' })
    assert.notEqual(queryCall.envelope.isError, true, 'query_tokens returned error')
    const queryData = parseToolJson<{
      mode: string
      count: number
      tokens: Array<{ name: string; value: string; type: string }>
    }>(queryCall.envelope)
    assert.equal(queryData.mode, 'headless', 'Expected stale .rosco-runtime.json to fall back to headless mode')
    assert.ok(queryData.count > 0 && queryData.tokens.length > 0, 'Expected color tokens from tokens.css')
    const firstColorToken = queryData.tokens[0]!.name
    const secondColorToken = (queryData.tokens[1] ?? queryData.tokens[0])!.name

    // Wait past DISCOVERY_TTL_MS (500ms) so discoverRuntime() runs fresh against stale .rosco-runtime.json.
    await new Promise((resolve) => setTimeout(resolve, 550))
    const steadyDurations: number[] = []
    for (let i = 0; i < 5; i += 1) {
      const steadyCall = await callTool('query_tokens', { type: 'color' }, `query_tokens (steady #${i + 1})`)
      assert.notEqual(steadyCall.envelope.isError, true, 'steady query_tokens returned error')
      steadyDurations.push(steadyCall.durationMs)
    }
    const maxSteadyMs = Math.max(...steadyDurations)
    assert.ok(
      maxSteadyMs < 5,
      `Expected steady-state query_tokens with stale .rosco-runtime.json < 5ms, got max=${maxSteadyMs.toFixed(2)}ms`,
    )

    const allTokensCall = await callTool('query_tokens', {}, 'query_tokens (all)')
    assert.notEqual(allTokensCall.envelope.isError, true, 'query_tokens({}) returned error')
    const allTokensData = parseToolJson<{ tokens: Array<{ name: string; type: string }> }>(allTokensCall.envelope)
    const spaceToken = allTokensData.tokens.find((t) => t.name.includes('space'))?.name
    const fontToken = allTokensData.tokens.find((t) => t.type === 'font' || t.name.includes('font'))?.name
    const radiusToken = allTokensData.tokens.find((t) => t.type === 'radius' || t.name.includes('radius'))?.name

    // 5. list_artifacts
    const listArtifactsCall = await callTool('list_artifacts', {})
    assert.notEqual(listArtifactsCall.envelope.isError, true, 'list_artifacts returned error')
    const listArtifactsData = parseToolJson<{ artifacts: Array<{ id: string }> }>(listArtifactsCall.envelope)
    assert.ok(listArtifactsData.artifacts.length > 0, 'Expected at least one artifact in list_artifacts')
    for (const art of listArtifactsData.artifacts as Array<{
      x?: unknown
      y?: unknown
      width?: unknown
      height?: unknown
    }>) {
      assert.equal(typeof art.x, 'number', 'Expected numeric spatial x on list_artifacts item')
      assert.equal(typeof art.y, 'number', 'Expected numeric spatial y on list_artifacts item')
      assert.equal(typeof art.width, 'number', 'Expected numeric width on list_artifacts item')
      assert.equal(typeof art.height, 'number', 'Expected numeric height on list_artifacts item')
    }
    const firstArtifactId = listArtifactsData.artifacts[0]!.id

    // 6. read_artifact
    const readFirstCall = await callTool('read_artifact', { id: firstArtifactId })
    assert.notEqual(readFirstCall.envelope.isError, true, `read_artifact(${firstArtifactId}) returned error`)
    const firstArtifactData = parseToolJson<{
      artifact: { id: string }
      html: string
      tokenSummary: { total: number; themes: string[]; referencedTokens: string[] }
    }>(readFirstCall.envelope)
    assert.equal(firstArtifactData.artifact.id, firstArtifactId)
    assert.ok(firstArtifactData.html.length > 0, `Expected non-empty HTML on ${firstArtifactId}`)
    assert.ok(firstArtifactData.tokenSummary.total > 0, 'Expected non-zero tokenSummary.total')
    assert.ok(
      Array.isArray(firstArtifactData.tokenSummary.referencedTokens),
      `Expected referencedTokens array on ${firstArtifactId}`,
    )

    // 7. check_tokens (< 15ms)
    const checkFirstCall = await callTool('check_tokens', { artifactId: firstArtifactId })
    assert.notEqual(checkFirstCall.envelope.isError, true, 'check_tokens returned error')
    const checkData = parseToolJson<{ ok: boolean; durationMs: number; issues: unknown[] }>(checkFirstCall.envelope)
    assert.equal(typeof checkData.ok, 'boolean')
    assert.ok(checkFirstCall.durationMs < 15, `check_tokens took ${checkFirstCall.durationMs.toFixed(2)}ms (>= 15ms)`)

    // 8. write_html guard rejections + valid scratchpad write
    const badMissingIntent = await callTool(
      'write_html',
      {
        artifactId: 'mcp-verify.scratchpad',
        html: '<!doctype html><html><body><p>Missing intent</p></body></html>',
      },
      'write_html (guard: missing intent)',
    )
    assert.equal(badMissingIntent.envelope.isError, true, 'Expected missing intent rejection')

    const badNumeric = await callTool(
      'write_html',
      {
        artifactId: 'mcp-verify.scratchpad',
        html: '<!doctype html><html><body><span data-field="plans.0.price">$10</span></body></html>',
        intent: 'Verify numeric index guard',
      },
      'write_html (guard: numeric data-field)',
    )
    assert.equal(badNumeric.envelope.isError, true, 'Expected numeric data-field rejection')

    const badShadow = await callTool(
      'write_html',
      {
        artifactId: 'mcp-verify.scratchpad',
        html: '<!doctype html><html><body><div><template shadowrootmode="open"></template></div></body></html>',
        intent: 'Verify shadowrootmode guard',
      },
      'write_html (guard: shadowrootmode)',
    )
    assert.equal(badShadow.envelope.isError, true, 'Expected shadowrootmode rejection')

    const badNonLeaf = await callTool(
      'write_html',
      {
        artifactId: 'mcp-verify.scratchpad',
        html: '<!doctype html><html><body><div data-field="hero.title"><span>Nested</span></div></body></html>',
        intent: 'Verify non-leaf data-field guard',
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
        ${spaceToken ? `padding: var(${spaceToken});` : ''}
        background-color: var(${firstColorToken});
        color: var(${secondColorToken});
        ${fontToken ? `font-family: var(${fontToken});` : ''}
      }
      .card {
        display: flex;
        flex-direction: column;
        ${spaceToken ? `gap: var(${spaceToken});\n        padding: var(${spaceToken});` : ''}
        background-color: var(${firstColorToken});
        border: 1px solid var(${secondColorToken});
        ${radiusToken ? `border-radius: var(${radiusToken});` : ''}
      }
    </style>
  </head>
  <body>
    <main class="card" data-rosco-id="mvmain">
      <h1 data-rosco-id="mvtitle" data-field="plans.pro.title">Starter</h1>
      <p data-rosco-id="mvprice" data-field="plans.pro.price">$0/mo</p>
      <div data-rosco-id="mvwrap"><span>Wrapper child</span></div>
    </main>
  </body>
</html>
`
    const goodWrite = await callTool(
      'write_html',
      { artifactId: 'mcp-verify.scratchpad', html: scratchpadHtml, intent: 'Create mcp verify scratchpad' },
      'write_html (valid scratchpad)',
    )
    assert.notEqual(goodWrite.envelope.isError, true, 'Valid scratchpad write_html failed')
    const goodWriteData = parseToolJson<{
      ok: boolean
      diagnostics?: { tokenDelta?: { summary: string } }
    }>(goodWrite.envelope)
    assert.ok(
      typeof goodWriteData.diagnostics?.tokenDelta?.summary === 'string',
      'Expected write_html diagnostics.tokenDelta.summary',
    )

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
      intent: 'Promote mcp verify scratchpad',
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
    // Verify .data.yaml flushed before projection HTML sync (no stale inline fallback content).
    const promotedWebHtml = readFileSync(path.join(artifactsDir, 'mcp-verify.web.html'), 'utf8')
    const promotedSlidesHtml = readFileSync(path.join(artifactsDir, 'mcp-verify.slides.html'), 'utf8')
    assert.ok(promotedWebHtml.includes('Pro Plan') && promotedWebHtml.includes('$49/mo'), 'Expected synced data in web')
    assert.ok(
      promotedSlidesHtml.includes('Pro Plan') && promotedSlidesHtml.includes('$49/mo'),
      'Expected synced data in slides',
    )

    const promoteMissingIntent = await callTool(
      'promote_to_artifact',
      { name: 'missing-intent-probe', projections: ['web'] },
      'promote_to_artifact (guard: missing intent)',
    )
    assert.equal(promoteMissingIntent.envelope.isError, true, 'Expected promote_to_artifact missing intent rejection')

    // 10. patch_node (update_styles, set_position_mode, leaf update_text syncing siblings, non-leaf REFUSED)
    const patchMissingIntent = await callTool(
      'patch_node',
      {
        artifactId: 'mcp-verify.web',
        nodeId: 'mvmain',
        action: 'update_styles',
        payload: { 'background-color': `var(${secondColorToken})` },
      },
      'patch_node (guard: missing intent)',
    )
    assert.equal(patchMissingIntent.envelope.isError, true, 'Expected patch_node missing intent rejection')
    const patchStyleCall = await callTool(
      'patch_node',
      {
        artifactId: 'mcp-verify.web',
        nodeId: 'mvmain',
        action: 'update_styles',
        payload: { 'background-color': `var(${secondColorToken})` },
        intent: 'Update card background token',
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
        intent: 'Pin mvwrap node',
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
        intent: 'Return mvwrap to flow layout',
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
        intent: 'Update pro plan price text',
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
        intent: 'Verify non-leaf update refusal',
      },
      'patch_node (non-leaf REFUSED)',
    )
    const patchNonLeafRes = parseToolJson<{ ok: boolean; disposition: string }>(patchNonLeafCall.envelope)
    assert.equal(patchNonLeafRes.ok, false)
    assert.equal(patchNonLeafRes.disposition, 'REFUSED')

    // 10b. batch_patch (missing intent rejected, index 1 rollback with isError=true, valid multi-op commit)
    const batchMissingIntent = await callTool(
      'batch_patch',
      {
        artifactId: 'mcp-verify.web',
        operations: [{ id: 'mvtitle', text: 'Missing intent' }],
      },
      'batch_patch (guard: missing intent)',
    )
    assert.equal(batchMissingIntent.envelope.isError, true, 'Expected batch_patch missing intent rejection')

    const beforeBatchWebHtml = readFileSync(path.join(artifactsDir, 'mcp-verify.web.html'), 'utf8')
    const batchRollbackCall = await callTool(
      'batch_patch',
      {
        artifactId: 'mcp-verify.web',
        operations: [
          { id: 'mvmain', styles: { 'background-color': '#ff0000' } },
          { id: 'nonexistent-node-id', text: 'Should fail at index 1' },
        ],
        intent: 'Probe atomic rollback',
      },
      'batch_patch (rollback at index 1)',
    )
    assert.equal(batchRollbackCall.envelope.isError, true, 'Expected failed batch_patch to return isError=true')
    const batchRollbackRes = parseToolJson<{
      ok: boolean
      appliedCount: number
      failedIndex?: number
      failedNodeId?: string
    }>(batchRollbackCall.envelope)
    assert.equal(batchRollbackRes.ok, false)
    assert.equal(batchRollbackRes.appliedCount, 0)
    assert.equal(batchRollbackRes.failedIndex, 1)
    assert.equal(batchRollbackRes.failedNodeId, 'nonexistent-node-id')
    assert.equal(
      readFileSync(path.join(artifactsDir, 'mcp-verify.web.html'), 'utf8'),
      beforeBatchWebHtml,
      'Expected disk untouched after batch_patch rollback',
    )

    const batchCommitCall = await callTool(
      'batch_patch',
      {
        artifactId: 'mcp-verify.web',
        operations: [
          { id: 'mvmain', styles: { padding: '16px' } },
          { id: 'mvtitle', text: 'Batch Pro Plan' },
        ],
        intent: 'Batch update card padding and title',
      },
      'batch_patch (atomic commit)',
    )
    assert.notEqual(batchCommitCall.envelope.isError, true, 'Valid batch_patch failed')
    const batchCommitRes = parseToolJson<{
      ok: boolean
      appliedCount: number
      diagnostics?: {
        tokenHints?: Array<{ rawValue: string; suggestedToken: string }>
        tokenDelta?: { summary: string }
      }
    }>(batchCommitCall.envelope)
    assert.equal(batchCommitRes.ok, true)
    assert.equal(batchCommitRes.appliedCount, 2)
    assert.ok(
      (batchCommitRes.diagnostics?.tokenHints?.length ?? 0) > 0,
      'Expected tokenHints diagnostic when raw 16px value is written',
    )
    assert.ok(
      typeof batchCommitRes.diagnostics?.tokenDelta?.summary === 'string',
      'Expected tokenDelta summary in batch_patch response',
    )
    assert.ok(
      readFileSync(path.join(artifactsDir, 'mcp-verify.web.html'), 'utf8').includes('Batch Pro Plan'),
      'Expected batch_patch text update flushed to disk',
    )

    // 11. update_token (missing intent guard + temporary token)
    const tokenMissingIntent = await callTool(
      'update_token',
      {
        name: '--color-mcp-verify-missing-intent',
        value: '#10b981',
        type: 'color',
      },
      'update_token (guard: missing intent)',
    )
    assert.equal(tokenMissingIntent.envelope.isError, true, 'Expected update_token missing intent rejection')

    const updateTokenCall = await callTool('update_token', {
      name: '--color-mcp-verify-temp',
      value: '#10b981',
      type: 'color',
      intent: 'Add temporary verify color token',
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

    // 13b. get_computed_bounds (headless fallback)
    const boundsCall = await callTool('get_computed_bounds', {
      artifactId: 'mcp-verify.web',
      width: 1280,
      height: 800,
    })
    assert.notEqual(boundsCall.envelope.isError, true, 'get_computed_bounds failed')
    const boundsData = parseToolJson<{
      artifactId: string
      source: string
      horizontalOverflow: boolean
      nodes: Array<{ nodeId: string; rect: { width: number; height: number } }>
    }>(boundsCall.envelope)
    assert.equal(boundsData.artifactId, 'mcp-verify.web')
    assert.equal(boundsData.source, 'headless-fallback')
    assert.equal(typeof boundsData.horizontalOverflow, 'boolean')
    assert.ok(boundsData.nodes.some((n) => n.nodeId === 'mvmain' && n.rect.width > 0))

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

    // Phase 6: atomic clone_artboard + 5 plugin MCP tools
    const cloneCall = await callTool('batch_patch', {
      intent: 'Clone pricing web to mobile frame via MCP',
      operations: [
        {
          op: 'clone_artboard',
          source: 'mcp-verify.web',
          target: 'mcp-verify-clone.web',
          position: { x: -240, y: 120 },
        },
        {
          id: 'mvtitle',
          text: 'Cloned Pricing Heading',
        },
      ],
    })
    assert.equal(cloneCall.envelope.isError, undefined, 'Expected clone_artboard to succeed')
    const cloneRes = parseToolJson<{
      ok: boolean
      clonedArtifacts?: Array<{ source: string; target: string; x: number; y: number }>
    }>(cloneCall.envelope)
    assert.equal(cloneRes.ok, true)
    assert.equal(cloneRes.clonedArtifacts?.[0]?.target, 'mcp-verify-clone.web')
    assert.equal(cloneRes.clonedArtifacts?.[0]?.x, -240)
    assert.equal(cloneRes.clonedArtifacts?.[0]?.y, 120)
    assert.ok(
      existsSync(path.join(workspaceRoot, 'design-system', 'artifacts', 'mcp-verify-clone.web.html')),
      'Expected cloned artifact html written to disk',
    )
    const layoutAfterClone = JSON.parse(
      readFileSync(path.join(workspaceRoot, '.canvas', 'layout.json'), 'utf8'),
    ) as Record<string, { x: number; y: number }>
    assert.deepEqual(layoutAfterClone['artifacts/mcp-verify-clone.web.html'], { x: -240, y: 120 })

    const contractCall = await callTool('get_plugin_contract', {})
    const contractData = parseToolJson<{ contract: string; version: string }>(contractCall.envelope)
    assert.ok(contractData.contract.includes('export interface SemanticCanvasPlugin'), 'Expected plugin contract TS')

    const pluginsListCall = await callTool('list_plugins', {})
    const pluginsListData = parseToolJson<{
      config: { enabled: string[]; disabled: string[] }
      plugins: Array<{ id: string; enabled: boolean; ok: boolean }>
    }>(pluginsListCall.envelope)
    assert.ok(pluginsListData.plugins.length >= 4, 'Expected starter plugins listed')

    const readPluginCall = await callTool('read_plugin', { id: 'responsive-viewport' })
    const readPluginData = parseToolJson<{ id: string; source: string; ok: boolean }>(readPluginCall.envelope)
    assert.equal(readPluginData.id, 'responsive-viewport')
    assert.ok(readPluginData.source.includes('responsive-viewport'))

    const badWritePluginCall = await callTool('write_plugin', {
      id: 'mcp-broken-test',
      code: 'export default { id: "mcp-broken-test", broken(: ::: }',
    })
    assert.equal(badWritePluginCall.envelope.isError, true, 'Expected broken TS write_plugin rejected in RAM')
    assert.equal(
      existsSync(path.join(workspaceRoot, '.canvas', 'plugins', 'mcp-broken-test.ts')),
      false,
      'Expected invalid plugin NOT written to disk',
    )

    const goodPluginCode = [
      'const plugin = {',
      "  id: 'mcp-custom-plugin',",
      "  name: 'MCP Custom Plugin',",
      "  version: '1.0.0',",
      "  contractVersion: '1.0' as const,",
      "  category: 'studio' as const,",
      "  panel() { return { title: 'Custom', html: '<p>Hello MCP</p>' } },",
      '}',
      'export default plugin',
    ].join('\n')
    const goodWritePluginCall = await callTool('write_plugin', {
      id: 'mcp-custom-plugin',
      code: goodPluginCode,
      enable: true,
    })
    assert.equal(goodWritePluginCall.envelope.isError, undefined, 'Expected valid write_plugin')
    assert.ok(
      existsSync(path.join(workspaceRoot, '.canvas', 'plugins', 'mcp-custom-plugin.ts')),
      'Expected valid plugin written to disk',
    )

    const toggleOffCall = await callTool('toggle_plugin', { id: 'mcp-custom-plugin', enabled: false })
    const toggleOffData = parseToolJson<{ config: { disabled: string[] } }>(toggleOffCall.envelope)
    assert.ok(toggleOffData.config.disabled.includes('mcp-custom-plugin'), 'Expected toggle_plugin disabled persisted')

    // Phase 7: get_ui_theme + update_ui_theme (write, read back, reset)
    const initialUiThemeCall = await callTool('get_ui_theme', {}, 'get_ui_theme (initial)')
    assert.notEqual(initialUiThemeCall.envelope.isError, true, 'initial get_ui_theme failed')
    const initialUiTheme = parseToolJson<{ exists: boolean; css: string; path: string }>(initialUiThemeCall.envelope)
    assert.equal(initialUiTheme.exists, false, 'Expected .canvas/ui-theme.css absent initially')
    assert.equal(initialUiTheme.css, '')
    assert.equal(
      existsSync(path.join(workspaceRoot, '.canvas', 'ui-theme.css')),
      false,
      'get_ui_theme must not create .canvas/ui-theme.css passively',
    )

    const sampleThemeCss = ':root { --ui-accent: #7c3aed; }\n[data-slot="brand-logo"] { display: none; }\n'
    const writeUiThemeCall = await callTool('update_ui_theme', { css: sampleThemeCss }, 'update_ui_theme (write CSS)')
    assert.notEqual(writeUiThemeCall.envelope.isError, true, 'update_ui_theme write failed')
    const writtenUiTheme = parseToolJson<{ ok: boolean; exists: boolean; css: string }>(writeUiThemeCall.envelope)
    assert.equal(writtenUiTheme.ok, true)
    assert.equal(writtenUiTheme.exists, true)
    assert.equal(writtenUiTheme.css, sampleThemeCss)
    assert.equal(
      readFileSync(path.join(workspaceRoot, '.canvas', 'ui-theme.css'), 'utf8'),
      sampleThemeCss,
      'Expected .canvas/ui-theme.css written to disk',
    )

    const readBackUiThemeCall = await callTool('get_ui_theme', {}, 'get_ui_theme (after write)')
    const readBackUiTheme = parseToolJson<{ exists: boolean; css: string }>(readBackUiThemeCall.envelope)
    assert.equal(readBackUiTheme.exists, true)
    assert.equal(readBackUiTheme.css, sampleThemeCss)

    const resetUiThemeCall = await callTool('update_ui_theme', { reset: true }, 'update_ui_theme (reset)')
    assert.notEqual(resetUiThemeCall.envelope.isError, true, 'update_ui_theme reset failed')
    const resetUiTheme = parseToolJson<{ ok: boolean; exists: boolean; css: string }>(resetUiThemeCall.envelope)
    assert.equal(resetUiTheme.ok, true)
    assert.equal(resetUiTheme.exists, false)
    assert.equal(resetUiTheme.css, '')
    assert.equal(
      existsSync(path.join(workspaceRoot, '.canvas', 'ui-theme.css')),
      false,
      'Expected .canvas/ui-theme.css deleted on reset',
    )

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
    if (existsSync(workspaceRoot)) {
      rmSync(workspaceRoot, { recursive: true, force: true })
    }
  }
}

main().catch((err: unknown) => {
  console.error('verify-mcp failed:', err)
  process.exit(1)
})
