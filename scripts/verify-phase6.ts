import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import WebSocket from 'ws'
import { PluginHost, compilePluginCodeInMemory } from '../server/pluginHost.ts'
import { ActiveTabContextGate } from '../src/lib/pluginMessageGate.ts'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(import.meta.dir, '..')

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

async function waitForHealth(baseUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`)
      if (res.ok) return
    } catch {
      /* server starting */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for ${baseUrl}/healthz`)
}

async function requestJson<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const data = (await res.json()) as T
  return { status: res.status, data }
}

function parseMcpText<T>(result: { content: Array<{ type: string; text?: string }> }): T {
  const block = result.content.find((c) => c.type === 'text' && typeof c.text === 'string')
  assert.ok(block?.text, 'Expected text block in MCP result')
  return JSON.parse(block.text) as T
}

function assertStaticGuardrails(): void {
  const contractRoot = readFileSync(path.join(REPO_ROOT, '.canvas', 'plugin-contract.d.ts'), 'utf8')
  const contractPkg = readFileSync(path.join(REPO_ROOT, 'packages', 'plugin-contract', 'plugin-contract.d.ts'), 'utf8')
  assert.equal(contractRoot, contractPkg, 'Expected root and package plugin-contract.d.ts to stay identical')
  const nonEmptyLines = contractRoot.split(/\r?\n/).filter((l) => l.trim().length > 0)
  assert.ok(nonEmptyLines.length < 150, `Expected plugin-contract.d.ts < 150 lines, got ${nonEmptyLines.length}`)

  const pluginDock = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'PluginDock.tsx'), 'utf8')
  assert.ok(pluginDock.includes('sandbox="allow-scripts"'), 'Expected strict iframe sandbox="allow-scripts"')
  assert.equal(pluginDock.includes('allow-same-origin'), false, 'Sandbox iframe must NEVER include allow-same-origin')
  assert.ok(pluginDock.includes('ActiveTabContextGate'), 'Expected PluginDock to use ActiveTabContextGate')

  const frameView = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'FrameView.tsx'), 'utf8')
  assert.ok(
    frameView.includes('dragging') &&
      frameView.includes('translate3d(${frame.x}px, ${frame.y}px, 0)') &&
      frameView.includes('translate(${frame.x}px, ${frame.y}px)'),
    'Expected FrameView.tsx to gate translate3d on dragging vs resting 2D translate',
  )
  const hiddenMatch = /export function HiddenFrameView[\s\S]*?transform:\s*`([^`]+)`/.exec(frameView)
  assert.ok(hiddenMatch?.[1]?.startsWith('translate('), 'Expected HiddenFrameView to use resting 2D translate')
  assert.equal(hiddenMatch?.[1]?.includes('translate3d'), false, 'HiddenFrameView must not use translate3d')
  const failedMatch = /export function FrameFailed[\s\S]*?transform:\s*`([^`]+)`/.exec(frameView)
  assert.ok(failedMatch?.[1]?.startsWith('translate('), 'Expected FrameFailed to use resting 2D translate')
  assert.equal(failedMatch?.[1]?.includes('translate3d'), false, 'FrameFailed must not use translate3d')

  const archRules = readFileSync(path.join(REPO_ROOT, '.agents', 'rules', 'architecture.md'), 'utf8')
  const archGuardrails = readFileSync(path.join(REPO_ROOT, '.agents', 'rules', 'architecture_guardrails.md'), 'utf8')
  assert.ok(
    archRules.includes('Native Core vs. Sandboxed Plugin Microkernel Boundary'),
    'Expected .agents/rules/architecture.md to codify Native Core vs Plugin Microkernel boundary',
  )
  assert.ok(
    archGuardrails.includes('Native Core vs. Sandboxed Plugin Microkernel Boundary'),
    'Expected .agents/rules/architecture_guardrails.md to codify Native Core vs Plugin Microkernel boundary',
  )

  const sessionHeader = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'SessionHeaderControls.tsx'), 'utf8')
  assert.equal(
    sessionHeader.includes('session/push'),
    false,
    'Expected git controls stripped from SessionHeaderControls',
  )
  assert.equal(
    sessionHeader.includes('Plugin Settings'),
    false,
    'Expected redundant Plugin Settings button removed from SessionHeaderControls',
  )
  assert.equal(
    existsSync(path.join(REPO_ROOT, 'src', 'components', 'PluginSettingsModal.tsx')),
    false,
    'Expected PluginSettingsModal.tsx deleted',
  )

  const canvasPage = readFileSync(path.join(REPO_ROOT, 'src', 'pages', 'CanvasPage.tsx'), 'utf8')
  for (const coreTag of [
    '<LayersPanel',
    '<Inspector',
    '<ElementPanel',
    '<PagePanel',
    '<ActivityPanel',
    '<SideRail',
    '<SettingsModal',
    '<PluginDock',
  ]) {
    assert.ok(canvasPage.includes(coreTag), `Expected native core component ${coreTag} mounted in CanvasPage.tsx`)
  }

  const settingsModal = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'SettingsModal.tsx'), 'utf8')
  for (const required of [
    '<GeneralSettings',
    '<AppearanceSettings',
    '<FontsSettingsPane',
    '<AgentsSettingsPane',
    '<PluginsSettingsPane',
    'value="general"',
    'value="appearance"',
    'value="fonts"',
    'value="agents"',
    'value="plugins"',
  ]) {
    assert.ok(settingsModal.includes(required), `Expected ${required} in SettingsModal.tsx`)
  }

  // Zero static Bun.* references across src/, server/, packages/ (allowing runtime globalThis probes only)
  const scanRoots = ['src', 'server', 'packages']
  const staticBunHits: string[] = []
  const walkTs = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist') continue
      const full = path.join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) {
        walkTs(full)
        continue
      }
      if (!/\.(ts|tsx)$/.test(entry)) continue
      const lines = readFileSync(full, 'utf8').split(/\r?\n/)
      lines.forEach((line, idx) => {
        const trimmed = line.trim()
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return
        const codeOnly = line.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '""')
        if (/\bBun\./.test(codeOnly) && !codeOnly.includes('globalThis')) {
          staticBunHits.push(`${path.relative(REPO_ROOT, full)}:${idx + 1}: ${trimmed}`)
        }
      })
    }
  }
  for (const root of scanRoots) walkTs(path.join(REPO_ROOT, root))
  assert.deepEqual(staticBunHits, [], `Found forbidden static Bun.* references:\n${staticBunHits.join('\n')}`)

  const stage = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'Stage.tsx'), 'utf8')
  assert.ok(stage.includes('id="stage-plugin-overlay"'), 'Expected stage-plugin-overlay SVG in Stage.tsx')
  assert.ok(stage.includes('overflow-visible'), 'Expected overflow-visible on stage-plugin-overlay')
  assert.ok(stage.includes('pointer-events-none'), 'Expected pointer-events-none on stage-plugin-overlay')

  const lensPlugin = readFileSync(path.join(REPO_ROOT, '.canvas', 'plugins', 'a11y-layout-lens.ts'), 'utf8')
  assert.ok(
    lensPlugin.includes('let overlayEnabled = false'),
    'Expected a11y-layout-lens overlayEnabled = false on load',
  )

  for (const retired of [
    'file-explorer.ts',
    'layers.ts',
    'node-inspector.ts',
    'token-inspector.ts',
    'ai-copilot.ts',
    'comments.ts',
  ]) {
    assert.equal(
      existsSync(path.join(REPO_ROOT, '.canvas', 'plugins', retired)),
      false,
      `Expected retired duplicate plugin ${retired} deleted`,
    )
  }
}

interface WsRecorder {
  events: Array<{ type: string; [key: string]: unknown }>
  waitFor: (predicate: (msg: { type: string; [key: string]: unknown }) => boolean, timeoutMs?: number) => Promise<void>
  close: () => Promise<void>
}

async function connectWs(wsUrl: string): Promise<WsRecorder> {
  const ws = new WebSocket(wsUrl)
  const events: Array<{ type: string; [key: string]: unknown }> = []
  const waiters: Array<() => void> = []

  ws.on('message', (raw) => {
    try {
      const parsed = JSON.parse(String(raw)) as { type: string; [key: string]: unknown }
      events.push(parsed)
      for (const fn of waiters.splice(0)) fn()
    } catch {
      /* ignore non-JSON */
    }
  })

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => {
      ws.send(
        JSON.stringify({
          type: 'join',
          canvasId: 'default',
          clientId: 'verify-phase6',
          name: 'Phase 6 Verifier',
          kind: 'user',
        }),
      )
      resolve()
    })
    ws.once('error', reject)
  })

  return {
    events,
    async waitFor(predicate, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (events.some(predicate)) return
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => resolve(), 50)
          waiters.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      throw new Error('Timed out waiting for WS event')
    },
    async close() {
      await new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve()
          return
        }
        ws.once('close', () => resolve())
        ws.close()
      })
    },
  }
}

async function startTestServer(params: {
  port: number
  workspaceRoot: string
  registryPath: string
  pluginsHomeDir: string
}): Promise<{ proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>; baseUrl: string; wsUrl: string }> {
  const proc = (
    globalThis as {
      Bun?: {
        spawn: (
          cmd: string[],
          opts: { cwd: string; env: Record<string, string | undefined>; stdout: 'pipe'; stderr: 'pipe' },
        ) => Bun.Subprocess<'ignore', 'pipe', 'pipe'>
      }
    }
  ).Bun!.spawn([process.execPath, 'server/index.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(params.port),
      HOST: '127.0.0.1',
      WORKSPACE_ROOT: params.workspaceRoot,
      WORKSPACE_REGISTRY_PATH: params.registryPath,
      PLUGINS_HOME_DIR: params.pluginsHomeDir,
      NODE_ENV: 'test',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const baseUrl = `http://127.0.0.1:${params.port}`
  const wsUrl = `ws://127.0.0.1:${params.port}/ws`
  await waitForHealth(baseUrl)
  return { proc, baseUrl, wsUrl }
}

async function main(): Promise<void> {
  assertStaticGuardrails()

  const tempRoot = mkdtempSync(path.join(tmpdir(), 'sc-phase6-'))
  const workspaceRoot = path.join(tempRoot, 'workspace')
  const registryPath = path.join(tempRoot, 'workspaces.json')
  const pluginsHomeDir = path.join(tempRoot, 'plugins-home')
  mkdirSync(workspaceRoot, { recursive: true })
  mkdirSync(pluginsHomeDir, { recursive: true })

  // Initialize isolated git repository in temp workspace for git-sync & gitStatus verification
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: workspaceRoot })
  await execFileAsync('git', ['config', 'user.email', 'verify@example.com'], { cwd: workspaceRoot })
  await execFileAsync('git', ['config', 'user.name', 'Verify Bot'], { cwd: workspaceRoot })

  // Start mock loopback server for /api/plugins/fetch + webhook delivery verification
  const mockPort = await getFreePort()
  const webhookDeliveries: Array<{ signature: string; event: string; body: string }> = []
  const mockHttp = http.createServer((req, res) => {
    if (req.url === '/hello') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, source: 'loopback-mock' }))
      return
    }
    if (req.url === '/webhook-sink' && req.method === 'POST') {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        webhookDeliveries.push({
          signature: String(req.headers['x-rosco-signature'] ?? ''),
          event: String(req.headers['x-rosco-event'] ?? ''),
          body: Buffer.concat(chunks).toString('utf8'),
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ received: true }))
      })
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => mockHttp.listen(mockPort, '127.0.0.1', () => resolve()))

  let serverProc: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | null = null
  let wsRecorder: WsRecorder | null = null
  let mcpClient: Client | null = null

  try {
    const port1 = await getFreePort()
    const srv1 = await startTestServer({ port: port1, workspaceRoot, registryPath, pluginsHomeDir })
    serverProc = srv1.proc

    // Scaffold starter workspace via workspace init
    const initRes = await requestJson<{ ok: boolean }>(srv1.baseUrl, '/api/workspace/init', {
      method: 'POST',
      body: JSON.stringify({}),
    })
    assert.equal(initRes.status, 200)
    assert.equal(initRes.data.ok, true)

    assert.ok(
      existsSync(path.join(workspaceRoot, '.canvas', 'plugin-contract.d.ts')),
      'Expected starter plugin contract',
    )
    assert.ok(
      existsSync(path.join(workspaceRoot, '.canvas', 'plugins.config.json')),
      'Expected starter plugins.config.json',
    )
    assert.ok(existsSync(path.join(workspaceRoot, '.canvas', 'layout.json')), 'Expected starter .canvas/layout.json')

    // 1. Verify initial layout + negative coordinate persistence + zero frame:updated reload loops
    wsRecorder = await connectWs(srv1.wsUrl)
    await wsRecorder.waitFor((e) => e.type === 'init')
    const startIdx = wsRecorder.events.length

    const patchLayoutRes = await requestJson<{
      ok: boolean
      positions: Record<string, { x: number; y: number }>
    }>(srv1.baseUrl, '/api/layout', {
      method: 'PATCH',
      body: JSON.stringify({ frameId: 'starter', x: -320, y: -140 }),
    })
    assert.equal(patchLayoutRes.status, 200)
    assert.equal(patchLayoutRes.data.ok, true)
    assert.deepEqual(patchLayoutRes.data.positions['artifacts/starter.html'], { x: -320, y: -140 })

    await wsRecorder.waitFor((e) => e.type === 'layout:updated')
    await new Promise((r) => setTimeout(r, 120))
    const postLayoutEvents = wsRecorder.events.slice(startIdx)
    const frameUpdatedDuringLayoutMove = postLayoutEvents.filter((e) => e.type === 'frame:updated')
    assert.equal(
      frameUpdatedDuringLayoutMove.length,
      0,
      'PATCH /api/layout MUST NEVER broadcast frame:updated (zero iframe reload loops)',
    )

    // 2. Verify fs.watch auto-placement (maxRight + 80) + stale key pruning
    const autoPath = path.join(workspaceRoot, 'design-system', 'artifacts', 'auto-card.web.html')
    writeFileSync(
      autoPath,
      '<!doctype html><html><body><div data-rosco-id="acroot"><h1 data-rosco-id="ach1">Auto Card</h1></div></body></html>',
      'utf8',
    )
    await wsRecorder.waitFor((e) => e.type === 'frame:created')
    const layoutAfterAuto = await requestJson<{ positions: Record<string, { x: number; y: number }> }>(
      srv1.baseUrl,
      '/api/layout',
    )
    assert.deepEqual(layoutAfterAuto.data.positions['artifacts/starter.html'], { x: -320, y: -140 })
    assert.deepEqual(
      layoutAfterAuto.data.positions['artifacts/auto-card.web.html'],
      { x: 720, y: 0 }, // maxRight = max(0, -320 + 960 = 640) -> 640 + 80 = 720
    )

    // Delete auto-card and verify stale key is pruned
    unlinkSync(autoPath)
    await wsRecorder.waitFor((e) => e.type === 'frame:deleted')
    await new Promise((r) => setTimeout(r, 160))
    const layoutOnDiskAfterDelete = JSON.parse(
      readFileSync(path.join(workspaceRoot, '.canvas', 'layout.json'), 'utf8'),
    ) as Record<string, { x: number; y: number }>
    assert.equal(layoutOnDiskAfterDelete['artifacts/auto-card.web.html'], undefined, 'Expected stale key pruned')

    // 3. Atomic clone_artboard + DOM patch + < 5ms AiUndo rollback
    const cloneRes = await requestJson<{
      ok: boolean
      clonedArtifacts?: Array<{ source: string; target: string; x: number; y: number }>
      durationMs?: number
    }>(srv1.baseUrl, '/api/frames/_/batch-patch', {
      method: 'POST',
      body: JSON.stringify({
        explicitArtifactId: false,
        intent: 'Clone starter to pricing.mobile',
        operations: [
          {
            op: 'clone_artboard',
            source: 'starter',
            target: 'pricing.mobile.web',
            position: { x: 1100, y: 120 },
          },
        ],
      }),
    })
    assert.equal(cloneRes.status, 200)
    assert.equal(cloneRes.data.ok, true)
    assert.equal(cloneRes.data.clonedArtifacts?.[0]?.target, 'pricing.mobile.web')
    const clonedPath = path.join(workspaceRoot, 'design-system', 'artifacts', 'pricing.mobile.web.html')
    assert.ok(existsSync(clonedPath), 'Expected cloned artboard file on disk')

    const undoT0 = performance.now()
    const undoRes = await requestJson<{ ok: boolean; revertedFiles: string[]; durationMs: number }>(
      srv1.baseUrl,
      '/api/undo-ai',
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    )
    const undoMs = performance.now() - undoT0
    assert.equal(undoRes.status, 200)
    assert.equal(undoRes.data.ok, true)
    assert.equal(existsSync(clonedPath), false, 'Expected undo to delete cloned artboard')
    assert.ok(undoRes.data.durationMs < 1, `Expected AiUndoRingBuffer rollback < 1ms, got ${undoRes.data.durationMs}ms`)
    assert.ok(undoMs < 150, `Expected fast undo roundtrip, got ${undoMs.toFixed(2)}ms`)
    const layoutAfterUndo = JSON.parse(
      readFileSync(path.join(workspaceRoot, '.canvas', 'layout.json'), 'utf8'),
    ) as Record<string, { x: number; y: number }>
    assert.equal(
      layoutAfterUndo['artifacts/pricing.mobile.web.html'],
      undefined,
      'Expected undo to restore .canvas/layout.json without cloned artboard entry',
    )

    // 4. Plugins config (3 enabled, 3 opt-in disabled across fixed zones) + toggle + gitStatus gating + RAM compile guard
    const pluginsInitial = await requestJson<{
      config: { enabled: string[]; disabled: string[] }
      plugins: Array<{ id: string; enabled: boolean; ok: boolean; category: string; zone: string }>
    }>(srv1.baseUrl, '/api/plugins')
    assert.equal(pluginsInitial.data.plugins.length, 6, 'Expected 6 modular starter plugins')
    assert.equal(
      pluginsInitial.data.plugins.filter((p) => p.enabled).length,
      3,
      'Expected 3 Studio Tools enabled by default (responsive-viewport, a11y-layout-lens, import-studio)',
    )
    assert.equal(
      pluginsInitial.data.plugins.filter((p) => !p.enabled).length,
      3,
      'Expected 3 opt-in plugins disabled by default (webhooks, git-sync, studio-buddy)',
    )
    const zoneById = new Map(pluginsInitial.data.plugins.map((p) => [p.id, p.zone]))
    assert.equal(zoneById.get('responsive-viewport'), 'top-bar')
    assert.equal(zoneById.get('a11y-layout-lens'), 'top-bar')
    assert.equal(zoneById.get('import-studio'), 'top-bar')
    assert.equal(zoneById.get('git-sync'), 'top-bar')
    assert.equal(zoneById.get('webhooks'), 'floating')
    assert.equal(zoneById.get('studio-buddy'), 'floating')
    for (const retiredId of [
      'file-explorer',
      'layers',
      'node-inspector',
      'token-inspector',
      'ai-copilot',
      'comments',
    ]) {
      assert.equal(zoneById.has(retiredId), false, `Retired plugin ${retiredId} must not exist`)
    }

    const filesBeforeGit = await requestJson<{
      files: Array<{ path: string; gitStatus?: string }>
      gitSyncEnabled: boolean
    }>(srv1.baseUrl, '/api/plugins/workspace-files')
    assert.equal(filesBeforeGit.data.gitSyncEnabled, false)
    assert.equal(
      filesBeforeGit.data.files.some((f) => Boolean(f.gitStatus)),
      false,
      'gitStatus badges must be omitted when git-sync is disabled',
    )

    // Enable git-sync & check WS + workspace-files
    const toggleRes = await requestJson<{ ok: boolean; config: { enabled: string[]; disabled: string[] } }>(
      srv1.baseUrl,
      '/api/plugins/toggle',
      {
        method: 'POST',
        body: JSON.stringify({ id: 'git-sync', enabled: true }),
      },
    )
    assert.equal(toggleRes.status, 200)
    assert.ok(toggleRes.data.config.enabled.includes('git-sync'))
    await wsRecorder.waitFor((e) => e.type === 'plugins:updated')

    const filesWithGit = await requestJson<{
      files: Array<{ path: string; gitStatus?: string }>
      gitSyncEnabled: boolean
    }>(srv1.baseUrl, '/api/plugins/workspace-files')
    assert.equal(filesWithGit.data.gitSyncEnabled, true)
    assert.ok(
      filesWithGit.data.files.some((f) => Boolean(f.gitStatus)),
      'Expected gitStatus badges once git-sync is enabled in git repo',
    )

    // RAM compile failure must NOT write broken plugin to disk
    const badPut = await requestJson<{
      ok: boolean
      diagnostics: Array<{ message: string; line?: number }>
    }>(srv1.baseUrl, '/api/plugins/broken-ram-guard', {
      method: 'PUT',
      body: JSON.stringify({ code: 'export const broken = ((({' }),
    })
    assert.equal(badPut.status, 400)
    assert.equal(badPut.data.ok, false)
    assert.ok(badPut.data.diagnostics.length > 0, 'Expected diagnostics from RAM compiler')
    assert.equal(
      existsSync(path.join(workspaceRoot, '.canvas', 'plugins', 'broken-ram-guard.ts')),
      false,
      'Invalid plugin MUST NOT be written to disk',
    )

    const goodPut = await requestJson<{ ok: boolean }>(srv1.baseUrl, '/api/plugins/custom-smoke', {
      method: 'PUT',
      body: JSON.stringify({
        code: `const p = { id: 'custom-smoke', name: 'Custom Smoke', version: '1.0.0', contractVersion: '1.0' as const, panel() { return { html: '<p>Smoke</p>' } } }; export default p`,
        enable: true,
      }),
    })
    assert.equal(goodPut.status, 200)
    assert.equal(goodPut.data.ok, true)

    // 5. Assets validation (MIME, size > 10MB, PNG roundtrip on /assets & /_preview/assets)
    const badMimeAsset = await requestJson<{ ok: boolean }>(srv1.baseUrl, '/api/assets', {
      method: 'POST',
      body: JSON.stringify({
        filename: 'xss.html',
        mimeType: 'text/html',
        base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      }),
    })
    assert.equal(badMimeAsset.status, 400)

    const oversizedData = Buffer.alloc(10 * 1024 * 1024 + 32, 1).toString('base64')
    const oversizedAsset = await requestJson<{ ok: boolean }>(srv1.baseUrl, '/api/assets', {
      method: 'POST',
      body: JSON.stringify({
        filename: 'huge.png',
        mimeType: 'image/png',
        base64: oversizedData,
      }),
    })
    assert.equal(oversizedAsset.status, 413)

    const validAsset = await requestJson<{ ok: boolean; path: string }>(srv1.baseUrl, '/api/assets', {
      method: 'POST',
      body: JSON.stringify({
        filename: 'brand-mark.png',
        mimeType: 'image/png',
        base64: ONE_BY_ONE_PNG_BASE64,
      }),
    })
    assert.equal(validAsset.status, 200)
    assert.equal(validAsset.data.path, './assets/brand-mark.png')
    const servedAsset = await fetch(`${srv1.baseUrl}/assets/brand-mark.png`)
    assert.equal(servedAsset.status, 200)
    const servedPreviewAsset = await fetch(`${srv1.baseUrl}/_preview/assets/brand-mark.png`)
    assert.equal(servedPreviewAsset.status, 200)

    // 6. Loopback-only /api/plugins/fetch + /api/plugins/bundle
    const blockedFetch = await requestJson<{ ok: boolean }>(srv1.baseUrl, '/api/plugins/fetch', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://example.com/data.json' }),
    })
    assert.equal(blockedFetch.status, 403, 'Expected external URL rejected with 403')

    const allowedFetch = await requestJson<{ ok: boolean; status: number; body: string }>(
      srv1.baseUrl,
      '/api/plugins/fetch',
      {
        method: 'POST',
        body: JSON.stringify({ url: `http://127.0.0.1:${mockPort}/hello` }),
      },
    )
    assert.equal(allowedFetch.status, 200)
    assert.equal(allowedFetch.data.ok, true)
    assert.ok(allowedFetch.data.body.includes('loopback-mock'))

    const bundleEntryRel = '.canvas/bundle-smoke.ts'
    writeFileSync(path.join(workspaceRoot, bundleEntryRel), 'export const answer: number = 42\n', 'utf8')
    const bundleRes = await requestJson<{ ok: boolean; code: string }>(srv1.baseUrl, '/api/plugins/bundle', {
      method: 'POST',
      body: JSON.stringify({ entryPath: bundleEntryRel }),
    })
    assert.equal(bundleRes.status, 200)
    assert.equal(bundleRes.data.ok, true)
    assert.ok(bundleRes.data.code.includes('42'))

    // 6b. Fonts API + tokens.css header preservation + /assets/fonts/:filename + /_preview injection
    const googleFontsRes = await requestJson<{ googleFonts: string[]; customFonts: unknown[] }>(
      srv1.baseUrl,
      '/api/fonts/google',
      { method: 'PUT', body: JSON.stringify({ families: ['Inter', 'Space Grotesk'] }) },
    )
    assert.equal(googleFontsRes.status, 200)
    assert.deepEqual(googleFontsRes.data.googleFonts, ['Inter', 'Space Grotesk'])

    const fakeFontBytes = Buffer.from('wOF2-mock-font-payload')
    const uploadFontRaw = await fetch(`${srv1.baseUrl}/api/fonts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': 'BrandSans-Bold.woff2',
      },
      body: fakeFontBytes,
    })
    assert.equal(uploadFontRaw.status, 200)
    const uploadedFont = (await uploadFontRaw.json()) as { id: string; family: string; fileName: string; url: string }
    assert.equal(uploadedFont.family, 'Brand Sans')

    const servedFont = await fetch(`${srv1.baseUrl}${uploadedFont.url}`)
    assert.equal(servedFont.status, 200)
    assert.equal(Buffer.from(await servedFont.arrayBuffer()).toString('utf8'), 'wOF2-mock-font-payload')

    const tokensCssAfterFont = readFileSync(path.join(workspaceRoot, 'design-system', 'tokens.css'), 'utf8')
    assert.ok(tokensCssAfterFont.includes('/* @rosco-fonts:start */'))
    assert.ok(tokensCssAfterFont.includes('@import url("https://fonts.googleapis.com/css2?'))
    assert.ok(tokensCssAfterFont.includes('@font-face'))

    const starterPreview = await (await fetch(`${srv1.baseUrl}/_preview/starter`)).text()
    assert.ok(starterPreview.includes('data-rosco-webfonts'), 'Expected Google Fonts link injected in /_preview')
    assert.ok(starterPreview.includes('data-rosco-fonts'), 'Expected custom @font-face style injected in /_preview')

    // Token create + patch must preserve the managed font header block
    const tokenCreateRes = await requestJson<{ tokens: unknown[] }>(srv1.baseUrl, '/api/canvases/default/tokens', {
      method: 'POST',
      body: JSON.stringify({ tokens: [{ name: '--verify-accent', value: '#1144ee', type: 'color' }] }),
    })
    assert.equal(tokenCreateRes.status, 200)
    const tokenPatchRes = await requestJson<{ ok?: boolean; result?: unknown }>(
      srv1.baseUrl,
      '/api/canvases/default/tokens/--verify-accent',
      { method: 'PUT', body: JSON.stringify({ value: '#2255ff' }) },
    )
    assert.equal(tokenPatchRes.status, 200)
    const tokensCssAfterTokenEdit = readFileSync(path.join(workspaceRoot, 'design-system', 'tokens.css'), 'utf8')
    assert.ok(tokensCssAfterTokenEdit.includes('/* @rosco-fonts:start */'))
    assert.ok(tokensCssAfterTokenEdit.includes('--verify-accent: #2255ff;'))

    // 6c. Memory API (guidelines, history, references, decisions, proposals)
    const putGuideRes = await requestJson<{ markdown: string }>(
      srv1.baseUrl,
      '/api/canvases/default/guidelines/design-rules',
      { method: 'PUT', body: JSON.stringify({ markdown: '# Rules\nKeep spacing 8px.', title: 'Design rules' }) },
    )
    assert.equal(putGuideRes.status, 200)
    const guideHistRes = await requestJson<Array<{ markdown: string }>>(
      srv1.baseUrl,
      '/api/canvases/default/guidelines/design-rules/history',
    )
    assert.equal(guideHistRes.status, 200)
    assert.ok(guideHistRes.data.length >= 1)
    const pinRefRes = await requestJson<{ id: string; frameId: string }>(
      srv1.baseUrl,
      '/api/canvases/default/references',
      { method: 'POST', body: JSON.stringify({ frameId: 'starter' }) },
    )
    assert.equal(pinRefRes.status, 200)
    assert.equal(pinRefRes.data.frameId, 'starter')
    const decRes = await requestJson<{ id: string; text: string }>(srv1.baseUrl, '/api/canvases/default/decisions', {
      method: 'POST',
      body: JSON.stringify({ text: 'Use Inter + Space Grotesk', source: 'chat' }),
    })
    assert.equal(decRes.status, 200)
    assert.equal(decRes.data.text, 'Use Inter + Space Grotesk')

    // 6d. Comments API (create, reply, resolve)
    const createdComment = await requestJson<{ id: string; text: string }>(
      srv1.baseUrl,
      '/api/frames/starter/comments',
      {
        method: 'POST',
        body: JSON.stringify({ snippet: 'Card', text: 'Tighten radius', x: 24, y: 24 }),
      },
    )
    assert.equal(createdComment.status, 200)
    const replyRes = await requestJson<{ id: string; parentId?: string }>(
      srv1.baseUrl,
      `/api/comments/${createdComment.data.id}/replies`,
      { method: 'POST', body: JSON.stringify({ text: 'Updated to 8px' }) },
    )
    assert.equal(replyRes.status, 200)
    const resolveCommentRes = await requestJson<{ id: string; resolvedAt?: number }>(
      srv1.baseUrl,
      `/api/comments/${createdComment.data.id}/resolve`,
      { method: 'POST' },
    )
    assert.equal(resolveCommentRes.status, 200)
    assert.ok(typeof resolveCommentRes.data.resolvedAt === 'number')

    // 6e. Webhooks API (create, secret masking, rotate, loopback HMAC-SHA256 test delivery)
    const createdWebhook = await requestJson<{ id: string; secret: string; secretPrefix: string }>(
      srv1.baseUrl,
      '/api/webhooks',
      {
        method: 'POST',
        body: JSON.stringify({
          url: `http://127.0.0.1:${mockPort}/webhook-sink`,
          events: ['frame.created', 'comment.created'],
        }),
      },
    )
    assert.equal(createdWebhook.status, 200)
    assert.ok(createdWebhook.data.secret.length >= 16)
    const listedWebhooks = await requestJson<Array<{ id: string; secret?: string; secretPrefix: string }>>(
      srv1.baseUrl,
      '/api/webhooks',
    )
    assert.equal(listedWebhooks.status, 200)
    assert.equal(listedWebhooks.data[0]?.secret, undefined, 'Listed webhooks MUST mask secret')
    const rotated = await requestJson<{ secret: string }>(
      srv1.baseUrl,
      `/api/webhooks/${createdWebhook.data.id}/rotate`,
      {
        method: 'POST',
      },
    )
    assert.equal(rotated.status, 200)
    assert.notEqual(rotated.data.secret, createdWebhook.data.secret)
    const testWebhookRes = await requestJson<{ ok: boolean; status: number }>(
      srv1.baseUrl,
      `/api/webhooks/${createdWebhook.data.id}/test`,
      { method: 'POST' },
    )
    assert.equal(testWebhookRes.status, 200)
    assert.equal(testWebhookRes.data.ok, true)
    assert.ok(webhookDeliveries.length >= 1, 'Expected loopback webhook sink to receive delivery')
    const lastDelivery = webhookDeliveries[webhookDeliveries.length - 1]!
    const expectedSig = `sha256=${createHmac('sha256', rotated.data.secret).update(lastDelivery.body).digest('hex')}`
    assert.equal(lastDelivery.signature, expectedSig, 'Expected valid HMAC-SHA256 X-Rosco-Signature header')

    // 6f. Import Studio flow (/api/dom-trees + batchPatch + undo < 1ms)
    const importDomTreesRes = await requestJson<{
      domTree: Record<string, Array<{ id: string; tag: string; children?: Array<{ id: string; tag: string }> }>>
    }>(srv1.baseUrl, '/api/dom-trees')
    assert.equal(importDomTreesRes.status, 200)
    const starterTargetId = importDomTreesRes.data.domTree.starter?.[0]?.id
    assert.ok(starterTargetId, 'Expected root data-rosco-id in starter domTree')
    const importBatch = await requestJson<{ ok: boolean; aiUndo: { count: number } }>(
      srv1.baseUrl,
      '/api/frames/starter/batch-patch',
      {
        method: 'POST',
        body: JSON.stringify({
          intent: 'Import SVG from studio',
          operations: [{ id: starterTargetId, styles: { 'border-color': 'var(--verify-accent)' } }],
        }),
      },
    )
    assert.equal(importBatch.status, 200)
    assert.ok(importBatch.data.ok)
    const undoImportRes = await requestJson<{ ok: boolean; durationMs: number }>(srv1.baseUrl, '/api/undo-ai', {
      method: 'POST',
      body: JSON.stringify({}),
    })
    assert.equal(undoImportRes.status, 200)
    assert.ok(
      undoImportRes.data.durationMs < 1,
      `Expected < 1ms undo for import batch, got ${undoImportRes.data.durationMs}ms`,
    )

    // 7. Stop server & restart to verify .canvas/layout.json + .canvas/plugins.config.json persistence
    await wsRecorder.close()
    wsRecorder = null
    serverProc.kill()
    await serverProc.exited
    serverProc = null

    const port2 = await getFreePort()
    const srv2 = await startTestServer({ port: port2, workspaceRoot, registryPath, pluginsHomeDir })
    serverProc = srv2.proc

    const layoutRestarted = await requestJson<{ positions: Record<string, { x: number; y: number }> }>(
      srv2.baseUrl,
      '/api/layout',
    )
    assert.deepEqual(
      layoutRestarted.data.positions['artifacts/starter.html'],
      { x: -320, y: -140 },
      'Expected negative coordinate persisted across restart',
    )

    const pluginsRestarted = await requestJson<{ config: { enabled: string[] } }>(srv2.baseUrl, '/api/plugins')
    assert.ok(
      pluginsRestarted.data.config.enabled.includes('git-sync'),
      'Expected toggled plugin state persisted across restart',
    )
    assert.ok(existsSync(path.join(workspaceRoot, '.canvas', 'fonts.json')), 'Expected .canvas/fonts.json persisted')
    assert.ok(existsSync(path.join(workspaceRoot, '.canvas', 'memory.json')), 'Expected .canvas/memory.json persisted')
    assert.ok(
      existsSync(path.join(workspaceRoot, '.canvas', 'comments.json')),
      'Expected .canvas/comments.json persisted',
    )
    assert.ok(
      existsSync(path.join(workspaceRoot, '.canvas', 'webhooks.json')),
      'Expected .canvas/webhooks.json persisted',
    )

    // 8. MCP stdio client against live workspace
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(REPO_ROOT, 'packages', 'local-mcp', 'src', 'stdio.ts')],
      cwd: workspaceRoot,
      env: {
        ...(process.env as Record<string, string>),
        PLUGINS_HOME_DIR: pluginsHomeDir,
      },
      stderr: 'pipe',
    })
    mcpClient = new Client({ name: 'phase6-verifier', version: '1.0.0' }, { capabilities: {} })
    await mcpClient.connect(transport)

    const mcpContract = parseMcpText<{ contract: string }>(
      (await mcpClient.callTool({ name: 'get_plugin_contract', arguments: {} })) as {
        content: Array<{ type: string; text?: string }>
      },
    )
    assert.ok(mcpContract.contract.includes('SemanticCanvasPlugin'))

    const mcpPlugins = parseMcpText<{ plugins: Array<{ id: string }> }>(
      (await mcpClient.callTool({ name: 'list_plugins', arguments: {} })) as {
        content: Array<{ type: string; text?: string }>
      },
    )
    assert.ok(mcpPlugins.plugins.some((p) => p.id === 'custom-smoke'))

    const mcpRead = parseMcpText<{ id: string; source: string }>(
      (await mcpClient.callTool({ name: 'read_plugin', arguments: { id: 'responsive-viewport' } })) as {
        content: Array<{ type: string; text?: string }>
      },
    )
    assert.equal(mcpRead.id, 'responsive-viewport')

    const mcpWriteBad = (await mcpClient.callTool({
      name: 'write_plugin',
      arguments: { id: 'mcp-invalid', code: 'export default {{{{' },
    })) as { isError?: boolean }
    assert.equal(mcpWriteBad.isError, true)
    assert.equal(existsSync(path.join(workspaceRoot, '.canvas', 'plugins', 'mcp-invalid.ts')), false)

    const mcpToggle = parseMcpText<{ config: { disabled: string[] } }>(
      (await mcpClient.callTool({ name: 'toggle_plugin', arguments: { id: 'git-sync', enabled: false } })) as {
        content: Array<{ type: string; text?: string }>
      },
    )
    assert.ok(mcpToggle.config.disabled.includes('git-sync'))

    const mcpArtifacts = parseMcpText<{
      artifacts: Array<{ id: string; x: number; y: number; width: number; height: number }>
    }>(
      (await mcpClient.callTool({ name: 'list_artifacts', arguments: {} })) as {
        content: Array<{ type: string; text?: string }>
      },
    )
    const starterArt = mcpArtifacts.artifacts.find((a) => a.id === 'starter')
    assert.equal(starterArt?.x, -320)
    assert.equal(starterArt?.y, -140)
    assert.equal(typeof starterArt?.width, 'number')
    assert.equal(typeof starterArt?.height, 'number')

    // 8b. Rosco UI restoration checks: extractDomTree, reorder_node / duplicate_node + undo, TokenUsageIndex & token CRUD
    const domTreesRes = await requestJson<{
      domTree: Record<string, Array<{ id: string; tag: string; children?: Array<{ id: string; tag: string }> }>>
    }>(srv2.baseUrl, '/api/dom-trees')
    assert.equal(domTreesRes.status, 200)
    const starterTree = domTreesRes.data.domTree.starter ?? []
    assert.ok(starterTree.length > 0, 'Expected starter DOM tree extracted')

    function collectTreeIds(
      nodes: Array<{ id: string; tag: string; children?: Array<{ id: string; tag: string }> }>,
    ): Array<{ id: string; tag: string; children?: Array<{ id: string; tag: string }> }> {
      const flat: Array<{ id: string; tag: string; children?: Array<{ id: string; tag: string }> }> = []
      for (const n of nodes) {
        flat.push(n)
        if (n.children) flat.push(...collectTreeIds(n.children))
      }
      return flat
    }
    const parentWithTwoChildren = collectTreeIds(starterTree).find((n) => (n.children?.length ?? 0) >= 2)
    if (parentWithTwoChildren?.children && parentWithTwoChildren.children.length >= 2) {
      const child0 = parentWithTwoChildren.children[0]!
      const child1 = parentWithTwoChildren.children[1]!
      const starterBeforePath = path.join(workspaceRoot, 'design-system', 'artifacts', 'starter.html')
      const htmlBefore = readFileSync(starterBeforePath, 'utf8')

      const dupRes = await requestJson<{ ok: boolean }>(srv2.baseUrl, '/api/frames/starter/batch-patch', {
        method: 'POST',
        body: JSON.stringify({
          operations: [{ op: 'duplicate_node', id: child0.id, place: 'after' }],
          intent: 'Duplicate first child',
        }),
      })
      assert.equal(dupRes.status, 200)
      assert.equal(dupRes.data.ok, true)

      const reorderRes = await requestJson<{ ok: boolean }>(srv2.baseUrl, '/api/frames/starter/batch-patch', {
        method: 'POST',
        body: JSON.stringify({
          operations: [{ op: 'reorder_node', id: child1.id, targetId: child0.id, place: 'before' }],
          intent: 'Reorder second child before first',
        }),
      })
      assert.equal(reorderRes.status, 200)
      assert.equal(reorderRes.data.ok, true)

      const badReorderRes = await requestJson<{ ok: boolean }>(srv2.baseUrl, '/api/frames/starter/batch-patch', {
        method: 'POST',
        body: JSON.stringify({
          operations: [{ op: 'reorder_node', id: child0.id, targetId: 'missing-node-id-999', place: 'before' }],
          intent: 'Invalid target rollback check',
        }),
      })
      assert.equal(badReorderRes.data.ok, false, 'Expected invalid reorder_node target to return ok: false')

      const undoT0 = performance.now()
      const u1 = await requestJson<{ ok: boolean; durationMs: number }>(srv2.baseUrl, '/api/undo-ai', {
        method: 'POST',
        body: '{}',
      })
      const u2 = await requestJson<{ ok: boolean; durationMs: number }>(srv2.baseUrl, '/api/undo-ai', {
        method: 'POST',
        body: '{}',
      })
      assert.equal(u1.data.ok, true)
      assert.equal(u2.data.ok, true)
      assert.ok(u1.data.durationMs < 1, `Expected AiUndoRingBuffer rollback < 1ms, got ${u1.data.durationMs}ms`)
      assert.ok(u2.data.durationMs < 1, `Expected AiUndoRingBuffer rollback < 1ms, got ${u2.data.durationMs}ms`)
      const twoUndosMs = performance.now() - undoT0
      assert.ok(twoUndosMs < 200, `Expected fast ai-undo recovery, got ${twoUndosMs.toFixed(2)}ms`)
      assert.equal(
        readFileSync(starterBeforePath, 'utf8'),
        htmlBefore,
        'Expected ai-undo to restore starter.html byte-for-byte',
      )
    }

    const tokenDiffUsage = await requestJson<{ usage?: Record<string, { count: number; targets: unknown[] }> }>(
      srv2.baseUrl,
      '/api/tokens/diff',
    )
    assert.equal(tokenDiffUsage.status, 200)
    assert.ok(
      tokenDiffUsage.data.usage && typeof tokenDiffUsage.data.usage === 'object',
      'Expected .usage on GET /api/tokens/diff',
    )

    const tokenUsageEndpoint = await requestJson<{ usage: Record<string, { count: number; targets: unknown[] }> }>(
      srv2.baseUrl,
      '/api/tokens/usage',
    )
    assert.equal(tokenUsageEndpoint.status, 200)
    assert.ok(tokenUsageEndpoint.data.usage && typeof tokenUsageEndpoint.data.usage === 'object')

    const tokensCssPath = path.join(workspaceRoot, 'design-system', 'tokens.css')
    await requestJson(srv2.baseUrl, '/api/canvases/default/tokens', {
      method: 'POST',
      body: JSON.stringify({
        tokens: [{ name: 'verify-color', type: 'color', value: '#123456' }],
        intent: 'Create verify token',
      }),
    })
    assert.ok(readFileSync(tokensCssPath, 'utf8').includes('--verify-color'), 'Expected --verify-color in tokens.css')

    await requestJson(srv2.baseUrl, '/api/canvases/default/tokens/verify-color', {
      method: 'PUT',
      body: JSON.stringify({ newName: 'verify-renamed', intent: 'Rename verify token' }),
    })
    const renamedCss = readFileSync(tokensCssPath, 'utf8')
    assert.ok(renamedCss.includes('--verify-renamed'), 'Expected --verify-renamed in tokens.css')
    assert.equal(
      renamedCss.includes('--verify-color:'),
      false,
      'Old --verify-color name should be removed from tokens.css',
    )

    await requestJson(srv2.baseUrl, '/api/canvases/default/tokens/verify-renamed', {
      method: 'DELETE',
    })
    assert.equal(
      readFileSync(tokensCssPath, 'utf8').includes('--verify-renamed'),
      false,
      'Deleted --verify-renamed must be removed from tokens.css',
    )

    // 8c. Local file-backed component CRUD + instance insertion + < 1ms AiUndoRingBuffer rollback
    const compListInitial = await requestJson<Array<{ id: string; name: string }>>(
      srv2.baseUrl,
      '/api/canvases/default/components',
    )
    assert.equal(compListInitial.status, 200)
    assert.ok(
      compListInitial.data.some((c) => c.id === 'ds-card'),
      'Expected ds-card loaded from design-system/components/ds-card.html',
    )

    const createCompRes = await requestJson<{
      component: { id: string; name: string }
      frames: Array<{ id: string; html: string }>
    }>(srv2.baseUrl, '/api/canvases/default/components', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Verify Badge',
        frameId: 'starter',
        element: 'body > main > ds-card > span',
        description: 'Smoke test flat HTML5 component',
      }),
    })
    assert.equal(createCompRes.status, 200)
    const createdCompId = createCompRes.data.component.id
    const compFilePath = path.join(workspaceRoot, 'design-system', 'components', `${createdCompId}.html`)
    assert.ok(existsSync(compFilePath), 'Expected component HTML file persisted in design-system/components/')
    const compDiskHtml = readFileSync(compFilePath, 'utf8')
    assert.equal(compDiskHtml.includes('shadowrootmode'), false, 'Component must NEVER use Shadow DOM')

    const compPreviewRes = await requestJson<{ html: string; width: number; height: number }>(
      srv2.baseUrl,
      `/api/canvases/default/components/${createdCompId}/preview`,
    )
    assert.equal(compPreviewRes.status, 200)
    assert.equal(compPreviewRes.data.html.includes('shadowrootmode'), false)

    const insertInstRes = await requestJson<{ frame: { html: string }; instanceId: string }>(
      srv2.baseUrl,
      '/api/frames/starter/instances',
      {
        method: 'POST',
        body: JSON.stringify({ component: createdCompId }),
      },
    )
    assert.equal(insertInstRes.status, 200)
    assert.ok(
      insertInstRes.data.frame.html.includes(`data-rosco-instance="${createdCompId}"`),
      'Expected inserted instance stamped in frame HTML',
    )

    const undoInst = await requestJson<{ ok: boolean; durationMs: number }>(srv2.baseUrl, '/api/undo-ai', {
      method: 'POST',
      body: '{}',
    })
    assert.equal(undoInst.data.ok, true)
    assert.ok(undoInst.data.durationMs < 1, `Expected instance undo < 1ms, got ${undoInst.data.durationMs}ms`)

    const undoComp = await requestJson<{ ok: boolean; durationMs: number }>(srv2.baseUrl, '/api/undo-ai', {
      method: 'POST',
      body: '{}',
    })
    assert.equal(undoComp.data.ok, true)
    assert.ok(undoComp.data.durationMs < 1, `Expected component create undo < 1ms, got ${undoComp.data.durationMs}ms`)
    assert.equal(existsSync(compFilePath), false, 'Expected undo to delete created component HTML file')

    // 9. Phase 6 hardening: ActiveTabContextGate per-zone + legacy postMessage gating
    const gate = new ActiveTabContextGate<{ tick: number }>()
    const sentByPlugin = new Map<string, Array<{ tick: number }>>()
    const recordSend = (pluginId: string, ctx: { tick: number }) => {
      const list = sentByPlugin.get(pluginId) ?? []
      list.push(ctx)
      sentByPlugin.set(pluginId, list)
    }
    gate.markLoaded('A')
    gate.markLoaded('B')
    gate.markLoaded('C')
    gate.onTabActivated('A', recordSend)
    for (let tick = 1; tick <= 10; tick += 1) {
      gate.onContextChange({ tick }, recordSend)
    }
    assert.equal(sentByPlugin.get('A')?.length, 10, 'Active tab A should receive all 10 updates')
    assert.equal(sentByPlugin.get('B')?.length ?? 0, 0, 'Inactive tab B must receive 0 updates')
    assert.equal(sentByPlugin.get('C')?.length ?? 0, 0, 'Inactive tab C must receive 0 updates')

    const flushedB = gate.onTabActivated('B', recordSend)
    assert.equal(flushedB, true, 'Switching to stale tab B must flush 1 snapshot')
    assert.deepEqual(sentByPlugin.get('B'), [{ tick: 10 }], 'Tab B must receive single latest snapshot')

    const redundantA = gate.onTabActivated('A', recordSend)
    assert.equal(redundantA, false, 'Returning to up-to-date tab A must send 0 redundant messages')
    assert.equal(sentByPlugin.get('A')?.length, 10)

    const zoneGate = new ActiveTabContextGate<{ tick: number }>()
    const zoneSent = new Map<string, number[]>()
    const zoneSend = (pluginId: string, ctx: { tick: number }) => {
      const list = zoneSent.get(pluginId) ?? []
      list.push(ctx.tick)
      zoneSent.set(pluginId, list)
    }
    zoneGate.registerPluginZone('L1', 'left')
    zoneGate.registerPluginZone('R1', 'right')
    zoneGate.markLoaded('L1')
    zoneGate.markLoaded('R1')
    zoneGate.setZoneOpen('left', true, zoneSend)
    zoneGate.setZoneOpen('right', false, zoneSend)
    zoneGate.onZoneTabActivated('left', 'L1', zoneSend)
    zoneGate.onZoneTabActivated('right', 'R1', zoneSend)
    zoneGate.onContextChange({ tick: 1 }, zoneSend)
    zoneGate.onContextChange({ tick: 2 }, zoneSend)
    assert.deepEqual(zoneSent.get('L1'), [1, 2], 'Open left zone active tab receives ticks')
    assert.equal(zoneSent.get('R1')?.length ?? 0, 0, 'Closed right zone must receive 0 ticks')
    zoneGate.setZoneOpen('right', true, zoneSend)
    assert.deepEqual(zoneSent.get('R1'), [2], 'Opening right zone flushes single latest snapshot')

    // 10. Phase 6 hardening: PluginHost content-hash compile cache across workspaces
    const workspaceRoot2 = path.join(tempRoot, 'workspace-2')
    mkdirSync(path.join(workspaceRoot2, '.canvas'), { recursive: true })
    cpSync(path.join(workspaceRoot, '.canvas', 'plugins'), path.join(workspaceRoot2, '.canvas', 'plugins'), {
      recursive: true,
    })
    cpSync(
      path.join(workspaceRoot, '.canvas', 'plugins.config.json'),
      path.join(workspaceRoot2, '.canvas', 'plugins.config.json'),
    )

    const host1 = new PluginHost(workspaceRoot)
    const host2 = new PluginHost(workspaceRoot2)
    try {
      host1.clearCompileCache()
      await host1.reload(workspaceRoot)
      const afterFirst = host1.getCompileCacheStats()
      assert.ok(afterFirst.misses >= 4, `Expected >= 4 initial compile misses, got ${afterFirst.misses}`)

      const reload2T0 = performance.now()
      await host2.reload(workspaceRoot2)
      const reload2Ms = performance.now() - reload2T0
      const afterSecond = host2.getCompileCacheStats()
      assert.ok(afterSecond.hits >= 4, `Expected >= 4 compile cache hits across workspace 2, got ${afterSecond.hits}`)

      // Measure cached compilePluginCodeInMemory lookup speed (< 0.1 ms average)
      const sampleSource = readFileSync(
        path.join(workspaceRoot, '.canvas', 'plugins', 'responsive-viewport.ts'),
        'utf8',
      )
      const lookupIterations = 50
      const lookupT0 = performance.now()
      for (let i = 0; i < lookupIterations; i += 1) {
        const hit = await compilePluginCodeInMemory('responsive-viewport', sampleSource, workspaceRoot)
        assert.equal(hit.ok, true)
      }
      const avgLookupMs = (performance.now() - lookupT0) / lookupIterations
      assert.ok(avgLookupMs < 0.1, `Expected cached compile lookup < 0.1ms, got ${avgLookupMs.toFixed(4)}ms`)

      const beforeMutate = host2.getCompileCacheStats()
      const mutatedSource = `${sampleSource}\n// cache-miss-mutation\n`
      const mutatedCompiled = await compilePluginCodeInMemory('responsive-viewport', mutatedSource, workspaceRoot2)
      assert.equal(mutatedCompiled.ok, true)
      const afterMutate = host2.getCompileCacheStats()
      assert.equal(afterMutate.misses, beforeMutate.misses + 1, 'Mutating source must trigger a cache miss')

      // 11. Phase 6 hardening: git status 500 ms TTL + invalidation + early dir pruning
      await host1.togglePlugin('git-sync', true)
      const ignoredAssetsNodeModules = path.join(workspaceRoot, 'assets', 'node_modules', 'dummy-pkg')
      const ignoredAssetsGit = path.join(workspaceRoot, 'assets', '.git')
      const ignoredArtifactsDist = path.join(workspaceRoot, 'design-system', 'artifacts', 'dist')
      mkdirSync(ignoredAssetsNodeModules, { recursive: true })
      mkdirSync(ignoredAssetsGit, { recursive: true })
      mkdirSync(ignoredArtifactsDist, { recursive: true })
      writeFileSync(path.join(ignoredAssetsNodeModules, 'index.js'), 'export const x = 1\n', 'utf8')
      writeFileSync(path.join(ignoredAssetsGit, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
      writeFileSync(path.join(ignoredArtifactsDist, 'bundle.html'), '<html></html>', 'utf8')

      const scan1 = await host1.listWorkspaceFiles()
      const scan2 = await host1.listWorkspaceFiles()
      assert.equal(scan1.gitSyncEnabled, true)
      assert.equal(scan2.gitSyncEnabled, true)
      const gitCacheStats = host1.getGitStatusCacheStats()
      assert.ok(gitCacheStats.hits >= 1, `Expected git status cache hits >= 1, got ${gitCacheStats.hits}`)
      assert.equal(
        scan2.files.some(
          (f) => f.path.includes('node_modules') || f.path.includes('/.git') || f.path.startsWith('.git'),
        ),
        false,
        'Expected node_modules and .git directories pruned from workspace scan',
      )
      assert.equal(
        scan2.files.some((f) => f.path.includes('/dist/')),
        false,
        'Expected dist directory pruned from workspace scan',
      )

      // Commit starter workspace and verify invalidateGitStatusCache reflects clean vs modified status immediately
      await execFileAsync('git', ['add', 'design-system/artifacts/starter.html'], { cwd: workspaceRoot })
      await execFileAsync('git', ['commit', '-m', 'chore: commit starter artboard'], { cwd: workspaceRoot })
      host1.invalidateGitStatusCache()
      const scanCommitted = await host1.listWorkspaceFiles()
      const starterCommitted = scanCommitted.files.find((f) => f.path === 'design-system/artifacts/starter.html')
      assert.equal(starterCommitted?.gitStatus, undefined, 'Committed file should have clean gitStatus')

      // Modify committed file, verify cached scan stays stale within 500ms, then invalidating shows 'M' immediately
      writeFileSync(
        path.join(workspaceRoot, 'design-system', 'artifacts', 'starter.html'),
        '<!doctype html><html><body>Modified</body></html>',
        'utf8',
      )
      const scanCached = await host1.listWorkspaceFiles()
      assert.equal(
        scanCached.files.find((f) => f.path === 'design-system/artifacts/starter.html')?.gitStatus,
        undefined,
        'Within 500ms TTL, cached git status should serve prior state',
      )
      host1.invalidateGitStatusCache()
      const scanInvalidated = await host1.listWorkspaceFiles()
      assert.equal(
        scanInvalidated.files.find((f) => f.path === 'design-system/artifacts/starter.html')?.gitStatus,
        'M',
        'Calling invalidateGitStatusCache() must immediately surface updated git status',
      )

      console.log('PHASE 6 VERIFICATION PASSED')
      console.log(
        `Undo roundtrip: ${undoMs.toFixed(2)}ms | Compile cache hits: ${afterSecond.hits} (reload2: ${reload2Ms.toFixed(2)}ms, avg cached lookup: ${avgLookupMs.toFixed(4)}ms) | Git cache hits: ${gitCacheStats.hits}`,
      )
    } finally {
      host1.close()
      host2.close()
    }
  } finally {
    if (mcpClient) {
      await mcpClient.close().catch(() => {})
    }
    if (wsRecorder) {
      await wsRecorder.close().catch(() => {})
    }
    if (serverProc) {
      serverProc.kill()
      await serverProc.exited.catch(() => {})
    }
    await new Promise<void>((resolve) => mockHttp.close(() => resolve()))
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

main().catch((err: unknown) => {
  console.error('verify-phase6 FAILED:', err)
  process.exit(1)
})
